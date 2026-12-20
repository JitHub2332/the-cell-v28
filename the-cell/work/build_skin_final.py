#!/usr/bin/env python3
"""THE CELL skin fix: rebuild npc_skin_solid.glb as the default visible skin.

Input : work/backup_skinfix/npc_skin_solid.orig.glb (v4 one-piece skin, 63,868 tris, UV atlas)
Steps :
  1. Remove the distance-field artifacts: pull the pelvis "bowl" flap and the ankle webbing
     onto the v3.1 body surface (the anatomical envelope), +2.5 mm outward.
  2. Light Laplacian smoothing on torso / limbs (head, hands and feet keep full detail).
  3. Fix the 175 flipped triangles, recompute smooth normals.
  4. Fresh xatlas UV atlas (2048, padding 4) for the bruise / blood overlay (SkinFx).
  5. Bake a 2048x2048 base-colour texture from the 3D rest position: skin tone, painted
     eyes / brows / eyelids / nostrils / lips / hair, redness, soft occlusion.
  6. Write NPC_Skin GLB with the texture embedded (baseColorTexture).
Run: PYTHONPATH=/tmp/pylibs python3 work/build_skin_fix.py
"""
import os, shutil, struct, json, io
import numpy as np
import trimesh, xatlas
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = f'{ROOT}/work/backup_skinfix/npc_skin_solid.orig.glb'
ORGANS = f'{ROOT}/game/assets/npc_organs_v3.glb'
OUT = f'{ROOT}/game/assets/npc_skin_solid.glb'
TEXOUT = f'{ROOT}/work/skin_basecolor_preview.png'
BACKUP = f'{ROOT}/work/backup_skinfix/npc_skin_solid.orig.glb'
if not os.path.exists(BACKUP):
    os.makedirs(os.path.dirname(BACKUP), exist_ok=True)
    shutil.copy2(OUT, BACKUP)
    print('backed up original solid skin')

# ---------------------------------------------------------------- GLB read (same layout as pygltflib output)
CT = {5121: ('u1', 1), 5123: ('<u2', 2), 5125: ('<u4', 4), 5126: ('<f4', 4)}
NC = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4}
def load_glb(fn, name=None):
    d = open(fn, 'rb').read()
    clen, ctype = struct.unpack('<II', d[12:20]); j = json.loads(d[20:20 + clen]); boff = 20 + clen + 8
    def acc(i):
        a = j['accessors'][i]; bv = j['bufferViews'][a['bufferView']]; fmt, sz = CT[a['componentType']]; nc = NC[a['type']]
        off = boff + bv.get('byteOffset', 0) + a.get('byteOffset', 0)
        arr = np.frombuffer(d, dtype=fmt, count=a['count'] * nc, offset=off)
        return arr.reshape(-1, nc) if nc > 1 else arr
    for m in j['meshes']:
        if name is None or m['name'] == name:
            p = m['primitives'][0]
            return {k: acc(v) for k, v in p['attributes'].items()}, acc(p['indices']).reshape(-1, 3).astype(np.int64), j
    raise KeyError(name)

A, T, _ = load_glb(SRC, 'NPC_Skin')
P = A['POSITION'].astype(np.float64); UV0 = A['TEXCOORD_0']; J0 = A['JOINTS_0']; W0 = A['WEIGHTS_0']; N0 = A['NORMAL'].astype(np.float64)
print('source solid skin verts', len(P), 'tris', len(T))

# ---------------------------------------------------------------- anatomical envelope (v3.1 body) for outward test
BA, BT, _ = load_glb(ORGANS, 'NPC_Body')
BP = BA['POSITION'].astype(np.float64)
bm = trimesh.Trimesh(BP, BT, process=False)
bmn = np.cross(BP[BT[:, 1]] - BP[BT[:, 0]], BP[BT[:, 2]] - BP[BT[:, 0]])
bl = np.linalg.norm(bmn, axis=1); bl[bl == 0] = 1; bmn = bmn / bl[:, None]

