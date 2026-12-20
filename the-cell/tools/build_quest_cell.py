"""Build the Quest 3S-ready padded cell from the raw OBJ.

Stages: load -> clean/decimate -> xatlas unwrap -> bake (normal, AO, colour/ORM) -> export GLB + PNGs.
Run:  python tools/build_quest_cell.py
"""
import io
import json
import os
import sys
import time

import numpy as np
from PIL import Image
from scipy import ndimage
import trimesh
import fast_simplification as fs
import xatlas

sys.path.insert(0, os.path.dirname(__file__))
from cell_common import load_raw_obj, connected_components, compact, SCALE
from glb_writer import GLBWriter

# ----------------------------------------------------------------------------
# Config
# ----------------------------------------------------------------------------
SHELL_TARGET_TRIS = 8000
DOOR_TARGET_TRIS = 360
BULB_TARGET_TRIS = 140
ATLAS_RES = int(os.environ.get("ATLAS_RES", 2048))
ATLAS_PAD = 4
AO_RES = int(os.environ.get("AO_RES", 1024))
AO_RAYS = 24
AO_RADIUS = 0.45
AO_BIAS = 0.004
AO_GAIN = 1.55
OUT_DIR = os.environ.get("OUT_DIR", "quest")
TEX_DIR = os.path.join(OUT_DIR, "textures")

# sRGB base colours from the source MTL (Kd * 255)
COL_CELL = np.array([0.6039, 0.8275, 0.7451])  # cell_colour
COL_HANDLE = np.array([0.7373, 0.7373, 0.7373])  # Handle
ROUGH_CELL, METAL_CELL = 0.55, 0.0
ROUGH_HANDLE, METAL_HANDLE = 0.38, 0.9

CELL = 0
HANDLE = 1


def log(msg):
    print(f"[{time.strftime('%H:%M:%S')}] {msg}", flush=True)


# ----------------------------------------------------------------------------
# Geometry helpers
# ----------------------------------------------------------------------------
def vertex_normals_angle(P, F):
    a, b, c = P[F[:, 0]], P[F[:, 1]], P[F[:, 2]]
    fn = np.cross(b - a, c - a)
    fn /= np.maximum(np.linalg.norm(fn, axis=1, keepdims=True), 1e-12)

    def ang(u, v):
        u = u / np.maximum(np.linalg.norm(u, axis=1, keepdims=True), 1e-12)
        v = v / np.maximum(np.linalg.norm(v, axis=1, keepdims=True), 1e-12)
        return np.arccos(np.clip((u * v).sum(1), -1.0, 1.0))

    w0 = ang(b - a, c - a)[:, None]
    w1 = ang(c - b, a - b)[:, None]
    w2 = ang(a - c, b - c)[:, None]
    N = np.zeros_like(P)
    np.add.at(N, F[:, 0], fn * w0)
    np.add.at(N, F[:, 1], fn * w1)
    np.add.at(N, F[:, 2], fn * w2)
    N /= np.maximum(np.linalg.norm(N, axis=1, keepdims=True), 1e-12)
    return N


def vertex_tangents(P, F, UV, N):
    """glTF per-vertex tangents (vec4): xyz = +U direction, w = bitangent handedness."""
    p0, p1, p2 = P[F[:, 0]], P[F[:, 1]], P[F[:, 2]]
    u0, u1, u2 = UV[F[:, 0]], UV[F[:, 1]], UV[F[:, 2]]
    e1, e2 = p1 - p0, p2 - p0
    d1, d2 = u1 - u0, u2 - u0
    det = d1[:, 0] * d2[:, 1] - d2[:, 0] * d1[:, 1]
    det = np.where(np.abs(det) < 1e-14, 1e-14, det)
    T = (e1 * d2[:, 1:2] - e2 * d1[:, 1:2]) / det[:, None]   # dP/du
    B = (e2 * d1[:, 0:1] - e1 * d2[:, 0:1]) / det[:, None]   # dP/dv
    area = 0.5 * np.linalg.norm(np.cross(e1, e2), axis=1)[:, None]
    T = T * area
    B = B * area
    Ta = np.zeros_like(P)
    Ba = np.zeros_like(P)
    for k in range(3):
        np.add.at(Ta, F[:, k], T)
        np.add.at(Ba, F[:, k], B)
    t = Ta - N * np.sum(N * Ta, axis=1, keepdims=True)
    ln = np.linalg.norm(t, axis=1, keepdims=True)
    t = t / np.maximum(ln, 1e-12)
    bad = ln[:, 0] < 1e-8
    if bad.any():
        # fallback: any direction perpendicular to N
        ref = np.tile(np.array([1.0, 0.0, 0.0]), (int(bad.sum()), 1))
        ref = np.where(np.abs(N[bad, 0:1]) > 0.9, np.array([0.0, 1.0, 0.0]), ref)
        fb = np.cross(N[bad], ref)
        fb /= np.maximum(np.linalg.norm(fb, axis=1, keepdims=True), 1e-12)
        t[bad] = fb
    w = np.where(np.sum(np.cross(N, t) * Ba, axis=1) < 0, -1.0, 1.0)
    return np.concatenate([t, w[:, None]], axis=1)


