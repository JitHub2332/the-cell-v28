"""v17 clean base + fat + muscle shells (fresh build, not Z-Anatomy).

Builds three closed, symmetric SDF shells on one grid:
  skin   : body + neck + head + feet (no genital geometry, no hands: school hands are added later)
  fat    : skin pushed inward by t_fat(p) (5-22 mm; belly, hips, buttocks, thighs, cheeks thicker)
  muscle : skin pushed inward by t_fat + 14 mm - bulge(p) (pecs, abs, delts, quads, calves, glutes...)
           -> at least 6 mm clear gap between skin/fat and fat/muscle everywhere.

Symmetry: every shape is evaluated at |x|, so the mesh is exactly mirror-symmetric.
Outputs: work/out/v17_skin_body.npz, v17_fat.npz, v17_muscle.npz (V,F float32/int32).
Usage: PYTHONPATH=/tmp/pylibs python3 -u work/v17_base.py [--skin-only] [--vox 0.0022]
"""
import os, sys, time
import numpy as np
import scipy.sparse as sp
from scipy.sparse.csgraph import connected_components
from skimage import measure
import fast_simplification as fs

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = f'{ROOT}/work/out'
VOX = 0.0022
LO = np.array([-0.315, 0.000, -0.180], np.float32)
HI = np.array([0.315, 1.745, 0.170], np.float32)
SKIN_TARGET = 50000
FAT_TARGET = 15000
MUSCLE_TARGET = 26000
GAP_BASE = 0.014       # base fat-to-muscle gap (bulge up to 0.008 leaves >= 6 mm)


def log(*a): print(*a, flush=True)


# ------------------------------------------------------------------ SDF helpers
def sm(t):
    t = np.clip(t, 0.0, 1.0); return t * t * (3.0 - 2.0 * t)


def smin(a, b, k):
    h = np.clip(0.5 + 0.5 * (b - a) / k, 0.0, 1.0)
    return b * (1 - h) + a * h - k * h * (1 - h)


def smax(a, b, k):
    return -smin(-a, -b, k)


def sphere(x, y, z, cx, cy, cz, r):
    return np.sqrt((x - cx) ** 2 + (y - cy) ** 2 + (z - cz) ** 2) - r


def ellip(x, y, z, cx, cy, cz, rx, ry, rz):
    qx = (x - cx) / rx; qy = (y - cy) / ry; qz = (z - cz) / rz
    k0 = np.sqrt(qx * qx + qy * qy + qz * qz)
    k1 = np.sqrt((qx / rx) ** 2 + (qy / ry) ** 2 + (qz / rz) ** 2)
    return k0 * (k0 - 1.0) / np.maximum(k1, 1e-6)


def tcap(x, y, z, ax, ay, az, bx, by, bz, r1, r2):
    """Capsule from A to B with radius linearly changing r1 -> r2 (good smooth limb field)."""
    bax = bx - ax; bay = by - ay; baz = bz - az
    l2 = bax * bax + bay * bay + baz * baz
    px = x - ax; py = y - ay; pz = z - az
    t = np.clip((px * bax + py * bay + pz * baz) / l2, 0.0, 1.0)
    dx = px - bax * t; dy = py - bay * t; dz = pz - baz * t
    return np.sqrt(dx * dx + dy * dy + dz * dz) - (r1 + (r2 - r1) * t)


# ------------------------------------------------------------------ skin SDF
def hair_mask(x, y, z, xa):
    """1 where scalp hair sits (used by geometry thickness + paint)."""
    yh = 1.661 - 0.060 * sm((z + 0.030) / 0.100) - 0.018 * sm((xa - 0.030) / 0.040)
    m = sm((y - yh) / 0.008)
    # never on the face front / temples below the hairline; only the outer head shell
    return m


