"""Quick preview of the Z-Anatomy muscular-system figure (decimated per part)."""
import json
import sys
import zlib

import numpy as np
import fast_simplification as fs
from PIL import Image

sys.path.insert(0, 'tools')
from mesh_render import render, composite_views

SRC = sys.argv[1] if len(sys.argv) > 1 else 'work/npc_muscles_raw.npz'
OUT = sys.argv[2] if len(sys.argv) > 2 else 'previews/npc_raw.png'
RATIO = float(sys.argv[3]) if len(sys.argv) > 3 else 0.02

d = np.load(SRC, allow_pickle=False)
V = d['verts']; T = d['tris']; TP = d['tri_part']; names = json.loads(str(d['part_names']))
print('loaded', V.shape, T.shape, len(names), flush=True)

# body centre from head region (top 15 cm)
top = V[V[:, 2] > V[:, 2].max() - 0.15]
print('head x mean', top[:, 0].mean(), 'z max', V[:, 2].max(), flush=True)

# --- per-part decimation ---
order = np.argsort(TP, kind='stable')
TPs = TP[order]; Ts = T[order]
bounds = np.searchsorted(TPs, np.arange(len(names) + 1))
V2 = []; F2 = []; C2 = []
voff = 0
for pid in range(len(names)):
    t = Ts[bounds[pid]:bounds[pid + 1]]
    if len(t) == 0:
        continue
    # keep only tris touching used verts of this part: remap via vertex range of part not known -> compact by t
    used = np.unique(t)
    remap = np.full(V.shape[0], -1, np.int64)
    remap[used] = np.arange(len(used))
    pts = V[used].astype(np.float32)
    faces = remap[t].astype(np.int32)
    target = max(8, int(round(len(t) * RATIO)))
    red = 1.0 - target / len(t)
    if red > 0.02 and len(t) > 40:
        try:
            p2, f2 = fs.simplify(pts, faces, target_reduction=min(red, 0.995))
        except Exception as e:
            print('simplify fail', pid, names[pid], e)
            p2, f2 = pts, faces
    else:
        p2, f2 = pts, faces
    if len(f2) == 0:
        continue
    h = zlib.crc32(names[pid].encode()) & 0xffff
    r = 0.50 + 0.22 * ((h & 15) / 15.0)
    g = 0.13 + 0.14 * (((h >> 4) & 15) / 15.0)
    b = 0.12 + 0.10 * (((h >> 8) & 15) / 15.0)
    V2.append(p2); F2.append(f2 + voff)
    C2.append(np.tile(np.array([r, g, b], np.float32), (len(f2), 1)))
    voff += len(p2)
    if pid % 100 == 0:
        print('part', pid, '/', len(names), 'tris so far', sum(len(f) for f in F2), flush=True)

V2 = np.concatenate(V2); F2 = np.concatenate(F2).astype(np.int32); C2 = np.concatenate(C2)
print('decimated verts', len(V2), 'tris', len(F2), flush=True)
# Z-up -> Y-up
P = np.stack([V2[:, 0], V2[:, 2], -V2[:, 1]], axis=1).astype(np.float64)
# smooth vertex normals
fn = np.cross(P[F2[:, 1]] - P[F2[:, 0]], P[F2[:, 2]] - P[F2[:, 0]])
vn = np.zeros_like(P)
for k in range(3):
    np.add.at(vn, F2[:, k], fn)
vn /= np.maximum(np.linalg.norm(vn, axis=1, keepdims=True), 1e-12)
Pc = P[F2]; Nc = vn[F2]
mins = P.min(0); maxs = P.max(0); print('Y-up bounds', mins, maxs, flush=True)
ctr = (mins + maxs) / 2
cx = np.percentile(P[P[:, 1] > maxs[1] - 0.15][:, 0], 50)
print('head cx', cx, flush=True)
views = [
    ('front', (cx, 1.05, 3.4), (cx, 0.88, 0.0), 42),
    ('back', (cx, 1.05, -3.4), (cx, 0.88, 0.0), 42),
    ('left', (cx - 3.4, 1.05, 0.0), (cx, 0.88, 0.0), 42),
    ('threeq', (cx + 1.9, 1.35, 2.6), (cx, 0.92, 0.0), 42),
    ('head', (cx + 0.25, 1.68, 0.9), (cx, 1.58, 0.0), 40),
]
ims = []
for nm, eye, tgt, fov in views:
    print('render', nm, flush=True)
    im = render(Pc, F2, Nc, eye=eye, target=tgt, fov=fov, width=640, height=860, color=C2,
                bg=(0.05, 0.05, 0.06), ambient=0.34, roughness=0.55)
    im.save(OUT.replace('.png', f'_{nm}.png'))
    ims.append(im)
    print('done', nm, flush=True)
composite_views(ims[:4]).save(OUT)
print('saved', OUT, flush=True)