# ---------------------------------------------------------------- 1. keep outer skin only, repair holes
C = P[T].mean(1)
fn = np.cross(P[T[:, 1]] - P[T[:, 0]], P[T[:, 2]] - P[T[:, 0]])
fn /= np.maximum(np.linalg.norm(fn, axis=1, keepdims=True), 1e-12)
cp, d, tri = trimesh.proximity.closest_point(bm, C)
dot = (fn * (C - cp)).sum(1)
keep = dot > 0                     # drop the inward-facing inner shell / cavities
print('outer faces kept', int(keep.sum()), 'of', len(T), '(inner shell dropped', int((~keep).sum()), ')')
key = np.round(P * 1e5).astype(np.int64)
uq, inv = np.unique(key, axis=0, return_inverse=True)
wid = inv.reshape(-1)
Vw = (uq / 1e5).astype(np.float64)
Tw = wid[T[keep]].astype(np.int32)
from pymeshfix import MeshFix
mf = MeshFix(Vw, Tw); mf.repair()
V = np.asarray(mf.points, dtype=np.float64); F = np.asarray(mf.faces, dtype=np.int64)
print('repaired outer skin: verts', len(V), 'tris', len(F))

# ---------------------------------------------------------------- 2. light smoothing + pelvis relax
import scipy.sparse as sp
def adjacency(F, n):
    e = np.concatenate([F[:, [0, 1]], F[:, [1, 2]], F[:, [2, 0]]]); e = np.concatenate([e, e[:, ::-1]])
    A = sp.coo_matrix((np.ones(len(e)), (e[:, 0], e[:, 1])), shape=(n, n)).tocsr(); A.data[:] = 1.0
    deg = np.asarray(A.sum(1)).ravel(); deg[deg == 0] = 1
    return sp.diags(1.0 / deg) @ A
n = len(V); S = adjacency(F, n)
w = np.ones(n) * 0.30
w[V[:, 1] > 1.46] = 0.0                                   # head / face: keep detail
w[(np.abs(V[:, 0]) > 0.215) & (V[:, 1] < 0.90)] = 0.12     # hands
w[V[:, 1] < 0.16] = 0.0                                    # feet (replaced below)
for _ in range(3):
    V = V + (w * 0.40)[:, None] * (S @ V - V)
# pelvis / lower belly folds: relax a little more
for _ in range(5):
    pm = ((V[:, 1] > 0.90) & (V[:, 1] < 1.07) & (np.abs(V[:, 0]) < 0.19)).astype(np.float64) * 0.30
    V = V + pm[:, None] * (S @ V - V)
print('smoothed')

# ---------------------------------------------------------------- 2b. replace the fused feet with the clean old-body feet
OA, OT, _ = load_glb(f'{ROOT}/game/assets/npc_anatomy_quest_full.glb', 'NPC_Body')
OP = OA['POSITION'].astype(np.float64); OJ = OA['JOINTS_0']; OW = OA['WEIGHTS_0']
oc = OP[OT].mean(1)
feet_mask = oc[:, 1] < 0.150                      # below the ankle
FT = OT[feet_mask]
# compact old feet vertices
used, finv = np.unique(FT.reshape(-1), return_inverse=True)
FP = OP[used]; FJ = OJ[used]; FW = OW[used]; FT2 = finv.reshape(-1, 3)
Ffn = np.cross(FP[FT2[:, 1]] - FP[FT2[:, 0]], FP[FT2[:, 2]] - FP[FT2[:, 0]])
print('old-body feet: verts', len(FP), 'tris', len(FT2))
# cut repaired skin below the ankle
kc = V[F].mean(1)[:, 1] > 0.140
F = F[kc]
# compact repaired skin vertices
uv_used, cinv = np.unique(F.reshape(-1), return_inverse=True)
V = V[uv_used]; F = cinv.reshape(-1, 3)
# nearest source weights for repaired skin vertices (original solid skin, welded positions)
srcP = P; srcJ = J0; srcW = W0
keyS = np.round(srcP * 1e5).astype(np.int64); uqS, invS = np.unique(keyS, axis=0, return_inverse=True)
PuS = (uqS / 1e5).astype(np.float64)
# proper: pick first source vertex per welded id (weights are identical along UV seams)
first = np.zeros(len(PuS), bool); rep = np.zeros(len(PuS), np.int64)
for i in range(len(srcP)):
    w0 = invS[i]
    if not first[w0]: first[w0] = True; rep[w0] = i