def skin_sdf(xs, ys, zs, detail=True):
    """Signed distance of the clean body shell. xs, ys, zs are broadcastable arrays.
    All paired parts use xa = |xs| so the field is exactly symmetric."""
    x = np.abs(xs).astype(np.float32)
    y = ys.astype(np.float32); z = zs.astype(np.float32)

    # ---------------- torso core
    f = ellip(x, y, z, 0.0, 0.945, 0.005, 0.148, 0.102, 0.094)          # pelvis
    f = smin(f, ellip(x, y, z, 0.0, 1.085, 0.000, 0.134, 0.114, 0.086), 0.062)   # waist
    f = smin(f, ellip(x, y, z, 0.0, 1.265, 0.004, 0.146, 0.145, 0.098), 0.062)   # ribcage
    f = smin(f, ellip(x, y, z, 0.0, 1.372, 0.008, 0.178, 0.068, 0.090), 0.042)   # shoulder yoke
    f = smin(f, ellip(x, y, z, 0.0, 1.310, 0.050, 0.140, 0.125, 0.058), 0.040)   # upper back
    # pecs (two mirrored, flat male shape: mass mostly width, only a few mm proud of the ribs)
    f = smin(f, ellip(x, y, z, 0.066, 1.306, -0.060, 0.074, 0.056, 0.036), 0.036)
    # lats / obliques
    f = smin(f, ellip(x, y, z, 0.122, 1.265, 0.040, 0.040, 0.100, 0.055), 0.035)
    f = smin(f, ellip(x, y, z, 0.106, 1.105, 0.004, 0.034, 0.050, 0.054), 0.040)
    # trapezius slope (neck to shoulder)
    f = smin(f, tcap(x, y, z, 0.030, 1.448, 0.024, 0.128, 1.396, 0.016, 0.030, 0.027), 0.032)
    # glutes (two mirrored) + shallow natal cleft (kept closed, carved by an outside cylinder)
    f = smin(f, ellip(x, y, z, 0.068, 0.925, 0.052, 0.074, 0.078, 0.056), 0.024)
    groove = tcap(x, y, z, 0.0, 0.845, 0.126, 0.0, 0.984, 0.126, 0.021, 0.021)
    f = smax(f, -groove, 0.016)
    # smooth closed groin (no genital geometry)
    f = smin(f, ellip(x, y, z, 0.0, 0.892, -0.042, 0.040, 0.048, 0.036), 0.030)
    # mild sternum / linea alba groove on the torso front (soft, shallow)
    stg = tcap(x, y, z, 0.0, 1.155, -0.100, 0.0, 1.330, -0.101, 0.011, 0.011)
    f = smax(f, -stg, 0.020)

    # ---------------- legs + feet (mirrored)
    leg = tcap(x, y, z, 0.100, 0.945, 0.004, 0.097, 0.500, 0.006, 0.080, 0.063)    # thigh
    leg = smin(leg, ellip(x, y, z, 0.100, 0.710, -0.032, 0.054, 0.120, 0.038), 0.030)  # quad
    leg = smin(leg, ellip(x, y, z, 0.101, 0.700, 0.038, 0.048, 0.110, 0.038), 0.030)   # hamstring
    # knee core + patella (kneecap): rounded boss, blended into the knee, with a lower apex
    leg = smin(leg, sphere(x, y, z, 0.097, 0.472, 0.004, 0.061), 0.020)
    leg = smin(leg, ellip(x, y, z, 0.097, 0.478, -0.050, 0.024, 0.030, 0.015), 0.014)
    leg = smin(leg, sphere(x, y, z, 0.097, 0.462, -0.053, 0.014), 0.011)
    # shin: knee -> calf -> ankle
    leg = smin(leg, tcap(x, y, z, 0.097, 0.472, 0.004, 0.096, 0.300, 0.004, 0.060, 0.050), 0.020)
    leg = smin(leg, tcap(x, y, z, 0.096, 0.300, 0.004, 0.096, 0.085, 0.010, 0.050, 0.034), 0.020)
    leg = smin(leg, ellip(x, y, z, 0.098, 0.360, 0.038, 0.043, 0.082, 0.040), 0.030)   # calf
    leg = smin(leg, ellip(x, y, z, 0.096, 0.315, -0.028, 0.019, 0.108, 0.019), 0.022)  # tibia ridge
    # foot (flattened sole, 5 toes: big toe on the inner / small-x side)
    foot = sphere(x, y, z, 0.096, 0.043, 0.046, 0.038)
    foot = smin(foot, ellip(x, y, z, 0.098, 0.034, -0.024, 0.049, 0.034, 0.080), 0.022)
    foot = smin(foot, ellip(x, y, z, 0.102, 0.026, -0.094, 0.056, 0.026, 0.055), 0.020)
    toes = tcap(x, y, z, 0.066, 0.024, -0.126, 0.066, 0.022, -0.161, 0.018, 0.016)
    toes = smin(toes, tcap(x, y, z, 0.091, 0.022, -0.130, 0.091, 0.020, -0.158, 0.013, 0.011), 0.006)
    toes = smin(toes, tcap(x, y, z, 0.110, 0.021, -0.127, 0.110, 0.019, -0.153, 0.012, 0.010), 0.006)
    toes = smin(toes, tcap(x, y, z, 0.126, 0.020, -0.122, 0.127, 0.018, -0.145, 0.011, 0.009), 0.006)
    toes = smin(toes, tcap(x, y, z, 0.140, 0.019, -0.115, 0.141, 0.018, -0.136, 0.010, 0.0085), 0.006)
    foot = smin(foot, toes, 0.010)
    leg = smin(leg, foot, 0.024)
    f = smin(f, leg, 0.035)

    # ---------------- arms (mirrored; clear of torso below the armpit)
    arm = ellip(x, y, z, 0.188, 1.346, 0.006, 0.050, 0.052, 0.053)                     # deltoid
    arm = smin(arm, tcap(x, y, z, 0.202, 1.328, 0.010, 0.210, 1.100, 0.012, 0.046, 0.042), 0.026)
    arm = smin(arm, ellip(x, y, z, 0.207, 1.225, -0.016, 0.034, 0.075, 0.032), 0.024)  # biceps
    arm = smin(arm, ellip(x, y, z, 0.209, 1.215, 0.036, 0.034, 0.080, 0.030), 0.024)   # triceps
    arm = smin(arm, sphere(x, y, z, 0.211, 1.097, 0.014, 0.041), 0.026)                # elbow
    arm = smin(arm, sphere(x, y, z, 0.211, 1.093, 0.042, 0.017), 0.016)                # olecranon
    arm = smin(arm, tcap(x, y, z, 0.212, 1.090, 0.012, 0.236, 0.960, 0.018, 0.040, 0.0245), 0.026)
    arm = smin(arm, ellip(x, y, z, 0.212, 1.038, 0.000, 0.034, 0.058, 0.035), 0.026)   # brachioradialis
    arm = smin(arm, tcap(x, y, z, 0.236, 0.968, 0.018, 0.238, 0.944, 0.018, 0.0245, 0.022), 0.016)  # wrist stump
    # shoulder blend: small kernel, plus the mesh gap at the armpit is wider than the kernel
    f = smin(f, arm, 0.018)

    # ---------------- neck + head
    neck = tcap(x, y, z, 0.0, 1.425, 0.012, 0.0, 1.540, 0.002, 0.055, 0.047)
    neck = smin(neck, tcap(x, y, z, 0.028, 1.452, -0.018, 0.050, 1.542, -0.020, 0.013, 0.011), 0.020)  # SCM
    f = smin(f, neck, 0.034)

    h = ellip(x, y, z, 0.0, 1.613, 0.010, 0.079, 0.103, 0.095)             # skull
    h = smin(h, ellip(x, y, z, 0.0, 1.562, -0.026, 0.061, 0.082, 0.068), 0.040)   # face
    h = smin(h, ellip(x, y, z, 0.034, 1.558, -0.056, 0.020, 0.022, 0.024), 0.030)  # cheek pad
    h = smin(h, ellip(x, y, z, 0.047, 1.523, -0.030, 0.023, 0.032, 0.030), 0.024)  # jaw angle
    h = smin(h, ellip(x, y, z, 0.0, 1.507, -0.040, 0.052, 0.040, 0.060), 0.026)    # lower jaw
    h = smin(h, ellip(x, y, z, 0.0, 1.487, -0.086, 0.028, 0.024, 0.026), 0.022)    # chin
    h = smin(h, ellip(x, y, z, 0.047, 1.573, -0.060, 0.022, 0.016, 0.026), 0.028)  # cheekbone
    h = smin(h, tcap(x, y, z, 0.010, 1.603, -0.084, 0.056, 1.603, -0.074, 0.0080, 0.0072), 0.026)  # brow ridge
    # eye sockets (very shallow), eyeballs (exposed domes), thin lids wrapped at the rim
    if detail:
        sock = ellip(x, y, z, 0.0315, 1.5860, -0.099, 0.021, 0.013, 0.0045)
        h = smax(h, -sock, 0.010)
        h = smin(h, ellip(x, y, z, 0.0315, 1.5865, -0.0835, 0.0152, 0.0152, 0.0152), 0.004)
        ul = tcap(x, y, z, 0.0160, 1.5900, -0.0885, 0.0315, 1.5970, -0.0910, 0.0026, 0.0026)
        ul = smin(ul, tcap(x, y, z, 0.0315, 1.5970, -0.0910, 0.0470, 1.5900, -0.0875, 0.0026, 0.0023), 0.004)
        ll = tcap(x, y, z, 0.0160, 1.5895, -0.0880, 0.0315, 1.5790, -0.0900, 0.0020, 0.0022)
        ll = smin(ll, tcap(x, y, z, 0.0315, 1.5790, -0.0900, 0.0470, 1.5895, -0.0870, 0.0022, 0.0018), 0.004)
        h = smin(h, smin(ul, ll, 0.004), 0.004)
    # nose: narrow bridge -> rounded tip + small alae, then shallow nostril dimples
    n = tcap(x, y, z, 0.0, 1.603, -0.088, 0.0, 1.563, -0.103, 0.0068, 0.0086)
    n = smin(n, ellip(x, y, z, 0.0, 1.552, -0.115, 0.0115, 0.0112, 0.0125), 0.010)
    n = smin(n, ellip(x, y, z, 0.0120, 1.5480, -0.104, 0.0065, 0.0060, 0.0085), 0.007)
    if detail:
        dimple = ellip(x, y, z, 0.0078, 1.5410, -0.1115, 0.0040, 0.0028, 0.0048)
        n = smax(n, -dimple, 0.0035)
    h = smin(h, n, 0.012)
    # lips (upper + lower mound) and a soft mouth crease
    lp = ellip(x, y, z, 0.0, 1.5205, -0.092, 0.0285, 0.0062, 0.0086)
    lp = smin(lp, ellip(x, y, z, 0.0, 1.5075, -0.091, 0.0260, 0.0072, 0.0086), 0.006)
    h = smin(h, lp, 0.012)
    if detail:
        mline = tcap(x, y, z, 0.0, 1.5140, -0.1025, 0.0250, 1.5148, -0.0955, 0.0013, 0.0011)
        h = smax(h, -mline, 0.0028)
    # ears (smaller; outer shell + concha bowl + tragus)
    ear = ellip(x, y, z, 0.082, 1.585, 0.008, 0.010, 0.026, 0.015)
    h = smin(h, ear, 0.008)
    if detail:
        concha = ellip(x, y, z, 0.0895, 1.585, 0.005, 0.0060, 0.015, 0.0085)
        h = smax(h, -concha, 0.004)
        h = smin(h, sphere(x, y, z, 0.080, 1.579, -0.002, 0.0045), 0.005)
    f = smin(f, h, 0.030)

    # hair: slightly raised scalp volume above the hairline (painted strands later)
    if detail:
        hm = hair_mask(x, y, z, x)
        f = f - 0.0032 * hm

    # flat soles on the padded floor
    f = np.maximum(f, 0.004 - y)
    return f.astype(np.float32)


