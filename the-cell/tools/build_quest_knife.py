"""Build Quest 3S knife from the Thingiverse print OBJ (thing:7129012, 3D-mon).

Raw OBJ: 1,096,528 verts / 2,193,056 tris, millimetres, no UVs, no normals, no material.
Stages: load -> orient to grip origin -> decimate to ~2k tris -> xatlas unwrap ->
        bake normal/AO/basecolor/ORM from the high-poly mesh with procedural materials -> GLB.
LICENSE WARNING: source is CC BY-NC-ND (non-commercial, no derivatives).
Run: python tools/build_quest_knife.py
"""
import json
import os
import sys
import time

import numpy as np
from PIL import Image
from scipy import ndimage
from scipy.spatial import cKDTree
import trimesh
import fast_simplification as fs
import xatlas

sys.path.insert(0, os.path.dirname(__file__))
from knife_common import load_obj
from glb_writer import GLBWriter
from build_quest_cell import (vertex_normals_angle, vertex_tangents, rasterize_uv,
                              texel_geometry, ortho_basis, barycentric, dilate, png_bytes)

RAW = "raw/knife/OBJ_Standard_Issue_knife_3Demon.obj"
OUT_DIR = os.environ.get("OUT_DIR", "quest")
TEX_DIR = os.path.join(OUT_DIR, "textures")
ATLAS_RES = int(os.environ.get("ATLAS_RES", 1024))
TARGET_TRIS = int(os.environ.get("KNIFE_TARGET", 2000))
AO_RES = 512
AO_RAYS = 16


def log(m):
    print(f"[{time.strftime('%H:%M:%S')}] {m}", flush=True)


def noise3(p, freq=1.0):
    def h(a, b, c):
        s = np.sin(p[:, 0] * a * freq + p[:, 1] * b * freq + p[:, 2] * c * freq) * 43758.5453
        return s - np.floor(s)
    return 0.5 * h(37.1, 51.7, 23.3) + 0.3 * h(119.3, 71.9, 173.1) + 0.2 * h(311.7, 191.9, 419.3)


