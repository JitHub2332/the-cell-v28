"""Generic GLB preview renderer: loads a GLB (attributes + embedded textures) and renders
views with the software rasterizer (tools/mesh_render.py).

Usage:  python tools/glb_preview.py <file.glb> <out_prefix> <preset>
        presets: npc_body, npc_head, npc_3q, hammer, knife
"""
import io
import json
import os
import struct
import sys

import numpy as np
from PIL import Image

sys.path.insert(0, os.path.dirname(__file__))
from mesh_render import render, composite_views

COMP = {5120: ("b", 1), 5121: ("B", 1), 5122: ("h", 2), 5123: ("H", 2), 5125: ("I", 4), 5126: ("f", 4)}
NCOMP = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}


def load_glb(path):
    data = open(path, "rb").read()
    magic, ver, length = struct.unpack_from("<III", data, 0)
    assert magic == 0x46546C67 and ver == 2 and length == len(data)
    off = 12
    jlen, jtype = struct.unpack_from("<II", data, off)
    assert jtype == 0x4E4F534A
    gltf = json.loads(data[off + 8: off + 8 + jlen])
    off += 8 + jlen
    blen, btype = struct.unpack_from("<II", data, off)
    assert btype == 0x004E4942
    return gltf, data[off + 8: off + 8 + blen]


def accessor(gltf, BIN, idx):
    acc = gltf["accessors"][idx]
    bv = gltf["bufferViews"][acc["bufferView"]]
    fmt, size = COMP[acc["componentType"]]
    n = NCOMP[acc["type"]]
    start = bv.get("byteOffset", 0) + acc.get("byteOffset", 0)
    stride = bv.get("byteStride", size * n)
    if stride == size * n:
        arr = np.frombuffer(BIN, dtype=np.dtype(fmt), count=acc["count"] * n, offset=start)
        return arr.reshape(acc["count"], n) if n > 1 else arr.copy()
    out = np.empty((acc["count"], n), dtype=np.dtype(fmt))
    for i in range(acc["count"]):
        out[i] = np.frombuffer(BIN, dtype=np.dtype(fmt), count=n, offset=start + i * stride)
    return out


def image_arr(gltf, BIN, tex_index, srgb=True):
    """Decode texture index -> float32 array (H,W,3|4) 0..1, row 0 = v 0."""
    img_idx = gltf["textures"][tex_index]["source"]
    img = gltf["images"][img_idx]
    bv = gltf["bufferViews"][img["bufferView"]]
    raw = BIN[bv.get("byteOffset", 0): bv.get("byteOffset", 0) + bv["byteLength"]]
    im = Image.open(io.BytesIO(raw))
    if im.mode not in ("RGB", "RGBA"):
        im = im.convert("RGBA" if "A" in im.mode else "RGB")
    a = np.asarray(im, dtype=np.float32) / 255.0
    return a


def primitive_corners(gltf, BIN, prim):
    at = prim["attributes"]
    P = accessor(gltf, BIN, at["POSITION"]).astype(np.float64)
    N = accessor(gltf, BIN, at["NORMAL"]).astype(np.float64)
    UV = accessor(gltf, BIN, at["TEXCOORD_0"]).astype(np.float64) if "TEXCOORD_0" in at else None
    if "indices" in prim:
        F = accessor(gltf, BIN, prim["indices"]).astype(np.int64).reshape(-1, 3)
    else:
        F = np.arange(len(P)).reshape(-1, 3)
    return P, N, UV, F


