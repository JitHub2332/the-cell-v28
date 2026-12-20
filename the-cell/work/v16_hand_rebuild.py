"""v16 skin fix — replace the cracked/decimated hands with the full watertight school hands.

fast_simplification (agg=7) on the rigged hand created ~2000 open boundary edges per hand
(see work notes): the hand surface shredded in the live render.  This rebuilds the skin GLB:
  - body / head / feet / arms: unchanged verts + tris from the current asset
  - hands: full school hand.glb (12,728 tris each, closed), same transform as v16_assemble
    (finger fan narrowed 36 %), smooth outward normals, 100 % Hand bone, clean skin UV block
Writes work/out/npc_skin_v16.glb and game/assets/npc_skin_solid.glb.
Run: PYTHONPATH=/tmp/pylibs python3 -u work/v16_hand_rebuild.py
"""
import json, struct, sys
import numpy as np

R = '/workspace/chats/49df1dafeb22a3c0c322fc66'
A = R + '/the-cell/game/assets/'
OUT = R + '/the-cell/work/out/'
CLEAN_UV = (0.5234375, 0.5234375)   # centre of a clean skin block in the 2048 atlas

def log(*a): print(*a, flush=True)

# ---------------------------------------------------------------- read current skin glb
def read_glb(path):
    d = open(path, 'rb').read()
    n = struct.unpack('<I', d[12:16])[0]
    j = json.loads(d[20:20 + n]); bo = 20 + n + 8
    def acc(i):
        a = j['accessors'][i]; bv = j['bufferViews'][a['bufferView']]
        off = bo + bv.get('byteOffset', 0) + a.get('byteOffset', 0)
        dt = {5126: '<f4', 5123: '<u2', 5121: 'u1', 5125: '<u4'}[a['componentType']]
        nc = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4, 'MAT4': 16}[a['type']]
        arr = np.frombuffer(d, dtype=dt, count=a['count'] * nc, offset=off).reshape(a['count'], -1).copy()
        return arr, a
    return j, bo, d, acc

j, bo, d, acc = read_glb(A + 'npc_skin_solid.glb')
pr = j['meshes'][0]['primitives'][0]; at = pr['attributes']
P, _ = acc(at['POSITION']); P = P.astype(np.float64)
N, _ = acc(at['NORMAL']); N = N.astype(np.float64)
UV, _ = acc(at['TEXCOORD_0']); UV = UV.astype(np.float64)
COL, col_acc = acc(at['COLOR_0'])
J, j_acc = acc(at['JOINTS_0'])
W, _ = acc(at['WEIGHTS_0']); W = W.astype(np.float64)
T, idx_acc = acc(pr['indices']); T = T.reshape(-1, 3).astype(np.int64)
im = j['images'][0]; bvi = j['bufferViews'][im['bufferView']]; png = d[bo + bvi.get('byteOffset', 0): bo + bvi.get('byteOffset', 0) + bvi['byteLength']]
log('current skin: verts %d tris %d; COLOR_0 acc %s; JOINTS %s; indices %s; img %d B' % (
    len(P), len(T), col_acc['componentType'], j_acc['componentType'], idx_acc['componentType'], len(png)))
assert col_acc['componentType'] == 5121 and j_acc['componentType'] == 5123

hz = (np.abs(P[:, 0]) > 0.19) & (P[:, 1] < 0.99) & (P[:, 1] > 0.79)
ht = hz[T].all(1)
Tb = T[~ht]
used = np.unique(Tb); rm = -np.ones(len(P), np.int64); rm[used] = np.arange(len(used))
Pb, Nb, UVb, COLb, Jb, Wb, Tb2 = P[used], N[used], UV[used], COL[used], J[used], W[used], rm[Tb]
log('body part: verts %d tris %d (dropped hand-zone tris %d)' % (len(Pb), len(Tb2), int(ht.sum())))

# ---------------------------------------------------------------- hands from school hand.glb
hd = open(R + '/game/assets/hand.glb', 'rb').read()
n = struct.unpack_from('<I', hd, 12)[0]; jh = json.loads(hd[20:20 + n]); hbo = 20 + n + 8
def hacc(i, dt):
    a = jh['accessors'][i]; bv = jh['bufferViews'][a['bufferView']]; off = hbo + bv.get('byteOffset', 0) + a.get('byteOffset', 0)
    nc_ = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4}[a['type']]
    return np.frombuffer(hd, dtype=dt, count=a['count'] * nc_, offset=off).reshape(a['count'], nc_)
