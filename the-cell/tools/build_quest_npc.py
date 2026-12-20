"""Build the Quest 3S-ready NPC from the Z-Anatomy atlas (Blender 3.5 Startup.blend).

Source: collection "4: Muscular system" (complete ecorche figure) + eyeballs
("Posterior segment of eyeball.l/.r") + 32 teeth.
Stages: read blend -> select/clean -> per-part decimate -> xatlas unwrap ->
        bake normal/basecolor/ORM from the high-poly source -> GLB + PNGs + region map.
Run (background, ~10 min):  /tmp/pw/bin/python tools/build_quest_npc.py
"""
import io
import json
import os
import re
import sys
import time
import zlib

import numpy as np
from PIL import Image
from scipy import ndimage
from scipy.spatial import cKDTree
import trimesh
import fast_simplification as fs
import xatlas

sys.path.insert(0, os.path.dirname(__file__))
from zanatomy import ZBlend
from glb_writer import GLBWriter
from build_quest_cell import (vertex_normals_angle, vertex_tangents, rasterize_uv,
                              texel_geometry, ortho_basis, barycentric, dilate, png_bytes)

BLEND = os.environ.get("NPC_BLEND", "raw/npc_z-anatomy/extracted/Z-Anatomy/Startup.blend")
NPZ = os.environ.get("NPC_NPZ", "")  # optional: reuse extracted raw muscles
OUT_DIR = os.environ.get("OUT_DIR", "quest")
TEX_DIR = os.path.join(OUT_DIR, "textures")
ATLAS_RES = int(os.environ.get("ATLAS_RES", 2048))
ATLAS_PAD = 4
AO_RES = int(os.environ.get("AO_RES", 1024))
AO_RAYS = int(os.environ.get("AO_RAYS", 24))
AO_RADIUS = 0.14
AO_BIAS = 0.002
AO_GAIN = 1.45
TARGET_TRIS = int(os.environ.get("NPC_TARGET", 27000))
MUSCLE_RATIO = 0.011
HEAD_RATIO = 0.05
HAND_RATIO = 0.035
EYE_TRIS = 150
TOOTH_TRIS = 26
# triangle budget per body region (sums to 26,700; scaled to TARGET_TRIS)
REGION_BUDGET = {0: 5200, 1: 900, 2: 3200, 3: 2600, 4: 1500, 5: 1500, 6: 1300, 7: 1300,
                 8: 1200, 9: 1200, 10: 1700, 11: 1700, 12: 1000, 13: 1000, 14: 700, 15: 700}
CAP_BY_REGION = {0: 420, 8: 320, 9: 320}
DEFAULT_CAP = 380

REGIONS = ["Head", "Neck", "Chest", "Abdomen_Pelvis",
           "UpperArm_L", "UpperArm_R", "Forearm_L", "Forearm_R", "Hand_L", "Hand_R",
           "Thigh_L", "Thigh_R", "Shin_L", "Shin_R", "Foot_L", "Foot_R"]
ZONES = ["Head", "Neck", "Torso", "Torso", "Arm_L", "Arm_R", "Arm_L", "Arm_R", "Hand_L", "Hand_R",
         "Leg_L", "Leg_R", "Leg_L", "Leg_R", "Foot_L", "Foot_R"]
REGION_TEST_RGB = [(0.90, 0.20, 0.20), (0.95, 0.60, 0.15), (0.95, 0.90, 0.20), (0.60, 0.85, 0.20),
                   (0.20, 0.80, 0.75), (0.20, 0.45, 0.85), (0.45, 0.85, 0.55), (0.35, 0.55, 0.95),
                   (0.85, 0.35, 0.85), (0.60, 0.40, 0.95), (0.95, 0.55, 0.65), (0.75, 0.35, 0.45),
                   (0.60, 0.60, 0.60), (0.40, 0.40, 0.45), (0.30, 0.30, 0.30), (0.15, 0.15, 0.15)]

CAT = {"muscle": 0, "tendon": 1, "fat": 2, "teeth": 3, "eye": 4}
MUSCLE, TENDON, FAT, TEETH, EYE = 0, 1, 2, 3, 4
TOOTH_RE = re.compile(r"^(Upper|Lower) .*(incisor|canine|premolar|molar tooth)\.[lr]$")


def log(msg):
    print(f"[{time.strftime('%H:%M:%S')}] {msg}", flush=True)


def part_category(name, kind):
    if kind == "eye":
        return "eye"
    if kind == "teeth":
        return "teeth"
    l = name.lower()
    if any(k in l for k in ("tendon", "aponeurosis", "fascia", "retinaculum", "ligament",
                            "tract", "linea alba", "raphe", "sheath", "bursa", "trochlea",
                            "fibrous", "annulus", "cord")):
        return "tendon"
    if "fat" in l or "adipose" in l:
        return "fat"
    return "muscle"


