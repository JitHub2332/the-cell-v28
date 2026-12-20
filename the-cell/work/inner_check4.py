"""v15 item 2: classify inner-layer vertices against the skin's outer visible surface
(work/out/outer_mask.npy from outer_scan.py) and report + render.

Writes work/out/inner_check4.npz (per layer: outside mask, distance, closest point, normal, signed).
Run:  PYTHONPATH=/tmp/pylibs python3 -u work/inner_check4.py
"""
import sys, time
import numpy as np
import trimesh
sys.path.insert(0, '/workspace/chats/49df1dafeb22a3c0c322fc66/the-cell/work')
from inner_check2 import load_glb, welded_skin

ROOT = '/workspace/chats/49df1dafeb22a3c0c322fc66/the-cell/'

def classify_outer(outer, P):
    vn = np.array(outer.vertex_normals, dtype=np.float64)
    c, dist, tri = trimesh.proximity.closest_point(outer, P)
    F = outer.faces[tri]
    n = vn[F].mean(1); n /= (np.linalg.norm(n, axis=1, keepdims=True) + 1e-12)
    s = np.einsum('ij,ij->i', P - c, n)          # + = on the outward side (outside), - = inside
    return c, dist, n, s

if __name__ == '__main__':
    t0 = time.time()
    skin = load_glb('npc_skin_solid.glb')['NPC_Skin']
    full = load_glb('npc_anatomy_quest_full.glb'); org = load_glb('npc_organs_v3.glb')
    mesh, inv = welded_skin(skin)
    mask = np.load(ROOT + 'work/out/outer_mask.npy')
    outer = trimesh.Trimesh(vertices=mesh.vertices.copy(), faces=mesh.faces[mask], process=False)
    outer.remove_unreferenced_vertices()
    print('outer surface: tris %d verts %d (%.1fs)' % (len(outer.faces), len(outer.vertices), time.time() - t0))
    res = {}
    for name, m in [('muscles', full['NPC_Body']), ('organs', org['NPC_Organs']), ('fascia', org['NPC_Fascia'])]:
        P = m['pos']; c, dist, n, s = classify_outer(outer, P)
        outside = s > 0.0005
        outd = np.where(s > 0.0005, dist, 0.0)
        res[name + '_s'] = s.astype(np.float32); res[name + '_dist'] = dist.astype(np.float32); res[name + '_c'] = c.astype(np.float32); res[name + '_n'] = n.astype(np.float32)
        print('\n== %-8s verts %6d  OUTSIDE the outer skin surface >0.5mm: %5d (%.1f%%)' % (name, len(P), outside.sum(), 100 * outside.mean()))
        for thr in (0.001, 0.003, 0.006, 0.01, 0.02, 0.03):
            print('     > %4.1f mm: %5d' % (thr * 1000, (outd > thr).sum()))
        print('     max out %.1f mm  median out %.1f mm  (%.1fs)' % (1000 * outd.max(), 1000 * np.median(dist[outside]) if outside.any() else 0, time.time() - t0))
        idx = np.where(outd > 0.002)[0]
        if len(idx):
            yy = P[idx, 1]; h, e = np.histogram(yy, bins=[0, 0.12, 0.3, 0.5, 0.75, 0.9, 1.0, 1.15, 1.3, 1.45, 1.55, 1.62, 1.8])
            print('     y-bands:', ' '.join('%.2f:%d' % (e[i], int(h[i])) for i in range(len(h))))
            for i in idx[np.argsort(-outd[idx])[:6]]:
                print('     worst vert %5d pos (%+.3f, %.3f, %+.3f)  out %.1f mm' % (i, P[i, 0], P[i, 1], P[i, 2], 1000 * outd[i]))
    np.savez(ROOT + 'work/out/inner_check4.npz', **res)
    print('\nsaved (%.1fs)' % (time.time() - t0))
