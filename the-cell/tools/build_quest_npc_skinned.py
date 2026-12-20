"""Skin the Quest NPC GLB to the FreeBuff Combat Core 15-body physics skeleton.

Input : quest/npc_anatomy_quest.glb  (26,506 tris, COLOR_0.a = body region id)
Output: quest/npc_anatomy_quest_skinned.glb  (same mesh + 15-bone skin, JOINTS_0/WEIGHTS_0)

The combat core rig faces -Z (its face points at -Z, +X is its LEFT). The NPC mesh
was delivered facing +Z with left = +X, so the mesh is mirrored in Z (z -> -z,
winding flipped, normals/tangents mirrored) and then weighted to the 15 ragdoll
bodies positioned with the neutral posture at stature = 1.701 / 1.78.

Run: python tools/build_quest_npc_skinned.py
"""
import json
import os
import struct
import sys

import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
IN_GLB = os.path.join(ROOT, "quest", "npc_anatomy_quest.glb")
OUT_GLB = os.path.join(ROOT, "quest", "npc_anatomy_quest_skinned.glb")
OUT_META = os.path.join(ROOT, "quest", "npc_rig_meta.json")

NPC_HEIGHT = 1.701
REF_HEIGHT = 1.78
ST = NPC_HEIGHT / REF_HEIGHT   # stature passed to createHitReactionSystem()

# ---- FreeBuff Combat Core reference rig (CoreRagdoll/ragdoll.js SPEC + JOINT + constants) ----
BODIES = [  # id, parent, joint, center, mass, r, hh, box
    ("pelvis", None, None, (0, 0.95, 0), 10, 0.125, 0.06, None),
    ("chest", "pelvis", "spine", (0, 1.27, 0), 22, 0.15, 0.14, None),
    ("head", "chest", "neck", (0, 1.60, 0), 5, 0.11, 0.01, None),
    ("uarmL", "chest", "shL", (0.195, 1.30, 0), 2.2, 0.055, 0.085, None),
    ("farmL", "uarmL", "elL", (0.195, 1.025, 0), 1.7, 0.05, 0.085, None),
    ("handL", "farmL", "wrL", (0.195, 0.85, 0), 0.6, 0.06, 0.01, None),
    ("uarmR", "chest", "shR", (-0.195, 1.30, 0), 2.2, 0.055, 0.085, None),
    ("farmR", "uarmR", "elR", (-0.195, 1.025, 0), 1.7, 0.05, 0.085, None),
    ("handR", "farmR", "wrR", (-0.195, 0.85, 0), 0.6, 0.06, 0.01, None),
    ("thighL", "pelvis", "hipL", (0.10, 0.70, 0), 8, 0.08, 0.14, None),
    ("shinL", "thighL", "knL", (0.10, 0.275, 0), 3.6, 0.07, 0.135, None),
    ("footL", "shinL", "anL", (0.10, 0.044, -0.05), 1.2, 0.055, 0.09, (0.085, 0.045, 0.115)),
    ("thighR", "pelvis", "hipR", (-0.10, 0.70, 0), 8, 0.08, 0.14, None),
    ("shinR", "thighR", "knR", (-0.10, 0.275, 0), 3.6, 0.07, 0.135, None),
    ("footR", "shinR", "anR", (-0.10, 0.044, -0.05), 1.2, 0.055, 0.09, (0.085, 0.045, 0.115)),
]
JOINT = {
    "spine": (0, 1.10, 0), "neck": (0, 1.47, 0),
    "shL": (0.19, 1.44, 0), "shR": (-0.19, 1.44, 0),
    "elL": (0.195, 1.16, 0), "elR": (-0.195, 1.16, 0),
    "wrL": (0.195, 0.89, 0), "wrR": (-0.195, 0.89, 0),
    "hipL": (0.10, 0.92, 0), "hipR": (-0.10, 0.92, 0),
    "knL": (0.10, 0.48, 0), "knR": (-0.10, 0.48, 0),
    "anL": (0.10, 0.07, 0), "anR": (-0.10, 0.07, 0),
}
NEUTRAL_POSTURE = {"knL": -0.04, "knR": -0.04}   # all others 0

