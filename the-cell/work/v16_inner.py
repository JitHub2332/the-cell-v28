"""v16 inner layers: move the Head-weighted verts with the head shift, clamp every layer under
the new v16 skin, re-weight from the skin surface, recompute normals, patch the GLBs + JSON.

Sources (current v15 assets): npc_anatomy_quest_full.glb (NPC_Body), npc_organs_v4.glb
(NPC_Organs, NPC_Fascia). Writes work/out/npc_anatomy_quest_full_v16.glb, work/out/npc_organs_v5.glb,
work/out/npc_organs_v5.json, work/out/clamp16_<layer>.npz.
Run: PYTHONPATH=/tmp/pylibs python3 -u work/v16_inner.py
"""
import json, struct, sys, time
import numpy as np
import trimesh
import scipy.sparse as sp

ROOT = '/workspace/chats/49df1dafeb22a3c0c322fc66/the-cell/'
A = ROOT + 'game/assets/'
OUT = ROOT + 'work/out/'
DIRS6 = [(1, 0, 0), (-1, 0, 0), (0, 1, 0), (0, -1, 0), (0, 0, 1), (0, 0, -1)]
DELTA = np.array([0.0, -0.012, -0.018])
MARGIN = 0.0045


def log(*a):
    print(*a, flush=True)


def load_glb(path):
    d = open(path, 'rb').read()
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
                              joints=acc(at['JOINTS_0']).astype(np.int64) if 'JOINTS_0' in at else None,
                              weights=acc(at['WEIGHTS_0']).astype(np.float64) if 'WEIGHTS_0' in at else None)
    return out


def weld(P, idx, tol=1e-5):
    key = np.round(P / tol).astype(np.int64)
    uniq, inv = np.unique(key, axis=0, return_inverse=True)
    inv = np.asarray(inv).reshape(-1)
    Fw = inv[idx]
    good = (Fw[:, 0] != Fw[:, 1]) & (Fw[:, 1] != Fw[:, 2]) & (Fw[:, 0] != Fw[:, 2])
    return uniq * tol, inv, Fw[good]


def bary(c, a, b, d):
    v0 = b - a; v1 = d - a; v2 = c - a
    d00 = np.einsum('ij,ij->i', v0, v0); d01 = np.einsum('ij,ij->i', v0, v1); d11 = np.einsum('ij,ij->i', v1, v1)
    d20 = np.einsum('ij,ij->i', v2, v0); d21 = np.einsum('ij,ij->i', v2, v1)
    den = d00 * d11 - d01 * d01 + 1e-30
    v = (d11 * d20 - d01 * d21) / den
    w = (d00 * d21 - d01 * d20) / den
    return np.stack([1.0 - v - w, v, w], axis=1)


def dense_weights(w, j, nj=15):
    D = np.zeros((len(w), nj), dtype=np.float64)
    for k in range(w.shape[1]):
        np.add.at(D, (np.arange(len(w)), j[:, k]), w[:, k])
    return D


def closest_with_normal(mesh, P):
    VN = np.array(mesh.vertex_normals, dtype=np.float64)
    c, dist, tri = trimesh.proximity.closest_point(mesh, P)
    F = mesh.faces[tri]; V = mesh.vertices
    b = bary(c, V[F[:, 0]], V[F[:, 1]], V[F[:, 2]])
    n = b[:, 0:1] * VN[F[:, 0]] + b[:, 1:2] * VN[F[:, 1]] + b[:, 2:3] * VN[F[:, 2]]
    n /= (np.linalg.norm(n, axis=1, keepdims=True) + 1e-12)
    return c, n, dist, tri, b, F


def escapes(mesh, P, dirs):
    P = np.asarray(P, dtype=np.float64)
    esc = np.zeros(len(P), dtype=bool)
    for dv in dirs:
        idx = np.where(~esc)[0]
        if len(idx) == 0:
            break
        D = np.tile(np.array(dv, dtype=float), (len(idx), 1))
        loc, ir, it = mesh.ray.intersects_location(P[idx], D, multiple_hits=False)
        hit = np.zeros(len(idx), dtype=bool); hit[ir] = True
        esc[idx[~hit]] = True
    return esc


def top4(W):
    idx = np.argsort(-W, axis=1)[:, :4]
    w = np.take_along_axis(W, idx, axis=1)
    w = np.clip(w, 0, None)
    s = w.sum(1, keepdims=True); s[s < 1e-12] = 1.0
    return idx.astype(np.uint8), (w / s).astype(np.float32)


