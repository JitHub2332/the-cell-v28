"""v16 skin rebuild — stage 1b: complete body envelope from the 65k Z-Anatomy body (NPC_Body in
organs_v3 = the v3.1 'under' body). Every shell is closed with pymeshfix, oriented outward, then
voxelised by positive winding number (overlapping muscles add up), closed, blurred to skin
smoothness, marching cubes.
Writes work/out/v16_env.npz {V, F}.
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
BLUR = 2.5
LO = np.array([-0.36, 0.00, -0.17]); HI = np.array([0.36, 1.70, 0.17])

def log(*a): print(*a, flush=True)
t0 = time.time()
A, T, j = st.mesh(f'{ROOT}/work/backup_inner_v3/npc_organs_v3.glb', 'NPC_Body')
P = A['POSITION'].astype(np.float64); T = T.astype(np.int64)
# weld + drop degenerate faces
key = np.round(P * 1e5).astype(np.int64); uq, inv = np.unique(key, axis=0, return_inverse=True)
wid = np.asarray(inv).reshape(-1); Pw = uq / 1e5; Tw = wid[T]; n = len(uq)
import pymeshfix as pmf
mf = pmf.MeshFix(Pw.astype(np.float64), Tw.astype(np.int32)); mf.repair()
V = np.asarray(mf.points, dtype=np.float64); F = np.asarray(mf.faces, dtype=np.int64)
log('pymeshfix: verts %d -> %d tris %d -> %d (%.1fs)' % (len(Pw), len(V), len(Tw), len(F), time.time() - t0))
e = np.concatenate([F[:, [0, 1]], F[:, [1, 2]], F[:, [2, 0]]])
es = np.sort(e, 1); eu, cnt = np.unique(es, axis=0, return_counts=True)
nc, lab = connected_components(sp.coo_matrix((np.ones(len(e)), (e[:, 0], e[:, 1])), shape=(len(V), len(V))), directed=False)
fs = lab[F[:, 0]]
# orient each closed shell outward; keep only closed shells (no boundary edges)
open_sh = np.unique(lab[eu[cnt == 1][:, 0]])
keep = np.ones(len(F), bool); flip = np.zeros(len(F), bool); nk = 0
for k in range(nc):
    m = fs == k
    if k in open_sh: keep[m] = False; continue
    Vs = V[F[m]]; vol = np.einsum('ij,ij->i', Vs[:, 0], np.cross(Vs[:, 1], Vs[:, 2])).sum() / 6
    if abs(vol) < 1e-10: keep[m] = False; continue
    nk += 1
    if vol < 0: flip[m] = True
F = F[keep]; flip = flip[keep]; fs = fs[keep]
F[flip] = F[flip][:, [0, 2, 1]]
fn = np.cross(V[F[:, 1]] - V[F[:, 0]], V[F[:, 2]] - V[F[:, 0]])
sgn = np.sign(fn[:, 0])
log('closed shells %d (open dropped %d), tris %d' % (nk, len(open_sh), len(F)))
bm = trimesh.Trimesh(V, F, process=False)
rmi = RayMeshIntersector(bm)
dims = np.ceil((HI - LO) / VOX).astype(int) + 1
nx, ny, nz = [int(v) for v in dims]
xs = LO[0] + np.arange(nx) * VOX; ys = LO[1] + np.arange(ny) * VOX; zs = LO[2] + np.arange(nz) * VOX
JY, JZ = np.meshgrid(ys, zs, indexing='ij')
ncol = JY.size
orig = np.stack([np.full(ncol, LO[0] - 0.10), JY.ravel(), JZ.ravel()], 1)
dirs = np.tile(np.array([[1.0, 0.0, 0.0]]), (ncol, 1))
loc, ir, it = rmi.intersects_location(orig, dirs, multiple_hits=True)
order = np.lexsort((loc[:, 0], ir)); hitx = loc[order, 0]; ir = ir[order]; hs = sgn[it[order]]
bounds = np.searchsorted(ir, np.arange(ncol + 1))
occ = np.zeros((ncol, nx), np.uint8)
for c in range(ncol):
    a, b = bounds[c], bounds[c + 1]
    if b <= a: continue
    hx = hitx[a:b]; hh = hs[a:b]
    w = np.cumsum(hh); tot = w[-1]; gap = tot - w
    idx = np.searchsorted(hx, xs, side='right') - 1
    wv = np.where(idx >= 0, gap[np.clip(idx, 0, len(gap) - 1)], tot)
    occ[c] = (wv > 0).astype(np.uint8)
occ = occ.T.reshape(nx, ny, nz).astype(bool)
log('winding occupancy %.1f%% (%.1fs)' % (100 * occ.mean(), time.time() - t0))

def close_edt(vol, r):
    dil = ndi.distance_transform_edt(~vol) <= r
    return ndi.distance_transform_edt(dil) > r

solid = close_edt(occ, 4)
solid = ndi.binary_fill_holes(solid)
lab2, ncomp = ndi.label(solid); sizes = np.bincount(lab2.ravel()); sizes[0] = 0
solid = lab2 == int(np.argmax(sizes))
log('solid %.1f%% comps %d (%.1fs)' % (100 * solid.mean(), ncomp, time.time() - t0))
Fld = ndi.gaussian_filter(solid.astype(np.float32), BLUR)
V2, Fc, _, _ = measure.marching_cubes(Fld, level=0.5, spacing=(VOX, VOX, VOX))
V2 = V2 + LO[None, :]; Fc = Fc.astype(np.int64)
cc = V2[Fc].mean(1); ci = (cc - LO) / VOX
g = np.stack([ndi.map_coordinates(Fld, [ci[:, 0] + 0.7, ci[:, 1], ci[:, 2]], order=1, mode='nearest') - ndi.map_coordinates(Fld, [ci[:, 0] - 0.7, ci[:, 1], ci[:, 2]], order=1, mode='nearest'),
              ndi.map_coordinates(Fld, [ci[:, 0], ci[:, 1] + 0.7, ci[:, 2]], order=1, mode='nearest') - ndi.map_coordinates(Fld, [ci[:, 0], ci[:, 1] - 0.7, ci[:, 2]], order=1, mode='nearest'),
              ndi.map_coordinates(Fld, [ci[:, 0], ci[:, 1], ci[:, 2] + 0.7], order=1, mode='nearest') - ndi.map_coordinates(Fld, [ci[:, 0], ci[:, 1], ci[:, 2] - 0.7], order=1, mode='nearest')], 1)
fn2 = np.cross(V2[Fc[:, 1]] - V2[Fc[:, 0]], V2[Fc[:, 2]] - V2[Fc[:, 0]])
flipf = (fn2 * g).sum(1) > 0
Fc[flipf] = Fc[flipf][:, [0, 2, 1]]
log('MC: verts %d tris %d bbox %s..%s (%.1fs)' % (len(V2), len(Fc), V2.min(0).round(3), V2.max(0).round(3), time.time() - t0))
np.save(f'{OUT}/v16_occ_env.npy', solid.astype(np.uint8))
np.savez(f'{OUT}/v16_env.npz', V=V2.astype(np.float32), F=Fc.astype(np.int32))
