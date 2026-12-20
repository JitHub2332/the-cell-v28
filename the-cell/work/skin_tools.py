"""Shared helpers for the THE CELL skin work: GLB read/write, skeleton rest pose,
linear-blend skinning and a small numpy z-buffer preview renderer.

Run with:  PYTHONPATH=/tmp/pylibs python3 ...
"""
import json, struct
import numpy as np
from PIL import Image

CT = {5121: ('u1', 1), 5123: ('<u2', 2), 5125: ('<u4', 4), 5126: ('<f4', 4), 5122: ('<i2', 2), 5120: ('i1', 1)}
NC = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4, 'MAT4': 16}


def read_glb(path):
    d = open(path, 'rb').read()
    clen, _ = struct.unpack('<II', d[12:20])
    j = json.loads(d[20:20 + clen])
    boff = 20 + clen + 8

    def acc(i):
        a = j['accessors'][i]
        bv = j['bufferViews'][a['bufferView']]
        fmt, sz = CT[a['componentType']]
        nc = NC[a['type']]
        off = boff + bv.get('byteOffset', 0) + a.get('byteOffset', 0)
        st = bv.get('byteStride', 0)
        if st and st > sz * nc:
            arr = np.zeros((a['count'], nc), dtype=fmt)
            for k in range(a['count']):
                arr[k] = np.frombuffer(d, dtype=fmt, count=nc, offset=off + k * st)
        else:
            arr = np.frombuffer(d, dtype=fmt, count=a['count'] * nc, offset=off)
        return arr.reshape(-1, nc) if nc > 1 else arr

    return d, j, boff, acc


def mesh(path, name):
    d, j, boff, acc = read_glb(path)
    for m in j['meshes']:
        if m['name'] == name:
            p = m['primitives'][0]
            A = {k: acc(v) for k, v in p['attributes'].items()}
            T = acc(p['indices']).reshape(-1, 3).astype(np.int64)
            return A, T, j
    raise KeyError(name)


def q2m(q):
    x, y, z, w = q
    n = x * x + y * y + z * z + w * w
    s = 2.0 / n
    return np.array([
        [1 - s * (y * y + z * z), s * (x * y - z * w), s * (x * z + y * w)],
        [s * (x * y + z * w), 1 - s * (x * x + z * z), s * (y * z - x * w)],
        [s * (x * z - y * w), s * (y * z + x * w), 1 - s * (x * x + y * y)]])


def joint_rest_globals(j, acc):
    """4x4 global rest matrices for every skin joint (glTF node hierarchy)."""
    nodes = j['nodes']
    parent = {}
    for i, n in enumerate(nodes):
        for c in n.get('children', []):
            parent[c] = i

    def local(i):
        n = nodes[i]
        M = np.eye(4)
        t = n.get('translation', [0, 0, 0])
        r = n.get('rotation', [0, 0, 0, 1])
        s = n.get('scale', [1, 1, 1])
        R = q2m(r) * np.array(s)[None, :]
        M[:3, :3] = R
        M[:3, 3] = t
        return M

    cache = {}

    def glob(i):
        if i in cache:
            return cache[i]
        M = local(i)
        if i in parent:
            M = glob(parent[i]) @ M
        cache[i] = M
        return M

    skin = j['skins'][0]
    joints = skin['joints']
    names = [nodes[i]['name'] for i in joints]
    G = np.stack([glob(i) for i in joints])
    ibm = acc(skin['inverseBindMatrices']).reshape(-1, 4, 4).astype(np.float64) if 'inverseBindMatrices' in skin else None
    if ibm is not None:
        ibm = np.transpose(ibm, (0, 2, 1))   # column-major -> row-major 4x4
    return joints, names, G, ibm


def skin_dense(J, W, n):
    D = np.zeros((len(J), 15))
    for q in range(J.shape[1]):
        np.add.at(D, (np.arange(len(J)), J[:, q]), W[:, q])
    s = D.sum(1, keepdims=True)
    s[s == 0] = 1
    return D / s


def lbs(P, D, delta):
    """delta: (15,4,4) per-joint transform in world space (posed * rest^-1)."""
    Ph = np.concatenate([P, np.ones((len(P), 1))], 1)
    # (15,4,4) x (N,4) -> (N,15,4)
    out = np.einsum('jab,nb->nja', delta, Ph)
    return np.einsum('nj,njc->nc', D, out)[:, :3]