from scipy.spatial import cKDTree
treeS = cKDTree(PuS)
dd, ii = treeS.query(V)
SJ = srcJ[rep[ii]]; SW = srcW[rep[ii]]
# combine repaired skin + old feet
Vall = np.vstack([V, FP]).astype(np.float64)
Fall = np.vstack([F, FT2 + len(V)]).astype(np.int64)
Jall = np.vstack([SJ, FJ]).astype(np.uint16)
Wall = np.vstack([SW, FW]).astype(np.float32)
# normalise weights
ws = Wall.sum(1, keepdims=True); ws[ws == 0] = 1; Wall = Wall / ws
print('combined: verts', len(Vall), 'tris', len(Fall))

# ---------------------------------------------------------------- 3. normals (smooth over welded positions)
key = np.round(Vall * 1e5).astype(np.int64); uq, inv = np.unique(key, axis=0, return_inverse=True); wid = inv.reshape(-1)
nw = len(uq)
fn = np.cross(Vall[Fall[:, 1]] - Vall[Fall[:, 0]], Vall[Fall[:, 2]] - Vall[Fall[:, 0]])
# orientation check (outward = away from centre) and fix all flips consistently
cen = Vall[Fall].mean(1); ctr = Vall.mean(0)
if (((cen - ctr) * fn).sum(1) > 0).mean() < 0.5:
    Fall = Fall[:, [0, 2, 1]]; fn = -fn; print('flipped winding globally')
accN = np.zeros((nw, 3))
for k in range(3):
    np.add.at(accN, wid[Fall[:, k]], fn)
accN /= np.maximum(np.linalg.norm(accN, axis=1, keepdims=True), 1e-12)
N = accN[wid]
P = Vall; T = Fall; J0 = Jall; W0 = Wall

# ---------------------------------------------------------------- 4. UV atlas (xatlas, 2048)
atlas = xatlas.Atlas(); atlas.add_mesh(P.astype(np.float32), T.astype(np.uint32))
po = xatlas.PackOptions(); po.resolution = 2048; po.padding = 4; po.bilinear = True
coo = xatlas.ChartOptions(); coo.max_iterations = 2
atlas.generate(coo, po)
vmap, T2, UV = atlas[0]
vmap = np.asarray(vmap).astype(np.int64); T2 = np.asarray(T2).astype(np.int64); UV = np.asarray(UV, dtype=np.float32)
P2 = P[vmap]; N2 = N[vmap]; J2 = J0[vmap]; W2 = W0[vmap]
print('atlas: verts', len(P2), 'tris', len(T2), 'charts', atlas.chart_count, 'util', round(atlas.utilization, 3))

# ---------------------------------------------------------------- 5. bake base colour texture (3D position -> colour)
RES = 2048
S = np.array([204, 153, 122], np.float32) / 255.0
img = np.zeros((RES, RES, 3), np.float32); img[:] = S
filled = np.zeros((RES, RES), bool)
TEX = np.zeros((RES, RES, 3), np.float32); TEX[:] = S

def sm(t):
    t = np.clip(t, 0.0, 1.0); return t * t * (3 - 2 * t)

