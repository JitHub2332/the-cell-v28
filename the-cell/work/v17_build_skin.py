"""v17 skin build: clean SDF body (v17_skin_body.npz) + full school hands -> NPC_Skin GLB.

  - hands: school hand.glb (12,728 tris, watertight), same transform as v16, fan narrowed 36 %
  - wrist stumps of the body tapered so they hide inside the hand cuffs
  - xatlas 2048 UV atlas, base colour bake with v17_paint (3D rest-space paint -> no UV stretch)
  - analytic 15-bone weights (physical bend lines: shoulder 1.30-1.34, elbow 1.10, wrist 0.97,
    hip 0.83-0.90, knee 0.443-0.505, ankle 0.075-0.115, neck 1.445-1.505) + 3 smoothing passes
  - COLOR_0 = white RGB + regionId/255 (same 0..15 map as bodyMap.js)
Writes work/out/npc_skin_v17.glb, work/out/v17_skin_final.npz (all final attributes).
Run: PYTHONPATH=/tmp/pylibs python3 -u work/v17_build_skin.py
"""
import io, json, os, struct, sys, time
import numpy as np
import scipy.sparse as sp
import trimesh
from PIL import Image
from scipy.spatial import cKDTree

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import v17_paint as paint

ROOT = '/workspace/chats/49df1dafeb22a3c0c322fc66'
CELL = ROOT + '/the-cell'
A = CELL + '/game/assets'
OUT = CELL + '/work/out'
RES = 2048
t00 = time.time()


def log(*a): print(*a, flush=True)


def sm(t):
    t = np.clip(t, 0.0, 1.0); return t * t * (3 - 2 * t)


def sstep(a, b, x):
    return sm((x - a) / (b - a))


def vertex_normals(V, F):
    fn = np.cross(V[F[:, 1]] - V[F[:, 0]], V[F[:, 2]] - V[F[:, 0]])
    vn = np.zeros_like(V)
    for k in range(3):
        np.add.at(vn, F[:, k], fn)
    l = np.linalg.norm(vn, axis=1, keepdims=True); l[l < 1e-12] = 1.0
    return vn / l


# ---------------------------------------------------------------- body
z = np.load(f'{OUT}/v17_skin_body.npz')
Vb = z['V'].astype(np.float64); Fb = z['F'].astype(np.int64)
# taper the forearm stump below y 1.02 so it hides inside the school-hand cuff
m = (np.abs(Vb[:, 0]) > 0.19) & (Vb[:, 1] < 1.03)
yb = Vb[m, 1]
k = 1.0 - 0.42 * sm((1.02 - yb) / 0.060)
sgn = np.sign(Vb[m, 0])
cx = np.full(len(yb), 0.236); cz = np.full(len(yb), 0.018)
Vb[m, 0] = sgn * (cx + (np.abs(Vb[m, 0]) - cx) * k)
Vb[m, 2] = cz + (Vb[m, 2] - cz) * k
log('body: %d verts %d tris bbox %s..%s' % (len(Vb), len(Fb), Vb.min(0).round(3), Vb.max(0).round(3)))

# ---------------------------------------------------------------- hands from school hand.glb
hd = open(ROOT + '/game/assets/hand.glb', 'rb').read()
n = struct.unpack_from('<I', hd, 12)[0]; jh = json.loads(hd[20:20 + n]); hbo = 20 + n + 8


def hacc(i, dt):
    a = jh['accessors'][i]; bv = jh['bufferViews'][a['bufferView']]; off = hbo + bv.get('byteOffset', 0) + a.get('byteOffset', 0)
    nc_ = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4}[a['type']]
    return np.frombuffer(hd, dtype=dt, count=a['count'] * nc_, offset=off).reshape(a['count'], nc_)


