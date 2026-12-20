"""Shared loader / helpers for the raw padded-cell OBJ."""
import numpy as np

RAW_OBJ = "raw/extracted/Padded Cell/Padded Cell.obj"
# 0.04 m per source unit => door leaf is 0.90 m x 1.97 m, room is ~4.8 x 3.1 x 5.3 m.
SCALE = 0.04

# Diffuse colours from the source MTL (Kd), used for the flat-shaded raw previews.
MAT_COLORS = {
    "cell_colour": (0.60, 0.83, 0.75),
    "Glass_window": (0.55, 0.62, 0.68),
    "Handle": (0.74, 0.74, 0.74),
    "Light_bulb": (1.0, 0.98, 0.85),
}


def load_obj_corners(path=RAW_OBJ, scale=SCALE):
    """Expand the OBJ into per-face-corner arrays for preview rendering.

    Returns (Pc, Fc, Nc, groups, materials): Pc/Nc are (3M,3) corner positions and
    the artist's original normals, Fc = [[0,1,2],[3,4,5],...] triplets, groups and
    materials are per-face string arrays.
    """
    V, VN, raw = [], [], []
    cur_g, cur_m = "none", "none"
    for line in open(path, errors="ignore"):
        if line.startswith("v "):
            V.append([float(x) for x in line.split()[1:4]])
        elif line.startswith("vn "):
            VN.append([float(x) for x in line.split()[1:4]])
        elif line.startswith("g "):
            cur_g = line.split(None, 1)[1].strip()
        elif line.startswith("usemtl "):
            cur_m = line.split(None, 1)[1].strip()
        elif line.startswith("f "):
            toks = line.split()[1:]
            raw.append(([int(t.split("/")[0]) - 1 for t in toks],
                        [int(t.split("/")[2]) - 1 for t in toks], cur_g, cur_m))
    V = np.array(V, dtype=np.float64) * scale
    VN = np.array(VN, dtype=np.float64)
    P = np.empty((len(raw), 3, 3))
    N = np.empty((len(raw), 3, 3))
    G = np.empty(len(raw), dtype=object)
    M = np.empty(len(raw), dtype=object)
    for i, (vi, ni, g, m) in enumerate(raw):
        P[i] = V[vi]
        N[i] = VN[ni]
        G[i] = g
        M[i] = m
    Pc = P.reshape(-1, 3)
    Nc = N.reshape(-1, 3)
    Fc = np.arange(len(Pc)).reshape(-1, 3)
    return Pc, Fc, Nc, G, M


def load_raw_obj(path=RAW_OBJ):
    """Return the OBJ with per-face-corner attributes.

    Keys:
      V      (N,3)  positions, source units, welded
      F      (M,3)  vertex indices
      FN     (M,3)  index into VN for every corner
      VN     (K,3)  normals
      FUV    (M,3,2) uv per corner
      G      (M,)   group name per face
      MAT    (M,)   material name per face
    """
    V, VN, VT = [], [], []
    F, FN, FUV, G, MAT = [], [], [], [], []
    cur_g, cur_m = "none", "none"
    for line in open(path, errors="ignore"):
        if line.startswith("v "):
            V.append([float(x) for x in line.split()[1:4]])
        elif line.startswith("vn "):
            VN.append([float(x) for x in line.split()[1:4]])
        elif line.startswith("vt "):
            VT.append([float(x) for x in line.split()[1:3]])
        elif line.startswith("g "):
            cur_g = line.split(None, 1)[1].strip()
        elif line.startswith("usemtl "):
            cur_m = line.split(None, 1)[1].strip()
        elif line.startswith("f "):
            toks = line.split()[1:]
            F.append([int(t.split("/")[0]) - 1 for t in toks])
            FN.append([int(t.split("/")[2]) - 1 for t in toks])
            FUV.append([VT[int(t.split("/")[1]) - 1] for t in toks])
            G.append(cur_g)
            MAT.append(cur_m)
    return dict(V=np.array(V, dtype=np.float64), F=np.array(F, dtype=np.int64),
                FN=np.array(FN, dtype=np.int64), VN=np.array(VN, dtype=np.float64),
                FUV=np.array(FUV, dtype=np.float64), G=np.array(G), MAT=np.array(MAT))


def connected_components(n_verts, faces):
    parent = np.arange(n_verts)

    def find(x):
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    for a, b, c in faces:
        ra, rb, rc = find(a), find(b), find(c)
        if ra != rb:
            parent[rb] = ra
        if ra != rc:
            parent[rc] = ra
    roots = np.array([find(i) for i in range(n_verts)])
    return roots


def vertex_normals(V, F):
    """Area-weighted smooth vertex normals."""
    N = np.zeros_like(V)
    a, b, c = V[F[:, 0]], V[F[:, 1]], V[F[:, 2]]
    fn = np.cross(b - a, c - a)
    for k in range(3):
        np.add.at(N, F[:, k], fn)
    ln = np.linalg.norm(N, axis=1, keepdims=True)
    return N / np.maximum(ln, 1e-12)


def corner_normals_welded(V, F):
    """Per-face-corner normals from area-weighted vertex normals (M,3,3)."""
    N = vertex_normals(V, F)
    return N[F]


def compact(V, F, extra=None):
    """Drop unused vertices and reindex faces."""
    used = np.unique(F)
    remap = -np.ones(len(V), dtype=np.int64)
    remap[used] = np.arange(len(used))
    out = (V[used], remap[F])
    if extra is not None:
        return out + (extra[used],)
    return out
