#!/usr/bin/env python3
"""THE CELL skin repair v2: re-orient faces, rebuild smooth normals, rebuild the 15-bone
weights by targeted transfer from the clean old body, keep the UV atlas + baked texture.

Inputs (game/assets):
  npc_skin_solid.glb            current shipped one-piece skin (geometry + UV + 2048 texture)
  npc_organs_v3.glb / NPC_Body  v3.1 ecorche body (dense outer envelope, outward test)
  npc_anatomy_quest_full.glb / NPC_Body  old rigged body (hand-authored 15-bone weights)
Output:
  work/out/npc_skin_v2.glb      candidate skin (same topology / UV / texture as shipped)
Run:  PYTHONPATH=/tmp/pylibs python3 work/fix_skin_v2.py [--no-weights] [--out path]
"""
import os, sys, json, struct, io, time
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import skin_tools as st

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
A = f'{ROOT}/game/assets'
OUTDIR = f'{ROOT}/work/out'
os.makedirs(OUTDIR, exist_ok=True)
OUT = f'{OUTDIR}/npc_skin_v2.glb'
DO_WEIGHTS = '--no-weights' not in sys.argv
for i, a in enumerate(sys.argv):
    if a == '--out':
        OUT = sys.argv[i + 1]


def log(*a):
    print(*a, flush=True)


t00 = time.time()
SA, T0, sj = st.mesh(f'{A}/npc_skin_solid.glb', 'NPC_Skin')
P = SA['POSITION'].astype(np.float64)
UV = SA['TEXCOORD_0'].astype(np.float32)
C0 = SA.get('COLOR_0')
T = T0.copy()
N0 = SA['NORMAL'].astype(np.float64)
J0 = SA['JOINTS_0'].astype(np.int64)
W0 = SA['WEIGHTS_0'].astype(np.float64)
log('skin verts', len(P), 'tris', len(T))

# ---- weld map (UV seams share a position -> same weights / same smooth normal)
key = np.round(P * 1e5).astype(np.int64)
uq, inv = np.unique(key, axis=0, return_inverse=True)
wid = inv.reshape(-1)
nw = len(uq)
Pw = uq / 1e5
Tw = wid[T]
log('welded verts', nw)

# ---- reference meshes
BA, BT, _ = st.mesh(f'{A}/npc_organs_v3.glb', 'NPC_Body')
BP = BA['POSITION'].astype(np.float64)
# weight source = the v3.1 ecorche body: complete hands / shoulders and clean hand-authored
# weights (the old 26k body has holes in the back of the hands and thighs bleeding into them)
OP = BP
OJ = BA['JOINTS_0'].astype(np.int64)
OW = BA['WEIGHTS_0'].astype(np.float64)
OD = st.skin_dense(OJ, OW, len(OP))

import trimesh
from scipy.spatial import cKDTree
import scipy.sparse as sp

# ---- 1. outward test + face re-orientation (drag-free: only winding changes)
cache = '/tmp/skin_v2_out.npz'
if os.path.exists(cache):
    z = np.load(cache); out, area, cp = z['out'], z['area'], z['cp']
else:
    bm = trimesh.Trimesh(BP, BT, process=False)
    C = P[T].mean(1)
    t0 = time.time()
    cp, d, tri = trimesh.proximity.closest_point(bm, C)
    log('closest point on ecorche %.1fs' % (time.time() - t0))
    fn = np.cross(P[T[:, 1]] - P[T[:, 0]], P[T[:, 2]] - P[T[:, 0]])
    area = np.linalg.norm(fn, axis=1)
    fn = fn / np.maximum(area[:, None], 1e-12)
    out = (fn * (C - cp)).sum(1)
    np.savez(cache, out=out, area=area, cp=cp)
flip = out < 0
# do not flip tiny sliver faces by a noisy test: keep them as they are when area is tiny
flip &= area > 1e-9
T = T0.copy()
T[flip] = T[flip][:, [0, 2, 1]]
Tw = wid[T]
log('flipped faces', int(flip.sum()), 'of', len(T))

# ---- 2. smooth normals over welded positions (area weighted)
fn = np.cross(P[T[:, 1]] - P[T[:, 0]], P[T[:, 2]] - P[T[:, 0]])
fl = np.linalg.norm(fn, axis=1)
fnu = fn / np.maximum(fl[:, None], 1e-12)
accN = np.zeros((nw, 3))
for k in range(3):
    np.add.at(accN, Tw[:, k], fnu * fl[:, None])
accN /= np.maximum(np.linalg.norm(accN, axis=1, keepdims=True), 1e-12)
Nw = accN[wid]                      # per render vertex (seam copies equal)
log('normals rebuilt; mean |N0.Nnew| %.3f' % np.abs((N0 * Nw).sum(1)).mean())

