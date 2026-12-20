#!/usr/bin/env python3
"""v19: bake anatomy_dummy_rig_ready.glb (rigid parts on 22 joints, 5 layers) into THE CELL's
existing NPC pipeline format: one GLB (npc_dummy.glb) with the 15 combat-core bones and five
SkinnedMeshes sharing one skeleton:
  NPC_Body     muscles layer  (hit / label mesh, COLOR_0.rgb = muscle colour, .a = region id/255)
  NPC_Skin     skin layer     (outer skin, UV atlas for skinFx, COLOR_0 white)
  NPC_Organs   organs layer   (hidden, ray-tested by stabs)
  NPC_Fat      fat layer      (hidden)
  NPC_Skeleton skeleton layer (hidden)
plus the anatomy tables npc_dummy_parts.json / npc_dummy_part_tris.bin /
npc_dummy_organs.json / npc_dummy_organ_tris.bin.
The dummy's mitten hands (*_hand_L/R) are dropped: the school hand.glb is mounted on the hand
bones instead (npcHands.js).
"""
import struct, json, sys, os
import numpy as np

SRC = sys.argv[1] if len(sys.argv) > 1 else 'work/npc_in_v19/anatomy_dummy_rig_ready.glb'
OUT = sys.argv[2] if len(sys.argv) > 2 else 'game/assets'
ADDON = 'work/addon_in/anatomy_dummy_fingers_clothes_addon.glb'
META = 'game/assets/npc_rig_meta.json'
OLD_ORGANS = 'game/assets/npc_organs.json'

HEIGHT = 1.701

def load_glb(path):
    b = open(path, 'rb').read()
    jlen = struct.unpack('<I', b[12:16])[0]
    j = json.loads(b[20:20 + jlen])
    bin0 = 20 + jlen + 8
    return j, b, bin0

def acc(j, b, bin0, i):
    a = j['accessors'][i]; bv = j['bufferViews'][a['bufferView']]
    nc = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4, 'MAT4': 16}[a['type']]
    dt = {5121: 'u1', 5123: '<u2', 5125: '<u4', 5126: '<f4'}[a['componentType']]
    off = bin0 + bv.get('byteOffset', 0) + a.get('byteOffset', 0)
    return np.frombuffer(b, dtype=dt, count=a['count'] * nc, offset=off).reshape(a['count'], nc).copy()

# ------------------------------------------------------------------ dummy source
dj, db, dbin = load_glb(SRC)
nodes = dj['nodes']
parent = {}
for i, n in enumerate(nodes):
    for c in n.get('children', []):
        parent[c] = i

# joint rest world translation (joints carry translation only; verify no rotation/scale)
jworld = {}
def world_t(i):
    if i in jworld: return jworld[i]
    n = nodes[i]
    assert 'rotation' not in n and 'scale' not in n, ('joint has rotation/scale', n.get('name'), n.get('rotation'), n.get('scale'))
    t = np.array(n.get('translation', [0, 0, 0]), float)
    if i in parent:
        t = t + world_t(parent[i])
    jworld[i] = t
    return t

parts = []          # dict(name, layer, mat, joint, pos(world raw), nrm, idx)
for i, n in enumerate(nodes):
    if 'mesh' not in n: continue
    m = dj['meshes'][n['mesh']]; p = m['primitives'][0]
    pos = acc(dj, db, dbin, p['attributes']['POSITION']).astype(float)
    nrm = acc(dj, db, dbin, p['attributes']['NORMAL']).astype(float)
    idx = acc(dj, db, dbin, p['indices']).astype(np.int64).reshape(-1)
    jt = world_t(parent[i]) if i in parent else np.zeros(3)
    parts.append(dict(name=n['name'], mat=dj['materials'][p['material']]['name'], joint=nodes[parent[i]]['name'],
                      pos=pos + jt, nrm=nrm, idx=idx))

allp = np.concatenate([p['pos'] for p in parts], 0)
mn, mx = allp.min(0), allp.max(0)
S = HEIGHT / (mx[1] - mn[1])
TY = -mn[1] * S
print('dummy raw bounds', mn.round(3), mx.round(3), 'height', round(mx[1] - mn[1], 3), 'scale', round(S, 4), 'ty', round(TY, 4))

def xf(p):
    q = p.copy()
    q[:, 0] = -q[:, 0] * S; q[:, 1] = q[:, 1] * S + TY; q[:, 2] = -q[:, 2] * S
    return q
def xfn(n):
    q = n.copy(); q[:, 0] = -q[:, 0]; q[:, 2] = -q[:, 2]
    ln = np.linalg.norm(q, axis=1, keepdims=True); ln[ln == 0] = 1
    return q / ln
for p in parts:
    p['pos'] = xf(p['pos']); p['nrm'] = xfn(p['nrm'])

# baked joint rest positions
J = {}
for i in jworld:
    nm = nodes[i].get('name', '')
    if nm.startswith('joint_'):
        w = jworld[i].copy(); J[nm] = np.array([-w[0] * S, w[1] * S + TY, -w[2] * S])
print('joint rest y:', {k: round(float(v[1]), 3) for k, v in J.items() if k in ('joint_pelvis', 'joint_spine', 'joint_chest', 'joint_neck', 'joint_head', 'joint_eye_L', 'joint_hand_L', 'joint_foot_L')})

# landmarks (for skinFx / gaze patches)
LM = {}
for p in parts:
    if p['name'] in ('skin_nose', 'skin_chin', 'skin_brow', 'skin_lips', 'skin_ear_L', 'skin_ear_R', 'organs_eyeball_L', 'organs_eyeball_R', 'organs_iris_L', 'organs_iris_R',
                     'fat_cheek_pad_L', 'fat_cheek_pad_R', 'skeleton_teeth_upper', 'skeleton_teeth_lower', 'skin_head', 'skin_neck', 'skin_chest', 'organs_brain', 'organs_heart', 'organs_lung_L', 'skin_hand_L'):
        LM[p['name']] = dict(min=[round(float(x), 4) for x in p['pos'].min(0)], max=[round(float(x), 4) for x in p['pos'].max(0)],
                             cen=[round(float(x), 4) for x in p['pos'].mean(0)])
