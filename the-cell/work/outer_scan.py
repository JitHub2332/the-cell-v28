"""v15 item 2: extract the skin's OUTER visible surface and classify inner-layer vertices as
inside or outside that surface.

The solid skin mesh is a thick double-walled suit with some extra internal shells, so plain
ray parity cannot tell 'in the body cavity' from 'outside the man'. Instead:
  1. scan rays from far outside along the 6 axis directions (4 mm grid) and keep the first
     triangle each ray hits -> the outer visible surface (mask saved).
  2. for every inner vertex: closest point on that outer surface + outward normal sign.
Writes work/out/outer_mask.npy and work/out/outer_class.npz, renders a sagittal check image.
Run:  PYTHONPATH=/tmp/pylibs python3 -u work/outer_scan.py
"""
import sys, time
import numpy as np
import trimesh
sys.path.insert(0, '/workspace/chats/49df1dafeb22a3c0c322fc66/the-cell/work')
from inner_check2 import load_glb, welded_skin

ROOT = '/workspace/chats/49df1dafeb22a3c0c322fc66/the-cell/'

def scan_outer(mesh, step=0.004):
    V = mesh.vertices; fn = np.array(mesh.face_normals)
    lo = V.min(0) - 0.05; hi = V.max(0) + 0.05
    mask = np.zeros(len(mesh.faces), dtype=bool)
    t0 = time.time()
    for axis in range(3):
        a1, a2 = [i for i in range(3) if i != axis]
        g1 = np.arange(lo[a1], hi[a1], step); g2 = np.arange(lo[a2], hi[a2], step)
        G1, G2 = np.meshgrid(g1, g2, indexing='ij'); G1 = G1.ravel(); G2 = G2.ravel()
        for sign in (1.0, -1.0):
            O = np.zeros((len(G1), 3)); O[:, a1] = G1; O[:, a2] = G2
            O[:, axis] = lo[axis] if sign > 0 else hi[axis]
            D = np.zeros((len(G1), 3)); D[:, axis] = sign
            loc, ir, it = mesh.ray.intersects_location(O, D, multiple_hits=True)
            if len(ir) == 0: continue
            dv = D[ir]
            dist = np.einsum('ij,ij->i', loc - O[ir], dv)
            order = np.lexsort((dist, ir)); ir_s = ir[order]; it_s = it[order]
            first = np.ones(len(ir_s), bool); first[1:] = ir_s[1:] != ir_s[:-1]
            hit_tri = it_s[first]
            # keep only outward-facing hits (front face seen from outside)
            facing = (-fn[hit_tri][:, axis] * sign) > 0.05
            mask[hit_tri[facing]] = True
            print('  axis %d sign %+d: rays %d hits %d first %d facing %d (%.1fs)' % (axis, sign, len(G1), len(ir), first.sum(), facing.sum(), time.time() - t0))
    return mask

if __name__ == '__main__':
    skin = load_glb('npc_skin_solid.glb')['NPC_Skin']
    mesh, inv = welded_skin(skin)
    mask = scan_outer(mesh)
    np.save(ROOT + 'work/out/outer_mask.npy', mask)
    print('outer triangles: %d of %d' % (mask.sum(), len(mask)))
