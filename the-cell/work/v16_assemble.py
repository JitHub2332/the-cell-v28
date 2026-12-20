#!/usr/bin/env python3
"""v16 skin build: assemble the clean one-piece skin GLB -> work/out/npc_skin_v16.glb
  body  : work/out/v16_body_raw.npz (wrapped torso + procedural hips / legs), forearm wrist taper
  head  : head shell of the v15 skin shifted forward + down by DELTA, 100 % Head weight
  hands : school hand.glb (rigged hand, 12.7k tris) scaled 1.12, fingers down, palms to the
          thighs, thumbs forward, wrist cuffs over the tapered arm stumps
  feet  : procedural SDF feet (same shapes as v12) on the new ankles
  UV atlas (xatlas 2048) -> base colour bake (hair strand texture, face shifted with the head,
  no painted iris: the runtime iris discs do the looking) -> 15-bone weights -> GLB.
Usage: PYTHONPATH=/tmp/pylibs python3 work/v16_assemble.py
"""
import os, sys, json, struct, io, time
import numpy as np
import scipy.sparse as sp
from scipy.sparse.csgraph import connected_components

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import skin_tools as st

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
A = f'{ROOT}/game/assets'
OUT = f'{ROOT}/work/out'
DEST = f'{OUT}/npc_skin_v16.glb'
DELTA = np.array([0.0, -0.012, -0.018])
HS = 1.00                       # hand scale
HAND_C0 = np.array([0.0252, 0.0547, -0.025])   # school hand wrist centre (x, y, z_school)


def log(*a):
    print(*a, flush=True)


def sm(t):
    t = np.clip(t, 0.0, 1.0); return t * t * (3 - 2 * t)


t00 = time.time()
import fast_simplification as fs


def decimate(V, F, target):
    if len(F) <= target:
        return V.astype(np.float64), F.astype(np.int64)
    Vs, Fs = fs.simplify(V.astype(np.float32), F.astype(np.int32), target_reduction=1 - target / len(F), agg=7)
    V2 = Vs.astype(np.float64); F2 = Fs.astype(np.int64)
    used = np.unique(F2); rm = -np.ones(len(V2), np.int64); rm[used] = np.arange(len(used))
    return V2[used], rm[F2]



def fix_winding(F):
    """Flip faces whose winding disagrees with their neighbours (iterative edge-consistency)."""
    F = F.copy(); flipped_total = 0
    for it in range(6):
        d = {}
        for fi, (a, b, c) in enumerate(F):
            for e in ((a, b), (b, c), (c, a)):
                d.setdefault((min(e), max(e)), []).append((fi, e[0] < e[1]))
        score = np.zeros(len(F))
        for k, lst in d.items():
            if len(lst) == 2:
                (f1, s1), (f2, s2) = lst
                if s1 == s2:                       # same direction on the shared edge = one of them is wrong
                    score[f1] -= 1; score[f2] -= 1
                else:
                    score[f1] += 1; score[f2] += 1
        bad = np.where(score < 0)[0]
        if len(bad) == 0:
            break
        F[bad] = F[bad][:, [0, 2, 1]]
        flipped_total += len(bad)
        log('  fix_winding pass %d: flipped %d faces' % (it, len(bad)))
    return F, flipped_total

def relax(V, F, iters, lam):
    import scipy.sparse as sp
    n = len(V)
    e = np.concatenate([F[:, [0, 1]], F[:, [1, 2]], F[:, [2, 0]]])
    e = np.concatenate([e, e[:, ::-1]])
    adj = sp.coo_matrix((np.ones(len(e)), (e[:, 0], e[:, 1])), shape=(n, n)).tocsr(); adj.data[:] = 1.0
    deg = np.asarray(adj.sum(1)).ravel(); deg[deg == 0] = 1
    M = sp.diags(1.0 / deg) @ adj
    for _ in range(iters):
        V = V + lam * (M @ V - V)
    return V


