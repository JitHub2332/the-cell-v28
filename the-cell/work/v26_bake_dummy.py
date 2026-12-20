#!/usr/bin/env python3
"""v26: bake the updated anatomy dummy GLB (single self-contained file: body + new face with
eyelids/eyebrows/real eyes + 30 finger parts + 32 individual teeth + more organs + clothing)
into THE CELL's NPC pipeline format.  Same output contract as v20_bake_dummy.py:
  game/assets/npc_dummy.glb              (NPC_Body, NPC_Skin, NPC_Organs, NPC_Fat, NPC_Skeleton,
                                          NPC_Eyes, NPC_Clothes with 7 panels, 52-joint skin)
  game/assets/npc_dummy_parts.json       (NPC_Body hit parts: muscles + finger hits + 32 teeth)
  game/assets/npc_dummy_part_tris.bin    (part index per NPC_Body triangle)
  game/assets/npc_dummy_organs.json      (NPC_Organs parts + organ group rules incl. new v26 groups)
  game/assets/npc_dummy_organ_tris.bin   (organ part index per NPC_Organs triangle)
  work/npc_in_v26/v26_dummy_landmarks.json
Differences to v20:
  - one source GLB instead of base + add-on (fingers, clothes, eyes, teeth come from the same file)
  - body scale/offset come from the body meshes only (same 1.701 m height as v20)
  - skin_face is a skinned mesh parented to the scene root; it becomes one rigid head part
  - eyebrows and iris/pupil meshes are not baked: the 2D brow + iris discs of NpcFace / NpcGaze
    draw them (the 30 mm forward eye hack of v20 is gone, the real eye sockets are open now)
  - 32 skeleton_tooth_* meshes are added to the parts table as category 'teeth' (TeethSystem)
  - new facial muscles / organs are labelled; new organ groups are added to the organs table
"""
import struct, json, sys, os
import numpy as np

SRC = sys.argv[1] if len(sys.argv) > 1 else 'work/npc_in_v26/anatomy_dummy_v26.glb'
OUT = sys.argv[2] if len(sys.argv) > 2 else 'game/assets'
META = 'game/assets/npc_rig_meta.json'
OLD_ORGANS = 'game/assets/npc_organs.json'
LM_OUT = 'work/npc_in_v26/v26_dummy_landmarks.json'

HEIGHT = 1.701
DROP = ('skin_eyebrow_L', 'skin_eyebrow_R',            # 2D brow decals (NpcFace) draw on top
        'organs_iris_L', 'organs_iris_R',              # 2D iris discs (NpcGaze) draw on the sclera
        'organs_pupil_L', 'organs_pupil_R')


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


# ------------------------------------------------------------------ dummy source (single GLB)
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
    assert 'rotation' not in n and 'scale' not in n and 'matrix' not in n, ('node has rotation/scale', n.get('name'))
    t = np.array(n.get('translation', [0, 0, 0]), float)
    if i in parent:
        t = t + world_t(parent[i])
    jworld[i] = t
    return t

raw = []            # every baked mesh: name, mat, joint, parent, pos(world raw), nrm, idx, extra(prims)
dropped = []
for i, n in enumerate(nodes):
    if 'mesh' not in n: continue
    nm = n['name']
    m = dj['meshes'][n['mesh']]; p = m['primitives'][0]
    pos = acc(dj, db, dbin, p['attributes']['POSITION']).astype(float)
    nrm = acc(dj, db, dbin, p['attributes']['NORMAL']).astype(float)
    idx = acc(dj, db, dbin, p['indices']).astype(np.int64).reshape(-1)
    pn = nodes[parent[i]]['name'] if i in parent else None
    jt = world_t(parent[i]) if i in parent else np.zeros(3)
    rec = dict(name=nm, mat=dj['materials'][p['material']]['name'], joint=pn, parent=pn, pos=pos + jt, nrm=nrm, idx=idx, prim=p)
    if pn is None or not pn.startswith('joint_'):
        # root-level meshes: clothing (world space, skinned), skin_face (world space, skinned to head/jaw)
        rec['joint'] = 'joint_head' if nm == 'skin_face' else ''
    if nm in DROP:
        dropped.append(rec); continue
    raw.append(rec)
print('dropped meshes (2D decal layers):', [(d['name'], d['mat'], len(d['pos'])) for d in dropped])

