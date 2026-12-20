"""Small software rasterizer for previewing meshes without GPU/Blender.

Supports near-plane clipping, perspective-correct interpolation, Gouraud or
per-pixel shading with optional base-colour / normal / AO textures.
All geometry is in metres, Y-up, right-handed.
"""
import numpy as np
from PIL import Image


def _look_at(eye, target, up):
    eye = np.asarray(eye, dtype=np.float64)
    target = np.asarray(target, dtype=np.float64)
    up = np.asarray(up, dtype=np.float64)
    f = target - eye
    f /= np.linalg.norm(f)
    r = np.cross(f, up)
    r /= np.linalg.norm(r)
    u = np.cross(r, f)
    return eye, r, u, f


def _clip_near(P, attrs, near):
    """Sutherland-Hodgman clip of one triangle against camera z >= near.
    P: (3,3) camera-space positions, attrs: list of (3,k) arrays."""
    zs = P[:, 2]
    if (zs >= near).all():
        return [(P, attrs)]
    if (zs < near).all():
        return []
    out_p, out_a = [], [[] for _ in attrs]
    for i in range(3):
        j = (i + 1) % 3
        zi, zj = zs[i], zs[j]
        in_i, in_j = zi >= near, zj >= near
        if in_i:
            out_p.append(P[i])
            for k, a in enumerate(attrs):
                out_a[k].append(a[i])
        if in_i != in_j:
            t = (near - zi) / (zj - zi)
            out_p.append(P[i] + t * (P[j] - P[i]))
            for k, a in enumerate(attrs):
                out_a[k].append(a[i] + t * (a[j] - a[i]))
    out_p = np.array(out_p)
    out_a = [np.array(a) for a in out_a]
    tris = []
    for k in range(1, len(out_p) - 1):
        idx = [0, k, k + 1]
        tris.append((out_p[idx], [a[idx] for a in out_a]))
    return tris


def _sample(tex, u, v):
    """Bilinear texture lookup. tex is float32 (H,W,C) with row 0 = top (v=0)."""
    h, w = tex.shape[:2]
    x = np.clip(u, 0, 1) * (w - 1)
    y = np.clip(v, 0, 1) * (h - 1)
    x0 = np.floor(x).astype(int)
    y0 = np.floor(y).astype(int)
    x1 = np.minimum(x0 + 1, w - 1)
    y1 = np.minimum(y0 + 1, h - 1)
    fx = (x - x0)[..., None] if tex.ndim == 3 else (x - x0)
    fy = (y - y0)[..., None] if tex.ndim == 3 else (y - y0)
    a = tex[y0, x0] * (1 - fx) + tex[y0, x1] * fx
    b = tex[y1, x0] * (1 - fx) + tex[y1, x1] * fx
    return a * (1 - fy) + b * fy