# ------------------------------------------------------------------ thickness maps
def fat_thickness(x, y, z):
    """Skin -> fat gap in metres (>= 5 mm). Thicker on belly, hips, buttocks, thighs, cheeks."""
    xa = np.abs(x)
    t = np.full(np.broadcast_shapes(x.shape, y.shape, z.shape), 0.0052, np.float32)
    t += 0.0130 * np.exp(-(((y - 1.095) / 0.115) ** 2 + ((z + 0.060) / 0.095) ** 2)) * (1.0 - 0.60 * sm((xa - 0.110) / 0.050))     # belly
    t += 0.0080 * np.exp(-(((y - 0.955) / 0.090) ** 2)) * np.clip((xa - 0.040) / 0.070, 0, 1) * sm((0.060 - np.abs(z - 0.005)) / 0.060)  # hips / flanks
    t += 0.0095 * np.exp(-(((y - 0.925) / 0.085) ** 2 + ((z - 0.085) / 0.065) ** 2)) * (1.0 - 0.5 * sm((xa - 0.115) / 0.050))          # buttocks
    t += 0.0065 * np.exp(-(((y - 0.720) / 0.170) ** 2)) * np.clip((z + 0.035) / 0.080, -0.3, 1.0) * np.clip((xa - 0.035) / 0.060, 0, 1)  # thighs
    t += 0.0045 * (sm((y - 1.22) / 0.07) * (1 - sm((y - 1.36) / 0.05)) * sm((-z - 0.045) / 0.05) * sm((xa - 0.020) / 0.04))            # chest
    t += 0.0048 * np.exp(-(((y - 1.545) / 0.038) ** 2 + ((z + 0.070) / 0.040) ** 2)) * sm((xa - 0.020) / 0.025) * (1 - sm((xa - 0.072) / 0.020))  # cheeks
    return np.clip(t, 0.0048, 0.024).astype(np.float32)