# scale + offset from the body meshes only (clothes go above the head, fingers are below the body box)
bodyp = [p['pos'] for p in raw if p['name'].split('_')[0] in ('skin', 'fat', 'muscle', 'skeleton', 'organs') and 'finger' not in p['name']]
bp = np.concatenate(bodyp, 0)
mn, mx = bp.min(0), bp.max(0)
S = HEIGHT / (mx[1] - mn[1])
TY = -mn[1] * S
print('dummy raw bounds', mn.round(3), mx.round(3), 'height', round(mx[1] - mn[1], 3), 'scale', round(S, 6), 'ty', round(TY, 5))

def xf(p):
    q = p.copy()
    q[:, 0] = -q[:, 0] * S; q[:, 1] = q[:, 1] * S + TY; q[:, 2] = -q[:, 2] * S
    return q
def xfn(n):
    q = n.copy(); q[:, 0] = -q[:, 0]; q[:, 2] = -q[:, 2]
    ln = np.linalg.norm(q, axis=1, keepdims=True); ln[ln == 0] = 1
    return q / ln
for p in raw + dropped:
    p['pos'] = xf(p['pos']); p['nrm'] = xfn(p['nrm'])

# baked joint rest positions
J = {}
for i in jworld:
    nm = nodes[i].get('name', '')
    if nm.startswith('joint_'):
        w = jworld[i].copy(); J[nm] = np.array([-w[0] * S, w[1] * S + TY, -w[2] * S])
print('joint rest y:', {k: round(float(v[1]), 3) for k, v in J.items() if k in ('joint_pelvis', 'joint_spine', 'joint_chest', 'joint_neck', 'joint_head', 'joint_eye_L', 'joint_hand_L', 'joint_foot_L')})

# landmarks (for skinFx / gaze / face patches)
LM = {}
LM_NAMES = ('skin_face', 'skin_ear_L', 'skin_ear_R', 'skin_eyelid_upper_L', 'skin_eyelid_lower_L', 'skin_neck', 'skin_chest', 'skin_hand_L',
            'organs_eyeball_L', 'organs_eyeball_R', 'organs_brain', 'organs_heart', 'organs_lung_L', 'organs_tongue',
            'fat_cheek_pad_L', 'fat_malar_pad_L', 'skeleton_maxilla', 'skeleton_mandible_body', 'skeleton_gum_upper', 'skeleton_gum_lower')
for p in raw + dropped:
    if p['name'] in LM_NAMES or p['name'] in DROP:
        LM[p['name']] = dict(min=[round(float(x), 4) for x in p['pos'].min(0)], max=[round(float(x), 4) for x in p['pos'].max(0)],
                             cen=[round(float(x), 4) for x in p['pos'].mean(0)])
os.makedirs(os.path.dirname(LM_OUT), exist_ok=True)
json.dump(LM, open(LM_OUT, 'w'), indent=1)
for k in ('skin_face', 'skin_eyelid_upper_L', 'skin_eyelid_lower_L', 'organs_eyeball_L', 'organs_iris_L', 'organs_pupil_L', 'organs_tongue', 'skeleton_gum_upper'):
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

def joint_bone(jn):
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

# ------------------------------------------------------------------ fingers, eyes, clothing (same file)
MAT_RGB = {}
for m in dj['materials']:
    MAT_RGB[m['name']] = tuple(m.get('pbrMetallicRoughness', {}).get('baseColorFactor', [0.8, 0.8, 0.8, 1])[:3])
SJOINTS = [nodes[i]['name'] for i in dj['skins'][0]['joints']]

