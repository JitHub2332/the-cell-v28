"""v17 inner layers + organs: fat shell, muscle shell (new hit / 699-label mesh), clamped + reweighted
organs & fascia, new part labels, updated organ metadata, and the two GLBs the runtime loads.

  in : work/out/v17_skin_final.npz, v17_fat.npz, v17_muscle.npz,
       work/backup_v17_pre/assets/npc_organs_v5.glb (organs, fascia, skeleton),
       work/backup_v17_pre/assets/npc_anatomy_quest_full.glb (old NPC_Body labels source),
       work/backup_v17_pre/assets/npc_organs.json  + game/assets/npc_parts.json, npc_part_tris.bin
  out: work/out/npc_organs_v6.glb            (NPC_Fat, NPC_Organs, NPC_Fascia, skeleton)
       work/out/npc_anatomy_quest_full_v17.glb (NPC_Body = muscle shell with region alpha)
       work/out/npc_organs_v6.json, work/out/npc_parts_v17.json, work/out/npc_part_tris_v17.bin
Run: PYTHONPATH=/tmp/pylibs python3 -u work/v17_build_layers.py
"""
import json, os, struct, sys, time
import numpy as np
import scipy.sparse as sp
from scipy.spatial import cKDTree
import trimesh

ROOT = '/workspace/chats/49df1dafeb22a3c0c322fc66/the-cell/'
A = ROOT + 'game/assets/'
BAK = ROOT + 'work/backup_v17_pre/assets/'
OUT = ROOT + 'work/out/'
MARGIN = 0.0055
T0 = time.time()


def log(*a): print(*a, flush=True)


def sm(t):
    t = np.clip(t, 0.0, 1.0); return t * t * (3 - 2 * t)


def sstep(a, b, x):
    return sm((x - a) / (b - a))


# ------------------------------------------------------------------ GLB read helpers
def read_glb(path):
    d = open(path, 'rb').read()
    n = struct.unpack('<I', d[12:16])[0]
    j = json.loads(d[20:20 + n]); bo = 20 + n + 8

    def acc(i):
        a = j['accessors'][i]; bv = j['bufferViews'][a['bufferView']]
        off = bo + bv.get('byteOffset', 0) + a.get('byteOffset', 0)
        dt = {5126: '<f4', 5123: '<u2', 5121: 'u1', 5125: '<u4', 5122: '<i2'}[a['componentType']]
        nc = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4, 'MAT4': 16}[a['type']]
        arr = np.frombuffer(d, dtype=dt, count=a['count'] * nc, offset=off).reshape(a['count'], -1).copy()
        return arr, a
    return d, j, bo, acc


def load_mesh(j, acc, name):
    for m in j['meshes']:
        if m['name'] == name:
            p = m['primitives'][0]; at = p['attributes']
            out = {}
            for k in at:
                out[k], _ = acc(at[k])
            P = out['POSITION'].astype(np.float64); idx = acc(p['indices'])[0].reshape(-1, 3).astype(np.int64)
            return P, idx, out
    raise KeyError(name)


# ------------------------------------------------------------------ mesh helpers
def clean_mesh(V, F):
    key = np.round(V * 1e5).astype(np.int64); uq, inv = np.unique(key, axis=0, return_inverse=True)
    Tw = np.asarray(inv).reshape(-1)[F]
    good = (Tw[:, 0] != Tw[:, 1]) & (Tw[:, 1] != Tw[:, 2]) & (Tw[:, 0] != Tw[:, 2])
    F = F[good]
    used = np.unique(F); rm = -np.ones(len(V), np.int64); rm[used] = np.arange(len(used)); V = V[used]; F = rm[F]
    vol = np.einsum('ij,ij->i', V[F[:, 0]], np.cross(V[F[:, 1]], V[F[:, 2]])).sum() / 6
    if vol < 0:
        F = F[:, [0, 2, 1]].copy()
    return V, F


def vertex_normals(V, F):
    fn = np.cross(V[F[:, 1]] - V[F[:, 0]], V[F[:, 2]] - V[F[:, 0]])
    vn = np.zeros_like(V)
    for k in range(3):
        np.add.at(vn, F[:, k], fn)
    l = np.linalg.norm(vn, axis=1, keepdims=True); l[l < 1e-12] = 1.0
    return vn / l


