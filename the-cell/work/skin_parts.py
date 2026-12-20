#!/usr/bin/env python3
"""Build the parts of the new one-piece skin (v3):
  body  : voxel parity re-mesh of the old one-piece skin (torso, arms, legs) - smooth, closed
  head  : local 1.2 mm re-mesh of the old skin head (keeps face shape)
  hands : local 1.2 mm re-mesh of each old skin hand (keeps fingers)
  feet  : procedural smooth feet (SDF primitives) under each shin
Output: work/out/parts.npz {body:[V,F], head:[V,F], handL:[V,F], handR:[V,F], footL:[V,F], footR:[V,F]}
"""
import os, sys, time
import numpy as np
import scipy.ndimage as ndi
from skimage import measure
import trimesh
from trimesh.ray.ray_triangle import RayMeshIntersector

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import skin_tools as st

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = f'{ROOT}/work/out'


def log(*a):
    print(*a, flush=True)


def parity_remesh(P, T, lo, hi, vox, sigma, iso=0.5, x_start=None, label='', close_vox=0, regions=None, blobs=None, region_close=None):
    """Even-odd x-ray parity occupancy -> gaussian blur -> marching cubes (outward oriented)."""
    t0 = time.time()
    bm = trimesh.Trimesh(P, T, process=False)
    rmi = RayMeshIntersector(bm)
    lo = np.asarray(lo, float); hi = np.asarray(hi, float)
    dims = np.ceil((hi - lo) / vox).astype(int) + 1
    nx, ny, nz = [int(x) for x in dims]
    xs = lo[0] + np.arange(nx) * vox
    ys = lo[1] + np.arange(ny) * vox
    zs = lo[2] + np.arange(nz) * vox
    rng = np.random.default_rng(3)
    jy = ys + rng.uniform(-0.25, 0.25, ny) * vox
    jz = zs + rng.uniform(-0.25, 0.25, nz) * vox
    JY, JZ = np.meshgrid(jy, jz, indexing='ij')
    x0 = (lo[0] - 0.08) if x_start is None else x_start
    orig = np.stack([np.full(JY.size, x0), JY.ravel(), JZ.ravel()], 1)
    dirs = np.tile(np.array([[1.0, 0.0, 0.0]]), (len(orig), 1))
    loc, ir, it = rmi.intersects_location(orig, dirs, multiple_hits=True)
    hitx = loc[:, 0]
    order = np.lexsort((hitx, ir))
    hitx = hitx[order]; ir = ir[order]
    bounds = np.searchsorted(ir, np.arange(len(orig) + 1))
    # per-column parity (vectorised: repeat xs for each crossing is simpler with searchsorted)
    occ = np.zeros((len(orig), nx), np.uint8)
    for c in range(len(orig)):
        a, b = bounds[c], bounds[c + 1]
        if b - a < 1:
            continue
        xs_c = hitx[a:b]
        occ[c] = np.searchsorted(xs_c, xs, side='left') & 1
    occ = occ.T.reshape(nx, ny, nz)
    if close_vox:
        # morphological closing: seals the mouths of narrow caves / gaps (chest notch, hip creases)
        st3 = ndi.generate_binary_structure(3, 1)
        occ = ndi.binary_dilation(occ.astype(bool), structure=st3, iterations=close_vox)
        occ = ndi.binary_erosion(occ, structure=st3, iterations=close_vox)
        occ = occ.astype(np.uint8)
    Xg = xs[:, None, None]; Yg = ys[None, :, None]; Zg = zs[None, None, :]
    if region_close:
        # region-restricted morphological closing with a ball: fills concavities / gaps narrower
        # than 2r inside the box, leaves the outer silhouette alone
        for (rlo, rhi, rv) in region_close:
            i0 = max(0, int(np.floor((rlo[0] - lo[0]) / vox)) - rv); i1 = min(nx, int(np.ceil((rhi[0] - lo[0]) / vox)) + rv + 1)
            j0 = max(0, int(np.floor((rlo[1] - lo[1]) / vox)) - rv); j1 = min(ny, int(np.ceil((rhi[1] - lo[1]) / vox)) + rv + 1)
            k0 = max(0, int(np.floor((rlo[2] - lo[2]) / vox)) - rv); k1 = min(nz, int(np.ceil((rhi[2] - lo[2]) / vox)) + rv + 1)
            g = np.arange(-rv, rv + 1)
            GX, GY, GZ = np.meshgrid(g, g, g, indexing='ij')
            ball = (GX ** 2 + GY ** 2 + GZ ** 2) <= rv * rv
            sub = occ[i0:i1, j0:j1, k0:k1].astype(bool)
            cl = ndi.binary_closing(np.pad(sub, rv, mode='edge'), structure=ball)[rv:-rv, rv:-rv, rv:-rv]
            bi0 = max(0, int(np.ceil((rlo[0] - lo[0]) / vox))); bi1 = min(nx, int(np.floor((rhi[0] - lo[0]) / vox)) + 1)
            bj0 = max(0, int(np.ceil((rlo[1] - lo[1]) / vox))); bj1 = min(ny, int(np.floor((rhi[1] - lo[1]) / vox)) + 1)
            bk0 = max(0, int(np.ceil((rlo[2] - lo[2]) / vox))); bk1 = min(nz, int(np.floor((rhi[2] - lo[2]) / vox)) + 1)
            occ[bi0:bi1, bj0:bj1, bk0:bk1] = cl[bi0 - i0:bi1 - i0, bj0 - j0:bj1 - j0, bk0 - k0:bk1 - k0]
            log('    region close %s r=%d vox' % (str(rlo), rv))
    if blobs:
        # explicit solid fill blobs (close the sternal pit / crotch gap of the old skin)
        for (cen, rad) in blobs:
            e = ((Xg - cen[0]) / rad[0]) ** 2 + ((Yg - cen[1]) / rad[1]) ** 2 + ((Zg - cen[2]) / rad[2]) ** 2
            occ = np.maximum(occ, (e < 1.0).astype(np.uint8))
    Fld = ndi.gaussian_filter(occ.astype(np.float32), sigma)
    if regions:
        for (rlo, rhi, rsig) in regions:
            mreg = ((Xg >= rlo[0]) & (Xg <= rhi[0]) & (Yg >= rlo[1]) & (Yg <= rhi[1]) & (Zg >= rlo[2]) & (Zg <= rhi[2]))
            Fb = ndi.gaussian_filter(Fld, rsig)
            Fld = np.where(mreg, Fb, Fld)
    V, Fc, Nn, _ = measure.marching_cubes(Fld, level=iso, spacing=(vox, vox, vox))
    V = V + lo[None, :]
    Fc = Fc.astype(np.int64)
    # outward = -grad(occupancy)
    c = V[Fc].mean(1)
    ci = (c - lo) / vox
    g = np.stack([ndi.map_coordinates(Fld, [ci[:, 0] + 0.7, ci[:, 1], ci[:, 2]], order=1, mode='nearest') - ndi.map_coordinates(Fld, [ci[:, 0] - 0.7, ci[:, 1], ci[:, 2]], order=1, mode='nearest'),
                  ndi.map_coordinates(Fld, [ci[:, 0], ci[:, 1] + 0.7, ci[:, 2]], order=1, mode='nearest') - ndi.map_coordinates(Fld, [ci[:, 0], ci[:, 1] - 0.7, ci[:, 2]], order=1, mode='nearest'),
                  ndi.map_coordinates(Fld, [ci[:, 0], ci[:, 1], ci[:, 2] + 0.7], order=1, mode='nearest') - ndi.map_coordinates(Fld, [ci[:, 0], ci[:, 1], ci[:, 2] - 0.7], order=1, mode='nearest')], 1)
    g /= np.maximum(np.linalg.norm(g, axis=1, keepdims=True), 1e-9)
    fn2 = np.cross(V[Fc[:, 1]] - V[Fc[:, 0]], V[Fc[:, 2]] - V[Fc[:, 0]])
    flip = (fn2 * g).sum(1) > 0
    Fc[flip] = Fc[flip][:, [0, 2, 1]]
    nc = ndi.label(occ, structure=np.ones((3, 3, 3)))[1]
    log('  %s: grid %s occ %.1f%% -> verts %d tris %d (%.1fs)' % (label, dims.tolist(), 100 * occ.mean(), len(V), len(Fc), time.time() - t0))
    return V, Fc