# ---------------------------------------------------------------- body
z = np.load(f'{OUT}/v16_body_raw.npz')
Vb = z['V'].astype(np.float64); Fb = z['F'].astype(np.int64)
# forearm wrist taper so the stump hides inside the hand cuffs (arms: |x| > 0.19, y < 1.075)
ax = np.abs(Vb[:, 0]); yb = Vb[:, 1]
m = (ax > 0.19) & (yb < 1.075)
k = 1.0 - 0.58 * sm((1.075 - yb[m]) / 0.10)
sgn = np.sign(Vb[m, 0])
cx = 0.233 + 0.37 * (yb[m] - 0.966); cz = 0.0105 + 0.18 * (yb[m] - 0.966)
Vb[m, 0] = sgn * (cx + (ax[m] - cx) * k)
Vb[m, 2] = cz + (Vb[m, 2] - cz) * k
_e = np.concatenate([Fb[:, [0, 1]], Fb[:, [1, 2]], Fb[:, [2, 0]]])
_nc, _lab = connected_components(sp.coo_matrix((np.ones(len(_e)), (_e[:, 0], _e[:, 1])), shape=(len(Vb), len(Vb))), directed=False)
Fb = Fb[_lab[Fb[:, 0]] == np.argmax(np.bincount(_lab))]      # drop the closed air-pocket bubble in the chest
_used = np.unique(Fb); _rm = -np.ones(len(Vb), np.int64); _rm[_used] = np.arange(len(_used)); Vb = Vb[_used]; Fb = _rm[Fb]
Vb, Fb = decimate(Vb, Fb, 44000)
log('body comps %d -> kept largest: %d verts %d tris' % (_nc, len(Vb), len(Fb)))
Vb = relax(Vb, Fb, 1, 0.30)
log('body: %d verts %d tris bbox %s..%s (%.1fs)' % (len(Vb), len(Fb), Vb.min(0).round(3), Vb.max(0).round(3), time.time() - t00))

# ---------------------------------------------------------------- head (v15 skin head shell, shifted)
A15, T15, _ = st.mesh(f'{ROOT}/work/backup_skin_v15/npc_skin_solid.glb', 'NPC_Skin')
P15 = A15['POSITION'].astype(np.float64); T15 = T15.astype(np.int64)
key = np.round(P15 * 1e5).astype(np.int64); uq, inv = np.unique(key, axis=0, return_inverse=True)
wid = np.asarray(inv).reshape(-1); Tw = wid[T15]
import scipy.sparse as sp
from scipy.sparse.csgraph import connected_components
e = np.concatenate([Tw[:, [0, 1]], Tw[:, [1, 2]], Tw[:, [2, 0]]])
nc, lab = connected_components(sp.coo_matrix((np.ones(len(e)), (e[:, 0], e[:, 1])), shape=(len(uq), len(uq))), directed=False)
fs_ = lab[Tw[:, 0]]; counts = np.bincount(fs_)
V15w = uq / 1e5
head_shells = [k for k in range(len(counts)) if counts[k] > 1000 and V15w[lab == k, 1].min() > 1.40]
log('shells: %s tris; head shells %s' % (sorted(counts[counts > 1000].tolist()), head_shells))
hm = fs_ == head_shells[0]
Vh = P15[T15[hm]]; Fh0 = T15[hm]
used = np.unique(Fh0); rm = -np.ones(len(P15), np.int64); rm[used] = np.arange(len(used))
Vh = P15[used].copy(); Fh = rm[Fh0]
log('head shell: %d verts %d tris bbox %s..%s' % (len(Vh), len(Fh), Vh.min(0).round(4), Vh.max(0).round(4)))
keyh = np.round(Vh * 1e5).astype(np.int64); uqh, invh = np.unique(keyh, axis=0, return_inverse=True)
invh = np.asarray(invh).reshape(-1)
Tw_h = invh[Fh]; Tw2, _nf = fix_winding(Tw_h)
chg = np.where((Tw2 != Tw_h).any(1))[0]
Fh[chg] = Fh[chg][:, [0, 2, 1]]
_es = np.sort(np.concatenate([Tw2[:, [0, 1]], Tw2[:, [1, 2]], Tw2[:, [2, 0]]]), 1); _eu, _ec = np.unique(_es, axis=0, return_counts=True)
log('head winding fixed: flipped %d faces; verts %d (welded %d) tris %d, boundary edges %d, non-manifold %d' % (_nf, len(Vh), len(uqh), len(Fh), int((_ec == 1).sum()), int((_ec > 2).sum())))
# eye surface z (old coords) for the runtime iris discs
for ex in (-0.0305, 0.0305):
    sel = (np.abs(Vh[:, 0] - ex) < 0.004) & (np.abs(Vh[:, 1] - 1.5855) < 0.0045) & (Vh[:, 2] < -0.03)
    log('  eye x=%+.4f: surface z min %.4f median %.4f  (new z: %.4f)' % (ex, Vh[sel, 2].min(), np.median(Vh[sel, 2]), Vh[sel, 2].min() + DELTA[2]))