def part_color_rough(name, cat):
    h = zlib.crc32(name.encode())
    u = [((h >> (8 * k)) & 255) / 255.0 for k in range(3)]
    if cat == "muscle":
        return (0.55 + 0.10 * u[0], 0.13 + 0.07 * u[1], 0.11 + 0.06 * u[2]), 0.42 + 0.12 * u[2]
    if cat == "tendon":
        return (0.76 + 0.05 * u[0], 0.67 + 0.04 * u[1], 0.58 + 0.04 * u[2]), 0.55 + 0.05 * u[1]
    if cat == "fat":
        return (0.80 + 0.04 * u[0], 0.64 + 0.04 * u[1], 0.40 + 0.03 * u[2]), 0.50
    if cat == "teeth":
        return (0.88 + 0.03 * u[0], 0.84 + 0.03 * u[1], 0.74 + 0.03 * u[2]), 0.24
    return (0.86, 0.83, 0.80), 0.07


def region_of(c_bl, ax_th=0.155, z_arm=0.875, z_elbow=1.13, z_hip=0.84, z_knee=0.47, z_ankle=0.09):
    """Body region from a part centroid in Blender coords (x = lateral, z = height)."""
    x, y, z = c_bl
    ax = abs(x)
    if z > 1.505 and ax < 0.13:
        return 0
    if z > 1.44 and ax < 0.13:
        return 1
    if ax >= ax_th and z >= z_hip:
        side = 0 if x > 0 else 1
        if z >= z_elbow:
            return 4 + side
        if z >= z_arm:
            return 6 + side
        return 8 + side
    if z >= 1.20:
        return 2
    if z >= z_hip:
        return 3
    side = 0 if x > 0 else 1
    if z >= z_knee:
        return 10 + side
    if z >= z_ankle:
        return 12 + side
    return 14 + side


# ----------------------------------------------------------------------------
# Load raw parts
# ----------------------------------------------------------------------------

def tris_from_mesh(z, info):
    m = z.read_mesh(info["mesh"])
    pl = m["poly_len"]
    ls = m["poly_start"]
    loops = m["loops"]
    npoly = len(pl)
    tot = int(np.maximum(pl - 2, 0).sum())
    if tot == 0:
        return None, None
    T = np.empty((tot, 3), np.int32)
    k = 0
    for i in range(npoly):
        n = int(pl[i])
        if n < 3:
            continue
        base = ls[i]
        vs = loops[base:base + n]
        for j in range(1, n - 1):
            T[k] = (vs[0], vs[j], vs[j + 1])
            k += 1
    T = T[:k]
    M = info["obmat"]
    V = (m["verts"] @ M[:3, :3].T + M[:3, 3]).astype(np.float32)
    used = np.unique(T)
    remap = np.full(len(V), -1, np.int64)
    remap[used] = np.arange(len(used))
    return V[used], remap[T].astype(np.int32)


def fix_winding(info, V, T):
    """Mirrored objects (negative matrix determinant) flip triangle winding; undo that."""
    if T is not None and np.linalg.det(info["obmat"][:3, :3]) < 0:
        T = T[:, ::-1].copy()
    return V, T


def load_parts():
    """Return list of dicts: name, V (Blender world), F, kind."""
    parts = []
    if NPZ and os.path.exists(NPZ):
        d = np.load(NPZ)
        V, T = d["verts"], d["tris"]
        TP = d["tri_part"]
        names = json.loads(str(d["part_names"]))
        order = np.argsort(TP, kind="stable")
        Ts = T[order]; TPs = TP[order]
        bounds = np.searchsorted(TPs, np.arange(len(names) + 1))
        for pid, nm in enumerate(names):
            if nm.endswith(".g") or nm.endswith(".j"):
                continue
            t = Ts[bounds[pid]:bounds[pid + 1]]
            if len(t) == 0:
                continue
            used = np.unique(t)
            remap = np.full(len(V), -1, np.int64)
            remap[used] = np.arange(len(used))
            parts.append(dict(name=nm, V=V[used].astype(np.float32), F=remap[t].astype(np.int32), kind="muscle"))
        log(f"reused {NPZ}: {len(parts)} muscle parts")
        z = ZBlend(BLEND)
    else:
        z = ZBlend(BLEND)
        p, c = z.find_coll("4: Muscular system")
        objs = [o for o in z.coll_objects(p, True) if z.objs[o]["mesh"]]
        n_skip = 0
        for o in objs:
            info = z.objs[o]
            nm = info["name"]
            if nm.endswith(".g") or nm.endswith(".j"):
                n_skip += 1
                continue
            V, T = tris_from_mesh(z, info)
            if V is None:
                n_skip += 1
                continue
            V, T = fix_winding(info, V, T)
            parts.append(dict(name=nm, V=V, F=T, kind="muscle"))
        log(f"muscles: {len(parts)} parts kept ({n_skip} skipped: .g/.j/empty)")
    # eyes (sclera hemisphere; iris/pupil painted procedurally)
    p, c = z.find_coll("7: Nervous system & Sense organs")
    for o in z.coll_objects(p, True):
        info = z.objs[o]
        nm = info["name"]
        if info["mesh"] and nm.startswith("Posterior segment of eyeball"):
            V, T = tris_from_mesh(z, info)
            if V is not None:
                V, T = fix_winding(info, V, T)
                parts.append(dict(name=nm, V=V, F=T, kind="eye"))
    # teeth
    n_tooth = 0
    for o, info in z.objs.items():
        nm = info["name"]
        if info["mesh"] and TOOTH_RE.match(nm):
            V, T = tris_from_mesh(z, info)
            if V is not None:
                V, T = fix_winding(info, V, T)
                parts.append(dict(name=nm, V=V, F=T, kind="teeth"))
                n_tooth += 1
    log(f"added 2 eyeballs + {n_tooth} teeth, total parts {len(parts)}")
    return parts