def main():
    os.makedirs(TEX_DIR, exist_ok=True)
    os.makedirs("previews", exist_ok=True)
    os.makedirs("work", exist_ok=True)
    # ---------------- 1. load raw OBJ ----------------
    Vr, Fr, ngons = load_obj(RAW)
    log(f"raw OBJ: {len(Vr)} verts, {len(Fr)} tris, ngons={ngons}, {int(os.path.getsize(RAW)/1e6)} MB")
    # raw mm, X = length (tip at -X), Y = thickness, Z = blade width direction
    # grip centre from the handle slices (raw x -488..-349, yc 195.5, zc 533)
    Vm = Vr.astype(np.float64) * 0.001
    grip = np.array([-0.430, 0.1955, 0.533])
    # rotation (det +1): new = (dz, -dx, -dy) -> blade +Y, blade width along X, thickness along Z
    def xform(V):
        d = V - grip
        return np.stack([d[:, 2], -d[:, 0], -d[:, 1]], axis=1)
    P_hi = xform(Vm)
    F_hi = Fr.astype(np.int64).copy()
    log(f"glTF space bounds min={P_hi.min(0).round(3)} max={P_hi.max(0).round(3)} size={np.ptp(P_hi,axis=0).round(3)}")

    # ---------------- 2. decimate (two stages: the simplifier stops well short of 99.9% in one pass) ----------------
    t0 = time.time()
    p1, f1 = fs.simplify(P_hi.astype(np.float32), F_hi.astype(np.int32), target_reduction=0.97)
    p1 = np.asarray(p1, np.float64); f1 = np.asarray(f1, np.int64)
    log(f"  stage 1: {len(F_hi)} -> {len(f1)} tris ({time.time()-t0:.1f}s)")
    P_lo, F_lo = p1, f1
    for _ in range(3):
        if len(F_lo) <= TARGET_TRIS * 1.15:
            break
        red = min(1.0 - TARGET_TRIS / len(F_lo), 0.97)
        p2, f2 = fs.simplify(P_lo.astype(np.float32), F_lo.astype(np.int32), target_reduction=red)
        P_lo = np.asarray(p2, np.float64); F_lo = np.asarray(f2, np.int64)
        log(f"  stage n: -> {len(F_lo)} tris ({time.time()-t0:.1f}s)")
    used = np.unique(F_lo); rm = np.full(len(P_lo), -1, np.int64); rm[used] = np.arange(len(used))
    P_lo = P_lo[used]; F_lo = rm[F_lo]
    # the decimator shortens the thin blade tip and pommel; stretch Y back to the source bounds
    y_top_src, y_bot_src = float(P_hi[:, 1].max()), float(P_hi[:, 1].min())
    y_top, y_bot = float(P_lo[:, 1].max()), float(P_lo[:, 1].min())
    ky_top = y_top_src / y_top
    ky_bot = y_bot_src / y_bot
    P_lo[:, 1] *= np.where(P_lo[:, 1] > 0, ky_top, ky_bot)
    log(f"decimated {len(F_hi)} -> {len(F_lo)} tris, {len(P_lo)} verts in {time.time()-t0:.1f}s; "
        f"Y stretch top x{ky_top:.3f} bottom x{ky_bot:.3f} -> length {np.ptp(P_lo[:,1]):.3f} m")

    # ---------------- 3. high-poly normals + KD tree ----------------
    hi_N = vertex_normals_angle(P_hi, F_hi)
    kdt = cKDTree(P_hi)
    log("built high KD-tree")

    # ---------------- 4. xatlas ----------------
    atlas = xatlas.Atlas()
    atlas.add_mesh(P_lo.astype(np.float32), F_lo.astype(np.uint32))
    co = xatlas.ChartOptions(); po = xatlas.PackOptions()
    po.resolution = ATLAS_RES; po.padding = 4; po.bilinear = True
    po.bruteForce = False; po.blockAlign = False; po.rotate_charts = True
    atlas.generate(chart_options=co, pack_options=po)
    vm, idx, uv = atlas.get_mesh(0)
    vm = np.asarray(vm, np.int64); idx = np.asarray(idx, np.int64); uv = np.asarray(uv, np.float64)
    c_out = P_lo[vm][idx].mean(1); c_in = P_lo[F_lo].mean(1)
    assert len(idx) == len(F_lo) and np.abs(c_out - c_in).max() < 1e-4
    log(f"xatlas: {atlas.chart_count} charts util={atlas.utilization:.3f} verts {len(P_lo)}->{len(vm)}")
    P_low = P_lo[vm]; F_new = idx; UV = uv
    N_orig = vertex_normals_angle(P_lo, F_lo)
    N_low = N_orig[vm]
    nbad = ~np.isfinite(N_low).all(1) | (np.linalg.norm(N_low, axis=1) < 1e-6)
    if nbad.any():
        good = np.nonzero(~nbad)[0]
        _, j = cKDTree(P_low[good]).query(P_low[nbad], k=1, workers=-1)
        N_low[nbad] = N_low[good[j]]
        log(f"  repaired {int(nbad.sum())} zero normals")
    N_low /= np.maximum(np.linalg.norm(N_low, axis=1, keepdims=True), 1e-12)
    T_low = vertex_tangents(P_low, F_new, UV, N_low)

    # ---------------- 5. material by region (position along blade axis Y) ----------------
    # y ranges (m): pommel/handle <= 0.056, guard 0.056..0.100, blade >= 0.100 (tip ~0.434)
    Y_HANDLE, Y_GUARD, Y_BLADE = 0.060, 0.108, 0.108

    def material(pos, n):
        npts = len(pos)
        col = np.zeros((npts, 3)); rough = np.zeros(npts); metal = np.zeros(npts)
        y = pos[:, 1]
        m = noise3(pos, 1.0)            # large
        f = noise3(pos, 6.0)            # fine
        # --- handle: dark grooved polymer ---
        hm = y < Y_HANDLE
        rib = 0.5 + 0.5 * np.sin(y * 900.0)
        hc = np.outer(np.ones(npts), np.array([0.080, 0.084, 0.090]))
        hc = hc * (0.80 + 0.25 * f)[:, None] * (0.90 + 0.16 * rib)[:, None]
        col[hm] = hc[hm]; rough[hm] = 0.74 + 0.10 * m[hm]; metal[hm] = 0.02
        # --- guard: dark steel ---
        gm = (y >= Y_HANDLE) & (y < Y_BLADE) | ((y > -0.02) & (y < Y_HANDLE) & (np.abs(pos[:, 0]) > 0.030))
        gc = np.outer(np.ones(npts), np.array([0.36, 0.38, 0.40])) * (0.85 + 0.30 * f)[:, None]
        col[gm] = gc[gm]; rough[gm] = 0.36 + 0.10 * m[gm]; metal[gm] = 0.90
        # --- blade: steel, brighter ground edge on -X side ---
        bm = y >= Y_BLADE
        bc = np.outer(np.ones(npts), np.array([0.52, 0.54, 0.57])) * (0.86 + 0.24 * f)[:, None]
        # edge bevel: outer 7 mm on the cutting-edge side (x < -0.018)
        edge = np.clip((-0.014 - pos[:, 0]) / 0.010, 0.0, 1.0)
        bc = bc * (1 - 0.55 * edge[:, None]) + np.array([0.82, 0.84, 0.86]) * (0.55 * edge[:, None])
        # fuller/groove darkening: near centre of flat
        groove = np.exp(-((pos[:, 0] - 0.008) / 0.010) ** 2) * (np.abs(n[:, 2]) > 0.7)
        bc *= (1.0 - 0.45 * groove)[:, None]
        col[bm] = np.clip(bc[bm], 0, 1)
        rough[bm] = np.clip(0.30 - 0.12 * edge[bm] + 0.10 * m[bm], 0.08, 0.8)
        metal[bm] = 0.95
        return np.clip(col, 0, 1), np.clip(rough, 0.05, 1), np.clip(metal, 0, 1)

    # ---------------- 6. bake basecolor + normal at ATLAS_RES ----------------
    P_tri, N_tri, UV_tri = P_low[F_new], N_low[F_new], UV[F_new]
    tri_id, bary = rasterize_uv(UV_tri, ATLAS_RES)
    covered = tri_id >= 0
    ys, xs = np.nonzero(covered)
    tid = tri_id[ys, xs]; w = bary[ys, xs].astype(np.float64)
    log(f"atlas {ATLAS_RES}: coverage {covered.mean()*100:.1f}% ({len(tid)} texels)")
    base_img = np.zeros((ATLAS_RES, ATLAS_RES, 3), np.float32)
    nrm_img = np.zeros((ATLAS_RES, ATLAS_RES, 3), np.float32)
    nrm_img[..., 0] = 0.5; nrm_img[..., 1] = 0.5; nrm_img[..., 2] = 1.0
    CH = 150000
    for s in range(0, len(tid), CH):
        e = min(s + CH, len(tid))
        pos, nlow, T, B = texel_geometry(P_tri, N_tri, UV_tri, tid[s:e], w[s:e])
        _, j = kdt.query(pos, k=1, workers=-1)
        nhigh = hi_N[j]
        fl = (nhigh * nlow).sum(1) < 0
        nhigh[fl] *= -1.0
        col, rough, metal = material(pos, nhigh)
        T2, B2 = ortho_basis(nlow, T, B)
        nts = np.stack([np.sum(nhigh * T2, 1), np.sum(nhigh * B2, 1), np.sum(nhigh * nlow, 1)], axis=1)
        f2 = nts[:, 2] < 0
        nts[f2] *= -1.0
        nts /= np.maximum(np.linalg.norm(nts, axis=1, keepdims=True), 1e-12)
        base_img[ys[s:e], xs[s:e]] = col
        nrm_img[ys[s:e], xs[s:e]] = np.clip(nts * 0.5 + 0.5, 0, 1)
    log("base + normal baked")

    # ---------------- 7. AO + ORM at AO_RES (occluder = low mesh itself) ----------------
    tri_id_a, bary_a = rasterize_uv(UV_tri, AO_RES)
    cov_a = tri_id_a >= 0
    ya, xa = np.nonzero(cov_a)
    tid_a = tri_id_a[ya, xa]; w_a = bary_a[ya, xa].astype(np.float64)
    pos_a, nlow_a, T_a, B_a = texel_geometry(P_tri, N_tri, UV_tri, tid_a, w_a)
    _, j = kdt.query(pos_a, k=1, workers=-1)
    nhi_a = hi_N[j]
    fl = (nhi_a * nlow_a).sum(1) < 0
    nhi_a[fl] *= -1.0
    col_a, rough_a, metal_a = material(pos_a, nhi_a)
    T_a, B_a = ortho_basis(nhi_a, T_a, B_a)
    tm_low = trimesh.Trimesh(vertices=P_low, faces=F_new, process=False)
    rng = np.random.default_rng(3)
    rot = rng.uniform(0, 2 * np.pi, len(ya))
    golden = np.pi * (3.0 - np.sqrt(5.0))
    occ = np.zeros(len(ya)); R = 0.045
    orig = pos_a + nhi_a * 0.0025
    for k in range(AO_RAYS):
        r = np.sqrt((k + 0.5) / AO_RAYS); th = k * golden + rot
        dx = r * np.cos(th); dy = r * np.sin(th); dz = np.sqrt(np.maximum(1 - r * r, 0))
        dirs = T_a * dx[:, None] + B_a * dy[:, None] + nhi_a * dz
        dirs /= np.maximum(np.linalg.norm(dirs, axis=1, keepdims=True), 1e-12)
        loc, ir, it = tm_low.ray.intersects_location(orig, dirs, multiple_hits=False)
        if len(ir):
            d = np.linalg.norm(loc - orig[ir], axis=1)
            wgt = np.clip(1 - d / R, 0.0, 1.0) ** 1.5
            np.add.at(occ, ir, wgt)
    ao_vals = np.clip(1.0 - (occ / AO_RAYS) * 1.1, 0.25, 1.0)
    ao_img = np.ones((AO_RES, AO_RES), np.float32); ao_img[ya, xa] = ao_vals
    rough_small = np.full((AO_RES, AO_RES), 0.5, np.float32); rough_small[ya, xa] = rough_a
    metal_small = np.zeros((AO_RES, AO_RES), np.float32); metal_small[ya, xa] = metal_a
    log(f"AO baked: mean={ao_vals.mean():.3f}")
    ao_img = dilate(ao_img, cov_a, fill=1.0)
    rough_small = dilate(rough_small, cov_a, fill=0.5)
    metal_small = dilate(metal_small, cov_a, fill=0.0)

    # ---------------- 8. dilate + save textures ----------------
    base_full = dilate(base_img, covered, fill=(0.07, 0.07, 0.08))
    nrm_full = dilate(nrm_img, covered, fill=(0.5, 0.5, 1.0))
    nv_ = nrm_full * 2 - 1
    nv_ /= np.maximum(np.linalg.norm(nv_, axis=2, keepdims=True), 1e-6)
    nrm_full = np.clip(nv_ * 0.5 + 0.5, 0, 1)
    base_u8 = np.clip(base_full * 255 + 0.5, 0, 255).astype(np.uint8)
    nrm_u8 = np.clip(nrm_full * 255 + 0.5, 0, 255).astype(np.uint8)
    orm = np.stack([ao_img, rough_small, metal_small], axis=-1)
    orm_u8 = np.clip(orm * 255 + 0.5, 0, 255).astype(np.uint8)
    p_base, p_nrm, p_orm = png_bytes(base_u8), png_bytes(nrm_u8), png_bytes(orm_u8)
    for fn, data in (("knife_basecolor.png", p_base), ("knife_normal.png", p_nrm), ("knife_orm.png", p_orm)):
        open(os.path.join(TEX_DIR, fn), "wb").write(data)
        log(f"  {fn}: {len(data)/1024:.0f} KB")
    sheet = Image.new("RGB", (ATLAS_RES * 3, ATLAS_RES), (0, 0, 0))
    for i, arr in enumerate((base_u8, nrm_u8, orm_u8)):
        sheet.paste(Image.fromarray(arr), (i * ATLAS_RES, 0))
    sheet.save("previews/knife_atlas_sheet.png")

    # ---------------- 9. export GLB ----------------
    w = GLBWriter("Freebuff Thingiverse knife pipeline")
    sampler = w.add_sampler()
    tb_ = w.add_image_png(p_base, "Knife_BaseColor")
    tn_ = w.add_image_png(p_nrm, "Knife_Normal")
    to_ = w.add_image_png(p_orm, "Knife_ORM")
    tb, tn, to = w.add_texture(tb_, sampler, "BaseColor"), w.add_texture(tn_, sampler, "Normal"), w.add_texture(to_, sampler, "ORM")
    mat = w.add_material({
        "name": "Knife_Atlas",
        "pbrMetallicRoughness": {"baseColorFactor": [1, 1, 1, 1], "baseColorTexture": {"index": tb},
                                 "metallicFactor": 1.0, "roughnessFactor": 1.0, "metallicRoughnessTexture": {"index": to}},
        "normalTexture": {"index": tn, "scale": 1.0},
        "occlusionTexture": {"index": to, "strength": 1.0},
        "alphaMode": "OPAQUE", "doubleSided": False,
    })
    tan_acc = w.add_accessor(T_low.astype(np.float32), 5126, "VEC4", 34962)
    prim_i = w.add_primitive(P_low.astype(np.float32), N_low.astype(np.float32), UV.astype(np.float32), F_new, mat,
                             extra_attrs={"TANGENT": tan_acc})
    mesh_i = w.add_mesh([prim_i], "CombatKnife")
    node_i = w.add_node({"name": "CombatKnife", "mesh": mesh_i})
    w.scene_extras = {
        "units": "metres, Y-up, origin at grip centre, blade tip at +Y (source is 1:1 cosplay prop scale, 51.4 cm)",
        "boundsMin": [round(float(x), 4) for x in P_low.min(0)],
        "boundsMax": [round(float(x), 4) for x in P_low.max(0)],
        "length_m": round(float(np.ptp(P_low[:, 1])), 4),
        "source": "Combat Knife - Standard Issue by 3D-mon (3Demon), thingiverse.com/thing:7129012, CC BY-NC-ND",
        "licenseWarning": "CC BY-NC-ND: non-commercial, no derivatives - replace before any commercial release",
    }
    out = os.path.join(OUT_DIR, "knife_quest.glb")
    total = w.write(out, [node_i], "Knife")
    log(f"GLB: {out} ({total/1024:.0f} KB)")
    stats = {
        "source": {"file": "OBJ_Standard_Issue_knife_3Demon.obj (88.8 MB)", "tris": int(len(F_hi)), "verts": int(len(P_hi)),
                   "uvs": 0, "normals": 0, "materials": 0, "units": "mm", "size_mm": [514.2, 38.5, 86.3],
                   "license": "CC BY-NC-ND (Attribution-NonCommercial-NoDerivatives)"},
        "optimized": {"tris": int(len(F_new)), "verts": int(len(P_low)), "drawCalls": 1, "materials": 1,
                      "textureRes": ATLAS_RES, "charts": int(atlas.chart_count), "atlasUtilization": round(float(atlas.utilization), 3),
                      "length_m": round(float(np.ptp(P_low[:, 1])), 4),
                      "boundsMin": [round(float(x), 4) for x in P_low.min(0)],
                      "boundsMax": [round(float(x), 4) for x in P_low.max(0)],
                      "textures_kb": {"basecolor": len(p_base) // 1024, "normal": len(p_nrm) // 1024, "orm": len(p_orm) // 1024},
                      "glb_kb": total // 1024},
    }
    with open(os.path.join(OUT_DIR, "knife_build_stats.json"), "w") as f:
        json.dump(stats, f, indent=2)
    log("KNIFE BUILD COMPLETE")


if __name__ == "__main__":
    main()