def tri_area(P, F):
    a, b, c = P[F[:, 0]], P[F[:, 1]], P[F[:, 2]]
    return 0.5 * np.linalg.norm(np.cross(b - a, c - a), axis=1)


def signed_volume(P, F):
    a, b, c = P[F[:, 0]], P[F[:, 1]], P[F[:, 2]]
    return float(np.einsum("ij,ij->i", a, np.cross(b, c)).sum() / 6.0)


def decimate(P, F, target_tris, name=""):
    red = 1.0 - target_tris / len(F)
    p2, f2 = fs.simplify(P.astype(np.float32), F.astype(np.int32), target_reduction=red)
    p2 = np.asarray(p2, dtype=np.float64)
    f2 = np.asarray(f2, dtype=np.int64)
    p2, f2 = compact(p2, f2)
    log(f"  decimate {name}: {len(F)} -> {len(f2)} tris, {len(P)} -> {len(p2)} verts")
    return p2, f2


def rasterize_uv(UV_tri, res):
    """UV_tri (M,3,2) in [0,1]. Row y = v (row 0 = v 0 = top of texture).

    Returns tri_id (res,res) int32 (-1 = empty) and bary (res,res,3) float32.
    """
    tri_id = np.full((res, res), -1, dtype=np.int32)
    bary = np.zeros((res, res, 3), dtype=np.float32)
    pix = UV_tri.astype(np.float64) * res
    for i in range(len(UV_tri)):
        x0, y0 = pix[i, 0]
        x1, y1 = pix[i, 1]
        x2, y2 = pix[i, 2]
        area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0)
        if abs(area) < 1e-12:
            continue
        ix0 = max(int(np.floor(min(x0, x1, x2) - 0.5)), 0)
        ix1 = min(int(np.ceil(max(x0, x1, x2) - 0.5)), res - 1)
        iy0 = max(int(np.floor(min(y0, y1, y2) - 0.5)), 0)
        iy1 = min(int(np.ceil(max(y0, y1, y2) - 0.5)), res - 1)
        if ix1 < ix0 or iy1 < iy0:
            continue
        gx, gy = np.meshgrid(np.arange(ix0, ix1 + 1) + 0.5, np.arange(iy0, iy1 + 1) + 0.5)
        w0 = ((x1 - gx) * (y2 - gy) - (x2 - gx) * (y1 - gy)) / area
        w1 = ((x2 - gx) * (y0 - gy) - (x0 - gx) * (y2 - gy)) / area
        w2 = 1.0 - w0 - w1
        inside = (w0 >= -1e-5) & (w1 >= -1e-5) & (w2 >= -1e-5)
        sub = tri_id[iy0:iy1 + 1, ix0:ix1 + 1]
        free = inside & (sub < 0)
        if not free.any():
            continue
        sub[free] = i
        sb = bary[iy0:iy1 + 1, ix0:ix1 + 1]
        sb[free] = np.stack([w0[free], w1[free], w2[free]], axis=-1)
    return tri_id, bary


def texel_geometry(P_tri, N_tri, UV_tri, tid, w):
    """Interpolate positions, smooth normals and UV-derived T/B for a flat list of texels."""
    p0, p1, p2 = P_tri[tid, 0], P_tri[tid, 1], P_tri[tid, 2]
    n0, n1, n2 = N_tri[tid, 0], N_tri[tid, 1], N_tri[tid, 2]
    u0, u1, u2 = UV_tri[tid, 0], UV_tri[tid, 1], UV_tri[tid, 2]
    pos = w[:, 0:1] * p0 + w[:, 1:2] * p1 + w[:, 2:3] * p2
    nrm = w[:, 0:1] * n0 + w[:, 1:2] * n1 + w[:, 2:3] * n2
    nrm /= np.maximum(np.linalg.norm(nrm, axis=1, keepdims=True), 1e-12)
    dP1, dP2 = p1 - p0, p2 - p0
    dU1, dU2 = u1 - u0, u2 - u0
    det = dU1[:, 0] * dU2[:, 1] - dU2[:, 0] * dU1[:, 1]
    det = np.where(np.abs(det) < 1e-14, 1e-14, det)
    T = (dP1 * dU2[:, 1:2] - dP2 * dU1[:, 1:2]) / det[:, None]
    B = (dP2 * dU1[:, 0:1] - dP1 * dU2[:, 0:1]) / det[:, None]
    return pos, nrm, T, B


def ortho_basis(n, T, B):
    T = T - n * np.sum(n * T, axis=1, keepdims=True)
    T /= np.maximum(np.linalg.norm(T, axis=1, keepdims=True), 1e-12)
    B = B - n * np.sum(n * B, axis=1, keepdims=True)
    B /= np.maximum(np.linalg.norm(B, axis=1, keepdims=True), 1e-12)
    return T, B