def muscle_bulge(x, y, z):
    """How far a muscle belly pushes the muscle shell toward the skin (0..8 mm)."""
    xa = np.abs(x)
    b = np.zeros(np.broadcast_shapes(x.shape, y.shape, z.shape), np.float32)
    # pectorals
    b += 0.0065 * sm((y - 1.255) / 0.035) * sm((1.365 - y) / 0.035) * sm((-z - 0.020) / 0.050) * sm((xa - 0.015) / 0.030) * sm((0.150 - xa) / 0.030)
    # abdominals (with linea alba + tendinous grooves carved out)
    absm = sm((y - 1.060) / 0.040) * sm((1.245 - y) / 0.035) * sm((-z - 0.020) / 0.040) * sm((0.085 - xa) / 0.030)
    gro = 1.0 - 0.65 * np.exp(-((xa / 0.008) ** 2))
    gro *= 1.0 - 0.45 * np.exp(-(((y - 1.118) / 0.006) ** 2)) * (1 - 0.45 * np.exp(-(((y - 1.170) / 0.006) ** 2)))
    b += 0.0050 * absm * gro
    # external obliques
    b += 0.0035 * np.exp(-(((xa - 0.120) / 0.030) ** 2 + ((y - 1.115) / 0.060) ** 2)) * sm((-z - 0.010) / 0.050)
    # deltoids / shoulder caps
    b += 0.0060 * np.exp(-(((xa - 0.205) / 0.050) ** 2 + ((y - 1.380) / 0.050) ** 2 + ((z - 0.008) / 0.060) ** 2))
    # upper arm (biceps front, triceps back)
    b += 0.0048 * sm((y - 1.12) / 0.04) * sm((1.34 - y) / 0.05) * sm((xa - 0.155) / 0.030) * sm((0.275 - xa) / 0.030)
    # forearm
    b += 0.0036 * sm((y - 0.975) / 0.025) * sm((1.085 - y) / 0.030) * sm((xa - 0.155) / 0.030) * sm((0.285 - xa) / 0.030)
    # quadriceps / hamstrings
    b += 0.0052 * np.exp(-(((y - 0.700) / 0.130) ** 2)) * sm((xa - 0.025) / 0.030) * sm((0.190 - xa) / 0.030) * sm((-z + 0.015) / 0.050)
    b += 0.0042 * np.exp(-(((y - 0.700) / 0.120) ** 2)) * sm((xa - 0.025) / 0.030) * sm((0.190 - xa) / 0.030) * sm((z - 0.015) / 0.045)
    # patella / knee extensor
    b += 0.0055 * np.exp(-(((xa - 0.099) / 0.030) ** 2 + ((y - 0.474) / 0.038) ** 2)) * sm((-z - 0.025) / 0.030)
    # calf (gastrocnemius)
    b += 0.0050 * np.exp(-(((y - 0.365) / 0.075) ** 2)) * sm((xa - 0.030) / 0.030) * sm((0.170 - xa) / 0.030) * sm((z - 0.010) / 0.045)
    # gluteus maximus
    b += 0.0058 * np.exp(-(((xa - 0.075) / 0.060) ** 2 + ((y - 0.922) / 0.075) ** 2)) * sm((z - 0.020) / 0.045)
    # lats / trapezius / erectors
    b += 0.0038 * np.exp(-(((xa - 0.130) / 0.050) ** 2 + ((y - 1.270) / 0.090) ** 2)) * sm((z - 0.010) / 0.045)
    b += 0.0035 * np.exp(-(((y - 1.420) / 0.045) ** 2)) * sm((xa - 0.030) / 0.040) * (1 - sm((xa - 0.140) / 0.040)) * sm((z + 0.030) / 0.060)
    spg = 1.0 - 0.55 * np.exp(-((xa / 0.012) ** 2))
    b += 0.0035 * sm((y - 1.070) / 0.040) * sm((1.390 - y) / 0.040) * sm((z - 0.060) / 0.035) * (1 - sm((y - 1.400) / 0.040)) * spg
    # face: masseter, cheeks, brow (subtle)
    b += 0.0030 * np.exp(-(((xa - 0.050) / 0.022) ** 2 + ((y - 1.525) / 0.035) ** 2 + ((z + 0.035) / 0.035) ** 2))
    b += 0.0020 * np.exp(-(((y - 1.606) / 0.022) ** 2 + ((z + 0.080) / 0.035) ** 2)) * (1 - sm((xa - 0.050) / 0.030))
    return np.clip(b, 0.0, 0.0080).astype(np.float32)