hpr = jh['meshes'][0]['primitives'][0]
PS = hacc(hpr['attributes']['POSITION'], '<f4').astype(np.float64)
IS = hacc(hpr['indices'], '<u2').astype(np.int64).reshape(-1, 3)
C0 = np.array([0.0252, 0.0547, -0.025])
PS = C0[None, :] + (PS - C0[None, :])
hands = {}
for side in ('L', 'R'):
    if side == 'L':
        V = np.stack([-PS[:, 1] + 0.2877, PS[:, 2] + 1.010, PS[:, 0] - 0.0142], 1); F = IS.copy()
    else:
        V = np.stack([PS[:, 1] - 0.2877, PS[:, 2] + 1.010, PS[:, 0] - 0.0142], 1); F = IS.copy()
    uw, inv = np.unique(np.round(V, 6), axis=0, return_inverse=True)
    Vw = np.zeros((len(uw), 3)); cnt = np.bincount(inv, minlength=len(uw)); np.add.at(Vw, inv, V); Vw /= cnt[:, None]
    Fw = inv[F]; Fw = Fw[(Fw[:, 0] != Fw[:, 1]) & (Fw[:, 1] != Fw[:, 2]) & (Fw[:, 0] != Fw[:, 2])]
    kf = 1.0 - 0.36 * sm((0.930 - Vw[:, 1]) / 0.075)
    Vw[:, 2] = 0.0358 + (Vw[:, 2] - 0.0358) * kf
    vol = np.einsum('ij,ij->i', Vw[Fw[:, 0]], np.cross(Vw[Fw[:, 1]], Vw[Fw[:, 2]])).sum() / 6
    if vol < 0:
        Fw = Fw[:, [0, 2, 1]].copy(); vol = -vol
    E = np.sort(np.vstack([Fw[:, [0, 1]], Fw[:, [1, 2]], Fw[:, [2, 0]]]), axis=1); _, ec = np.unique(E, axis=0, return_counts=True)
    log('hand%s: verts %d tris %d vol %+.5f boundary %d nonmanifold %d bbox %s..%s' % (
        side, len(Vw), len(Fw), vol, int((ec == 1).sum()), int((ec > 2).sum()), Vw.min(0).round(3), Vw.max(0).round(3)))
    hands[side] = (Vw, vertex_normals(Vw, Fw), Fw)

# ---------------------------------------------------------------- combine
keys = ['body', 'handL', 'handR']
parts = {'body': (Vb, None, Fb), 'handL': hands['L'], 'handR': hands['R']}
V = np.concatenate([parts[k][0] for k in keys], 0)
F = np.concatenate([parts[k][2] + sum(len(parts[q][0]) for q in keys[:i]) for i, k in enumerate(keys)], 0)
is_body = np.zeros(len(V), bool); is_body[:len(Vb)] = True
is_handL = np.zeros(len(V), bool); is_handL[len(Vb):len(Vb) + len(hands['L'][0])] = True
is_handR = np.zeros(len(V), bool); is_handR[len(Vb) + len(hands['L'][0]):] = True
log('combined: verts %d tris %d' % (len(V), len(F)))

# ---------------------------------------------------------------- UV atlas
import xatlas
atlas = xatlas.Atlas(); atlas.add_mesh(V.astype(np.float32), F.astype(np.uint32))
po = xatlas.PackOptions(); po.resolution = RES; po.padding = 4; po.bilinear = True
coo = xatlas.ChartOptions(); coo.max_iterations = 2
atlas.generate(coo, po)
vmap, T2, UV = atlas[0]
vmap = np.asarray(vmap).astype(np.int64); T2 = np.asarray(T2).astype(np.int64); UV = np.asarray(UV, dtype=np.float32)
P2 = V[vmap]
log('atlas: verts %d tris %d charts %d util %.3f (%.1fs)' % (len(P2), len(T2), atlas.chart_count, float(atlas.utilization), time.time() - t00))
# part masks at the atlas vertex level (vmap maps new vertex -> original vertex)
m_body = is_body[vmap]; m_hL = is_handL[vmap]; m_hR = is_handR[vmap]

# ---------------------------------------------------------------- normals (welded)
key = np.round(P2 * 1e5).astype(np.int64)
uq, inv = np.unique(key, axis=0, return_inverse=True)
wid = np.asarray(inv).reshape(-1); nw = len(uq); Tw = wid[T2]
fn = np.cross(P2[T2[:, 1]] - P2[T2[:, 0]], P2[T2[:, 2]] - P2[T2[:, 0]])
accN = np.zeros((nw, 3))
for kk in range(3):
    np.add.at(accN, Tw[:, kk], fn)
accN /= np.maximum(np.linalg.norm(accN, axis=1, keepdims=True), 1e-12)
N2 = accN[wid].astype(np.float32)