def bary(c, a, b, d):
    v0 = b - a; v1 = d - a; v2 = c - a
    d00 = np.einsum('ij,ij->i', v0, v0); d01 = np.einsum('ij,ij->i', v0, v1); d11 = np.einsum('ij,ij->i', v1, v1)
    d20 = np.einsum('ij,ij->i', v2, v0); d21 = np.einsum('ij,ij->i', v2, v1)
    den = d00 * d11 - d01 * d01 + 1e-30
    v = (d11 * d20 - d01 * d21) / den; w = (d00 * d21 - d01 * d20) / den
    return np.stack([1.0 - v - w, v, w], axis=1)


def closest_with_normal(mesh, P):
    VN = np.array(mesh.vertex_normals, dtype=np.float64)
    c, dist, tri = trimesh.proximity.closest_point(mesh, P)
    F = mesh.faces; V = mesh.vertices
    b = bary(c, V[F[tri, 0]], V[F[tri, 1]], V[F[tri, 2]])
    n = b[:, 0:1] * VN[F[tri, 0]] + b[:, 1:2] * VN[F[tri, 1]] + b[:, 2:3] * VN[F[tri, 2]]
    n /= (np.linalg.norm(n, axis=1, keepdims=True) + 1e-12)
    return c, n, dist, tri, b, F


def top4(W):
    idx = np.argsort(-W, axis=1)[:, :4]
    w = np.take_along_axis(W, idx, axis=1); w = np.clip(w, 0, None)
    s = w.sum(1, keepdims=True); s[s < 1e-12] = 1.0
    return idx.astype(np.uint16), (w / s).astype(np.float32)


def dense(J, W, nw=15):
    D = np.zeros((len(W), nw))
    for k in range(W.shape[1]):
        np.add.at(D, (np.arange(len(W)), J[:, k].astype(int)), W[:, k])
    return D


def weld(P, idx, tol=1e-5):
    key = np.round(P / tol).astype(np.int64); uq, inv = np.unique(key, axis=0, return_inverse=True)
    inv = np.asarray(inv).reshape(-1); Fw = inv[idx]
    good = (Fw[:, 0] != Fw[:, 1]) & (Fw[:, 1] != Fw[:, 2]) & (Fw[:, 0] != Fw[:, 2])
    return uq * tol, inv, Fw[good]


