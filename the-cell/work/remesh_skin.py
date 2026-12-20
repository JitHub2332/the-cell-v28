#!/usr/bin/env python3
"""Voxel re-mesh of the one-piece skin: turns the patchwork surface into ONE smooth closed
shell.  Inside/outside comes from even-odd x-ray parity through the whole skin (pockets and
duplicate layers cancel out), then a gaussian blur of the occupancy gives a smooth field and
marching cubes extracts the surface.

Usage: PYTHONPATH=/tmp/pylibs python3 work/remesh_skin.py [src.glb] [voxel_m] [sigma_vox] [iso]
Writes work/out/remesh.npz (verts, faces).
"""
import os, sys, time
import numpy as np
import scipy.ndimage as ndi
from skimage import measure

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import skin_tools as st

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = sys.argv[1] if len(sys.argv) > 1 else f'{ROOT}/work/out/npc_skin_v2.glb'
VOX = float(sys.argv[2]) if len(sys.argv) > 2 else 0.003
SIG = float(sys.argv[3]) if len(sys.argv) > 3 else 1.5
ISO = float(sys.argv[4]) if len(sys.argv) > 4 else 0.5
OUT = f'{ROOT}/work/out/remesh.npz'


def log(*a):
    print(*a, flush=True)


t0 = time.time()
if SRC.endswith('.npz'):
    zz = np.load(SRC); P = zz['P'].astype(np.float64); T = zz['T'].astype(np.int64)
else:
    A, T, j = st.mesh(SRC, 'NPC_Skin')
    P = A['POSITION'].astype(np.float64); T = T.astype(np.int64)
import trimesh
from trimesh.ray.ray_triangle import RayMeshIntersector
bm = trimesh.Trimesh(P, T, process=False)
rmi = RayMeshIntersector(bm)
lo = P.min(0) - 0.03; hi = P.max(0) + 0.03
dims = np.ceil((hi - lo) / VOX).astype(int) + 1
nx, ny, nz = [int(x) for x in dims]
xs = lo[0] + np.arange(nx) * VOX
ys = lo[1] + np.arange(ny) * VOX
zs = lo[2] + np.arange(nz) * VOX
log('grid', dims, 'voxels %.1fM' % (nx * ny * nz), 'voxel', VOX)

rng = np.random.default_rng(3)
jy = ys + rng.uniform(-0.25, 0.25, ny) * VOX
jz = zs + rng.uniform(-0.25, 0.25, nz) * VOX
JY, JZ = np.meshgrid(jy, jz, indexing='ij')
orig = np.stack([np.full(JY.size, lo[0] - 0.1), JY.ravel(), JZ.ravel()], 1)
dirs = np.tile(np.array([[1.0, 0.0, 0.0]]), (len(orig), 1))
t1 = time.time()
loc, ir, it = rmi.intersects_location(orig, dirs, multiple_hits=True)
log('ray hits', len(loc), 'in %.1fs' % (time.time() - t1))
hitx = loc[:, 0]
order = np.lexsort((hitx, ir))
hitx = hitx[order]; ir = ir[order]
# per-column crossings
col_count = len(orig)
bounds = np.searchsorted(ir, np.arange(col_count + 1))
occ = np.zeros((nx, ny * nz), np.float32)
for c in range(col_count):
    a, b = bounds[c], bounds[c + 1]
    if b - a < 1:
        continue
    xs_c = hitx[a:b]
    # parity of number of crossings left of each voxel centre
    par = np.searchsorted(xs_c, xs, side='left') & 1
    occ[:, c] = par
occ = occ.reshape(nx, ny, nz)
import gc; gc.collect()
log('occupancy %.1f%% voxels inside, %.1fs' % (100 * occ.mean(), time.time() - t0))
np.save(f'{ROOT}/work/out/occ_{VOX:.4f}.npy', occ.astype(np.uint8))
F = ndi.gaussian_filter(occ, SIG)
V, Fc, Nn, _ = measure.marching_cubes(F, level=ISO, spacing=(VOX, VOX, VOX))
V = V + lo[None, :]
Fc = Fc.astype(np.int64)
log('marching cubes: verts', len(V), 'tris', len(Fc), '%.1fs' % (time.time() - t0))
# orient faces outward: normal must point against the occupancy gradient (from inside to outside = -grad)
c = V[Fc].mean(1)
ci = (c - lo) / VOX
g = np.stack([ndi.map_coordinates(F, [ci[:, 0] + 0.7, ci[:, 1], ci[:, 2]], order=1, mode='nearest') - ndi.map_coordinates(F, [ci[:, 0] - 0.7, ci[:, 1], ci[:, 2]], order=1, mode='nearest'),
              ndi.map_coordinates(F, [ci[:, 0], ci[:, 1] + 0.7, ci[:, 2]], order=1, mode='nearest') - ndi.map_coordinates(F, [ci[:, 0], ci[:, 1] - 0.7, ci[:, 2]], order=1, mode='nearest'),
              ndi.map_coordinates(F, [ci[:, 0], ci[:, 1], ci[:, 2] + 0.7], order=1, mode='nearest') - ndi.map_coordinates(F, [ci[:, 0], ci[:, 1], ci[:, 2] - 0.7], order=1, mode='nearest')], 1)
g /= np.maximum(np.linalg.norm(g, axis=1, keepdims=True), 1e-9)
fn2 = np.cross(V[Fc[:, 1]] - V[Fc[:, 0]], V[Fc[:, 2]] - V[Fc[:, 0]])
fn2 /= np.maximum(np.linalg.norm(fn2, axis=1, keepdims=True), 1e-12)
flip = (fn2 * g).sum(1) > 0        # outward normal = -grad(occupancy)
Fc[flip] = Fc[flip][:, [0, 2, 1]]
log('flipped', int(flip.sum()), 'faces')
np.savez(OUT, V=V.astype(np.float32), F=Fc.astype(np.int32))
log('saved', OUT, 'verts', len(V), 'tris', len(Fc), 'total %.1fs' % (time.time() - t0))