def surf_col(p, nn):
    x, y, z = p[..., 0], p[..., 1], p[..., 2]
    nx, ny, nz = nn[..., 0], nn[..., 1], nn[..., 2]
    col = np.empty(p.shape, np.float32); col[:] = S
    # gentle mottling
    n1 = (np.sin(x * 61.0 + y * 47.0 + z * 53.0) * 0.5 + np.sin(x * 173.0 - z * 141.0 + y * 157.0) * 0.5)
    n2 = np.sin(x * 31.0 + z * 37.0 + 1.3) * np.sin(y * 29.0 - z * 23.0)
    col += (n1 * 0.012 + n2 * 0.010)[..., None] * np.array([1.0, 0.8, 0.7], np.float32)
    # broad redness on soft / pressure areas (cheeks, nose, ears, elbows, knees)
    def tint(cx, cy, cz, sx, sy, sz, rgb, a):
        g = np.exp(-(((x - cx) / sx) ** 2 + ((y - cy) / sy) ** 2 + ((z - cz) / sz) ** 2))
        g = g[..., None] * a
        return col * (1 - g) + np.array(rgb, np.float32) / 255.0 * g
    col = tint(0.0, 1.545, -0.10, 0.030, 0.026, 0.032, (210, 140, 118), 0.22)       # nose / centre
    col = tint(0.043, 1.546, -0.075, 0.030, 0.024, 0.030, (208, 138, 118), 0.24)    # cheeks
    col = tint(-0.043, 1.546, -0.075, 0.030, 0.024, 0.030, (208, 138, 118), 0.24)
    col = tint(0.305, 1.125, 0.02, 0.035, 0.035, 0.040, (200, 132, 112), 0.18)      # elbows
    col = tint(-0.305, 1.125, 0.02, 0.035, 0.035, 0.040, (200, 132, 112), 0.18)
    col = tint(0.085, 0.505, -0.055, 0.036, 0.036, 0.040, (200, 132, 112), 0.16)    # knees
    col = tint(-0.085, 0.505, -0.055, 0.036, 0.036, 0.040, (200, 132, 112), 0.16)
    # soft occlusion: under jaw, armpits, groin crease, inner thighs
    ao = np.exp(-(((x) / 0.07) ** 2 + ((y - 1.47) / 0.025) ** 2 + ((z + 0.03) / 0.06) ** 2)) * 0.16
    ao += np.exp(-(((np.abs(x) - 0.175) / 0.035) ** 2 + ((y - 1.37) / 0.05) ** 2 + ((z - 0.01) / 0.06) ** 2)) * 0.18
    col *= (1 - np.clip(ao, 0, 0.4))[..., None]
    # nipples (front chest surface)
    for sx_ in (-0.086, 0.086):
        g = np.exp(-(((x - sx_) / 0.012) ** 2 + ((y - 1.318) / 0.012) ** 2 + ((z + 0.115) / 0.03) ** 2)) * 0.38
        col = col * (1 - g[..., None]) + np.array([148, 98, 84], np.float32) / 255.0 * g[..., None]
    # navel
    g = np.exp(-((x / 0.006) ** 2 + ((y - 1.075) / 0.010) ** 2 + ((z + 0.105) / 0.03) ** 2)) * 0.30
    col = col * (1 - g[..., None]) + np.array([110, 74, 62], np.float32) / 255.0 * g[..., None]

    # ---- hair / scalp (soft hairline, front high, back low)
    hline = 1.660 - 0.55 * np.maximum(0.0, z + 0.055) - 0.25 * np.maximum(0.0, np.abs(x) - 0.038)
    hair = sm((y - hline) / 0.006)
    hcol = np.array([52, 36, 26], np.float32) / 255.0
    strand = 1.0 + 0.16 * np.sin(x * 900.0 + z * 700.0) * np.sin(y * 300.0 + 0.7)
    col = col * (1 - hair[..., None]) + (hcol * strand[..., None]) * hair[..., None]

    # ---- face features (front of the face only)
    ff = sm((-nz - 0.10) / 0.35) * sm((-z - 0.020) / 0.03) * sm((0.072 - np.abs(x)) / 0.010) \
         * sm((y - 1.462) / 0.02) * sm((1.690 - y) / 0.01)
    if np.any(ff > 0.01):
        def mixc(rgb, a):
            nonlocal col
            a = np.clip(a * ff, 0, 1)[..., None]
            col = col * (1 - a) + np.array(rgb, np.float32) / 255.0 * a
        # eye shadow socket
        for ex in (-0.0305, 0.0305):
            side = 1.0 if ex > 0 else -1.0
            q = (ex - x) * side                     # inward-positive coordinate across the eye
            dy = y - 1.5855
            a = np.exp(-((q / 0.017) ** 2 + (dy / 0.011) ** 2)) * 0.16
            mixc((150, 108, 92), a)
        # eyes, lash line, crease, brow
        for ex in (-0.0305, 0.0305):
            side = 1.0 if ex > 0 else -1.0
            q = (ex - x) * side                     # 0 at eye centre, + toward the nose
            lx = x - ex
            dy = y - 1.5855
            h = 0.0066 * np.sqrt(np.clip(1 - (lx / 0.0152) ** 2, 0, 1))
            # eye opening (slightly lower inner corner, higher outer)
            dyc = dy - 0.0006 * np.clip(-lx * side / 0.015, -1, 1)
            openm = np.clip((h - np.abs(dyc)) / 0.0012, 0, 1) * (np.abs(lx) < 0.0152)
            # sclera (shaded near the lids)
            edge = np.clip(np.abs(dyc) / np.maximum(h, 1e-4), 0, 1)
            scl = (np.array([236, 228, 220], np.float32)[None, :] * (1 - 0.35 * edge[..., None])
                   + np.array([150, 112, 98], np.float32)[None, :] * 0.35 * edge[..., None]) / 255.0
            a = np.clip(openm * 1.6, 0, 1)[..., None]
            col = col * (1 - a) + scl * a
            # iris + pupil
            r = np.sqrt((lx + 0.0004) ** 2 + (dy - 0.0002) ** 2)
            iris = np.clip((0.0056 - r) / 0.0008, 0, 1)
            icol = np.array([104, 66, 36], np.float32) / 255.0
            icol = icol * (1 - np.clip((r - 0.0044) / 0.0012, 0, 1)[..., None]) + np.array([38, 24, 16], np.float32) / 255.0 * np.clip((r - 0.0044) / 0.0012, 0, 1)[..., None]
            ai = (iris * np.clip(openm * 1.6, 0, 1))[..., None]
            col = col * (1 - ai) + icol * ai
            pup = np.clip((0.0025 - r) / 0.0007, 0, 1) * np.clip(openm * 1.6, 0, 1)
            col = col * (1 - pup[..., None]) + np.array([14, 10, 9], np.float32) / 255.0 * pup[..., None]
            # upper lash line (dark rim on the top edge of the opening)
            lash = np.clip(1 - np.abs(dyc - h * 0.98) / 0.0016, 0, 1) * (np.abs(lx) < 0.0165)
            lash = np.maximum(lash, np.clip(1 - np.abs(dyc + h * 0.98) / 0.0009, 0, 1) * (np.abs(lx) < 0.015) * 0.45)
            mixc((34, 24, 18), lash * 0.95)
            # eyelid crease
            cr = np.clip(1 - np.abs(dyc - (h + 0.0065)) / 0.0016, 0, 1) * (np.abs(lx) < 0.017)
            mixc((118, 82, 66), cr * 0.42)
            # eyebrow: arched band above the eye
            t = np.clip((np.abs(x) - 0.010) / 0.042, 0, 1)
            yb = 1.6045 + 0.0050 * np.sin(t * np.pi) - 0.0020 * t
            th = 0.0042 * (0.55 + 0.45 * np.sin(np.clip(t, 0, 1) * np.pi)) * (np.abs(x) >= 0.010) * (np.abs(x) <= 0.052)
            brow = np.clip(1 - np.abs(y - yb) / np.maximum(th, 1e-4), 0, 1) * (np.abs(x) >= 0.010) * (np.abs(x) <= 0.052)
            brow *= 1.0 + 0.15 * np.sin(x * 1100.0 + y * 400.0)
            mixc((58, 40, 27), np.clip(brow * 1.15, 0, 1) * 0.95)
        # nostrils + nose shading
        for nx_ in (-0.0105, 0.0105):
            g = np.exp(-(((x - nx_) / 0.0056) ** 2 + ((y - 1.5315) / 0.0028) ** 2))
            mixc((66, 38, 33), np.clip(g * 1.25, 0, 1) * 0.88)
        alar = np.exp(-(((np.abs(x) - 0.0195) / 0.0028) ** 2 + ((y - 1.542) / 0.011) ** 2)) * 0.28
        mixc((140, 88, 74), alar)
        # philtrum shadow
        mixc((140, 96, 82), np.exp(-((x / 0.0032) ** 2 + ((y - 1.521) / 0.006) ** 2)) * 0.20)
        # lips
        up = np.exp(-((x / 0.0235) ** 4 + ((y - 1.5180) / 0.0050) ** 4))
        lo = np.exp(-((x / 0.0215) ** 4 + ((y - 1.5062) / 0.0062) ** 4))
        lips = np.clip(np.maximum(up, lo) * 1.35, 0, 1)
        # lip colour, slightly darker in the middle of each lip
        lipc = np.array([170, 96, 90], np.float32) / 255.0
        a = (lips * 0.88)[..., None]
        col = col * (1 - a) + lipc * a
        # mouth line
        ml = np.exp(-((y - 1.5124) / 0.00105) ** 2) * (np.abs(x) < 0.0265) * (0.55 + 0.45 * np.clip(1 - (x / 0.027) ** 2, 0, 1))
        mixc((80, 38, 35), np.clip(ml * 1.5, 0, 1) * 0.92)
        # chin crease + under-eye softness
        mixc((150, 104, 88), np.exp(-((x / 0.016) ** 2 + ((y - 1.491) / 0.0026) ** 2)) * 0.18)
    return np.clip(col, 0, 1)

