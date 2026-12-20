"""v17 skin painter (for the clean SDF body + school hands).
Paints in rest-space 3D coordinates (the UV atlas is baked per texel):
  base skin, mottling, pressure redness, nipples, navel, short cropped hair with strand flow,
  sclera-only eye openings (iris + pupil are the runtime discs), lashes, brows, nostrils, lips.
Face coordinates follow v17_base.py: eyes (+-0.0315, 1.5865, front ~-0.0987),
nose tip (0, 1.552, -0.128), lips 1.5205 / 1.5075, chin 1.487, ear 1.585.
"""
import numpy as np

S = np.array([204, 153, 122], np.float32) / 255.0


def sm(t):
    t = np.clip(t, 0.0, 1.0); return t * t * (3 - 2 * t)


def surf_col(p, nn):
    x, y, z = p[..., 0], p[..., 1], p[..., 2]
    nx, ny, nz = nn[..., 0], nn[..., 1], nn[..., 2]
    ax = np.abs(x)
    col = np.empty(p.shape, np.float32); col[:] = S
    # gentle skin mottling
    n1 = (np.sin(x * 61.0 + y * 47.0 + z * 53.0) * 0.5 + np.sin(x * 173.0 - z * 141.0 + y * 157.0) * 0.5)
    n2 = np.sin(x * 31.0 + z * 37.0 + 1.3) * np.sin(y * 29.0 - z * 23.0)
    col += (n1 * 0.012 + n2 * 0.010)[..., None] * np.array([1.0, 0.8, 0.7], np.float32)

    def tint(cx, cy, cz, sx, sy, sz, rgb, a):
        g = np.exp(-(((x - cx) / sx) ** 2 + ((y - cy) / sy) ** 2 + ((z - cz) / sz) ** 2))
        g = g[..., None] * a
        return col * (1 - g) + np.array(rgb, np.float32) / 255.0 * g
    # soft redness: nose / cheeks / ears / elbows / knees / knuckles
    col = tint(0.0, 1.549, -0.118, 0.026, 0.024, 0.030, (210, 140, 118), 0.16)
    for sx_ in (-0.040, 0.040):
        col = tint(sx_, 1.548, -0.080, 0.028, 0.024, 0.028, (208, 138, 118), 0.16)
        col = tint(sx_ * 2.05, 1.585, 0.006, 0.022, 0.034, 0.024, (202, 134, 114), 0.18)   # ears
    for sx_ in (-0.212, 0.212):
        col = tint(sx_, 1.093, 0.042, 0.030, 0.032, 0.034, (200, 132, 112), 0.16)         # elbows
    for sx_ in (-0.097, 0.097):
        col = tint(sx_, 0.476, -0.055, 0.034, 0.036, 0.036, (200, 132, 112), 0.16)        # knees
    # soft occlusion under jaw, armpits, groin crease, under glutes
    ao = np.exp(-((x / 0.045) ** 2 + ((y - 1.468) / 0.020) ** 2 + ((z + 0.030) / 0.045) ** 2)) * 0.16
    ao += np.exp(-(((ax - 0.165) / 0.025) ** 2 + ((y - 1.315) / 0.035) ** 2 + ((z - 0.010) / 0.045) ** 2)) * 0.16
    ao += np.exp(-((x / 0.020) ** 2 + ((y - 0.862) / 0.024) ** 2 + ((z + 0.030) / 0.045) ** 2)) * 0.12
    ao += np.exp(-((x / 0.035) ** 2 + ((y - 0.838) / 0.022) ** 2 + ((z - 0.070) / 0.045) ** 2)) * 0.14
    col *= (1 - np.clip(ao, 0, 0.4))[..., None]
    # nipples + areola (front chest; only the front-facing side counts)
    ff_chest = sm((-nz - 0.15) / 0.35) * sm((-z - 0.030) / 0.030)
    for sx_ in (-0.078, 0.078):
        g = np.exp(-(((x - sx_) / 0.015) ** 2 + ((y - 1.300) / 0.013) ** 2)) * ff_chest * 0.22
        col = col * (1 - g[..., None]) + np.array([176, 116, 98], np.float32) / 255.0 * g[..., None]
        g = np.exp(-(((x - sx_) / 0.0055) ** 2 + ((y - 1.300) / 0.0055) ** 2)) * ff_chest * 0.38
        col = col * (1 - g[..., None]) + np.array([140, 90, 76], np.float32) / 255.0 * g[..., None]
    # navel (small vertical dimple on the belly)
    g = np.exp(-((x / 0.0040) ** 2 + ((y - 1.072) / 0.0065) ** 2)) * sm((-nz - 0.1) / 0.3) * 0.28
    col = col * (1 - g[..., None]) + np.array([110, 76, 64], np.float32) / 255.0 * g[..., None]
    # subtle chest / abdomen shading: sternum line, pec underside, linea alba
    front = sm((-nz - 0.15) / 0.35) * sm((0.150 - ax) / 0.030)
    g = np.exp(-((x / 0.0070) ** 2 + ((y - 1.245) / 0.070) ** 2)) * front * 0.05
    g += np.exp(-((x / 0.0060) ** 2 + ((y - 1.160) / 0.080) ** 2)) * front * 0.04
    col *= (1 - np.clip(g, 0, 0.35))[..., None]

    # ---- hair / scalp: strand-flow texture (crown -> hairline), short cropped cut
    # hairline: forehead ~1.655, temples drop toward the ear tops, nape ~1.485 at the back
    back = sm((z + 0.015) / 0.095)                       # 0 at the face, 1 at the back of the skull
    hipline = 1.666 - 0.175 * back - 0.030 * sm((z - 0.020) / 0.060)
    hipline += 0.0045 * sm((ax - 0.026) / 0.028) * (1 - 0.6 * back)                              # slightly receding temples
    hipline -= 0.040 * sm((ax - 0.052) / 0.022) * sm((z + 0.055) / 0.045) * (1 - 0.55 * back)   # sideburns
    hl_j = hipline + 0.0022 * np.sin(x * 520.0 + 0.7) * np.sin(z * 610.0 + 1.1) + 0.0014 * np.sin(x * 1150.0 + z * 900.0)
    hair = sm((y - hl_j) / 0.0045)
    # keep the ears and the face clear
    hair *= 1 - sm((ax - 0.074) / 0.008) * (1 - sm((y - 1.560) / 0.020)) * sm((z + 0.060) / 0.030)
    phi = np.arctan2(x, z + 0.020)                       # angle around the skull (0 = back)
    fall = np.clip((1.742 - y) / 0.11, 0.0, 1.0)         # 0 at the crown, 1 at the hairline
    wav = 0.55 * np.sin(phi * 4.0 + 1.1) + 0.35 * np.sin(phi * 9.0 - y * 30.0 + 0.4)
    s_main = np.sin(phi * 54.0 + wav * 2.6 + fall * 2.0 + 0.6 * np.sin(y * 140.0 + phi * 7.0))
    s_fine = np.sin(phi * 122.0 + 0.8 * wav - fall * 3.0 + np.sin(y * 90.0 + phi * 11.0) * 0.9)
    s_clump = np.sin(phi * 22.0 + 0.9 * np.sin(phi * 3.0 + 0.5) + fall * 1.3)
    tone = 0.84 + 0.22 * s_main * (0.35 + 0.65 * fall) + 0.09 * s_fine + 0.10 * s_clump
    hcol = np.array([46, 32, 24], np.float32) / 255.0
    hcol2 = np.array([92, 64, 44], np.float32) / 255.0
    hc = hcol[None, :] * np.clip(tone, 0.42, 1.34)[..., None]
    hl = np.clip((s_main * 0.5 + 0.5) * (0.35 + 0.65 * fall) - 0.60, 0, 1)[..., None] * 0.58
    hc = hc * (1 - hl) + hcol2[None, :] * hl * 1.12
    col = col * (1 - hair[..., None]) + hc * hair[..., None]
    # short wisps just below the hairline (breaks the paint edge)
    wisp = sm((y - (hl_j - 0.0032)) / 0.0032) * (1 - hair)
    wisp = wisp * np.clip(0.5 + 0.5 * np.sin(x * 1900.0 + 0.4) * np.sin(z * 1700.0 + phi * 30.0), 0, 1) * 0.5
    col = col * (1 - wisp[..., None]) + (hcol * 0.9)[None, :] * wisp[..., None]
    # subtle shaved stubble shadow on the jaw / upper lip? kept clean-shaven

    # ---- face features (front of the face only)
    ff = sm((-nz - 0.05) / 0.35) * sm((-z - 0.035) / 0.03) * sm((0.074 - ax) / 0.010) \
         * sm((y - 1.458) / 0.02) * sm((1.690 - y) / 0.01)
    if np.any(ff > 0.01):
        def mixc(rgb, a):
            nonlocal col
            a = np.clip(a * ff, 0, 1)[..., None]
            col = col * (1 - a) + np.array(rgb, np.float32) / 255.0 * a
        for ex in (-0.0315, 0.0315):
            side = 1.0 if ex > 0 else -1.0
            q = (ex - x) * side                 # inward-positive across the eye
            dy = y - 1.5865
            # eye socket shadow
            mixc((150, 108, 92), np.exp(-((q / 0.019) ** 2 + (dy / 0.012) ** 2)) * 0.15)
        # eyes: sclera only (iris + pupil are runtime discs), lash lines, crease, brows
        for ex in (-0.0315, 0.0315):
            side = 1.0 if ex > 0 else -1.0
            lx = x - ex
            dy = y - 1.5865
            # opening: almond, ~15 mm half-width, ~6.8 mm half-height (fits the lids)
            h = 0.0068 * np.sqrt(np.clip(1 - (lx / 0.0154) ** 2, 0, 1))
            dyc = dy - 0.0007 * np.clip(-lx * side / 0.015, -1, 1)
            openm = np.clip((h - np.abs(dyc)) / 0.0010, 0, 1) * (np.abs(lx) < 0.0154)
            # sclera (shaded near the lids, a bit pink toward the corners)
            edge = np.clip(np.abs(dyc) / np.maximum(h, 1e-4), 0, 1)
            corner = np.clip((np.abs(lx) / 0.0154 - 0.55) / 0.45, 0, 1)
            scl = (np.array([238, 230, 222], np.float32)[None, :] * (1 - 0.40 * edge[..., None]) * (1 - 0.28 * corner[..., None])
                   + np.array([154, 110, 96], np.float32)[None, :] * (0.40 * edge[..., None] + 0.28 * corner[..., None]))
            scl = np.clip(scl / 255.0, 0, 1)
            a = np.clip(openm * 1.5, 0, 1)[..., None]
            col = col * (1 - a) + scl * a
            # lash line: dark upper rim, lighter lower rim
            lash = np.clip(1 - np.abs(dyc - h * 0.98) / 0.0016, 0, 1) * (np.abs(lx) < 0.0168)
            lash = np.maximum(lash, np.clip(1 - np.abs(dyc + h * 0.98) / 0.0009, 0, 1) * (np.abs(lx) < 0.0152) * 0.45)
            mixc((34, 24, 18), lash * 0.95)
            # eyelid fold above the lash line
            cr = np.clip(1 - np.abs(dyc - (h + 0.0072)) / 0.0016, 0, 1) * (np.abs(lx) < 0.0172)
            mixc((118, 82, 66), cr * 0.40)
            # eyebrow: arched band above the eye
            t = np.clip((ax - 0.010) / 0.043, 0, 1)
            yb = 1.6055 + 0.0048 * np.sin(t * np.pi) - 0.0022 * t
            th = 0.0042 * (0.55 + 0.45 * np.sin(np.clip(t, 0, 1) * np.pi)) * (ax >= 0.010) * (ax <= 0.053)
            brow = np.clip(1 - np.abs(y - yb) / np.maximum(th, 1e-4), 0, 1) * (ax >= 0.010) * (ax <= 0.053)
            brow *= 1.0 + 0.15 * np.sin(x * 1100.0 + y * 400.0)
            mixc((58, 40, 27), np.clip(brow * 1.15, 0, 1) * 0.92)
        # nostrils (surface dimples sit at +-0.0078, 1.540) + alar creases
        for nx_ in (-0.0078, 0.0078):
            g = np.exp(-(((x - nx_) / 0.0038) ** 2 + ((y - 1.5395) / 0.0023) ** 2))
            mixc((62, 36, 31), np.clip(g * 1.3, 0, 1) * 0.90)
        alar = np.exp(-(((ax - 0.0180) / 0.0022) ** 2 + ((y - 1.548) / 0.009) ** 2)) * 0.30
        mixc((140, 88, 74), alar)
        # nose side / under-tip shading
        mixc((146, 96, 82), np.exp(-((x / 0.0030) ** 2 + ((y - 1.531) / 0.006) ** 2)) * 0.22)
        # philtrum shadow
        mixc((140, 96, 82), np.exp(-((x / 0.0032) ** 2 + ((y - 1.528) / 0.006) ** 2)) * 0.20)
        # lips (centres 1.5205 upper / 1.5075 lower)
        up = np.exp(-((x / 0.0255) ** 4)) * np.exp(-(((y - 1.5205) / 0.0044) ** 2))
        lo = np.exp(-((x / 0.0230) ** 4)) * np.exp(-(((y - 1.5072) / 0.0058) ** 2))
        lips = np.clip(np.maximum(up, lo) * 1.15, 0, 1)
        lipc = np.array([164, 100, 92], np.float32) / 255.0
        a = (lips * 0.62)[..., None]
        col = col * (1 - a) + lipc * a
        # mouth line
        ml = np.exp(-((y - 1.5140) / 0.00105) ** 2) * (ax < 0.0295) * (0.55 + 0.45 * np.clip(1 - (x / 0.030) ** 2, 0, 1))
        mixc((80, 38, 35), np.clip(ml * 1.5, 0, 1) * 0.92)
        # chin crease
        mixc((150, 104, 88), np.exp(-((x / 0.017) ** 2 + ((y - 1.492) / 0.0028) ** 2)) * 0.18)
    return np.clip(col, 0, 1)