def fat_sdf(fs_, x, y, z):
    return fs_ + fat_thickness(x, y, z)


def muscle_sdf(fs_, x, y, z):
    return fs_ + fat_thickness(x, y, z) + GAP_BASE - muscle_bulge(x, y, z)


# ------------------------------------------------------------------ meshing
def orient_and_clean(V, F, sdf_grad_fn=None):
    """Make outward normals, drop tiny components, check closedness."""
    used = np.unique(F); rm = -np.ones(len(V), np.int64); rm[used] = np.arange(len(used)); V = V[used]; F = rm[F]
    e = np.concatenate([F[:, [0, 1]], F[:, [1, 2]], F[:, [2, 0]]])
    nc, lab = connected_components(sp.coo_matrix((np.ones(len(e)), (e[:, 0], e[:, 1])), shape=(len(V), len(V))), directed=False)
    if nc > 1:
        fc = lab[F[:, 0]]; u, c = np.unique(fc, return_counts=True); F = F[fc == u[np.argmax(c)]]
        used = np.unique(F); rm = -np.ones(len(V), np.int64); rm[used] = np.arange(len(used)); V = V[used]; F = rm[F]
    vol = np.einsum('ij,ij->i', V[F[:, 0]], np.cross(V[F[:, 1]], V[F[:, 2]])).sum() / 6.0
    if vol < 0:
        F = F[:, [0, 2, 1]].copy(); vol = -vol
    return V, F, vol