# ---------------------------------------------------------------- analytic weights
Q = uq / 1e5
axq = np.abs(Q[:, 0]); yq = Q[:, 1]; xq = Q[:, 0]
D = np.zeros((nw, 15))
# head / chest / hips
w_head = sstep(1.445, 1.505, yq)
w_chest = (1 - w_head) * sstep(1.045, 1.155, yq)
w_hips = 1 - w_head - w_chest
D[:, 2] += w_head; D[:, 1] += w_chest; D[:, 0] += w_hips
# arms: torso -> arm at the armpit crease (x 0.152-0.168 below the shoulder; wider blend at the deltoid)
up_shoulder = sstep(1.295, 1.345, yq)
# arm/torso split threshold follows the gap: thigh outer max 0.180 at y 0.945, arm inner >= 0.205 there;
# at y 1.0 hip <= 0.158 and arm inner 0.186; above 1.04 torso <= 0.149 and arm inner >= 0.161
t_gap = np.interp(yq, [0.90, 0.945, 0.975, 1.005, 1.040], [0.187, 0.187, 0.179, 0.173, 0.1545])
t_arm_low = sstep(t_gap - 0.006, t_gap + 0.006, axq)
t_arm_up = sstep(0.140, 0.210, axq)                    # deltoid blending into the shoulder yoke
t_arm = (1 - up_shoulder) * t_arm_low + up_shoulder * t_arm_up
t_arm *= sstep(0.895, 0.910, yq)                       # nothing below the hip belongs to an arm
# remove the arm share from the torso weights (torso is ax < 0.15 -> t_arm is ~0 there; the shoulder overlap picks it up)
D *= (1 - t_arm)[:, None]
# arm bones: upper arm vs forearm (elbow at 1.097)
w_fore = 1 - sstep(1.055, 1.140, yq)
side_L = xq >= 0
D[:, 3] += np.where(side_L, t_arm * (1 - w_fore), 0.0)
D[:, 6] += np.where(~side_L, t_arm * (1 - w_fore), 0.0)
D[:, 4] += np.where(side_L, t_arm * w_fore, 0.0)
D[:, 7] += np.where(~side_L, t_arm * w_fore, 0.0)
# legs: hips -> thigh (hip crease 0.83-0.905), crotch centre stays with hips
ax_gate = 1 - (1 - sstep(0.008, 0.055, axq)) * sstep(0.795, 0.845, yq)   # crotch centre stays with hips; feet/legs below are free
w_leg = (1 - sstep(0.830, 0.905, yq)) * ax_gate * (t_arm < 0.5)
# only take the leg share from Hips (legs are below the arm zone)
take = np.minimum(w_leg, D[:, 0])
D[:, 0] -= take
w_shin = 1 - sstep(0.443, 0.505, yq)
w_foot = 1 - sstep(0.075, 0.115, yq)
# among shin/foot: foot takes from shin
thigh_share = take * (1 - w_shin); shin_share = take * w_shin * (1 - w_foot); foot_share = take * w_shin * w_foot
D[:, 9] += np.where(side_L, thigh_share, 0.0); D[:, 12] += np.where(~side_L, thigh_share, 0.0)
D[:, 10] += np.where(side_L, shin_share, 0.0); D[:, 13] += np.where(~side_L, shin_share, 0.0)
D[:, 11] += np.where(side_L, foot_share, 0.0); D[:, 14] += np.where(~side_L, foot_share, 0.0)
# hands: 100 % forearm (same convention as v16: the hand mesh sits over the forearm / hand bone tip)
D[wid[m_hL], :] = 0.0; D[wid[m_hL], 4] = 1.0
D[wid[m_hR], :] = 0.0; D[wid[m_hR], 7] = 1.0
s = D.sum(1, keepdims=True); s[s < 1e-9] = 1.0; D /= s
# smooth 3 passes over the body only (keep hands rigid)
e = np.concatenate([Tw[:, [0, 1]], Tw[:, [1, 2]], Tw[:, [2, 0]]]); e = np.concatenate([e, e[:, ::-1]])
adj = sp.coo_matrix((np.ones(len(e)), (e[:, 0], e[:, 1])), shape=(nw, nw)).tocsr(); adj.data[:] = 1.0
deg = np.asarray(adj.sum(1)).ravel(); deg[deg == 0] = 1
M = sp.diags(1.0 / deg) @ adj
hm_wL = np.zeros(nw, bool); hm_wL[wid[m_hL]] = True
hm_wR = np.zeros(nw, bool); hm_wR[wid[m_hR]] = True
hand_w = hm_wL | hm_wR
D_rigid = D.copy()
for _ in range(3):
    D = 0.5 * D + 0.5 * (M @ D)
    D[hand_w] = D_rigid[hand_w]