# ------------------------------------------------------------------ GLB write
def write_glb(path, nodes, skin_joints, ibm_bytes, ibm_count, meshes, materials, scene_nodes, extras=None):
    """nodes: list of dicts (already final indices); meshes: list of (name, prim dict with raw attr arrays, indices, material)."""
    blob = bytearray(); bvs = []; accs = []

    def pad():
        while len(blob) % 4:
            blob.append(0)

    def add_acc(arr, ctype, atype, target=None, minmax=False, normalized=False, count=None):
        pad(); off = len(blob); b = np.ascontiguousarray(arr).tobytes(); blob.extend(b)
        bvs.append({'buffer': 0, 'byteOffset': off, 'byteLength': len(b), 'target': target})
        a = {'bufferView': len(bvs) - 1, 'componentType': ctype, 'type': atype, 'count': int(count if count is not None else len(arr))}
        if normalized: a['normalized'] = True
        if minmax:
            a['min'] = [float(x) for x in np.asarray(arr).min(0)]; a['max'] = [float(x) for x in np.asarray(arr).max(0)]
        accs.append(a); return len(accs) - 1

    mesh_json = []
    for name, prim, mat_i in meshes:
        at = {}
        at['POSITION'] = add_acc(prim['POSITION'].astype(np.float32), 5126, 'VEC3', 34962, True)
        at['NORMAL'] = add_acc(prim['NORMAL'].astype(np.float32), 5126, 'VEC3', 34962)
        at['COLOR_0'] = add_acc(prim['COLOR'].astype(np.uint8), 5121, 'VEC4', 34962, normalized=True)
        at['JOINTS_0'] = add_acc(prim['JOINTS'].astype(np.uint16), 5123, 'VEC4', 34962)
        at['WEIGHTS_0'] = add_acc(prim['WEIGHTS'].astype(np.float32), 5126, 'VEC4', 34962)
        if 'TEXCOORD_0' in prim:
            at['TEXCOORD_0'] = add_acc(prim['TEXCOORD_0'].astype(np.float32), 5126, 'VEC2', 34962)
        idx = prim['indices'].reshape(-1)
        ia = add_acc(idx.astype(np.uint32), 5125, 'SCALAR', 34963)
        mesh_json.append({'name': name, 'primitives': [{'attributes': at, 'indices': ia, 'material': mat_i, 'mode': 4}]})
    pad()
    ibm_acc = add_acc(np.frombuffer(ibm_bytes, dtype=np.float32).reshape(ibm_count, 16), 5126, 'MAT4', None, count=ibm_count)
    j = {
        'asset': {'version': '2.0', 'generator': 'the-cell v17 layers (clean SDF body)'},
        'scene': 0,
        'scenes': [{'name': 'NPC', 'nodes': scene_nodes, **({'extras': extras} if extras else {})}],
        'nodes': nodes,
        'skins': [{'name': 'NPC_Skin', 'joints': skin_joints, 'skeleton': skin_joints[0], 'inverseBindMatrices': ibm_acc}],
        'meshes': mesh_json,
        'materials': materials,
        'accessors': accs, 'bufferViews': bvs, 'buffers': [{'byteLength': len(blob)}],
    }
    js = json.dumps(j, separators=(',', ':')).encode('utf-8'); js += b' ' * ((4 - len(js) % 4) % 4)
    total = 12 + 8 + len(js) + 8 + len(blob)
    glb = struct.pack('<III', 0x46546C67, 2, total) + struct.pack('<II', len(js), 0x4E4F534A) + js + struct.pack('<II', len(blob), 0x004E4942) + bytes(blob)
    open(path, 'wb').write(glb)
    log('wrote %s (%d bytes, %d meshes)' % (os.path.basename(path), len(glb), len(mesh_json)))


# ================================================================== 1) skin (welded) reference
z = np.load(OUT + 'v17_skin_final.npz')
SP = z['V'].astype(np.float64); SF = z['F'].astype(np.int64); SCOL = z['COL']; SJ = z['J'].astype(np.int64); SW = z['W'].astype(np.float64)
Vw, inv_s, Fw = weld(SP, SF)
skmesh = trimesh.Trimesh(Vw, Fw, process=False)
skmesh.vertex_normals  # build
Wsw = np.zeros((len(Vw), 15)); cnt = np.zeros(len(Vw))
np.add.at(Wsw, inv_s, dense(SJ, SW)); np.add.at(cnt, inv_s, 1.0); Wsw /= cnt[:, None]
log('skin ref: %d verts welded %d tris %d (%.1fs)' % (len(SP), len(Vw), len(Fw), time.time() - T0))

# region helper from dominant bone
REG_BONE = [3, 1, 0, 4, 6, 8, 5, 7, 9, 10, 12, 14, 11, 13, 15]


def regions_from_weights(P, D):
    dom = D.argmax(1); reg = np.array([REG_BONE[b] for b in dom], np.uint8)
    ax = np.abs(P[:, 0]); y = P[:, 1]
    torso = (dom == 0) | (dom == 1)
    reg[torso & (y > 1.19)] = 2; reg[torso & (y <= 1.19)] = 3
    reg[torso & (y > 1.452) & (y < 1.502) & (ax < 0.085)] = 1
    return reg


def transfer_weights(P):
    c, n, dist, tri, b, F = closest_with_normal(skmesh, P)
    W = b[:, 0:1] * Wsw[F[tri, 0]] + b[:, 1:2] * Wsw[F[tri, 1]] + b[:, 2:3] * Wsw[F[tri, 2]]
    W /= np.maximum(W.sum(1, keepdims=True), 1e-12)
    return W, c, n, dist, tri, b, F


