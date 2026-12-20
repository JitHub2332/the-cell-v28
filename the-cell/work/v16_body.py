"""v16 skin rebuild — stage 1: clean closed body (hybrid).

Source shape: the current shipped skin's body shell (the smooth torso / back / arms / thighs of
the v12 build). Steps:
  1. biggest shell -> pymeshfix (seals the ragged cuffs) -> even-odd x-ray parity at 2.5 mm
  2. cut the volume: hands (|x| > 0.20 & y < 0.965), neck top (y > 1.50), leg bottom (y < 0.14)
  3. closing by a ball r = 6 vox (15 mm): seals the double-wall gaps / ragged patches
  4. hybrid procedural volume replaces the damaged zones of the old suit:
       - hips / pelvis (y 0.86..1.085, |x| < 0.19): superellipse block blended to the measured
         waist at the top and the measured thighs at the bottom
       - legs below the knee seam (y < 0.66): elliptical capsule legs (knee, calf, ankle)
  5. fill holes, largest component, blur 1.9 vox, marching cubes, orient
  6. thin the neck + bend its top forward, relax
Writes work/out/v16_body_raw.npz {V, F}.
"""
import os, sys, time
import numpy as np
import scipy.ndimage as ndi
from skimage import measure
import trimesh
from trimesh.ray.ray_triangle import RayMeshIntersector
import scipy.sparse as sp
from scipy.sparse.csgraph import connected_components

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import skin_tools as st

OUT = f'{ROOT}/work/out'
VOX = 0.0025
RCLOSE = 6
BLUR = 1.9
LO = np.array([-0.30, 0.09, -0.17]); HI = np.array([0.30, 1.53, 0.17])


def log(*a): print(*a, flush=True)


def sm(t):
    t = np.clip(t, 0.0, 1.0); return t * t * (3 - 2 * t)


t0 = time.time()
A, T, j = st.mesh(f'{ROOT}/game/assets/npc_skin_solid.glb', 'NPC_Skin')
P = A['POSITION'].astype(np.float64); T = T.astype(np.int64)
key = np.round(P * 1e5).astype(np.int64); uq, inv = np.unique(key, axis=0, return_inverse=True)
wid = np.asarray(inv).reshape(-1); n = len(uq); Tw = wid[T]
e = np.concatenate([Tw[:, [0, 1]], Tw[:, [1, 2]], Tw[:, [2, 0]]])
nc, lab = connected_components(sp.coo_matrix((np.ones(len(e)), (e[:, 0], e[:, 1])), shape=(n, n)), directed=False)
fs = lab[Tw[:, 0]]; ct = np.bincount(fs)
m = fs == int(np.argmax(ct))
Vw = uq / 1e5; Twb = Tw[m]
from pymeshfix import MeshFix
mf = MeshFix(Vw.astype(np.float64), Twb.astype(np.int32)); mf.repair()
Vr = np.asarray(mf.points, dtype=np.float64); Fr = np.asarray(mf.faces, dtype=np.int64)
log('shell tris %d -> pymeshfix tris %d verts %d (%.1fs)' % (len(Twb), len(Fr), len(Vr), time.time() - t0))
bm = trimesh.Trimesh(Vr, Fr, process=False)
rmi = RayMeshIntersector(bm)
dims = np.ceil((HI - LO) / VOX).astype(int) + 1
nx, ny, nz = [int(v) for v in dims]
xs = LO[0] + np.arange(nx) * VOX; ys = LO[1] + np.arange(ny) * VOX; zs = LO[2] + np.arange(nz) * VOX
rng_ = np.random.default_rng(5)
jy = ys + rng_.uniform(-0.3, 0.3, ny) * VOX
jz = zs + rng_.uniform(-0.3, 0.3, nz) * VOX
JY, JZ = np.meshgrid(jy, jz, indexing='ij')
ncol = JY.size
orig = np.stack([np.full(ncol, LO[0] - 0.10), JY.ravel(), JZ.ravel()], 1)
dirs = np.tile(np.array([[1.0, 0.0, 0.0]]), (ncol, 1))
loc, ir, it = rmi.intersects_location(orig, dirs, multiple_hits=True)
order = np.lexsort((loc[:, 0], ir)); hitx = loc[order, 0]; ir = ir[order]
bounds = np.searchsorted(ir, np.arange(ncol + 1))
occ = np.zeros((ncol, nx), np.uint8)
for c in range(ncol):
    a, b = bounds[c], bounds[c + 1]
    if b - a < 1: continue
    occ[c] = (np.searchsorted(hitx[a:b], xs, side='left') & 1)