# rasterise every UV triangle (pixel centres)
U = UV * RES; TT = T2
Pp = P2; Nn = N2
# quick bounds
t0 = np.minimum(np.minimum(U[TT[:, 0]], U[TT[:, 1]]), U[TT[:, 2]])
t1 = np.maximum(np.maximum(U[TT[:, 0]], U[TT[:, 1]]), U[TT[:, 2]])
n_bad = 0
for i in range(len(TT)):
    x0, y0 = U[TT[i, 0]]; x1, y1 = U[TT[i, 1]]; x2, y2 = U[TT[i, 2]]
    d = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2)
    if abs(d) < 1e-9:
        n_bad += 1; continue
    minx = max(0, int(np.floor(min(x0, x1, x2) - 1))); maxx = min(RES - 1, int(np.ceil(max(x0, x1, x2) + 1)))
    miny = max(0, int(np.floor(min(y0, y1, y2) - 1))); maxy = min(RES - 1, int(np.ceil(max(y0, y1, y2) + 1)))
    if minx > maxx or miny > maxy: continue
    xs = np.arange(minx, maxx + 1) + 0.5; ys = np.arange(miny, maxy + 1) + 0.5
    X, Y = np.meshgrid(xs, ys)
    w0 = ((y1 - y2) * (X - x2) + (x2 - x1) * (Y - y2)) / d
    w1 = ((y2 - y0) * (X - x2) + (x0 - x2) * (Y - y2)) / d
    w2 = 1 - w0 - w1
    # pixel-space tolerance ~1.4 px so islands have no gaps
    a2 = abs(d) * 0.5
    lmax = np.sqrt(max((x1 - x0) ** 2 + (y1 - y0) ** 2, (x2 - x1) ** 2 + (y2 - y1) ** 2, (x0 - x2) ** 2 + (y0 - y2) ** 2, 1e-6))
    tol = min(0.25, 1.5 * lmax / max(2 * a2, 1e-6))
    m = (w0 >= -tol) & (w1 >= -tol) & (w2 >= -tol)
    if not m.any(): continue
    ww = np.stack([w0[m], w1[m], w2[m]], 1)
    # clamp to triangle for position
    ww = np.clip(ww, 0, 1); ww /= ww.sum(1, keepdims=True)
    pc = ww @ Pp[TT[i]]
    nc = ww @ Nn[TT[i]]
    nc /= np.maximum(np.linalg.norm(nc, axis=1, keepdims=True), 1e-9)
    TEX[miny:maxy + 1, minx:maxx + 1][m] = surf_col(pc, nc)
    filled[miny:maxy + 1, minx:maxx + 1][m] = True