# ================================================================== 2) muscle shell
zm = np.load(OUT + 'v17_muscle.npz')
MV, MF = clean_mesh(zm['V'].astype(np.float64), zm['F'].astype(np.int64))
log('muscle: %d verts %d tris bbox %s..%s' % (len(MV), len(MF), MV.min(0).round(3), MV.max(0).round(3)))
MW, mc, mn, mdist, mtri, mb, mF = transfer_weights(MV)
mreg = regions_from_weights(MV, MW)
mj, mw = top4(MW)
MN = vertex_normals(MV, MF)
# muscle colours (red fibres, pale tendons near joints, darker grooves)
x, y, z = MV[:, 0], MV[:, 1], MV[:, 2]; ax = np.abs(x)
fib = 0.5 + 0.5 * np.sin(ax * 250 + 45 * np.sin(y * 19 + ax * 9) + z * 140)
band = 0.5 + 0.5 * np.sin(y * 34 + ax * 26 + 1.1)
nz_ = 0.5 + 0.5 * np.sin(x * 61 + y * 73) * np.sin(z * 67 + ax * 33)
val = 0.84 + 0.07 * fib + 0.10 * band + 0.06 * nz_
base = np.array([0.62, 0.17, 0.14], np.float32)
mcol = base[None, :] * val[:, None].astype(np.float32)
# tendons / aponeurosis near the joints
tend = np.exp(-(((y - 1.096) / 0.030) ** 2)) + np.exp(-(((y - 0.473) / 0.028) ** 2))
tend += np.exp(-(((y - 0.085) / 0.025) ** 2)) + np.exp(-(((y - 0.955) / 0.020) ** 2))
tend += 0.8 * np.exp(-((ax / 0.010) ** 2 + ((y - 1.20) / 0.14) ** 2))          # linea alba
tend = np.clip(tend, 0, 1) * 0.34
pale = np.array([0.80, 0.70, 0.56], np.float32)
mcol = mcol * (1 - tend[:, None]) + pale[None, :] * tend[:, None]
MCOL = np.zeros((len(MV), 4), np.uint8) + 255
MCOL[:, :3] = np.clip(mcol * 255 + 0.5, 0, 255).astype(np.uint8)
MCOL[:, 3] = mreg

# 699-part labels: nearest old NPC_Body triangles (distance-weighted vote over 16 neighbours)
od, oj, obo, oacc = read_glb(BAK + 'npc_anatomy_quest_full.glb')
OP, OT, OAT = load_mesh(oj, oacc, 'NPC_Body')
lbl_old = np.fromfile(BAK + 'npc_part_tris.bin', dtype='<u2')
assert len(lbl_old) == len(OT), (len(lbl_old), len(OT))
OC = OP[OT].mean(1)
kt = cKDTree(OC)
NC = MV[MF].mean(1)
K = 8
dd, ii = kt.query(NC, k=K)
wgt = np.exp(-(dd / 0.016) ** 2) + 1e-6
lab_cand = lbl_old[ii]                                    # (ntri, K)
nparts = int(lbl_old.max()) + 1
votes = np.zeros((len(NC), nparts), np.float32)
for k in range(K):
    np.add.at(votes, (np.arange(len(NC)), lab_cand[:, k]), wgt[:, k])
mlab = votes.argmax(1).astype(np.uint16)
conf = votes.max(1) / np.maximum(votes.sum(1), 1e-9)
log('muscle labels: %d tris, %d parts used, mean vote confidence %.3f' % (len(MF), len(np.unique(mlab)), float(conf.mean())))
gl_m, gl_f = clean_mesh(zm['V'].astype(np.float64), zm['F'].astype(np.int64))  # same as MV/MF