json.dump(LM, open('work/npc_in_v19/v19_dummy_landmarks.json', 'w'), indent=1)
for k in ('skin_nose', 'skin_lips', 'skin_chin', 'skin_brow', 'organs_eyeball_L', 'organs_iris_L', 'skeleton_teeth_upper', 'skeleton_teeth_lower', 'fat_cheek_pad_L', 'skin_head', 'skin_neck', 'skin_chest'):
    print('LM', k, LM[k]['min'], LM[k]['max'])

# ------------------------------------------------------------------ core skeleton (from npc_rig_meta.json)
meta = json.load(open(META))
BONE_ORDER = ['pelvis', 'chest', 'head', 'uarmL', 'farmL', 'handL', 'uarmR', 'farmR', 'handR', 'thighL', 'shinL', 'footL', 'thighR', 'shinR', 'footR']
BONE_NAMES = [meta['bones'][k]['bone'] for k in BONE_ORDER]
REST = {k: np.array(meta['bones'][k]['restPosition'], float) for k in BONE_ORDER}
PARENT = {k: meta['bones'][k]['parent'] for k in BONE_ORDER}
BIDX = {k: i for i, k in enumerate(BONE_ORDER)}

# dummy joint -> (core bone for rigid weight, regionId, bodyId, side)
def jmap(j):
    # dummy joint_*_L sits at +X at rest (faces +Z) -> after the 180 turn it sits at -X: anatomical left
    if j == 'joint_pelvis':   return ('pelvis', 3, 'pelvis', 'center')
    if j == 'joint_spine':    return ('SPINE', 3, 'pelvis', 'center')
    if j == 'joint_chest':    return ('chest', 2, 'chest', 'center')
    if j == 'joint_neck':     return ('NECK', 1, 'head', 'center')
    if j in ('joint_head',):  return ('head', 0, 'head', 'center')
    if j in ('joint_jaw', 'joint_eye_L', 'joint_eye_R'): return ('head', 0, 'head', 'center')
    if j.startswith('joint_clavicle'): return ('chest', 2, 'chest', 'left' if j.endswith('_L') else 'right')
    # v23: finger joints (own bones; weights use wbone() below, this is only the metadata / region)
    if j.startswith('joint_finger'):
        if j.endswith('_L'): return ('handR', 8, 'handR', 'left')
        return ('handL', 9, 'handL', 'right')
    tbl = {'upper_arm': ('uarmR', 'uarmL', 4, 5), 'forearm': ('farmR', 'farmL', 6, 7), 'hand': ('handR', 'handL', 8, 9),
           'thigh': ('thighR', 'thighL', 10, 11), 'shin': ('shinR', 'shinL', 12, 13), 'foot': ('footR', 'footL', 14, 15)}
    base = j[6:].rsplit('_', 1)[0]; sd = j.rsplit('_', 1)[1]
    bL, bR, rL, rR = tbl[base]
    if sd == 'L': return (bL, rL, bL, 'left')
    return (bR, rR, bR, 'right')

JOINT_Y = {k: float(v[1]) for k, v in J.items()}
YP, YC, YH = JOINT_Y['joint_pelvis'], JOINT_Y['joint_chest'], JOINT_Y['joint_head']

def weights_for(joint, y):
    bone, regionId, bodyId, side = jmap(joint)
    if bone == 'SPINE':
        t = np.clip((y - YP) / max(1e-6, YC - YP), 0, 1)
        return [(BIDX['pelvis'], 1 - t), (BIDX['chest'], t)]
    if bone == 'NECK':
        t = np.clip((y - YC) / max(1e-6, YH - YC), 0, 1) * 0.85
        return [(BIDX['chest'], 1 - t), (BIDX['head'], t)]
    return [(BIDX[bone], np.ones(len(y)))]

