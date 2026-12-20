"""v16 skin painter: the v12 surf_col with
  - head coordinates warped back by DELTA (the head mesh moved -12 mm y / -18 mm z),
  - hair: strand-flow texture (crown -> hairline waves, clumps, highlights) + wispy hairline,
  - eyes: slightly wider opening, sclera only (iris + pupil are runtime discs that look around).
"""
import numpy as np

S = np.array([204, 153, 122], np.float32) / 255.0


def sm(t):
    t = np.clip(t, 0.0, 1.0); return t * t * (3 - 2 * t)


def surf_col(p, nn):
    x, y, z = p[..., 0], p[..., 1], p[..., 2]
    nx, ny, nz = nn[..., 0], nn[..., 1], nn[..., 2]
    w40 = sm((y - 1.38) / 0.06)                     # head mesh was shifted: paint in v15 coords
    y = y + 0.012 * w40
    z = z + 0.018 * w40
    col = np.empty(p.shape, np.float32); col[:] = S
    # gentle mottling
    n1 = (np.sin(x * 61.0 + y * 47.0 + z * 53.0) * 0.5 + np.sin(x * 173.0 - z * 141.0 + y * 157.0) * 0.5)
    n2 = np.sin(x * 31.0 + z * 37.0 + 1.3) * np.sin(y * 29.0 - z * 23.0)
    col += (n1 * 0.012 + n2 * 0.010)[..., None] * np.array([1.0, 0.8, 0.7], np.float32)

    # broad redness on soft / pressure areas (cheeks, nose, ears, elbows, knees)
    def tint(cx, cy, cz, sx, sy, sz, rgb, a):
        g = np.exp(-(((x - cx) / sx) ** 2 + ((y - cy) / sy) ** 2 + ((z - cz) / sz) ** 2))
        g = g[..., None] * a
        return col * (1 - g) + np.array(rgb, np.float32) / 255.0 * g
    col = tint(0.0, 1.545, -0.10, 0.030, 0.026, 0.032, (210, 140, 118), 0.22)       # nose / centre
    col = tint(0.043, 1.546, -0.075, 0.030, 0.024, 0.030, (208, 138, 118), 0.24)    # cheeks
    col = tint(-0.043, 1.546, -0.075, 0.030, 0.024, 0.030, (208, 138, 118), 0.24)
    col = tint(0.305, 1.125, 0.02, 0.035, 0.035, 0.040, (200, 132, 112), 0.18)      # elbows
    col = tint(-0.305, 1.125, 0.02, 0.035, 0.035, 0.040, (200, 132, 112), 0.18)
    col = tint(0.085, 0.505, -0.055, 0.036, 0.036, 0.040, (200, 132, 112), 0.16)    # knees
    col = tint(-0.085, 0.505, -0.055, 0.036, 0.036, 0.040, (200, 132, 112), 0.16)
    # soft occlusion: under jaw, armpits
    ao = np.exp(-(((x) / 0.07) ** 2 + ((y - 1.47) / 0.025) ** 2 + ((z + 0.03) / 0.06) ** 2)) * 0.16
    ao += np.exp(-(((np.abs(x) - 0.175) / 0.035) ** 2 + ((y - 1.37) / 0.05) ** 2 + ((z - 0.01) / 0.06) ** 2)) * 0.18
    col *= (1 - np.clip(ao, 0, 0.4))[..., None]
    # nipples (front chest surface)
    for sx_ in (-0.086, 0.086):
        g = np.exp(-(((x - sx_) / 0.012) ** 2 + ((y - 1.318) / 0.012) ** 2 + ((z + 0.115) / 0.03) ** 2)) * 0.38
        col = col * (1 - g[..., None]) + np.array([148, 98, 84], np.float32) / 255.0 * g[..., None]
    # navel
    g = np.exp(-((x / 0.006) ** 2 + ((y - 1.075) / 0.010) ** 2 + ((z + 0.105) / 0.03) ** 2)) * 0.30
    col = col * (1 - g[..., None]) + np.array([110, 74, 62], np.float32) / 255.0 * g[..., None]

    # ---- hair / scalp: strand-flow texture (crown -> hairline), clumps, highlights, wispy edge
    hline = 1.660 - 0.55 * np.maximum(0.0, z + 0.055) - 0.25 * np.maximum(0.0, np.abs(x) - 0.038)
    hl_j = hline + 0.0020 * np.sin(x * 520.0 + 0.7) * np.sin(z * 610.0 + 1.1) + 0.0013 * np.sin(x * 1150.0 + z * 900.0)
    hair = sm((y - hl_j) / 0.0040)
    phi = np.arctan2(x, z + 0.020)                 # angle around the head (0 = back of the skull)
    fall = np.clip((1.742 - y) / 0.10, 0.0, 1.0)   # 0 at the crown, 1 at the hairline
    wav = 0.55 * np.sin(phi * 4.0 + 1.1) + 0.35 * np.sin(phi * 9.0 - y * 30.0 + 0.4)
    s_main = np.sin(phi * 52.0 + wav * 2.6 + fall * 2.0 + 0.6 * np.sin(y * 140.0 + phi * 7.0))
    s_fine = np.sin(phi * 118.0 + 0.8 * wav - fall * 3.0 + np.sin(y * 90.0 + phi * 11.0) * 0.9)
    s_clump = np.sin(phi * 21.0 + 0.9 * np.sin(phi * 3.0 + 0.5) + fall * 1.3)
    tone = 0.82 + 0.22 * s_main * (0.35 + 0.65 * fall) + 0.09 * s_fine + 0.10 * s_clump
    hcol = np.array([50, 35, 26], np.float32) / 255.0
    hcol2 = np.array([96, 67, 46], np.float32) / 255.0
    hc = hcol[None, :] * np.clip(tone, 0.42, 1.32)[..., None]
    hl = np.clip((s_main * 0.5 + 0.5) * (0.35 + 0.65 * fall) - 0.60, 0, 1)[..., None] * 0.60
    hc = hc * (1 - hl) + hcol2[None, :] * hl * 1.12
    col = col * (1 - hair[..., None]) + hc * hair[..., None]
    # short wisps of hair just below the hairline (breaks the edge)
    wisp = sm((y - (hl_j - 0.0030)) / 0.0030) * (1 - hair)
    wisp = wisp * np.clip(0.5 + 0.5 * np.sin(x * 1900.0 + 0.4) * np.sin(z * 1700.0 + phi * 30.0), 0, 1) * 0.55
    col = col * (1 - wisp[..., None]) + (hcol * 0.9)[None, :] * wisp[..., None]

    # ---- face features (front of the face only)
    ff = sm((-nz - 0.10) / 0.35) * sm((-z - 0.020) / 0.03) * sm((0.072 - np.abs(x)) / 0.010) \
         * sm((y - 1.462) / 0.02) * sm((1.690 - y) / 0.01)
    if np.any(ff > 0.01):
        def mixc(rgb, a):
            nonlocal col
            a = np.clip(a * ff, 0, 1)[..., None]
            col = col * (1 - a) + np.array(rgb, np.float32) / 255.0 * a
        # eye shadow socket
        for ex in (-0.0305, 0.0305):
            side = 1.0 if ex > 0 else -1.0
            q = (ex - x) * side                     # inward-positive coordinate across the eye
            dy = y - 1.5855
            a = np.exp(-((q / 0.017) ** 2 + (dy / 0.011) ** 2)) * 0.16
            mixc((150, 108, 92), a)
        # eyes (sclera only: the iris / pupil are the runtime discs), lash line, crease, brow
        for ex in (-0.0305, 0.0305):
            side = 1.0 if ex > 0 else -1.0
            lx = x - ex
            dy = y - 1.5855
            h = 0.0072 * np.sqrt(np.clip(1 - (lx / 0.0158) ** 2, 0, 1))
            # eye opening (slightly lower inner corner, higher outer)
            dyc = dy - 0.0006 * np.clip(-lx * side / 0.015, -1, 1)
            openm = np.clip((h - np.abs(dyc)) / 0.0012, 0, 1) * (np.abs(lx) < 0.0158)
            # sclera (shaded near the lids, a bit pink toward the corners)
            edge = np.clip(np.abs(dyc) / np.maximum(h, 1e-4), 0, 1)
            corner = np.clip((np.abs(lx) / 0.0158 - 0.55) / 0.45, 0, 1)
            scl = (np.array([238, 230, 222], np.float32)[None, :] * (1 - 0.38 * edge[..., None]) * (1 - 0.25 * corner[..., None])
                   + np.array([156, 112, 98], np.float32)[None, :] * (0.38 * edge[..., None] + 0.25 * corner[..., None]))
            scl = np.clip(scl / 255.0, 0, 1)
            a = np.clip(openm * 1.6, 0, 1)[..., None]
            col = col * (1 - a) + scl * a
            # upper lash line (dark rim on the top edge of the opening)
            lash = np.clip(1 - np.abs(dyc - h * 0.98) / 0.0016, 0, 1) * (np.abs(lx) < 0.0170)
            lash = np.maximum(lash, np.clip(1 - np.abs(dyc + h * 0.98) / 0.0009, 0, 1) * (np.abs(lx) < 0.0155) * 0.45)
            mixc((34, 24, 18), lash * 0.95)
            # eyelid crease
            cr = np.clip(1 - np.abs(dyc - (h + 0.0065)) / 0.0016, 0, 1) * (np.abs(lx) < 0.0175)
            mixc((118, 82, 66), cr * 0.42)
            # eyebrow: arched band above the eye
            t = np.clip((np.abs(x) - 0.010) / 0.042, 0, 1)
            yb = 1.6045 + 0.0050 * np.sin(t * np.pi) - 0.0020 * t
            th = 0.0042 * (0.55 + 0.45 * np.sin(np.clip(t, 0, 1) * np.pi)) * (np.abs(x) >= 0.010) * (np.abs(x) <= 0.052)
            brow = np.clip(1 - np.abs(y - yb) / np.maximum(th, 1e-4), 0, 1) * (np.abs(x) >= 0.010) * (np.abs(x) <= 0.052)
            brow *= 1.0 + 0.15 * np.sin(x * 1100.0 + y * 400.0)
            mixc((58, 40, 27), np.clip(brow * 1.15, 0, 1) * 0.95)
        # nostrils + nose shading
        for nx_ in (-0.0105, 0.0105):
            g = np.exp(-(((x - nx_) / 0.0056) ** 2 + ((y - 1.5315) / 0.0028) ** 2))
            mixc((66, 38, 33), np.clip(g * 1.25, 0, 1) * 0.88)
        alar = np.exp(-(((np.abs(x) - 0.0195) / 0.0028) ** 2 + ((y - 1.542) / 0.011) ** 2)) * 0.28
        mixc((140, 88, 74), alar)
        # philtrum shadow
        mixc((140, 96, 82), np.exp(-((x / 0.0032) ** 2 + ((y - 1.521) / 0.006) ** 2)) * 0.20)
        # lips
        up = np.exp(-((x / 0.0235) ** 4 + ((y - 1.5180) / 0.0050) ** 4))
        lo = np.exp(-((x / 0.0215) ** 4 + ((y - 1.5062) / 0.0062) ** 4))
        lips = np.clip(np.maximum(up, lo) * 1.35, 0, 1)
        lipc = np.array([170, 96, 90], np.float32) / 255.0
        a = (lips * 0.88)[..., None]
        col = col * (1 - a) + lipc * a
        # mouth line
        ml = np.exp(-((y - 1.5124) / 0.00105) ** 2) * (np.abs(x) < 0.0265) * (0.55 + 0.45 * np.clip(1 - (x / 0.027) ** 2, 0, 1))
        mixc((80, 38, 35), np.clip(ml * 1.5, 0, 1) * 0.92)
        # chin crease
        mixc((150, 104, 88), np.exp(-((x / 0.016) ** 2 + ((y - 1.491) / 0.0026) ** 2)) * 0.18)
    return np.clip(col, 0, 1)
