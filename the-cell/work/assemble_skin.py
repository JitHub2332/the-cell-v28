#!/usr/bin/env python3
"""Assemble the v3 one-piece skin GLB from the parts (work/out/parts.npz):
  decimate -> weld/duplicate for UV seams -> xatlas 2048 atlas -> bake base colour from 3D
  position (skin_bake, same painter as v10) -> 15-bone weights (nearest surface on the v3.1
  body + surface diffusion) -> smooth normals -> work/out/npc_skin_v3.glb
Usage: PYTHONPATH=/tmp/pylibs python3 work/assemble_skin.py [target_tris]
"""
import os, sys, json, struct, io, time
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import skin_tools as st

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
A = f'{ROOT}/game/assets'
OUT = f'{ROOT}/work/out'
DEST = f'{OUT}/npc_skin_v3.glb'


def log(*a):
    print(*a, flush=True)


t00 = time.time()
z = np.load(f'{OUT}/parts.npz')
P = {}
F = {}
for k in ['body', 'head', 'handR', 'footR', 'footL']:
    P[k] = z[k + '_V'].astype(np.float64); F[k] = z[k + '_F'].astype(np.int64)
# left hand = mirror of the good right-hand remesh (the +x side of the old skin is broken)
Vm = P['handR'].copy(); Vm[:, 0] *= -1
P['handL'] = Vm; F['handL'] = F['handR'][:, [0, 2, 1]].copy()
log('parts:', {k: (len(P[k]), len(F[k])) for k in P})

import fast_simplification as fs


def decimate(V, F, target):
    if len(F) <= target:
        return V, F
    Vs, Fs = fs.simplify(V.astype(np.float32), F.astype(np.int32), target_reduction=1 - target / len(F), agg=7)
    return Vs.astype(np.float64), Fs.astype(np.int64)


budgets = {'body': int(sys.argv[1]) if len(sys.argv) > 1 else 43000, 'head': 5200, 'handR': 4600, 'handL': 4600, 'footR': 2600, 'footL': 2600}
for k in ['body', 'head', 'handR', 'footR', 'footL']:
    if k == 'head':
        continue                      # raw old-skin head already ~5.4k tris, keep exact shape
    V, Fc = decimate(P[k], F[k], budgets[k])
    V = V.astype(np.float64); Fc = Fc.astype(np.int64)
    # drop unused verts
    used = np.unique(Fc); rm = -np.ones(len(V), np.int64); rm[used] = np.arange(len(used)); V = V[used]; Fc = rm[Fc]
    P[k], F[k] = V, Fc
    log('  %s -> %d verts %d tris' % (k, len(V), len(Fc)))
# left hand from the (already decimated) right hand geometry: rebuild from decimated handR
Vm = P['handR'].copy(); Vm[:, 0] *= -1
P['handL'] = Vm; F['handL'] = F['handR'][:, [0, 2, 1]].copy()

# light relaxation of the remeshed body (removes marching-cube ripples; keeps the form)
import scipy.sparse as sp


def relax(V, F, iters, lam):
    n = len(V)
    e = np.concatenate([F[:, [0, 1]], F[:, [1, 2]], F[:, [2, 0]]])
    e = np.concatenate([e, e[:, ::-1]])
    adj = sp.coo_matrix((np.ones(len(e)), (e[:, 0], e[:, 1])), shape=(n, n)).tocsr(); adj.data[:] = 1.0
    deg = np.asarray(adj.sum(1)).ravel(); deg[deg == 0] = 1
    M = sp.diags(1.0 / deg) @ adj
    for _ in range(iters):
        V = V + lam * (M @ V - V)
    return V


for k in ['body', 'footR', 'footL', 'handR', 'handL']:
    P[k] = relax(P[k], F[k], 2, 0.35)