s = D.sum(1, keepdims=True); s[s < 1e-9] = 1.0; D /= s
order = np.argsort(-D, axis=1)[:, :4]
vals = np.take_along_axis(D, order, 1); vals = np.maximum(vals, 0); vals /= np.maximum(vals.sum(1, keepdims=True), 1e-12)
J2 = order[wid].astype(np.uint16); W2 = vals[wid].astype(np.float32)
short = ['Hips', 'Chest', 'Head', 'LUArm', 'LFArm', 'LHand', 'RUArm', 'RFArm', 'RHand', 'LThigh', 'LShin', 'LFoot', 'RThigh', 'RShin', 'RFoot']
dom = D.argmax(1)
log('weight dom counts', {short[i]: int(c) for i, c in zip(*np.unique(dom, return_counts=True))})

# ---------------------------------------------------------------- region ids (COLOR_0.a) from dominant bone
REG_BONE = [3, 1, 0, 4, 6, 8, 5, 7, 9, 10, 12, 14, 11, 13, 15]
reg = np.array([REG_BONE[b] for b in dom], np.uint8)
# torso: chest vs abdomen/pelvis split at y 1.19; neck band 1.452..1.502 on the centre line
torso = (dom == 0) | (dom == 1)
reg[torso & (yq > 1.19)] = 2
reg[torso & (yq <= 1.19)] = 3
reg[torso & (yq > 1.452) & (yq < 1.502) & (axq < 0.085)] = 1
reg[wid[m_hL]] = 8; reg[wid[m_hR]] = 9
COL2 = np.zeros((len(P2), 4), np.uint8) + 255
COL2[:, 3] = reg[wid]
log('regions', {int(k): int(v) for k, v in zip(*np.unique(COL2[:, 3], return_counts=True))})

# ---------------------------------------------------------------- base colour bake
TEX = np.zeros((RES, RES, 3), np.float32); TEX[:] = paint.S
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
    xs_ = np.arange(minx, maxx + 1) + 0.5; ys_ = np.arange(miny, maxy + 1) + 0.5
    X, Y = np.meshgrid(xs_, ys_)
    w0 = ((y1 - y2) * (X - x2) + (x2 - x1) * (Y - y2)) / d
    w1 = ((y2 - y0) * (X - x2) + (x0 - x2) * (Y - y2)) / d
    w2_ = 1 - w0 - w1
    a2 = abs(d) * 0.5
    lmax = np.sqrt(max((x1 - x0) ** 2 + (y1 - y0) ** 2, (x2 - x1) ** 2 + (y2 - y1) ** 2, (x0 - x2) ** 2 + (y0 - y2) ** 2, 1e-6))
    tol = min(0.25, 1.5 * lmax / max(2 * a2, 1e-6))
    m_ = (w0 >= -tol) & (w1 >= -tol) & (w2_ >= -tol)
    if not m_.any():
        continue
    ww = np.stack([w0[m_], w1[m_], w2_[m_]], 1)
    ww = np.clip(ww, 0, 1); ww /= ww.sum(1, keepdims=True)
    pc = ww @ P2[TT[i]]
    nc = ww @ N2[TT[i]].astype(np.float64)
    nc /= np.maximum(np.linalg.norm(nc, axis=1, keepdims=True), 1e-9)
    TEX[miny:maxy + 1, minx:maxx + 1][m_] = paint.surf_col(pc, nc)
    filled[miny:maxy + 1, minx:maxx + 1][m_] = True
    if i % 15000 == 0:
        log('  baked tri', i, '/', len(TT), '%.1fs' % (time.time() - t0))
log('baked texels', int(filled.sum()), 'of', RES * RES, '%.1fs' % (time.time() - t0))
TEX_ = TEX.copy(); Fm = filled.copy()
for _ in range(4):
    acc = np.zeros_like(TEX_); cnt = np.zeros(Fm.shape, np.float32)
    for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
        sh = np.roll(TEX_, (dy, dx), (0, 1)); sf = np.roll(Fm, (dy, dx), (0, 1)).astype(np.float32)
        acc += sh * sf[:, :, None]; cnt += sf
    newf = (~Fm) & (cnt > 0)
    TEX_[newf] = acc[newf] / cnt[newf][:, None]
    Fm = Fm | newf