def rot_matrix(axis, deg):
    a = np.radians(deg)
    c, s = np.cos(a), np.sin(a)
    ax = np.array(axis, float)
    ax = ax / np.linalg.norm(ax)
    x, y, z = ax
    R = np.array([[c + x * x * (1 - c), x * y * (1 - c) - z * s, x * z * (1 - c) + y * s],
                  [y * x * (1 - c) + z * s, c + y * y * (1 - c), y * z * (1 - c) - x * s],
                  [z * x * (1 - c) - y * s, z * y * (1 - c) + x * s, c + z * z * (1 - c)]])
    M = np.eye(4)
    M[:3, :3] = R
    return M


def around(p, R4):
    T1 = np.eye(4); T1[:3, 3] = p
    T2 = np.eye(4); T2[:3, 3] = -np.asarray(p)
    return T1 @ R4 @ T2


def pose_delta(G, rotations):
    """rotations: dict joint_name -> 4x4 rotation about the joint's rest position.
    Children inherit parent rotation (hierarchy from G: a joint's parent moves it)."""
    # hierarchy order from gltf nodes; rebuild from G names
    raise NotImplementedError


def render(V, T, path, size=(520, 820), yaw=0.0, pitch=0.0, target=None, half=1.0,
           colors=None, light=(0.35, 0.5, 0.8), bg=(28, 34, 44), backface_off=False):
    """Simple z-buffer render (orthographic). V: (N,3) world/rest points, T: (M,3)."""
    W, H = size
    c = np.array(light, float); c /= np.linalg.norm(c)
    cy, sy = np.cos(yaw), np.sin(yaw)
    cp, sp = np.cos(pitch), np.sin(pitch)
    Ry = np.array([[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]])
    Rx = np.array([[1, 0, 0], [0, cp, -sp], [0, sp, cp]])
    R = Rx @ Ry
    if target is None:
        target = (V.min(0) + V.max(0)) / 2
        half = max((V.max(0) - V.min(0)).max() / 2 * 1.08, 1e-3)
    Q = (V - np.asarray(target)) @ R.T
    scale = (min(W, H) / 2) / half
    sx = W / 2 + Q[:, 0] * scale
    sy_ = H / 2 - Q[:, 1] * scale
    depth = Q[:, 2]
    tri = T
    a = np.stack([sx[tri[:, 0]], sy_[tri[:, 0]], depth[tri[:, 0]]], 1)
    b = np.stack([sx[tri[:, 1]], sy_[tri[:, 1]], depth[tri[:, 1]]], 1)
    cc = np.stack([sx[tri[:, 2]], sy_[tri[:, 2]], depth[tri[:, 2]]], 1)
    fn = np.cross((V[tri[:, 1]] - V[tri[:, 0]]) @ R.T, (V[tri[:, 2]] - V[tri[:, 0]]) @ R.T)
    fn /= np.maximum(np.linalg.norm(fn, axis=1, keepdims=True), 1e-12)
    shade = 0.30 + 0.70 * np.clip(fn @ c, 0, 1)
    if colors is None:
        base = np.array([204, 153, 122], float) / 255.0
        col = (shade[:, None] * base[None, :])
    else:
        col = colors * shade[:, None]
    img = np.zeros((H, W, 3)) + np.array(bg, float)
    img /= 255.0
    zb = np.full((H, W), 1e9)
    for i in range(len(tri)):
        if backface_off and fn[i, 2] < 0:
            continue
        x0, y0, z0 = a[i]; x1, y1, z1 = b[i]; x2, y2, z2 = cc[i]
        minx = max(0, int(np.floor(min(x0, x1, x2)))); maxx = min(W - 1, int(np.ceil(max(x0, x1, x2))))
        miny = max(0, int(np.floor(min(y0, y1, y2)))); maxy = min(H - 1, int(np.ceil(max(y0, y1, y2))))
        if minx > maxx or miny > maxy:
            continue
        d = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2)
        if abs(d) < 1e-9:
            continue
        xs = np.arange(minx, maxx + 1) + 0.1
        ys = np.arange(miny, maxy + 1) + 0.1
        X, Y = np.meshgrid(xs, ys)
        w0 = ((y1 - y2) * (X - x2) + (x2 - x1) * (Y - y2)) / d
        w1 = ((y2 - y0) * (X - x2) + (x0 - x2) * (Y - y2)) / d
        w2 = 1 - w0 - w1
        m = (w0 >= 0) & (w1 >= 0) & (w2 >= 0)
        if not m.any():
            continue
        zz = np.full(m.shape, 1e9)
        zz[m] = w0[m] * z0 + w1[m] * z1 + w2[m] * z2
        sub = zb[miny:maxy + 1, minx:maxx + 1]
        upd = m & (zz < sub)
        if not upd.any():
            continue
        sub[upd] = zz[upd]
        img[miny:maxy + 1, minx:maxx + 1][upd] = col[i]
    Image.fromarray((np.clip(img, 0, 1) * 255 + 0.5).astype(np.uint8)).save(path)
    return path