def vertex_normals(P, idx):
    Vw, inv, Fw = weld(P, idx)
    fn = np.cross(Vw[Fw[:, 1]] - Vw[Fw[:, 0]], Vw[Fw[:, 2]] - Vw[Fw[:, 0]])
    Nw = np.zeros_like(Vw)
    for k in range(3):
        np.add.at(Nw, Fw[:, k], fn)
    ln = np.linalg.norm(Nw, axis=1, keepdims=True); ln[ln < 1e-12] = 1.0
    Nw /= ln
    return Nw[inv]


def glb_layout(path):
    d = open(path, 'rb').read()
    n = struct.unpack('<I', d[12:16])[0]
    j = json.loads(d[20:20 + n]); bo = 20 + n + 8

    def off(ai):
        a = j['accessors'][ai]; bv = j['bufferViews'][a['bufferView']]
        return bo + bv.get('byteOffset', 0) + a.get('byteOffset', 0), a

    def mesh_attrs(name):
        for m in j['meshes']:
            if m['name'] == name:
                return m['primitives'][0]['attributes']
        raise KeyError(name)
    return bytearray(d), off, mesh_attrs


def put(buf, off_fn, acc_i, arr, dtype):
    o, a = off_fn(acc_i)
    raw = np.ascontiguousarray(arr, dtype=dtype).tobytes()
    assert len(raw) == (a['count'] * {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4}[a['type']] * np.dtype(dtype).itemsize), (len(raw), a)
    buf[o:o + len(raw)] = raw


