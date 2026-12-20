"""Load the delivered GLB from disk, verify its structure and render previews
from the embedded textures (base colour + normal + AO) with the software renderer."""
import io
import json
import os
import struct
import sys

import numpy as np
from PIL import Image

sys.path.insert(0, os.path.dirname(__file__))
from mesh_render import render, composite_views

GLB = sys.argv[1] if len(sys.argv) > 1 else "quest/padded_cell_quest.glb"
PREVIEW_DIR = sys.argv[2] if len(sys.argv) > 2 else "previews"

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
    BIN = data[off + 8: off + 8 + blen]
    return gltf, BIN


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


def image_of(gltf, BIN, img_idx):
    img = gltf["images"][img_idx]
    bv = gltf["bufferViews"][img["bufferView"]]
    raw = BIN[bv.get("byteOffset", 0): bv.get("byteOffset", 0) + bv["byteLength"]]
    return raw


def main():
    gltf, BIN = load_glb(GLB)
    print("== GLB summary ==")
    print("generator:", gltf["asset"].get("generator"), "| extensionsUsed:", gltf.get("extensionsUsed"))
    print("nodes:", [(n.get("name"), n.get("mesh"), n.get("translation")) for n in gltf["nodes"]])
    print("materials:", [m["name"] for m in gltf["materials"]])
    print("images:", [(im.get("name"), gltf["bufferViews"][im["bufferView"]]["byteLength"] // 1024) for im in gltf["images"]], "KB")
    textures = {}
    for ti, t in enumerate(gltf["textures"]):
        textures[t["name"]] = np.asarray(Image.open(io.BytesIO(image_of(gltf, BIN, t["source"]))).convert("RGB"), dtype=np.float32) / 255.0
        print("  texture", t["name"], textures[t["name"]].shape)

    base_tex, nrm_tex, orm_tex = textures["BaseColor"], textures["Normal"], textures["ORM"]
    ao_tex = orm_tex[..., 0]

    # build per-node geometry
    node_meshes = {}
    tri_count = {"Cell": 0, "Door": 0, "LightBulb": 0, "Glass": 0}
    vert_count = {"Cell": 0, "Door": 0, "LightBulb": 0, "Glass": 0}
    for node in gltf["nodes"]:
        if "mesh" not in node:
            continue
        mesh = gltf["meshes"][node["mesh"]]
        t = np.array(node.get("translation", [0, 0, 0]), dtype=np.float64)
        for prim in mesh["primitives"]:
            mat = gltf["materials"][prim["material"]]["name"]
            pos = accessor(gltf, BIN, prim["attributes"]["POSITION"]).astype(np.float64) + t
            nrm = accessor(gltf, BIN, prim["attributes"]["NORMAL"]).astype(np.float64)
            uv = accessor(gltf, BIN, prim["attributes"]["TEXCOORD_0"]).astype(np.float64) if "TEXCOORD_0" in prim["attributes"] else None
            idx = accessor(gltf, BIN, prim["indices"]).reshape(-1, 3)
            key = "Glass" if mat == "Glass" else node["name"]
            tri_count[key] += len(idx)
            vert_count[key] += len(pos)
            node_meshes[key] = dict(P=pos[idx], N=nrm[idx], UV=uv[idx] if uv is not None else None, mat=mat, node=node["name"])
    print("tris per part:", tri_count, "total:", sum(tri_count.values()))
    print("verts per part:", vert_count, "total:", sum(vert_count.values()))
    print("bounds:", np.round(np.vstack([m["P"].reshape(-1, 3) for m in node_meshes.values()]).min(0), 3),
          np.round(np.vstack([m["P"].reshape(-1, 3) for m in node_meshes.values()]).max(0), 3))

    os.makedirs(PREVIEW_DIR, exist_ok=True)
    # ---------------- renders done before/after optimisation ----------------
    # 1. raw high-poly interior (using stored normals)
    from cell_common import load_obj_corners, MAT_COLORS
    raw_views = [
        ("door", dict(eye=(0.0, 1.55, -1.0), target=(0.75, 1.3, 2.8), fov=82, width=800, height=560)),
        ("corner", dict(eye=(1.3, 1.5, 1.5), target=(-1.5, 1.15, -1.4), fov=82, width=800, height=560)),
        ("ceiling", dict(eye=(0.3, 1.15, -1.5), target=(0.2, 2.6, 0.9), fov=85, width=800, height=560)),
    ]
    Pc, Fc, Nc, G, M = load_obj_corners("raw/extracted/Padded Cell/Padded Cell.obj")
    colors = np.array([MAT_COLORS.get(m, (0.7, 0.7, 0.7)) for m in M])
    raw_imgs = []
    for name, kw in raw_views:
        im = render(Pc[Fc], None, Nc[Fc], None, color=colors, **kw)
        im.save(f"{PREVIEW_DIR}/raw2_{name}.png")
        raw_imgs.append(im)
    composite_views(raw_imgs).save(f"{PREVIEW_DIR}/before_raw_interior.png")
    print("raw previews done")

    # 2. optimised: textured passes
    opt_imgs = []
    for name, kw in raw_views:
        im = render(node_meshes["Cell"]["P"], None, node_meshes["Cell"]["N"], node_meshes["Cell"]["UV"],
                    color=(0.7, 0.75, 0.74), base_tex=base_tex, normal_tex=nrm_tex, ao_tex=ao_tex, **kw)
        im = render(node_meshes["Door"]["P"], None, node_meshes["Door"]["N"], node_meshes["Door"]["UV"],
                    color=(0.7, 0.75, 0.74), base_tex=base_tex, normal_tex=nrm_tex, ao_tex=ao_tex, state=im, **kw)
        bulb = node_meshes["LightBulb"]
        im = render(bulb["P"], None, bulb["N"], None, color=(1.0, 0.93, 0.80), emission=(0.7, 0.62, 0.45), state=im, **kw)
        gl = node_meshes["Glass"]
        im = render(gl["P"], None, gl["N"], None, color=(0.72, 0.82, 0.90), alpha=0.28, cull=False, state=im, **kw)
        im.save(f"{PREVIEW_DIR}/quest_{name}.png")
        opt_imgs.append(im)
    composite_views(opt_imgs).save(f"{PREVIEW_DIR}/after_quest_interior.png")
    print("optimised previews done")

    # closeup on the door / handle from inside
    kw = dict(eye=(0.95, 1.25, 1.2), target=(0.78, 1.15, 2.7), fov=50, width=800, height=600)
    im = render(node_meshes["Cell"]["P"], None, node_meshes["Cell"]["N"], node_meshes["Cell"]["UV"],
                color=(0.7, 0.75, 0.74), base_tex=base_tex, normal_tex=nrm_tex, ao_tex=ao_tex, **kw)
    im = render(node_meshes["Door"]["P"], None, node_meshes["Door"]["N"], node_meshes["Door"]["UV"],
                color=(0.7, 0.75, 0.74), base_tex=base_tex, normal_tex=nrm_tex, ao_tex=ao_tex, state=im, **kw)
    gl = node_meshes["Glass"]
    im = render(gl["P"], None, gl["N"], None, color=(0.72, 0.82, 0.90), alpha=0.28, cull=False, state=im, **kw)
    im.save(f"{PREVIEW_DIR}/quest_door_closeup.png")


if __name__ == "__main__":
    main()