occ = occ.T.reshape(nx, ny, nz).astype(bool)
Xg = xs[:, None, None]; Yg = ys[None, :, None]
occ &= ~(((np.abs(Xg) > 0.20) & (Yg < 0.965)) | (Yg < 0.14) | (Yg > 1.50))
log('parity occupancy %.1f%% after cut (%.1fs)' % (100 * occ.mean(), time.time() - t0))


def close_edt(vol, r):
    dil = ndi.distance_transform_edt(~vol) <= r
    return ndi.distance_transform_edt(dil) > r


closed = close_edt(occ, RCLOSE)
closed = ndi.binary_fill_holes(closed)
lab_, n_ = ndi.label(closed); sz_ = np.bincount(lab_.ravel()); sz_[0] = 0
closed = lab_ == int(np.argmax(sz_))
# the old suit is hollow in the trunk (inner lining from the hips up to the waist): fill every
# (x, y) row between its front-most and back-most solid voxel inside the trunk box
ix0 = int((-0.19 - LO[0]) / VOX); ix1 = int((0.19 - LO[0]) / VOX) + 1
iy0 = int((0.84 - LO[1]) / VOX); iy1 = int((1.16 - LO[1]) / VOX) + 1
sub = closed[ix0:ix1, iy0:iy1, :].copy()
anyz = sub.any(axis=2)
zmin = sub.argmax(axis=2); zmax = sub.shape[2] - 1 - sub[:, :, ::-1].argmax(axis=2)
zz = np.arange(sub.shape[2])[None, None, :]
span = anyz[:, :, None] & (zz >= zmin[:, :, None]) & (zz <= zmax[:, :, None])
closed[ix0:ix1, iy0:iy1, :] |= span
log('trunk row fill: +%.2fM vox (%.1fs)' % ((span & ~sub).sum() / 1e6, time.time() - t0))
F_orig = ndi.gaussian_filter(closed.astype(np.float32), BLUR)
log('orig field ready (%.1fs)' % (time.time() - t0))

# ---- calibrate from the original occupancy
def band(y0, y1, x0=-1, x1=1):
    iy0, iy1 = int((y0 - LO[1]) / VOX), int((y1 - LO[1]) / VOX)
    ix0, ix1 = int((x0 - LO[0]) / VOX), int((x1 - LO[0]) / VOX)
    return ix0, closed[ix0:ix1, iy0:iy1, :]

ix0, bw = band(1.075, 1.105, -0.172, 0.172)
ix = ix0 + np.where(bw.any(axis=(1, 2)))[0]; iz = np.where(bw.any(axis=(0, 1)))[0]
ax_w = max(abs(xs[ix[0]]), abs(xs[ix[-1]])); az_w = (zs[iz[-1]] - zs[iz[0]]) / 2; zc_w = (zs[iz[-1]] + zs[iz[0]]) / 2
ix0, bl = band(0.705, 0.735, 0.004, 0.23)
ix = ix0 + np.where(bl.any(axis=(1, 2)))[0]; iz = np.where(bl.any(axis=(0, 1)))[0]
cx_t = (xs[ix[-1]] + xs[ix[0]]) / 2; rx_t = (xs[ix[-1]] - xs[ix[0]]) / 2
rz_t = (zs[iz[-1]] - zs[iz[0]]) / 2; zc_t = (zs[iz[-1]] + zs[iz[0]]) / 2
log('calib: waist ax %.3f az %.3f zc %.3f | thigh@0.72 cx %.3f rx %.3f rz %.3f zc %.3f' % (ax_w, az_w, zc_w, cx_t, rx_t, rz_t, zc_t))