hpr = jh['meshes'][0]['primitives'][0]
PS = hacc(hpr['attributes']['POSITION'], '<f4').astype(np.float64)
IS = hacc(hpr['indices'], '<u2').astype(np.int64).reshape(-1, 3)
HS = 1.0; C0 = np.array([0.0252, 0.0547, -0.025])
PS = C0[None, :] + HS * (PS - C0[None, :])
def sm(t):
    t = np.clip(t, 0, 1); return t * t * (3 - 2 * t)

def vertex_normals(V, F):
    fn = np.cross(V[F[:, 1]] - V[F[:, 0]], V[F[:, 2]] - V[F[:, 0]])
    vn = np.zeros_like(V)
    for k in range(3):
        np.add.at(vn, F[:, k], fn)
    l = np.linalg.norm(vn, axis=1, keepdims=True); l[l == 0] = 1
    return vn / l

hands = {}
for side in ('L', 'R'):
    if side == 'L':
        V = np.stack([-PS[:, 1] + 0.2877, PS[:, 2] + 1.010, PS[:, 0] - 0.0142], 1); F = IS.copy()
    else:
        V = np.stack([PS[:, 1] - 0.2877, PS[:, 2] + 1.010, PS[:, 0] - 0.0142], 1); F = IS.copy()
    # weld (unique positions) & drop degenerate
    uw, inv = np.unique(np.round(V, 6), axis=0, return_inverse=True)
    Vw = np.zeros((len(uw), 3)); cnt = np.bincount(inv, minlength=len(uw)); np.add.at(Vw, inv, V); Vw /= cnt[:, None]
    Fw = inv[F]; Fw = Fw[(Fw[:, 0] != Fw[:, 1]) & (Fw[:, 1] != Fw[:, 2]) & (Fw[:, 0] != Fw[:, 2])]
    # fan narrowing (same as v16_assemble)
    kf = 1.0 - 0.36 * sm((0.930 - Vw[:, 1]) / 0.075)
    Vw[:, 2] = 0.0358 + (Vw[:, 2] - 0.0358) * kf
    vol = np.einsum('ij,ij->i', Vw[Fw[:, 0]], np.cross(Vw[Fw[:, 1]], Vw[Fw[:, 2]])).sum() / 6
    if vol < 0:
        Fw = Fw[:, [0, 2, 1]].copy(); vol = -vol
    E = np.sort(np.vstack([Fw[:, [0, 1]], Fw[:, [1, 2]], Fw[:, [2, 0]]]), axis=1); _, ec = np.unique(E, axis=0, return_counts=True)
    log('hand%s: verts %d tris %d vol %+.5f boundary %d nonmanifold %d bbox %s..%s' % (
        side, len(Vw), len(Fw), vol, int((ec == 1).sum()), int((ec > 2).sum()), Vw.min(0).round(3), Vw.max(0).round(3)))
    Nw = vertex_normals(Vw, Fw)
    hands[side] = (Vw, Nw, Fw)

# ---------------------------------------------------------------- merge
rng = np.random.default_rng(11)
bone_L = 5; bone_R = 8            # 15-bone order: ..., LUArm 3, LFArm 4, LHand 5, RUArm 6, RFArm 7, RHand 8, ...
Pp = [Pb]; Np = [Nb]; UVp = [UVb]; COLp = [COLb]; Jp = [Jb]; Wp = [Wb]; Tp = [Tb2]; off = len(Pb)
for side, bone in (('L', bone_L), ('R', bone_R)):
    Vw, Nw, Fw = hands[side]; k = len(Vw)
    Pn = Vw; Nn = Nw
    UVn = np.stack([CLEAN_UV[0] + (rng.random(k) - 0.5) * 0.0016, CLEAN_UV[1] + (rng.random(k) - 0.5) * 0.0016], 1)
    COLn = np.full((k, 4), 255, np.uint8)
    # the school hand mesh spans y 0.80..0.985 (the rig's elbow 0.9795 down to its wrist joint 0.8123),
    # so it sits on the FOREARM of the skeleton: 100 % LowerArm keeps it rigid with the arm
    # (Hand-bone rotation happens below its fingertips -> hands would swing around the finger tips)
    farm = bone - 1                              # LHand 5 -> LFArm 4, RHand 8 -> RFArm 7
    Jn = np.zeros((k, 4), np.uint16); Jn[:, 0] = farm
    Wn = np.zeros((k, 4)); Wn[:, 0] = 1.0
    Pp.append(Pn); Np.append(Nn); UVp.append(UVn); COLp.append(COLn); Jp.append(Jn); Wp.append(Wn)
    Tp.append(Fw + off); off += k