print('baked texels', int(filled.sum()), 'of', RES * RES, 'bad tris', n_bad)

# dilate 3 px into empty texels (UV seam padding; background stays base skin)
TEX_ = TEX.copy(); F = filled.copy()
for _ in range(3):
    acc = np.zeros_like(TEX_); cnt = np.zeros(F.shape, np.float32)
    for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
        s = np.roll(TEX_, (dy, dx), (0, 1)); sf = np.roll(F, (dy, dx), (0, 1)); sf = sf.astype(np.float32)
        acc += s * sf[:, :, None]; cnt += sf
    newf = (~F) & (cnt > 0)
    TEX_[newf] = acc[newf] / cnt[newf][:, None]
    F = F | newf

png_buf = io.BytesIO()
Image.fromarray((np.clip(TEX_, 0, 1) * 255 + 0.5).astype(np.uint8), 'RGB').save(png_buf, format='PNG', optimize=False)
png_bytes = png_buf.getvalue()
Image.fromarray((np.clip(TEX_, 0, 1) * 255 + 0.5).astype(np.uint8), 'RGB').save(TEXOUT)
print('texture png', len(png_bytes), 'bytes ->', TEXOUT)

# ---------------------------------------------------------------- 6. write GLB
import sys
sys.path.insert(0, '/tmp/pylibs')
from pygltflib import (GLTF2, Scene, Node, Mesh, Primitive, Attributes, Accessor, BufferView, Material,
                       PbrMetallicRoughness, Texture, Image as GImage, Sampler, TextureInfo, Buffer, Asset)

