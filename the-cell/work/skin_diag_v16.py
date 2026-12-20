"""v16 skin diagnosis: shells, boundary loops, non-manifold edges + textured z-buffer renders.
Usage: PYTHONPATH=/tmp/pylibs python3 work/skin_diag_v16.py <glb> [tag]
"""
import os, sys, io, time
import numpy as np
from PIL import Image
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import skin_tools as st

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = sys.argv[1] if len(sys.argv) > 1 else f'{ROOT}/game/assets/npc_skin_solid.glb'
TAG = sys.argv[2] if len(sys.argv) > 2 else 'v16'
OUTP = f'{ROOT}/work/previews'
os.makedirs(OUTP, exist_ok=True)


def load(srC):
    d, j, boff, acc = st.read_glb(SRC)
    m = [x for x in j['meshes'] if x['name'] == 'NPC_Skin'][0]
    p = m['primitives'][0]
    A = {k: acc(v) for k, v in p['attributes'].items()}
    T = acc(p['indices']).reshape(-1, 3).astype(np.int64)
    im = j['images'][0]; bv = j['bufferViews'][im['bufferView']]
    raw = d[boff + bv.get('byteOffset', 0): boff + bv.get('byteOffset', 0) + bv['byteLength']]
    tex = np.asarray(Image.open(io.BytesIO(raw)).convert('RGB'), np.float32) / 255.0
    return A['POSITION'].astype(np.float64), T, A['TEXCOORD_0'].astype(np.float64), A['NORMAL'].astype(np.float64), tex


P, T, UV, N, TEX = load(SRC)
print('verts', len(P), 'tris', len(T), 'tex', TEX.shape)
key = np.round(P * 1e5).astype(np.int64)
uq, inv = np.unique(key, axis=0, return_inverse=True)
wid = inv.reshape(-1); nw = len(uq)
Tw = wid[T]
# boundary edges
e = np.concatenate([Tw[:, [0, 1]], Tw[:, [1, 2]], Tw[:, [2, 0]]])
es = np.sort(e, 1)
eu, cnt = np.unique(es, axis=0, return_counts=True)
bnd = eu[cnt == 1]; nm = eu[cnt > 2]
print('welded verts', nw, '| boundary edges', len(bnd), '| non-manifold edges', len(nm))
# boundary loops
import collections
adj = collections.defaultdict(list)
for a, b in bnd:
    adj[a].append(b); adj[b].append(a)
seen = set(); loops = []
for v0 in adj:
    if v0 in seen: continue
    comp = []; stack = [v0]; seen.add(v0)
    while stack:
        v = stack.pop(); comp.append(v)
        for w in adj[v]:
            if w not in seen: seen.add(w); stack.append(w)
    Pw = uq / 1e5
    pts = Pw[comp]
    loops.append((len(comp), pts.mean(0).round(3), pts.min(0).round(3), pts.max(0).round(3)))
loops.sort(key=lambda x: -x[0])
print('boundary loops', len(loops))
for n, c, lo, hi in loops[:20]:
    print('  loop %3d verts centre %s bbox %s..%s' % (n, c, lo, hi))
# connected components (welded)
import scipy.sparse as sp
from scipy.sparse.csgraph import connected_components
n = nw
g = sp.coo_matrix((np.ones(len(e)), (e[:, 0], e[:, 1])), shape=(n, n))
nc, lab = connected_components(g, directed=False)
ut, ct = np.unique(lab, return_counts=True)
order = np.argsort(-ct)
print('shells', nc)
Pw = uq / 1e5
for k in order[:12]:
    m = lab == ut[k]; pts = Pw[m]
    print('  shell %5d verts  bbox %s .. %s' % (ct[k], pts.min(0).round(3), pts.max(0).round(3)))
tiny = [(int(ct[k]), Pw[lab == ut[k]].mean(0).round(3).tolist()) for k in order if ct[k] < 40]
print('tiny shells (<40 verts):', len(tiny), tiny[:12])