img8 = (np.clip(TEX_, 0, 1) * 255 + 0.5).astype(np.uint8)
png_buf = io.BytesIO(); Image.fromarray(img8, 'RGB').save(png_buf, format='PNG', optimize=False)
png_bytes = png_buf.getvalue()
Image.fromarray(img8, 'RGB').save(f'{CELL}/work/previews/skin_v17_basecolor.png')
log('texture png', len(png_bytes), 'bytes')

# ---------------------------------------------------------------- save final attributes
V2 = P2.astype(np.float32); UVf = UV.astype(np.float32)
np.savez(f'{OUT}/v17_skin_final.npz', V=V2, F=T2.astype(np.int32), N=N2, UV=UVf, COL=COL2, J=J2, W=W2, is_body=m_body, is_handL=m_hL, is_handR=m_hR)

# ---------------------------------------------------------------- write GLB (single node NPC_Skin, like v16)
from pygltflib import (GLTF2, Scene, Node, Mesh, Primitive, Attributes, Accessor, BufferView, Material,
                       PbrMetallicRoughness, Texture, Image as GImage, Sampler, TextureInfo, Buffer, Asset)
blob = bytearray(); bvs = []; accs = []


def add(arr, ctype, atype, target=None, minmax=False, normalized=False):
    while len(blob) % 4:
        blob.append(0)
    off = len(blob); b = np.ascontiguousarray(arr).tobytes(); blob.extend(b)
    bvs.append(BufferView(buffer=0, byteOffset=off, byteLength=len(b), target=target))
    a = Accessor(bufferView=len(bvs) - 1, componentType=ctype, count=len(arr), type=atype)
    if normalized:
        a.normalized = True
    if minmax:
        a.min = arr.min(0).tolist(); a.max = arr.max(0).tolist()
    accs.append(a); return len(accs) - 1


Aidx = Attributes(
    POSITION=add(V2, 5126, 'VEC3', 34962, True),
    NORMAL=add(N2, 5126, 'VEC3', 34962),
    TEXCOORD_0=add(UVf, 5126, 'VEC2', 34962),
    COLOR_0=add(COL2, 5121, 'VEC4', 34962, normalized=True),
    JOINTS_0=add(J2.astype(np.uint16), 5123, 'VEC4', 34962),
    WEIGHTS_0=add(W2.astype(np.float32), 5126, 'VEC4', 34962),
)
ind = add(T2.reshape(-1).astype(np.uint32), 5125, 'SCALAR', 34963)
while len(blob) % 4:
    blob.append(0)
img_off = len(blob); blob.extend(png_bytes)
bvs.append(BufferView(buffer=0, byteOffset=img_off, byteLength=len(png_bytes)))
img_idx = len(bvs) - 1
g = GLTF2(asset=Asset(version='2.0', generator='the-cell skin v17 (clean SDF body + school hands)'),
          scene=0, scenes=[Scene(nodes=[0])],
          nodes=[Node(name='NPC_Skin', mesh=0)],
          meshes=[Mesh(name='NPC_Skin', primitives=[Primitive(attributes=Aidx, indices=ind, mode=4, material=0)])],
          materials=[Material(name='NPC_Skin_Solid',
                              pbrMetallicRoughness=PbrMetallicRoughness(baseColorFactor=[1, 1, 1, 1],
                                                                         baseColorTexture=TextureInfo(index=0),
                                                                         metallicFactor=0.0, roughnessFactor=0.72),
                              doubleSided=True)],
          textures=[Texture(source=0, sampler=0)],
          images=[GImage(bufferView=img_idx, mimeType='image/png', name='npc_skin_basecolor')],
          samplers=[Sampler(magFilter=9729, minFilter=9987, wrapS=33071, wrapT=33071)],
          accessors=accs, bufferViews=bvs, buffers=[Buffer(byteLength=len(blob))])
g.set_binary_blob(bytes(blob))
DEST = f'{OUT}/npc_skin_v17.glb'
g.save_binary(DEST)
log('wrote', DEST, os.path.getsize(DEST), 'bytes; verts', len(V2), 'tris', len(T2), 'total %.1fs' % (time.time() - t00))