# melt the collar / sternum step and the shoulder-armpit roughness into the body surface
Vb = P['body']; Fb = F['body']
nb = len(Vb)
eb = np.concatenate([Fb[:, [0, 1]], Fb[:, [1, 2]], Fb[:, [2, 0]]])
eb = np.concatenate([eb, eb[:, ::-1]])
Ab = sp.coo_matrix((np.ones(len(eb)), (eb[:, 0], eb[:, 1])), shape=(nb, nb)).tocsr(); Ab.data[:] = 1.0
degb = np.asarray(Ab.sum(1)).ravel(); degb[degb == 0] = 1
Mb = sp.diags(1.0 / degb) @ Ab

def masked_relax(V, M, mask, iters, lam=0.5):
    for _ in range(iters):
        V = V + (mask * lam)[:, None] * (M @ V - V)
    return V

axb = np.abs(Vb[:, 0]); yb = Vb[:, 1]
rnb = np.sqrt(Vb[:, 0] ** 2 + (Vb[:, 2] - 0.015) ** 2)
# soft weights (no hard mask edge, so no new crease at the border)
w_notch = (np.clip((0.155 - axb) / 0.045, 0, 1) * np.clip((yb - 1.28) / 0.07, 0, 1) * np.clip((1.51 - yb) / 0.025, 0, 1)
           * (1 - np.clip((0.135 - rnb) / 0.025, 0, 1) * np.clip((yb - 1.435) / 0.02, 0, 1)))
w_sh = np.clip((yb - 1.25) / 0.04, 0, 1) * np.clip((1.43 - yb) / 0.04, 0, 1) * np.clip((axb - 0.11) / 0.03, 0, 1) * np.clip((0.30 - axb) / 0.04, 0, 1)
Vb = masked_relax(Vb, Mb, w_notch, 26, 0.5)
Vb = masked_relax(Vb, Mb, w_sh, 14, 0.5)
P['body'] = Vb
# keep soles flat on the floor after relaxation
for k in ['footR', 'footL']:
    P[k][:, 1] = np.maximum(P[k][:, 1], 0.002)

# ---------------- combine ----------------
keys = ['body', 'head', 'handR', 'handL', 'footR', 'footL']
V = np.concatenate([P[k] for k in keys], 0)
F = np.concatenate([F[k] + sum(len(P[q]) for q in keys[:i]) for i, k in enumerate(keys)], 0)
log('combined: verts', len(V), 'tris', len(F), 'bbox', V.min(0).round(3), V.max(0).round(3))

# single pass of welding duplicate vertices inside each part (removes decimation splits)
# (parts stay separate meshes; they overlap by a few cm at the cuffs)

# ---------------- UV atlas ----------------
import xatlas
atlas = xatlas.Atlas(); atlas.add_mesh(V.astype(np.float32), F.astype(np.uint32))
po = xatlas.PackOptions(); po.resolution = 2048; po.padding = 4; po.bilinear = True
coo = xatlas.ChartOptions(); coo.max_iterations = 2
atlas.generate(coo, po)
vmap, T2, UV = atlas[0]
vmap = np.asarray(vmap).astype(np.int64); T2 = np.asarray(T2).astype(np.int64); UV = np.asarray(UV, dtype=np.float32)
P2 = V[vmap]
log('atlas: verts', len(P2), 'tris', len(T2), 'charts', atlas.chart_count, 'util', round(float(atlas.utilization), 3))

# ---------------- normals (area weighted, welded by position) ----------------
key = np.round(P2 * 1e5).astype(np.int64)
uq, inv = np.unique(key, axis=0, return_inverse=True)
wid = inv.reshape(-1); nw = len(uq)
Tw = wid[T2]
fn = np.cross(P2[T2[:, 1]] - P2[T2[:, 0]], P2[T2[:, 2]] - P2[T2[:, 0]])
accN = np.zeros((nw, 3))
for kk in range(3):
    np.add.at(accN, Tw[:, kk], fn)
accN /= np.maximum(np.linalg.norm(accN, axis=1, keepdims=True), 1e-12)
N2 = accN[wid].astype(np.float32)