P2 = np.concatenate(Pp); N2 = np.concatenate(Np).astype(np.float32); UV2 = np.concatenate(UVp).astype(np.float32)
COL2 = np.concatenate(COLp).astype(np.uint8); J2 = np.concatenate(Jp).astype(np.uint16); W2 = np.concatenate(Wp).astype(np.float32)
T2 = np.concatenate(Tp).astype(np.uint32)
log('new skin: verts %d tris %d; bbox %s..%s' % (len(P2), len(T2), P2.min(0).round(3), P2.max(0).round(3)))

# ---------------------------------------------------------------- write GLB
bin_parts = []; views = []; accessors = []
def add_view(data, target=None):
    while sum(len(b) for b in bin_parts) % 4: bin_parts.append(b'\x00')
    off_ = sum(len(b) for b in bin_parts); bin_parts.append(data)
    v = {'buffer': 0, 'byteOffset': off_, 'byteLength': len(data)}
    if target: v['target'] = target
    views.append(v); return len(views) - 1
def add_acc(data, ctype, atype, count, mn=None, mx=None, target=None, normalized=False):
    v = add_view(data, target)
    a = {'bufferView': v, 'componentType': ctype, 'count': int(count), 'type': atype}
    if normalized: a['normalized'] = True
    if mn is not None: a['min'] = [float(x) for x in mn]
    if mx is not None: a['max'] = [float(x) for x in mx]
    accessors.append(a); return len(accessors) - 1
a_pos = add_acc(P2.astype(np.float32).tobytes(), 5126, 'VEC3', len(P2), P2.min(0), P2.max(0), 34962)
a_nrm = add_acc(N2.tobytes(), 5126, 'VEC3', len(N2), target=34962)
a_uv = add_acc(UV2.tobytes(), 5126, 'VEC2', len(UV2), target=34962)
a_col = add_acc(COL2.tobytes(), 5121, 'VEC4', len(COL2), target=34962, normalized=True)
a_j = add_acc(J2.tobytes(), 5123, 'VEC4', len(J2), target=34962)
a_w = add_acc(W2.tobytes(), 5126, 'VEC4', len(W2), target=34962)
a_idx = add_acc(T2.reshape(-1).tobytes(), 5125, 'SCALAR', T2.size, target=34963)
v_img = add_view(png)
while sum(len(b) for b in bin_parts) % 4: bin_parts.append(b'\x00')
binblob = b''.join(bin_parts)

nj = json.loads(json.dumps(j))      # deep copy of skeleton / nodes / sampler / material
nj['accessors'] = accessors; nj['bufferViews'] = views
nj['buffers'] = [{'byteLength': len(binblob)}]
nj['meshes'] = [{'name': 'NPC_Skin', 'primitives': [{'attributes': {
    'POSITION': a_pos, 'NORMAL': a_nrm, 'TEXCOORD_0': a_uv, 'COLOR_0': a_col, 'JOINTS_0': a_j, 'WEIGHTS_0': a_w},
    'indices': a_idx, 'material': 0, 'mode': 4}]}]
for nd in nj['nodes']:
    if 'mesh' in nd: nd['mesh'] = 0
nj['images'][0]['bufferView'] = v_img
nj['materials'][0]['doubleSided'] = True
nj.pop('extensionsUsed', None)

js = json.dumps(nj, separators=(',', ':')).encode('utf-8')
js += b' ' * ((4 - len(js) % 4) % 4)
total = 12 + 8 + len(js) + 8 + len(binblob)
glb = struct.pack('<III', 0x46546C67, 2, total) + struct.pack('<II', len(js), 0x4E4F534A) + js + struct.pack('<II', len(binblob), 0x004E4942) + binblob
for path in (OUT + 'npc_skin_v16.glb', A + 'npc_skin_solid.glb'):
    open(path, 'wb').write(glb)
log('wrote glb %d bytes' % len(glb))
