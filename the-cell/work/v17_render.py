"""Smooth z-buffer preview renderer for v17 checks (interpolated normals, 3 lights, flat or textured)."""
import numpy as np
from PIL import Image


def vertex_normals(V, F):
    fn = np.cross(V[F[:, 1]] - V[F[:, 0]], V[F[:, 2]] - V[F[:, 0]])
    vn = np.zeros_like(V)
    for k in range(3):
        np.add.at(vn, F[:, k], fn)
    l = np.linalg.norm(vn, axis=1, keepdims=True); l[l < 1e-12] = 1.0
    return vn / l


def render(V, F, path, size=(700, 860), yaw=0.0, pitch=0.0, target=None, half=1.0,
           color=(0.80, 0.60, 0.48), vcol=None, tex=None, UV=None, bg=(0.10, 0.12, 0.15),
           backface_off=True, flat_normal_scale=1.0):
    W, H = size
    V = np.asarray(V, np.float64); F = np.asarray(F, np.int64)
    N = vertex_normals(V, F)
    cy, sy = np.cos(yaw), np.sin(yaw); cp, sp_ = np.cos(pitch), np.sin(pitch)
    Ry = np.array([[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]])
    Rx = np.array([[1, 0, 0], [0, cp, -sp_], [0, sp_, cp]])
    R = Rx @ Ry
    if target is None:
        target = (V.min(0) + V.max(0)) / 2
    scale = (min(W, H) / 2) / half
    Q = (V - np.asarray(target, float)) @ R.T
    sx = W / 2 + Q[:, 0] * scale; sy_ = H / 2 - Q[:, 1] * scale; depth = Q[:, 2]
    # camera at -z looking +z: smaller depth is nearer
    Nq = N @ R.T
    fn = np.cross((V[F[:, 1]] - V[F[:, 0]]) @ R.T, (V[F[:, 2]] - V[F[:, 0]]) @ R.T)
    fn /= np.maximum(np.linalg.norm(fn, axis=1, keepdims=True), 1e-12)
    L1 = np.array([-0.45, 0.55, -0.70]); L1 /= np.linalg.norm(L1)   # key from camera-left-top-front
    L2 = np.array([0.70, 0.15, -0.45]); L2 /= np.linalg.norm(L2)    # fill from right
    L3 = np.array([0.10, 0.35, 0.92]); L3 /= np.linalg.norm(L3)     # rim from back-top
    img = np.zeros((H, W, 3), np.float32) + np.asarray(bg, np.float32)
    zb = np.full((H, W), 1e9, np.float32)
    base = np.asarray(color, np.float32)
    TH, TW = (tex.shape[:2] if tex is not None else (1, 1))
    for i in range(len(F)):
        if backface_off and fn[i, 2] > 0.0:      # normal pointing away from camera (+z) -> skip
            continue
        i0, i1, i2 = F[i]
        x0, y0, z0 = sx[i0], sy_[i0], depth[i0]; x1, y1, z1 = sx[i1], sy_[i1], depth[i1]; x2, y2, z2 = sx[i2], sy_[i2], depth[i2]
        minx = max(0, int(np.floor(min(x0, x1, x2)))); maxx = min(W - 1, int(np.ceil(max(x0, x1, x2))))
        miny = max(0, int(np.floor(min(y0, y1, y2)))); maxy = min(H - 1, int(np.ceil(max(y0, y1, y2))))
        if minx > maxx or miny > maxy: continue
        d = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2)
        if abs(d) < 1e-9: continue
        xs_ = np.arange(minx, maxx + 1) + 0.5; ys_ = np.arange(miny, maxy + 1) + 0.5
        X, Y = np.meshgrid(xs_, ys_)
        w0 = ((y1 - y2) * (X - x2) + (x2 - x1) * (Y - y2)) / d
        w1 = ((y2 - y0) * (X - x2) + (x0 - x2) * (Y - y2)) / d
        w2 = 1.0 - w0 - w1
        m = (w0 >= -0.02) & (w1 >= -0.02) & (w2 >= -0.02)
        if not m.any(): continue
        zz = np.where(m, w0 * z0 + w1 * z1 + w2 * z2, 1e9).astype(np.float32)
        sub = zb[miny:maxy + 1, minx:maxx + 1]
        upd = m & (zz < sub)
        if not upd.any(): continue
        sub[upd] = zz[upd]
        ww = np.stack([w0[upd], w1[upd], w2[upd]], 1).astype(np.float32)
        nrm = ww @ Nq[[i0, i1, i2]].astype(np.float32)
        nrm /= np.maximum(np.linalg.norm(nrm, axis=1, keepdims=True), 1e-9)
        if tex is not None and UV is not None:
            uv = ww @ UV[[i0, i1, i2]].astype(np.float32)
            tx = np.clip((uv[:, 0] % 1.0 * TW).astype(int), 0, TW - 1); ty = np.clip((uv[:, 1] % 1.0 * TH).astype(int), 0, TH - 1)
            c = tex[ty, tx].astype(np.float32)
        elif vcol is not None:
            c = ww @ vcol[[i0, i1, i2]].astype(np.float32)
        else:
            c = base[None, :]
        hemi = 0.50 + 0.20 * nrm[:, 1]
        k1 = np.clip(nrm @ L1.astype(np.float32), 0, 1) * 0.72
        k2 = np.clip(nrm @ L2.astype(np.float32), 0, 1) * 0.28
        k3 = np.clip(nrm @ L3.astype(np.float32), 0, 1) * 0.25
        sh = (hemi + k1 + k2 + k3)[:, None]
        # slight rim tint
        img[miny:maxy + 1, minx:maxx + 1][upd] = np.clip(c * sh, 0, 1)
    out = Image.fromarray((np.clip(img, 0, 1) * 255 + 0.5).astype(np.uint8))
    out.save(path)
    return path