blob = bytearray()
def add(arr, ctype, atype, target=None, minmax=False, normalized=False):
    global blob
    while len(blob) % 4: blob.append(0)
    off = len(blob); b = np.ascontiguousarray(arr).tobytes(); blob += b
    bvs.append(BufferView(buffer=0, byteOffset=off, byteLength=len(b), target=target))
    a = Accessor(bufferView=len(bvs) - 1, componentType=ctype, count=len(arr), type=atype)
    if normalized: a.normalized = True
    if minmax: a.min = arr.min(0).tolist(); a.max = arr.max(0).tolist()
    accs.append(a); return len(accs) - 1

bvs = []; accs = []
V2 = P2.astype(np.float32); N2f = N2.astype(np.float32); UVf = UV.astype(np.float32)
C2 = np.zeros((len(V2), 4), np.uint8) + 255          # white: base colour comes from the texture
Aidx = Attributes(
    POSITION=add(V2, 5126, 'VEC3', 34962, True),
    NORMAL=add(N2f, 5126, 'VEC3', 34962),
    TEXCOORD_0=add(UVf, 5126, 'VEC2', 34962),
    COLOR_0=add(C2, 5121, 'VEC4', 34962, normalized=True),
    JOINTS_0=add(J2.astype(np.uint16), 5123, 'VEC4', 34962),
    WEIGHTS_0=add(W2.astype(np.float32), 5126, 'VEC4', 34962),
)
ind = add(T2.reshape(-1).astype(np.uint32), 5125, 'SCALAR', 34963)
while len(blob) % 4: blob.append(0)
img_off = len(blob); blob += png_bytes
bvs.append(BufferView(buffer=0, byteOffset=img_off, byteLength=len(png_bytes)))
img_idx = len(bvs) - 1
g = GLTF2(asset=Asset(version='2.0', generator='the-cell skin fix'),
          scene=0, scenes=[Scene(nodes=[0])],
          nodes=[Node(name='NPC_Skin', mesh=0)],
          meshes=[Mesh(name='NPC_Skin', primitives=[Primitive(attributes=Aidx, indices=ind, mode=4, material=0)])],
          materials=[Material(name='NPC_Skin_Solid',
                              pbrMetallicRoughness=PbrMetallicRoughness(baseColorFactor=[1, 1, 1, 1],
                                                                         baseColorTexture=TextureInfo(index=0),
                                                                         metallicFactor=0.0, roughnessFactor=0.60),
                              doubleSided=False)],
          textures=[Texture(source=0, sampler=0)],
          images=[GImage(bufferView=img_idx, mimeType='image/png', name='npc_skin_basecolor')],
          samplers=[Sampler(magFilter=9729, minFilter=9987, wrapS=33071, wrapT=33071)],
          accessors=accs, bufferViews=bvs, buffers=[Buffer(byteLength=len(blob))])
g.set_binary_blob(bytes(blob))
g.save_binary(OUT)
print('wrote', OUT, os.path.getsize(OUT), 'bytes; verts', len(V2), 'tris', len(T2))
json.dump({'verts': int(len(V2)), 'tris': int(len(T2)), 'charts': int(atlas.chart_count),
           'utilization': float(atlas.utilization), 'feetFromOldBody': int(len(FP))}, open(f'{ROOT}/work/skin_fix_stats.json', 'w'), indent=1)