Vh = Vh + DELTA[None, :]
# tuck the back of the neck cuff forward so its rim hides inside the body neck
_yt = Vh[:, 1]; _zt = Vh[:, 2]
_wt = sm((1.492 - _yt) / 0.024) * np.clip((_zt - 0.020) / 0.022, 0, 1)
Vh[:, 2] -= 0.026 * _wt
Vh[:, 0] *= 1.0 - 0.05 * _wt
log('head shifted: bbox %s..%s' % (Vh.min(0).round(4), Vh.max(0).round(4)))

# ---------------------------------------------------------------- hands (school hand.glb)
hd = open(f'{ROOT}/../game/assets/hand.glb', 'rb').read()
n = struct.unpack_from('<I', hd, 12)[0]; jh = json.loads(hd[20:20 + n]); bo = 20 + n + 8


def hacc(i, dt):
    a = jh['accessors'][i]; bv = jh['bufferViews'][a['bufferView']]; off = bo + bv.get('byteOffset', 0) + a.get('byteOffset', 0)
    nc_ = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4}[a['type']]
    return np.frombuffer(hd, dtype=dt, count=a['count'] * nc_, offset=off).reshape(a['count'], nc_)


pr = jh['meshes'][0]['primitives'][0]
PS = hacc(pr['attributes']['POSITION'], '<f4').astype(np.float64)
IS = hacc(pr['indices'], '<u2').astype(np.int64).reshape(-1, 3)
PS = HAND_C0[None, :] + HS * (PS - HAND_C0[None, :])          # scale about the wrist centre
hands = {}
for side in ('L', 'R'):
    if side == 'L':      # left hand on the +x side: (x,y,z)_w = (-y + tx, z + ty, x + tz)
        V = np.stack([-PS[:, 1] + 0.2877, PS[:, 2] + 1.010, PS[:, 0] - 0.0142], 1)
        F = IS[:, [0, 2, 1]].copy()          # mirrored copy: flip winding back to outward
    else:                # right hand on the -x side: (x,y,z)_w = (y + tx, z + ty, x + tz)
        V = np.stack([PS[:, 1] - 0.2877, PS[:, 2] + 1.010, PS[:, 0] - 0.0142], 1)
        F = IS.copy()
    # narrow the spread-finger fan toward the middle-finger line (below the palm)
    kf = 1.0 - 0.36 * sm((0.930 - V[:, 1]) / 0.075)
    V[:, 2] = 0.0358 + (V[:, 2] - 0.0358) * kf
    V, F = decimate(V, F, 5200)
    hands[side] = (V, F)
    log('hand%s: %d verts %d tris bbox %s..%s' % (side, len(V), len(F), V.min(0).round(3), V.max(0).round(3)))
# sanity: outward orientation (palm should be a closed-ish surface; check signed volume > 0)
for side, (V, F) in hands.items():
    vol = np.einsum('ij,ij->i', V[F[:, 0]], np.cross(V[F[:, 1]], V[F[:, 2]])).sum() / 6
    log('  hand%s signed volume %.5f' % (side, vol))

# ---------------------------------------------------------------- feet (procedural SDF, as v12)
import scipy.ndimage as ndi
from skimage import measure


