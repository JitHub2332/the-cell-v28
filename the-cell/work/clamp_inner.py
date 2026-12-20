"""v15 item 2 — phase A: clamp one inner layer so no vertex can be seen outside the skin.

Usage: PYTHONPATH=/tmp/pylibs python3 -u work/clamp_inner.py <muscles|organs|fascia>
Writes work/out/clamp_<layer>.npz: pos_new (N,3), outside_before, outside_after.
"""
import sys, time
import numpy as np
from scipy import sparse
sys.path.insert(0, '/workspace/chats/49df1dafeb22a3c0c322fc66/the-cell/work')
from inner_common import load_glb, weld, skin_data, escapes, closest_with_normal, DIRS6, DIRS8, ROOT

MARGIN = 0.0045      # put outside verts this far under the outer skin surface

def layer_mesh(name):
    full = load_glb('npc_anatomy_quest_full.glb'); org = load_glb('npc_organs_v3.glb')
    return {'muscles': full['NPC_Body'], 'organs': org['NPC_Organs'], 'fascia': org['NPC_Fascia']}[name]

def build_adjacency(Vw, Fw):
    n = len(Vw)
    rows = np.concatenate([Fw[:, 0], Fw[:, 1], Fw[:, 2], Fw[:, 1], Fw[:, 2], Fw[:, 0]])
    cols = np.concatenate([Fw[:, 1], Fw[:, 2], Fw[:, 0], Fw[:, 0], Fw[:, 1], Fw[:, 2]])
    A = sparse.coo_matrix((np.ones(len(rows)), (rows, cols)), shape=(n, n)).tocsr()
    A.data[:] = 1.0
    deg = np.asarray(A.sum(1)).ravel(); deg[deg == 0] = 1
    return sparse.diags(1.0 / deg) @ A

def smooth(D, S, iters):
    for _ in range(iters):
        D = 0.5 * D + 0.5 * (S @ D)
    return D

if __name__ == '__main__':
    name = sys.argv[1]
    t0 = time.time()
    m = layer_mesh(name)
    P0 = m['pos']; idx = m['idx']
    Vw0, inv, first, Fw = weld(P0, idx)
    S = build_adjacency(Vw0, Fw)
    skin, mesh, outer = skin_data()
    print('[%s] verts %d welded %d tris %d (%.1fs)' % (name, len(P0), len(Vw0), len(idx), time.time() - t0))

    def full_test(P):
        """outside = a ray to infinity escapes along any of the 6 axis directions."""
        return escapes(mesh, P, DIRS6)

    out = full_test(P0)
    outside_before = out.copy()
    print('[%s] round 0: outside %d (%.1f%%)  (%.1fs)' % (name, out.sum(), 100 * out.mean(), time.time() - t0))
    D = np.zeros((len(Vw0), 3))
    for rnd in range(1, 7):
        out_w = np.zeros(len(Vw0), bool); out_w[inv[out]] = True
        if not out_w.any(): break
        Pw = Vw0 + D
        c, n, dist, tri, b, F = closest_with_normal(outer, Pw)
        # push each outside vertex just under the outer skin surface by its own protrusion depth
        # (capped at MARGIN, at least 1.0 mm)
        depth = np.clip(dist[out_w], 0.001, MARGIN)
        newp = c[out_w] - depth[:, None] * n[out_w]
        # light smoothing of the correction over outside verts and their direct neighbours so the
        # dent does not crease; neighbours only get a fraction (0.35) of the average correction
        corr = np.zeros((len(Vw0), 3)); corr[out_w] = newp - Pw[out_w]
        halo = S @ corr
        if rnd <= 4:
            corr2 = corr + 0.35 * halo
            corr2[out_w] = corr[out_w] + 0.15 * halo[out_w]
        else:
            corr2 = corr          # last rounds: plain projection, no halo
        D = D + corr2
        P = P0 + D[inv]
        out = full_test(P)
        print('[%s] round %d: outside now %d (max move %.1f mm)  (%.1fs)' % (name, rnd, out.sum(), 1000 * np.abs(D).max(), time.time() - t0))
    P = P0 + D[inv]
    # flipped triangles check (winding / normal flip after the moves)
    def fnorm(Q, F):
        e1 = Q[F[:, 1]] - Q[F[:, 0]]; e2 = Q[F[:, 2]] - Q[F[:, 0]]
        return np.cross(e1, e2)
    n0 = fnorm(Vw0, Fw); n1 = fnorm(Vw0 + D, Fw)
    flip = (np.einsum('ij,ij->i', n0, n1) < 0).sum()
    print('[%s] DONE: outside %d -> %d ; moved verts %d ; max move %.1f mm ; flipped tris %d  (%.1fs)' % (
        name, outside_before.sum(), out.sum(), (np.abs(D).max(1) > 0.0002).sum(), 1000 * np.abs(D).max(), flip, time.time() - t0))
    np.savez(ROOT + 'work/out/clamp_%s.npz' % name, pos_new=P.astype(np.float32), outside_before=outside_before, outside_after=out)