def edge_stats(V, F):
    key = np.round(V * 1e5).astype(np.int64); uq, inv = np.unique(key, axis=0, return_inverse=True)
    Tw = np.asarray(inv).reshape(-1)[F]
    # degenerate faces (two corners welded to the same point) and their zero-length edges are ignored
    Tw = Tw[(Tw[:, 0] != Tw[:, 1]) & (Tw[:, 1] != Tw[:, 2]) & (Tw[:, 0] != Tw[:, 2])]
    es = np.sort(np.concatenate([Tw[:, [0, 1]], Tw[:, [1, 2]], Tw[:, [2, 0]]]), axis=1)
    es = es[es[:, 0] != es[:, 1]]
    _, ec = np.unique(es, axis=0, return_counts=True)
    return int((ec == 1).sum()), int((ec > 2).sum())


def decimate(V, F, target):
    if len(F) <= target:
        return V.astype(np.float64), F.astype(np.int64)
    Vs, Fs = fs.simplify(V.astype(np.float32), F.astype(np.int32), target_reduction=1 - target / len(F), agg=7)
    V2 = Vs.astype(np.float64); F2 = Fs.astype(np.int64)
    used = np.unique(F2); rm = -np.ones(len(V2), np.int64); rm[used] = np.arange(len(used))
    return V2[used], rm[F2]


