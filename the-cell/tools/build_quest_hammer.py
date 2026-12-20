"""Package the Poly Haven 'Cross Pein Hammer' (CC0) as a Quest 3S GLB.

Raw glTF 2k set: 2,124 tris, 1,432 verts, 3x 2048 JPEG (diff, nor_gl, arm).
Quest version: same geometry (already light), 1024 textures, single-sided
(closed mesh), origin moved to the handle grip, TANGENT added, textures embedded.
Run: python tools/build_quest_hammer.py
"""
import json
import os
import shutil
import sys
import time

import numpy as np
import trimesh

sys.path.insert(0, os.path.dirname(__file__))
from glb_writer import GLBWriter
from build_quest_cell import vertex_tangents

RAW = "raw/hammer"
OUT_DIR = os.environ.get("OUT_DIR", "quest")
TEX_DIR = os.path.join(OUT_DIR, "textures")
CT = {5120: "b", 5121: "B", 5122: "h", 5123: "H", 5125: "I", 5126: "f"}
NC = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}


def log(m):
    print(f"[{time.strftime('%H:%M:%S')}] {m}", flush=True)


def acc_read(g, BIN, i):
    a = g["accessors"][i]
    bv = g["bufferViews"][a["bufferView"]]
    n = NC[a["type"]]
    start = bv.get("byteOffset", 0) + a.get("byteOffset", 0)
    arr = np.frombuffer(BIN, dtype=np.dtype("<" + CT[a["componentType"]]), count=a["count"] * n, offset=start)
    return arr.reshape(a["count"], n) if n > 1 else arr.copy()