# ---- procedural volumes (voxel coordinates): field = blurred indicator, blended by crossfade
X = xs[:, None, None]; Y = ys[None, :, None]; Z = zs[None, None, :]
# pelvis block: superellipse rows (y, ax, az, zc, n)
rows = [(0.64, rx_t * 0.93 + cx_t + 0.004, rz_t * 0.95, zc_t, 2.0),
        (0.70, rx_t + cx_t + 0.004, rz_t * 1.03, zc_t, 2.0),
        (0.78, rx_t + cx_t + 0.006, rz_t * 1.20, zc_t + 0.002, 2.0),
        (0.86, ax_w * 1.085, az_w * 0.825, zc_w + 0.016, 2.0),
        (0.93, ax_w * 1.115, az_w * 0.930, zc_w + 0.015, 2.0),
        (0.99, ax_w * 1.120, az_w * 0.965, zc_w + 0.014, 2.0),
        (1.035, ax_w * 1.060, az_w * 0.982, zc_w + 0.008, 2.0),
        (1.09, ax_w * 1.010, az_w * 1.000, zc_w, 2.0),
        (1.14, ax_w * 1.030, az_w * 1.012, zc_w, 2.0)]
ry = np.array([r_[0] for r_ in rows]); rax = np.interp(ys, ry, [r_[1] for r_ in rows]); raz = np.interp(ys, ry, [r_[2] for r_ in rows])
rzc = np.interp(ys, ry, [r_[3] for r_ in rows]); rn = np.interp(ys, ry, [r_[4] for r_ in rows])
with np.errstate(divide='ignore'):
    er = (np.abs(X) / rax[None, :, None]) ** rn[None, :, None] + (np.abs(Z - rzc[None, :, None]) / raz[None, :, None]) ** rn[None, :, None]
pelvis = er < 1.0
pelvis &= (Y >= 0.63) & (Y <= 1.14) & (np.abs(X) < 0.192)
crotch = (np.abs(X) < 0.0075 * sm((0.845 - Y) / 0.045) + 0.0015 * sm((0.89 - Y) / 0.02)) & (Y < 0.89)
pelvis &= ~crotch

# leg capsules: profile (y, rx, rz, dz) relative to the measured thigh at 0.72
lrows = [(0.12, 0.50, 0.52, 0.010),
         (0.20, 0.455, 0.50, 0.012),
         (0.26, 0.465, 0.51, 0.013),
         (0.33, 0.62, 0.68, 0.014),
         (0.41, 0.77, 0.85, 0.011),
         (0.48, 0.72, 0.78, 0.002),
         (0.545, 0.70, 0.73, -0.006),
         (0.60, 0.79, 0.82, -0.004),
         (0.66, 0.90, 0.92, -0.001),
         (0.735, 1.00, 1.00, 0.0)]
ly = np.array([r_[0] for r_ in lrows]); lrx = np.interp(ys, ly, [r_[1] for r_ in lrows]) * rx_t; lrz = np.interp(ys, ly, [r_[2] for r_ in lrows]) * rz_t
lzc = np.interp(ys, ly, [r_[3] for r_ in lrows]) + zc_t
lcx = cx_t + (0.092 - cx_t) * sm((0.72 - ys) / 0.42)[:len(ys)]
legs = (((np.abs(X) - lcx[None, :, None]) / lrx[None, :, None]) ** 2 + ((Z - lzc[None, :, None]) / lrz[None, :, None]) ** 2) < 1.0
legs &= (Y >= 0.11) & (Y <= 0.735)
F_proc = ndi.gaussian_filter((pelvis | legs).astype(np.float32), BLUR)
log('proc field ready (%.1fs)' % (time.time() - t0))