def main():
    os.makedirs(TEX_DIR, exist_ok=True)
    os.makedirs("previews", exist_ok=True)
    os.makedirs("work", exist_ok=True)

    # ---------------- 1. load + recenter + convert to glTF Y-up ----------------
    parts = load_parts()
    V_all = np.vstack([p["V"] for p in parts])
    raw_tris = int(sum(len(p["F"]) for p in parts))
    raw_verts = int(len(V_all))
    head = V_all[V_all[:, 2] > V_all[:, 2].max() - 0.15]
    cx = float(head[:, 0].mean())
    zmin = float(V_all[:, 2].min())
    ymid = float(0.5 * (V_all[:, 1].min() + V_all[:, 1].max()))
    log(f"raw: parts={len(parts)} verts={raw_verts} tris={raw_tris} cx={cx:+.4f} zmin={zmin:.4f} ymid={ymid:+.4f}")

    def to_gl(P):
        out = np.empty_like(P)
        out[:, 0] = P[:, 0] - cx
        out[:, 1] = P[:, 2] - zmin
        out[:, 2] = -(P[:, 1] - ymid)
        return out

    for p in parts:
        cb = p["V"].mean(0)
        p["region"] = region_of(cb if p["kind"] == "muscle" else np.array([cb[0], cb[1], 1.59 if p["kind"] == "eye" else 1.53]))
        if p["kind"] in ("eye", "teeth"):
            p["region"] = 0
        p["cat"] = part_category(p["name"], p["kind"])
        col, rough = part_color_rough(p["name"], p["cat"])
        p["color"] = np.array(col, np.float32)
        p["rough"] = float(rough)
        p["Vgl"] = to_gl(p["V"]).astype(np.float64)
    height = float(V_all[:, 2].max() - zmin)
    log(f"height={height:.3f} m, torso centre x=0")

    # region stats
    from collections import Counter
    rc = Counter(p["region"] for p in parts)
    log("parts per region: " + ", ".join(f"{REGIONS[k]}:{v}" for k, v in sorted(rc.items())))
    cc = Counter(p["cat"] for p in parts)
    log("parts per category: " + str(dict(cc)))

    # ---------------- 2. decimation budget (per region, proportional to source tris) ----------------
    n_eye = sum(1 for p in parts if p["cat"] == "eye")
    n_teeth = sum(1 for p in parts if p["cat"] == "teeth")
    fixed = n_eye * EYE_TRIS + n_teeth * TOOTH_TRIS
    bscale = TARGET_TRIS / float(sum(REGION_BUDGET.values()))
    targets = {}
    for p in parts:
        t = len(p["F"])
        if p["cat"] == "eye":
            targets[p["name"]] = min(t, EYE_TRIS)
        elif p["cat"] == "teeth":
            targets[p["name"]] = min(t, TOOTH_TRIS)
    for reg in range(len(REGIONS)):
        rp = [p for p in parts if p["region"] == reg and p["cat"] not in ("eye", "teeth")]
        budget = REGION_BUDGET[reg] * bscale - sum(targets.get(p["name"], 0) for p in parts if p["region"] == reg and p["cat"] in ("eye", "teeth"))
        cap = CAP_BY_REGION.get(reg, DEFAULT_CAP)
        min_t = 8
        free = {p["name"]: p for p in rp}
        rem = float(max(budget, 0))
        while free:
            tw = sum(len(p["F"]) for p in free.values())
            if tw <= 0:
                break
            over = []
            for nm, p in free.items():
                a = rem * len(p["F"]) / tw
                if a > cap:
                    targets[nm] = cap; over.append(nm)
                elif a < min_t:
                    targets[nm] = min(len(p["F"]), min_t); over.append(nm)
            if not over:
                for nm, p in free.items():
                    targets[nm] = int(np.clip(round(rem * len(p["F"]) / tw), 1, len(p["F"])))
                break
            for nm in over:
                rem -= min(len(free[nm]["F"]), targets[nm])
                del free[nm]
            if rem <= 0:
                for nm, p in free.items():
                    targets[nm] = min(len(p["F"]), min_t)
                break
        for p in rp:
            targets[p["name"]] = min(len(p["F"]), targets.get(p["name"], len(p["F"])))
    planned = sum(targets[p["name"]] for p in parts)
    log(f"budget: planned tris={planned} (target {TARGET_TRIS}, bscale={bscale:.3f})")

    # ---------------- 3. per-part decimation (low + mid AO occluder) ----------------
    t0 = time.time()
    low_parts = []
    mid_V, mid_F, mid_off = [], [], 0
    for p in parts:
        t = len(p["F"])
        tg = targets[p["name"]]
        if tg < t and t > 12:
            try:
                p2, f2 = fs.simplify(p["Vgl"].astype(np.float32), p["F"].astype(np.int32),
                                     target_reduction=min(1.0 - tg / t, 0.995))
                p2 = np.asarray(p2, np.float64); f2 = np.asarray(f2, np.int64)
            except Exception as e:
                log(f"  simplify fail {p['name']}: {e}")
                p2, f2 = p["Vgl"], p["F"].astype(np.int64)
        else:
            p2, f2 = p["Vgl"], p["F"].astype(np.int64)
        # compact
        used = np.unique(f2)
        rm = np.full(len(p2), -1, np.int64); rm[used] = np.arange(len(used))
        p2 = p2[used]; f2 = rm[f2]
        flip = False
        low_parts.append(dict(p, P=p2, F=f2))
        # mid AO occluder (~4% of raw, cheap BVH)
        m_tg = max(4, int(round(t * 0.05)))
        if t > 30 and m_tg < t:
            try:
                mp, mf = fs.simplify(p["Vgl"].astype(np.float32), p["F"].astype(np.int32),
                                     target_reduction=min(1.0 - m_tg / t, 0.995))
                mp = np.asarray(mp, np.float64); mf = np.asarray(mf, np.int64)
                usedm = np.unique(mf); rmm = np.full(len(mp), -1, np.int64); rmm[usedm] = np.arange(len(usedm))
                mid_V.append(mp[usedm]); mid_F.append(rmm[mf] + mid_off); mid_off += len(usedm)
            except Exception:
                pass
    low_tris = sum(len(q["F"]) for q in low_parts)
    low_verts = sum(len(q["P"]) for q in low_parts)
    log(f"decimated in {time.time()-t0:.1f}s: {raw_tris} -> {low_tris} tris, {low_verts} verts (parts kept {len(low_parts)})")
    if mid_V:
        mid_V = np.vstack(mid_V); mid_F = np.vstack(mid_F)
        tm_ao = trimesh.Trimesh(vertices=mid_V, faces=mid_F, process=False)
        log(f"AO occluder mesh: {len(mid_F)} tris")
    else:
        tm_ao = None

    # combine low mesh
    P_lo = np.vstack([q["P"] for q in low_parts])
    F_lo = np.vstack([q["F"] + off for q, off in zip(low_parts, np.cumsum([0] + [len(q["P"]) for q in low_parts])[:-1])])
    V_col = np.vstack([np.tile(q["color"], (len(q["P"]), 1)) for q in low_parts]).astype(np.float32)
    V_rough = np.concatenate([np.full(len(q["P"]), q["rough"], np.float32) for q in low_parts])
    V_region = np.concatenate([np.full(len(q["P"]), q["region"], np.int8) for q in low_parts])
    V_cat = np.concatenate([np.full(len(q["P"]), CAT[q["cat"]], np.int8) for q in low_parts])
    log(f"low mesh: {len(F_lo)} tris {len(P_lo)} verts; bounds min={P_lo.min(0).round(3)} max={P_lo.max(0).round(3)}")

    # ---------------- 4. high-poly bake reference ----------------
    log("building high-poly reference")
    hi_V, hi_F, hi_col, hi_rough, hi_cat, hi_off = [], [], [], [], [], 0
    hi_N = []
    eye_centers = []
    for p in parts:
        V = p["Vgl"]; F = p["F"].astype(np.int64)
        hi_V.append(V); hi_F.append(F + hi_off)
        hi_col.append(np.tile(p["color"], (len(V), 1)))
        hi_rough.append(np.full(len(V), p["rough"], np.float32))
        hi_cat.append(np.full(len(V), CAT[p["cat"]], np.int8))
        n = vertex_normals_angle(V, F)
        hi_N.append(n)
        if p["cat"] == "eye":
            eye_centers.append(V.mean(0))
        hi_off += len(V)
    V_hi = np.vstack(hi_V).astype(np.float64)
    F_hi = np.vstack(hi_F).astype(np.int64)
    hi_col = np.vstack(hi_col).astype(np.float32)
    hi_rough = np.concatenate(hi_rough).astype(np.float32)
    hi_cat = np.concatenate(hi_cat).astype(np.int8)
    hi_N = np.vstack(hi_N).astype(np.float64)
    eye_centers = np.array(eye_centers, np.float64)
    log(f"high mesh: {len(F_hi)} tris {len(V_hi)} verts; eye centres {eye_centers.round(3).tolist()}")
    tm_hi = trimesh.Trimesh(vertices=V_hi, faces=F_hi, process=False)
    kdt = cKDTree(V_hi)

    # ---------------- 5. xatlas unwrap ----------------
    log("xatlas unwrap")
    atlas = xatlas.Atlas()
    atlas.add_mesh(P_lo.astype(np.float32), F_lo.astype(np.uint32))
    co = xatlas.ChartOptions()
    po = xatlas.PackOptions()
    po.resolution = ATLAS_RES
    po.padding = ATLAS_PAD
    po.bilinear = True
    po.bruteForce = False
    po.blockAlign = False
    po.rotate_charts = True
    t0 = time.time()
    atlas.generate(chart_options=co, pack_options=po)
    vm, idx, uv = atlas.get_mesh(0)
    vm = np.asarray(vm, np.int64); idx = np.asarray(idx, np.int64); uv = np.asarray(uv, np.float64)
    c_out = P_lo[vm][idx].mean(1); c_in = P_lo[F_lo].mean(1)
    err = np.abs(c_out - c_in).max()
    assert len(idx) == len(F_lo) and err < 1e-4, f"xatlas order mismatch {err}"
    log(f"  {atlas.chart_count} charts util={atlas.utilization:.3f} {time.time()-t0:.1f}s verts {len(P_lo)}->{len(vm)}")

    P_low = P_lo[vm]
    F_new = idx
    UV = uv
    N_orig = vertex_normals_angle(P_lo, F_lo)
    N_low = N_orig[vm]
    # repair zero / non-finite normals (degenerate decimated faces): take nearest valid one
    nbad = ~np.isfinite(N_low).all(1) | (np.linalg.norm(N_low, axis=1) < 1e-6)
    if nbad.any():
        good = np.nonzero(~nbad)[0]
        d, j = cKDTree(P_low[good]).query(P_low[nbad], k=1, workers=-1)
        N_low[nbad] = N_low[good[j]]
        log(f"  repaired {int(nbad.sum())} zero-length vertex normals")
    N_low /= np.maximum(np.linalg.norm(N_low, axis=1, keepdims=True), 1e-12)
    T_low = vertex_tangents(P_low, F_new, UV, N_low)
    reg_low = V_region[vm]
    cat_low = V_cat[vm]
    col_low = V_col[vm]

    # ---------------- 6. bake helpers ----------------
    def cast(orig, dirs):
        loc, iray, itri = tm_hi.ray.intersects_location(orig, dirs, multiple_hits=False)
        return np.asarray(loc, np.float64), np.asarray(iray, np.int64), np.asarray(itri, np.int64)

    def transfer(pos, nlow):
        n = len(pos)
        hit = np.zeros(n, bool)
        nhigh = np.zeros((n, 3)); col = np.zeros((n, 3)); rough = np.zeros(n); cat = np.zeros(n, np.int8)
        for sign in (1.0, -1.0):
            gidx = np.nonzero(~hit)[0]
            if not len(gidx):
                break
            orig = pos[gidx] + nlow[gidx] * (0.003 * sign)
            dirs = -nlow[gidx] * sign
            loc, ir, it = cast(orig, dirs)
            if len(ir):
                g = gidx[ir]
                tri = F_hi[it]
                b = barycentric(V_hi[tri], loc)
                hn = hi_N[tri]
                nn = b[:, 0:1] * hn[:, 0] + b[:, 1:2] * hn[:, 1] + b[:, 2:3] * hn[:, 2]
                nn /= np.maximum(np.linalg.norm(nn, axis=1, keepdims=True), 1e-12)
                fl = (nn * nlow[g]).sum(1) < 0
                nn[fl] = -nn[fl]
                hc = hi_col[tri]
                cc = b[:, 0:1] * hc[:, 0] + b[:, 1:2] * hc[:, 1] + b[:, 2:3] * hc[:, 2]
                hr = hi_rough[tri]
                rr = b[:, 0] * hr[:, 0] + b[:, 1] * hr[:, 1] + b[:, 2] * hr[:, 2]
                nhigh[g] = nn; col[g] = cc; rough[g] = rr; cat[g] = hi_cat[tri[:, 0]]; hit[g] = True
        miss = np.nonzero(~hit)[0]
        if len(miss):
            _, j = kdt.query(pos[miss], k=1, workers=-1)
            nhigh[miss] = hi_N[j]; col[miss] = hi_col[j]; rough[miss] = hi_rough[j]; cat[miss] = hi_cat[j]
        # eyes -> procedural sclera / iris / pupil
        em = cat == EYE
        if em.any():
            pe = pos[em]
            d2 = ((pe[:, None, :] - eye_centers[None, :, :]) ** 2).sum(-1)
            ci = np.argmin(d2, axis=1)
            d = pe - eye_centers[ci]
            r = np.sqrt(d[:, 0] ** 2 + d[:, 1] ** 2)
            f = d[:, 2]
            ang = np.arctan2(d[:, 1], d[:, 0])
            ec = np.empty((len(pe), 3))
            ec[:] = (0.86, 0.82, 0.79)
            vein = 0.5 + 0.5 * np.sin(ang * 13.0 + f * 120.0 + np.sin(ang * 5.0) * 2.0)
            mv = np.clip((vein - 0.70) / 0.30, 0, 1) * (f < 0.010)
            ec = ec * (1 - 0.45 * mv[:, None]) + np.array([0.52, 0.16, 0.14]) * 0.45 * mv[:, None]
            iris = (r < 0.0060) & (f > -0.002)
            t = np.clip(r / 0.0060, 0, 1)
            streak = 0.5 + 0.5 * np.sin(ang * 43.0 + t * 9.0)
            icol = np.outer(np.ones(len(pe)), np.array([0.32, 0.42, 0.47])) * (0.65 + 0.6 * streak[:, None])
            icol[t > 0.84] *= 0.30
            ec[iris] = np.clip(icol[iris], 0, 1)
            pupil = (r < 0.0021) & (f > -0.002)
            ec[pupil] = (0.012, 0.012, 0.016)
            col[em] = ec; rough[em] = 0.07; hi_cat_eye = True
        return nhigh, col, rough, cat

    def noise3(p):
        def h(a, b, c):
            s = np.sin(p[:, 0] * a + p[:, 1] * b + p[:, 2] * c) * 43758.5453
            return s - np.floor(s)
        return 0.5 * h(37.1, 51.7, 23.3) + 0.3 * h(119.3, 71.9, 173.1) + 0.2 * h(311.7, 191.9, 419.3)

    # ---------------- 7. bake basecolor + normal at ATLAS_RES ----------------
    log(f"rasterizing atlas {ATLAS_RES}")
    P_tri, N_tri, UV_tri = P_low[F_new], N_low[F_new], UV[F_new]
    tri_id, bary = rasterize_uv(UV_tri, ATLAS_RES)
    covered = tri_id >= 0
    ys, xs = np.nonzero(covered)
    tid = tri_id[ys, xs]
    w = bary[ys, xs].astype(np.float64)
    n_cov = len(tid)
    log(f"  coverage {covered.mean()*100:.1f}% ({n_cov} texels)")

    base_img = np.zeros((ATLAS_RES, ATLAS_RES, 3), np.float32)
    nrm_img = np.zeros((ATLAS_RES, ATLAS_RES, 3), np.float32)
    nrm_img[..., 0] = 0.5; nrm_img[..., 1] = 0.5; nrm_img[..., 2] = 1.0
    rough_img = np.zeros((ATLAS_RES, ATLAS_RES), np.float32)
    t0 = time.time()
    CH = 200000
    for s in range(0, n_cov, CH):
        e = min(s + CH, n_cov)
        pos, nlow, T, B = texel_geometry(P_tri, N_tri, UV_tri, tid[s:e], w[s:e])
        nhigh, col, rough, cat = transfer(pos, nlow)
        # colour mottling (skip eyes)
        m = noise3(pos)
        lf = 0.5 + 0.5 * np.sin(pos[:, 0] * 9.0 + pos[:, 1] * 7.0 + pos[:, 2] * 11.0)
        fac = ((0.86 + 0.26 * m) * (0.93 + 0.14 * lf)).astype(np.float32)
        non = cat != EYE
        col[non] = np.clip(col[non] * fac[non, None], 0, 1)
        # tangent-space normal
        T2, B2 = ortho_basis(nlow, T, B)
        nts = np.stack([np.sum(nhigh * T2, 1), np.sum(nhigh * B2, 1), np.sum(nhigh * nlow, 1)], axis=1)
        fl = nts[:, 2] < 0
        nts[fl] *= -1.0
        nts /= np.maximum(np.linalg.norm(nts, axis=1, keepdims=True), 1e-12)
        base_img[ys[s:e], xs[s:e]] = np.clip(col, 0, 1)
        nrm_img[ys[s:e], xs[s:e]] = np.clip(nts * 0.5 + 0.5, 0, 1)
        rough_img[ys[s:e], xs[s:e]] = rough
        if s == 0:
            log(f"  first chunk done {time.time()-t0:.1f}s")
    log(f"base+normal bake done in {time.time()-t0:.1f}s")

    # ---------------- 8. AO + ORM at AO_RES ----------------
    log(f"baking AO at {AO_RES}px, {AO_RAYS} rays, radius {AO_RADIUS} m")
    t0 = time.time()
    tri_id_a, bary_a = rasterize_uv(UV_tri, AO_RES)
    cov_a = tri_id_a >= 0
    ya, xa = np.nonzero(cov_a)
    tid_a = tri_id_a[ya, xa]
    w_a = bary_a[ya, xa].astype(np.float64)
    pos_a, nlow_a, T_a, B_a = texel_geometry(P_tri, N_tri, UV_tri, tid_a, w_a)
    nhigh_a, col_a, rough_a, _ = transfer(pos_a, nlow_a)
    T_a, B_a = ortho_basis(nhigh_a, T_a, B_a)
    rng = np.random.default_rng(7)
    rot = rng.uniform(0, 2 * np.pi, len(ya))
    golden = np.pi * (3.0 - np.sqrt(5.0))
    occ = np.zeros(len(ya), np.float64)
    orig = pos_a + nhigh_a * 0.010
    ray_mesh = tm_ao if tm_ao is not None else tm_hi
    for k in range(AO_RAYS):
        r = np.sqrt((k + 0.5) / AO_RAYS)
        th = k * golden + rot
        dx = r * np.cos(th); dy = r * np.sin(th)
        dz = np.sqrt(np.maximum(1.0 - r * r, 0.0))
        dirs = T_a * dx[:, None] + B_a * dy[:, None] + nhigh_a * dz
        dirs /= np.maximum(np.linalg.norm(dirs, axis=1, keepdims=True), 1e-12)
        loc, ir, it = ray_mesh.ray.intersects_location(orig, dirs, multiple_hits=False)
        if len(ir):
            d = np.linalg.norm(loc - orig[ir], axis=1)
            wgt = np.clip(1.0 - d / AO_RADIUS, 0.0, 1.0) ** 1.5
            np.add.at(occ, ir, wgt)
        if k == 0:
            log(f"  AO ray 0 done {time.time()-t0:.1f}s ({len(ir)} hits of {len(ya)} rays)")
    ao_vals = np.clip(1.0 - (occ / AO_RAYS) * AO_GAIN, 0.10, 1.0)
    ao_img = np.ones((AO_RES, AO_RES), np.float32)
    ao_img[ya, xa] = ao_vals.astype(np.float32)
    rough_small = np.full((AO_RES, AO_RES), 0.45, np.float32)
    rough_small[ya, xa] = rough_a.astype(np.float32)
    log(f"  AO done {time.time()-t0:.1f}s mean={ao_vals.mean():.3f} p5={np.percentile(ao_vals,5):.2f} p95={np.percentile(ao_vals,95):.2f}")
    ao_img = dilate(ao_img, cov_a, fill=1.0)
    rough_small = dilate(rough_small, cov_a, fill=0.45)
    ao_img = np.clip(ao_img, 0, 1)

    # ---------------- 9. dilate + save textures ----------------
    log("dilating gutters + saving textures")
    fill_col = np.array([0.40, 0.16, 0.14], np.float32)
    base_full = dilate(base_img, covered, fill=tuple(fill_col))
    nrm_full = dilate(nrm_img, covered, fill=(0.5, 0.5, 1.0))
    nv_ = nrm_full * 2.0 - 1.0
    nv_ /= np.maximum(np.linalg.norm(nv_, axis=2, keepdims=True), 1e-6)
    nrm_full = np.clip(nv_ * 0.5 + 0.5, 0, 1)

    base_u8 = np.clip(base_full * 255.0 + 0.5, 0, 255).astype(np.uint8)
    nrm_u8 = np.clip(nrm_full * 255.0 + 0.5, 0, 255).astype(np.uint8)
    orm = np.zeros((AO_RES, AO_RES, 3), np.float32)
    orm[..., 0] = ao_img; orm[..., 1] = rough_small; orm[..., 2] = 0.0
    orm_u8 = np.clip(orm * 255.0 + 0.5, 0, 255).astype(np.uint8)
    p_base, p_nrm, p_orm = png_bytes(base_u8), png_bytes(nrm_u8), png_bytes(orm_u8)
    for fname, data in (("npc_anatomy_basecolor.png", p_base), ("npc_anatomy_normal.png", p_nrm), ("npc_anatomy_orm.png", p_orm)):
        with open(os.path.join(TEX_DIR, fname), "wb") as f:
            f.write(data)
        log(f"  {fname}: {len(data)/1024:.0f} KB")
    # preview sheets
    sheet = Image.new("RGB", (ATLAS_RES, ATLAS_RES // 2), (0, 0, 0))
    sheet.paste(Image.fromarray(base_u8).resize((ATLAS_RES // 2, ATLAS_RES // 2), Image.LANCZOS), (0, 0))
    sheet.paste(Image.fromarray(nrm_u8).resize((ATLAS_RES // 2, ATLAS_RES // 2), Image.LANCZOS), (ATLAS_RES // 2, 0))
    sheet.save("previews/npc_atlas_basecolor_normal.png")
    Image.fromarray(orm_u8).save("previews/npc_atlas_orm.png")

    # ---------------- 10. export GLB ----------------
    log("writing GLB")
    g = GLBWriter("Freebuff Z-Anatomy NPC pipeline")
    sampler = g.add_sampler()
    img_base = g.add_image_png(p_base, "NPC_BaseColor")
    img_nrm = g.add_image_png(p_nrm, "NPC_Normal")
    img_orm = g.add_image_png(p_orm, "NPC_ORM")
    tex_base = g.add_texture(img_base, sampler, "BaseColor")
    tex_nrm = g.add_texture(img_nrm, sampler, "Normal")
    tex_orm = g.add_texture(img_orm, sampler, "ORM")
    mat = g.add_material({
        "name": "NPC_Atlas",
        "pbrMetallicRoughness": {
            "baseColorFactor": [1.0, 1.0, 1.0, 1.0],
            "baseColorTexture": {"index": tex_base},
            "metallicFactor": 1.0,
            "roughnessFactor": 1.0,
            "metallicRoughnessTexture": {"index": tex_orm},
        },
        "normalTexture": {"index": tex_nrm, "scale": 1.0},
        "occlusionTexture": {"index": tex_orm, "strength": 1.0},
        "alphaMode": "OPAQUE",
        "doubleSided": False,
    })
    tan_acc = g.add_accessor(T_low.astype(np.float32), 5126, "VEC4", 34962)
    color_rgba = np.empty((len(P_low), 4), np.uint8)
    color_rgba[:, :3] = 255
    color_rgba[:, 3] = reg_low.astype(np.uint8)
    col_acc = g.add_accessor(color_rgba, 5121, "VEC4", 34962, normalized=True)
    prim = g.add_primitive(P_low, N_low, UV, F_new, mat, extra_attrs={"TANGENT": tan_acc, "COLOR_0": col_acc})
    mesh_i = g.add_mesh([prim], "NPC_Body")
    node_i = g.add_node({"name": "NPC", "mesh": mesh_i,
                         "extras": {"vertexColorAlpha": "body region id / 255 (see quest/npc_body_regions.json)"}})
    g.scene_extras = {
        "units": "metres, Y-up, feet at y=0, facing +Z, centred on X",
        "height_m": round(height, 3),
        "boundsMin": [float(x) for x in P_low.min(0)],
        "boundsMax": [float(x) for x in P_low.max(0)],
        "bodyRegions": "COLOR_0 = (1,1,1, regionId/255); region ids in quest/npc_body_regions.json",
        "source": "Z-Anatomy (Gauthier Kervyn et al.), muscular system collection; CC BY-SA 4.0 + BodyParts3D",
    }
    glb_path = os.path.join(OUT_DIR, "npc_anatomy_quest.glb")
    total = g.write(glb_path, [node_i], "NPC")
    log(f"  GLB: {glb_path} ({total/1024:.0f} KB)")

    # region map json (vertex counts per region)
    reg_vert = {i: int((reg_low == i).sum()) for i in range(len(REGIONS))}
    reg_tri = {}
    tri_reg_votes = reg_low[F_new]
    for i in range(len(REGIONS)):
        reg_tri[i] = int(((tri_reg_votes == i).sum(axis=1) >= 2).sum())
    reg_json = {
        "note": "COLOR_0 of NPC_Body is RGBA ubyte normalized: RGB=255 (white, no tint), A = region id / 255. Read the region as round(vertexColor.a * 255).",
        "coordinateSystem": "glTF: metres, Y-up, NPC faces +Z, NPC left side = +X",
        "regions": [
            {"id": i, "name": REGIONS[i], "zone": ZONES[i], "side": ("L" if REGIONS[i].endswith("_L") else "R" if REGIONS[i].endswith("_R") else "center"),
             "testColor": [round(c, 3) for c in REGION_TEST_RGB[i]], "verts": reg_vert[i], "tris": reg_tri[i]}
            for i in range(len(REGIONS))
        ],
    }
    with open(os.path.join(OUT_DIR, "npc_body_regions.json"), "w") as f:
        json.dump(reg_json, f, indent=2)

    # stats
    stats = {
        "source": {
            "file": "Z-Anatomy.zip / Startup.blend (Blender 3.5)",
            "objects_total": 7184, "mesh_objects_total": 4569,
            "muscular_system_mesh_objects": 789, "muscular_system_mesh_objects_with_faces": 670,
            "raw_tris": raw_tris, "raw_verts": raw_verts,
            "parts_used": len(parts), "eyes": n_eye, "teeth": n_teeth,
            "textures": 0, "materials_in_source": 188,
        },
        "optimized": {
            "tris": int(len(F_new)), "verts": int(len(P_low)),
            "drawCalls": 1, "primitives": 1, "materials": 1,
            "charts": int(atlas.chart_count), "atlasUtilization": round(float(atlas.utilization), 3),
            "atlasRes": ATLAS_RES, "aoRes": AO_RES,
            "height_m": round(height, 3),
            "boundsMin": [round(float(x), 3) for x in P_low.min(0)],
            "boundsMax": [round(float(x), 3) for x in P_low.max(0)],
            "textures_kb": {"basecolor": len(p_base) // 1024, "normal": len(p_nrm) // 1024, "orm": len(p_orm) // 1024},
            "glb_kb": total // 1024,
            "regions": {REGIONS[i]: {"verts": reg_vert[i], "tris": reg_tri[i]} for i in range(len(REGIONS))},
        },
    }
    with open(os.path.join(OUT_DIR, "npc_build_stats.json"), "w") as f:
        json.dump(stats, f, indent=2)

    # also save low mesh + region colours for the region preview renderer
    np.savez_compressed("work/npc_low_region_preview.npz", P=P_low.astype(np.float32), F=F_new.astype(np.int32),
                        region=reg_low.astype(np.int8))
    log("stats: " + json.dumps(stats["optimized"])[:400])
    log("NPC BUILD COMPLETE")


if __name__ == "__main__":
    main()