F_SKIN, F_SKL, CLOTH, EYES, PARTS = [], [], [], [], []
for rec in raw:
    nm = rec['name']
    if nm.startswith('clothing_'):
        J0 = acc(dj, db, dbin, rec['prim']['attributes']['JOINTS_0']).astype(np.int64).reshape(len(rec['pos']), -1)
        W0 = acc(dj, db, dbin, rec['prim']['attributes']['WEIGHTS_0']).astype(float).reshape(len(rec['pos']), -1)
        accw = {}
        for vi in range(len(rec['pos'])):
            for k in range(J0.shape[1]):
                w = float(W0[vi, k])
                if w <= 1e-4: continue
                jb = joint_bone(SJOINTS[int(J0[vi, k])])
                tg = [(BIDX['pelvis'], 0.5), (BIDX['chest'], 0.5)] if jb == 'SPINE' else ([(BIDX['chest'], 0.45), (BIDX['head'], 0.55)] if jb == 'NECK' else [(BIDX[jb], 1.0)])
                d = accw.setdefault(vi, {})
                for bi, f in tg: d[bi] = d.get(bi, 0.0) + w * f
        j4 = np.zeros((len(rec['pos']), 4), np.uint8); w4 = np.zeros((len(rec['pos']), 4), np.float32)
        for vi, d in accw.items():
            items = sorted(d.items(), key=lambda kv: -kv[1])[:4]; tot = sum(v for _, v in items) or 1.0
            for k, (bi, w) in enumerate(items): j4[vi, k] = bi; w4[vi, k] = w / tot
        assert (np.abs(w4.sum(1) - 1.0) < 1e-4).all(), 'cloth weights not normalised'
        rec['J'] = j4; rec['W'] = w4
        CLOTH.append(rec); continue
    if nm.startswith('skin_finger_'):
        rec['joint'] = 'joint_finger_' + nm[len('skin_finger_'):]
        F_SKIN.append(rec); continue
    if nm.startswith('skeleton_finger_'):
        rec['joint'] = 'joint_finger_' + nm[len('skeleton_finger_'):].rsplit('_', 1)[0]   # drop the _a / _b bone-mesh suffix
        F_SKL.append(rec); continue
    if nm.startswith(('organs_eyeball', 'organs_iris', 'organs_pupil')):
        EYES.append(rec); continue
    PARTS.append(rec)
