"""v15 item 2: reliable 'visible outside the skin' test.

A point is OUTSIDE the man's skin if a straight ray from it to infinity escapes without
hitting the outer skin surface (work/out/outer_mask.npy). Interior points hit the outer skin
surface along every tested direction. Pass 1: 6 axis directions for all points. Pass 2: 8
corner diagonals for points that stayed 'inside' but are within 5 mm of the outer surface.
Writes work/out/inner_check5.npz.
Run:  PYTHONPATH=/tmp/pylibs python3 -u work/inner_check5.py
"""
import sys, time
import numpy as np
import trimesh
sys.path.insert(0, '/workspace/chats/49df1dafeb22a3c0c322fc66/the-cell/work')
from inner_check2 import load_glb, welded_skin

ROOT = '/workspace/chats/49df1dafeb22a3c0c322fc66/the-cell/'

DIRS6 = [(1, 0, 0), (-1, 0, 0), (0, 1, 0), (0, -1, 0), (0, 0, 1), (0, 0, -1)]
DIRS8 = [(a, b, c) for a in (-1, 1) for b in (-1, 1) for c in (-1, 1)]
DIRS8 = [tuple(np.array(d, float) / np.sqrt(3)) for d in DIRS8]

def escapes(outer, P, dirs):
    """True for points whose ray in at least one direction hits nothing."""
    esc = np.zeros(len(P), dtype=bool)
    for dv in dirs:
        idx = np.where(~esc)[0]
        if len(idx) == 0: break
        D = np.tile(np.array(dv, dtype=float), (len(idx), 1))
        loc, ir, it = outer.ray.intersects_location(P[idx], D, multiple_hits=False)
        hit = np.zeros(len(idx), dtype=bool); hit[ir] = True
        esc[idx[~hit]] = True
    return esc

if __name__ == '__main__':
    t0 = time.time()
    skin = load_glb('npc_skin_solid.glb')['NPC_Skin']
    full = load_glb('npc_anatomy_quest_full.glb'); org = load_glb('npc_organs_v3.glb')
    mesh, inv = welded_skin(skin)
    mask = np.load(ROOT + 'work/out/outer_mask.npy')
    outer = trimesh.Trimesh(vertices=mesh.vertices.copy(), faces=mesh.faces[mask], process=False)
    outer.remove_unreferenced_vertices()
    print('outer surface tris %d verts %d' % (len(outer.faces), len(outer.vertices)))
    res = {}
    for name, m in [('muscles', full['NPC_Body']), ('organs', org['NPC_Organs']), ('fascia', org['NPC_Fascia'])]:
        P = m['pos']
        out = escapes(outer, P, DIRS6)
        c, dist, tri = trimesh.proximity.closest_point(outer, P)
        # pass 2: near-boundary points still marked inside -> check diagonals too
        near = np.where((~out) & (dist < 0.006))[0]
        if len(near):
            e8 = escapes(outer, P[near], DIRS8)
            out[near[e8]] = True
        res[name + '_out'] = out; res[name + '_dist'] = dist.astype(np.float32)
        outd = np.where(out, dist, 0.0)
        print('\n== %-8s verts %6d  OUTSIDE (ray escapes to infinity): %5d (%.1f%%)  max out %.1f mm  median %.1f mm  (%.1fs)' % (
            name, len(P), out.sum(), 100 * out.mean(), 1000 * outd.max(), 1000 * np.median(dist[out]) if out.any() else 0, time.time() - t0))
        for thr in (0.001, 0.003, 0.006, 0.01, 0.02, 0.03):
            print('     > %4.1f mm: %5d' % (thr * 1000, (outd > thr).sum()))
        idx = np.where(outd > 0.001)[0]
        if len(idx):
            yy = P[idx, 1]; h, e = np.histogram(yy, bins=[0, 0.12, 0.3, 0.5, 0.75, 0.9, 1.0, 1.15, 1.3, 1.45, 1.55, 1.62, 1.8])
            print('     y-bands:', ' '.join('%.2f:%d' % (e[i], int(h[i])) for i in range(len(h))))
            for i in idx[np.argsort(-outd[idx])[:6]]:
                print('     worst vert %5d pos (%+.3f, %.3f, %+.3f)  out %.1f mm' % (i, P[i, 0], P[i, 1], P[i, 2], 1000 * outd[i]))
    np.savez(ROOT + 'work/out/inner_check5.npz', **res)
    print('\nsaved (%.1fs)' % (time.time() - t0))
