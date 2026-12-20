"""Extract meshes of selected Z-Anatomy collections into one world-space triangle soup.

Usage: python tools/npc_extract.py <blend> <out.npz> <collection name> [<collection name> ...]
Writes verts (float32 Nx3, metres, Z-up), tris (int32 Mx3), tri_part (int32 M),
part_names (json string list), tri_mat (int32 M).
"""
import sys
import json
import numpy as np
from zanatomy import ZBlend

blend_path, out_path = sys.argv[1], sys.argv[2]
coll_names = sys.argv[3:]
z = ZBlend(blend_path)

all_v = []
all_t = []
all_part = []
all_mat = []
part_names = []
v_off = 0
for cname in coll_names:
    p, c = z.find_coll(cname)
    if p is None:
        print('collection not found:', cname)
        continue
    objs = [o for o in z.coll_objects(p, True) if z.objs[o]['mesh']]
    print(cname, 'mesh objects', len(objs))
    for o in objs:
        info = z.objs[o]
        m = z.read_mesh(info['mesh'])
        nv = len(m['verts'])
        if nv == 0:
            continue
        M = info['obmat']
        w = m['verts'] @ M[:3, :3].T + M[:3, 3]
        # triangulate polygons (fan)
        pl = m['poly_len']
        # only triangles/quads/ngons with valid loops
        cs = np.concatenate(([0], np.cumsum(pl)))
        npoly = len(pl)
        # build tri indices
        tot = int(np.maximum(pl - 2, 0).sum())
        if tot == 0:
            continue
        tri_local = np.empty((tot, 3), np.int32)
        tpart = np.empty(tot, np.int32)
        tmat = np.empty(tot, np.int32)
        k = 0
        # loop over polys (python; fine for 4.5k objects)
        loops = m['loops']
        ls = m['poly_start']
        for i in range(npoly):
            n = int(pl[i])
            if n < 3:
                continue
            base = ls[i]
            vs = loops[base:base + n]
            for j in range(1, n - 1):
                tri_local[k] = (vs[0], vs[j], vs[j + 1])
                tpart[k] = len(part_names)
                tmat[k] = int(m['poly_mat'][i])
                k += 1
        tri_local = tri_local[:k]; tpart = tpart[:k]; tmat = tmat[:k]
        # compact verts
        used = np.unique(tri_local)
        remap = np.full(nv, -1, np.int64)
        remap[used] = np.arange(len(used))
        part_names.append(info['name'])
        all_v.append(w[used].astype(np.float32))
        all_t.append((remap[tri_local] + v_off).astype(np.int32))
        all_part.append(tpart)
        all_mat.append(tmat)
        v_off += len(used)

V = np.concatenate(all_v); T = np.concatenate(all_t); TP = np.concatenate(all_part); TM = np.concatenate(all_mat)
print('parts', len(part_names), 'verts', len(V), 'tris', len(T))
print('bounds min', V.min(0), 'max', V.max(0), 'size', V.max(0) - V.min(0))
fin = np.isfinite(V).all(1)
print('non-finite verts:', int((~fin).sum()))
np.savez_compressed(out_path, verts=V, tris=T, tri_part=TP, part_names=json.dumps(part_names), tri_mat=TM)
print('saved', out_path)