def build_foot(sgn, x0, z0, rsh):
    lo = np.array([x0 - 0.085, -0.01, -0.17]); hi = np.array([x0 + 0.085, 0.24, 0.12])
    vox = 0.0015
    xs_ = lo[0] + np.arange(int(np.ceil((hi[0] - lo[0]) / vox)) + 1) * vox
    ys_ = lo[1] + np.arange(int(np.ceil((hi[1] - lo[1]) / vox)) + 1) * vox
    zs_ = lo[2] + np.arange(int(np.ceil((hi[2] - lo[2]) / vox)) + 1) * vox
    X, Y, Z = np.meshgrid(xs_, ys_, zs_, indexing='ij')

    def smin(a, b, k=0.02):
        h = np.clip(0.5 + 0.5 * (b - a) / k, 0, 1)
        return b * (1 - h) + a * h - k * h * (1 - h)

    d = np.full(X.shape, 1e3, np.float64)
    rr = rsh * 1.06 + 0.002
    r = np.hypot(X - x0, Z - z0) - rr
    r = np.maximum(r, np.maximum(0.135 - Y, Y - 0.30))
    d = smin(d, r, 0.01)
    d = smin(d, (np.sqrt(((X - x0) / 0.040) ** 2 + ((Y - 0.080) / 0.050) ** 2 + ((Z - z0 - 0.004) / 0.050) ** 2) - 1) * 0.040, 0.025)
    d = smin(d, np.sqrt((X - x0) ** 2 + (Y - 0.034) ** 2 + (Z - 0.048) ** 2) - 0.033, 0.025)
    cx = X - (x0 + sgn * 0.000)
    tz = np.clip((-(Z) + 0.02) / 0.11, -1.2, 1.6)
    wfac = 0.036 + 0.010 * np.clip((tz + 0.3) / 1.0, 0, 1)
    q = np.sqrt((cx / wfac) ** 2 + ((Y - 0.032) / 0.031) ** 2 + ((Z + 0.022) / 0.077) ** 2) - 1.0
    d = smin(d, q * 0.036, 0.02)
    tx = np.array([0.031, 0.014, -0.002, -0.017, -0.030])
    tr = np.array([0.0125, 0.0100, 0.0092, 0.0088, 0.0080])
    tz0 = np.array([-0.092, -0.096, -0.098, -0.096, -0.090])
    tz1 = np.array([-0.138, -0.136, -0.132, -0.126, -0.118])
    for i in range(5):
        ax_ = -sgn * tx[i] + x0
        p0x, p0y, p0z = ax_, 0.023, tz0[i]
        p1x, p1y, p1z = ax_, 0.020, tz1[i]
        vx_ = p1x - p0x; vy_ = p1y - p0y; vz_ = p1z - p0z
        wx_ = X - p0x; wy_ = Y - p0y; wz_ = Z - p0z
        t = np.clip((wx_ * vx_ + wy_ * vy_ + wz_ * vz_) / (vx_ * vx_ + vy_ * vy_ + vz_ * vz_), 0, 1)
        dist = np.sqrt((wx_ - t * vx_) ** 2 + (wy_ - t * vy_) ** 2 + (wz_ - t * vz_) ** 2) - tr[i]
        d = smin(d, dist, 0.010)
    d = np.maximum(d, 0.003 - Y)
    occ = (d < 0).astype(np.float32)
    Fld = ndi.gaussian_filter(occ, 0.9)
    V, Fc, _, _ = measure.marching_cubes(Fld, level=0.5, spacing=(vox, vox, vox))
    V = V + lo[None, :]; Fc = Fc.astype(np.int64)
    cc = V[Fc].mean(1); ci = (cc - lo) / vox
    g = np.stack([ndi.map_coordinates(Fld, [ci[:, 0] + 0.7, ci[:, 1], ci[:, 2]], order=1, mode='nearest') - ndi.map_coordinates(Fld, [ci[:, 0] - 0.7, ci[:, 1], ci[:, 2]], order=1, mode='nearest'),
                  ndi.map_coordinates(Fld, [ci[:, 0], ci[:, 1] + 0.7, ci[:, 2]], order=1, mode='nearest') - ndi.map_coordinates(Fld, [ci[:, 0], ci[:, 1] - 0.7, ci[:, 2]], order=1, mode='nearest'),
                  ndi.map_coordinates(Fld, [ci[:, 0], ci[:, 1], ci[:, 2] + 0.7], order=1, mode='nearest') - ndi.map_coordinates(Fld, [ci[:, 0], ci[:, 1], ci[:, 2] - 0.7], order=1, mode='nearest')], 1)
    fn2 = np.cross(V[Fc[:, 1]] - V[Fc[:, 0]], V[Fc[:, 2]] - V[Fc[:, 0]])
    flip = (fn2 * g).sum(1) > 0
    Fc[flip] = Fc[flip][:, [0, 2, 1]]
    # largest component
    e = np.concatenate([Fc[:, [0, 1]], Fc[:, [1, 2]], Fc[:, [2, 0]]])
    ncc, labc = connected_components(sp.coo_matrix((np.ones(len(e)), (e[:, 0], e[:, 1])), shape=(len(V), len(V))), directed=False)
    u, c = np.unique(labc, return_counts=True)
    keep = labc == u[np.argmax(c)]
    Fc = Fc[keep[Fc[:, 0]]]
    used = np.unique(Fc); rm = -np.ones(len(V), np.int64); rm[used] = np.arange(len(used)); V = V[used]; Fc = rm[Fc]
    V, Fc = decimate(V, Fc, 2600)
    return V, Fc