BONE_NAME = {
    "pelvis": "Hips", "chest": "Chest", "head": "Head",
    "uarmL": "LeftUpperArm", "farmL": "LeftLowerArm", "handL": "LeftHand",
    "uarmR": "RightUpperArm", "farmR": "RightLowerArm", "handR": "RightHand",
    "thighL": "LeftUpperLeg", "shinL": "LeftLowerLeg", "footL": "LeftFoot",
    "thighR": "RightUpperLeg", "shinR": "RightLowerLeg", "footR": "RightFoot",
}

# region ids (quest/npc_body_regions.json) -> weighting rule
REGIONS = ["Head", "Neck", "Chest", "Abdomen_Pelvis", "UpperArm_L", "UpperArm_R",
           "Forearm_L", "Forearm_R", "Hand_L", "Hand_R", "Thigh_L", "Thigh_R",
           "Shin_L", "Shin_R", "Foot_L", "Foot_R"]
# rigid regions: one bone, weight 1
# The mesh is rotated 180 deg about Y (NOT mirrored) so the character keeps its true
# chirality: it faces -Z and its anatomical LEFT is at -X. The combat-core skeleton has
# its "Left*" bodies at +X, so anatomical-left regions (raw +X -> local -X) bind to the
# core's Right* bodies at -X, and vice versa. Physics is symmetric, so nothing else changes.
RIGID = {0: "head", 8: "handR", 9: "handL", 14: "footR", 15: "footL"}
# blended regions: candidate bones for capsule-distance weighting
CANDIDATES = {
    1: ["head", "chest"],
    2: ["chest", "pelvis", "uarmL", "uarmR"],
    3: ["pelvis", "chest", "thighL", "thighR"],
    4: ["uarmR", "chest", "farmR"], 5: ["uarmL", "chest", "farmL"],
    6: ["farmR", "uarmR", "handR"], 7: ["farmL", "uarmL", "handL"],
    10: ["thighR", "pelvis", "shinR"], 11: ["thighL", "pelvis", "shinL"],
    12: ["shinR", "thighR", "footR"], 13: ["shinL", "thighL", "footL"],
}

# ------------------------------------------------------------------ math helpers


def qx(a):
    return (np.sin(a / 2), 0.0, 0.0, np.cos(a / 2))  # xyzw


def qmul(a, b):
    ax, ay, az, aw = a
    bx, by, bz, bw = b
    return (aw * bx + ax * bw + ay * bz - az * by,
            aw * by - ax * bz + ay * bw + az * bx,
            aw * bz + ax * by - ay * bx + az * bw,
            aw * bw - ax * bx - ay * by - az * bz)


def rot(q, v):
    x, y, z, w = q
    vx, vy, vz = v
    tx, ty, tz = 2 * (y * vz - z * vy), 2 * (z * vx - x * vz), 2 * (x * vy - y * vx)
    return np.array([vx + w * tx + (y * tz - z * ty),
                     vy + w * ty + (z * tx - x * tz),
                     vz + w * tz + (x * ty - y * tx)])