# ================================================================== 3) fat shell
zf = np.load(OUT + 'v17_fat.npz')
FV, FF = clean_mesh(zf['V'].astype(np.float64), zf['F'].astype(np.int64))
FW, fc, fn_, fdist, ftri, fb, fF = transfer_weights(FV)
fj, fw = top4(FW)
FN = vertex_normals(FV, FF)
x, y, z = FV[:, 0], FV[:, 1], FV[:, 2]; ax = np.abs(x)
lob = 0.5 + 0.5 * np.sin(x * 115 + 0.6 * np.sin(y * 41)) * np.sin(y * 95 + 0.5 * np.sin(z * 37)) * np.sin(z * 105 + 0.6 * np.sin(x * 33))
lob2 = 0.5 + 0.5 * np.sin(x * 41 + y * 53 + z * 47 + 1.7)
fval = 0.88 + 0.14 * lob + 0.06 * lob2
fbase = np.array([0.93, 0.77, 0.40], np.float32)
fcolr = fbase[None, :] * fval[:, None].astype(np.float32)
fcolr = fcolr * (1 - 0.18 * (1 - lob2)[:, None]) + np.array([0.80, 0.58, 0.26], np.float32)[None, :] * 0.18 * (1 - lob2)[:, None]
FCOL = np.zeros((len(FV), 4), np.uint8) + 255
FCOL[:, :3] = np.clip(fcolr * 255 + 0.5, 0, 255).astype(np.uint8)
log('fat: %d verts %d tris' % (len(FV), len(FF)))

# ================================================================== 4) organs + fascia
ode, jo, obo2, oacc2 = read_glb(BAK + 'npc_organs_v5.glb')
OPG, OTG, OATG = load_mesh(jo, oacc2, 'NPC_Organs')
OFA, OFT, OAFT = load_mesh(jo, oacc2, 'NPC_Fascia')
log('old organs: %d verts %d tris; fascia %d verts %d tris' % (len(OPG), len(OTG), len(OFA), len(OFT)))
# old IBM bytes (keep the exact same 15-bone rest skeleton)
ibm_raw = ode[obo2 + jo['bufferViews'][jo['accessors'][jo['skins'][0]['inverseBindMatrices']]['bufferView']].get('byteOffset', 0):]
ibm_a = jo['accessors'][jo['skins'][0]['inverseBindMatrices']]
ibm_bytes = ibm_raw[:ibm_a['count'] * 64]
ibm_count = ibm_a['count']
old_joints = jo['skins'][0]['joints']
oskin = dense(OATG['JOINTS_0'].astype(int), OATG['WEIGHTS_0'].astype(float))
ofskin = dense(OAFT['JOINTS_0'].astype(int), OAFT['WEIGHTS_0'].astype(float))
# v17: the old hand-mounted inner geometry is removed from NPC_Organs / NPC_Fascia.
# It was a collapsed palm blob at the old wrist plus old finger bones lying by the hips (weighted to the
# legs); with the school hands those triangles stretched into long spikes when the arm posed.
ohv_g = ((oskin[:, 5] + oskin[:, 8]) > 0.5) | ((np.abs(OPG[:, 0]) > 0.19) & (OPG[:, 1] < 0.975))
ohv_f = ((ofskin[:, 5] + ofskin[:, 8]) > 0.5) | ((np.abs(OFA[:, 0]) > 0.19) & (OFA[:, 1] < 0.975))
import re as _re
olbl_old = np.fromfile(BAK + 'npc_organ_tris.bin', dtype='<u2')
hand_parts = set(np.unique(olbl_old[ohv_g[OTG].any(1)]).tolist())
# plus any leftover old hand / wrist part (e.g. distal phalanges that lay by the thigh and were leg-weighted)
_pat = _re.compile(r'(\bhand\b|metacarpal|carpal|scaphoid|lunate|triquetrum|pisiform|trapezium|trapezoid|capitate|hamate|thenar|hypothenar|palmar|wrist)', _re.I)
_oj0 = json.load(open(BAK + 'npc_organs.json'))
hand_parts |= {p['id'] for p in _oj0['parts'] if _pat.search(p['name']) and 'of foot' not in p['name'].lower()}
hand_parts = np.array(sorted(hand_parts))
keep_g = ~np.isin(olbl_old, hand_parts)
keep_f = ~ohv_f[OFT].any(1)
log('remove old hand inner geometry: organ parts %d, organ tris %d -> %d; fascia tris %d -> %d' % (
    len(hand_parts), len(OTG), int(keep_g.sum()), len(OFT), int(keep_f.sum())))


