"""v16 inner layers — pose-aware poke-through fix.

In the raised-arm / guard poses the old ecorche muscles poked through the new skin at the
armpits / shoulders, and the old long-hand inner parts poked through the new school hands.
  - hand zone inner verts (|x| > 0.19, y < 0.975): collapse into a tiny hidden blob inside the
    palm of the new hand
  - verts that escape the skin in pose 0 / 1 / 2 (linear blend skinning, same skeleton): push
    inward along the rest-skin normal (+ halo smoothing), 5 rounds
Writes work/out/npc_anatomy_v16b.glb, work/out/npc_organs_v5b.glb, work/out/npc_organs_v5b.json.
Run: PYTHONPATH=/tmp/pylibs python3 -u work/v16_poke_fix.py
"""
import json, sys, time
import numpy as np
import trimesh
sys.path.insert(0, '/workspace/chats/49df1dafeb22a3c0c322fc66/the-cell/work')
import v16_inner as vi
import pose_check as pc

A = vi.A; OUT = vi.OUT
POSES = dict(pc.POSES)
POSES[2] = {'LeftUpperArm': ('z', -35), 'RightUpperArm': ('z', 35), 'LeftLowerArm': ('x', -70), 'RightLowerArm': ('x', -70)}
HAND_ANCHOR = {1: np.array([0.243, 0.922, 0.036]), -1: np.array([-0.243, 0.922, 0.036])}


def log(*a):
    print(*a, flush=True)


t0 = time.time()
skin = vi.load_glb(A + 'npc_skin_solid.glb')['NPC_Skin']
Vw_rest, inv_s, Fw = vi.weld(skin['pos'], skin['idx'])
skmesh_rest = trimesh.Trimesh(Vw_rest, Fw, process=False)
IBM = pc.load_ibm(A)
REST = {b: np.linalg.inv(IBM[b]) for b in pc.BONES}
sk_mesh_pose = {}
sk_pos_pose = {}
for pid in (0, 1, 2):
    G = pc.fk(POSES[pid], REST)
    skP = pc.lbs(skin['pos'], skin['joints'], skin['weights'], G, IBM, 'skin')
    cnt = np.bincount(inv_s, minlength=len(Vw_rest))
    VwP = np.zeros((len(Vw_rest), 3)); np.add.at(VwP, inv_s, skP); VwP /= cnt[:, None]
    sk_mesh_pose[pid] = trimesh.Trimesh(vertices=VwP, faces=Fw, process=False)
    sk_pos_pose[pid] = skP
log('skin posed for 3 test poses (%.1fs)' % (time.time() - t0))

layers = {}
for name, glb, meshname in [('muscles', 'npc_anatomy_quest_full.glb', 'NPC_Body'),
                            ('organs', 'npc_organs_v5.glb', 'NPC_Organs'),
                            ('fascia', 'npc_organs_v5.glb', 'NPC_Fascia')]:
    m = vi.load_glb(A + glb)[meshname]
    P = m['pos'].copy(); J = m['joints']; W = m['weights']
    # 1) collapse the hand-zone inner verts into the palm blob
    hz = (np.abs(P[:, 0]) > 0.19) & (P[:, 1] < 0.975)
    rng = np.random.default_rng(7)
    for sgn in (1, -1):
        sel = np.where(hz & (np.sign(P[:, 0]) == sgn))[0]
        if len(sel):
            P[sel] = HAND_ANCHOR[sgn][None, :] + rng.uniform(-0.0012, 0.0012, (len(sel), 3))
    log('[%s] hand-zone verts collapsed: %d' % (name, int(hz.sum())))
    layers[name] = dict(P=P, P0=m['pos'].copy(), J=J, W=W, idx=m['idx'], glb=glb, meshname=meshname, hz=hz, nrm=m['nrm'])


def pose_out(L, pid, G):
    P = L['P']
    posed = pc.lbs(P, L['J'], L['W'], G, IBM, 'x')
    out = vi.escapes(sk_mesh_pose[pid], posed, vi.DIRS6)
    return out & ~L['hz']


def rest_out(L):
    out = vi.escapes(skmesh_rest, L['P'], vi.DIRS6)
    return out & ~L['hz']


G_ALL = {pid: pc.fk(POSES[pid], REST) for pid in (0, 1, 2)}
for name, L in layers.items():
    o0 = pose_out(L, 0, G_ALL[0]); o1 = pose_out(L, 1, G_ALL[1]); o2 = pose_out(L, 2, G_ALL[2]); orr = rest_out(L)
    log('[%s] baseline outside (rest %d, pose0 %d, pose1 %d, pose2 %d) of %d  (%.1fs)' % (name, orr.sum(), o0.sum(), o1.sum(), o2.sum(), len(L['P']), time.time() - t0))