def render_tex(V, T, UV, TEX, path, size=(760, 920), yaw=0.0, pitch=0.0, target=None, half=None, backface_off=True):
    W, H = size
    light = np.array([0.35, 0.5, 0.8]); light /= np.linalg.norm(light)
    cy, sy = np.cos(yaw), np.sin(yaw); cp, sp_ = np.cos(pitch), np.sin(pitch)
    Ry = np.array([[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]])
    Rx = np.array([[1, 0, 0], [0, cp, -sp_], [0, sp_, cp]])
    R = Rx @ Ry
    if target is None:
        target = (V.min(0) + V.max(0)) / 2
        if half is None: half = max((V.max(0) - V.min(0)).max() / 2 * 1.06, 1e-3)
    Q = (V - np.asarray(target)) @ R.T
    scale = (min(W, H) / 2) / half
    sx = W / 2 + Q[:, 0] * scale; sy_ = H / 2 - Q[:, 1] * scale; depth = Q[:, 2]
    Vt = V[T]; Vn = N[T]
    nn = np.cross((V[T[:, 1]] - V[T[:, 0]]) @ R.T, (V[T[:, 2]] - V[T[:, 0]]) @ R.T)
    nn /= np.maximum(np.linalg.norm(nn, axis=1, keepdims=True), 1e-12)
    img = np.zeros((H, W, 3), np.float32) + np.array([30, 36, 46], np.float32) / 255.0
    zb = np.full((H, W), -1e9, np.float32)
    TH, TW = TEX.shape[:2]
    for i in range(len(T)):
        if backface_off and nn[i, 2] < 0: continue
        i0, i1, i2 = T[i]
        x0, y0, z0 = sx[i0], sy_[i0], depth[i0]; x1, y1, z1 = sx[i1], sy_[i1], depth[i1]; x2, y2, z2 = sx[i2], sy_[i2], depth[i2]
        minx = max(0, int(np.floor(min(x0, x1, x2)))); maxx = min(W - 1, int(np.ceil(max(x0, x1, x2))))
        miny = max(0, int(np.floor(min(y0, y1, y2)))); maxy = min(H - 1, int(np.ceil(max(y0, y1, y2))))
        if minx > maxx or miny > maxy: continue
        d = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2)
        if abs(d) < 1e-9: continue
        xs = np.arange(minx, maxx + 1) + 0.5; ys = np.arange(miny, maxy + 1) + 0.5
        X, Y = np.meshgrid(xs, ys)
        w0 = ((y1 - y2) * (X - x2) + (x2 - x1) * (Y - y2)) / d
        w1 = ((y2 - y0) * (X - x2) + (x0 - x2) * (Y - y2)) / d
        w2 = 1 - w0 - w1
        m = (w0 >= -0.02) & (w1 >= -0.02) & (w2 >= -0.02)
        if not m.any(): continue
        zz = np.where(m, w0 * z0 + w1 * z1 + w2 * z2, -1e9)
        sub = zb[miny:maxy + 1, minx:maxx + 1]
        upd = m & (zz > sub)
        if not upd.any(): continue
        sub[upd] = zz[upd]
        ww = np.stack([w0[upd], w1[upd], w2[upd]], 1)
        uv = ww @ UV[[i0, i1, i2]]
        tx = np.clip((uv[:, 0] * TW).astype(int), 0, TW - 1); ty = np.clip(((1 - uv[:, 1]) * TH).astype(int), 0, TH - 1)
        # glTF: v=0 top in image -> image rows top-down: ty = uv.v * TH
        ty = np.clip((uv[:, 1] * TH).astype(int), 0, TH - 1)
        c = TEX[ty, tx]
        # shading: interpolate vertex normals
        nrm = ww @ N[[i0, i1, i2]]
        nrm /= np.maximum(np.linalg.norm(nrm, axis=1, keepdims=True), 1e-9)
        sh = 0.42 + 0.58 * np.clip(nrm @ light, 0, 1)
        img[miny:maxy + 1, minx:maxx + 1][upd] = c * sh[:, None]
    Image.fromarray((np.clip(img, 0, 1) * 255 + 0.5).astype(np.uint8)).save(path)
    return path


def views(tag):
    t0 = time.time()
    # full body turntable: front (NPC faces -z -> camera at -z looking +z: yaw pi shows front)
    for name, yaw, pitch in (('front', np.pi, 0.0), ('back', 0.0, 0.0), ('left', np.pi / 2, 0.0), ('right', -np.pi / 2, 0.0)):
        render_tex(P, T, UV, TEX, f'{OUTP}/d16_{tag}_{name}.png', yaw=yaw, pitch=pitch, target=(0, 0.87, 0), half=0.95)
    # close-ups: head (front + 3/4 + side), forearm(s), crotch/hips, hand palm
    render_tex(P, T, UV, TEX, f'{OUTP}/d16_{tag}_head_f.png', size=(640, 640), yaw=np.pi, pitch=0.05, target=(0, 1.60, -0.01), half=0.17)
    render_tex(P, T, UV, TEX, f'{OUTP}/d16_{tag}_head_q.png', size=(640, 640), yaw=np.pi * 0.72, pitch=0.05, target=(0, 1.60, -0.01), half=0.17)
    render_tex(P, T, UV, TEX, f'{OUTP}/d16_{tag}_head_side.png', size=(640, 640), yaw=np.pi / 2, pitch=0.0, target=(0, 1.60, -0.01), half=0.17)
    render_tex(P, T, UV, TEX, f'{OUTP}/d16_{tag}_crotch.png', size=(640, 640), yaw=np.pi, pitch=0.0, target=(0, 0.95, 0), half=0.24)
    render_tex(P, T, UV, TEX, f'{OUTP}/d16_{tag}_crotch_q.png', size=(640, 640), yaw=np.pi * 0.75, pitch=0.05, target=(0, 0.95, 0), half=0.24)
    render_tex(P, T, UV, TEX, f'{OUTP}/d16_{tag}_armR.png', size=(640, 800), yaw=np.pi, pitch=0.0, target=(0.27, 1.02, 0), half=0.30)
    render_tex(P, T, UV, TEX, f'{OUTP}/d16_{tag}_armL.png', size=(640, 800), yaw=np.pi, pitch=0.0, target=(-0.27, 1.02, 0), half=0.30)
    render_tex(P, T, UV, TEX, f'{OUTP}/d16_{tag}_shR.png', size=(640, 640), yaw=np.pi, pitch=0.0, target=(0.20, 1.36, 0), half=0.20)
    render_tex(P, T, UV, TEX, f'{OUTP}/d16_{tag}_shL.png', size=(640, 640), yaw=np.pi, pitch=0.0, target=(-0.20, 1.36, 0), half=0.20)
    render_tex(P, T, UV, TEX, f'{OUTP}/d16_{tag}_handR_f.png', size=(640, 640), yaw=np.pi, pitch=0.0, target=(-0.30, 0.78, -0.02), half=0.15)
    render_tex(P, T, UV, TEX, f'{OUTP}/d16_{tag}_handL_f.png', size=(640, 640), yaw=np.pi, pitch=0.0, target=(0.30, 0.78, -0.02), half=0.15)
    render_tex(P, T, UV, TEX, f'{OUTP}/d16_{tag}_handL_b.png', size=(640, 640), yaw=0.0, pitch=0.0, target=(0.30, 0.78, -0.02), half=0.15)
    print('views done %.1fs' % (time.time() - t0))


if '--noviews' not in sys.argv:
    views(TAG)