# ---- 3. weights: transfer from the old rigged body
if DO_WEIGHTS:
    # nearest surface point on the v3.1 body -> barycentric interpolation of its weights
    t0 = time.time()
    bm2 = trimesh.Trimesh(OP, BT, process=False)
    cp2, d2, tr2 = trimesh.proximity.closest_point(bm2, Pw)
    w2 = trimesh.triangles.points_to_barycentric(OP[BT[tr2]], cp2)
    D_w = np.einsum('kb,kbj->kj', w2, OD[BT[tr2]])
    log('nearest-surface transfer %.1fs; dist median %.3f p95 %.3f max %.3f' % (time.time() - t0, np.median(d2), np.percentile(d2, 95), d2.max()))
    np.save('/tmp/skin_v2_Draw.npy', D_w)
    src = BT[tr2][np.arange(nw), w2.argmax(1)]      # nearest source vertex (for checks only)
    np.save('/tmp/skin_v2_srcidx.npy', src)

    # graph Laplacian smoothing over welded mesh edges (stays on the skin surface)
    e = np.concatenate([Tw[:, [0, 1]], Tw[:, [1, 2]], Tw[:, [2, 0]]])
    e = np.concatenate([e, e[:, ::-1]])
    adj = sp.coo_matrix((np.ones(len(e)), (e[:, 0], e[:, 1])), shape=(nw, nw)).tocsr()
    adj.data[:] = 1.0
    deg = np.asarray(adj.sum(1)).ravel()
    deg[deg == 0] = 1
    M = sp.diags(1.0 / deg) @ adj
    # isolated vertices (if any) stay as transferred
    U = D_w.copy()
    ITERS = 10
    for _ in range(ITERS):
        U = 0.5 * U + 0.5 * (M @ U)
    D_w = U
    s = D_w.sum(1, keepdims=True)
    s[s == 0] = 1
    D_w /= s
    # evaluate vs source dominant joint at nearest surface
    short = ['Hips', 'Chest', 'Head', 'LUArm', 'LFArm', 'LHand', 'RUArm', 'RFArm', 'RHand', 'LThigh', 'LShin', 'LFoot', 'RThigh', 'RShin', 'RFoot']
    dom_new = D_w.argmax(1)
    mism = dom_new != OD[src].argmax(1)
    D_raw = np.load('/tmp/skin_v2_Draw.npy')
    log('raw transfer mismatch vs source before smoothing: %.1f%%' % (100 * (D_raw.argmax(1) != OD[src].argmax(1)).mean()))
    handsel = (Pw[:, 1] > 0.70) & (Pw[:, 1] < 0.90) & (np.abs(Pw[:, 0]) > 0.27)
    if handsel.any():
        dh = D_w[handsel].mean(0); oh = OD[src[handsel]].mean(0)
        tp = np.argsort(-dh)[:4]; tpo = np.argsort(-oh)[:4]
        log('  hand region n=%d new:' % int(handsel.sum()), [(short[t], round(float(dh[t]), 2)) for t in tp], ' src:', [(short[t], round(float(oh[t]), 2)) for t in tpo])
    log('dominant-joint mismatch vs source after smoothing: %d / %d = %.1f%%' % (int(mism.sum()), nw, 100 * mism.mean()))
    # report arm / shoulder / hand samples
    for (yy, ax) in [(1.42, 0.20), (1.35, 0.24), (1.25, 0.28), (1.05, 0.31), (0.95, 0.31), (0.88, 0.31), (0.84, 0.31)]:
        sel = (np.abs(Pw[:, 1] - yy) < 0.02) & (np.abs(np.abs(Pw[:, 0]) - ax) < 0.03) & (Pw[:, 0] > 0)
        if sel.sum():
            d = D_w[sel].mean(0); o = OD[src[sel]].mean(0)
            top = np.argsort(-d)[:3]; topo = np.argsort(-o)[:3]
            log('  y=%.2f x~%.2f n=%3d new:' % (yy, ax, int(sel.sum())), [(short[t], round(float(d[t]), 2)) for t in top],
                ' old:', [(short[t], round(float(o[t]), 2)) for t in topo])
    # top-4 per welded vertex
    order = np.argsort(-D_w, axis=1)[:, :4]
    vals = np.take_along_axis(D_w, order, 1)
    vals = np.maximum(vals, 0)
    vals /= np.maximum(vals.sum(1, keepdims=True), 1e-12)
    J = order[wid].astype(np.uint16)
    W = vals[wid].astype(np.float32)
    J0, W0 = J, W
    np.save('/tmp/skin_v2_Dw.npy', D_w)

# ---- 4. write GLB (same material / texture / UV as shipped, new normals / winding / weights)
d0, j0, boff0, acc0 = st.read_glb(f'{A}/npc_skin_solid.glb')
img_bv = j0['images'][0]['bufferView']
bv = j0['bufferViews'][img_bv]
png_bytes = d0[boff0 + bv.get('byteOffset', 0): boff0 + bv.get('byteOffset', 0) + bv['byteLength']]
from pygltflib import (GLTF2, Scene, Node, Mesh, Primitive, Attributes, Accessor, BufferView, Material,
                       PbrMetallicRoughness, Texture, Image as GImage, Sampler, TextureInfo, Buffer, Asset)

blob = bytearray()
bvs = []; accs = []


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


V2 = P.astype(np.float32); N2 = Nw.astype(np.float32); UVf = UV.astype(np.float32)
C2 = np.zeros((len(V2), 4), np.uint8) + 255
Aidx = Attributes(
    POSITION=add(V2, 5126, 'VEC3', 34962, True),
    NORMAL=add(N2, 5126, 'VEC3', 34962),
    TEXCOORD_0=add(UVf, 5126, 'VEC2', 34962),
    COLOR_0=add(C2, 5121, 'VEC4', 34962, normalized=True),
    JOINTS_0=add(J0.astype(np.uint16), 5123, 'VEC4', 34962),
    WEIGHTS_0=add(W0.astype(np.float32), 5126, 'VEC4', 34962),
)
ind = add(T.reshape(-1).astype(np.uint32), 5125, 'SCALAR', 34963)
while len(blob) % 4:
    blob.append(0)
img_off = len(blob); blob += png_bytes
bvs.append(BufferView(buffer=0, byteOffset=img_off, byteLength=len(png_bytes)))
img_idx = len(bvs) - 1
g = GLTF2(asset=Asset(version='2.0', generator='the-cell skin fix v2'),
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
g.save_binary(OUT)
log('wrote', OUT, os.path.getsize(OUT), 'bytes in %.1fs' % (time.time() - t00))