feet = {}
for side, sgn in (('L', 1), ('R', -1)):
    sel = (np.abs(Vb[:, 1] - 0.165) < 0.012) & (sgn * Vb[:, 0] > 0.02)
    x0 = float((Vb[sel, 0].min() + Vb[sel, 0].max()) / 2); z0 = float((Vb[sel, 2].min() + Vb[sel, 2].max()) / 2)
    rsh = float(np.percentile(np.hypot(Vb[sel, 0] - x0, Vb[sel, 2] - z0), 97))
    log('foot%s shin centre (%.4f, %.4f) r=%.4f' % (side, x0, z0, rsh))
    feet[side] = build_foot(sgn, x0, z0, rsh)
    log('  foot%s: %d verts %d tris' % (side, len(feet[side][0]), len(feet[side][1])))

# ---------------------------------------------------------------- combine
keys = ['body', 'head', 'handL', 'handR', 'footL', 'footR']
P = {'body': (Vb, Fb), 'head': (Vh, Fh), 'handL': hands['L'], 'handR': hands['R'], 'footL': feet['L'], 'footR': feet['R']}
V = np.concatenate([P[k][0] for k in keys], 0)
F = np.concatenate([P[k][1] + sum(len(P[q][0]) for q in keys[:i]) for i, k in enumerate(keys)], 0)
np.savez(f'{OUT}/v16_parts.npz', **{k + '_V': P[k][0].astype(np.float32) for k in keys}, **{k + '_F': P[k][1].astype(np.int32) for k in keys})
part_off = {k: sum(len(P[q][0]) for q in keys[:i]) for i, k in enumerate(keys)}
log('combined: verts %d tris %d bbox %s..%s' % (len(V), len(F), V.min(0).round(3), V.max(0).round(3)))

# ---------------------------------------------------------------- UV atlas
import xatlas
atlas = xatlas.Atlas(); atlas.add_mesh(V.astype(np.float32), F.astype(np.uint32))
po = xatlas.PackOptions(); po.resolution = 2048; po.padding = 4; po.bilinear = True
coo = xatlas.ChartOptions(); coo.max_iterations = 2
atlas.generate(coo, po)
vmap, T2, UV = atlas[0]
vmap = np.asarray(vmap).astype(np.int64); T2 = np.asarray(T2).astype(np.int64); UV = np.asarray(UV, dtype=np.float32)
P2 = V[vmap]
log('atlas: verts %d tris %d charts %d util %.3f (%.1fs)' % (len(P2), len(T2), atlas.chart_count, float(atlas.utilization), time.time() - t00))

# ---------------------------------------------------------------- normals
key = np.round(P2 * 1e5).astype(np.int64)
uq, inv = np.unique(key, axis=0, return_inverse=True)
wid = inv.reshape(-1); nw = len(uq)
Tw = wid[T2]
fn = np.cross(P2[T2[:, 1]] - P2[T2[:, 0]], P2[T2[:, 2]] - P2[T2[:, 0]])
accN = np.zeros((nw, 3))
for kk in range(3):
    np.add.at(accN, Tw[:, kk], fn)