def render_glb(glb_path, views, out_png=None, bg=(0.035, 0.035, 0.045), composite_first=0):
    gltf, BIN = load_glb(glb_path)
    prims = []
    for mesh in gltf["meshes"]:
        for prim in mesh["primitives"]:
            P, N, UV, F = primitive_corners(gltf, BIN, prim)
            mat = gltf["materials"][prim.get("material", 0)]
            pbr = mat.get("pbrMetallicRoughness", {})
            base_tex = image_arr(gltf, BIN, pbr["baseColorTexture"]["index"]) if "baseColorTexture" in pbr else None
            nrm_tex = image_arr(gltf, BIN, mat["normalTexture"]["index"]) if "normalTexture" in mat else None
            orm_tex = None
            if "metallicRoughnessTexture" in pbr:
                orm_tex = image_arr(gltf, BIN, pbr["metallicRoughnessTexture"]["index"])
            elif "occlusionTexture" in mat:
                orm_tex = image_arr(gltf, BIN, mat["occlusionTexture"]["index"])
            ao_tex = orm_tex[..., 0] if orm_tex is not None else None
            base_col = pbr.get("baseColorFactor", [1, 1, 1, 1])[:3]
            prims.append(dict(P=P, N=N, UV=UV, F=F, base_tex=base_tex, nrm_tex=nrm_tex, ao_tex=ao_tex,
                              base_col=np.array(base_col), rough=pbr.get("roughnessFactor", 0.5),
                              metal=pbr.get("metallicFactor", 0.0), alpha=mat.get("alphaMode", "OPAQUE"),
                              alpha_f=pbr.get("baseColorFactor", [1, 1, 1, 1])[3] if len(pbr.get("baseColorFactor", [1, 1, 1, 1])) > 3 else 1.0,
                              double=mat.get("doubleSided", False)))
    ims = []
    for v in views:
        name = v["name"]; eye = v["eye"]; target = v["target"]; fov = v.get("fov", 40)
        W = v.get("width", 720); H = v.get("height", 900)
        state = None
        for pr in prims:
            P, N, UV, F = pr["P"], pr["N"], pr["UV"], pr["F"]
            Pc = P[F]; Nc = N[F]; UVc = UV[F] if UV is not None else None
            textured = pr["base_tex"] is not None or pr["nrm_tex"] is not None
            kw = dict(eye=eye, target=target, fov=fov, width=W, height=H, bg=bg, state=state,
                      cull=not pr["double"], tex_shade=textured, ambient=0.30)
            if textured:
                kw.update(base_tex=pr["base_tex"], normal_tex=pr["nrm_tex"], ao_tex=pr["ao_tex"])
                # roughness/metal are scalar in the renderer's textured mode
                kw.update(roughness=0.45 if pr["metal"] < 0.5 else 0.42, metallic=0.0 if pr["metal"] < 0.5 else 0.75)
                if pr["base_tex"] is not None:
                    kw["base_tex"] = pr["base_tex"][..., :3]
                if pr["nrm_tex"] is not None:
                    kw["normal_tex"] = pr["nrm_tex"][..., :3]
            else:
                kw.update(color=pr["base_col"], roughness=0.6)
            alpha = pr["alpha_f"] if pr["alpha"] == "BLEND" else 1.0
            im = render(Pc, None, Nc, UVc, alpha=alpha, **kw)
            state = im
        ims.append(im)
        print("rendered", name, flush=True)
    if out_png:
        if len(ims) > 1:
            composite_views(ims).save(out_png)
        else:
            ims[0].save(out_png)
    return ims


PRESETS = {
    "npc_body": [
        dict(name="front", eye=(0.0, 1.00, 3.30), target=(0.0, 0.87, 0.0), fov=36, width=640, height=900),
        dict(name="back", eye=(0.0, 1.00, -3.30), target=(0.0, 0.87, 0.0), fov=36, width=640, height=900),
        dict(name="side", eye=(-3.30, 1.00, 0.0), target=(0.0, 0.87, 0.0), fov=36, width=640, height=900),
        dict(name="threeq", eye=(1.9, 1.25, 2.55), target=(0.0, 0.90, 0.0), fov=36, width=640, height=900),
    ],
    "npc_head": [
        dict(name="head", eye=(0.10, 1.62, 0.85), target=(0.0, 1.57, 0.0), fov=34, width=720, height=820),
        dict(name="torso", eye=(0.45, 1.35, 1.25), target=(0.0, 1.22, 0.0), fov=36, width=720, height=820),
    ],
    "npc_3q": [
        dict(name="threeq", eye=(1.9, 1.25, 2.55), target=(0.0, 0.90, 0.0), fov=36, width=800, height=1000),
    ],
    "hammer": [
        dict(name="a", eye=(0.45, 0.05, 0.50), target=(0.0, 0.0, 0.0), fov=38, width=760, height=760),
        dict(name="b", eye=(-0.45, 0.10, -0.45), target=(0.0, 0.0, 0.0), fov=38, width=760, height=760),
    ],
    "knife": [
        dict(name="a", eye=(0.06, 0.17, 0.78), target=(0.0, 0.17, 0.0), fov=36, width=520, height=900),
        dict(name="b", eye=(-0.42, 0.22, -0.55), target=(0.0, 0.17, 0.0), fov=36, width=520, height=900),
        dict(name="c", eye=(0.20, 0.42, 0.28), target=(0.0, 0.33, 0.0), fov=34, width=520, height=900),
    ],
}

if __name__ == "__main__":
    glb = sys.argv[1]
    prefix = sys.argv[2]
    preset = sys.argv[3]
    views = PRESETS[preset]
    ims = render_glb(glb, views, out_png=None)
    if len(ims) > 1:
        composite_views(ims).save(prefix + "_sheet.png")
    for v, im in zip(views, ims):
        im.save(f"{prefix}_{v['name']}.png")
    print("saved", prefix)