def barycentric(tris, p):
    v0 = tris[:, 1] - tris[:, 0]
    v1 = tris[:, 2] - tris[:, 0]
    v2 = p - tris[:, 0]
    d00 = np.sum(v0 * v0, 1)
    d01 = np.sum(v0 * v1, 1)
    d11 = np.sum(v1 * v1, 1)
    d20 = np.sum(v2 * v0, 1)
    d21 = np.sum(v2 * v1, 1)
    den = d00 * d11 - d01 * d01
    den = np.where(np.abs(den) < 1e-20, 1e-20, den)
    v = (d11 * d20 - d01 * d21) / den
    w = (d00 * d21 - d01 * d20) / den
    u = 1.0 - v - w
    b = np.clip(np.stack([u, v, w], axis=1), 0.0, 1.0)
    b /= np.maximum(b.sum(1, keepdims=True), 1e-12)
    return b


def closest_on_high(tm_hi, hi_Ncorner, pts, chunk=200000):
    """Closest points on the high mesh + interpolated high-poly normals."""
    n = len(pts)
    cp_all = np.empty((n, 3))
    n_all = np.empty((n, 3))
    d_all = np.empty(n)
    for s in range(0, n, chunk):
        e = min(s + chunk, n)
        cpts, dist, tid = trimesh.proximity.closest_point(tm_hi, pts[s:e])
        tid = np.asarray(tid, dtype=np.int64)
        # barycentrics of the closest points inside their high-poly triangles
        tri_v = tm_hi.vertices[tm_hi.faces[tid]]
        b = barycentric(tri_v, np.asarray(cpts))
        hn = hi_Ncorner[tid]
        nn = b[:, 0:1] * hn[:, 0] + b[:, 1:2] * hn[:, 1] + b[:, 2:3] * hn[:, 2]
        nn /= np.maximum(np.linalg.norm(nn, axis=1, keepdims=True), 1e-12)
        cp_all[s:e] = cpts
        n_all[s:e] = nn
        d_all[s:e] = dist
    return cp_all, n_all, d_all


def dilate(img, covered, fill=None):
    """Fill every texel with the value of the nearest covered texel."""
    idx = ndimage.distance_transform_edt(~covered, return_indices=True)[1]
    out = img[idx[0], idx[1]]
    if fill is not None:
        out[~covered] = fill
    return out


def png_bytes(arr_u8):
    buf = io.BytesIO()
    Image.fromarray(arr_u8).save(buf, format="PNG", optimize=True)
    return buf.getvalue()