# ---------------- weights ----------------
import trimesh
BA, BT, _ = st.mesh(f'{A}/npc_organs_v3.glb', 'NPC_Body')
BP = BA['POSITION'].astype(np.float64)
OD = st.skin_dense(BA['JOINTS_0'].astype(np.int64), BA['WEIGHTS_0'].astype(np.float64), len(BP))
# unique positions for the transfer
t0 = time.time()
bm2 = trimesh.Trimesh(BP, BT, process=False)
cp2, d2, tr2 = trimesh.proximity.closest_point(bm2, uq / 1e5)
w2 = trimesh.triangles.points_to_barycentric(BP[BT[tr2]], cp2)
D_w = np.einsum('kb,kbj->kj', w2, OD[BT[tr2]])
log('weights: nearest-surface transfer %.1fs; dist median %.3f p95 %.3f max %.3f' % (time.time() - t0, np.median(d2), np.percentile(d2, 95), d2.max()))
e = np.concatenate([Tw[:, [0, 1]], Tw[:, [1, 2]], Tw[:, [2, 0]]])
e = np.concatenate([e, e[:, ::-1]])
adj = sp.coo_matrix((np.ones(len(e)), (e[:, 0], e[:, 1])), shape=(nw, nw)).tocsr(); adj.data[:] = 1.0
deg = np.asarray(adj.sum(1)).ravel(); deg[deg == 0] = 1
M = sp.diags(1.0 / deg) @ adj
U = D_w.copy()
# trunk override: the transfer alone blends Chest into Head too low on the chest (the finished
# chest was half Head-weighted at y 1.44-1.49 -> the chest skin got pulled apart in poses).
# Trunk skin (|x| < 0.145): Hips -> Chest around the Chest joint, Chest -> Head only at the neck.
Q = uq / 1e5
axq = np.abs(Q[:, 0]); yq = Q[:, 1]
def sstep(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)
m_tr = np.clip((0.145 - axq) / 0.03, 0, 1) * sstep(0.96, 1.02, yq) * np.clip((1.505 - yq) / 0.012, 0, 1)
t1 = sstep(1.11, 1.31, yq); t2 = sstep(1.465, 1.50, yq)
Cw = np.zeros_like(U)
Cw[:, 0] = (1 - t1) * m_tr; Cw[:, 1] = t1 * (1 - t2) * m_tr; Cw[:, 2] = t1 * t2 * m_tr
U = U * (1 - m_tr[:, None]) + Cw
# upper-chest / shoulder cap override: the yoke and chest above y 1.27 stay with Chest (Head only at the
# neck); the upper arm takes over only outboard of the shoulder joint (|x| 0.16 -> 0.21). Without this
# the yoke half-followed the raised arm and folded open into a hole.
m_up = sstep(1.27, 1.32, yq) * np.clip((1.505 - yq) / 0.012, 0, 1)
w_arm = sstep(0.158, 0.208, axq) * m_up
w_rest = m_up * (1 - w_arm)
Cw = np.zeros_like(U)
Cw[:, 0] = (1 - t1) * w_rest; Cw[:, 1] = t1 * (1 - t2) * w_rest; Cw[:, 2] = t1 * t2 * w_rest
Cw[np.arange(len(Q)), np.where(Q[:, 0] > 0, 3, 6)] = w_arm
U = U * (1 - m_up[:, None]) + Cw
for _ in range(10):
    U = 0.5 * U + 0.5 * (M @ U)
s = U.sum(1, keepdims=True); s[s == 0] = 1; U /= s
order = np.argsort(-U, axis=1)[:, :4]
vals = np.take_along_axis(U, order, 1); vals = np.maximum(vals, 0); vals /= np.maximum(vals.sum(1, keepdims=True), 1e-12)
J2 = order[wid].astype(np.uint16); W2 = vals[wid].astype(np.float32)
short = ['Hips', 'Chest', 'Head', 'LUArm', 'LFArm', 'LHand', 'RUArm', 'RFArm', 'RHand', 'LThigh', 'LShin', 'LFoot', 'RThigh', 'RShin', 'RFoot']
dom = U.argmax(1)
log('weight dom counts', {short[i]: int(c) for i, c in zip(*np.unique(dom, return_counts=True))})