def mesh_grid(F, level, vmin, VOX, spacing):
    V, Fc, _, _ = measure.marching_cubes(F, level=level, spacing=spacing)
    V = V + vmin[None, :]
    return V.astype(np.float64), Fc.astype(np.int64)


def smooth_vertex(V, F, iters=1, lam=0.25):
    n = len(V)
    e = np.concatenate([F[:, [0, 1]], F[:, [1, 2]], F[:, [2, 0]]]); e = np.concatenate([e, e[:, ::-1]])
    adj = sp.coo_matrix((np.ones(len(e)), (e[:, 0], e[:, 1])), shape=(n, n)).tocsr(); adj.data[:] = 1.0
    deg = np.asarray(adj.sum(1)).ravel(); deg[deg == 0] = 1
    M = sp.diags(1.0 / deg) @ adj
    for _ in range(iters):
        V = V + lam * (M @ V - V)
    return V


def fix_pinches(V, F, nudge=0.00015):
    """Split bow-tie vertices around non-manifold edges into separate fans and nudge copies apart.
    Keeps the shell closed (no boundary edges) and makes every edge used by exactly two faces."""
    V = np.asarray(V, float).copy(); F = np.asarray(F, int).copy()
    for _round in range(4):
        e = np.concatenate([F[:, [0, 1]], F[:, [1, 2]], F[:, [2, 0]]])
        es = np.sort(e, axis=1)
        ue, idx, cnt = np.unique(es, axis=0, return_inverse=True, return_counts=True)
        bad = ue[cnt > 2]
        if len(bad) == 0:
            break
        badset = set(map(tuple, bad))
        # incident faces per vertex
        inc = [[] for _ in range(len(V))]
        for fi, f in enumerate(F):
            inc[f[0]].append(fi); inc[f[1]].append(fi); inc[f[2]].append(fi)
        # edge -> faces with count == 2 only (manifold connections)
        e2f = {}
        for fi, f in enumerate(F):
            for a, b in ((f[0], f[1]), (f[1], f[2]), (f[2], f[0])):
                k = (a, b) if a < b else (b, a)
                e2f.setdefault(k, []).append(fi)
        newV = []; newF = F.copy(); vert_off = len(V)
        for v in range(len(V)):
            faces = inc[v]
            if len(faces) < 2:
                continue
            par = {fi: fi for fi in faces}
            def find(a):
                while par[a] != a:
                    par[a] = par[par[a]]; a = par[a]
                return a
            for fi in faces:
                f = F[fi]
                for u in f:
                    if u == v:
                        continue
                    k = (u, v) if u < v else (v, u)
                    lst = e2f[k]
                    if len(lst) == 2 and lst[0] in par and lst[1] in par:
                        ra, rb = find(lst[0]), find(lst[1])
                        if ra != rb:
                            par[ra] = rb
            groups = {}
            for fi in faces:
                groups.setdefault(find(fi), []).append(fi)
            if len(groups) <= 1:
                continue
            glist = sorted(groups.values(), key=len, reverse=True)
            for grp in glist[1:]:
                nv = vert_off; vert_off += 1
                pos = V[v].copy()
                # nudge along the mean normal of this fan so the copy is geometrically separate
                nsum = np.zeros(3)
                for fi in grp:
                    f = F[fi]; nsum += np.cross(V[f[1]] - V[f[0]], V[f[2]] - V[f[0]])
                ln = np.linalg.norm(nsum)
                if ln > 1e-12:
                    pos += (nsum / ln) * nudge * (1 if len(newV) % 2 == 0 else -1)
                newV.append(pos)
                for fi in grp:
                    newF[fi][F[fi] == v] = nv
        V = np.vstack([V, np.asarray(newV)]) if newV else V
        F = newF
    return V, F


