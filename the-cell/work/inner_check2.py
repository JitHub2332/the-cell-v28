"""v15 item 2: measure which inner-layer vertices sit OUTSIDE the outer solid skin.

Uses the WELDED skin surface (duplicate UV/normal-split vertices merged) for ray parity
(6 axes, majority vote) + nearest surface point / outward normal.

Writes work/out/inner_check2.npz with the classification so build scripts can reuse it.
Run:  PYTHONPATH=/tmp/pylibs python3 -u work/inner_check2.py
"""
import json, struct, sys, time, os
import numpy as np
import trimesh

ROOT = '/workspace/chats/49df1dafeb22a3c0c322fc66/the-cell/'
A = ROOT + 'game/assets/'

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
        if a['componentType'] in (5121, 5123):
            arr = arr.astype(np.float32) / (255.0 if a['componentType'] == 5121 else 65535.0)
        return arr
    out = {}
    for m in j['meshes']:
        p = m['primitives'][0]; at = p['attributes']
        out[m['name']] = dict(pos=acc(at['POSITION']).astype(np.float64), idx=acc(p['indices']).reshape(-1, 3).astype(np.int64),
                              nrm=acc(at['NORMAL']).astype(np.float64) if 'NORMAL' in at else None,
                              uv=acc(at['TEXCOORD_0']).astype(np.float64) if 'TEXCOORD_0' in at else None,
                              col=acc(at['COLOR_0']) if 'COLOR_0' in at else None,
                              joints=acc(at['JOINTS_0']).astype(np.int64) if 'JOINTS_0' in at else None,
                              weights=acc(at['WEIGHTS_0']).astype(np.float64) if 'WEIGHTS_0' in at else None)
    return out

def welded_skin(skin):
    """trimesh of the skin with vertices merged by position (keeps a map orig -> welded)."""
    P = skin['pos']; F = skin['idx']
    key = np.round(P * 1e5).astype(np.int64)
    uniq, inv = np.unique(key, axis=0, return_inverse=True)
    inv = np.asarray(inv).reshape(-1)
    first = np.full(len(uniq), len(P), dtype=np.int64)
    np.minimum.at(first, inv, np.arange(len(P)))
    Vw = P[first]                       # welded positions (first occurrence)
    Fw = inv[F]
    # drop degenerate faces (two verts merged)
    good = (Fw[:, 0] != Fw[:, 1]) & (Fw[:, 1] != Fw[:, 2]) & (Fw[:, 0] != Fw[:, 2])
    mesh = trimesh.Trimesh(vertices=Vw, faces=Fw[good], process=False)
    return mesh, inv

DIRS = [(1, 0, 0), (-1, 0, 0), (0, 1, 0), (0, -1, 0), (0, 0, 1), (0, 0, -1)]

def inside_votes(mesh, P):
    votes = np.zeros(len(P), dtype=np.int32)
    for dv in DIRS:
        D = np.tile(np.array(dv, dtype=float), (len(P), 1))
        loc, idx_ray, idx_tri = mesh.ray.intersects_location(P, D, multiple_hits=True)
        cnts = np.bincount(idx_ray, minlength=len(P)) if len(idx_ray) else np.zeros(len(P), int)
        votes += (cnts % 2 == 1)
    # >= 4 of 6 inside; <= 2 outside; 3 disputed
    return votes

def classify(mesh, P):
    """Return votes, dist (to skin), signed (positive = outside), closest point, outward normal."""
    vn = np.array(mesh.vertex_normals, dtype=np.float64)
    c, dist, tri = trimesh.proximity.closest_point(mesh, P)
    _, _, vt = mesh.closest_point(P) if False else (None, None, None)
    # closest triangle's vertices -> interpolated normal (average is enough for sign)
    F = mesh.faces[tri]
    n = vn[F].mean(1); n /= (np.linalg.norm(n, axis=1, keepdims=True) + 1e-12)
    votes = inside_votes(mesh, P)
    outside = votes <= 2
    inside = votes >= 4
    # sign along outward normal for outside points; flip if normal points toward the point
    # (for an outside point, (p - c) . n should be > 0; for an inside point < 0)
    s = np.einsum('ij,ij->i', P - c, n)
    return dict(votes=votes, outside=outside, inside=inside, disputed=(votes == 3), dist=dist, closest=c, normal=n, dot=s)

if __name__ == '__main__':
    t0 = time.time()
    skin = load_glb('npc_skin_solid.glb')['NPC_Skin']
    full = load_glb('npc_anatomy_quest_full.glb'); org = load_glb('npc_organs_v3.glb')
    mesh, inv = welded_skin(skin)
    e = mesh.edges_sorted; ue, cnt = np.unique(e, axis=0, return_counts=True)
    print('welded skin: verts %d tris %d open edges %d nonmanifold %d' % (len(mesh.vertices), len(mesh.faces), int((cnt == 1).sum()), int((cnt > 2).sum())))
    # normal orientation check: chest front vertex should have normal z < 0
    vn = np.array(mesh.vertex_normals)
    front = np.argmin(mesh.vertices[:, 2] - np.abs(mesh.vertices[:, 0]) * 2)
    print('normal check (front vertex normal z, should be < 0):', vn[front].round(2))
    res = {}
    layers = [('muscles', full['NPC_Body']), ('organs', org['NPC_Organs']), ('fascia', org['NPC_Fascia'])]
    for name, m in layers:
        P = m['pos']; r = classify(mesh, P)
        res[name + '_votes'] = r['votes']; res[name + '_dist'] = r['dist']
        outd = np.where(r['outside'], r['dist'], 0.0)
        print('\n== %-8s verts %6d  OUTSIDE %5d (%.1f%%)  disputed %d  max out %.1f mm  median out %.1f mm' % (
            name, len(P), r['outside'].sum(), 100 * r['outside'].mean(), r['disputed'].sum(), 1000 * outd.max(), 1000 * np.median(r['dist'][r['outside']]) if r['outside'].any() else 0))
        for thr in (0.001, 0.003, 0.006, 0.01, 0.02, 0.03):
            print('     > %4.1f mm: %5d' % (thr * 1000, (outd > thr).sum()))
        # how far are outside points from the nearest skin point on the far side? (do they have a normal pointing inward?)
        bad = r['outside'] & (r['dot'] < 0)
        print('     outside but (p-c).n < 0 (closest face seen from behind): %d' % bad.sum())
    np.savez(ROOT + 'work/out/inner_check2.npz', **res)
    print('\nsaved work/out/inner_check2.npz  (%.1fs)' % (time.time() - t0))