# ------------------------------------------------------------------ v20 add-on: fingers, eyes, clothing
aj, ab, abin = load_glb(ADDON)
anodes = aj['nodes']
# v21 fix: finger meshes in the add-on are stored in their finger-bone LOCAL space (children of
# joint_finger_* nodes), while clothing meshes are in world space. v20 only flipped the raw
# vertices, so all 30 finger skin parts ended up near the origin and rendered metres away from
# the hands ("fingers flying away / stuck far from his hands"). Apply the real node world
# transform to finger parts before xf().
def _addon_trs(n):
    if 'matrix' in n:
        return np.array(n['matrix'], float).reshape(4, 4).T
    T = np.eye(4)
    if 'translation' in n: T[:3, 3] = n['translation']
    R = np.eye(4)
    if 'rotation' in n:
        x, y, z, w = n['rotation']
        R[:3, :3] = np.array([[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
                              [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
                              [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]])
    S = np.eye(4)
    if 'scale' in n: S[0, 0], S[1, 1], S[2, 2] = n['scale']
    return T @ R @ S
_aparent = {}
for _i, _n in enumerate(anodes):
    for _c in _n.get('children', []): _aparent[_c] = _i
_aworld = {}
def _aw(i):
    if i not in _aworld:
        M = _addon_trs(anodes[i])
        _aworld[i] = (_aw(_aparent[i]) @ M) if i in _aparent else M
    return _aworld[i]
def addon_joint_bone(jn):
    if jn == 'joint_pelvis': return 'pelvis'
    if jn == 'joint_spine': return 'SPINE'
    if jn == 'joint_chest': return 'chest'
    if jn == 'joint_neck': return 'NECK'
    if jn in ('joint_head', 'joint_jaw', 'joint_eye_L', 'joint_eye_R'): return 'head'
    if jn.startswith('joint_clavicle'): return 'chest'
    if jn.startswith('joint_finger'): return 'handR' if jn.endswith('_L') else 'handL'
    base = jn[6:].rsplit('_', 1)[0]; sd = jn.rsplit('_', 1)[1]
    tbl = {'upper_arm': ('uarmR', 'uarmL'), 'forearm': ('farmR', 'farmL'), 'hand': ('handR', 'handL'),
           'thigh': ('thighR', 'thighL'), 'shin': ('shinR', 'shinL'), 'foot': ('footR', 'footL')}
    return tbl[base][0 if sd == 'L' else 1]
ASKIN_J = aj['skins'][0]['joints']
AJMAT = {m['name']: tuple(m.get('pbrMetallicRoughness', {}).get('baseColorFactor', [0.8, 0.8, 0.8, 1])[:3]) for m in aj['materials']}
F_SKIN, F_SKL, CLOTH = [], [], []
for ni, n in enumerate(anodes):
    if 'mesh' not in n: continue
    nm = n['name']
    if not nm.startswith(('skin_finger', 'skeleton_finger', 'clothing_')): continue
    m = aj['meshes'][n['mesh']]; p = m['primitives'][0]
    pos = acc(aj, ab, abin, p['attributes']['POSITION']).astype(float)
    nrm = acc(aj, ab, abin, p['attributes']['NORMAL']).astype(float)
    idx = acc(aj, ab, abin, p['indices']).astype(np.int64).reshape(-1)
    if not nm.startswith('clothing_'):
        Wm = _aw(ni); Rm = Wm[:3, :3]
        pos = pos @ Rm.T + Wm[:3, 3]
        nrm = nrm @ np.linalg.inv(Rm)
        ln = np.linalg.norm(nrm, axis=1, keepdims=True); ln[ln == 0] = 1.0; nrm = nrm / ln
    matn = aj['materials'][p['material']]['name']
    # v23: each finger part is bound to its OWN finger joint (joint_finger_<finger>_<seg>_<side>), not the hand
    _fj = None
    if nm.startswith('skin_finger_'): _fj = 'joint_finger_' + nm[len('skin_finger_'):]
    elif nm.startswith('skeleton_finger_'): _fj = 'joint_finger_' + nm[len('skeleton_finger_'):].rsplit('_', 1)[0]   # drop the _a / _b bone-mesh suffix
    rec = dict(name=nm, mat=matn, joint=(_fj or ('joint_hand_L' if nm.endswith('_L') else 'joint_hand_R')), pos=xf(pos), nrm=xfn(nrm), idx=idx)
    if nm.startswith('clothing_'):
        J0 = acc(aj, ab, abin, p['attributes']['JOINTS_0']).astype(np.int64).reshape(len(pos), -1)
        W0 = acc(aj, ab, abin, p['attributes']['WEIGHTS_0']).astype(float).reshape(len(pos), -1)
        accw = {}
        for vi in range(len(pos)):
            for k in range(J0.shape[1]):
                w = float(W0[vi, k])
                if w <= 1e-4: continue
                jb = addon_joint_bone(anodes[ASKIN_J[int(J0[vi, k])]]['name'])
                tg = [(BIDX['pelvis'], 0.5), (BIDX['chest'], 0.5)] if jb == 'SPINE' else ([(BIDX['chest'], 0.45), (BIDX['head'], 0.55)] if jb == 'NECK' else [(BIDX[jb], 1.0)])
                d = accw.setdefault(vi, {})
                for bi, f in tg: d[bi] = d.get(bi, 0.0) + w * f
        j4 = np.zeros((len(pos), 4), np.uint8); w4 = np.zeros((len(pos), 4), np.float32)
        for vi, d in accw.items():
            items = sorted(d.items(), key=lambda kv: -kv[1])[:4]; tot = sum(v for _, v in items) or 1.0
            for k, (bi, w) in enumerate(items): j4[vi, k] = bi; w4[vi, k] = w / tot
        assert (np.abs(w4.sum(1) - 1.0) < 1e-4).all(), 'cloth weights not normalised'
        rec['J'] = j4; rec['W'] = w4
        CLOTH.append(rec)
    elif nm.startswith('skin_finger'): F_SKIN.append(rec)
    else: F_SKL.append(rec)
F_SKIN.sort(key=lambda q: q['name']); F_SKL.sort(key=lambda q: q['name'])
CLOTH_ORDER = ['hoodie_torso', 'hoodie_sleeve_L', 'hoodie_sleeve_R', 'hoodie_hood', 'shorts_hip', 'shorts_leg_L', 'shorts_leg_R']
CLOTH.sort(key=lambda q: CLOTH_ORDER.index(q['name'][len('clothing_'):]))
assert [c['name'][9:] for c in CLOTH] == CLOTH_ORDER, [c['name'] for c in CLOTH]
print('addon: finger skin', len(F_SKIN), 'finger skeleton', len(F_SKL), 'clothing', [(c['name'][9:], c['mat'], len(c['idx']) // 3) for c in CLOTH])
print('addon finger names:', [q['name'] for q in F_SKIN[:6]], '...', [q['name'] for q in F_SKL[:2]], 'addon mats', {c['name']: AJMAT[c['mat']] for c in CLOTH})

# ------------------------------------------------------------------ v23b wrist / hand alignment
# The addon/dummy visual arm is angled out (forearm and palm sit 5-9 cm outboard of the core hand
# bone axis), so a bent wrist made the forearm stub poke through the fist and the palm float off
# the forearm end. Shear the distal forearm (+ sleeve cuff) inboard so its end sits on the wrist
# pivot, and shift the palm + fingers so the palm top meets the forearm end there.
FIX = {}
for sd in ('L', 'R'):
    E = J['joint_forearm_' + sd]; Wv = J['joint_hand_' + sd]
    P = REST['handR' if sd == 'L' else 'handL']
    fa = [p for p in parts if p['name'] == 'skin_forearm_' + sd][0]['pos']
    ybot = float(fa[:, 1].min())
    low = fa[fa[:, 1] < ybot + 0.004]; cx_bot = float(low[:, 0].mean())
    sh = [p for p in parts if p['name'] == 'skin_hand_' + sd][0]['pos']
    ytop_h = float(sh[:, 1].max())
    top = sh[sh[:, 1] > ytop_h - 0.004]; cx_top = float(top[:, 0].mean())
    FIX[sd] = dict(E=E, ybot=ybot, dxf=float(P[0] - cx_bot), dxh=float(P[0] - cx_top), dyh=float(ybot - ytop_h))
    print('v23b arm fix', sd, 'elbow', E.round(3), 'forearm bottom y', round(ybot, 3), 'x', round(cx_bot, 3), '-> pivot', P.round(3),
          '| shear dx', round(FIX[sd]['dxf'], 3), '| palm top', round(ytop_h, 3), 'x', round(cx_top, 3), '-> shift', round(FIX[sd]['dxh'], 3), round(FIX[sd]['dyh'], 3))
def _shear(pos, sd):
    F = FIX[sd]; t = np.clip((F['E'][1] - pos[:, 1]) / max(1e-6, F['E'][1] - F['ybot']), 0.0, 1.0)
    pos[:, 0] += F['dxf'] * t
def _handshift(pos, sd):
    F = FIX[sd]; pos[:, 0] += F['dxh']; pos[:, 1] += F['dyh']
for p in parts:
    nm = p['name']; sd = nm[-1] if nm.endswith(('_L', '_R')) else None
    if sd not in FIX: continue
    grp = nm.split('_')
    if grp[0] in ('skin', 'fat', 'muscle', 'skeleton') and len(grp) > 2 and grp[1] == 'forearm' and grp[2] in ('L', 'R'):
        _shear(p['pos'], sd)
    elif grp[0] in ('skin', 'fat', 'muscle', 'skeleton') and len(grp) > 2 and grp[1] == 'hand' and grp[2] in ('L', 'R'):
        _handshift(p['pos'], sd)
for rec in F_SKIN + F_SKL:
    sd = rec['name'][-1]
    if sd in FIX: _handshift(rec['pos'], sd)
for c in CLOTH:
    if '_sleeve_' in c['name']:
        _shear(c['pos'], c['name'][-1])

# v23 finger bones: 30 addon finger joints (5 fingers x 3 segments x 2 hands) become real skeleton bones
# under the hand bones, so the game can curl the fingers into a fist instead of frozen splayed sticks.
_FSEG = ['thumb', 'index', 'middle', 'ring', 'pinky']
def _fkey(n):
    p = n.split('_')            # joint finger index 1 L
    return (0 if p[4] == 'L' else 1, _FSEG.index(p[2]), int(p[3]))
FINGER_J = sorted([anodes[i]['name'] for i in range(len(anodes)) if anodes[i].get('name', '').startswith('joint_finger_')], key=_fkey)
assert len(FINGER_J) == 30, FINGER_J
NB = len(BONE_ORDER)
FIDX = {n: NB + k for k, n in enumerate(FINGER_J)}
FINGER_REST = {}
for i, nd in enumerate(anodes):
    if nd.get('name', '') in FIDX:
        w = _aw(i)[:3, 3]
        _fr = np.array([-w[0] * S, w[1] * S + TY, -w[2] * S]); _sd = nd['name'][-1]
        if _sd in FIX: _fr = _fr + np.array([FIX[_sd]['dxh'], FIX[_sd]['dyh'], 0.0])
        FINGER_REST[nd['name']] = _fr
def fparent(nm):
    p = nm.split('_'); seg = int(p[3]); sd = p[4]
    if seg > 1: return 'joint_finger_%s_%d_%s' % (p[2], seg - 1, sd)
    return 'handR' if sd == 'L' else 'handL'
def wbone(j):
    if j.startswith('joint_finger'): return FIDX[j]
    return BIDX[jmap(j)[0]]
print('finger bones', len(FINGER_J), 'example', FINGER_J[0], FINGER_REST[FINGER_J[0]].round(4), 'handR rest', REST['handR'])

# ------------------------------------------------------------------ part metadata
MUSCLE_NAMES = {
    'chest': ('Chest muscle', 'Muscles of the chest'), 'trapezius': ('Trapezius muscle', 'Musculus trapezius'),
    'abdomen': ('Abdominal wall muscle', 'Muscles of the abdomen'), 'pelvis': ('Pelvic muscle', 'Muscles of the pelvis'),
    'head': ('Muscle of the head', 'Musculi capitis'), 'neck': ('Neck muscle', 'Musculi colli'),
    'upper_arm': ('Upper arm muscle', 'Musculi brachii'), 'forearm': ('Forearm muscle', 'Musculi antebrachii'),
    'thigh': ('Thigh muscle', 'Musculi femoris'), 'shin': ('Shin muscle', 'Musculi cruris'), 'foot': ('Foot muscle', 'Musculi pedis'),
    'pec': ('Pectoralis muscle', 'Musculus pectoralis'), 'deltoid': ('Deltoid muscle', 'Musculus deltoideus'),
    'bicep': ('Biceps muscle', 'Musculus biceps brachii'), 'quad': ('Quadriceps muscle', 'Musculus quadriceps femoris'),
    'calf': ('Calf muscle', 'Musculus triceps surae'), 'masseter': ('Masseter muscle', 'Musculus masseter'),
    'temporalis': ('Temporalis muscle', 'Musculus temporalis'), 'orbicularis_oculi': ('Orbicularis oculi muscle', 'Musculus orbicularis oculi'),
    'orbicularis_oris': ('Orbicularis oris muscle', 'Musculus orbicularis oris'),
    'ab_0': ('Upper abdominal muscle', 'Musculus rectus abdominis'), 'ab_1': ('Middle abdominal muscle', 'Musculus obliquus'),
    'ab_2': ('Lower abdominal muscle', 'Musculus transversus abdominis'),
}
ORGAN_MAP = {
    'brain': ('Brain', 'brain', 'Encephalon'), 'heart': ('Heart', 'heart', 'Cor'), 'lung': ('Lung', 'lung', 'Pulmo'),
    'liver': ('Liver', 'liver', 'Hepar'), 'stomach': ('Stomach', 'stomach', 'Gaster'), 'spleen': ('Spleen', 'spleen', 'Splen'),
    'kidney': ('Kidney', 'kidney', 'Ren'), 'bladder': ('Urinary bladder', 'urinary_bladder', 'Vesica urinaria'),
    'intestine': ('Intestine', 'small_intestine', 'Intestinum'), 'tongue': ('Tongue', 'tongue', 'Lingua'),
    'eyeball': ('Eyeball', 'eye', 'Bulbus oculi'), 'iris': ('Iris', 'eye', 'Iris'),
}

# ------------------------------------------------------------------ mesh builders
def build(layer_parts, kind):
    P, N, UV, C, JN, WT, IDX, TRIPART, parts_meta = [], [], [], [], [], [], [], [], []
    voff = 0
    for pi, p in enumerate(layer_parts):
        n = len(p['pos'])
        pos = p['pos']
        blend = None
        if p['joint'] in ('joint_spine', 'joint_neck'):
            blend = True
        jm = jmap(p['joint'])
        # weights
        if blend:
            w = weights_for(p['joint'], pos[:, 1])
            j4 = np.zeros((n, 4), np.uint8); w4 = np.zeros((n, 4), np.float32)
            for k, (bi, ww) in enumerate(w):
                j4[:, k] = bi; w4[:, k] = ww
        else:
            j4 = np.zeros((n, 4), np.uint8); j4[:, 0] = wbone(p['joint'])
            w4 = np.zeros((n, 4), np.float32); w4[:, 0] = 1.0
        # colour
        if kind in ('skin', 'fat'):
            col = np.ones((n, 4), np.float32)
        elif kind == 'muscle':
            mc = (0.548, 0.056, 0.068)
            col = np.tile(np.array(mc + (1.0,), np.float32), (n, 1))
        else:
            col = np.tile(np.array(MAT_RGB.get(p['mat'], (0.8, 0.8, 0.8)) + (1.0,), np.float32), (n, 1))
        P.append(pos.astype(np.float32)); N.append(p['nrm'].astype(np.float32)); C.append(col); JN.append(j4); WT.append(w4)
        IDX.append(p['idx'] + voff)
        ntri = len(p['idx']) // 3
        TRIPART.extend([pi] * ntri)
        parts_meta.append(p)
        voff += n
    return dict(P=np.concatenate(P), N=np.concatenate(N), C=np.concatenate(C), J=np.concatenate(JN), W=np.concatenate(WT),
                IDX=np.concatenate(IDX).astype(np.uint32), TRIPART=np.array(TRIPART, np.uint16), parts=parts_meta)

MAT_RGB = {}
for m in dj['materials']:
    MAT_RGB[m['name']] = tuple(m.get('pbrMetallicRoughness', {}).get('baseColorFactor', [0.8, 0.8, 0.8, 1])[:3])

def is_hand(p): return '_hand_L' in p['name'] or '_hand_R' in p['name']
# v21: keep the dummy's own palm/wrist skin (skin_hand_L/R). v20 dropped it together with the
# school hands, which left the 30 add-on finger parts hanging with no palm at all.
SKIN = [p for p in parts if p['name'].startswith('skin_')] + F_SKIN
FAT = [p for p in parts if p['name'].startswith('fat_') and not is_hand(p)]
MUS = [p for p in parts if p['name'].startswith('muscle_') and not is_hand(p)] + F_SKIN
ORG = [p for p in parts if p['name'].startswith('organs_')]
EYES = [p for p in ORG if p['name'].startswith(('organs_eyeball', 'organs_iris'))]
ORG = [p for p in ORG if not p['name'].startswith(('organs_eyeball', 'organs_iris'))]
# v20 eyes visible on the skin layer: the dummy skin has closed eyelids; scale the eyeball + iris
# about each eye centre (1.30 x, 1.12 y) and move them 19.5 mm forward so they sit in front of the lids
EYE_C = {'_L': (-0.0366, 1.5984, -0.0775), '_R': (0.0366, 1.5984, -0.0775)}
for p in EYES:
    c0 = np.array(EYE_C[p['name'][-2:]], float)
    p['pos'] = c0 + (p['pos'] - c0) * np.array([1.30, 1.12, 1.00]) + np.array([0.0, 0.0, -0.0195])
    print('eye', p['name'], 'new bbox', p['pos'].min(0).round(4), p['pos'].max(0).round(4))
SKL = [p for p in parts if p['name'].startswith('skeleton_') and not is_hand(p)] + F_SKL

M = {'skin': build(SKIN, 'skin'), 'fat': build(FAT, 'fat'), 'muscle': build(MUS, 'muscle'), 'organs': build(ORG, 'organs'), 'skeleton': build(SKL, 'skeleton'), 'eyes': build(EYES, 'eyes')}

# ------------------------------------------------------------------ skin UV atlas (PCA island per part)
atlas = M['skin']
COLS, ROWS, MARGIN = 8, 7, 0.006
uv = np.zeros((len(atlas['P']), 2), np.float32)
voff = 0; cellinfo = []
for pi, p in enumerate(atlas['parts']):
    pos = p['pos']; n = len(pos)
    c = pos.mean(0)
    q = pos - c
    cov = q.T @ q / max(1, n)
    w, V = np.linalg.eigh(cov)
    e1 = V[:, 2]; e2 = V[:, 1]
    a = q @ e1; b = q @ e2
    spanA = max(1e-4, a.max() - a.min()); spanB = max(1e-4, b.max() - b.min())
    col = pi % COLS; row = pi // COLS
    cw = 1.0 / COLS; ch = 1.0 / ROWS
    f = min((cw - 2 * MARGIN) / spanA, (ch - 2 * MARGIN) / spanB)
    u = col * cw + (cw - spanA * f) * 0.5 + (a - a.min()) * f
    v = row * ch + (ch - spanB * f) * 0.5 + (b - b.min()) * f
    uv[voff:voff + n, 0] = u; uv[voff:voff + n, 1] = v
    cellinfo.append((p['name'], round(1.0 / f, 3)))
    voff += n
atlas['UV'] = uv
print('skin atlas mPerUv per part:', cellinfo)

# ------------------------------------------------------------------ GLB writer
class Buf:
    def __init__(self): self.b = bytearray(); self.views = []; self.accs = []
    def view(self, data, target=None):
        while len(self.b) % 4: self.b.append(0)
        off = len(self.b); self.b += data.tobytes()
        v = {'buffer': 0, 'byteOffset': off, 'byteLength': len(data.tobytes())}
        if target: v['target'] = target
        self.views.append(v); return len(self.views) - 1
    def acc(self, arr, ctype, atype, normalized=False, minmax=False):
        view = self.view(arr, 34962)
        a = {'bufferView': view, 'componentType': ctype, 'count': int(arr.shape[0]), 'type': atype}
        if normalized: a['normalized'] = True
        if minmax:
            a['min'] = [float(x) for x in arr.min(0)]; a['max'] = [float(x) for x in arr.max(0)]
        self.accs.append(a); return len(self.accs) - 1
    def idx_acc(self, arr):
        view = self.view(arr, 34963)
        a = {'bufferView': view, 'componentType': 5123, 'count': int(arr.shape[0]), 'type': 'SCALAR'}
        self.accs.append(a); return len(self.accs) - 1

buf = Buf()
g_meshes, g_mesh_nodes = [], []
limit = 65535
for mi, (mname, matname) in enumerate([('NPC_Body', 'NPC_DummyMuscle'), ('NPC_Skin', 'NPC_DummySkin'), ('NPC_Organs', 'NPC_DummyOrgans'), ('NPC_Fat', 'NPC_DummyFat'), ('NPC_Skeleton', 'NPC_DummySkeleton'), ('NPC_Eyes', 'NPC_DummyEyes')]):
    key = {'NPC_Body': 'muscle', 'NPC_Skin': 'skin', 'NPC_Organs': 'organs', 'NPC_Fat': 'fat', 'NPC_Skeleton': 'skeleton', 'NPC_Eyes': 'eyes'}[mname]
    d = M[key]
    assert d['P'].shape[0] <= limit, (mname, d['P'].shape[0])
    attrs = {}
    attrs['POSITION'] = buf.acc(d['P'], 5126, 'VEC3', minmax=True)
    attrs['NORMAL'] = buf.acc(d['N'], 5126, 'VEC3')
    if key == 'skin': attrs['TEXCOORD_0'] = buf.acc(d['UV'], 5126, 'VEC2')
    if mname == 'NPC_Body':
        c4 = np.empty((len(d['P']), 4), np.uint8); c4[:, :3] = 255
        reg = np.array([int(round(jmap(p['joint'])[1])) for p in d['parts']], np.uint8)
        # per-vertex region id
        rv = np.concatenate([np.full(len(p['pos']), r, np.uint8) for p, r in zip(d['parts'], reg)])
        c4[:, 3] = rv
        attrs['COLOR_0'] = buf.acc(c4, 5121, 'VEC4', normalized=True)
    else:
        c4 = np.clip(d['C'] * 255.0 + 0.5, 0, 255).astype(np.uint8)
        attrs['COLOR_0'] = buf.acc(c4, 5121, 'VEC4', normalized=True)
    attrs['JOINTS_0'] = buf.acc(d['J'], 5121, 'VEC4')
    attrs['WEIGHTS_0'] = buf.acc(d['W'], 5126, 'VEC4')
    indices = buf.idx_acc(d['IDX'].astype('<u2'))
    g_meshes.append({'name': mname, 'primitives': [{'attributes': attrs, 'indices': indices, 'material': mi, 'mode': 4}]})
    g_mesh_nodes.append({'name': mname, 'mesh': mi, 'skin': 0})

# v20 clothing: 7 sewn panels (hoodie torso, 2 sleeves, hood, shorts hip, 2 legs) = 7 primitives, one material each
cP = np.concatenate([c['pos'] for c in CLOTH]).astype(np.float32); cN = np.concatenate([c['nrm'] for c in CLOTH]).astype(np.float32)
cJ = np.concatenate([c['J'] for c in CLOTH]); cW = np.concatenate([c['W'] for c in CLOTH]); cC = np.full((len(cP), 4), 255, np.uint8)
assert len(cP) <= 65535, len(cP)
cattrs = {'POSITION': buf.acc(cP, 5126, 'VEC3', minmax=True), 'NORMAL': buf.acc(cN, 5126, 'VEC3'), 'COLOR_0': buf.acc(cC, 5121, 'VEC4', normalized=True),
          'JOINTS_0': buf.acc(cJ, 5121, 'VEC4'), 'WEIGHTS_0': buf.acc(cW, 5126, 'VEC4')}
prims = []; voff = 0
for k, c in enumerate(CLOTH):
    idx = (c['idx'] + voff).astype('<u2'); voff += len(c['pos'])
    prims.append({'attributes': cattrs, 'indices': buf.idx_acc(idx), 'material': 6 + k, 'mode': 4})
g_meshes.append({'name': 'NPC_Clothes', 'primitives': prims})
g_mesh_nodes.append({'name': 'NPC_Clothes', 'mesh': len(g_meshes) - 1, 'skin': 0})

# skeleton nodes
bone_node = {}
node_defs = []
for k in BONE_ORDER:
    p = PARENT[k]
    t = REST[k] - (REST[p] if p else np.zeros(3))
    node_defs.append({'name': meta['bones'][k]['bone'], 'translation': [float(x) for x in t], 'children': []})
for i, k in enumerate(BONE_ORDER):
    p = PARENT[k]
    if p: node_defs[BIDX[p]]['children'].append(i)
RIG_CHILD_IDX = [BIDX[k] for k in BONE_ORDER if not PARENT[k]]
HIPS = BIDX['pelvis']
# inverse bind matrices (rest = identity rotation)
ibm = np.zeros((NB + len(FINGER_J), 16), np.float32)
for i, k in enumerate(BONE_ORDER):
    m = np.eye(4); m[:3, 3] = -REST[k]
    ibm[i] = m.T.reshape(16)     # column-major
for k, nm in enumerate(FINGER_J):
    m = np.eye(4); m[:3, 3] = -FINGER_REST[nm]
    ibm[NB + k] = m.T.reshape(16)
ibm_acc = buf.acc(ibm, 5126, 'MAT4')
g_nodes = list(g_mesh_nodes)                       # 0..5
RIG_NODE = len(g_nodes)
g_nodes.append({'name': 'NPC_Rig', 'children': []})
BONE_BASE = len(g_nodes)
FNODE_BASE = BONE_BASE + NB
g_nodes[RIG_NODE]['children'] = [BONE_BASE + c for c in RIG_CHILD_IDX]
for i, k in enumerate(BONE_ORDER):
    nd = dict(node_defs[i]); nd['children'] = [BONE_BASE + c for c in nd['children']]
    g_nodes.append(nd)
# v23 finger bone nodes: children of the hand bone ('joint_finger_*_L' -> handR, '*_R' -> handL), chained 1 -> 2 -> 3
for k, nm in enumerate(FINGER_J):
    pn = fparent(nm)
    prest = REST[pn] if pn in REST else FINGER_REST[pn]
    g_nodes.append({'name': nm, 'translation': [float(x) for x in (FINGER_REST[nm] - prest)], 'children': []})
for k, nm in enumerate(FINGER_J):
    pn = fparent(nm)
    par_idx = (BONE_BASE + BIDX[pn]) if pn in BIDX else (FNODE_BASE + FINGER_J.index(pn))
    g_nodes[par_idx]['children'].append(FNODE_BASE + k)
g_skin = {'name': 'NPC_Skin', 'skeleton': BONE_BASE + HIPS, 'inverseBindMatrices': ibm_acc,
          'joints': [BONE_BASE + i for i in range(NB + len(FINGER_J))]}
matdefs = [
    {'name': 'NPC_DummyMuscle', 'pbrMetallicRoughness': {'baseColorFactor': [0.548, 0.056, 0.068, 1], 'metallicFactor': 0.0, 'roughnessFactor': 0.58}},
    {'name': 'NPC_DummySkin', 'pbrMetallicRoughness': {'baseColorFactor': [0.812, 0.494, 0.33, 1], 'metallicFactor': 0.0, 'roughnessFactor': 0.72}},
    {'name': 'NPC_DummyOrgans', 'pbrMetallicRoughness': {'baseColorFactor': [1, 1, 1, 1], 'metallicFactor': 0.0, 'roughnessFactor': 0.55}},
    {'name': 'NPC_DummyFat', 'pbrMetallicRoughness': {'baseColorFactor': [0.899, 0.659, 0.148, 1], 'metallicFactor': 0.0, 'roughnessFactor': 0.62}},
    {'name': 'NPC_DummySkeleton', 'pbrMetallicRoughness': {'baseColorFactor': [1, 1, 1, 1], 'metallicFactor': 0.0, 'roughnessFactor': 0.55}},
    {'name': 'NPC_DummyEyes', 'pbrMetallicRoughness': {'baseColorFactor': [1, 1, 1, 1], 'metallicFactor': 0.0, 'roughnessFactor': 0.28}},
]
for k, c in enumerate(CLOTH):
    rgb = AJMAT.get(c['mat'], (0.5, 0.5, 0.5))
    matdefs.append({'name': 'NPC_Cloth_' + c['name'][len('clothing_'):], 'pbrMetallicRoughness': {'baseColorFactor': [float(rgb[0]), float(rgb[1]), float(rgb[2]), 1.0], 'metallicFactor': 0.0, 'roughnessFactor': 0.86}})
gltf = {
    'asset': {'version': '2.0', 'generator': 'cell-v20-bake-dummy'},
    'scene': 0,
    'scenes': [{'name': 'NPC_Dummy', 'nodes': list(range(len(g_mesh_nodes))) + [RIG_NODE],
                'extras': {'units': 'metres, Y-up, feet at y=0, facing -Z, anatomical left = -X', 'height_m': HEIGHT,
                           'source': 'anatomy_dummy_rig_ready.glb', 'layers': 'NPC_Skin skin(+fingers), NPC_Fat fat, NPC_Body muscle(+finger hits), NPC_Skeleton skeleton(+finger bones), NPC_Organs organs, NPC_Eyes sclera+iris, NPC_Clothes hoodie+shorts (7 tear panels)'}}],
    'nodes': g_nodes, 'meshes': g_meshes, 'skins': [g_skin], 'materials': matdefs,
    'accessors': buf.accs, 'bufferViews': buf.views, 'buffers': [{'byteLength': 0}],
}
while len(buf.b) % 4: buf.b.append(0)
gltf['buffers'][0]['byteLength'] = len(buf.b)
jb = json.dumps(gltf, separators=(',', ':')).encode()
while len(jb) % 4: jb += b' '
out = bytearray()
out += b'glTF' + struct.pack('<II', 2, 12 + 8 + len(jb) + 8 + len(buf.b))
out += struct.pack('<II', len(jb), 0x4E4F534A) + jb
out += struct.pack('<II', len(buf.b), 0x004E4942) + buf.b
open(os.path.join(OUT, 'npc_dummy.glb'), 'wb').write(out)
print('npc_dummy.glb', len(out), 'bytes; verts', {k: len(v['P']) for k, v in M.items()}, 'tris', {k: len(v['IDX']) // 3 for k, v in M.items()})

# ------------------------------------------------------------------ anatomy tables
# parts of the hit mesh (NPC_Body = muscle layer)
def bbox_cen(p):
    return [[round(float(x), 4) for x in p['pos'].min(0)], [round(float(x), 4) for x in p['pos'].max(0)]], [round(float(x), 4) for x in p['pos'].mean(0)]
def split_side(nm):
    if nm.endswith('_L'): return nm[:-2], 'left'
    if nm.endswith('_R'): return nm[:-2], 'right'
    return nm, 'center'

mus = M['muscle']
REGION_NAMES = ['Head', 'Neck', 'Chest', 'Abdomen_Pelvis', 'UpperArm_L', 'UpperArm_R', 'Forearm_L', 'Forearm_R', 'Hand_L', 'Hand_R', 'Thigh_L', 'Thigh_R', 'Shin_L', 'Shin_R', 'Foot_L', 'Foot_R']
partsJ = {'note': 'v20 anatomy dummy muscle layer (NPC_Body, hit mesh): 1 part per dummy muscle mesh; npc_dummy_part_tris.bin = part index per NPC_Body triangle',
          'coordinateSystem': 'NPC local: metres, Y-up, feet y=0, face -Z, anatomical left = -X', 'tris': int(len(mus['IDX']) // 3), 'partCount': len(mus['parts']), 'parts': []}
FINGER_BASE = {'thumb': 'Thumb', 'index': 'Index finger', 'middle': 'Middle finger', 'ring': 'Ring finger', 'pinky': 'Little finger', 'little': 'Little finger'}
FINGER_SEG = {'1': 'base segment', '2': 'middle segment', '3': 'tip segment'}
for pi, p in enumerate(mus['parts']):
    if p['name'].startswith('skin_finger_'):
        fn = p['name'][len('skin_finger_'):]
        seg, _, sd0 = fn.rpartition('_'); base, _, num = seg.rpartition('_')
        nm = FINGER_BASE.get(base, base.capitalize() + ' finger') + ', ' + FINGER_SEG.get(num, 'segment ' + num)
        latin = ''; side = 'left' if sd0 == 'L' else 'right'; system = 'Skeletal'; cat = 'finger'
    else:
        base, side = split_side(p['name'][len('muscle_'):])
        nm, latin = MUSCLE_NAMES.get(base, (base.replace('_', ' ').capitalize() + ' muscle', ''))
        system = 'Muscular'; cat = 'muscle'
    bone, regionId, bodyId, _ = jmap(p['joint'])
    bb, cc = bbox_cen(p)
    partsJ['parts'].append({'id': pi, 'name': nm, 'raw': p['name'], 'side': side, 'latin': latin, 'ta2': '', 'system': system, 'category': cat,
                            'region': REGION_NAMES[regionId], 'bone': bodyId, 'regionId': regionId, 'centroid': cc, 'bbox': bb})
json.dump(partsJ, open(os.path.join(OUT, 'npc_dummy_parts.json'), 'w'))
open(os.path.join(OUT, 'npc_dummy_part_tris.bin'), 'wb').write(mus['TRIPART'].astype('<u2').tobytes())

# organs table (NPC_Organs = organs layer)
old = json.load(open(OLD_ORGANS))
org = M['organs']
orgJ = {'note': 'v20 anatomy dummy organs layer (NPC_Organs, hidden, stab ray target): 1 part per dummy organ mesh; organ group rules copied from the Z-Anatomy groups',
        'coordinateSystem': 'NPC local: metres, Y-up, feet y=0, face -Z, anatomical left = -X', 'tris': int(len(org['IDX']) // 3), 'partCount': len(org['parts']),
        'groups': old['groups'], 'parts': []}
for pi, p in enumerate(org['parts']):
    base, side = split_side(p['name'][len('organs_'):])
    nm, gkey, latin = ORGAN_MAP.get(base, (base.capitalize(), base, ''))
    bone, regionId, bodyId, _ = jmap(p['joint'])
    bb, cc = bbox_cen(p)
    orgJ['parts'].append({'id': pi, 'name': nm, 'raw': p['name'], 'side': side, 'latin': latin, 'ta2': '', 'system': 'Organs', 'category': 'organ',
                          'organ': gkey, 'organName': old['groups'][gkey]['name'], 'bone': bodyId, 'regionId': regionId, 'centroid': cc, 'bbox': bb})
json.dump(orgJ, open(os.path.join(OUT, 'npc_dummy_organs.json'), 'w'))
open(os.path.join(OUT, 'npc_dummy_organ_tris.bin'), 'wb').write(org['TRIPART'].astype('<u2').tobytes())
print('tables written: parts', len(partsJ['parts']), 'organ parts', len(orgJ['parts']), 'organ groups', len(orgJ['groups']))
