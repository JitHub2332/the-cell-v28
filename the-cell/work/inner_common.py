"""v15 item 2 — shared helpers for the inner-layer build (skin surface, escape test, weights).

The solid skin (npc_skin_solid.glb) is a thick double-walled suit, so 'inside the man' is
defined as: a ray from the point to infinity hits the skin mesh along every test direction
(axis dirs + the 8 corner diagonals for points near the surface).  A point whose ray escapes
is visible from outside the skin.
"""
import json, struct
import numpy as np
import trimesh

ROOT = '/workspace/chats/49df1dafeb22a3c0c322fc66/the-cell/'
A = ROOT + 'game/assets/'

DIRS6 = [(1, 0, 0), (-1, 0, 0), (0, 1, 0), (0, -1, 0), (0, 0, 1), (0, 0, -1)]
DIRS8 = [tuple(np.array(d, float) / np.sqrt(3)) for d in [(a, b, c) for a in (-1, 1) for b in (-1, 1) for c in (-1, 1)]]


def load_glb(fn):
    d = open(A + fn, 'rb').read()
    n = struct.unpack('<I', d[12:16])[0]
    j = json.loads(d[20:20 + n]); bo = 20 + n + 8
    def acc(i):
        a = j['accessors'][i]; bv = j['bufferViews'][a['bufferView']]
        off = bo + bv.get('byteOffset', 0) + a.get('byteOffset', 0)
        dt = {5126: 'f4', 5123: 'u2', 5121: 'u1', 5125: 'u4'}[a['componentType']]
        nc = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4, 'MAT4': 16}[a['type']]
        arr = np.frombuffer(d, dtype=dt, count=a['count'] * nc, offset=off).reshape(a['count'], nc).copy()
        if a['componentType'] in (5121, 5123) and a.get('normalized'):
            arr = arr.astype(np.float32) / (255.0 if a['componentType'] == 5121 else 65535.0)
        return arr
    out = {}
    for m in j['meshes']:
        p = m['primitives'][0]; at = p['attributes']
        out[m['name']] = dict(pos=acc(at['POSITION']).astype(np.float64), idx=acc(p['indices']).reshape(-1, 3).astype(np.int64),
                              nrm=acc(at['NORMAL']).astype(np.float64) if 'NORMAL' in at else None,
                              col=acc(at['COLOR_0']) if 'COLOR_0' in at else None,
                              joints=acc(at['JOINTS_0']).astype(np.int64) if 'JOINTS_0' in at else None,
                              weights=acc(at['WEIGHTS_0']).astype(np.float64) if 'WEIGHTS_0' in at else None)
    return out


def weld(P, idx, tol=1e-5):
    """Merge vertices by position. Returns (uniq_pos, inv[vert]->weld id, first[weld id]->vert, faces_w)."""
    key = np.round(P / tol).astype(np.int64)
    uniq, inv = np.unique(key, axis=0, return_inverse=True)
    inv = np.asarray(inv).reshape(-1)
    first = np.full(len(uniq), len(P), dtype=np.int64)
    np.minimum.at(first, inv, np.arange(len(P)))
    Vw = P[first]
    Fw = inv[idx]
    good = (Fw[:, 0] != Fw[:, 1]) & (Fw[:, 1] != Fw[:, 2]) & (Fw[:, 0] != Fw[:, 2])
    return Vw, inv, first, Fw[good]


def skin_data():
    skin = load_glb('npc_skin_solid.glb')['NPC_Skin']
    Vw, inv, first, Fw = weld(skin['pos'], skin['idx'])
    mesh = trimesh.Trimesh(vertices=Vw, faces=Fw, process=False)
    mask = np.load(ROOT + 'work/out/outer_mask.npy')
    outer = trimesh.Trimesh(vertices=Vw.copy(), faces=Fw[mask], process=False)
    outer.remove_unreferenced_vertices()
    return skin, mesh, outer


def escapes(mesh, P, dirs):
    """True for points where a ray in at least one direction hits no triangle of mesh."""
    P = np.asarray(P, dtype=np.float64)
    esc = np.zeros(len(P), dtype=bool)
    for dv in dirs:
        idx = np.where(~esc)[0]
        if len(idx) == 0: break
        D = np.tile(np.array(dv, dtype=float), (len(idx), 1))
        loc, ir, it = mesh.ray.intersects_location(P[idx], D, multiple_hits=False)
        hit = np.zeros(len(idx), dtype=bool); hit[ir] = True
        esc[idx[~hit]] = True
    return esc


def bary(c, a, b, d):
    v0 = b - a; v1 = d - a; v2 = c - a
    d00 = np.einsum('ij,ij->i', v0, v0); d01 = np.einsum('ij,ij->i', v0, v1); d11 = np.einsum('ij,ij->i', v1, v1)
    d20 = np.einsum('ij,ij->i', v2, v0); d21 = np.einsum('ij,ij->i', v2, v1)
    den = d00 * d11 - d01 * d01 + 1e-30
    v = (d11 * d20 - d01 * d21) / den
    w = (d00 * d21 - d01 * d20) / den
    u = 1.0 - v - w
    return np.stack([u, v, w], axis=1)


def closest_with_normal(mesh, P):
    """closest point on mesh + interpolated vertex normal + distance + triangle id."""
    VN = np.array(mesh.vertex_normals, dtype=np.float64)
    c, dist, tri = trimesh.proximity.closest_point(mesh, P)
    F = mesh.faces[tri]; V = mesh.vertices
    b = bary(c, V[F[:, 0]], V[F[:, 1]], V[F[:, 2]])
    n = b[:, 0:1] * VN[F[:, 0]] + b[:, 1:2] * VN[F[:, 1]] + b[:, 2:3] * VN[F[:, 2]]
    n /= (np.linalg.norm(n, axis=1, keepdims=True) + 1e-12)
    return c, n, dist, tri, b, F


def dense_weights(w, j, nj=15):
    D = np.zeros((len(w), nj), dtype=np.float64)
    for k in range(w.shape[1]):
        np.add.at(D, (np.arange(len(w)), j[:, k]), w[:, k])
    return D