if __name__ == '__main__':
    t0 = time.time()
    # new skin
    skin = load_glb(A + 'npc_skin_solid.glb')['NPC_Skin']
    Vw, inv, Fw = weld(skin['pos'], skin['idx'])
    skmesh = trimesh.Trimesh(Vw, Fw, process=False)
    Ws = dense_weights(skin['weights'], skin['joints'])
    Wsw = np.zeros((len(Vw), 15)); cntw = np.zeros(len(Vw))
    np.add.at(Wsw, inv, Ws); np.add.at(cntw, inv, 1.0); Wsw /= cntw[:, None]
    log('skin: %d verts welded %d tris %d (%.1fs)' % (len(skin['pos']), len(Vw), len(Fw), time.time() - t0))

    layers = {}
    for name, glb, meshname in [('muscles', 'npc_anatomy_quest_full.glb', 'NPC_Body'),
                                ('organs', 'npc_organs_v4.glb', 'NPC_Organs'),
                                ('fascia', 'npc_organs_v4.glb', 'NPC_Fascia')]:
        m = load_glb(A + glb)[meshname]
        P0 = m['pos']; idx = m['idx']
        Wold = dense_weights(m['weights'], m['joints'])
        # 1) warp the Head-weighted verts with the head shift
        Pw = P0 + Wold[:, 2:3] * DELTA[None, :]
        Vw0, inv_w, Fw0 = weld(Pw, idx)
        n = len(Vw0)
        rows = np.concatenate([Fw0[:, 0], Fw0[:, 1], Fw0[:, 2], Fw0[:, 1], Fw0[:, 2], Fw0[:, 0]])
        cols = np.concatenate([Fw0[:, 1], Fw0[:, 2], Fw0[:, 0], Fw0[:, 0], Fw0[:, 1], Fw0[:, 2]])
        S = sp.coo_matrix((np.ones(len(rows)), (rows, cols)), shape=(n, n)).tocsr(); S.data[:] = 1.0
        deg = np.asarray(S.sum(1)).ravel(); deg[deg == 0] = 1
        S = sp.diags(1.0 / deg) @ S
        out = escapes(skmesh, Pw, DIRS6)
        outside_before = out.copy()
        log('[%s] warped (%d verts moved, max %.1f mm); round 0 outside %d (%.1f%%)' % (
            name, int((np.abs(Wold[:, 2]) > 1e-4).sum()), 1000 * np.abs(Pw - P0).max(), out.sum(), 100 * out.mean()))
        D = np.zeros((n, 3))
        for rnd in range(1, 7):
            out_w = np.zeros(n, bool); out_w[inv_w[out]] = True
            if not out_w.any():
                break
            Pw_cur = Vw0 + D
            c, nrm, dist, tri, b, F = closest_with_normal(skmesh, Pw_cur)
            depth = np.clip(dist[out_w], 0.001, MARGIN)
            newp = c[out_w] - depth[:, None] * nrm[out_w]
            corr = np.zeros((n, 3)); corr[out_w] = newp - Pw_cur[out_w]
            halo = S @ corr
            if rnd <= 4:
                corr2 = corr + 0.35 * halo
                corr2[out_w] = corr[out_w] + 0.15 * halo[out_w]
            else:
                corr2 = corr
            D = D + corr2
            out = escapes(skmesh, Pw + D[inv_w], DIRS6)
            log('[%s] round %d: outside now %d (max move %.1f mm)' % (name, rnd, out.sum(), 1000 * np.abs(D).max()))
        P = Pw + D[inv_w]
        np.savez(OUT + 'clamp16_%s.npz' % name, pos_new=P.astype(np.float32), pos_warp=Pw.astype(np.float32), outside_before=outside_before, outside_after=out)
        # 2) weights from the new skin surface
        c, nrm, dist, tri, b, F = closest_with_normal(skmesh, P)
        Wnew = b[:, 0:1] * Wsw[F[:, 0]] + b[:, 1:2] * Wsw[F[:, 1]] + b[:, 2:3] * Wsw[F[:, 2]]
        Wnew /= np.maximum(Wnew.sum(1, keepdims=True), 1e-12)
        Wref = dense_weights(*(lambda d: (d['weights'], d['joints']))(load_glb(ROOT + 'work/backup_inner_v15/npc_organs_v4.glb' if name != 'muscles' else ROOT + 'work/backup_inner_v15/npc_anatomy_quest_full.glb')[meshname]))
        diff = np.abs(Wnew - Wref).sum(1) / 2
        jn, wt = top4(Wnew)
        N = vertex_normals(P, idx)
        if np.einsum('ij,ij->i', N, m['nrm']).mean() < 0:
            N = -N
        layers[name] = dict(P0=P0, P=P, idx=idx, jn=jn, wt=wt, N=N, glb=glb, meshname=meshname)
        log('%-8s ok: outside %d -> %d ; moved %.1f mm mean / %.1f mm max ; weights diff vs v15: mean %.3f p95 %.3f (>0.25: %.1f%%) ; dist to skin median %.0f mm (%.1fs)' % (
            name, outside_before.sum(), out.sum(), 1000 * np.abs(P - P0).mean(), 1000 * np.abs(P - P0).max(),
            diff.mean(), np.percentile(diff, 95), 100 * (diff > 0.25).mean(), 1000 * np.median(dist), time.time() - t0))

    # ---------- write patched GLBs (same layout / size as the current assets)
    for glb, outname in [('npc_anatomy_quest_full.glb', 'npc_anatomy_quest_full_v16.glb'), ('npc_organs_v4.glb', 'npc_organs_v5.glb')]:
        buf, off, attrs = glb_layout(A + glb)
        for name, L in layers.items():
            if L['glb'] != glb:
                continue
            at = attrs(L['meshname'])
            put(buf, off, at['POSITION'], L['P'].astype(np.float32), '<f4')
            put(buf, off, at['NORMAL'], L['N'].astype(np.float32), '<f4')
            put(buf, off, at['JOINTS_0'], L['jn'], 'u1')
            put(buf, off, at['WEIGHTS_0'], L['wt'], '<f4')
            log('patched %s / %s' % (outname, L['meshname']))
        open(OUT + outname, 'wb').write(buf)
        log('wrote %s (%d bytes, same size as source: %s)' % (outname, len(buf), len(buf) == len(open(A + glb, 'rb').read())))

    # ---------- npc_organs.json (v15 json in game/assets as base; shift by the part's mean-vertex shift)
    oj = json.load(open(A + 'npc_organs.json'))
    L = layers['organs']; P0 = L['P0']; P = L['P']; T = L['idx']
    lbl = np.fromfile(A + 'npc_organ_tris.bin', dtype='<u2')
    order = np.argsort(lbl, kind='stable')
    starts = np.searchsorted(lbl[order], np.arange(len(oj['parts']) + 1))
    moved_parts = 0; max_shift = 0.0
    for pid, pt in enumerate(oj['parts']):
        tris = order[starts[pid]:starts[pid + 1]]
        if len(tris) == 0:
            continue
        vs = np.unique(T[tris])
        shift = P[vs].mean(0) - P0[vs].mean(0)
        ms = float(np.abs(P[vs] - P0[vs]).max())
        if ms < 1e-4:
            continue
        moved_parts += 1; max_shift = max(max_shift, ms)
        pt['centroid'] = [round(float(a), 4) for a in (np.array(pt['centroid']) + shift)]
        pt['bbox'] = [[round(float(a), 4) for a in (np.array(pt['bbox'][0]) + shift)],
                      [round(float(a), 4) for a in (np.array(pt['bbox'][1]) + shift)]]
    json.dump(oj, open(OUT + 'npc_organs_v5.json', 'w'), separators=(',', ':'))
    log('npc_organs_v5.json: moved parts %d / %d, max part shift %.1f mm' % (moved_parts, len(oj['parts']), 1000 * max_shift))
    log('DONE %.1fs' % (time.time() - t0))