def main():
    t0 = time.time()
    args = sys.argv[1:]
    skin_only = '--skin-only' in args
    vox = VOX
    for i, a in enumerate(args):
        if a == '--vox': vox = float(args[i + 1])
    xs = np.arange(LO[0], HI[0] + vox * 0.5, vox, dtype=np.float32)
    ys = np.arange(LO[1], HI[1] + vox * 0.5, vox, dtype=np.float32)
    zs = np.arange(LO[2], HI[2] + vox * 0.5, vox, dtype=np.float32)
    nx, ny, nz = len(xs), len(ys), len(zs)
    log('grid %dx%dx%d = %.1fM voxels (%.2f mm)' % (nx, ny, nz, nx * ny * nz / 1e6, vox * 1000))
    Xg = xs[:, None, None]; Zg = zs[None, None, :]
    FS = np.empty((nx, ny, nz), np.float32)
    FF = None if skin_only else np.empty((nx, ny, nz), np.float32)
    FM = None if skin_only else np.empty((nx, ny, nz), np.float32)
    CH = 48
    for j0 in range(0, ny, CH):
        j1 = min(ny, j0 + CH)
        Yg = ys[j0:j1][None, :, None]
        f = skin_sdf(Xg, Yg, Zg)                       # (nx, chunk, nz)
        FS[:, j0:j1, :] = f
        if not skin_only:
            X3 = np.broadcast_to(Xg, f.shape); Y3 = np.broadcast_to(Yg, f.shape); Z3 = np.broadcast_to(Zg, f.shape)
            FF[:, j0:j1, :] = fat_sdf(f, X3, Y3, Z3)
            FM[:, j0:j1, :] = muscle_sdf(f, X3, Y3, Z3)
        if (j0 // CH) % 4 == 0:
            log('  sdf slab y=%d/%d (%.1fs)' % (j1, ny, time.time() - t0))

    def build(grid, name, target, level=0.0, pre_smooth=0):
        V, F = mesh_grid(grid, level, LO, vox, (vox, vox, vox))
        V, F, vol = orient_and_clean(V, F)
        b0, n0 = edge_stats(V, F)
        log('[%s] MC verts %d tris %d vol %.4f boundary %d nonmanifold %d (%.1fs)' % (name, len(V), len(F), vol, b0, n0, time.time() - t0))
        V, F = decimate(V, F, target)
        V, F, vol = orient_and_clean(V, F)
        if edge_stats(V, F) != (0, 0):
            V, F = fix_pinches(V, F)
            V, F, vol = orient_and_clean(V, F)
        if pre_smooth:
            V = smooth_vertex(V, F, pre_smooth, 0.22)
        b1, n1 = edge_stats(V, F)
        log('[%s] final verts %d tris %d vol %.4f boundary %d nonmanifold %d bbox %s..%s (%.1fs)' % (
            name, len(V), len(F), vol, b1, n1, V.min(0).round(3), V.max(0).round(3), time.time() - t0))
        np.savez(f'{OUT}/v17_{name}.npz', V=V.astype(np.float32), F=F.astype(np.int32))
        return V, F

    V, F = build(FS, 'skin_body', SKIN_TARGET, pre_smooth=1)
    if not skin_only:
        build(FF, 'fat', FAT_TARGET)
        build(FM, 'muscle', MUSCLE_TARGET)
    log('DONE %.1fs' % (time.time() - t0))


if __name__ == '__main__':
    main()