# 2) iterative push-in on the muscles (main poker), then one pass for organs / fascia
def push_in(name, L, iters):
    m = L['idx']
    Vw, inv_w, Fw = vi.weld(L['P'], m)
    n = len(Vw)
    rows = np.concatenate([Fw[:, 0], Fw[:, 1], Fw[:, 2], Fw[:, 1], Fw[:, 2], Fw[:, 0]])
    cols = np.concatenate([Fw[:, 1], Fw[:, 2], Fw[:, 0], Fw[:, 0], Fw[:, 1], Fw[:, 2]])
    import scipy.sparse as sp
    S = sp.coo_matrix((np.ones(len(rows)), (rows, cols)), shape=(n, n)).tocsr(); S.data[:] = 1.0
    deg = np.asarray(S.sum(1)).ravel(); deg[deg == 0] = 1
    S = sp.diags(1.0 / deg) @ S
    TARGET = 0.0065
    for rnd in range(1, iters + 1):
        outs = [pose_out(L, pid, G_ALL[pid]) for pid in (0, 1, 2)] + [rest_out(L)]
        bad = np.zeros(len(L['P']), bool)
        for o in outs:
            bad |= o
        nbad = int(bad.sum())
        log('[%s] round %d: outside rest %d pose0 %d pose1 %d pose2 %d' % (name, rnd, outs[3].sum(), outs[0].sum(), outs[1].sum(), outs[2].sum()))
        if nbad == 0:
            break
        bad_w = np.zeros(n, bool); bad_w[inv_w[bad]] = True
        c, nr, dist, tri, b, F = vi.closest_with_normal(skmesh_rest, Vw)
        Pw = Vw.copy()
        # inside depth along the normal (dist is unsigned)
        depth = ((Pw - c) * nr).sum(1)                     # > 0: outside the skin
        need = np.clip(TARGET - depth[bad_w], 0.0015, 0.03)  # push enough to reach the target depth
        corr = np.zeros((n, 3)); corr[bad_w] = -need[:, None] * nr[bad_w]
        halo = S @ corr
        corr2 = corr + 0.35 * halo
        corr2[bad_w] = corr[bad_w] + 0.15 * halo[bad_w]
        L['P'] = L['P'] + corr2[inv_w]
    return nbad


push_in('muscles', layers['muscles'], 5)
push_in('organs', layers['organs'], 2)
push_in('fascia', layers['fascia'], 2)

# 3) write patched GLBs + JSON
for glb, outname in [('npc_anatomy_quest_full.glb', 'npc_anatomy_v16b.glb'), ('npc_organs_v5.glb', 'npc_organs_v5b.glb')]:
    buf, off, attrs = vi.glb_layout(A + glb)
    for name, L in layers.items():
        if L['glb'] != glb:
            continue
        at = attrs(L['meshname'])
        vi.put(buf, off, at['POSITION'], L['P'].astype(np.float32), '<f4')
        N = vi.vertex_normals(L['P'], L['idx'])
        if np.einsum('ij,ij->i', N, L['nrm']).mean() < 0:
            N = -N
        vi.put(buf, off, at['NORMAL'], N.astype(np.float32), '<f4')
        L['N'] = N
        log('patched %s / %s' % (outname, L['meshname']))
    open(OUT + outname, 'wb').write(buf)
    log('wrote %s (%d bytes, same size: %s)' % (outname, len(buf), len(buf) == len(open(A + glb, 'rb').read())))

oj = json.load(open(A + 'npc_organs.json'))
L = layers['organs']; P0 = L['P0']; P = L['P']; T = L['idx']
lbl = np.fromfile(A + 'npc_organ_tris.bin', dtype='<u2')
order = np.argsort(lbl, kind='stable')
starts = np.searchsorted(lbl[order], np.arange(len(oj['parts']) + 1))
moved = 0
for pid, pt in enumerate(oj['parts']):
    tris = order[starts[pid]:starts[pid + 1]]
    if len(tris) == 0:
        continue
    vs = np.unique(T[tris])
    shift = P[vs].mean(0) - P0[vs].mean(0)
    if float(np.abs(P[vs] - P0[vs]).max()) < 1e-4:
        continue
    moved += 1
    pt['centroid'] = [round(float(a), 4) for a in (np.array(pt['centroid']) + shift)]
    pt['bbox'] = [[round(float(a), 4) for a in (np.array(pt['bbox'][0]) + shift)],
                  [round(float(a), 4) for a in (np.array(pt['bbox'][1]) + shift)]]
json.dump(oj, open(OUT + 'npc_organs_v5b.json', 'w'), separators=(',', ':'))
log('npc_organs_v5b.json: moved parts %d' % moved)
log('DONE %.1fs' % (time.time() - t0))