def main():
    os.makedirs(TEX_DIR, exist_ok=True)
    os.makedirs("previews", exist_ok=True)
    g = json.load(open(os.path.join(RAW, "cross_pein_hammer_2k.gltf")))
    BIN = open(os.path.join(RAW, "cross_pein_hammer.bin"), "rb").read()
    prim = g["meshes"][0]["primitives"][0]
    P = acc_read(g, BIN, prim["attributes"]["POSITION"]).astype(np.float64)
    N = acc_read(g, BIN, prim["attributes"]["NORMAL"]).astype(np.float64)
    UV = acc_read(g, BIN, prim["attributes"]["TEXCOORD_0"]).astype(np.float64)
    F = acc_read(g, BIN, prim["indices"]).astype(np.int64).reshape(-1, 3)
    log(f"raw hammer: {len(F)} tris, {len(P)} verts, bounds min={P.min(0).round(4)} max={P.max(0).round(4)}")

    tm = trimesh.Trimesh(vertices=P, faces=F, process=False)
    log(f"watertight={tm.is_watertight} winding={tm.is_winding_consistent} volume={tm.volume:.6g} bodies={tm.body_count}")
    if tm.volume < 0:
        F = F[:, ::-1].copy()
        log("flipped winding (negative volume)")

    # --- handle grip origin: centre of the handle cross-section 40% up the handle ---
    # find where the head starts: slices along Y with big X/Z extent
    ys = np.linspace(P[:, 1].min(), P[:, 1].max(), 31)
    ext = []
    for a, b in zip(ys[:-1], ys[1:]):
        m = (P[:, 1] >= a) & (P[:, 1] <= b)
        if m.any():
            ext.append((0.5 * (a + b), np.ptp(P[m, 0]), np.ptp(P[m, 2])))
    handle = [(y, ex, ez) for y, ex, ez in ext if max(ex, ez) < 0.06]
    head_bottom = max(y for y, _, _ in handle) if handle else P[:, 1].min() + 0.18
    y_grip = P[:, 1].min() + 0.40 * (head_bottom - P[:, 1].min())
    m = np.abs(P[:, 1] - y_grip) < 0.008
    grip = np.array([P[m, 0].mean(), y_grip, P[m, 2].mean()])
    log(f"head bottom y={head_bottom:.4f}; grip pivot {grip.round(4)}")
    P2 = P - grip
    N /= np.maximum(np.linalg.norm(N, axis=1, keepdims=True), 1e-12)
    T = vertex_tangents(P2, F, UV, N)

    # --- textures: 1024 versions from Poly Haven (CC0) ---
    src = os.path.join(RAW, "1k")
    files = {"hammer_basecolor.jpg": "cross_pein_hammer_diff_1k.jpg",
             "hammer_normal.jpg": "cross_pein_hammer_nor_gl_1k.jpg",
             "hammer_orm.jpg": "cross_pein_hammer_arm_1k.jpg"}
    blobs = {}
    for dst, s in files.items():
        shutil.copyfile(os.path.join(src, s), os.path.join(TEX_DIR, dst))
        blobs[dst] = open(os.path.join(TEX_DIR, dst), "rb").read()
    for k, v in blobs.items():
        log(f"  {k}: {len(v)/1024:.0f} KB")

    w = GLBWriter("Freebuff Poly Haven hammer pipeline")
    sampler = w.add_sampler()
    ib = w.add_image(blobs["hammer_basecolor.jpg"], "image/jpeg", "Hammer_BaseColor")
    inn = w.add_image(blobs["hammer_normal.jpg"], "image/jpeg", "Hammer_Normal")
    io = w.add_image(blobs["hammer_orm.jpg"], "image/jpeg", "Hammer_ORM")
    tb = w.add_texture(ib, sampler, "BaseColor")
    tn = w.add_texture(inn, sampler, "Normal")
    to = w.add_texture(io, sampler, "ORM")
    mat = w.add_material({
        "name": "Hammer_Atlas",
        "pbrMetallicRoughness": {
            "baseColorFactor": [1.0, 1.0, 1.0, 1.0],
            "baseColorTexture": {"index": tb},
            "metallicFactor": 1.0,
            "roughnessFactor": 1.0,
            "metallicRoughnessTexture": {"index": to},
        },
        "normalTexture": {"index": tn, "scale": 1.0},
        "occlusionTexture": {"index": to, "strength": 1.0},
        "alphaMode": "OPAQUE",
        "doubleSided": False,
    })
    tan_acc = w.add_accessor(T.astype(np.float32), 5126, "VEC4", 34962)
    prim_i = w.add_primitive(P2.astype(np.float32), N.astype(np.float32), UV.astype(np.float32), F, mat,
                             extra_attrs={"TANGENT": tan_acc})
    mesh_i = w.add_mesh([prim_i], "CrossPeinHammer")
    node_i = w.add_node({"name": "CrossPeinHammer", "mesh": mesh_i})
    w.scene_extras = {
        "units": "metres, Y-up, origin at handle grip, head at +Y",
        "length_m": round(float(np.ptp(P2[:, 1])), 4),
        "boundsMin": [round(float(x), 4) for x in P2.min(0)],
        "boundsMax": [round(float(x), 4) for x in P2.max(0)],
        "gripPivot": [round(float(x), 4) for x in grip],
        "source": "Cross Pein Hammer - Poly Haven (polyhaven.com/a/cross_pein_hammer), CC0, author Tics",
    }
    out = os.path.join(OUT_DIR, "hammer_quest.glb")
    total = w.write(out, [node_i], "Hammer")
    log(f"GLB: {out} ({total/1024:.0f} KB)")
    stats = {
        "source": {"tris": int(len(F)), "verts": int(len(P)), "textures": "3x 2048 JPEG (diff/nor_gl/arm)",
                   "doubleSided": True, "origin": "raw glTF origin"},
        "optimized": {"tris": int(len(F)), "verts": int(len(P)), "drawCalls": 1, "materials": 1,
                      "textureRes": 1024, "singleSided": True, "watertight": bool(tm.is_watertight),
                      "length_m": round(float(np.ptp(P2[:, 1])), 4),
                      "boundsMin": [round(float(x), 4) for x in P2.min(0)],
                      "boundsMax": [round(float(x), 4) for x in P2.max(0)],
                      "gripPivot": [round(float(x), 4) for x in grip],
                      "textures_kb": {k.replace(".jpg", ""): len(v) // 1024 for k, v in blobs.items()},
                      "glb_kb": total // 1024},
    }
    with open(os.path.join(OUT_DIR, "hammer_build_stats.json"), "w") as f:
        json.dump(stats, f, indent=2)
    log("HAMMER BUILD COMPLETE")


if __name__ == "__main__":
    main()