def largest_comp(V, F, min_frac=0.25):
    import scipy.sparse as sp
    from scipy.sparse.csgraph import connected_components
    n = len(V)
    e = np.concatenate([F[:, [0, 1]], F[:, [1, 2]], F[:, [2, 0]]])
    nc, lab = connected_components(sp.coo_matrix((np.ones(len(e)), (e[:, 0], e[:, 1])), shape=(n, n)), directed=False)
    u, c = np.unique(lab, return_counts=True)
    keep = u[c > c.max() * min_frac]
    fm = np.isin(lab[F[:, 0]], keep)
    F = F[fm]
    used = np.unique(F)
    rm = -np.ones(len(V), np.int64); rm[used] = np.arange(len(used))
    return V[used], rm[F]


def cut_faces(V, F, face_mask):
    F = F[face_mask]
    used = np.unique(F)
    rm = -np.ones(len(V), np.int64); rm[used] = np.arange(len(used))
    return V[used], rm[F]


def smooth_verts(V, F, iters=1, lam=0.4):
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


def main():
    A = np.load(f'{OUT}/skin_main.npz')
    P = A['P'].astype(np.float64); T = A['T'].astype(np.int64)
    c = P[T].mean(1)
    parts = {}

    # ---------------- BODY (torso + arms + legs) ----------------
    log('body remesh...')
    fm = (c[:, 1] > 0.12) & (c[:, 1] < 1.53)
    regs = [([-0.12, 1.32, -0.18], [0.12, 1.54, 0.03], 1.8),      # sternal notch / neck base
            ([-0.22, 0.76, -0.18], [0.22, 0.99, 0.21], 1.8),      # hips / groin creases
            ([-0.37, 0.40, -0.18], [0.37, 0.62, 0.21], 1.6),      # knees
            ([-0.37, 1.20, -0.18], [0.37, 1.33, 0.21], 1.5)]      # chest
    rclose = [([-0.13, 1.31, -0.18], [0.13, 1.54, 0.02], 9),      # sternal pit (2.2 cm mouth)
              ([-0.21, 0.76, -0.18], [0.21, 0.99, 0.21], 7)]      # crotch gap + hip creases
    # fills are kept FLUSH with the chest line (front z -0.09..-0.098, never proud of the pecs at -0.116)
    # so the upper chest is one smooth surface: no overhanging bib edge, no pocket under the neck cuff
    blobs = [((0.0, 1.265, 0.005), (0.062, 0.060, 0.122)),      # lower sternum plate flush with the pecs (closes the keyhole tail y 1.22-1.32)
             ((-0.03, 1.325, 0.0), (0.075, 0.060, 0.105)),      # fills the old skin's asymmetric dent on its right (-x) upper sternum
             ((0.0, 1.365, -0.028), (0.088, 0.082, 0.064)),      # lower sternum fill
             ((0.0, 1.405, -0.012), (0.125, 0.085, 0.086)),     # upper-chest / clavicle yoke
             ((0.0, 1.460, -0.030), (0.080, 0.040, 0.058))]      # throat fill up to the neck base
    V, F = parity_remesh(P, T[fm], [-0.37, 0.10, -0.17], [0.37, 1.56, 0.21], 0.0025, 1.2, 0.5, label='body', close_vox=2, regions=regs, region_close=rclose, blobs=blobs)
    V, F = largest_comp(V, F, 0.2)
    # tapers so the body tube hides inside the grafted cuffs (neck / wrists / ankles)
    y = V[:, 1]
    # neck: shrink only the neck column (around the neck axis), never the chest front
    k = np.clip((y - 1.43) / 0.08, 0, 1) * 0.30
    rn = np.sqrt(V[:, 0] ** 2 + (V[:, 2] - 0.015) ** 2)
    w = np.clip((0.105 - rn) / 0.03, 0, 1)
    s = 1 - k * w
    V[:, 0] *= s; V[:, 2] = 0.015 + (V[:, 2] - 0.015) * s
    # wrists: xz shrink toward the arm axis (x = +-0.1863, z = 0)
    ax = np.where(V[:, 0] > 0, 0.1863, -0.1863)
    k = np.clip((1.05 - y) / 0.12, 0, 1) * np.clip((y - 0.80) / 0.05, 0, 1) * 0.22
    arm = np.abs(V[:, 0]) > 0.21
    V[arm, 0] = ax[arm] + (V[arm, 0] - ax[arm]) * (1 - k[arm])
    V[arm, 2] = V[arm, 2] * (1 - k[arm])
    # ankles: shrink toward the leg axis
    ax = np.where(V[:, 0] > 0, 0.0956, -0.0956)
    k = np.clip((0.24 - y) / 0.10, 0, 1) * 0.25
    leg = (y < 0.24) & (np.abs(V[:, 0]) > 0.02)
    V[leg, 0] = ax[leg] + (V[leg, 0] - ax[leg]) * (1 - k[leg])
    V[leg, 2] = V[leg, 2] * (1 - k[leg])
    fc = V[F].mean(1)
    in_body = (fc[:, 1] > 0.15) & (fc[:, 1] < 1.485) & ~((fc[:, 1] < 0.915) & (np.abs(fc[:, 0]) > 0.22))
    parts['body'] = cut_faces(V, F, in_body)
    log('  body piece', parts['body'][0].shape, parts['body'][1].shape)

    # ---------------- HEAD (raw old-skin head: keeps the sculpted face) ----------------
    # keep the sculpted head + jaw + neck column only (the old skin's collar flaps at y 1.45-1.52
    # were the broken chest edge; the remeshed body provides the collar)
    Vh, Fh = cut_faces(P, T, (c[:, 1] > 1.52) | ((c[:, 1] > 1.482) & (np.abs(c[:, 0]) < 0.066)))
    # pull the neck cuff slightly inward so its rim tucks behind the body's throat/collar surface
    k = np.clip((1.525 - Vh[:, 1]) / 0.043, 0, 1) * 0.045
    Vh[:, 0] *= (1 - k); Vh[:, 2] *= (1 - k)
    parts['head'] = (Vh, Fh)
    log('  head piece', parts['head'][0].shape, parts['head'][1].shape)

    # ---------------- HANDS (local 1.2 mm remesh of the raw hand: keeps fingers) ----------------
    for side, sgn in (('handR', -1), ('handL', 1)):        # +x = gltf Left side
        log(side, 'remesh...')
        fm = (sgn * c[:, 0] > 0.10) & (c[:, 1] > 0.60) & (c[:, 1] < 0.98)
        lo = [min(sgn * 0.08, sgn * 0.375), 0.62, -0.13]; hi = [max(sgn * 0.08, sgn * 0.375), 1.00, 0.06]
        V, F = parity_remesh(P, T[fm], lo, hi, 0.0012, 0.75, 0.5, label=side)
        V, F = largest_comp(V, F, 0.25)
        fc = V[F].mean(1)
        parts[side] = cut_faces(V, F, (fc[:, 1] < 0.955) & (sgn * fc[:, 0] > 0.215))

    # ---------------- FEET (procedural SDF) ----------------
    log('feet...')
    # shin radius from the body piece near y=0.17
    bV, bF = parts['body']
    for side, sgn in (('footR', -1), ('footL', 1)):
        sel = (np.abs(bV[:, 1] - 0.165) < 0.012) & (sgn * bV[:, 0] > 0.02)
        x0 = float(np.median(bV[sel, 0])); z0 = float(np.median(bV[sel, 2]))
        rsh = float(np.percentile(np.hypot(bV[sel, 0] - x0, bV[sel, 2] - z0), 97))
        log('  %s shin centre (%.4f, %.4f) r=%.4f' % (side, x0, z0, rsh))
        # local grid
        lo = np.array([x0 - 0.085, -0.01, -0.17]); hi = np.array([x0 + 0.085, 0.24, 0.12])
        vox = 0.0015
        xs = lo[0] + np.arange(int(np.ceil((hi[0] - lo[0]) / vox)) + 1) * vox
        ys = lo[1] + np.arange(int(np.ceil((hi[1] - lo[1]) / vox)) + 1) * vox
        zs = lo[2] + np.arange(int(np.ceil((hi[2] - lo[2]) / vox)) + 1) * vox
        X, Y, Z = np.meshgrid(xs, ys, zs, indexing='ij')
        # mirror so that +u is the inner (medial) side and the big toe sits on it
        inner = -sgn * (X - x0)        # + toward body midline
        fwd = -(Z - 0.0)               # + toward toes (front = -z)
        def smin(a, b, k=0.02):
            h = np.clip(0.5 + 0.5 * (b - a) / k, 0, 1)
            return b * (1 - h) + a * h - k * h * (1 - h)
        def ell(px, py, pz, rx, ry, rz):
            qx = (px - (X * 0 + 0))  # placeholder
            return None
        d = np.full(X.shape, 1e3, np.float64)
        # shin tube (slightly wider than the body piece -> covers the leg end)
        rr = rsh * 1.06 + 0.002
        r = np.hypot(X - x0, Z - z0) - rr
        r = np.maximum(r, np.maximum(0.135 - Y, Y - 0.30))
        d = smin(d, r, 0.01)
        # ankle ball + heel
        d = smin(d, (np.sqrt(((X - x0) / 0.040) ** 2 + ((Y - 0.080) / 0.050) ** 2 + ((Z - z0 - 0.004) / 0.050) ** 2) - 1) * 0.040, 0.025)
        d = smin(d, np.sqrt((X - x0) ** 2 + (Y - 0.034) ** 2 + (Z - 0.048) ** 2) - 0.033, 0.025)
        # foot body (elongated ellipsoid from heel to ball, slightly wider at the ball)
        cx = X - (x0 + sgn * 0.000)
        tz = np.clip((-(Z) + 0.02) / 0.11, -1.2, 1.6)        # -1 at heel.. + at toes
        wfac = 0.036 + 0.010 * np.clip((tz + 0.3) / 1.0, 0, 1)
        q = np.sqrt((cx / wfac) ** 2 + ((Y - 0.032) / 0.031) ** 2 + ((Z + 0.022) / 0.077) ** 2) - 1.0
        d = smin(d, q * 0.036, 0.02)
        # toes: 5 capsules across the ball (inner = big toe)
        tx = np.array([0.031, 0.014, -0.002, -0.017, -0.030])     # inner coordinate (+ = medial)
        tr = np.array([0.0125, 0.0100, 0.0092, 0.0088, 0.0080])
        tz0 = np.array([-0.092, -0.096, -0.098, -0.096, -0.090])
        tz1 = np.array([-0.138, -0.136, -0.132, -0.126, -0.118])
        for i in range(5):
            ax_ = -sgn * tx[i] + x0            # back to world x offset
            # distance to a segment from (ax_, 0.024, tz0) to (ax_, 0.022, tz1)
            p0x, p0y, p0z = ax_, 0.023, tz0[i]
            p1x, p1y, p1z = ax_, 0.020, tz1[i]
            vx_ = p1x - p0x; vy_ = p1y - p0y; vz_ = p1z - p0z
            wx_ = X - p0x; wy_ = Y - p0y; wz_ = Z - p0z
            t = np.clip((wx_ * vx_ + wy_ * vy_ + wz_ * vz_) / (vx_ * vx_ + vy_ * vy_ + vz_ * vz_), 0, 1)
            dist = np.sqrt((wx_ - t * vx_) ** 2 + (wy_ - t * vy_) ** 2 + (wz_ - t * vz_) ** 2) - tr[i]
            d = smin(d, dist, 0.010)
        # flat sole
        d = np.maximum(d, 0.003 - Y)
        occ = (d < 0).astype(np.float32)
        Fld = ndi.gaussian_filter(occ, 0.9)
        V, Fc, _, _ = measure.marching_cubes(Fld, level=0.5, spacing=(vox, vox, vox))
        V = V + lo[None, :]; Fc = Fc.astype(np.int64)
        # orient: outward = -grad(occ)
        cc = V[Fc].mean(1); ci = (cc - lo) / vox
        g = np.stack([ndi.map_coordinates(Fld, [ci[:, 0] + 0.7, ci[:, 1], ci[:, 2]], order=1, mode='nearest') - ndi.map_coordinates(Fld, [ci[:, 0] - 0.7, ci[:, 1], ci[:, 2]], order=1, mode='nearest'),
                      ndi.map_coordinates(Fld, [ci[:, 0], ci[:, 1] + 0.7, ci[:, 2]], order=1, mode='nearest') - ndi.map_coordinates(Fld, [ci[:, 0], ci[:, 1] - 0.7, ci[:, 2]], order=1, mode='nearest'),
                      ndi.map_coordinates(Fld, [ci[:, 0], ci[:, 1], ci[:, 2] + 0.7], order=1, mode='nearest') - ndi.map_coordinates(Fld, [ci[:, 0], ci[:, 1], ci[:, 2] - 0.7], order=1, mode='nearest')], 1)
        fn2 = np.cross(V[Fc[:, 1]] - V[Fc[:, 0]], V[Fc[:, 2]] - V[Fc[:, 0]])
        flip = (fn2 * g).sum(1) > 0
        Fc[flip] = Fc[flip][:, [0, 2, 1]]
        V, Fc = largest_comp(V, Fc, 0.3)
        parts[side] = (V, Fc)
        log('  %s: verts %d tris %d' % (side, len(V), len(Fc)))

    save = {}
    for k, v in parts.items():
        save[k + '_V'] = v[0].astype(np.float32); save[k + '_F'] = v[1].astype(np.int32)
    np.savez(f'{OUT}/parts.npz', **save)
    log('saved parts:', {k: (len(v[0]), len(v[1])) for k, v in parts.items()})
    for k, (V, F) in parts.items():
        st.render(V.astype(float), F.astype(int), f'{ROOT}/work/previews/part_{k}.png', size=(560, 620), yaw=np.pi, target=(V.astype(float).min(0) + V.astype(float).max(0)) / 2, half=max((V.astype(float).max(0) - V.astype(float).min(0)).max() / 2 * 1.1, 0.05), backface_off=True)


if __name__ == '__main__':
    main()
