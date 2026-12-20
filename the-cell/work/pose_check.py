"""v15 item 2 — pose test: do muscles / organs / fascia stay inside the skin when the skeleton bends?

Linear-blend skinning in numpy with the real 15-bone hierarchy + inverse bind matrices.
Compares the OLD assets (work/backup_inner_v3) with the NEW v15 assets (game/assets) in the
same pose.  Usage: PYTHONPATH=/tmp/pylibs python3 -u work/pose_check.py <pose 0|1> [old|new|both]
"""
import json, struct, sys, time
import numpy as np
import trimesh
sys.path.insert(0, '/workspace/chats/49df1dafeb22a3c0c322fc66/the-cell/work')
from inner_common import weld, escapes, DIRS6, ROOT, A

def read_glb_dir(dirpath, fn):
    d = open(dirpath + fn, 'rb').read()
    n = struct.unpack('<I', d[12:16])[0]
    j = json.loads(d[20:20 + n]); bo = 20 + n + 8
    def acc(i):
        a = j['accessors'][i]; bv = j['bufferViews'][a['bufferView']]
        off = bo + bv.get('byteOffset', 0) + a.get('byteOffset', 0)
        dt = {5126: '<f4', 5123: '<u2', 5121: 'u1', 5125: '<u4'}[a['componentType']]
        nc = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4, 'MAT4': 16}[a['type']]
        arr = np.frombuffer(d, dtype=dt, count=a['count'] * nc, offset=off).reshape(a['count'], nc).copy()
        if a['componentType'] in (5121, 5123) and a.get('normalized'):
            arr = arr.astype(np.float32) / (255.0 if a['componentType'] == 5121 else 65535.0)
        return arr
    out = {}
    for m in j['meshes']:
        p = m['primitives'][0]; at = p['attributes']
        out[m['name']] = dict(pos=acc(at['POSITION']).astype(np.float64), idx=acc(p['indices']).reshape(-1, 3).astype(np.int64),
                              joints=acc(at['JOINTS_0']).astype(np.int64) if 'JOINTS_0' in at else None,
                              weights=acc(at['WEIGHTS_0']).astype(np.float64) if 'WEIGHTS_0' in at else None)
    return j, acc, out

def rot(axis, deg):
    a = np.radians(deg); c, s = np.cos(a), np.sin(a)
    if axis == 'x': return np.array([[1, 0, 0], [0, c, -s], [0, s, c]])
    if axis == 'y': return np.array([[c, 0, s], [0, 1, 0], [-s, 0, c]])
    return np.array([[c, -s, 0], [s, c, 0], [0, 0, 1]])

BONES = ['Hips', 'Chest', 'Head', 'LeftUpperArm', 'LeftLowerArm', 'LeftHand', 'RightUpperArm', 'RightLowerArm', 'RightHand',
         'LeftUpperLeg', 'LeftLowerLeg', 'LeftFoot', 'RightUpperLeg', 'RightLowerLeg', 'RightFoot']
PARENT = {'Hips': None, 'Chest': 'Hips', 'Head': 'Chest', 'LeftUpperArm': 'Chest', 'LeftLowerArm': 'LeftUpperArm', 'LeftHand': 'LeftLowerArm',
          'RightUpperArm': 'Chest', 'RightLowerArm': 'RightUpperArm', 'RightHand': 'RightLowerArm',
          'LeftUpperLeg': 'Hips', 'LeftLowerLeg': 'LeftUpperLeg', 'LeftFoot': 'LeftLowerLeg',
          'RightUpperLeg': 'Hips', 'RightLowerLeg': 'RightUpperLeg', 'RightFoot': 'RightLowerLeg'}
# local rest translations (world offsets at rest, from the GLB joints — all rest rotations identity)
T = {'Hips': [0, 0.907837, 0], 'Chest': [0, 0.305798, 0], 'Head': [0, 0.315354, 0],
     'LeftUpperArm': [0.186346, 0.028669, 0], 'LeftLowerArm': [0.0, -0.262795, 0.0], 'LeftHand': [0.0, -0.167233, 0.0],
     'RightUpperArm': [-0.186346, 0.028669, 0], 'RightLowerArm': [0.0, -0.262795, 0.0], 'RightHand': [0.0, -0.167233, 0.0],
     'LeftUpperLeg': [0.095562, -0.238904, 0.0], 'LeftLowerLeg': [0.0, -0.405981, 0.007834], 'LeftFoot': [0.0, -0.22386, -0.029987],
     'RightUpperLeg': [-0.095562, -0.238904, 0.0], 'RightLowerLeg': [0.0, -0.405981, 0.007834], 'RightFoot': [0.0, -0.22386, -0.029987]}

POSES = {
    0: {'LeftLowerArm': ('x', -95), 'RightLowerArm': ('x', -95), 'LeftLowerLeg': ('x', 95), 'RightUpperLeg': ('x', -55),
        'LeftUpperArm': ('z', -70), 'RightUpperArm': ('z', 45), 'Head': ('y', 35), 'Chest': ('y', 25)},
    1: {'LeftUpperArm': ('x', -110), 'RightLowerArm': ('y', 70), 'LeftUpperLeg': ('z', -45), 'LeftFoot': ('x', -40),
        'Chest': ('x', -30), 'Head': ('z', 25), 'RightLowerLeg': ('x', 50)},
}