# ---------------- base colour bake (same painter as v10) ----------------
src = open(f'{ROOT}/work/build_skin_final.py').read()
i0 = src.index('RES = 2048\nS = np.array([204, 153, 122]'); i1 = src.index('# rasterise every UV triangle')
ns = {'np': np}
exec(src[i0:i1], ns)
surf_col = ns['surf_col']
RES = 2048
S = np.array([204, 153, 122], np.float32) / 255.0
TEX = np.zeros((RES, RES, 3), np.float32); TEX[:] = S
filled = np.zeros((RES, RES), bool)
Uv = UV * RES; TT = T2
t0 = time.time()
for i in range(len(TT)):
    x0, y0 = Uv[TT[i, 0]]; x1, y1 = Uv[TT[i, 1]]; x2, y2 = Uv[TT[i, 2]]
    d = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2)
    if abs(d) < 1e-9:
        continue
    minx = max(0, int(np.floor(min(x0, x1, x2) - 1))); maxx = min(RES - 1, int(np.ceil(max(x0, x1, x2) + 1)))
    miny = max(0, int(np.floor(min(y0, y1, y2) - 1))); maxy = min(RES - 1, int(np.ceil(max(y0, y1, y2) + 1)))
    if minx > maxx or miny > maxy:
        continue
    xs = np.arange(minx, maxx + 1) + 0.5; ys = np.arange(miny, maxy + 1) + 0.5
    X, Y = np.meshgrid(xs, ys)
    w0 = ((y1 - y2) * (X - x2) + (x2 - x1) * (Y - y2)) / d
    w1 = ((y2 - y0) * (X - x2) + (x0 - x2) * (Y - y2)) / d
    w2_ = 1 - w0 - w1
    a2 = abs(d) * 0.5
    lmax = np.sqrt(max((x1 - x0) ** 2 + (y1 - y0) ** 2, (x2 - x1) ** 2 + (y2 - y1) ** 2, (x0 - x2) ** 2 + (y0 - y2) ** 2, 1e-6))
    tol = min(0.25, 1.5 * lmax / max(2 * a2, 1e-6))
    m = (w0 >= -tol) & (w1 >= -tol) & (w2_ >= -tol)
    if not m.any():
        continue
    ww = np.stack([w0[m], w1[m], w2_[m]], 1)
    ww = np.clip(ww, 0, 1); ww /= ww.sum(1, keepdims=True)
    pc = ww @ P2[TT[i]]
    nc = ww @ N2[TT[i]].astype(np.float64)
    nc /= np.maximum(np.linalg.norm(nc, axis=1, keepdims=True), 1e-9)
    TEX[miny:maxy + 1, minx:maxx + 1][m] = surf_col(pc, nc)
    filled[miny:maxy + 1, minx:maxx + 1][m] = True
    if i % 10000 == 0:
        log('  baked tri', i, '/', len(TT), '%.1fs' % (time.time() - t0))
log('baked texels', int(filled.sum()), 'of', RES * RES, '%.1fs' % (time.time() - t0))
TEX_ = TEX.copy(); Fm = filled.copy()
for _ in range(3):
    acc = np.zeros_like(TEX_); cnt = np.zeros(Fm.shape, np.float32)
    for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
        sh = np.roll(TEX_, (dy, dx), (0, 1)); sf = np.roll(Fm, (dy, dx), (0, 1)).astype(np.float32)
        acc += sh * sf[:, :, None]; cnt += sf
    newf = (~Fm) & (cnt > 0)
    TEX_[newf] = acc[newf] / cnt[newf][:, None]
    Fm = Fm | newf
