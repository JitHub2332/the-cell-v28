"""v15 item 2 — phase B: weights in unison with the skin + normals + patched GLBs.

- Transfer skin weights to every inner-layer vertex (closest point on the skin surface,
  barycentric blend of the 3 skin vertices) so muscles, organs and fascia deform exactly with
  the skin (same 15-bone skeleton, same blend field).
- Recompute vertex normals after the clamp.
- Write work/out/npc_anatomy_quest_full_v15.glb (muscles) and work/out/npc_organs_v4.glb
  (organs + fascia) by patching the binary buffers in place (same layout, same file size),
  plus work/out/npc_organs_v4.json (moved centroids / bboxes).
Run:  PYTHONPATH=/tmp/pylibs python3 -u work/patch_inner.py
"""
import json, struct, sys, time, shutil
import numpy as np
sys.path.insert(0, '/workspace/chats/49df1dafeb22a3c0c322fc66/the-cell/work')
from inner_common import load_glb, weld, skin_data, closest_with_normal, bary, dense_weights, ROOT, A

OUT = ROOT + 'work/out/'

def top4(W):
    """dense (N,15) -> joints (N,4) uint8, weights (N,4) float32, descending, normalised."""
    idx = np.argsort(-W, axis=1)[:, :4]
    w = np.take_along_axis(W, idx, axis=1)
    w = np.clip(w, 0, None)
    s = w.sum(1, keepdims=True); s[s < 1e-12] = 1.0
    w = w / s
    return idx.astype(np.uint8), w.astype(np.float32)

def vertex_normals(P, idx):
    """Area-weighted smooth normals by welded position (seam-safe)."""
    Vw, inv, first, Fw = weld(P, idx)
    e1 = Vw[Fw[:, 1]] - Vw[Fw[:, 0]]; e2 = Vw[Fw[:, 2]] - Vw[Fw[:, 0]]
    fn = np.cross(e1, e2)
    Nw = np.zeros_like(Vw)
    for k in range(3):
        np.add.at(Nw, Fw[:, k], fn)
    ln = np.linalg.norm(Nw, axis=1, keepdims=True); ln[ln < 1e-12] = 1.0
    Nw /= ln
    return Nw[inv]

def glb_layout(fn):
    d = open(A + fn, 'rb').read()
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
    skin = load_glb('npc_skin_solid.glb')['NPC_Skin']
    skin_full, skmesh, outer = skin_data()
    Ws = dense_weights(skin['weights'], skin['joints'])
    # welded skin weights (average across seam duplicates)
    Vw, inv, first, Fw = weld(skin['pos'], skin['idx'])
    Wsw = np.zeros((len(Vw), 15)); cntw = np.zeros(len(Vw))
    np.add.at(Wsw, inv, Ws); np.add.at(cntw, inv, 1.0); Wsw /= cntw[:, None]
    print('skin loaded: %d verts, welded %d  (%.1fs)' % (len(skin['pos']), len(Vw), time.time() - t0))

    layers = {}
    for name, glb, meshname in [('muscles', 'npc_anatomy_quest_full.glb', 'NPC_Body'),
                                ('organs', 'npc_organs_v3.glb', 'NPC_Organs'),
                                ('fascia', 'npc_organs_v3.glb', 'NPC_Fascia')]:
        m = load_glb(glb)[meshname]
        z = np.load(OUT + 'clamp_%s.npz' % name)
        P0 = m['pos']; P = z['pos_new'].astype(np.float64); idx = m['idx']
        # --- weights from the skin surface
        c, n, dist, tri, b, F = closest_with_normal(skmesh, P)
        Wnew = b[:, 0:1] * Wsw[F[:, 0]] + b[:, 1:2] * Wsw[F[:, 1]] + b[:, 2:3] * Wsw[F[:, 2]]
        Wnew /= np.maximum(Wnew.sum(1, keepdims=True), 1e-12)
        Wold = dense_weights(m['weights'], m['joints'])
        diff = np.abs(Wnew - Wold).sum(1) / 2
        jn, wt = top4(Wnew)
        # --- normals
        N = vertex_normals(P, idx)
        N0 = m['nrm']
        if np.einsum('ij,ij->i', N, N0).mean() < 0: N = -N
        layers[name] = dict(P0=P0, P=P, idx=idx, jn=jn, wt=wt, N=N, glb=glb, meshname=meshname, dist=dist)
        print('%-8s weights diff vs old: mean %.3f p95 %.3f max %.3f (>0.25: %.1f%%)  move: mean %.1f mm max %.1f mm  (%.1fs)' % (
            name, diff.mean(), np.percentile(diff, 95), diff.max(), 100 * (diff > 0.25).mean(), 1000 * np.abs(P - P0).mean(), 1000 * np.abs(P - P0).max(), time.time() - t0))

    # ---------- write patched GLBs
    for glb, outname in [('npc_anatomy_quest_full.glb', 'npc_anatomy_quest_full_v15.glb'), ('npc_organs_v3.glb', 'npc_organs_v4.glb')]:
        buf, off, attrs = glb_layout(glb)
        for name, L in layers.items():
            if L['glb'] != glb: continue
            at = attrs(L['meshname'])
            put(buf, off, at['POSITION'], L['P'].astype(np.float32), '<f4')
            put(buf, off, at['NORMAL'], L['N'].astype(np.float32), '<f4')
            put(buf, off, at['JOINTS_0'], L['jn'], 'u1')
            put(buf, off, at['WEIGHTS_0'], L['wt'], '<f4')
            print('patched %s / %s' % (outname, L['meshname']))
        open(OUT + outname, 'wb').write(buf)
        print('wrote %s (%d bytes, same size as source: %s)' % (outname, len(buf), len(buf) == len(open(A + glb, 'rb').read())))

    # ---------- npc_organs.json: shift centroids / bbox of moved parts by the part's mean-vertex shift
    oj = json.load(open(A + 'npc_organs.json'))
    L = layers['organs']; P0 = L['P0']; P = L['P']; T = L['idx']
    lbl = np.fromfile(A + 'npc_organ_tris.bin', dtype='<u2')
    order = np.argsort(lbl, kind='stable')
    starts = np.searchsorted(lbl[order], np.arange(len(oj['parts']) + 1))
    moved_parts = 0; max_shift = 0.0
    for pid, pt in enumerate(oj['parts']):
        tris = order[starts[pid]:starts[pid + 1]]
        if len(tris) == 0: continue
        vs = np.unique(T[tris])
        shift = P[vs].mean(0) - P0[vs].mean(0)
        ms = float(np.abs(P[vs] - P0[vs]).max())
        if ms < 1e-4: continue
        moved_parts += 1; max_shift = max(max_shift, ms)
        pt['centroid'] = [round(float(a), 4) for a in (np.array(pt['centroid']) + shift)]
        pt['bbox'] = [[round(float(a), 4) for a in (np.array(pt['bbox'][0]) + shift)],
                      [round(float(a), 4) for a in (np.array(pt['bbox'][1]) + shift)]]
    json.dump(oj, open(OUT + 'npc_organs_v4.json', 'w'), separators=(',', ':'))
    print('npc_organs_v4.json: moved parts %d / %d, max part shift %.1f mm' % (moved_parts, len(oj['parts']), 1000 * max_shift))
    print('DONE %.1fs' % (time.time() - t0))