accN /= np.maximum(np.linalg.norm(accN, axis=1, keepdims=True), 1e-12)
N2 = accN[wid].astype(np.float32)

# ---------------------------------------------------------------- weights
import trimesh
BA, BT, _ = st.mesh(f'{A}/npc_organs_v3.glb', 'NPC_Body')
BP = BA['POSITION'].astype(np.float64)
OD = st.skin_dense(BA['JOINTS_0'].astype(np.int64), BA['WEIGHTS_0'].astype(np.float64), len(BP))
t0 = time.time()
bm2 = trimesh.Trimesh(BP, BT, process=False)
cp2, d2, tr2 = trimesh.proximity.closest_point(bm2, uq / 1e5)
w2 = trimesh.triangles.points_to_barycentric(BP[BT[tr2]], cp2)
D_w = np.einsum('kb,kbj->kj', w2, OD[BT[tr2]])
log('weights: nearest-surface transfer %.1fs; dist median %.3f p95 %.3f max %.3f' % (time.time() - t0, np.median(d2), np.percentile(d2, 95), d2.max()))
e = np.concatenate([Tw[:, [0, 1]], Tw[:, [1, 2]], Tw[:, [2, 0]]])
e = np.concatenate([e, e[:, ::-1]])
adj = sp.coo_matrix((np.ones(len(e)), (e[:, 0], e[:, 1])), shape=(nw, nw)).tocsr(); adj.data[:] = 1.0
deg = np.asarray(adj.sum(1)).ravel(); deg[deg == 0] = 1
M = sp.diags(1.0 / deg) @ adj
U = D_w.copy()
Q = uq / 1e5
axq = np.abs(Q[:, 0]); yq = Q[:, 1]
def sstep(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)
m_tr = np.clip((0.145 - axq) / 0.03, 0, 1) * sstep(0.96, 1.02, yq) * np.clip((1.505 - yq) / 0.012, 0, 1)
t1 = sstep(1.11, 1.31, yq); t2 = sstep(1.465, 1.50, yq)
Cw = np.zeros_like(U)
Cw[:, 0] = (1 - t1) * m_tr; Cw[:, 1] = t1 * (1 - t2) * m_tr; Cw[:, 2] = t1 * t2 * m_tr
U = U * (1 - m_tr[:, None]) + Cw
m_up = sstep(1.27, 1.32, yq) * np.clip((1.505 - yq) / 0.012, 0, 1)
w_arm = sstep(0.158, 0.208, axq) * m_up
w_rest = m_up * (1 - w_arm)
Cw = np.zeros_like(U)
Cw[:, 0] = (1 - t1) * w_rest; Cw[:, 1] = t1 * (1 - t2) * w_rest; Cw[:, 2] = t1 * t2 * w_rest
Cw[np.arange(len(Q)), np.where(Q[:, 0] > 0, 3, 6)] = w_arm
U = U * (1 - m_up[:, None]) + Cw
for _ in range(10):
    U = 0.5 * U + 0.5 * (M @ U)
s = U.sum(1, keepdims=True); s[s == 0] = 1; U /= s
# loop-region guard: the forearm just above the wrist stays with the forearm bone for the last
# 2 cm so the tapered stump does not fold when the hand bone turns
wrist = (axq > 0.19) & (yq < 1.01) & (yq > 0.95)
w_lo = sm((yq - 0.95) / 0.04); w_hi = sm((1.01 - yq) / 0.02)
wr = wrist * w_lo * w_hi
Cw = np.zeros_like(U)
Cw[np.arange(len(Q)), np.where(Q[:, 0] > 0, 4, 7)] = 1.0          # LFArm / RFArm
U = U * (1 - wr[:, None]) + Cw * wr[:, None]
# rigid parts: head verts are 100 % Head (they were shifted with the head bone's rest frame)
from scipy.spatial import cKDTree
kt = cKDTree(Q)
for k in ('head',):
    dist_k, rows = kt.query(P[k][0])
    assert dist_k.max() < 1e-4, dist_k.max()
    rows = np.unique(rows)
    U[rows] = 0.0; U[rows, 2] = 1.0
    log('%s rigid -> Head: %d welded rows (max match dist %.1e)' % (k, len(rows), dist_k.max()))
