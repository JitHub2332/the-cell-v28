"""v15 item 2 diagnostics: are the inner layers (muscles = NPC_Under, organs + skeleton = NPC_Organs,
fascia = NPC_Fascia) inside the outer skin (npc_skin_solid.glb)?

Inside/outside uses ray parity against the skin triangles (odd hits = inside) along 4 axes
(+x, -x, +z, -z); majority vote; "disputed" = no majority (near holes / grazing rays).
Outside distance = distance to the nearest skin surface point.
Run:  PYTHONPATH=/tmp/pylibs python3 -u work/inner_check.py
"""
import json, struct, sys, time
import numpy as np
import trimesh

ROOT = '/workspace/chats/49df1dafeb22a3c0c322fc66/the-cell/game/assets/'

def load_glb(fn):
    d = open(ROOT + fn, 'rb').read()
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
                              col=acc(at['COLOR_0']) if 'COLOR_0' in at else None,
                              joints=acc(at['JOINTS_0']) if 'JOINTS_0' in at else None,
                              weights=acc(at['WEIGHTS_0']) if 'WEIGHTS_0' in at else None)
    return out

DIRS = [('+x', (1, 0, 0)), ('-x', (-1, 0, 0)), ('+z', (0, 0, 1)), ('-z', (0, 0, -1))]

def inside_vote(mesh, P):
    votes = np.zeros(len(P), dtype=np.int32)
    for _, dv in DIRS:
        D = np.tile(np.array(dv, dtype=float), (len(P), 1))
        loc, idx_ray, idx_tri = mesh.ray.intersects_location(P, D, multiple_hits=True)
        cnts = np.bincount(idx_ray, minlength=len(P)) if len(idx_ray) else np.zeros(len(P), int)
        votes += (cnts % 2 == 1)
    # votes >= 3 -> inside, <= 1 -> outside, 2 -> disputed
    return votes

def report(name, P, votes, dist, col=None):
    inside = votes >= 3; outside = votes <= 1; disp = votes == 2
    print('\n== %s  verts %d' % (name, len(P)))
    print('  inside %d (%.1f%%)   OUTSIDE %d (%.1f%%)   disputed %d' % (inside.sum(), 100 * inside.mean(), outside.sum(), 100 * outside.mean(), disp.sum()))
    outd = np.where(outside, dist, 0.0)
    for thr in (0.0005, 0.002, 0.005, 0.01, 0.02):
        print('    outside > %4.1f mm: %5d' % (thr * 1000, (outd > thr).sum()))
    print('  max outside: %.1f mm   median outside dist: %.1f mm' % (1000 * outd.max(), 1000 * np.median(dist[outside]) if outside.any() else 0))
    idx = np.where(outd > 0.002)[0]
    if len(idx):
        yy = P[idx, 1]
        for lo, hi, lbl in [(0, 0.12, 'feet'), (0.12, 0.5, 'shins'), (0.5, 0.85, 'thighs'), (0.85, 1.15, 'hips/hands'), (1.15, 1.48, 'torso/arms'), (1.48, 1.60, 'neck/jaw'), (1.60, 1.80, 'head')]:
            c = int(((yy >= lo) & (yy < hi)).sum())
            if c: print('    %-12s %5d verts outside > 2 mm' % (lbl, c))
        for i in idx[np.argsort(-outd[idx])[:10]]:
            print('    worst vert %5d  pos (%+.3f, %.3f, %+.3f)  outside %.1f mm  col %s' % (i, P[i, 0], P[i, 1], P[i, 2], 1000 * outd[i], (col[i][:3] * 255).round().astype(int) if col is not None else '-'))
    return inside, outside, disp

if __name__ == '__main__':
    t0 = time.time()
    skin = load_glb('npc_skin_solid.glb')['NPC_Skin']
    org = load_glb('npc_organs_v3.glb')
    mesh = trimesh.Trimesh(vertices=skin['pos'], faces=skin['idx'], process=False)
    e = mesh.edges_sorted; ue, cnt = np.unique(e, axis=0, return_counts=True)
    print('skin verts %d tris %d  open edges %d  non-manifold edges %d' % (len(skin['pos']), len(skin['idx']), int((cnt == 1).sum()), int((cnt > 2).sum())))
    for name, m in [('muscles/NPC_Under', org['NPC_Body']), ('organs+skeleton/NPC_Organs', org['NPC_Organs']), ('fascia/NPC_Fascia', org['NPC_Fascia'])]:
        P = m['pos']; v = inside_vote(mesh, P)
        _, dist, _ = trimesh.proximity.closest_point(mesh, P)
        report(name, P, v, dist, m['col'])
        print('  (%.1fs)' % (time.time() - t0))