def process_inner(name, P0, idx, COL, W_old):
    P = P0.copy()
    # hand-zone inner verts collapse into a tiny hidden blob inside the school palm
    hz = (np.abs(P[:, 0]) > 0.19) & (P[:, 1] < 0.975)
    rng = np.random.default_rng(7)
    for sgn in (1, -1):
        sel = np.where(hz & (np.sign(P[:, 0]) == sgn))[0]
        if len(sel):
            P[sel] = np.array([sgn * 0.245, 0.915, 0.040])[None, :] + rng.uniform(-0.0012, 0.0012, (len(sel), 3))
    # clamp inside the new skin: closest point + normal sign, push to MARGIN inside, halo smooth
    Vw2, inv_w, Fw2 = weld(P, idx)
    n = len(Vw2)
    rows = np.concatenate([Fw2[:, 0], Fw2[:, 1], Fw2[:, 2], Fw2[:, 1], Fw2[:, 2], Fw2[:, 0]])
    cols = np.concatenate([Fw2[:, 1], Fw2[:, 2], Fw2[:, 0], Fw2[:, 0], Fw2[:, 1], Fw2[:, 2]])
    S = sp.coo_matrix((np.ones(len(rows)), (rows, cols)), shape=(n, n)).tocsr(); S.data[:] = 1.0
    deg = np.asarray(S.sum(1)).ravel(); deg[deg == 0] = 1
    S = sp.diags(1.0 / deg) @ S
    D = np.zeros((n, 3))
    hz_w = np.zeros(n, bool); hz_w[inv_w[hz]] = True
    free = ~hz_w                           # keep the collapsed palm blob where it is
    log('[%s] start: %d verts, %d hand-zone' % (name, len(P), int(hz.sum())))
    for rnd in range(5):
        Pw = Vw2 + D
        c, nr, dist, tri, b, F = closest_with_normal(skmesh, Pw)
        depth = ((Pw - c) * nr).sum(1)     # > 0: outside the skin, < 0: inside
        out_w = free & (depth > -MARGIN)   # free is per welded vertex [len == len(Vw2)]
        if not out_w.any():
            log('[%s] round %d: all inside' % (name, rnd + 1)); break
        if rnd == 4:
            # hard snap for anything still outside after the halo rounds
            newp = c[out_w] - MARGIN * nr[out_w]
            D[out_w] += newp - Pw[out_w]
        else:
            target = c[out_w] - (MARGIN + 0.0015) * nr[out_w]
            corr = np.zeros((n, 3)); corr[out_w] = target - Pw[out_w]
            halo = S @ corr
            corr[out_w] = corr[out_w] + 0.20 * halo[out_w]
            D += corr
        log('[%s] round %d: pushed %d verts (max move %.1f mm) (%.0fs)' % (name, rnd + 1, int(out_w.sum()), 1000 * np.abs(corr).max(), time.time() - T0))
    P = Vw2[inv_w] + D[inv_w]
    # final verification
    c, nr, dist, tri, b, F = closest_with_normal(skmesh, P)
    depth = ((P - c) * nr).sum(1)
    log('[%s] final outside (depth > -2mm): %d of %d' % (name, int(((depth > -0.002) & ~hz).sum()), len(P)))
    # weights from the new skin surface
    Wn, c, nr, dist, tri, b, F = transfer_weights(P)
    Nj = top4(Wn)
    N = vertex_normals(P, idx)
    log('[%s] reweighted, closest dist median %.0f mm (%.0fs)' % (name, 1000 * np.median(dist), time.time() - T0))
    return P, P0, idx, COL, Nj[0], Nj[1], N


PG, PG0, TG, CG, Jg, Wg, Ng = process_inner('organs', OPG, OTG, OATG['COLOR_0'], oskin)
FA, FA0, TF, CF, Jf, Wf, Nf = process_inner('fascia', OFA, OFT, OAFT['COLOR_0'], ofskin)
TG = TG[keep_g]
TF = TF[keep_f]