s = U.sum(1, keepdims=True); s[s == 0] = 1; U /= s
order = np.argsort(-U, axis=1)[:, :4]
vals = np.take_along_axis(U, order, 1); vals = np.maximum(vals, 0); vals /= np.maximum(vals.sum(1, keepdims=True), 1e-12)
J2 = order[wid].astype(np.uint16); W2 = vals[wid].astype(np.float32)
short = ['Hips', 'Chest', 'Head', 'LUArm', 'LFArm', 'LHand', 'RUArm', 'RFArm', 'RHand', 'LThigh', 'LShin', 'LFoot', 'RThigh', 'RShin', 'RFoot']
dom = U.argmax(1)
log('weight dom counts', {short[i]: int(c) for i, c in zip(*np.unique(dom, return_counts=True))})

# ---------------------------------------------------------------- base colour bake
import build_skin_v16_paint as paint
surf_col = paint.surf_col
RES = 2048
S = np.array([204, 153, 122], np.float32) / 255.0
TEX = np.zeros((RES, RES, 3), np.float32); TEX[:] = S
filled = np.zeros((RES, RES), bool)
Uv = UV * RES; TT = T2
t0 = time.time()
for i in range(len(TT)):
    x0, y0 = Uv[TT[i, 0]]; x1, y1 = Uv[TT[i, 1]]; x2, y2 = Uv[TT[i, 2]]
    d = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2)
    if abs(d) < 1e-9:
        continue
    minx = max(0, int(np.floor(min(x0, x1, x2) - 1))); maxx = min(RES - 1, int(np.ceil(max(x0, x1, x2) + 1)))
    miny = max(0, int(np.floor(min(y0, y1, y2) - 1))); maxy = min(RES - 1, int(np.ceil(max(y0, y1, y2) + 1)))
    if minx > maxx or miny > maxy:
        continue
    xs = np.arange(minx, maxx + 1) + 0.5; ys = np.arange(miny, maxy + 1) + 0.5
    X, Y = np.meshgrid(xs, ys)
    w0 = ((y1 - y2) * (X - x2) + (x2 - x1) * (Y - y2)) / d
    w1 = ((y2 - y0) * (X - x2) + (x0 - x2) * (Y - y2)) / d
    w2_ = 1 - w0 - w1
    a2 = abs(d) * 0.5
    lmax = np.sqrt(max((x1 - x0) ** 2 + (y1 - y0) ** 2, (x2 - x1) ** 2 + (y2 - y1) ** 2, (x0 - x2) ** 2 + (y0 - y2) ** 2, 1e-6))
    tol = min(0.25, 1.5 * lmax / max(2 * a2, 1e-6))
    m = (w0 >= -tol) & (w1 >= -tol) & (w2_ >= -tol)
    if not m.any():
        continue
    ww = np.stack([w0[m], w1[m], w2_[m]], 1)
    ww = np.clip(ww, 0, 1); ww /= ww.sum(1, keepdims=True)
    pc = ww @ P2[TT[i]]
    nc = ww @ N2[TT[i]].astype(np.float64)
    nc /= np.maximum(np.linalg.norm(nc, axis=1, keepdims=True), 1e-9)
    TEX[miny:maxy + 1, minx:maxx + 1][m] = surf_col(pc, nc)
    filled[miny:maxy + 1, minx:maxx + 1][m] = True
    if i % 12000 == 0:
        log('  baked tri', i, '/', len(TT), '%.1fs' % (time.time() - t0))
log('baked texels', int(filled.sum()), 'of', RES * RES, '%.1fs' % (time.time() - t0))
TEX_ = TEX.copy(); Fm = filled.copy()
for _ in range(4):
    acc = np.zeros_like(TEX_); cnt = np.zeros(Fm.shape, np.float32)
    for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
        sh = np.roll(TEX_, (dy, dx), (0, 1)); sf = np.roll(Fm, (dy, dx), (0, 1)).astype(np.float32)
        acc += sh * sf[:, :, None]; cnt += sf
    newf = (~Fm) & (cnt > 0)
    TEX_[newf] = acc[newf] / cnt[newf][:, None]
    Fm = Fm | newf
