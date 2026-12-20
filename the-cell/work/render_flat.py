"""Flat-shaded z-buffer render of a raw mesh dict (no UV needed) for diagnosis.
Usage: PYTHONPATH=/tmp/pylibs python3 work/render_flat.py <glb> <meshName> <tag> [color r,g,b]
"""
import os, sys, io, time
import numpy as np
from PIL import Image
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import skin_tools as st

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUTP = f'{ROOT}/work/previews'


def render(V, T, N, path, size=(760, 920), yaw=0.0, pitch=0.0, target=None, half=None, color=(0.80, 0.60, 0.48), backface_off=True):
    W, H = size
    light = np.array([0.35, 0.5, 0.8]); light /= np.linalg.norm(light)
    cy, sy = np.cos(yaw), np.sin(yaw); cp, sp_ = np.cos(pitch), np.sin(pitch)
    Ry = np.array([[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]])
    Rx = np.array([[1, 0, 0], [0, cp, -sp_], [0, sp_, cp]])
    R = Rx @ Ry
    if target is None:
        target = (V.min(0) + V.max(0)) / 2
    if half is None:
        half = max((V.max(0) - V.min(0)).max() / 2 * 1.06, 1e-3)
    Q = (V - np.asarray(target)) @ R.T
    scale = (min(W, H) / 2) / half
    sx = W / 2 + Q[:, 0] * scale; sy_ = H / 2 - Q[:, 1] * scale; depth = Q[:, 2]
    nn = np.cross((V[T[:, 1]] - V[T[:, 0]]) @ R.T, (V[T[:, 2]] - V[T[:, 0]]) @ R.T)
    nn /= np.maximum(np.linalg.norm(nn, axis=1, keepdims=True), 1e-12)
    img = np.zeros((H, W, 3), np.float32) + np.array([30, 36, 46], np.float32) / 255.0
    zb = np.full((H, W), -1e9, np.float32)
    col0 = np.array(color, np.float32)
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
        if N is not None:
            nrm = ww @ N[[i0, i1, i2]]
            nrm /= np.maximum(np.linalg.norm(nrm, axis=1, keepdims=True), 1e-9)
            # shade with the geometric front normal blended with the vertex normal
            sh = 0.42 + 0.58 * np.clip(nrm @ light, 0, 1)
        else:
            sh = np.full(len(ww), 0.42 + 0.58 * max(0.0, float(nn[i] @ light)))
        img[miny:maxy + 1, minx:maxx + 1][upd] = col0[None, :] * sh[:, None]
    Image.fromarray((np.clip(img, 0, 1) * 255 + 0.5).astype(np.uint8)).save(path)
    return path


def views(P, T, N, tag, color=(0.80, 0.60, 0.48)):
    t0 = time.time()
    render(P, T, N, f'{OUTP}/f_{tag}_front.png', yaw=np.pi, target=(0, 0.87, 0), half=0.95, color=color)
    render(P, T, N, f'{OUTP}/f_{tag}_back.png', yaw=0.0, target=(0, 0.87, 0), half=0.95, color=color)
    render(P, T, N, f'{OUTP}/f_{tag}_right.png', yaw=-np.pi / 2, target=(0, 0.87, 0), half=0.95, color=color)
    render(P, T, N, f'{OUTP}/f_{tag}_head.png', size=(640, 640), yaw=np.pi, target=(0, 1.56, 0), half=0.16, color=color)
    render(P, T, N, f'{OUTP}/f_{tag}_neck.png', size=(640, 640), yaw=np.pi, target=(0, 1.47, 0), half=0.12, color=color)
    render(P, T, N, f'{OUTP}/f_{tag}_neck_s.png', size=(640, 640), yaw=np.pi / 2, target=(0, 1.47, 0), half=0.12, color=color)
    render(P, T, N, f'{OUTP}/f_{tag}_handL.png', size=(640, 640), yaw=np.pi, target=(0.30, 0.78, -0.02), half=0.14, color=color)
    render(P, T, N, f'{OUTP}/f_{tag}_handL_b.png', size=(640, 640), yaw=0.0, target=(0.30, 0.78, -0.02), half=0.14, color=color)
    render(P, T, N, f'{OUTP}/f_{tag}_footL.png', size=(640, 640), yaw=np.pi * 0.8, pitch=0.25, target=(0.09, 0.07, -0.03), half=0.13, color=color)
    render(P, T, N, f'{OUTP}/f_{tag}_crotch.png', size=(640, 640), yaw=np.pi, target=(0, 0.92, 0), half=0.22, color=color)
    print('flat views %s %.1fs' % (tag, time.time() - t0))


if __name__ == '__main__':
    glb, name, tag = sys.argv[1], sys.argv[2], sys.argv[3]
    A, T, j = st.mesh(glb, name)
    P = A['POSITION'].astype(np.float64); N = A['NORMAL'].astype(np.float64) if 'NORMAL' in A else None
    views(P, T, N, tag)
