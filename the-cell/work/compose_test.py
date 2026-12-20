# Composite pose test: skin + ecorche (NPC_Body from npc_organs_v3.glb) skinned with a pose captured
# from the browser.  Renders skin-only and skin+ecorche so penetration / pockets can be judged.
# Usage: PYTHONPATH=/tmp/pylibs:. python3 compose_test.py <pose.json> [glb]
import sys, json
import numpy as np
from PIL import Image
import skin_tools as st

glb = sys.argv[2] if len(sys.argv) > 2 else 'out/npc_skin_v3.glb'
pose = json.load(open(sys.argv[1]))
d, jo, boff, acc = st.read_glb('../game/assets/npc_organs_v3.glb')
joints, names, G, ibm = st.joint_rest_globals(jo, acc)


def q2m(q):
    x, y, z, w = q
    n = (x * x + y * y + z * z + w * w) ** .5
    x, y, z, w = x / n, y / n, z / n, w / n
    return np.array([[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
                     [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
                     [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]])


delta = np.tile(np.eye(4), (15, 1, 1))
for k, nm in enumerate(names):
    if nm not in pose:
        continue
    p = pose[nm][:3]; q = pose[nm][3:]
    Bm = np.eye(4); Bm[:3, :3] = q2m(q); Bm[:3, 3] = p
    delta[k] = Bm @ ibm[k]


def posed(path, name):
    A, T, _ = st.mesh(path, name)
    P = A['POSITION'].astype(float)
    D = st.skin_dense(A['JOINTS_0'].astype(int), A['WEIGHTS_0'].astype(float), len(P))
    M = np.einsum('nj,jab->nab', D, delta)
    Ph = np.einsum('nab,nb->na', M, np.concatenate([P, np.ones((len(P), 1))], 1))[:, :3]
    return P, Ph, T, D


Ps, Psh, Ts, Ds = posed(glb, 'NPC_Skin')
Pe, Peh, Te, De = posed('../game/assets/npc_anatomy_quest_full.glb', 'NPC_Body')
c = np.array(pose['Chest'][:3])
tgt = tuple(c + np.array([0.0, 0.22, 0.0]))
half = 0.30
size = (760, 660)
st.render(Psh, Ts, 'previews/cmp_skin_only.png', size=size, yaw=0.0, pitch=0.0, target=tgt, half=half, backface_off=True)
# combined: skin (skin tone) + ecorche (pale cyan) -> render by hand: tint ecorche pale, allow both, painter via z-buffer
# simple approach: render ecorche first to an image with background=black? Instead render combined directly:
V = np.concatenate([Psh, Peh]); T = np.concatenate([Ts, Te + len(Psh)])
colors = np.concatenate([np.tile(np.array([204, 153, 122], float) / 255.0, (len(Psh), 1)),
                         np.tile(np.array([150, 205, 200], float) / 255.0, (len(Peh), 1))])
# st.render takes per-vertex colors? 'colors' is per-triangle in st.render (col = colors * shade).  Build per-tri:
tc = np.concatenate([np.tile(np.array([204, 153, 122], float) / 255.0, (len(Ts), 1)),
                     np.tile(np.array([150, 205, 200], float) / 255.0, (len(Te), 1))])
st.render(V, T, 'previews/cmp_skin_plus_oldbody.png', size=size, yaw=0.0, pitch=0.0, target=tgt, half=half, colors=tc, backface_off=True)
print('saved cmp_skin_only.png / cmp_skin_plus_oldbody.png')