# ================================================================== 5) write GLBs
nodes_org = [
    {'name': 'NPC_Fat', 'mesh': 0, 'skin': 0},
    {'name': 'NPC_Organs', 'mesh': 1, 'skin': 0},
    {'name': 'NPC_Fascia', 'mesh': 2, 'skin': 0},
    {'name': 'NPC_Rig', 'children': [4]},
]
# copy the 15 bone nodes from the old organ glb (indices 5..19 -> 4..18)
for old_i in range(5, 20):
    nd = json.loads(json.dumps(jo['nodes'][old_i]))
    if 'children' in nd:
        nd['children'] = [c - 1 for c in nd['children']]
    nodes_org.append(nd)
joints_org = [old_joints[k] - 1 for k in range(len(old_joints))]
mats_org = [
    {'name': 'NPC_Fat_VC', 'doubleSided': True, 'pbrMetallicRoughness': {'baseColorFactor': [1, 1, 1, 1], 'metallicFactor': 0.0, 'roughnessFactor': 0.62}},
    {'name': 'NPC_Organs_VC', 'doubleSided': True, 'pbrMetallicRoughness': {'baseColorFactor': [1, 1, 1, 1], 'metallicFactor': 0.0, 'roughnessFactor': 0.55}},
    {'name': 'NPC_Fascia_VC', 'doubleSided': False, 'pbrMetallicRoughness': {'baseColorFactor': [1, 1, 1, 1], 'metallicFactor': 0.0, 'roughnessFactor': 0.5}},
]
meshes_org = [
    ('NPC_Fat', {'POSITION': FV, 'NORMAL': FN, 'COLOR': FCOL, 'JOINTS': fj, 'WEIGHTS': fw, 'indices': FF}, 0),
    ('NPC_Organs', {'POSITION': PG, 'NORMAL': Ng, 'COLOR': CG, 'JOINTS': Jg, 'WEIGHTS': Wg, 'indices': TG}, 1),
    ('NPC_Fascia', {'POSITION': FA, 'NORMAL': Nf, 'COLOR': CF, 'JOINTS': Jf, 'WEIGHTS': Wf, 'indices': TF}, 2),
]
extras_org = {
    'units': 'metres, Y-up, feet at y=0, facing -Z, anatomical left = -X',
    'height_m': 1.701, 'source': 'Z-Anatomy Startup.blend (CC BY-SA 4.0 + BodyParts3D CC BY-SA 2.1 JP)',
    'v17': 'NPC_Fat = fat shell derived from the skin SDF (>=5 mm under skin); organs + fascia clamped under the v17 skin and re-weighted from it; skeleton unchanged',
}
write_glb(OUT + 'npc_organs_v6.glb', nodes_org, joints_org, ibm_bytes, ibm_count, meshes_org, mats_org, [0, 1, 2, 3], extras_org)

# full glb: NPC_Body = muscle shell (new hit + label mesh), same skeleton nodes 0..16
nodes_full = [{'name': 'NPC_Body', 'mesh': 0, 'skin': 0},
              {'name': 'NPC_Rig', 'children': [2]}]
for old_i in range(2, 17):
    nodes_full.append(json.loads(json.dumps(oj['nodes'][old_i])))
# old organ glb bone nodes 5..19 are identical to full glb nodes 2..16; use those to be safe
nodes_full = [{'name': 'NPC_Body', 'mesh': 0, 'skin': 0}, {'name': 'NPC_Rig', 'children': [2]}]
for old_i in range(5, 20):
    nd = json.loads(json.dumps(jo['nodes'][old_i]))
    if 'children' in nd:
        nd['children'] = [c - 3 for c in nd['children']]   # old organ indices 5..19 -> full glb indices 2..16
    nodes_full.append(nd)
