#!/usr/bin/env python3
"""v26: quick flat-colour preview of the new dummy GLB (raw file, before baking).
Usage: PYTHONPATH=/tmp/pylibs python3 work/v26_preview_raw.py <glb> <tag> [layers]
layers: comma list of prefixes to draw (default skin,organs,clothing); 'eyes' = organs eyeball/iris/pupil, 'brow' = skin_eyebrow.
"""
import sys, json, struct, os
import numpy as np
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUTP = f'{ROOT}/work/previews'
HEIGHT = 1.701


def load_glb(path):
    b = open(path, 'rb').read()
    jlen = struct.unpack('<I', b[12:16])[0]
    j = json.loads(b[20:20 + jlen]); bin0 = 20 + jlen + 8
    return j, b, bin0


def acc(j, b, bin0, i):
    a = j['accessors'][i]; bv = j['bufferViews'][a['bufferView']]
    nc = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4, 'MAT4': 16}[a['type']]
    dt = {5121: 'u1', 5123: '<u2', 5125: '<u4', 5126: '<f4'}[a['componentType']]
    off = bin0 + bv.get('byteOffset', 0) + a.get('byteOffset', 0)
    return np.frombuffer(b, dtype=dt, count=a['count'] * nc, offset=off).reshape(a['count'], nc).copy()


def render(P, T, N, col, path, size=(640, 640), yaw=0.0, pitch=0.0, target=None, half=None):
    W, H = size
    light = np.array([0.35, 0.5, 0.8]); light /= np.linalg.norm(light)
    cy, sy = np.cos(yaw), np.sin(yaw); cp, sp_ = np.cos(pitch), np.sin(pitch)
    Ry = np.array([[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]])
    Rx = np.array([[1, 0, 0], [0, cp, -sp_], [0, sp_, cp]])
    R = Rx @ Ry
    if target is None: target = (P.min(0) + P.max(0)) / 2
    if half is None: half = max((P.max(0) - P.min(0)).max() / 2 * 1.06, 1e-3)
    Q = (P - np.asarray(target)) @ R.T
    scale = (min(W, H) / 2) / half
    sx = W / 2 + Q[:, 0] * scale; sy_ = H / 2 - Q[:, 1] * scale; depth = Q[:, 2]
    nn = np.cross((P[T[:, 1]] - P[T[:, 0]]) @ R.T, (P[T[:, 2]] - P[T[:, 0]]) @ R.T)
    nn /= np.maximum(np.linalg.norm(nn, axis=1, keepdims=True), 1e-12)
    img = np.zeros((H, W, 3), np.float32) + np.array([30, 36, 46], np.float32) / 255.0
    zb = np.full((H, W), -1e9, np.float32)
    for i in range(len(T)):
        if nn[i, 2] < 0: continue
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
        if N is not None:
            nrm = ww @ N[[i0, i1, i2]]
            nrm /= np.maximum(np.linalg.norm(nrm, axis=1, keepdims=True), 1e-9)
            sh = 0.40 + 0.60 * np.clip(nrm @ light, 0, 1)
        else:
            sh = np.full(len(ww), 0.40 + 0.60 * max(0.0, float(nn[i] @ light)))
        img[miny:maxy + 1, minx:maxx + 1][upd] = col[i0][None, :] * sh[:, None]
    Image.fromarray((np.clip(img, 0, 1) * 255 + 0.5).astype(np.uint8)).save(path)