# ----------------------------------------------------------------------------
# Main
# ----------------------------------------------------------------------------
def main():
    os.makedirs(TEX_DIR, exist_ok=True)
    os.makedirs("previews", exist_ok=True)

    # ---------------- 1. load raw model ----------------
    log("loading raw OBJ")
    raw = load_raw_obj()
    V, F, FN, VN, G, MAT = raw["V"], raw["F"], raw["FN"], raw["VN"], raw["G"], raw["MAT"]
    roots = connected_components(len(V), F)
    froot = roots[F[:, 0]]
    pc = G == "Padded_Cell"
    cv, cc = np.unique(froot[pc], return_counts=True)
    shell_root = cv[np.argmax(cc)]
    shell_mask = pc & (froot == shell_root)
    button_mask = pc & (froot != shell_root)
    door_mask = G == "door"
    handle_mask = G == "handle"
    hinge_mask = G == "Hinges"
    glass_mask = G == "Glass"
    bulb_mask = G == "light_bulb"
    swipe_mask = G == "Swipe"
    log(f"faces: total={len(F)} shell={shell_mask.sum()} buttons={button_mask.sum()} ({len(np.unique(froot[button_mask]))} pcs) "
        f"door={door_mask.sum()} handle={handle_mask.sum()} hinges={hinge_mask.sum()} glass={glass_mask.sum()} bulb={bulb_mask.sum()} swipe={swipe_mask.sum()}")

    # ---------------- 2. transform to metres ----------------
    shell_pts = V[np.unique(F[shell_mask])]
    Vmin, Vmax = shell_pts.min(0), shell_pts.max(0)
    offset = np.array([(Vmin[0] + Vmax[0]) / 2, Vmin[1], (Vmin[2] + Vmax[2]) / 2])
    P_all = (V - offset) * SCALE
    room_min = P_all[np.unique(F[shell_mask])].min(0)
    room_max = P_all[np.unique(F[shell_mask])].max(0)
    log(f"room bbox (m): min={room_min.round(3)} max={room_max.round(3)} size={(room_max - room_min).round(3)}")

    # ---------------- 3. high-poly bake reference ----------------
    hi_mask = shell_mask | button_mask | door_mask | handle_mask | hinge_mask
    F_hi = F[hi_mask]
    hi_Pcorner = P_all[F_hi]
    hi_Ncorner = VN[FN[hi_mask]].copy()
    tm_hi = trimesh.Trimesh(vertices=P_all, faces=F_hi, process=False)
    log(f"high-poly bake mesh: {len(F_hi)} tris")

    # ---------------- 4. low-poly meshes ----------------
    log("building low-poly meshes")

    # --- room shell: take the outer-box faces out (they become the inner backdrop), decimate the interior ---
    shell_F = F[shell_mask]
    sc = P_all[shell_F].mean(1)
    on_plane = np.zeros(len(shell_F), bool)
    for ax in range(3):
        for val in (room_min[ax], room_max[ax]):
            on_plane |= np.abs(sc[:, ax] - val) < 0.002  # 2 mm tolerance in metres
    # The raw model is a single connected shell: cushions + outer box. The outer box only
    # closes the V-notches between corner cushions when rendered double-sided. Flipped
    # inward as a 1-texel "backdrop" it seals them for a back-face culling engine.
    backdrop_F = shell_F[on_plane][:, ::-1].copy()
    log(f"  outer-box faces moved to inner backdrop: {len(backdrop_F)} tris")
    shell_F_keep = shell_F[~on_plane]
    shell_uid = np.unique(shell_F_keep)
    shell_remap = -np.ones(len(V), dtype=np.int64)
    shell_remap[shell_uid] = np.arange(len(shell_uid))
    shell_P, shell_F = compact(P_all[shell_uid], shell_remap[shell_F_keep])
    shell_P, shell_F = decimate(shell_P, shell_F, SHELL_TARGET_TRIS, "shell")
    # (signed volume is not meaningful for the open interior shell; winding is preserved by the decimator)

    # --- door: decimate ---
    door_uid = np.unique(F[door_mask])
    door_remap = -np.ones(len(V), dtype=np.int64)
    door_remap[door_uid] = np.arange(len(door_uid))
    door_P, door_F = compact(P_all[door_uid], door_remap[F[door_mask]])
    door_P, door_F = decimate(door_P, door_F, DOOR_TARGET_TRIS, "door")
    assert signed_volume(door_P, door_F) > 0

    # --- handle + hinges: keep full detail (tiny) ---
    def extract(mask):
        uid = np.unique(F[mask])
        remap = -np.ones(len(V), dtype=np.int64)
        remap[uid] = np.arange(len(uid))
        return compact(P_all[uid], remap[F[mask]])

    handle_P, handle_F = extract(handle_mask)
    hinge_P, hinge_F = extract(hinge_mask)
    glass_P, glass_F = extract(glass_mask)
    swipe_P, swipe_F = extract(swipe_mask)
    log(f"  kept: handle={len(handle_F)} hinges={len(hinge_F)} glass={len(glass_F)} tris (swipe dropped: outside room)")

    # --- light bulb: flip (source normals point inward), decimate ---
    bulb_P, bulb_F = extract(bulb_mask)
    vol_before = signed_volume(bulb_P, bulb_F)
    if vol_before < 0:
        bulb_F = bulb_F[:, ::-1].copy()
    bulb_P, bulb_F = decimate(bulb_P, bulb_F, BULB_TARGET_TRIS, "light_bulb")
    if signed_volume(bulb_P, bulb_F) < 0:
        bulb_F = bulb_F[:, ::-1].copy()
    log(f"  light_bulb signed volume before={vol_before:.2f} after={signed_volume(bulb_P, bulb_F):.2f}")

    # door pivot = hinge axis centre
    hz = hinge_P
    pivot = np.array([(hz[:, 0].min() + hz[:, 0].max()) / 2, door_P[:, 1].min(), (hz[:, 2].min() + hz[:, 2].max()) / 2])
    log(f"  door hinge pivot (m): {pivot.round(3)}")

    # ---------------- 5. xatlas unwrap (opaque atlas) ----------------
    log("unwrapping opaque parts with xatlas")
    nodes = [("Cell", shell_P, shell_F, CELL),
             ("Door", door_P, door_F, CELL),
             ("Handle", handle_P, handle_F, HANDLE),
             ("Hinges", hinge_P, hinge_F, HANDLE)]
    Vc, Fc, node_faces, node_verts, face_tag = [], [], {}, {}, []
    off = 0
    for name, p, f, tag in nodes:
        Vc.append(p)
        Fc.append(f + off)
        node_faces[name] = (off, len(p), len(f))
        node_verts[name] = (off, len(p))
        face_tag += [tag] * len(f)
        off += len(p)
    Vc = np.vstack(Vc)
    Fc = np.vstack(Fc)
    face_tag = np.array(face_tag)
    face_node = np.empty(len(Fc), dtype=object)
    s = 0
    for name, p, f, tag in nodes:
        face_node[s:s + len(f)] = name
        s += len(f)

    atlas = xatlas.Atlas()
    atlas.add_mesh(Vc.astype(np.float32), Fc.astype(np.uint32))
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
    vm = np.asarray(vm, dtype=np.int64)
    idx = np.asarray(idx, dtype=np.int64)
    uv = np.asarray(uv, dtype=np.float64)
    log(f"  xatlas: {atlas.chart_count} charts, util={atlas.utilization:.3f}, {time.time() - t0:.1f}s, verts {len(Vc)}->{len(uv)}")
    assert len(idx) == len(Fc), "xatlas changed face count"
    # verify face correspondence by centroid
    c_out = Vc[vm][idx].mean(1)
    c_in = Vc[Fc].mean(1)
    err = np.abs(c_out - c_in).max()
    assert err < 1e-4, f"xatlas face order mismatch {err}"

    # split back per node
    low = {}
    for name, p, f, tag in nodes:
        sel = face_node == name
        fnew = idx[sel]
        # compact vertices of this node
        used = np.unique(fnew)
        remap = -np.ones(len(uv), dtype=np.int64)
        remap[used] = np.arange(len(used))
        Pn = Vc[vm[used]]
        UVn = uv[used]
        Fn = remap[fnew]
        Nn = vertex_normals_angle(Pn, Fn)
        Tn = vertex_tangents(Pn, Fn, UVn, Nn)
        low[name] = dict(P=Pn, F=Fn, UV=UVn, N=Nn, T=Tn, tag=tag, node=name)
    # sanity: every new vertex must belong to exactly one node
    for name in low:
        assert len(low[name]["F"]) == node_faces[name][2]

    # combined low opaque mesh for baking
    P_lo = np.vstack([low[n]["P"] for n in ("Cell", "Door", "Handle", "Hinges")])
    F_lo = []
    UV_lo = []
    N_lo = []
    o = 0
    lo_tag, lo_node = [], []
    for n in ("Cell", "Door", "Handle", "Hinges"):
        F_lo.append(low[n]["F"] + o)
        UV_lo.append(low[n]["UV"])
        N_lo.append(low[n]["N"])
        lo_tag += [low[n]["tag"]] * len(low[n]["F"])
        lo_node += [n] * len(low[n]["F"])
        o += len(low[n]["P"])
    F_lo = np.vstack(F_lo)
    UV_lo = np.vstack(UV_lo)
    N_lo = np.vstack(N_lo)
    lo_tag = np.array(lo_tag)
    lo_node = np.array(lo_node)
    P_tri, N_tri, UV_tri = P_lo[F_lo], N_lo[F_lo], UV_lo[F_lo]
    log(f"opaque low-poly total: {len(F_lo)} tris, {len(P_lo)} verts")

    # ---------------- 6. rasterize atlas ----------------
    log("rasterizing atlas UVs")
    tri_id, bary = rasterize_uv(UV_tri, ATLAS_RES)
    covered = tri_id >= 0
    cov_frac = covered.mean()
    log(f"  atlas coverage: {cov_frac * 100:.1f}%")

    # ---------------- 7. bake normal / base colour / ORM ----------------
    log("baking normal map + colours")
    base_img = np.zeros((ATLAS_RES, ATLAS_RES, 3), dtype=np.float32)
    nrm_img = np.zeros((ATLAS_RES, ATLAS_RES, 3), dtype=np.float32)
    nrm_img[..., 0] = 0.5
    nrm_img[..., 1] = 0.5
    nrm_img[..., 2] = 1.0
    rough_img = np.zeros((ATLAS_RES, ATLAS_RES), dtype=np.float32)
    metal_img = np.zeros((ATLAS_RES, ATLAS_RES), dtype=np.float32)

    ys, xs = np.nonzero(covered)
    tid = tri_id[ys, xs]
    w = bary[ys, xs].astype(np.float64)
    n_cov = len(tid)
    log(f"  covered texels: {n_cov}")

    t0 = time.time()
    pos_all = np.empty((n_cov, 3))
    nts_all = np.empty((n_cov, 3))
    CH = 250000
    for s in range(0, n_cov, CH):
        e = min(s + CH, n_cov)
        pos, nlow, T, B = texel_geometry(P_tri, N_tri, UV_tri, tid[s:e], w[s:e])
        cpts, nhi, dist = closest_on_high(tm_hi, hi_Ncorner, pos)
        T2, B2 = ortho_basis(nlow, T, B)
        # choose tangent/bitangent sign so the frame matches the UV derivatives
        nts = np.stack([np.sum(nhi * T2, 1), np.sum(nhi * B2, 1), np.sum(nhi * nlow, 1)], axis=1)
        flip = nts[:, 2] < 0
        nts[flip] *= -1.0
        nts /= np.maximum(np.linalg.norm(nts, axis=1, keepdims=True), 1e-12)
        pos_all[s:e] = pos
        nts_all[s:e] = nts
        if s == 0:
            log(f"  first chunk closest-point query done ({time.time() - t0:.1f}s)")
    log(f"  closest-point + normals: {time.time() - t0:.1f}s")

    base_cov = np.where((lo_tag[tid] == CELL)[:, None], COL_CELL[None, :], COL_HANDLE[None, :]).astype(np.float32)
    rough_cov = np.where(lo_tag[tid] == CELL, ROUGH_CELL, ROUGH_HANDLE).astype(np.float32)
    metal_cov = np.where(lo_tag[tid] == CELL, METAL_CELL, METAL_HANDLE).astype(np.float32)
    nts_enc = np.clip(nts_all * 0.5 + 0.5, 0, 1).astype(np.float32)

    base_img[ys, xs] = base_cov
    nrm_img[ys, xs] = nts_enc
    rough_img[ys, xs] = rough_cov
    metal_img[ys, xs] = metal_cov

    # ---------------- 8. ambient occlusion ----------------
    log(f"baking AO at {AO_RES}px, {AO_RAYS} rays, radius {AO_RADIUS} m")
    t0 = time.time()
    tri_id_ao, bary_ao = rasterize_uv(UV_tri, AO_RES)
    cov_ao = tri_id_ao >= 0
    ya, xa = np.nonzero(cov_ao)
    tid_a = tri_id_ao[ya, xa]
    w_a = bary_ao[ya, xa].astype(np.float64)
    pos_a, nlow_a, T_a, B_a = texel_geometry(P_tri, N_tri, UV_tri, tid_a, w_a)
    cpts_a, nhi_a, dist_a = closest_on_high(tm_hi, hi_Ncorner, pos_a)
    T_a, B_a = ortho_basis(nhi_a, T_a, B_a)
    rng = np.random.default_rng(7)
    rot = rng.uniform(0, 2 * np.pi, len(ya))
    golden = np.pi * (3.0 - np.sqrt(5.0))
    occ = np.zeros(len(ya), dtype=np.float64)
    orig = cpts_a + nhi_a * AO_BIAS
    for k in range(AO_RAYS):
        r = np.sqrt((k + 0.5) / AO_RAYS)
        theta = k * golden + rot
        dx = r * np.cos(theta)
        dy = r * np.sin(theta)
        dz = float(np.sqrt(max(1.0 - r * r, 0.0)))
        dirs = T_a * dx[:, None] + B_a * dy[:, None] + nhi_a * dz
        dirs /= np.maximum(np.linalg.norm(dirs, axis=1, keepdims=True), 1e-12)
        loc, ir, it = tm_hi.ray.intersects_location(orig, dirs, multiple_hits=False)
        if len(ir):
            d = np.linalg.norm(loc - orig[ir], axis=1)
            wgt = np.clip(1.0 - d / AO_RADIUS, 0.0, 1.0) ** 1.5
            np.add.at(occ, ir, wgt)
    ao_vals = np.clip(1.0 - (occ / AO_RAYS) * AO_GAIN, 0.10, 1.0)
    ao_small = np.ones((AO_RES, AO_RES), dtype=np.float32)
    ao_small[ya, xa] = ao_vals.astype(np.float32)
    ao_cov_small = cov_ao
    log(f"  AO rays done in {time.time() - t0:.1f}s, mean AO={ao_vals.mean():.3f}, p5={np.percentile(ao_vals, 5):.2f}, p95={np.percentile(ao_vals, 95):.2f}")
    ao_small_dil = dilate(ao_small, ao_cov_small, fill=1.0)
    if AO_RES != ATLAS_RES:
        ao_img = np.asarray(Image.fromarray(ao_small_dil, mode="F").resize((ATLAS_RES, ATLAS_RES), Image.BICUBIC)).astype(np.float32)
    else:
        ao_img = ao_small_dil
    ao_img = np.clip(ao_img, 0.0, 1.0)

    # ---------------- 9. dilate + save textures ----------------
    log("dilating gutters and saving textures")
    base_full = dilate(base_img, covered, fill=COL_CELL)
    nrm_full = dilate(nrm_img, covered, fill=(0.5, 0.5, 1.0))
    nv = nrm_full * 2.0 - 1.0
    nv /= np.maximum(np.linalg.norm(nv, axis=2, keepdims=True), 1e-6)
    nrm_full = np.clip(nv * 0.5 + 0.5, 0.0, 1.0)
    rough_full = dilate(rough_img, covered, fill=ROUGH_CELL)
    metal_full = dilate(metal_img, covered, fill=0.0)

    # small constant "inner backdrop" patch written into an unused gutter region; the
    # flipped outer box maps every vertex to this single texel (dark seam colour)
    dist_un = ndimage.distance_transform_edt(~covered)
    edge = 12  # keep the patch away from the texture border
    dist_un[:edge, :] = 0
    dist_un[-edge:, :] = 0
    dist_un[:, :edge] = 0
    dist_un[:, -edge:] = 0
    by_, bx_ = np.unravel_index(int(np.argmax(dist_un)), dist_un.shape)
    pr = 4
    assert dist_un[by_, bx_] > pr + 2, "no free gutter texel for the backdrop patch"
    base_full[by_ - pr:by_ + pr + 1, bx_ - pr:bx_ + pr + 1] = (0.20, 0.28, 0.25)
    nrm_full[by_ - pr:by_ + pr + 1, bx_ - pr:bx_ + pr + 1] = (0.5, 0.5, 1.0)
    rough_full[by_ - pr:by_ + pr + 1, bx_ - pr:bx_ + pr + 1] = 0.86
    metal_full[by_ - pr:by_ + pr + 1, bx_ - pr:bx_ + pr + 1] = 0.0
    ao_img[by_ - pr:by_ + pr + 1, bx_ - pr:bx_ + pr + 1] = 1.0
    bd_uv = np.array([(bx_ + 0.5) / ATLAS_RES, (by_ + 0.5) / ATLAS_RES])
    log(f"  backdrop patch at texel ({bx_},{by_}), uv={bd_uv.round(4)}")

    base_u8 = np.clip(base_full * 255.0 + 0.5, 0, 255).astype(np.uint8)
    nrm_u8 = np.clip(nrm_full * 255.0 + 0.5, 0, 255).astype(np.uint8)
    orm = np.zeros((ATLAS_RES, ATLAS_RES, 3), dtype=np.float32)
    orm[..., 0] = ao_img
    orm[..., 1] = rough_full
    orm[..., 2] = metal_full
    orm_u8 = np.clip(orm * 255.0 + 0.5, 0, 255).astype(np.uint8)

    p_base, p_nrm, p_orm = png_bytes(base_u8), png_bytes(nrm_u8), png_bytes(orm_u8)
    for fname, data in (("padded_cell_basecolor.png", p_base), ("padded_cell_normal.png", p_nrm), ("padded_cell_orm.png", p_orm)):
        with open(os.path.join(TEX_DIR, fname), "wb") as f:
            f.write(data)
        log(f"  {fname}: {len(data) / 1024:.0f} KB")
    # small preview sheet of maps
    sheet = Image.new("RGB", (ATLAS_RES, ATLAS_RES // 2), (0, 0, 0))
    sheet.paste(Image.fromarray(base_u8).resize((ATLAS_RES // 2, ATLAS_RES // 2)), (0, 0))
    sheet.paste(Image.fromarray(nrm_u8).resize((ATLAS_RES // 2, ATLAS_RES // 2)), (ATLAS_RES // 2, 0))
    sheet.save("previews/atlas_basecolor_normal.png")
    Image.fromarray(orm_u8).resize((1024, 1024)).save("previews/atlas_orm.png")
    ao_u8 = np.clip(ao_img * 255.0 + 0.5, 0, 255).astype(np.uint8)
    Image.fromarray(ao_u8).resize((1024, 1024)).save("previews/ao_map.png")

    # ---------------- 10. export GLB ----------------
    log("writing GLB")
    g = GLBWriter()
    sampler = g.add_sampler()
    img_base = g.add_image_png(p_base, "PaddedCell_BaseColor")
    img_nrm = g.add_image_png(p_nrm, "PaddedCell_Normal")
    img_orm = g.add_image_png(p_orm, "PaddedCell_ORM")
    tex_base = g.add_texture(img_base, sampler, "BaseColor")
    tex_nrm = g.add_texture(img_nrm, sampler, "Normal")
    tex_orm = g.add_texture(img_orm, sampler, "ORM")

    mat_atlas = g.add_material({
        "name": "Cell_Atlas",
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
    mat_glass = g.add_material({
        "name": "Glass",
        "pbrMetallicRoughness": {
            "baseColorFactor": [0.72, 0.82, 0.88, 0.28],
            "metallicFactor": 0.0,
            "roughnessFactor": 0.06,
        },
        "alphaMode": "BLEND",
        "doubleSided": False,
        "extras": {"note": "Single pane in the door window; tinted, mostly transparent."},
    })
    mat_bulb = g.add_material({
        "name": "LightBulb",
        "pbrMetallicRoughness": {
            "baseColorFactor": [1.0, 0.95, 0.84, 1.0],
            "metallicFactor": 0.0,
            "roughnessFactor": 0.4,
        },
        "emissiveFactor": [1.0, 0.90, 0.72],
        "extensions": {"KHR_materials_emissive_strength": {"emissiveStrength": 2.5}},
        "doubleSided": False,
    })
    g.extensions_used.append("KHR_materials_emissive_strength")

    # Cell mesh (+ flipped outer box as inner backdrop, all mapped to the dark patch texel)
    cell = low["Cell"]
    bd_P, bd_F = compact(P_all, backdrop_F)
    bd_N = vertex_normals_angle(bd_P, bd_F)
    cell_P = np.vstack([cell["P"], bd_P])
    cell_N = np.vstack([cell["N"], bd_N])
    cell_UV = np.vstack([cell["UV"], np.tile(bd_uv, (len(bd_P), 1))])
    cell_F = np.vstack([cell["F"], bd_F + len(cell["P"])])
    bd_T = np.tile(np.array([[1.0, 0.0, 0.0, 1.0]]), (len(bd_P), 1))
    cell_T = np.vstack([cell["T"], bd_T])
    tan_cell = g.add_accessor(cell_T.astype(np.float32), 5126, "VEC4", 34962)
    prim_cell = g.add_primitive(cell_P, cell_N, cell_UV, cell_F, mat_atlas, extra_attrs={"TANGENT": tan_cell})
    mesh_cell = g.add_mesh([prim_cell], "Cell")
    # Door mesh (opaque + glass), local to hinge pivot
    door = low["Door"]
    tan_door = g.add_accessor(door["T"].astype(np.float32), 5126, "VEC4", 34962)
    prim_door = g.add_primitive(door["P"] - pivot, door["N"], door["UV"], door["F"], mat_atlas, extra_attrs={"TANGENT": tan_door})
    # flat box glass: per-corner normals from face (box faces should stay crisp)
    gtri = glass_P[glass_F]
    gfn = np.cross(gtri[:, 1] - gtri[:, 0], gtri[:, 2] - gtri[:, 0])
    gfn /= np.maximum(np.linalg.norm(gfn, axis=1, keepdims=True), 1e-12)
    glass_n_corner = np.broadcast_to(gfn[:, None, :], (len(glass_F), 3, 3)).reshape(-1, 3)
    glass_F_flat = np.arange(len(glass_F) * 3).reshape(-1, 3)
    prim_glass = g.add_primitive((glass_P - pivot)[glass_F].reshape(-1, 3), glass_n_corner, None, glass_F_flat, mat_glass)
    mesh_door = g.add_mesh([prim_door, prim_glass], "Door")
    # Bulb mesh
    bulb_N = vertex_normals_angle(bulb_P, bulb_F)
    prim_bulb = g.add_primitive(bulb_P, bulb_N, None, bulb_F, mat_bulb)
    mesh_bulb = g.add_mesh([prim_bulb], "LightBulb")

    i_cell = g.add_node({"name": "Cell", "mesh": mesh_cell})
    i_door = g.add_node({"name": "Door", "mesh": mesh_door, "translation": [float(x) for x in pivot],
                         "extras": {"pivot": "hinge axis (vertical, local Y)", "openInwardRotationYDeg": 90}})
    i_bulb = g.add_node({"name": "LightBulb", "mesh": mesh_bulb})
    i_root = g.add_node({"name": "PaddedCell", "children": [i_cell, i_door, i_bulb]})
    g.scene_extras = {
        "units": "metres, Y-up, floor at y=0, room centred on X/Z, door wall at +Z",
        "roomBoundsMin": [float(x) for x in room_min],
        "roomBoundsMax": [float(x) for x in room_max],
        "doorHingePivot": [float(x) for x in pivot],
        "lightBulbCenter": [float(x) for x in bulb_P.mean(0)],
        "source": "Padded Cell by Mark Fowler (hypnagogia), 2014 - credit required",
        "outerBackdrop": "flipped outer box mapped to one dark texel: closes corner notches with back-face culling",
    }
    glb_path = os.path.join(OUT_DIR, "padded_cell_quest.glb")
    total = g.write(glb_path, [i_root], "PaddedCell")
    log(f"  GLB: {glb_path} ({total / 1024:.0f} KB)")

    # ---------------- 11. stats ----------------
    stats = {
        "source": {"tris": int(len(F)), "verts": int(len(V)), "objects": 455, "materials": 4, "textures": 0},
        "optimized": {
            "Cell": {"tris": int(len(cell_F)), "verts": int(len(cell_P)), "interior_tris": int(len(cell["F"])), "backdrop_tris": int(len(bd_F))},
            "Door_opaque": {"tris": int(len(door["F"])), "verts": int(len(door["P"]))},
            "Door_glass": {"tris": int(len(glass_F)), "verts": int(len(glass_P))},
            "LightBulb": {"tris": int(len(bulb_F)), "verts": int(len(bulb_P))},
            "total_tris": int(len(cell_F) + len(door["F"]) + len(glass_F) + len(bulb_F)),
            "total_verts": int(len(cell_P) + len(door["P"]) + len(glass_P) + len(bulb_P)),
            "materials": 3, "textures": 3, "atlas_res": ATLAS_RES, "atlas_coverage": float(cov_frac),
            "draw_calls": 4, "door_pivot": [float(x) for x in pivot],
            "bulb_center": [float(x) for x in bulb_P.mean(0)],
            "room_bounds_min": [float(x) for x in room_min], "room_bounds_max": [float(x) for x in room_max],
        },
        "textures_kb": {"basecolor": len(p_base) // 1024, "normal": len(p_nrm) // 1024, "orm": len(p_orm) // 1024},
        "glb_kb": total // 1024,
    }
    with open(os.path.join(OUT_DIR, "build_stats.json"), "w") as f:
        json.dump(stats, f, indent=2)
    log("stats: " + json.dumps(stats["optimized"]))
    log("BUILD COMPLETE")


if __name__ == "__main__":
    main()