def render(P, F, N=None, UV=None, *, eye, target, up=(0, 1, 0), fov=80.0, width=960, height=640,
           bg=(0.03, 0.03, 0.04), color=None, base_tex=None, normal_tex=None, ao_tex=None,
           emission=None, alpha=1.0, metallic=0.0, roughness=0.6, light_dir=(0.35, 0.85, 0.3),
           ambient=0.30, cull=True, uv_flip_v=False, rough_tex=None, metal_tex=None, near=0.03,
           light2_dir=(-0.4, 0.5, -0.6), light2=0.18, ao_strength=1.0,
           tex_shade=True, state=None):
    """Render per-corner geometry.

    P: (M,3,3) corner positions; N: (M,3,3) shading normals; UV: (M,3,2).
    F: optional (M,3) index triplets per corner; if None corners are sequential.
    base_tex etc.: float32 arrays (H,W,3|4) in 0..1, row 0 = v 0.
    """
    P = np.asarray(P, dtype=np.float64)
    M = len(P)
    if F is None:
        F = np.arange(M * 3).reshape(M, 3)
    if N is None:
        a, b, c = P[:, 0], P[:, 1], P[:, 2]
        n = np.cross(b - a, c - a)
        n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-12)
        N = np.broadcast_to(n[:, None, :], (M, 3, 3)).copy()
    N = np.asarray(N, dtype=np.float64)
    eye, r, u, f = _look_at(eye, target, up)
    th = np.tan(np.radians(fov) / 2)
    tw = th * width / height

    # camera space for all corners
    Pc_all = (P - eye) @ np.stack([r, u, f], axis=1)  # (M,3,3)

    if state is not None:
        img = state._img.copy()
        zbuf = state._zbuf.copy()
    else:
        img = np.empty((height, width, 3), dtype=np.float32)
        img[:] = bg
        zbuf = np.full((height, width), np.inf, dtype=np.float32)

    L1 = np.asarray(light_dir, dtype=np.float64)
    L1 /= np.linalg.norm(L1)
    L2 = np.asarray(light2_dir, dtype=np.float64)
    L2 /= np.linalg.norm(L2)
    Vdir = -f

    # --- transform + clip every triangle ---
    tri_list = []  # (Pc, Nc world, Pw world, UVc or None, orig_face_idx)
    for m in range(M):
        Pw = P[m]
        if cull:
            # exact perspective back-face test: for a planar triangle N.(p-eye)
            # has the same sign at every point of the triangle
            nw = np.cross(Pw[1] - Pw[0], Pw[2] - Pw[0])
            if nw @ (Pw[0] - eye) >= 0.0:
                continue
        Pc = Pc_all[m]
        attrs = [N[m], Pw]
        if UV is not None:
            attrs.append(UV[m])
        clipped = _clip_near(Pc, attrs, near)
        for cp, ca in clipped:
            uv_c = ca[2] if UV is not None else None
            tri_list.append((cp, ca[0], ca[1], uv_c, m))
    if not tri_list:
        out_im = Image.fromarray((np.clip(img, 0, 1) * 255).astype(np.uint8))
        out_im._img, out_im._zbuf = img, zbuf
        return out_im

    # project
    proj = []
    for cp, cn, cw, cuv, m in tri_list:
        invz = 1.0 / cp[:, 2]
        sx = (cp[:, 0] * invz / tw * 0.5 + 0.5) * width
        sy = (0.5 - cp[:, 1] * invz / th * 0.5) * height
        proj.append((sx, sy, cp, cn, cw, cuv, m))

    # painter-friendly order: big triangles first
    def area_of(t):
        sx, sy = t[0], t[1]
        return abs((sx[1] - sx[0]) * (sy[2] - sy[0]) - (sx[2] - sx[0]) * (sy[1] - sy[0]))
    proj.sort(key=area_of, reverse=True)

    col_arr = np.asarray(color, dtype=np.float32) if color is not None else np.array([0.72, 0.72, 0.72], np.float32)
    col_flat = col_arr.reshape(-1, 3)[0] if col_arr.ndim <= 2 else col_arr
    emis = np.asarray(emission, dtype=np.float32) if emission is not None else None
    textured = (base_tex is not None) or (normal_tex is not None) or (ao_tex is not None)

    for sx, sy, cp, cn, cw, cuv, m in proj:
        area = (sx[1] - sx[0]) * (sy[2] - sy[0]) - (sx[2] - sx[0]) * (sy[1] - sy[0])
        if abs(area) < 1e-9:
            continue
        x0, x1, x2 = sx
        y0, y1, y2 = sy
        ix0 = max(int(np.floor(min(x0, x1, x2))), 0)
        ix1 = min(int(np.ceil(max(x0, x1, x2))), width - 1)
        iy0 = max(int(np.floor(min(y0, y1, y2))), 0)
        iy1 = min(int(np.ceil(max(y0, y1, y2))), height - 1)
        if ix1 < ix0 or iy1 < iy0:
            continue
        xs = np.arange(ix0, ix1 + 1) + 0.5
        ys = np.arange(iy0, iy1 + 1) + 0.5
        gx, gy = np.meshgrid(xs, ys)
        w0 = ((x1 - gx) * (y2 - gy) - (x2 - gx) * (y1 - gy)) / area
        w1 = ((x2 - gx) * (y0 - gy) - (x0 - gx) * (y2 - gy)) / area
        w2 = 1.0 - w0 - w1
        inside = (w0 >= -1e-6) & (w1 >= -1e-6) & (w2 >= -1e-6)
        if not inside.any():
            continue
        iz = 1.0 / cp[:, 2]
        iw = w0 * iz[0] + w1 * iz[1] + w2 * iz[2]
        z = 1.0 / np.maximum(iw, 1e-9)
        sub = zbuf[iy0:iy1 + 1, ix0:ix1 + 1]
        mask = inside & (z < sub)
        if not mask.any():
            continue
        pw0, pw1, pw2 = w0 * iz[0] / iw, w1 * iz[1] / iw, w2 * iz[2] / iw
        # world-space shading normal
        n = pw0[..., None] * cn[0] + pw1[..., None] * cn[1] + pw2[..., None] * cn[2]
        n /= np.maximum(np.linalg.norm(n, axis=-1, keepdims=True), 1e-9)
        if not textured:
            shade = ambient + (1 - ambient) * 0.85 * np.maximum(n @ L1, 0) + light2 * np.maximum(n @ L2, 0)
            c_use = col_arr[m] if (col_arr.ndim == 2 and len(col_arr) == M) else col_flat
            rgb = np.clip(shade[..., None] * c_use, 0, 1)
            if emis is not None:
                rgb = np.clip(rgb + emis[None, None, :] * c_use, 0, 1)
            if alpha < 1.0:
                sub_rgb = img[iy0:iy1 + 1, ix0:ix1 + 1]
                sub_rgb[mask] = sub_rgb[mask] * (1 - alpha) + rgb[mask] * alpha
            else:
                img[iy0:iy1 + 1, ix0:ix1 + 1][mask] = rgb[mask]
                sub[mask] = z[mask]
            continue
        # --- per-pixel textured shading ---
        pos = pw0[..., None] * cp[0] + pw1[..., None] * cp[1] + pw2[..., None] * cp[2]
        base = np.broadcast_to(col_flat, pos.shape).copy()
        if base_tex is not None:
            base = np.ones(pos.shape, np.float32)
            uvc = pw0[..., None] * cuv[0] + pw1[..., None] * cuv[1] + pw2[..., None] * cuv[2]
            uu = uvc[..., 0]
            vv = (1.0 - uvc[..., 1]) if uv_flip_v else uvc[..., 1]
            base = _sample(base_tex, uu, vv)[..., :3].astype(np.float64)
        Nshade = n
        if normal_tex is not None:
            uvc = pw0[..., None] * cuv[0] + pw1[..., None] * cuv[1] + pw2[..., None] * cuv[2]
            uu = uvc[..., 0]
            vv = uvc[..., 1]
            nm = _sample(normal_tex, uu, vv)[..., :3].astype(np.float64) * 2.0 - 1.0
            # tangent frame from triangle UV derivatives in world space
            dP1, dP2 = cw[1] - cw[0], cw[2] - cw[0]
            dU1, dU2 = cuv[1] - cuv[0], cuv[2] - cuv[0]
            det = dU1[0] * dU2[1] - dU2[0] * dU1[1]
            if abs(det) < 1e-14:
                det = 1e-14
            T = (dP1 * dU2[1] - dP2 * dU1[1]) / det
            B = (dP2 * dU1[0] - dP1 * dU2[0]) / det
            # orthonormalise against interpolated geometric normal (tangent space is per-texel)
            Nn = n
            T = T[None, None, :] - Nn * np.sum(Nn * T[None, None, :], axis=-1, keepdims=True)
            T /= np.maximum(np.linalg.norm(T, axis=-1, keepdims=True), 1e-9)
            B = B[None, None, :] - Nn * np.sum(Nn * B[None, None, :], axis=-1, keepdims=True)
            # match handedness with the tangent-space map (+X = T, +Y = B)
            B = B / np.maximum(np.linalg.norm(B, axis=-1, keepdims=True), 1e-9)
            Nshade = T * nm[..., 0:1] + B * nm[..., 1:2] + Nn * nm[..., 2:3]
            Nshade /= np.maximum(np.linalg.norm(Nshade, axis=-1, keepdims=True), 1e-9)
            # keep lighting on the visible hemisphere
            Nshade = np.where((Nshade * Nn).sum(-1, keepdims=True) < 0, -Nshade, Nshade)
        ndl = np.maximum(Nshade @ L1, 0)
        ndl2 = np.maximum(Nshade @ L2, 0)
        # blinn spec
        H = L1 + Vdir
        H /= np.linalg.norm(H)
        ndh = np.maximum(Nshade @ H, 0)
        spec = (ndh ** (2.0 / max(roughness, 0.05) ** 2)) * (0.04 + 0.5 * metallic) * 0.6
        shade = ambient + (1 - ambient) * 0.85 * ndl + light2 * ndl2
        if ao_tex is not None:
            uvc = pw0[..., None] * cuv[0] + pw1[..., None] * cuv[1] + pw2[..., None] * cuv[2]
            ao = _sample(ao_tex, uvc[..., 0], uvc[..., 1]).astype(np.float64)
            if ao.ndim == 3:
                ao = ao[..., 0]
            shade = ambient * (1 - ao_strength * (1 - ao)) + (1 - ambient) * 0.85 * ndl * (1 - ao_strength * 0.7 * (1 - ao)) + light2 * ndl2 * ao
        rgb = base * shade[..., None] + spec[..., None] * np.array([1.0, 1.0, 1.0]) * (1 - roughness * 0.5)
        if emis is not None:
            rgb = rgb + emis[None, None, :] * base
        rgb = np.clip(rgb, 0, 1)
        if alpha < 1.0:
            sub_rgb = img[iy0:iy1 + 1, ix0:ix1 + 1]
            sub_rgb[mask] = sub_rgb[mask] * (1 - alpha) + rgb[mask] * alpha
        else:
            img[iy0:iy1 + 1, ix0:ix1 + 1][mask] = rgb[mask]
            sub[mask] = z[mask]
    out_im = Image.fromarray((np.clip(img, 0, 1) * 255).astype(np.uint8))
    out_im._img, out_im._zbuf = img, zbuf
    return out_im


def composite_views(images, gap=4):
    w = sum(i.width for i in images) + gap * (len(images) - 1)
    h = max(i.height for i in images)
    out = Image.new("RGB", (w, h), (10, 10, 12))
    x = 0
    for im in images:
        out.paste(im, (x, 0))
        x += im.width + gap
    return out
