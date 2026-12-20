# Offline LBS pose test with a real pose captured from the browser (bone world pos + quat).
# Usage: PYTHONPATH=/tmp/pylibs:. python3 pose_test.py <pose.json> [glb]
import sys, json
import numpy as np
import skin_tools as st

glb = sys.argv[2] if len(sys.argv) > 2 else 'out/npc_skin_v3.glb'
pose = json.load(open(sys.argv[1]))                     # {name: [px,py,pz, qx,qy,qz,qw]}
d, jo, boff, acc = st.read_glb('../game/assets/organs_placeholder') if False else st.read_glb('../game/assets/npc_organs_v3.glb')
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
    delta[k] = Bm @ (ibm[k] if ibm is not None else np.linalg.inv(G[k]))

A, T, j = st.mesh(glb, 'NPC_Skin')
P = A['POSITION'].astype(float)
D = st.skin_dense(A['JOINTS_0'].astype(int), A['WEIGHTS_0'].astype(float), len(P))
M = np.einsum('nj,jab->nab', D, delta)            # (n,4,4) blended bind->pose matrix
Ph = np.einsum('nab,nb->na', M, np.concatenate([P, np.ones((len(P), 1))], 1))[:, :3]
np.savez('out/pose_stance.npz', P=Ph, D=D, delta=delta, T=T)

n0 = np.cross(P[T[:, 1]] - P[T[:, 0]], P[T[:, 2]] - P[T[:, 0]])
n1 = np.cross(Ph[T[:, 1]] - Ph[T[:, 0]], Ph[T[:, 2]] - Ph[T[:, 0]])
# local rotation of every vertex (polar decomposition of the blended matrix); undo it on the rest normal
R = M[:, :3, :3]
U_, S_, Vt_ = np.linalg.svd(R)
Rloc = U_ @ Vt_
nv = np.zeros((len(P), 3))
for _k in range(3):
    np.add.at(nv, T[:, _k], n0)
Rn_v = np.einsum('nab,nb->na', Rloc, nv)
Rn = Rn_v[T].mean(1)
l0 = np.linalg.norm(n0, axis=1); l1 = np.linalg.norm(n1, axis=1)
cosang = (Rn * n1).sum(1) / np.maximum(np.linalg.norm(Rn, axis=1) * l1, 1e-12)
# also stretched/zero-area faces
stretch = l1 / np.maximum(l0, 1e-12)
flip = (cosang < -0.2) & (l0 > 1e-10)
c0 = P[T].mean(1)
print('flipped faces', int(flip.sum()), 'of', len(T))
# rows by rest-space region (y, |x|) of flipped face centroids
for y0 in np.arange(0.0, 1.8, 0.1):
    s = flip & (c0[:, 1] >= y0) & (c0[:, 1] < y0 + 0.1)
    if s.sum():
        cc = c0[s]
        print('  rest y %.1f-%.1f: %4d flipped faces, |x| %.2f..%.2f, x sign: +%d -%d, z %.2f..%.2f' % (
            y0, y0 + 0.1, s.sum(), np.abs(cc[:, 0]).min(), np.abs(cc[:, 0]).max(), int((cc[:, 0] > 0).sum()), int((cc[:, 0] < 0).sum()), cc[:, 2].min(), cc[:, 2].max()))
# the big chest flips: report weights
s = flip & (c0[:, 1] > 1.25) & (c0[:, 1] < 1.55) & (np.abs(c0[:, 0]) < 0.2)
if s.any():
    fv = np.unique(T[s]); Wd = D[fv].mean(0)
    V = P[fv]
    print('chest/upper flips: %d faces, rest bbox x[%.3f,%.3f] y[%.3f,%.3f] z[%.3f,%.3f]; meanW %s' % (
        s.sum(), V[:, 0].min(), V[:, 0].max(), V[:, 1].min(), V[:, 1].max(), V[:, 2].min(), V[:, 2].max(),
        [(names[k], round(float(Wd[k]), 2)) for k in np.argsort(-Wd)[:4]]))
if len(sys.argv) > 1:
    c = pose.get('Chest', [0, 1.2, 0.3])[:3]
    h = pose.get('Head', [0, 1.45, 0.3])[:3]
    st.render(Ph, T, 'previews/pose_offline.png', size=(620, 620), yaw=0.12, pitch=0.0, target=tuple(c + np.array([0, 0.24, 0])), half=0.42, backface_off=True)
    print('rendered previews/pose_offline.png')