if __name__ == '__main__':
    glb, tag = sys.argv[1], sys.argv[2]
    layers = (sys.argv[3] if len(sys.argv) > 3 else 'skin,organs,clothing').split(',')
    dj, db, dbin = load_glb(glb)
    nodes = dj['nodes']; par = {}
    for i, n in enumerate(nodes):
        for c in n.get('children', []): par[c] = i
    jw = {}
    def wt(i):
        if i in jw: return jw[i]
        t = np.array(nodes[i].get('translation', [0, 0, 0]), float)
        jw[i] = wt(par[i]) + t if i in par else t
        return jw[i]
    recs = []
    for i, n in enumerate(nodes):
        if 'mesh' not in n: continue
        nm = n['name']; p = dj['meshes'][n['mesh']]['primitives'][0]
        pos = acc(dj, db, dbin, p['attributes']['POSITION']).astype(float)
        nrm = acc(dj, db, dbin, p['attributes']['NORMAL']).astype(float)
        idx = acc(dj, db, dbin, p['indices']).astype(np.int64).reshape(-1).reshape(-1, 3)
        pos = pos + (wt(par[i]) if i in par else 0)
        mat = dj['materials'][p['material']]['name']
        recs.append((nm, mat, pos, nrm, idx))
    body = np.concatenate([r[2] for r in recs if not r[0].startswith('clothing_') and 'finger' not in r[0]], 0)
    mn, mx = body.min(0), body.max(0)
    S = HEIGHT / (mx[1] - mn[1]); TY = -mn[1] * S
    def xf(p):
        q = p.copy(); q[:, 0] = -q[:, 0] * S; q[:, 1] = q[:, 1] * S + TY; q[:, 2] = -q[:, 2] * S; return q
    def xfn(n):
        q = n.copy(); q[:, 0] = -q[:, 0]; q[:, 2] = -q[:, 2]
        l = np.linalg.norm(q, axis=1, keepdims=True); l[l == 0] = 1; return q / l
    matcol = {}
    for m in dj['materials']:
        f = m.get('pbrMetallicRoughness', {}).get('baseColorFactor', [0.8, 0.8, 0.8, 1])
        matcol[m['name']] = np.array(f[:3], np.float32)
    special = {'white': (0.95, 0.95, 0.93), 'iris': (0.35, 0.45, 0.65), 'dark': (0.05, 0.05, 0.06), 'hair': (0.16, 0.11, 0.08), 'face': (0.86, 0.62, 0.5),
               'lip': (0.72, 0.38, 0.38), 'skin': (0.86, 0.62, 0.5), 'iris': (0.40, 0.50, 0.68)}
    for k, v in special.items():
        if k in matcol: matcol[k] = np.array(v, np.float32)
    P, N, T, C = [], [], [], []
    voff = 0
    for nm, mat, pos, nrm, idx in recs:
        draw = False; col = matcol.get(mat, np.array([0.8, 0.8, 0.8], np.float32))
        for L in layers:
            if L == 'eyes' and nm.startswith(('organs_eyeball', 'organs_iris', 'organs_pupil')): draw = True
            elif L == 'brow' and nm.startswith('skin_eyebrow'): draw = True
            elif L == 'bodyall' and nm.split('_')[0] in ('skin', 'fat', 'muscle', 'skeleton', 'organs', 'clothing'): draw = True; col = np.array({'skin': (0.86, 0.62, 0.5), 'fat': (0.92, 0.78, 0.3), 'muscle': (0.65, 0.22, 0.22), 'skeleton': (0.92, 0.9, 0.82), 'organs': (0.75, 0.4, 0.45), 'clothing': (0.35, 0.38, 0.45)}[nm.split('_')[0]], np.float32)
            elif nm.startswith(L + '_'): draw = True
            elif L == 'clothing' and nm.startswith('clothing_'): draw = True
        if not draw: continue
        P.append(xf(pos)); N.append(xfn(nrm)); T.append(idx + voff); C.append(np.tile(col, (len(pos), 1))); voff += len(pos)
    P = np.concatenate(P); N = np.concatenate(N); T = np.concatenate(T); C = np.concatenate(C)
    # face forward is -Z in game; yaw=pi turns it to face the camera
    views = [('front', np.pi, 0.0), ('q34', np.pi * 0.78, 0.0), ('side', np.pi * 0.5, 0.0)]
    for vn, yaw, pit in views:
        render(P, T, N, C, f'{OUTP}/v26raw_{tag}_{vn}.png', yaw=yaw, pitch=pit, target=(0, 1.565, -0.02), half=0.135)
    print('wrote', tag, 'verts', len(P), 'tris', len(T))