def qmat(q):
    x, y, z, w = q
    return np.array([
        [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
        [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
        [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]])


def mat4(R, t):
    m = np.eye(4)
    m[:3, :3] = R
    m[:3, 3] = t
    return m


# ------------------------------------------------------------------ rest pose (neutral posture FK)
rest = {}   # id -> (pos (3,), quat xyzw, world 4x4)
for bid, parent, joint, center, mass, r, hh, box in BODIES:
    c = np.array(center, np.float64) * ST
    ang = NEUTRAL_POSTURE.get(joint, 0.0) if joint else 0.0
    ql = qx(ang) if ang else (0.0, 0.0, 0.0, 1.0)
    if parent is None:
        p = c
        q = ql
    else:
        pp, pq, _ = rest[parent]
        par = next(b for b in BODIES if b[0] == parent)
        par_c = np.array(par[3], np.float64) * ST
        jw = np.array(JOINT[joint], np.float64) * ST
        q = qmul(pq, ql)
        p = pp + rot(pq, jw - par_c) + rot(q, c - jw)
    rest[bid] = (p, q, mat4(qmat(q), p))

# capsule segments in rest pose (for weights)
CAPS = {}
for bid, parent, joint, center, mass, r, hh, box in BODIES:
    p, q, _ = rest[bid]
    axis = rot(q, (0, 1, 0)) * (hh * ST)
    CAPS[bid] = (p - axis, p + axis, r * ST)


def seg_dist(P, a, b):
    ab = b - a
    t = np.clip(((P - a) @ ab) / (ab @ ab + 1e-12), 0.0, 1.0)
    proj = a[None, :] + t[:, None] * ab[None, :]
    return np.linalg.norm(P - proj, axis=1)


# ------------------------------------------------------------------ read GLB
def read_glb(path):
    d = open(path, "rb").read()
    magic, ver, length = struct.unpack_from("<4sII", d, 0)
    assert magic == b"glTF" and ver == 2
    off = 12
    J = None
    B = None
    while off < length:
        clen, ctype = struct.unpack_from("<II", d, off)
        off += 8
        data = d[off:off + clen]
        off += clen
        if ctype == 0x4E4F534A:
            J = json.loads(data)
        elif ctype == 0x004E4942:
            B = data
    return J, B


J, B = read_glb(IN_GLB)
CT = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
NC = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}


def acc(j, b, idx):
    a = j["accessors"][idx]
    bv = j["bufferViews"][a["bufferView"]]
    dt = np.dtype(CT[a["componentType"]])
    n = NC[a["type"]]
    start = bv.get("byteOffset", 0) + a.get("byteOffset", 0)
    stride = bv.get("byteStride", 0)
    if stride and stride != dt.itemsize * n:
        out = np.zeros((a["count"], n), dt)
        for i in range(a["count"]):
            out[i] = np.frombuffer(b, dt, n, start + i * stride)
        arr = out
    else:
        arr = np.frombuffer(b, dt, a["count"] * n, start).reshape(a["count"], n)
    return arr.copy()


prim = J["meshes"][0]["primitives"][0]
at = prim["attributes"]
POS = acc(J, B, at["POSITION"]).astype(np.float64)
NRM = acc(J, B, at["NORMAL"]).astype(np.float64)
TAN = acc(J, B, at["TANGENT"]).astype(np.float64)
UV = acc(J, B, at["TEXCOORD_0"]).astype(np.float64)
COL = acc(J, B, at["COLOR_0"]).astype(np.uint8)
IDX = acc(J, B, prim["indices"]).astype(np.uint32).reshape(-1, 3)
reg_id = np.round(COL[:, 3] / 255.0 * 255.0).astype(np.int32)
assert reg_id.min() >= 0 and reg_id.max() <= 15, reg_id[:10]
NV = len(POS)
print(f"input: {NV} verts, {len(IDX)} tris, regions {np.bincount(reg_id, minlength=16).tolist()}")

# ------------------------------------------------------------------ rotate 180 deg about Y -> combat-core frame
# (x, y, z) -> (-x, y, -z): faces -Z, anatomical left at -X, true chirality preserved.
POS2 = POS * np.array([-1, 1, -1])
NRM2 = NRM * np.array([-1, 1, -1])
TAN2 = TAN.copy()
TAN2[:, 0] *= -1.0
TAN2[:, 2] *= -1.0
IDX2 = IDX.copy()
# rotation keeps outward normals; no winding swap
assert abs(np.linalg.norm(NRM2, axis=1).mean() - 1.0) < 0.02
# bounds vs rig
print("mesh bounds after rotation:", POS2.min(0).round(3), POS2.max(0).round(3))

# ------------------------------------------------------------------ weights
BODY_IDS = [b[0] for b in BODIES]
BIDX = {b: i for i, b in enumerate(BODY_IDS)}
JN = np.zeros((NV, 4), np.uint8)
WT = np.zeros((NV, 4), np.float64)
POW, EPS = 4.0, 0.018

for rid in range(16):
    m = reg_id == rid
    if not m.any():
        continue
    if rid in RIGID:
        JN[m, 0] = BIDX[RIGID[rid]]
        WT[m, 0] = 1.0
        continue
    cand = CANDIDATES[rid]
    P = POS2[m]
    W = np.zeros((P.shape[0], len(cand)))
    for k, bid in enumerate(cand):
        a, b, r = CAPS[bid]
        d = np.maximum(seg_dist(P, a, b) - r, 0.0)
        W[:, k] = 1.0 / np.power(d + EPS, POW)
    W /= W.sum(1, keepdims=True)
    # keep the best 4 (all candidate lists are <= 4) and drop tiny influences
    W[W < 0.02] = 0.0
    W /= np.maximum(W.sum(1, keepdims=True), 1e-12)
    JN[m, :len(cand)] = np.array([BIDX[c] for c in cand], np.uint8)[None, :]
    WT[m, :len(cand)] = W

assert np.allclose(WT.sum(1), 1.0, atol=1e-6)
JN[WT <= 0.0] = 0   # glTF validator: zero-weight joint indices must be 0
nz = (WT > 0).sum(1)
print(f"weights: influences per vertex min {nz.min()} max {nz.max()} mean {nz.mean():.2f}")
for i, bid in enumerate(BODY_IDS):
    print(f"  {bid:7s} verts={int((JN[:,0]==i).sum()):6d} weightSum={WT[JN==i].sum()*0 + WT[:, :][(JN==i) & (WT>0)].sum() if (JN==i).any() else 0:9.1f}")

# ------------------------------------------------------------------ skin data
JOINT_NODES = BODY_IDS                 # skin.joints order == BODY_IDS order
IBM = np.stack([np.linalg.inv(rest[b][2]).T.reshape(-1) for b in BODY_IDS]).astype(np.float32)  # column-major

# ------------------------------------------------------------------ build GLB
out = {"asset": {"version": "2.0", "generator": "Freebuff Z-Anatomy NPC skinning pipeline"}}
bin_parts = []
views = []
accessors = []


def add_view(data, target=None):
    off = sum(len(p) for p in bin_parts)
    pad = (-off) % 4
    if pad:
        bin_parts.append(b"\x00" * pad)
        off += pad
    bin_parts.append(data)
    bv = {"buffer": 0, "byteOffset": off, "byteLength": len(data)}
    if target:
        bv["target"] = target
    views.append(bv)
    return len(views) - 1


def add_acc(arr, ctype, atype, target=None, normalized=False, minmax=False):
    data = np.ascontiguousarray(arr).tobytes()
    bv = add_view(data, target)
    a = {"bufferView": bv, "componentType": ctype, "count": int(arr.shape[0]) if arr.ndim > 1 else int(arr.shape[0]),
         "type": atype}
    if normalized:
        a["normalized"] = True
    if minmax:
        a["min"] = np.asarray(arr).min(0).tolist()
        a["max"] = np.asarray(arr).max(0).tolist()
    accessors.append(a)
    return len(accessors) - 1


# images / textures / materials copied from the source GLB
img_views = []
out["images"] = []
for im in J["images"]:
    bv = J["bufferViews"][im["bufferView"]]
    data = B[bv.get("byteOffset", 0):bv.get("byteOffset", 0) + bv["byteLength"]]
    img_views.append(bv["byteLength"])
    out["images"].append({"bufferView": add_view(data), "mimeType": im["mimeType"], "name": im.get("name", "")})
out["samplers"] = J["samplers"]
out["textures"] = J["textures"]
out["materials"] = J["materials"]

a_pos = add_acc(POS2.astype(np.float32), 5126, "VEC3", 34962, minmax=True)
a_nrm = add_acc(NRM2.astype(np.float32), 5126, "VEC3", 34962)
a_tan = add_acc(TAN2.astype(np.float32), 5126, "VEC4", 34962)
a_uv = add_acc(UV.astype(np.float32), 5126, "VEC2", 34962)
a_col = add_acc(COL.astype(np.uint8), 5121, "VEC4", 34962, normalized=True)
a_jnt = add_acc(JN, 5121, "VEC4", 34962)
a_wt = add_acc(WT.astype(np.float32), 5126, "VEC4", 34962)
a_idx = add_acc(np.ascontiguousarray(IDX2.reshape(-1)), 5125, "SCALAR", 34963)
a_ibm = add_acc(IBM, 5126, "MAT4")   # 15 mat4, column-major

out["accessors"] = accessors
out["bufferViews"] = views
out["meshes"] = [{"name": "NPC_Body", "primitives": [{
    "attributes": {"POSITION": a_pos, "NORMAL": a_nrm, "TANGENT": a_tan, "TEXCOORD_0": a_uv,
                   "COLOR_0": a_col, "JOINTS_0": a_jnt, "WEIGHTS_0": a_wt},
    "indices": a_idx, "material": 0, "mode": 4}]}]
out["skins"] = [{"name": "NPC_Skin", "joints": [], "inverseBindMatrices": a_ibm, "skeleton": 2}]

# nodes: 0 NPC_Body (skinned mesh, scene root), 1 NPC_Rig, 2..16 bones
nodes = [{"name": "NPC_Body", "mesh": 0, "skin": 0},
         {"name": "NPC_Rig", "children": [2]}]
bone_node = {}
for i, b in enumerate(BODY_IDS):
    idx = 2 + i
    bone_node[b] = idx
    p, q, _ = rest[b]
    parent = next(x[1] for x in BODIES if x[0] == b)
    if parent is None:
        t = p
        r = q
    else:
        pr, pq, _ = rest[parent]
        t = rot((pq[0], -pq[1], -pq[2], pq[3]), p - pr)
        r = qmul((pq[0], -pq[1], -pq[2], pq[3]), q)
    r = np.array(r) / np.linalg.norm(r)
    nd = {"name": BONE_NAME[b], "translation": [round(float(x), 6) for x in t],
          "rotation": [round(float(x), 7) for x in r]}
    kids = [2 + BIDX[x[0]] for x in BODIES if x[1] == b]
    if kids:
        nd["children"] = kids
    nodes.append(nd)
out["skins"][0]["joints"] = [bone_node[b] for b in JOINT_NODES]
out["nodes"] = nodes
out["scenes"] = [{"name": "NPC", "nodes": [0, 1], "extras": {
    "units": "metres, Y-up, feet at y=0, facing -Z (combat-core frame), anatomical left = -X, true chirality (rotated, not mirrored)",
    "height_m": NPC_HEIGHT, "stature": round(ST, 6),
    "skeleton": "FreeBuff Combat Core 15-body rig (Hips/Chest/Head/arms/legs)",
    "regionMap": "COLOR_0.a = body region id / 255 (quest/npc_body_regions.json)",
    "source": "Z-Anatomy (Gauthier Kervyn et al.), muscular system collection; CC BY-SA 4.0 + BodyParts3D"}}]
out["scene"] = 0

# buffer
blob = b"".join(bin_parts)
pad = (-len(blob)) % 4
blob += b"\x00" * pad
out["buffers"] = [{"byteLength": len(blob)}]
js = json.dumps(out, separators=(",", ":")).encode("utf-8")
js += b" " * ((-len(js)) % 4)
glb = struct.pack("<4sII", b"glTF", 2, 12 + 8 + len(js) + 8 + len(blob))
glb += struct.pack("<II", len(js), 0x4E4F534A) + js
glb += struct.pack("<II", len(blob), 0x004E4942) + blob
open(OUT_GLB, "wb").write(glb)
print(f"wrote {OUT_GLB}: {len(glb)/1024:.0f} KB")

meta = {
    "note": "Rest transforms of the 15 combat-core bodies at stature ST = 1.701/1.78, neutral posture, facing -Z; anatomical left = -X (core Left* bones sit at +X and drive anatomical-right regions).",
    "stature": round(ST, 6), "height_m": NPC_HEIGHT, "referenceHeight_m": REF_HEIGHT,
    "bones": {b: {"bone": BONE_NAME[b], "parent": next(x[1] for x in BODIES if x[0] == b),
                  "joint": next(x[2] for x in BODIES if x[0] == b),
                  "restPosition": [round(float(x), 4) for x in rest[b][0]],
                  "restQuaternion": [round(float(x), 6) for x in rest[b][1]],
                  "capsule": {"r": round(next(x[5] for x in BODIES if x[0] == b) * ST, 4),
                              "hh": round(next(x[6] for x in BODIES if x[0] == b) * ST, 4)}} for b in BODY_IDS},
    "regionToBone": {"0": "head", "1": "head+chest", "2": "chest", "3": "pelvis",
                     "4": "uarmR", "5": "uarmL", "6": "farmR", "7": "farmL", "8": "handR", "9": "handL",
                     "10": "thighR", "11": "thighL", "12": "shinR", "13": "shinL", "14": "footR", "15": "footL"},
    "statureMin": 0.85, "statureMax": 1.12,
}
json.dump(meta, open(OUT_META, "w"), indent=2)
print("wrote", OUT_META)
