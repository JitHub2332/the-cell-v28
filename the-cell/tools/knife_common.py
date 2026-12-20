"""Fast OBJ loader for the 3Demon combat knife (v + f only, 2.19M tris)."""
import numpy as np


def load_obj(path):
    with open(path, "rb") as f:
        data = f.read()
    lines = data.split(b"\n")
    verts = []
    tris = []
    ngons = 0
    vbuf = np.empty((1200000, 3), np.float32)
    nv = 0
    fbuf = np.empty((2400000, 3), np.int32)
    nf = 0
    for ln in lines:
        if not ln:
            continue
        c = ln[0]
        if c == 118 and ln[1:2] == b" ":  # 'v '
            p = ln.split()
            if nv >= len(vbuf):
                vbuf = np.resize(vbuf, (len(vbuf) * 2, 3))
            vbuf[nv] = (float(p[1]), float(p[2]), float(p[3]))
            nv += 1
        elif c == 102 and ln[1:2] == b" ":  # 'f '
            p = ln.split()
            if nf >= len(fbuf):
                fbuf = np.resize(fbuf, (len(fbuf) * 2, 3))
            if len(p) == 4:
                fbuf[nf] = (int(p[1].split(b"/")[0]) - 1, int(p[2].split(b"/")[0]) - 1, int(p[3].split(b"/")[0]) - 1)
                nf += 1
            else:
                ngons += 1
    return vbuf[:nv].copy(), fbuf[:nf].copy(), ngons