# ---- crossfade: hip zone (|x| < 0.19 only: arms untouched), leg zone
wx = 1.0 - sm((np.abs(X) - 0.165) / 0.022)
t_hip = (1.0 - sm((Y - 1.045) / 0.095)) * sm((Y - 0.635) / 0.045) * wx
t_leg = 1.0 - sm((Y - 0.635) / 0.060)
t = np.maximum(t_hip, t_leg)
F = F_orig * (1.0 - t) + F_proc * t
F = np.clip(F + 0.25 * (t > 0) * 0.0, 0, 1)
solid = F
iy = int((0.98 - LO[1]) / VOX)
log('probe y=0.98, iz=68, ix 112..128: ' + ' '.join('%.2f' % F_orig[i, iy, 68] for i in range(112, 129)))
log('probe y=0.98, ix=120, iz 40..96 step 4: ' + ' '.join('%.2f' % F_orig[120, iy, i] for i in range(40, 97, 4)))
log('probe y=0.98, ix=110, iz 40..96 step 4: ' + ' '.join('%.2f' % F_orig[110, iy, i] for i in range(40, 97, 4)))
iy = int((1.20 - LO[1]) / VOX)
log('probe y=1.20, iz=68, ix 112..128: ' + ' '.join('%.2f' % F_orig[i, iy, 68] for i in range(112, 129)))
log('probe y=1.20, ix=120, iz 40..96 step 4: ' + ' '.join('%.2f' % F_orig[120, iy, i] for i in range(40, 97, 4)))
log('crossfade done, solid %.1f%% (%.1fs)' % (100 * (solid > 0.5).mean(), time.time() - t0))

Fld = solid


def sample(off):
    p = ci + np.array(off)[None, :]
    return ndi.map_coordinates(Fld, [p[:, 0], p[:, 1], p[:, 2]], order=1, mode='nearest')

V, Fc, _, _ = measure.marching_cubes(solid, level=0.5, spacing=(VOX, VOX, VOX))
V = V + LO[None, :]; Fc = Fc.astype(np.int64)
cc = V[Fc].mean(1); ci = (cc - LO) / VOX
g = np.stack([sample([0.7, 0, 0]) - sample([-0.7, 0, 0]), sample([0, 0.7, 0]) - sample([0, -0.7, 0]), sample([0, 0, 0.7]) - sample([0, 0, -0.7])], 1)
fn2 = np.cross(V[Fc[:, 1]] - V[Fc[:, 0]], V[Fc[:, 2]] - V[Fc[:, 0]])
flipf = (fn2 * g).sum(1) > 0
Fc[flipf] = Fc[flipf][:, [0, 2, 1]]
log('MC: verts %d tris %d (%.1fs)' % (len(V), len(Fc), time.time() - t0))

# ---- shaping: thin neck + bend top forward
x = V[:, 0]; y = V[:, 1]; z = V[:, 2]
k = sm((y - 1.375) / 0.080)
zc = -0.018 * sm((y - 1.39) / 0.09)
r_t = 0.0495 + 0.006 * sm((1.48 - y) / 0.05)          # 0.0495 at the top, 0.0555 at the base
dx = x; dz = z - zc
r = np.hypot(dx, dz) + 1e-9
rs = r / np.power(1.0 + (r / r_t) ** 4, 0.25)
r_new = r * (1 - k) + rs * k
V[:, 0] = dx * (r_new / r); V[:, 2] = zc + dz * (r_new / r)
e2 = np.concatenate([Fc[:, [0, 1]], Fc[:, [1, 2]], Fc[:, [2, 0]]])
Aadj = sp.coo_matrix((np.ones(len(e2)), (e2[:, 0], e2[:, 1])), shape=(len(V), len(V))).tocsr(); Aadj.data[:] = 1.0
deg = np.asarray(Aadj.sum(1)).ravel(); deg[deg == 0] = 1
Madj = sp.diags(1.0 / deg) @ Aadj
for _ in range(3):
    V = V + 0.4 * (Madj @ V - V)
log('body: verts %d tris %d bbox %s..%s' % (len(V), len(Fc), V.min(0).round(3), V.max(0).round(3)))
np.savez(f'{OUT}/v16_body_raw.npz', V=V.astype(np.float32), F=Fc.astype(np.int32))
log('saved v16_body_raw.npz (%.1fs)' % (time.time() - t0))