def qmat(q):
    x, y, z, w = q
    return np.array([[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
                     [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
                     [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]])

# rest rotations of the joints (from npc_anatomy_quest_full.glb; only the shins and feet are not identity)
REST_R = {'LeftLowerLeg': qmat([-0.0199987, 0, 0, 0.9998]), 'RightLowerLeg': qmat([-0.0199987, 0, 0, 0.9998]),
          'LeftFoot': qmat([-0.0399893, 0, 0, 0.9992001]), 'RightFoot': qmat([-0.0399893, 0, 0, 0.9992001])}

def fk(pose, REST):
    """World-space FK: REST[b] is the rest world matrix of bone b (inverse of its inverse bind
    matrix). Each joint rotates about its own pivot; children follow their parent."""
    G = {}
    def world(name):
        if name in G: return G[name]
        R = np.eye(3)
        if name in pose:
            ax, deg = pose[name]; R = rot(ax, deg)
        p = PARENT[name]
        if p is None:
            if name in pose:
                A = np.eye(4); A[:3, :3] = R
                Ai = np.eye(4); Ai[:3, :3] = R.T
                P = REST[name].copy(); P[:3, 3] = 0
                Pi = np.linalg.inv(P)
                M = A @ P @ Ai @ Pi @ REST[name]
            else:
                M = REST[name].copy()
        else:
            Mp = world(p)
            Lr = np.linalg.inv(REST[p]) @ REST[name]
            L = np.eye(4); L[:3, :3] = R @ Lr[:3, :3]; L[:3, 3] = Lr[:3, 3]
            M = Mp @ L
        G[name] = M
        return M
    for b in BONES: world(b)
    return G

def load_ibm(dirpath, fn='npc_anatomy_quest_full.glb'):
    j, acc, _ = read_glb_dir(dirpath, fn)
    arr = acc(j['skins'][0]['inverseBindMatrices']).reshape(-1, 4, 4)
    # glTF MAT4 is column-major: arr[k] holds the 4 columns as rows -> transpose
    return {BONES[k]: arr[k].T.copy() for k in range(15)}

def lbs(P, J, W, G, IBM, name_of):
    out = np.zeros_like(P); M = {}
    for b in BONES:
        M[b] = G[b] @ IBM[b]
    I = np.arange(len(P))
    for k in range(4):
        j = J[:, k]; w = W[:, k]
        for bi, b in enumerate(BONES):
            m = (j == bi)
            if not m.any(): continue
            p = P[m]; out[m] += w[m, None] * (p @ M[b][:3, :3].T + M[b][:3, 3])
    return out

def run(which, pose_id):
    d = (ROOT + 'work/backup_inner_v3/') if which == 'old' else A
    skin_j, skin_acc, skin_m = read_glb_dir(A, 'npc_skin_solid.glb')
    skin = skin_m['NPC_Skin']
    if which == 'old':
        jf, af, full = read_glb_dir(d, 'npc_anatomy_quest_full.glb')
        jo, ao, org = read_glb_dir(d, 'npc_organs_v3.glb')
        org_glb = 'npc_organs_v3.glb'
    else:
        jf, af, full = read_glb_dir(d, 'npc_anatomy_quest_full.glb')
        jo, ao, org = read_glb_dir(d, 'npc_organs_v4.glb')
        org_glb = 'npc_organs_v4.glb'
    IBM = load_ibm(A)        # same skeleton + inverse bind matrices for every asset
    REST = {b: np.linalg.inv(IBM[b]) for b in BONES}
    G = fk(POSES[pose_id], REST)
    rest_err = max(np.abs(G[b] @ IBM[b] - np.eye(4)).max() for b in BONES)
    if rest_err > 1e-3: print('  WARNING: rest-pose FK @ IBM != I (max %.4f) -> IBM convention off' % rest_err)
    # skin posed + welded surface for the ray test
    skinP = lbs(skin['pos'], skin['joints'], skin['weights'], G, IBM, 'skin')
    Vw, inv, first, Fw = weld(skin['pos'], skin['idx'])
    VwP = np.zeros_like(Vw); VwP[inv] = skinP            # welded skin verts share posed positions
    # duplicates must get identical posed positions: average per weld id
    cnt = np.bincount(inv, minlength=len(Vw)); VwP = VwP / 1.0
    VwP = np.zeros((len(Vw), 3)); np.add.at(VwP, inv, skinP); VwP /= cnt[:, None]
    mesh = trimesh.Trimesh(vertices=VwP, faces=Fw, process=False)
    res = {}
    for name, m in [('muscles', full['NPC_Body']), ('organs', org['NPC_Organs']), ('fascia', org['NPC_Fascia'])]:
        P = lbs(m['pos'], m['joints'], m['weights'], G, IBM, name)
        out = escapes(mesh, P, DIRS6)
        res[name] = (int(out.sum()), len(P))
    return res

if __name__ == '__main__':
    pid = int(sys.argv[1]); which = sys.argv[2] if len(sys.argv) > 2 else 'both'
    t0 = time.time()
    for w in (['old', 'new'] if which == 'both' else [which]):
        r = run(w, pid)
        print('pose %d %-3s: %s  (%.1fs)' % (pid, w, '  '.join('%s outside %d/%d (%.1f%%)' % (k, v[0], v[1], 100 * v[0] / v[1]) for k, v in r.items()), time.time() - t0))