from PIL import Image
png_buf = io.BytesIO()
Image.fromarray((np.clip(TEX_, 0, 1) * 255 + 0.5).astype(np.uint8), 'RGB').save(png_buf, format='PNG', optimize=False)
png_bytes = png_buf.getvalue()
Image.fromarray((np.clip(TEX_, 0, 1) * 255 + 0.5).astype(np.uint8), 'RGB').save(f'{ROOT}/work/previews/skin_v16_basecolor.png')
log('texture png', len(png_bytes), 'bytes')

# ---------------------------------------------------------------- write GLB
from pygltflib import (GLTF2, Scene, Node, Mesh, Primitive, Attributes, Accessor, BufferView, Material,
                       PbrMetallicRoughness, Texture, Image as GImage, Sampler, TextureInfo, Buffer, Asset)
blob = bytearray(); bvs = []; accs = []


def add(arr, ctype, atype, target=None, minmax=False, normalized=False):
    global blob
    while len(blob) % 4:
        blob.append(0)
    off = len(blob); b = np.ascontiguousarray(arr).tobytes(); blob += b
    bvs.append(BufferView(buffer=0, byteOffset=off, byteLength=len(b), target=target))
    a = Accessor(bufferView=len(bvs) - 1, componentType=ctype, count=len(arr), type=atype)
    if normalized:
        a.normalized = True
    if minmax:
        a.min = arr.min(0).tolist(); a.max = arr.max(0).tolist()
    accs.append(a); return len(accs) - 1


V2 = P2.astype(np.float32); UVf = UV.astype(np.float32)
C2 = np.zeros((len(V2), 4), np.uint8) + 255
Aidx = Attributes(
    POSITION=add(V2, 5126, 'VEC3', 34962, True),
    NORMAL=add(N2, 5126, 'VEC3', 34962),
    TEXCOORD_0=add(UVf, 5126, 'VEC2', 34962),
    COLOR_0=add(C2, 5121, 'VEC4', 34962, normalized=True),
    JOINTS_0=add(J2.astype(np.uint16), 5123, 'VEC4', 34962),
    WEIGHTS_0=add(W2.astype(np.float32), 5126, 'VEC4', 34962),
)
ind = add(T2.reshape(-1).astype(np.uint32), 5125, 'SCALAR', 34963)
while len(blob) % 4:
    blob.append(0)
img_off = len(blob); blob += png_bytes
bvs.append(BufferView(buffer=0, byteOffset=img_off, byteLength=len(png_bytes)))
img_idx = len(bvs) - 1
g = GLTF2(asset=Asset(version='2.0', generator='the-cell skin v16 (clean body + school hands + head shift)'),
          scene=0, scenes=[Scene(nodes=[0])],
          nodes=[Node(name='NPC_Skin', mesh=0)],
          meshes=[Mesh(name='NPC_Skin', primitives=[Primitive(attributes=Aidx, indices=ind, mode=4, material=0)])],
          materials=[Material(name='NPC_Skin_Solid',
                              pbrMetallicRoughness=PbrMetallicRoughness(baseColorFactor=[1, 1, 1, 1],
                                                                         baseColorTexture=TextureInfo(index=0),
                                                                         metallicFactor=0.0, roughnessFactor=0.72),
                              doubleSided=False)],
          textures=[Texture(source=0, sampler=0)],
          images=[GImage(bufferView=img_idx, mimeType='image/png', name='npc_skin_basecolor')],
          samplers=[Sampler(magFilter=9729, minFilter=9987, wrapS=33071, wrapT=33071)],
          accessors=accs, bufferViews=bvs, buffers=[Buffer(byteLength=len(blob))])
g.set_binary_blob(bytes(blob))
g.save_binary(DEST)
log('wrote', DEST, os.path.getsize(DEST), 'bytes; verts', len(V2), 'tris', len(T2), 'total %.1fs' % (time.time() - t00))