from PIL import Image
png_buf = io.BytesIO()
Image.fromarray((np.clip(TEX_, 0, 1) * 255 + 0.5).astype(np.uint8), 'RGB').save(png_buf, format='PNG', optimize=False)
png_bytes = png_buf.getvalue()
Image.fromarray((np.clip(TEX_, 0, 1) * 255 + 0.5).astype(np.uint8), 'RGB').save(f'{ROOT}/work/previews/skin_v3_basecolor.png')
log('texture png', len(png_bytes), 'bytes')

# ---------------- write GLB ----------------
from pygltflib import (GLTF2, Scene, Node, Mesh, Primitive, Attributes, Accessor, BufferView, Material,
                       PbrMetallicRoughness, Texture, Image as GImage, Sampler, TextureInfo, Buffer, Asset)
blob = bytearray(); bvs = []; accs = []


def add(arr, ctype, atype, target=None, minmax=False, normalized=False):
    global blob
    while len(blob) % 4:
        blob.append(0)
    off = len(blob); b = np.ascontiguousarray(arr).tobytes(); blob += b
    bvs.append(BufferView(buffer=0, byteOffset=off, byteLength=len(b), target=target))
    a = Accessor(bufferView=len(bvs) - 1, componentType=ctype, count=len(arr), type=atype)
    if normalized:
        a.normalized = True
    if minmax:
        a.min = arr.min(0).tolist(); a.max = arr.max(0).tolist()
    accs.append(a); return len(accs) - 1


V2 = P2.astype(np.float32); UVf = UV.astype(np.float32)
C2 = np.zeros((len(V2), 4), np.uint8) + 255
Aidx = Attributes(
    POSITION=add(V2, 5126, 'VEC3', 34962, True),
    NORMAL=add(N2, 5126, 'VEC3', 34962),
    TEXCOORD_0=add(UVf, 5126, 'VEC2', 34962),
    COLOR_0=add(C2, 5121, 'VEC4', 34962, normalized=True),
    JOINTS_0=add(J2.astype(np.uint16), 5123, 'VEC4', 34962),
    WEIGHTS_0=add(W2.astype(np.float32), 5126, 'VEC4', 34962),
)
ind = add(T2.reshape(-1).astype(np.uint32), 5125, 'SCALAR', 34963)
while len(blob) % 4:
    blob.append(0)
img_off = len(blob); blob += png_bytes
bvs.append(BufferView(buffer=0, byteOffset=img_off, byteLength=len(png_bytes)))
img_idx = len(bvs) - 1
g = GLTF2(asset=Asset(version='2.0', generator='the-cell skin v3 (remesh + fresh atlas)'),
          scene=0, scenes=[Scene(nodes=[0])],
          nodes=[Node(name='NPC_Skin', mesh=0)],
          meshes=[Mesh(name='NPC_Skin', primitives=[Primitive(attributes=Aidx, indices=ind, mode=4, material=0)])],
          materials=[Material(name='NPC_Skin_Solid',
                              pbrMetallicRoughness=PbrMetallicRoughness(baseColorFactor=[1, 1, 1, 1],
                                                                         baseColorTexture=TextureInfo(index=0),
                                                                         metallicFactor=0.0, roughnessFactor=0.72),
                              doubleSided=False)],
          textures=[Texture(source=0, sampler=0)],
          images=[GImage(bufferView=img_idx, mimeType='image/png', name='npc_skin_basecolor')],
          samplers=[Sampler(magFilter=9729, minFilter=9987, wrapS=33071, wrapT=33071)],
          accessors=accs, bufferViews=bvs, buffers=[Buffer(byteLength=len(blob))])
g.set_binary_blob(bytes(blob))
g.save_binary(DEST)
log('wrote', DEST, os.path.getsize(DEST), 'bytes; verts', len(V2), 'tris', len(T2), 'total %.1fs' % (time.time() - t00))