parts = PARTS
F_SKIN.sort(key=lambda q: q['name']); F_SKL.sort(key=lambda q: q['name'])
CLOTH_ORDER = ['hoodie_torso', 'hoodie_sleeve_L', 'hoodie_sleeve_R', 'hoodie_hood', 'shorts_hip', 'shorts_leg_L', 'shorts_leg_R']
CLOTH.sort(key=lambda q: CLOTH_ORDER.index(q['name'][len('clothing_'):]))
assert [c['name'][9:] for c in CLOTH] == CLOTH_ORDER, [c['name'] for c in CLOTH]
print('fingers: skin', len(F_SKIN), 'skeleton', len(F_SKL), 'clothing', [(c['name'][9:], c['mat'], len(c['idx']) // 3) for c in CLOTH])
print('finger skin verts', sum(len(q['pos']) for q in F_SKIN), '| eye meshes (baked to NPC_Eyes):', [(q['name'], len(q['pos'])) for q in EYES])
for q in EYES: print('  eye', q['name'], q['pos'].min(0).round(4), q['pos'].max(0).round(4))

# ------------------------------------------------------------------ v23b wrist / hand alignment (identical to v20)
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
    elif grp[0] in ('skin', 'fat', 'muscle', 'skeleton') and len(grp) > 2 and grp[1] == 'hand':
        _handshift(p['pos'], sd)                  # v28: also skeleton_hand_bone_L/R
for rec in F_SKIN + F_SKL:
    sd = rec['name'][-1]
    if sd in FIX: _handshift(rec['pos'], sd)
for c in CLOTH:
    if '_sleeve_' in c['name']:
        _shear(c['pos'], c['name'][-1])

# v28 hand chirality: the source dummy has both hands mirrored (thumb on the body side in the
# A-pose: a right hand on the left arm and a left hand on the right arm). Mirror each hand
# (palm, fingers, finger bones) about the vertical plane x = wrist bone x, so the left arm gets
# a real left hand and the right arm a real right hand; triangle winding and normals flip too.
HAND_MIRROR = {'L': float(REST['handR'][0]), 'R': float(REST['handL'][0])}   # _L parts hang on handR (x < 0)
def _mirror_hand(rec):
    sd = rec['name'][-1]
    if sd not in HAND_MIRROR: return
    cx = HAND_MIRROR[sd]
    rec['pos'][:, 0] = 2.0 * cx - rec['pos'][:, 0]
    rec['nrm'][:, 0] = -rec['nrm'][:, 0]
    rec['idx'] = rec['idx'].reshape(-1, 3)[:, [0, 2, 1]].reshape(-1).copy()
for p in parts:
    grp = p['name'].split('_')
    if grp[0] in ('skin', 'fat', 'muscle', 'skeleton') and len(grp) > 2 and grp[1] == 'hand':
        _mirror_hand(p)
for rec in F_SKIN + F_SKL:
    _mirror_hand(rec)
print('v28 hand mirror planes x:', {k: round(v, 4) for k, v in HAND_MIRROR.items()})

# v23 finger bones: 30 finger joints (5 fingers x 3 segments x 2 hands) as real skeleton bones under the hand bones
_FSEG = ['thumb', 'index', 'middle', 'ring', 'pinky']
def _fkey(n):
    p = n.split('_')            # joint finger index 1 L
    return (0 if p[4] == 'L' else 1, _FSEG.index(p[2]), int(p[3]))
FINGER_J = sorted([nd['name'] for nd in nodes if nd.get('name', '').startswith('joint_finger_')], key=_fkey)
assert len(FINGER_J) == 30, FINGER_J
NB = len(BONE_ORDER)
FIDX = {n: NB + k for k, n in enumerate(FINGER_J)}
FINGER_REST = {}
for i, nd in enumerate(nodes):
    if nd.get('name', '') in FIDX:
        w = world_t(i)
        _fr = np.array([-w[0] * S, w[1] * S + TY, -w[2] * S]); _sd = nd['name'][-1]
        if _sd in FIX: _fr = _fr + np.array([FIX[_sd]['dxh'], FIX[_sd]['dyh'], 0.0])
        _fr[0] = 2.0 * HAND_MIRROR[_sd] - _fr[0]          # v28 hand mirror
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
    # v26 new facial muscles
    'buccinator': ('Buccinator muscle', 'Musculus buccinator'),
    'depressor_anguli': ('Depressor anguli oris muscle', 'Musculus depressor anguli oris'),
    'frontalis': ('Frontalis muscle', 'Venter frontalis musculi occipitofrontalis'),
    'levator_labii': ('Levator labii superioris muscle', 'Musculus levator labii superioris'),
    'mentalis': ('Mentalis muscle', 'Musculus mentalis'),
    'nasalis': ('Nasalis muscle', 'Musculus nasalis'),
    'zygomaticus': ('Zygomaticus muscle', 'Musculus zygomaticus'),
}
ORGAN_MAP = {
    'brain': ('Brain', 'brain', 'Encephalon'), 'heart': ('Heart', 'heart', 'Cor'), 'lung': ('Lung', 'lung', 'Pulmo'),
    'liver': ('Liver', 'liver', 'Hepar'), 'stomach': ('Stomach', 'stomach', 'Gaster'), 'spleen': ('Spleen', 'spleen', 'Splen'),
    'kidney': ('Kidney', 'kidney', 'Ren'), 'bladder': ('Urinary bladder', 'urinary_bladder', 'Vesica urinaria'),
    'intestine': ('Intestine', 'small_intestine', 'Intestinum'), 'tongue': ('Tongue', 'tongue', 'Lingua'),
    'eyeball': ('Eyeball', 'eye', 'Bulbus oculi'), 'iris': ('Iris', 'eye', 'Iris'),
    # v26 new organs / vessels
    'adrenal': ('Suprarenal gland', 'adrenal_gland', 'Glandula suprarenalis'),
    'appendix': ('Appendix', 'large_intestine', 'Appendix vermiformis'),
    'colon': ('Colon', 'large_intestine', 'Colon'),
    'small_intestine': ('Small intestine', 'small_intestine', 'Intestinum tenue'),
    'duodenum': ('Duodenum', 'small_intestine', 'Duodenum'),
    'diaphragm': ('Diaphragm', 'diaphragm', 'Diaphragma'),
    'esophagus': ('Oesophagus', 'esophagus', 'Oesophagus'),
    'gallbladder': ('Gallbladder', 'gallbladder', 'Vesica biliaris'),
    'pancreas': ('Pancreas', 'pancreas', 'Pancreas'),
    'thyroid': ('Thyroid gland', 'thyroid', 'Glandula thyroidea'),
    'trachea': ('Trachea', 'trachea', 'Trachea'),
    'aorta_descending': ('Descending aorta', 'aorta', 'Aorta descendens'),
    'vena_cava_inferior': ('Inferior vena cava', 'vena_cava', 'Vena cava inferior'),
    'pulmonary_veins': ('Pulmonary veins', 'pulmonary_veins', 'Venae pulmonales'),
    'iliac_artery': ('Iliac artery', 'iliac_vessels', 'Arteria iliaca'),
    'iliac_vein': ('Iliac vein', 'iliac_vessels', 'Vena iliaca'),
    'renal_vessels': ('Renal vessels', 'renal_vessels', 'Vasa renalia'),
    'ureter': ('Ureter', 'ureter', 'Ureter'),
    'urethra': ('Urethra', 'urethra', 'Urethra'),
}
EXTRA_GROUPS = {
    'diaphragm': {'name': 'Diaphragm', 'system': 'Muscular (respiratory)', 'fatal': None, 'cause': None, 'bleed': 0.008, 'internal': 0.006, 'pain': 0.8, 'ko': 0, 'blind': False,
                  'note': 'Stab through the diaphragm: severe pain, bleeding into the chest and abdomen.'},
    'esophagus': {'name': 'Oesophagus', 'system': 'Visceral (digestive)', 'fatal': None, 'cause': None, 'bleed': 0.008, 'internal': 0.01, 'pain': 0.8, 'ko': 0, 'blind': False,
                  'note': 'Perforation of the oesophagus: mediastinitis and bleeding.'},
    'aorta': {'name': 'Aorta', 'system': 'Cardiovascular', 'fatal': 1.0, 'cause': 'aortic haemorrhage', 'bleed': 0.03, 'internal': 0.08, 'pain': 1.0, 'ko': 0, 'blind': False,
              'note': 'Descending aorta: exsanguination within a minute.'},
    'vena_cava': {'name': 'Inferior vena cava', 'system': 'Cardiovascular', 'fatal': 2.0, 'cause': 'vena cava haemorrhage', 'bleed': 0.03, 'internal': 0.07, 'pain': 0.9, 'ko': 0, 'blind': False,
                  'note': 'Inferior vena cava: massive venous bleeding.'},
    'pulmonary_veins': {'name': 'Pulmonary veins', 'system': 'Cardiovascular', 'fatal': 2.0, 'cause': 'pulmonary vein haemorrhage', 'bleed': 0.02, 'internal': 0.06, 'pain': 1.0, 'ko': 0, 'blind': False,
                        'note': 'Pulmonary veins: bleeding into the lung and pleural cavity.'},
    'iliac_vessels': {'name': 'Iliac vessels', 'system': 'Cardiovascular', 'fatal': 6.0, 'cause': 'iliac vessel haemorrhage', 'bleed': 0.02, 'internal': 0.03, 'pain': 0.9, 'ko': 0, 'blind': False,
                      'note': 'Iliac artery or vein: rapid pelvic haemorrhage.'},
    'renal_vessels': {'name': 'Renal vessels', 'system': 'Cardiovascular', 'fatal': 6.0, 'cause': 'renal vessel haemorrhage', 'bleed': 0.02, 'internal': 0.03, 'pain': 0.9, 'ko': 0, 'blind': False,
                      'note': 'Renal artery or vein: heavy retroperitoneal bleeding.'},
    'ureter': {'name': 'Ureter', 'system': 'Visceral (urinary)', 'fatal': None, 'cause': None, 'bleed': 0.006, 'internal': 0.004, 'pain': 0.7, 'ko': 0, 'blind': False,
               'note': 'Urine leaks into the retroperitoneum.'},
    'urethra': {'name': 'Urethra', 'system': 'Visceral (urinary)', 'fatal': None, 'cause': None, 'bleed': 0.01, 'internal': 0.0, 'pain': 0.8, 'ko': 0, 'blind': False,
                'note': 'Urethral injury: blood at the meatus, painful.'},
}
TOOTH_NAMES = {
    'central_incisor': 'central incisor', 'lateral_incisor': 'lateral incisor', 'canine': 'canine',
    'premolar_1': 'first premolar', 'premolar_2': 'second premolar',
    'molar_1': 'first molar', 'molar_2': 'second molar', 'molar_3': 'third molar',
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

def is_hand(p): return '_hand_L' in p['name'] or '_hand_R' in p['name']
SKIN = [p for p in parts if p['name'].startswith('skin_')] + F_SKIN
FAT = [p for p in parts if p['name'].startswith('fat_') and not is_hand(p)]
MUS = [p for p in parts if p['name'].startswith('muscle_') and not is_hand(p)] + F_SKIN
ORG = [p for p in parts if p['name'].startswith('organs_')]
# v26 eyes: real open eye sockets; NPC_Eyes carries the sclera only, the 2D iris discs of NpcGaze
# (re-tuned to this eyeball in npcGaze.js) draw iris + pupil and track the gaze.
ORG = [p for p in ORG if not p['name'].startswith(('organs_eyeball', 'organs_iris', 'organs_pupil'))]
SKL = [p for p in parts if p['name'].startswith('skeleton_') and not is_hand(p)] + F_SKL
TEETH = [p for p in SKL if p['name'].startswith('skeleton_tooth_')]
print('layer parts: skin', len(SKIN), 'fat', len(FAT), 'muscle', len(MUS), 'organs', len(ORG), 'skeleton', len(SKL), 'eyes', len(EYES), 'teeth', len(TEETH))
assert sum(len(p['pos']) for p in F_SKIN) == 8760, 'finger skin vertex count changed (npcActor BODY = count - 8760)'
assert all(p['name'] not in ('skin_eyebrow_L', 'skin_eyebrow_R') for p in SKIN)

M = {'skin': build(SKIN, 'skin'), 'fat': build(FAT, 'fat'), 'muscle': build(MUS, 'muscle'), 'organs': build(ORG, 'organs'), 'skeleton': build(SKL, 'skeleton'), 'eyes': build(EYES, 'eyes')}

# ------------------------------------------------------------------ skin UV atlas (PCA island per part)
atlas = M['skin']
COLS, ROWS, MARGIN = 8, 7, 0.006
assert len(atlas['parts']) <= COLS * ROWS, ('skin atlas full', len(atlas['parts']))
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

# clothing: 7 sewn panels = 7 primitives, one material each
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
ibm = np.zeros((NB + len(FINGER_J), 16), np.float32)
for i, k in enumerate(BONE_ORDER):
    m = np.eye(4); m[:3, 3] = -REST[k]
    ibm[i] = m.T.reshape(16)
for k, nm in enumerate(FINGER_J):
    m = np.eye(4); m[:3, 3] = -FINGER_REST[nm]
    ibm[NB + k] = m.T.reshape(16)
ibm_acc = buf.acc(ibm, 5126, 'MAT4')
g_nodes = list(g_mesh_nodes)                       # 0..6
RIG_NODE = len(g_nodes)
g_nodes.append({'name': 'NPC_Rig', 'children': []})
BONE_BASE = len(g_nodes)
FNODE_BASE = BONE_BASE + NB
g_nodes[RIG_NODE]['children'] = [BONE_BASE + c for c in RIG_CHILD_IDX]
for i, k in enumerate(BONE_ORDER):
    nd = dict(node_defs[i]); nd['children'] = [BONE_BASE + c for c in nd['children']]
    g_nodes.append(nd)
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
    rgb = MAT_RGB.get(c['mat'], (0.5, 0.5, 0.5))
    matdefs.append({'name': 'NPC_Cloth_' + c['name'][len('clothing_'):], 'pbrMetallicRoughness': {'baseColorFactor': [float(rgb[0]), float(rgb[1]), float(rgb[2]), 1.0], 'metallicFactor': 0.0, 'roughnessFactor': 0.86}})
gltf = {
    'asset': {'version': '2.0', 'generator': 'cell-v26-bake-dummy'},
    'scene': 0,
    'scenes': [{'name': 'NPC_Dummy', 'nodes': list(range(len(g_mesh_nodes))) + [RIG_NODE],
                'extras': {'units': 'metres, Y-up, feet at y=0, facing -Z, anatomical left = -X', 'height_m': HEIGHT,
                           'source': 'anatomy_dummy_v26.glb', 'layers': 'NPC_Skin skin(+fingers, new face), NPC_Fat fat, NPC_Body muscle(+finger hits), NPC_Skeleton skeleton(+finger bones, 32 teeth), NPC_Organs organs, NPC_Eyes sclera, NPC_Clothes hoodie+shorts (7 tear panels)'}}],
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
def bbox_cen(p):
    return [[round(float(x), 4) for x in p['pos'].min(0)], [round(float(x), 4) for x in p['pos'].max(0)]], [round(float(x), 4) for x in p['pos'].mean(0)]
def split_side(nm):
    if nm.endswith('_L'): return nm[:-2], 'left'
    if nm.endswith('_R'): return nm[:-2], 'right'
    return nm, 'center'

mus = M['muscle']
REGION_NAMES = ['Head', 'Neck', 'Chest', 'Abdomen_Pelvis', 'UpperArm_L', 'UpperArm_R', 'Forearm_L', 'Forearm_R', 'Hand_L', 'Hand_R', 'Thigh_L', 'Thigh_R', 'Shin_L', 'Shin_R', 'Foot_L', 'Foot_R']
partsJ = {'note': 'v26 anatomy dummy muscle layer (NPC_Body, hit mesh): 1 part per dummy muscle mesh + 30 finger-hit parts + 32 teeth (category teeth, no hit triangles: read by TeethSystem); npc_dummy_part_tris.bin = part index per NPC_Body triangle',
          'coordinateSystem': 'NPC local: metres, Y-up, feet y=0, face -Z, anatomical left = -X', 'tris': int(len(mus['IDX']) // 3), 'partCount': 0, 'parts': []}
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
for p in sorted(TEETH, key=lambda q: q['name']):
    tn = p['name'][len('skeleton_tooth_'):]
    tn, _, sd0 = tn.rpartition('_'); jaw, _, kind = tn.partition('_')
    kindn = TOOTH_NAMES.get(kind, kind.replace('_', ' '))
    nm = ('Upper ' if jaw == 'upper' else 'Lower ') + kindn
    side = 'left' if sd0 == 'L' else 'right'
    bb, cc = bbox_cen(p)
    partsJ['parts'].append({'id': len(partsJ['parts']), 'name': nm, 'raw': p['name'], 'side': side, 'latin': '', 'ta2': '', 'system': 'Skeletal', 'category': 'teeth',
                            'region': 'Head', 'bone': 'head', 'regionId': 0, 'centroid': cc, 'bbox': bb})
partsJ['partCount'] = len(partsJ['parts'])
json.dump(partsJ, open(os.path.join(OUT, 'npc_dummy_parts.json'), 'w'))
open(os.path.join(OUT, 'npc_dummy_part_tris.bin'), 'wb').write(mus['TRIPART'].astype('<u2').tobytes())

# organs table (NPC_Organs = organs layer)
old = json.load(open(OLD_ORGANS))
GROUPS = dict(old['groups'])
for k, v in EXTRA_GROUPS.items():
    assert k not in GROUPS, k
    GROUPS[k] = v
org = M['organs']
orgJ = {'note': 'v26 anatomy dummy organs layer (NPC_Organs, hidden, stab ray target): 1 part per dummy organ mesh; organ group rules copied from the Z-Anatomy groups plus v26 groups for the new organs/vessels',
        'coordinateSystem': 'NPC local: metres, Y-up, feet y=0, face -Z, anatomical left = -X', 'tris': int(len(org['IDX']) // 3), 'partCount': len(org['parts']),
        'groups': GROUPS, 'parts': []}
for pi, p in enumerate(org['parts']):
    base, side = split_side(p['name'][len('organs_'):])
    nm, gkey, latin = ORGAN_MAP.get(base, (base.capitalize(), base, ''))
    assert gkey in GROUPS, ('organ group missing', p['name'], gkey)
    bone, regionId, bodyId, _ = jmap(p['joint'])
    bb, cc = bbox_cen(p)
    orgJ['parts'].append({'id': pi, 'name': nm, 'raw': p['name'], 'side': side, 'latin': latin, 'ta2': '', 'system': 'Organs', 'category': 'organ',
                          'organ': gkey, 'organName': GROUPS[gkey]['name'], 'bone': bodyId, 'regionId': regionId, 'centroid': cc, 'bbox': bb})
json.dump(orgJ, open(os.path.join(OUT, 'npc_dummy_organs.json'), 'w'))
open(os.path.join(OUT, 'npc_dummy_organ_tris.bin'), 'wb').write(org['TRIPART'].astype('<u2').tobytes())
print('tables written: parts', len(partsJ['parts']), '(teeth', len(TEETH), ') organ parts', len(orgJ['parts']), 'organ groups', len(orgJ['groups']))
print('organ list:', [(q['raw'], q['organ']) for q in orgJ['parts']])
print('teeth:', [(q['name'], q['side'], q['centroid']) for q in partsJ['parts'] if q['category'] == 'teeth'][:3])