joints_full = list(range(2, 17))
mats_full = [{'name': 'NPC_Muscle_VC', 'doubleSided': False, 'pbrMetallicRoughness': {'baseColorFactor': [1, 1, 1, 1], 'metallicFactor': 0.0, 'roughnessFactor': 0.58}}]
meshes_full = [('NPC_Body', {'POSITION': MV, 'NORMAL': MN, 'COLOR': MCOL, 'JOINTS': mj, 'WEIGHTS': mw, 'indices': MF}, 0)]
extras_full = {
    'units': 'metres, Y-up, feet at y=0, facing -Z, anatomical left = -X',
    'height_m': 1.701, 'regionMap': 'COLOR_0.a = body region id / 255; COLOR_0.rgb = muscle colour',
    'v17': 'NPC_Body = clean muscle shell derived from the skin SDF; labels in npc_part_tris.bin (1 per NPC_Body triangle)',
}
write_glb(OUT + 'npc_anatomy_quest_full_v17.glb', nodes_full, joints_full, ibm_bytes, ibm_count, meshes_full, mats_full, [0, 1], extras_full)

# ================================================================== 6) labels + metadata
mlab.tofile(OUT + 'npc_part_tris_v17.bin')
pj = json.load(open(BAK + 'npc_parts.json'))
tri_cent = MV[MF].mean(1)
counts = np.bincount(mlab, minlength=len(pj['parts']))
for pid, pt in enumerate(pj['parts']):
    sel = mlab == pid if counts[pid] else None
    pt['trisMesh'] = int(counts[pid])
    if counts[pid]:
        vt = np.unique(MF[sel])
        pt['centroid'] = [round(float(v), 4) for v in MV[vt].mean(0)]
        pt['bbox'] = [[round(float(v), 4) for v in MV[vt].min(0)], [round(float(v), 4) for v in MV[vt].max(0)]]
pj['note'] = 'Labels for the 699 anatomy parts on the v17 muscle shell NPC_Body (%d tris). npc_part_tris.bin: little-endian uint16 part id per NPC_Body triangle, in index order.' % len(MF)
pj['tris'] = int(len(MF)); pj['verts'] = int(len(MV))
pj['meanVoteConfidence'] = round(float(conf.mean()), 4)
json.dump(pj, open(OUT + 'npc_parts_v17.json', 'w'), separators=(',', ':'))
log('npc_parts_v17.json: %d parts with tris, %d empty' % (int((counts > 0).sum()), int((counts == 0).sum())))

# organs json: shift centroid/bbox by each part's mean vertex shift
ojson = json.load(open(BAK + 'npc_organs.json'))
olbl = olbl_old[keep_g]
olbl.tofile(OUT + 'npc_organ_tris_v17.bin')
order = np.argsort(olbl, kind='stable'); starts = np.searchsorted(olbl[order], np.arange(len(ojson['parts']) + 1))
moved = 0; maxshift = 0.0
for pid, pt in enumerate(ojson['parts']):
    tris = order[starts[pid]:starts[pid + 1]]
    pt['trisMesh'] = int(len(tris))
    if len(tris) == 0:
        continue
    vs = np.unique(TG[tris])
    shift = PG[vs].mean(0) - PG0[vs].mean(0)
    ms = float(np.abs(PG[vs] - PG0[vs]).max())
    if ms < 1e-4:
        continue
    moved += 1; maxshift = max(maxshift, ms)
    pt['centroid'] = [round(float(a), 4) for a in (np.array(pt['centroid']) + shift)]
    pt['bbox'] = [[round(float(a), 4) for a in (np.array(pt['bbox'][0]) + shift)],
                  [round(float(a), 4) for a in (np.array(pt['bbox'][1]) + shift)]]
ojson['tris'] = int(len(TG)); ojson['verts'] = int(len(PG))
ojson['note'] = (ojson.get('note', '') + ' v17: old hand-mounted organ/fascia geometry removed (school hands have no organ layer); labels in npc_organ_tris_v17.bin, one per NPC_Organs triangle.').strip()
json.dump(ojson, open(OUT + 'npc_organs_v6.json', 'w'), separators=(',', ':'))
log('npc_organs_v6.json: moved parts %d / %d, max shift %.1f mm; tris %d' % (moved, len(ojson['parts']), 1000 * maxshift, len(TG)))
np.savez(OUT + 'v17_layers_preview.npz', MV=MV.astype(np.float32), MF=MF, MCOL=MCOL, FV=FV.astype(np.float32), FF=FF, FCOL=FCOL)
log('DONE %.0fs' % (time.time() - T0))
