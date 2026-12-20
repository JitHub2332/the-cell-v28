"""Build the anatomy layer for the Z-Anatomy NPC.

Outputs (written to quest/ and copied to game/assets/):
  npc_anatomy_quest_full.glb   NPC_Body (skinned, unchanged) + NPC_Organs (skinned organ mesh)
  npc_parts.json               699 surface parts (Z-Anatomy object -> TA2 / Latin / bone / region)
  npc_part_tris.bin            uint16 part id per NPC_Body triangle (26,506 entries)
  npc_organs.json              organ mesh parts + organ groups + gameplay rules
  npc_organ_tris.bin           uint16 organ part id per NPC_Organs triangle
  anatomy_index.json           every labelled structure in the Z-Anatomy atlas
  anatomy_organs.json          copy of the organ table with coordinate frame info

Run: /tmp/pw/bin/python tools/build_anatomy.py   (about 5 min, background)
"""
import csv
import gc
import json
import os
import re
import struct
import sys
import time
import zlib

import numpy as np
from scipy.spatial import cKDTree
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
import fast_simplification as fs

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "tools"))
from zanatomy import ZBlend

BLEND = os.environ.get("ANATOMY_BLEND", "/tmp/zan/Z-Anatomy/Startup.blend")
TA2_CSV = os.path.join(ROOT, "raw/npc_z-anatomy/repo/TA2.csv")
IN_GLB = os.path.join(ROOT, "quest/npc_anatomy_quest_skinned.glb")
QUEST = os.path.join(ROOT, "quest")
ASSETS = os.path.join(ROOT, "game/assets")
WORK = os.path.join(ROOT, "work")
os.makedirs(ASSETS, exist_ok=True)
os.makedirs(WORK, exist_ok=True)

REGIONS = ["Head", "Neck", "Chest", "Abdomen_Pelvis", "UpperArm_L", "UpperArm_R", "Forearm_L", "Forearm_R",
           "Hand_L", "Hand_R", "Thigh_L", "Thigh_R", "Shin_L", "Shin_R", "Foot_L", "Foot_R"]
REGION_BONE = {"Head": "head", "Neck": "head", "Chest": "chest", "Abdomen_Pelvis": "pelvis",
               "UpperArm_L": "uarmL", "UpperArm_R": "uarmR", "Forearm_L": "farmL", "Forearm_R": "farmR",
               "Hand_L": "handL", "Hand_R": "handR", "Thigh_L": "thighL", "Thigh_R": "thighR",
               "Shin_L": "shinL", "Shin_R": "shinR", "Foot_L": "footL", "Foot_R": "footR"}
BONE_NODE = {"pelvis": "Hips", "chest": "Chest", "head": "Head"}
TOP_COLLS = [
    ("1: Skeletal system", "Skeletal"),
    ("2: Muscular insertions", "Muscular insertions"),
    ("3: Joints", "Joints"),
    ("4: Muscular system", "Muscular"),
    ("5: Cardiovascular system", "Cardiovascular"),
    ("6: Lymphoid organs", "Lymphoid"),
    ("7: Nervous system & Sense organs", "Nervous & Sense organs"),
    ("8: Visceral systems", "Visceral"),
    ("9: Regions of human body", "Regions"),
    ("Bonus collection", "Bonus"),
    ("Reference lines, reference planes, movements", "Reference"),
    ("Cross section planes", "Cross sections"),
]
TOOTH_RE = re.compile(r"^(Upper|Lower) .*(incisor|canine|premolar|molar tooth)\.[lr]$")
SIDE_SUFFIX = re.compile(r"(\.ol|\.or|\.l|\.r)$")


def log(msg):
    print(f"[{time.strftime('%H:%M:%S')}] {msg}", flush=True)


# ------------------------------------------------------------------ names / TA2
def side_of(raw):
    m = SIDE_SUFFIX.search(raw)
    if not m:
        return "center"
    s = m.group(1)
    return "left" if s in (".l", ".ol") else "right"


def display_name(raw):
    s = SIDE_SUFFIX.sub("", raw).strip()
    s = s.replace("*", "").strip()
    if s.startswith("("):
        # "(Abdominal part of pectoralis major muscle)" style: drop the parentheses
        s = s[1:].strip()
        if s.endswith(")"):
            s = s[:-1].strip()
    else:
        # "Orbital gyri (Frontomarginal gyrus and sulcus*)" stays, but drop a trailing " (..*)" marker
        s = re.sub(r"\s*\([^()]*\*[^()]*\)$", "", s).strip()
    s = s.replace("  ", " ")
    return s


def norm_key(s):
    s = s.lower().replace("&", "and").replace("*", "").replace("\u2020", "")
    s = re.sub(r"\s+", " ", s).strip()
    return s


def load_ta2():
    table = {}
    with open(TA2_CSV, "r", encoding="utf-8-sig") as f:
        for line in f:
            line = line.strip().lstrip("\ufeff").strip('"')
            if not line:
                continue
            row = [x.strip().strip('"') for x in line.split(";")]
            if len(row) < 3 or not row[0].isdigit():
                continue
            code, eng, lat = row[0], row[1], row[2]
            key = norm_key(eng)
            if key and key not in table:
                table[key] = (code, eng, lat)
    log(f"TA2 rows: {len(table)}")
    return table


def match_ta2(disp, table):
    k = norm_key(disp)
    cands = [k]
    no_par = re.sub(r"\s*\([^()]*\)", "", k).strip()
    if no_par != k:
        cands.append(no_par)
    if k.endswith(" muscle"):
        cands.append(k[:-7].strip())
    if no_par.endswith(" muscle"):
        cands.append(no_par[:-7].strip())
    if k.startswith("the "):
        cands.append(k[4:])
    for c in cands:
        if c in table:
            return table[c]
    # teeth: TA2 has general tooth terms only (Incisor tooth, Canine tooth, ...)
    for kw, tname in (("incisor", "incisor tooth"), ("canine", "canine tooth"),
                      ("premolar", "premolar tooth"), ("molar", "molar tooth")):
        if kw in k and tname in table:
            return table[tname]
    # try a singular / plural swap on the head noun
    for c in list(cands):
        if c.endswith("s") and c[:-1] in table:
            return table[c[:-1]]
        if (c + "s") in table:
            return table[c + "s"]
    return None


# ------------------------------------------------------------------ raw NPC parts (same selection as build_quest_npc.py)
def part_category(name, kind):
    if kind == "eye":
        return "eye"
    if kind == "teeth":
        return "teeth"
    l = name.lower()
    if any(k in l for k in ("tendon", "aponeurosis", "fascia", "retinaculum", "ligament",
                            "tract", "linea alba", "raphe", "sheath", "bursa", "trochlea",
                            "fibrous", "annulus", "cord")):
        return "tendon"
    if "fat" in l or "adipose" in l:
        return "fat"
    return "muscle"


def region_of(c, ax_th=0.155, z_arm=0.875, z_elbow=1.13, z_hip=0.84, z_knee=0.47, z_ankle=0.09):
    x, y, z = c
    ax = abs(x)
    if z > 1.505 and ax < 0.13:
        return 0
    if z > 1.44 and ax < 0.13:
        return 1
    if ax >= ax_th and z >= z_hip:
        side = 0 if x > 0 else 1
        if z >= z_elbow:
            return 4 + side
        if z >= z_arm:
            return 6 + side
        return 8 + side
    if z >= 1.20:
        return 2
    if z >= z_hip:
        return 3
    side = 0 if x > 0 else 1
    if z >= z_knee:
        return 10 + side
    if z >= z_knee - 0.37:
        return 12 + side
    return 14 + side


def tris_from_mesh(z, info):
    m = z.read_mesh(info["mesh"])
    pl = m["poly_len"]; ls = m["poly_start"]; loops = m["loops"]
    npoly = len(pl)
    tot = int(np.maximum(pl - 2, 0).sum())
    if tot == 0:
        return None, None
    T = np.empty((tot, 3), np.int32)
    k = 0
    for i in range(npoly):
        n = int(pl[i])
        if n < 3:
            continue
        base = ls[i]
        vs = loops[base:base + n]
        for j in range(1, n - 1):
            T[k] = (vs[0], vs[j], vs[j + 1])
            k += 1
    T = T[:k]
    M = info["obmat"]
    V = (m["verts"] @ M[:3, :3].T + M[:3, 3]).astype(np.float32)
    used = np.unique(T)
    remap = np.full(len(V), -1, np.int64)
    remap[used] = np.arange(len(used))
    return V[used], remap[T].astype(np.int32)


def fix_winding(info, V, T):
    if T is not None and np.linalg.det(info["obmat"][:3, :3]) < 0:
        T = T[:, ::-1].copy()
    return V, T


def extract_raw_npc_parts(z):
    parts = []
    p, c = z.find_coll("4: Muscular system")
    for o in z.coll_objects(p, True):
        info = z.objs[o]
        nm = info["name"]
        if nm.endswith(".g") or nm.endswith(".j"):
            continue
        V, T = tris_from_mesh(z, info)
        if V is None:
            continue
        V, T = fix_winding(info, V, T)
        parts.append(dict(name=nm, V=V, F=T, kind="muscle"))
    p, c = z.find_coll("7: Nervous system & Sense organs")
    for o in z.coll_objects(p, True):
        info = z.objs[o]
        nm = info["name"]
        if info["mesh"] and nm.startswith("Posterior segment of eyeball"):
            V, T = tris_from_mesh(z, info)
            if V is not None:
                V, T = fix_winding(info, V, T)
                parts.append(dict(name=nm, V=V, F=T, kind="eye"))
    for o, info in z.objs.items():
        nm = info["name"]
        if info["mesh"] and TOOTH_RE.match(nm):
            V, T = tris_from_mesh(z, info)
            if V is not None:
                V, T = fix_winding(info, V, T)
                parts.append(dict(name=nm, V=V, F=T, kind="teeth"))
    return parts


# ------------------------------------------------------------------ GLB helpers
def read_glb(path):
    d = open(path, "rb").read()
    magic, ver, total = struct.unpack("<4sII", d[:12])
    assert magic == b"glTF" and ver == 2
    off = 12
    J = None; B = b""
    while off < total:
        ln, typ = struct.unpack("<II", d[off:off + 8])
        chunk = d[off + 8: off + 8 + ln]
        if typ == 0x4E4F534A:
            J = json.loads(chunk.decode("utf-8"))
        elif typ == 0x004E4942:
            B = chunk
        off += 8 + ln
    return J, B


def acc_array(J, B, ai):
    a = J["accessors"][ai]
    bv = J["bufferViews"][a["bufferView"]]
    off = bv.get("byteOffset", 0) + a.get("byteOffset", 0)
    ncomp = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}[a["type"]]
    dt = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}[a["componentType"]]
    arr = np.frombuffer(B, dtype=dt, count=a["count"] * ncomp, offset=off)
    return arr.reshape(a["count"], ncomp) if ncomp > 1 else arr


def write_glb(path, J, B):
    js = json.dumps(J, separators=(",", ":")).encode("utf-8")
    js += b" " * ((-len(js)) % 4)
    B = B + b"\x00" * ((-len(B)) % 4)
    J["buffers"][0]["byteLength"] = len(B)
    js = json.dumps(J, separators=(",", ":")).encode("utf-8")
    js += b" " * ((-len(js)) % 4)
    glb = struct.pack("<4sII", b"glTF", 2, 12 + 8 + len(js) + 8 + len(B))
    glb += struct.pack("<II", len(js), 0x4E4F534A) + js
    glb += struct.pack("<II", len(B), 0x004E4942) + B
    open(path, "wb").write(glb)
    return len(glb)


# ------------------------------------------------------------------ normals + decimation
def vertex_normals(V, F):
    n = np.zeros_like(V, dtype=np.float64)
    fn = np.cross(V[F[:, 1]] - V[F[:, 0]], V[F[:, 2]] - V[F[:, 0]])
    for k in range(3):
        np.add.at(n, F[:, k], fn)
    ln = np.linalg.norm(n, axis=1)
    ln[ln < 1e-12] = 1.0
    return (n / ln[:, None]).astype(np.float32)


def compact_mesh(V, F):
    used = np.unique(F)
    remap = np.full(len(V), -1, np.int64)
    remap[used] = np.arange(len(used))
    return V[used].astype(np.float32), remap[F].astype(np.int32)


def decimate(V, F, target):
    V, F = compact_mesh(V, F)
    if len(F) <= target:
        return V, F
    red = 1.0 - float(target) / float(len(F))
    try:
        V2, F2 = fs.simplify(V.astype(np.float32), F.astype(np.int32), target_reduction=float(red))
        F2 = np.asarray(F2, dtype=np.int32).reshape(-1, 3)
        if len(F2) >= 8:
            return compact_mesh(np.asarray(V2, np.float32), F2)
    except Exception as e:
        log(f"  simplify failed ({e}); keep raw")
    return V, F


# ------------------------------------------------------------------ organ definitions
# (object name in Z-Anatomy, organ group id, target tris, colour key, bone)
C = {
    "heart": (0.52, 0.10, 0.11), "pulmonary_trunk": (0.56, 0.17, 0.17), "lung": (0.80, 0.53, 0.53),
    "trachea": (0.76, 0.69, 0.61), "tongue": (0.74, 0.38, 0.38), "pharynx": (0.73, 0.43, 0.43),
    "palate": (0.79, 0.47, 0.47), "nasal_cavity": (0.80, 0.45, 0.45), "stomach": (0.72, 0.45, 0.37),
    "small_intestine": (0.76, 0.50, 0.42), "large_intestine": (0.70, 0.46, 0.38), "liver": (0.38, 0.18, 0.13),
    "gallbladder": (0.30, 0.48, 0.26), "pancreas": (0.78, 0.64, 0.40), "spleen": (0.36, 0.12, 0.19),
    "kidney": (0.50, 0.22, 0.22), "urinary_bladder": (0.72, 0.62, 0.42), "adrenal_gland": (0.72, 0.56, 0.26),
    "prostate": (0.68, 0.48, 0.42), "testis": (0.74, 0.58, 0.52), "epididymis": (0.72, 0.52, 0.46),
    "seminal_gland": (0.70, 0.50, 0.44), "penis": (0.72, 0.50, 0.48), "thyroid": (0.64, 0.28, 0.24),
    "parathyroid": (0.70, 0.52, 0.34), "pituitary": (0.72, 0.56, 0.48), "pineal_gland": (0.70, 0.60, 0.50),
    "gingiva": (0.78, 0.46, 0.50), "thymus": (0.72, 0.56, 0.46), "palatine_tonsil": (0.76, 0.48, 0.50),
    "cerebrum": (0.82, 0.74, 0.68), "cerebellum": (0.78, 0.68, 0.60), "brainstem": (0.80, 0.70, 0.62),
    "spinal_cord": (0.84, 0.76, 0.66), "eye_cornea": (0.82, 0.90, 0.94), "eye_iris": (0.25, 0.42, 0.60),
    "eye_lens": (0.86, 0.92, 0.92), "eye_sclera": (0.90, 0.88, 0.84), "eye_retina": (0.62, 0.24, 0.22),
    "eye_vitreous": (0.80, 0.88, 0.90),
}

# organ group metadata + gameplay rules.  `fatal` = seconds until death after the hit
# (null = not fatal).  bleed = external bleed site rate in L/s, internal = internal bleed L/s,
# pain = pain added (0..1), ko = knockout seconds, blind = eye damage.
GROUPS = {
    "brain": {"name": "Brain", "system": "Nervous", "fatal": 0.4, "cause": "stab wound to the brain",
              "bleed": 0.01, "internal": 0.03, "pain": 0.9, "ko": 0, "blind": False,
              "note": "The brain fills the skull. A blade that reaches any brain structure is fatal."},
    "spinal_cord": {"name": "Spinal cord", "system": "Nervous", "fatal": 0.6, "cause": "transected spinal cord",
                    "bleed": 0.005, "internal": 0.02, "pain": 0.8, "ko": 0, "blind": False,
                    "note": "High spinal cord transection stops breathing."},
    "eye": {"name": "Eye", "system": "Nervous & Sense organs", "fatal": None, "cause": None,
            "bleed": 0.006, "internal": 0.0, "pain": 0.8, "ko": 0, "blind": True,
            "note": "Blinding injury to one eye. Not fatal."},
    "heart": {"name": "Heart", "system": "Cardiovascular", "fatal": 1.0, "cause": "stab wound to the heart",
              "bleed": 0.02, "internal": 0.05, "pain": 1.0, "ko": 0, "blind": False,
              "note": "Any chamber or valve of the heart. Fatal: cardiac tamponade and haemorrhage."},
    "pulmonary_trunk": {"name": "Pulmonary trunk", "system": "Cardiovascular", "fatal": 2.0,
                        "cause": "pulmonary trunk transection", "bleed": 0.02, "internal": 0.06,
                        "pain": 1.0, "ko": 0, "blind": False, "note": "Main outflow of the right ventricle."},
    "lung": {"name": "Lung", "system": "Visceral (respiratory)", "fatal": 20.0, "cause": "tension pneumothorax",
             "bleed": 0.006, "internal": 0.008, "pain": 0.8, "ko": 0, "blind": False,
             "note": "Lung collapse and bleeding into the chest. Fatal without treatment."},
    "trachea": {"name": "Trachea", "system": "Visceral (respiratory)", "fatal": 10.0, "cause": "airway obstruction",
                "bleed": 0.01, "internal": 0.0, "pain": 0.8, "ko": 0, "blind": False,
                "note": "Tracheal transection; blood blocks the airway."},
    "pharynx": {"name": "Pharynx", "system": "Visceral (respiratory/digestive)", "fatal": 15.0,
                "cause": "airway haemorrhage", "bleed": 0.02, "internal": 0.0, "pain": 0.7, "ko": 0,
                "blind": False, "note": "Throat: blood is inhaled into the airway."},
    "epiglottis": {"name": "Epiglottis", "system": "Visceral (respiratory)", "fatal": 15.0,
                   "cause": "airway obstruction", "bleed": 0.012, "internal": 0.0, "pain": 0.7, "ko": 0,
                   "blind": False, "note": "Swelling and blood close the larynx."},
    "tongue": {"name": "Tongue", "system": "Visceral (digestive)", "fatal": 25.0, "cause": "airway obstruction",
               "bleed": 0.02, "internal": 0.0, "pain": 0.8, "ko": 0, "blind": False,
               "note": "A deep tongue wound bleeds heavily into the airway."},
    "mouth_nose": {"name": "Mouth and nose lining", "system": "Visceral", "fatal": None, "cause": None,
                   "bleed": 0.01, "internal": 0.0, "pain": 0.5, "ko": 0, "blind": False,
                   "note": "Palate, nasal mucosa and gums. Painful and bleeds; not fatal."},
    "liver": {"name": "Liver", "system": "Visceral (digestive)", "fatal": 30.0, "cause": "internal haemorrhage (liver)",
              "bleed": 0.004, "internal": 0.025, "pain": 0.7, "ko": 0, "blind": False,
              "note": "Very vascular organ; a deep stab bleeds heavily inside the abdomen."},
    "spleen": {"name": "Spleen", "system": "Lymphoid", "fatal": 25.0, "cause": "internal haemorrhage (spleen)",
               "bleed": 0.004, "internal": 0.025, "pain": 0.7, "ko": 0, "blind": False,
               "note": "Very vascular; a stab causes major internal bleeding."},
    "stomach": {"name": "Stomach", "system": "Visceral (digestive)", "fatal": None, "cause": None,
                "bleed": 0.008, "internal": 0.008, "pain": 0.8, "ko": 0, "blind": False,
                "note": "Perforation: severe pain, internal and external bleeding."},
    "small_intestine": {"name": "Small intestine", "system": "Visceral (digestive)", "fatal": None, "cause": None,
                        "bleed": 0.006, "internal": 0.006, "pain": 0.7, "ko": 0, "blind": False,
                        "note": "Perforation: peritonitis risk, painful."},
    "large_intestine": {"name": "Large intestine", "system": "Visceral (digestive)", "fatal": None, "cause": None,
                        "bleed": 0.006, "internal": 0.005, "pain": 0.7, "ko": 0, "blind": False,
                        "note": "Perforation: faecal peritonitis risk."},
    "gallbladder": {"name": "Gallbladder", "system": "Visceral (digestive)", "fatal": None, "cause": None,
                    "bleed": 0.006, "internal": 0.004, "pain": 0.7, "ko": 0, "blind": False,
                    "note": "Bile leak and bleeding."},
    "pancreas": {"name": "Pancreas", "system": "Visceral (digestive)", "fatal": None, "cause": None,
                 "bleed": 0.008, "internal": 0.01, "pain": 0.8, "ko": 0, "blind": False,
                 "note": "Deep organ; digestive enzymes leak and bleed."},
    "kidney": {"name": "Kidney", "system": "Visceral (urinary)", "fatal": None, "cause": None,
               "bleed": 0.006, "internal": 0.01, "pain": 0.8, "ko": 0, "blind": False,
               "note": "Retroperitoneal bleeding and blood in the urine."},
    "urinary_bladder": {"name": "Urinary bladder", "system": "Visceral (urinary)", "fatal": None, "cause": None,
                        "bleed": 0.01, "internal": 0.0, "pain": 0.7, "ko": 0, "blind": False,
                        "note": "Urine and blood leak into the pelvis."},
    "adrenal_gland": {"name": "Suprarenal (adrenal) gland", "system": "Visceral (endocrine)", "fatal": None,
                      "cause": None, "bleed": 0.006, "internal": 0.005, "pain": 0.6, "ko": 0, "blind": False,
                      "note": "Deep endocrine gland on top of the kidney."},
    "thyroid": {"name": "Thyroid gland", "system": "Visceral (endocrine)", "fatal": None, "cause": None,
                "bleed": 0.012, "internal": 0.0, "pain": 0.6, "ko": 0, "blind": False,
                "note": "Rich blood supply; a neck stab here bleeds a lot."},
    "parathyroid": {"name": "Parathyroid gland", "system": "Visceral (endocrine)", "fatal": None, "cause": None,
                    "bleed": 0.004, "internal": 0.0, "pain": 0.4, "ko": 0, "blind": False,
                    "note": "Four tiny glands behind the thyroid."},
    "pituitary": {"name": "Pituitary gland (hypophysis)", "system": "Visceral (endocrine)", "fatal": 4.0,
                  "cause": "brain injury (pituitary stalk)", "bleed": 0.008, "internal": 0.02, "pain": 0.9,
                  "ko": 0, "blind": False, "note": "Sits at the skull base; a blade that reaches it reaches the brain."},
    "pineal_gland": {"name": "Pineal gland", "system": "Visceral (endocrine)", "fatal": 1.0,
                     "cause": "stab wound to the brain", "bleed": 0.008, "internal": 0.02, "pain": 0.9,
                     "ko": 0, "blind": False, "note": "Deep brain structure."},
    "thymus": {"name": "Thymus", "system": "Lymphoid", "fatal": None, "cause": None,
               "bleed": 0.008, "internal": 0.006, "pain": 0.6, "ko": 0, "blind": False,
               "note": "Lymphoid organ in front of the great vessels."},
    "palatine_tonsil": {"name": "Palatine tonsil", "system": "Lymphoid", "fatal": None, "cause": None,
                        "bleed": 0.008, "internal": 0.0, "pain": 0.5, "ko": 0, "blind": False,
                        "note": "Lymphoid tissue in the throat."},
    "gingiva": {"name": "Gum (gingiva)", "system": "Visceral (mouth)", "fatal": None, "cause": None,
                "bleed": 0.008, "internal": 0.0, "pain": 0.4, "ko": 0, "blind": False,
                "note": "Mouth lining around the teeth."},
    "prostate": {"name": "Prostate", "system": "Visceral (male genital)", "fatal": None, "cause": None,
                 "bleed": 0.008, "internal": 0.0, "pain": 0.8, "ko": 0, "blind": False, "note": "Male pelvic organ."},
    "testis": {"name": "Testis", "system": "Visceral (male genital)", "fatal": None, "cause": None,
               "bleed": 0.006, "internal": 0.0, "pain": 0.9, "ko": 0, "blind": False, "note": "Male gonad."},
    "epididymis": {"name": "Epididymis", "system": "Visceral (male genital)", "fatal": None, "cause": None,
                   "bleed": 0.004, "internal": 0.0, "pain": 0.6, "ko": 0, "blind": False, "note": "Male genital duct."},
    "seminal_gland": {"name": "Seminal gland (vesicle)", "system": "Visceral (male genital)", "fatal": None,
                      "cause": None, "bleed": 0.006, "internal": 0.0, "pain": 0.7, "ko": 0, "blind": False,
                      "note": "Male accessory gland."},
    "penis": {"name": "Penis", "system": "Visceral (male genital)", "fatal": None, "cause": None,
              "bleed": 0.012, "internal": 0.0, "pain": 0.9, "ko": 0, "blind": False, "note": "External male genital."},
}

ORGAN_SPECS = [
    # ---------------- heart + valves (Cardiovascular)
    ("Right atrium", "heart", 250, "heart", "chest"),
    ("Right ventricle", "heart", 280, "heart", "chest"),
    ("Left atrium", "heart", 250, "heart", "chest"),
    ("Left ventricle", "heart", 280, "heart", "chest"),
    ("Pulmonary trunk", "pulmonary_trunk", 80, "pulmonary_trunk", "chest"),
    ("Inferior leaflet of right atrioventricular valve", "heart", 28, "heart", "chest"),
    ("Septal leaflet of right atrioventricular valve", "heart", 28, "heart", "chest"),
    ("Posterior leaflet of left atrioventricular valve", "heart", 28, "heart", "chest"),
    ("Left coronary leaflet", "heart", 24, "heart", "chest"),
    ("Non-coronary leaflet", "heart", 24, "heart", "chest"),
    ("Right coronary leaflet", "heart", 24, "heart", "chest"),
    ("Anterior semilunar leaflet of pulmonary valve", "heart", 24, "heart", "chest"),
    ("Left semilunar leaflet of pulmonary valve", "heart", 24, "heart", "chest"),
    ("Right semilunar leaflet of pulmonary valve", "heart", 24, "heart", "chest"),
    ("Inferior papillary muscle of right ventricle", "heart", 24, "heart", "chest"),
    ("Anterior papillary muscle of right ventricle", "heart", 24, "heart", "chest"),
    ("Septal papillary muscle of right ventricle", "heart", 24, "heart", "chest"),
    ("Inferior papillary muscle of left ventricle", "heart", 24, "heart", "chest"),
    # ---------------- lungs + airway
    ("Superior lobe of right lung", "lung", 280, "lung", "chest"),
    ("Middle lobe of right lung", "lung", 220, "lung", "chest"),
    ("Inferior lobe of right lung", "lung", 280, "lung", "chest"),
    ("Superior lobe of left lung", "lung", 280, "lung", "chest"),
    ("Inferior lobe of left lung", "lung", 280, "lung", "chest"),
    ("Trachea", "trachea", 240, "trachea", "chest"),
    ("Epiglottis", "epiglottis", 100, "trachea", "head"),
    # ---------------- mouth / throat
    ("Tongue", "tongue", 160, "tongue", "head"),
    ("Soft palate", "mouth_nose", 50, "palate", "head"),
    ("Uvula of palate", "mouth_nose", 36, "palate", "head"),
    ("Oropharynx", "pharynx", 36, "pharynx", "head"),
    ("Nasopharynx", "pharynx", 28, "pharynx", "head"),
    ("Laryngopharynx", "pharynx", 36, "pharynx", "head"),
    ("Mucosa of nasal cavity", "mouth_nose", 110, "nasal_cavity", "head"),
    ("Gingiva", "gingiva", 110, "gingiva", "head"),
    # ---------------- digestive
    ("Stomach", "stomach", 260, "stomach", "pelvis"),
    ("Duodenum", "small_intestine", 160, "small_intestine", "pelvis"),
    ("Ascending colon", "large_intestine", 140, "large_intestine", "pelvis"),
    ("Transverse colon", "large_intestine", 140, "large_intestine", "pelvis"),
    ("Descending colon", "large_intestine", 140, "large_intestine", "pelvis"),
    ("Sigmoid colon", "large_intestine", 170, "large_intestine", "pelvis"),
    ("Vermiform appendix", "large_intestine", 36, "large_intestine", "pelvis"),
    ("Liver", "liver", 360, "liver", "pelvis"),
    ("Posterior segment of liver (I)", "liver", 30, "liver", "pelvis"),
    ("Left posterior lateral segment of liver (II)", "liver", 34, "liver", "pelvis"),
    ("Left anterior lateral segment of liver (III)", "liver", 34, "liver", "pelvis"),
    ("Left medial segment of liver (IV)", "liver", 34, "liver", "pelvis"),
    ("Anterior medial segment of liver (V)", "liver", 34, "liver", "pelvis"),
    ("Anterior lateral segment of liver (VI)", "liver", 34, "liver", "pelvis"),
    ("Posterior lateral segment of liver (VII)", "liver", 30, "liver", "pelvis"),
    ("Posterior medial segment of liver (VIII)", "liver", 34, "liver", "pelvis"),
    ("Gallbladder", "gallbladder", 100, "gallbladder", "pelvis"),
    ("Pancreas", "pancreas", 220, "pancreas", "pelvis"),
    # ---------------- urinary / endocrine / genital
    ("Kidney.l", "kidney", 240, "kidney", "pelvis"),
    ("Kidney.r", "kidney", 220, "kidney", "pelvis"),
    ("Renal pelvis.l", "kidney", 44, "kidney", "pelvis"),
    ("Renal pelvis.r", "kidney", 44, "kidney", "pelvis"),
    ("Urinary bladder", "urinary_bladder", 130, "urinary_bladder", "pelvis"),
    ("Suprarenal gland.l", "adrenal_gland", 100, "adrenal_gland", "pelvis"),
    ("Suprarenal gland.r", "adrenal_gland", 90, "adrenal_gland", "pelvis"),
    ("Thyroid gland", "thyroid", 60, "thyroid", "chest"),
    ("Inferior parathyroid gland.l", "parathyroid", 12, "parathyroid", "chest"),
    ("Inferior parathyroid gland.r", "parathyroid", 12, "parathyroid", "chest"),
    ("Superior parathyroid gland.l", "parathyroid", 12, "parathyroid", "chest"),
    ("Superior parathyroid gland.r", "parathyroid", 12, "parathyroid", "chest"),
    ("Adenohypophysis", "pituitary", 64, "pituitary", "head"),
    ("Neurohypophysis", "pituitary", 48, "pituitary", "head"),
    ("Pineal gland", "pineal_gland", 50, "pineal_gland", "head"),
    ("Prostate", "prostate", 60, "prostate", "pelvis"),
    ("Testis.l", "testis", 36, "testis", "pelvis"),
    ("Testis.r", "testis", 36, "testis", "pelvis"),
    ("Epididymis.l", "epididymis", 24, "epididymis", "pelvis"),
    ("Epididymis.r", "epididymis", 24, "epididymis", "pelvis"),
    ("Seminal gland.l", "seminal_gland", 30, "seminal_gland", "pelvis"),
    ("Seminal gland.r", "seminal_gland", 30, "seminal_gland", "pelvis"),
    ("Glans penis", "penis", 50, "penis", "pelvis"),
    ("Corpus cavernosum of penis", "penis", 40, "penis", "pelvis"),
    ("Corpus spongiosum of penis", "penis", 30, "penis", "pelvis"),
    # ---------------- lymphoid
    ("Spleen", "spleen", 240, "spleen", "pelvis"),
    ("Left lobe of thymus", "thymus", 140, "thymus", "chest"),
    ("Right lobe of thymus", "thymus", 120, "thymus", "chest"),
    ("Palatine tonsil.l", "palatine_tonsil", 24, "palatine_tonsil", "head"),
    ("Palatine tonsil.r", "palatine_tonsil", 24, "palatine_tonsil", "head"),
    # ---------------- eyes (anterior structures; the globe itself is in the NPC surface mesh)
    ("Cornea.l", "eye", 56, "eye_cornea", "head"),
    ("Cornea.r", "eye", 56, "eye_cornea", "head"),
    ("Iris.l", "eye", 48, "eye_iris", "head"),
    ("Iris.r", "eye", 48, "eye_iris", "head"),
    ("Lens.l", "eye", 56, "eye_lens", "head"),
    ("Lens.r", "eye", 56, "eye_lens", "head"),
    ("Sclera.l", "eye", 44, "eye_sclera", "head"),
    ("Sclera.r", "eye", 44, "eye_sclera", "head"),
    ("Retina.l", "eye", 56, "eye_retina", "head"),
    ("Retina.r", "eye", 56, "eye_retina", "head"),
    ("Vitreous body.l", "eye", 36, "eye_vitreous", "head"),
    ("Vitreous body.r", "eye", 36, "eye_vitreous", "head"),
    # ---------------- brain (cerebrum, deep structures, brainstem, cerebellum, cord)
    ("White matter of telencephalon.l", "brain", 800, "cerebrum", "head"),
    ("White matter of telencephalon.r", "brain", 800, "cerebrum", "head"),
    ("Corpus callosum", "brain", 140, "cerebrum", "head"),
    ("Lateral ventricle.l", "brain", 70, "cerebrum", "head"),
    ("Lateral ventricle.r", "brain", 70, "cerebrum", "head"),
    ("Third ventricle", "brain", 70, "cerebrum", "head"),
    ("Choroid plexus.l", "brain", 44, "cerebrum", "head"),
    ("Choroid plexus.r", "brain", 44, "cerebrum", "head"),
    ("Caudate nucleus.l", "brain", 56, "cerebrum", "head"),
    ("Caudate nucleus.r", "brain", 56, "cerebrum", "head"),
    ("Putamen.l", "brain", 56, "cerebrum", "head"),
    ("Putamen.r", "brain", 56, "cerebrum", "head"),
    ("Globus pallidus.l", "brain", 44, "cerebrum", "head"),
    ("Globus pallidus.r", "brain", 44, "cerebrum", "head"),
    ("Thalamus.l", "brain", 60, "cerebrum", "head"),
    ("Thalamus.r", "brain", 60, "cerebrum", "head"),
    ("Hypothalamus", "brain", 70, "cerebrum", "head"),
    ("Hippocampus.l", "brain", 56, "cerebrum", "head"),
    ("Hippocampus.r", "brain", 56, "cerebrum", "head"),
    ("Amygdaloid body.l", "brain", 36, "cerebrum", "head"),
    ("Amygdaloid body.r", "brain", 36, "cerebrum", "head"),
    ("Fornix.l", "brain", 36, "cerebrum", "head"),
    ("Fornix.r", "brain", 36, "cerebrum", "head"),
    ("Septal nuclei", "brain", 30, "cerebrum", "head"),
    ("Midbrain.l", "brain", 100, "brainstem", "head"),
    ("Midbrain.r", "brain", 100, "brainstem", "head"),
    ("Pons.l", "brain", 140, "brainstem", "head"),
    ("Pons.r", "brain", 140, "brainstem", "head"),
    ("Medulla oblongata.l", "brain", 120, "brainstem", "head"),
    ("Medulla oblongata.r", "brain", 120, "brainstem", "head"),
    ("Pyramid of medulla oblongata.l", "brain", 26, "brainstem", "head"),
    ("Pyramid of medulla oblongata.r", "brain", 26, "brainstem", "head"),
    ("Fourth ventricle", "brain", 100, "cerebellum", "head"),
    ("Tonsil of cerebellum.l", "brain", 56, "cerebellum", "head"),
    ("Tonsil of cerebellum.r", "brain", 56, "cerebellum", "head"),
    ("Lingula of cerebellum", "brain", 26, "cerebellum", "head"),
    ("Superior cerebellar peduncle.l", "brain", 50, "cerebellum", "head"),
    ("Superior cerebellar peduncle.r", "brain", 50, "cerebellum", "head"),
    # ---------------- spinal cord
    ("White matter of spinal cord", "spinal_cord", 40, "spinal_cord", "chest"),
    ("Posterior horn of spinal cord", "spinal_cord", 20, "spinal_cord", "chest"),
    ("Anterior horn of spinal cord", "spinal_cord", 20, "spinal_cord", "chest"),
    ("Central canal", "spinal_cord", 12, "spinal_cord", "chest"),
]

# extra oral/bladder etc. structures already in the NPC surface mesh that count as organs too
SURFACE_ORGANS = {
    "Diaphragm": "diaphragm", "Sphincter of pupil.l": None, "Sphincter of pupil.r": None,
    "Dilator pupillae.l": None, "Dilator pupillae.r": None,
}


def main():
    t0 = time.time()
    log("loading blend")
    z = ZBlend(BLEND)
    ta2 = load_ta2()

    # ---------------- collections -> system + path per object
    coll_parent = {}
    for p, c in z.colls.items():
        for ch in c["children"]:
            coll_parent[ch] = p
    obj_sys = {}
    obj_path = {}
    for cname, sname in TOP_COLLS:
        p, c = z.find_coll(cname)
        if p is None:
            log("missing collection " + cname)
            continue
        for o in z.coll_objects(p, True):
            if o not in obj_sys:
                obj_sys[o] = sname
        # paths: walk every collection in the subtree
        seen = set()
        stack = [(p, [c["name"]])]
        while stack:
            cp, path = stack.pop()
            if cp in seen or cp not in z.colls:
                continue
            seen.add(cp)
            cc = z.colls[cp]
            short = [x.split(": ", 1)[1] if ": " in x else x for x in path]
            for o in cc["objs"]:
                if o not in obj_path or len(path) > len(obj_path[o]):
                    obj_path[o] = short
            for ch in cc["children"]:
                stack.append((ch, path + [z.colls[ch]["name"]]))
    log(f"collections mapped: {len(obj_sys)} objects in {len(z.colls)} collections")

    # ---------------- 1. raw NPC surface parts
    log("extracting raw NPC parts (muscular system + eyes + teeth)")
    parts = extract_raw_npc_parts(z)
    V_all = np.vstack([p["V"] for p in parts])
    head = V_all[V_all[:, 2] > V_all[:, 2].max() - 0.15]
    cx = float(head[:, 0].mean())
    zmin = float(V_all[:, 2].min())
    ymid = float(0.5 * (V_all[:, 1].min() + V_all[:, 1].max()))
    log(f"recentre: cx={cx:+.5f} zmin={zmin:.5f} ymid={ymid:+.5f}; parts={len(parts)}")

    def to_npc(V):
        # raw glTF NPC (faces +Z, anatomical left +X) -> skinned frame (faces -Z, left -X):
        # rotate 180 deg about Y: (x, y, z) -> (-x, y, -z). Raw glTF = (x-cx, z-zmin, -(y-ymid)).
        out = np.empty((len(V), 3), np.float32)
        out[:, 0] = -(V[:, 0] - cx)
        out[:, 1] = V[:, 2] - zmin
        out[:, 2] = V[:, 1] - ymid
        return out

    raw_cents = []
    raw_pid = []
    for pid, p in enumerate(parts):
        cb = p["V"].mean(0)
        kind = p["kind"]
        reg = region_of(cb if kind == "muscle" else np.array([cb[0], cb[1], 1.59 if kind == "eye" else 1.53]))
        if kind in ("eye", "teeth"):
            reg = 0
        p["region"] = int(reg)
        p["cat"] = part_category(p["name"], kind)
        p["Vn"] = to_npc(p["V"])
        c = p["Vn"][p["F"]].mean(1).astype(np.float32)
        raw_cents.append(c)
        raw_pid.append(np.full(len(c), pid, np.int32))
        del p["V"]
    raw_cents = np.vstack(raw_cents)
    raw_pid = np.concatenate(raw_pid)
    log(f"raw triangles: {len(raw_cents)}")
    z._mesh_cache.clear()
    gc.collect()

    # ---------------- 2. optimized NPC mesh -> triangle -> part id
    log("mapping optimized NPC triangles to Z-Anatomy parts")
    J, B = read_glb(IN_GLB)
    iB = 0  # NPC_Body is mesh 0
    prim = J["meshes"][iB]["primitives"][0]
    POS = acc_array(J, B, prim["attributes"]["POSITION"]).astype(np.float32)
    IDX = acc_array(J, B, prim["indices"]).astype(np.int64).reshape(-1, 3)
    NRM = acc_array(J, B, prim["attributes"]["NORMAL"]).astype(np.float32)
    log(f"NPC_Body: {len(POS)} verts, {len(IDX)} tris")
    tree = cKDTree(raw_cents)
    oc = POS[IDX].mean(1).astype(np.float32)
    k = 3
    dist, ind = tree.query(oc, k=k, workers=-1)
    cand_pid = raw_pid[ind]                      # (M, k)
    # majority among 3 nearest, ties -> nearest
    tri_pid = cand_pid[:, 0].copy()
    for t in range(len(IDX)):
        a, b, c = cand_pid[t]
        tri_pid[t] = a if (a == b or a == c) else (b if b == c else a)
    # connected components (UV seams split them; each component is still one part)
    e0 = np.concatenate([IDX[:, 0], IDX[:, 1], IDX[:, 2]])
    e1 = np.concatenate([IDX[:, 1], IDX[:, 2], IDX[:, 0]])
    g = coo_matrix((np.ones(len(e0), np.int8), (e0, e1)), shape=(len(POS), len(POS)))
    ncomp, lab = connected_components(g, directed=False)
    comp_of_tri = lab[IDX[:, 0]]
    conf = {}
    comp_label = {}
    n_override = 0
    for cid in range(ncomp):
        sel = comp_of_tri == cid
        if not sel.any():
            continue
        vals, cnt = np.unique(tri_pid[sel], return_counts=True)
        w = vals[np.argmax(cnt)]
        cf = cnt.max() / cnt.sum()
        conf[cid] = float(cf)
        comp_label[cid] = int(w)
        if cf < 0.55:
            tri_pid[sel] = cand_pid[sel, 0]
            n_override += int(sel.sum())
        else:
            tri_pid[sel] = w
    low = sum(1 for v in conf.values() if v < 0.8)
    log(f"components: {ncomp}, mean vote confidence {np.mean(list(conf.values())):.3f}, components <0.8: {low}, fallback tris: {n_override}")
    tri_pid = tri_pid.astype(np.uint16)
    del tree, raw_cents, raw_pid, dist, ind, cand_pid
    gc.collect()

    # per part: optimized stats + label record
    part_recs = []
    for pid, p in enumerate(parts):
        p["trisOpt"] = 0
    counts = np.bincount(tri_pid.astype(np.int64), minlength=len(parts))
    used_verts = {}
    for t in range(len(IDX)):
        pid = int(tri_pid[t])
        parts[pid]["trisOpt"] += 1
        for v in IDX[t]:
            used_verts.setdefault(pid, set()).add(int(v))
    for pid, p in enumerate(parts):
        disp = display_name(p["name"])
        side = side_of(p["name"])
        m = match_ta2(disp, ta2)
        bbox = None
        cent = None
        if used_verts.get(pid):
            vv = POS[sorted(used_verts[pid])]
            bbox = [[round(float(x), 4) for x in vv.min(0)], [round(float(x), 4) for x in vv.max(0)]]
            cent = [round(float(x), 4) for x in vv.mean(0)]
        part_recs.append({
            "id": pid, "name": disp, "raw": p["name"], "side": side,
            "latin": m[2] if m else None, "ta2": m[0] if m else None, "ta2English": m[1] if m else None,
            "system": "Muscular" if p["kind"] == "muscle" else "Nervous & Sense organs",
            "category": p["cat"], "region": REGIONS[p["region"]], "bone": REGION_BONE[REGIONS[p["region"]]],
            "regionId": p["region"], "trisSource": int(len(p["F"])), "trisMesh": int(p["trisOpt"]),
            "centroid": cent, "bbox": bbox,
        })
    log(f"parts with 0 optimised tris: {sum(1 for r in part_recs if r['trisMesh'] == 0)}; "
        f"TA2 matched: {sum(1 for r in part_recs if r['ta2'])}/{len(part_recs)}")
    with open(os.path.join(WORK, "npc_part_tris.bin"), "wb") as f:
        f.write(tri_pid.astype("<u2").tobytes())
    parts_json = {
        "note": "Labels for the 699 Z-Anatomy parts merged into NPC_Body (26,506 tris). "
                "npc_part_tris.bin: little-endian uint16 part id per NPC_Body triangle, in index order.",
        "coordinateSystem": "NPC local: metres, Y-up, feet y=0, face -Z, anatomical left = -X",
        "tris": int(len(IDX)), "verts": int(len(POS)), "partCount": len(part_recs),
        "components": int(ncomp), "meanVoteConfidence": round(float(np.mean(list(conf.values()))), 4),
        "parts": part_recs,
    }
    json.dump(parts_json, open(os.path.join(WORK, "npc_parts.json"), "w"), separators=(",", ":"))
    json.dump(parts_json, open(os.path.join(QUEST, "npc_parts.json"), "w"), separators=(",", ":"))
    zero = [r["name"] for r in part_recs if r["trisMesh"] == 0]
    log("parts with 0 optimised tris: %d -> %s" % (len(zero), ", ".join(zero[:24])))

    # ---------------- 3. organs
    log("extracting organ meshes")
    name_to_obj = {}
    for o, info in z.objs.items():
        if info["mesh"]:
            name_to_obj.setdefault(info["name"], []).append(o)
    # skin joint order / node names from the skinned GLB
    skin = J["skins"][0]
    joint_names = [J["nodes"][j]["name"] for j in skin["joints"]]
    log("skin joints: " + ", ".join(joint_names))
    OV, ON, OC, OJ, OW, OF, OT = [], [], [], [], [], [], []
    organ_recs = []
    voff = 0
    missing = []
    total_src = 0
    for (nm, gid, target, ckey, bone) in ORGAN_SPECS:
        objs = name_to_obj.get(nm)
        if not objs:
            missing.append(nm)
            continue
        if len(objs) > 1:
            missing.append(nm + " (duplicate x%d)" % len(objs))
        info = z.objs[objs[0]]
        V, F = tris_from_mesh(z, info)
        if V is None or len(F) == 0:
            missing.append(nm + " (no faces)")
            continue
        V, F = fix_winding(info, V, F)
        Vn = to_npc(V)
        src_tris = int(len(F))
        total_src += src_tris
        V2, F2 = decimate(Vn, F, target)
        if len(F2) == 0:
            missing.append(nm + " (decimate failed)")
            continue
        # drop degenerate triangles and any vertex left without a valid normal
        V2, F2 = compact_mesh(V2, F2)
        for _ in range(3):
            e1 = V2[F2[:, 1]] - V2[F2[:, 0]]; e2 = V2[F2[:, 2]] - V2[F2[:, 0]]
            area = np.linalg.norm(np.cross(e1, e2), axis=1)
            ok = (area > 1e-10) & (F2[:, 0] != F2[:, 1]) & (F2[:, 1] != F2[:, 2]) & (F2[:, 0] != F2[:, 2])
            V2, F2 = compact_mesh(V2, F2[ok])
            nrm = vertex_normals(V2, F2)
            badv = np.linalg.norm(nrm, axis=1) < 0.5
            if not badv.any():
                break
            F2 = F2[~badv[F2].any(axis=1)]
            V2, F2 = compact_mesh(V2, F2)
        if len(F2) == 0:
            missing.append(nm + " (empty after clean)")
            continue
        nrm = vertex_normals(V2, F2)
        badv = np.linalg.norm(nrm, axis=1) < 0.5
        if badv.any():
            nrm[badv] = (0.0, 1.0, 0.0)
        col = np.array(C[ckey], np.float32)
        h = zlib.crc32(nm.encode())
        j = ((np.array([(h >> 8) & 255, (h >> 16) & 255, (h >> 24) & 255], np.float32) / 255.0) - 0.5) * 0.06
        col = np.clip(col + j, 0.02, 0.98)
        col4 = np.empty((len(V2), 4), np.uint8)
        col4[:, :3] = np.round(col * 255).astype(np.uint8)
        col4[:, 3] = 255
        jidx = joint_names.index(BONE_NODE[bone])
        j4 = np.zeros((len(V2), 4), np.uint8); j4[:, 0] = jidx
        w4 = np.zeros((len(V2), 4), np.float32); w4[:, 0] = 1.0
        disp = display_name(nm)
        side = side_of(nm)
        m = match_ta2(disp, ta2)
        OV.append(V2); ON.append(nrm); OC.append(col4); OJ.append(j4); OW.append(w4)
        OF.append(F2.astype(np.int64) + voff)
        OT.append(np.full(len(F2), len(organ_recs), np.uint16))
        organ_recs.append({
            "id": len(organ_recs), "name": disp, "raw": nm, "side": side,
            "latin": m[2] if m else None, "ta2": m[0] if m else None,
            "organ": gid, "organName": GROUPS[gid]["name"], "system": GROUPS[gid]["system"],
            "bone": bone, "boneNode": BONE_NODE[bone], "color": [round(float(x), 3) for x in col],
            "trisSource": src_tris, "trisMesh": int(len(F2)),
            "centroid": [round(float(x), 4) for x in V2.mean(0)],
            "bbox": [[round(float(x), 4) for x in V2.min(0)], [round(float(x), 4) for x in V2.max(0)]],
        })
        voff += len(V2)
    if missing:
        log("ORGAN SPECS NOT FOUND: " + " | ".join(missing))
    OV = np.vstack(OV).astype(np.float32); ON = np.vstack(ON).astype(np.float32)
    OC = np.vstack(OC); OJ = np.vstack(OJ); OW = np.vstack(OW)
    OF = np.vstack(OF).astype(np.int64); OT = np.concatenate(OT).astype(np.uint16)
    log(f"organs: {len(organ_recs)} parts, {len(OF)} tris (from {total_src} source tris), {len(OV)} verts")
    organ_stats = {}
    for r in organ_recs:
        organ_stats[r["organ"]] = organ_stats.get(r["organ"], 0) + 1
    log("organ groups: " + ", ".join(f"{k}:{v}" for k, v in sorted(organ_stats.items())))

    # ---------------- 4. append organs to the skinned GLB
    log("extending GLB with NPC_Organs")
    Bout = bytearray(B)
    while len(Bout) % 4:
        Bout.append(0)

    def add_view(data, target=None):
        while len(Bout) % 4:
            Bout.append(0)
        off = len(Bout)
        Bout.extend(data)
        v = {"buffer": 0, "byteOffset": off, "byteLength": len(data)}
        if target is not None:
            v["target"] = target
        J["bufferViews"].append(v)
        return len(J["bufferViews"]) - 1

    def add_acc(arr, ctype, atype, target=None, minmax=False, normalized=False):
        arr = np.ascontiguousarray(arr)
        v = add_view(arr.tobytes(), target)
        a = {"bufferView": v, "componentType": ctype, "count": int(arr.shape[0]), "type": atype}
        if normalized:
            a["normalized"] = True
        if minmax:
            a["min"] = [float(x) for x in arr.min(0)]
            a["max"] = [float(x) for x in arr.max(0)]
        J["accessors"].append(a)
        return len(J["accessors"]) - 1

    a_pos = add_acc(OV, 5126, "VEC3", 34962, minmax=True)
    a_nrm = add_acc(ON, 5126, "VEC3", 34962)
    a_col = add_acc(OC, 5121, "VEC4", 34962, normalized=True)
    a_jnt = add_acc(OJ, 5121, "VEC4", 34962)
    a_wt = add_acc(OW, 5126, "VEC4", 34962)
    a_idx = add_acc(OF.reshape(-1).astype(np.uint32), 5125, "SCALAR", 34963)
    J["materials"].append({
        "name": "NPC_Organs_VC",
        "pbrMetallicRoughness": {"baseColorFactor": [1.0, 1.0, 1.0, 1.0], "metallicFactor": 0.0, "roughnessFactor": 0.55},
        "doubleSided": True,
    })
    mat_idx = len(J["materials"]) - 1
    J["meshes"].append({"name": "NPC_Organs", "primitives": [{
        "attributes": {"POSITION": a_pos, "NORMAL": a_nrm, "COLOR_0": a_col, "JOINTS_0": a_jnt, "WEIGHTS_0": a_wt},
        "indices": a_idx, "material": mat_idx, "mode": 4}]})
    mesh_idx = len(J["meshes"]) - 1
    J["nodes"].append({"name": "NPC_Organs", "mesh": mesh_idx, "skin": 0})
    node_idx = len(J["nodes"]) - 1
    J["scenes"][0]["nodes"].append(node_idx)
    ex = J["scenes"][0].setdefault("extras", {})
    ex["organs"] = "Second SkinnedMesh NPC_Organs: vertex colours, same 15-bone skin; hidden in normal play, shown in anatomy X-ray"
    ex["anatomy"] = "npc_parts.json, npc_part_tris.bin, npc_organs.json, npc_organ_tris.bin, anatomy_index.json"
    full_glb = os.path.join(QUEST, "npc_anatomy_quest_full.glb")
    size = write_glb(full_glb, J, bytes(Bout))
    log(f"wrote {full_glb} ({size/1024:.0f} KB)")
    with open(os.path.join(QUEST, "npc_organ_tris.bin"), "wb") as f:
        f.write(OT.astype("<u2").tobytes())
    org_json = {
        "note": "NPC_Organs SkinnedMesh: organ parts, vertex colours, rigid weights to Head/Chest/Hips. "
                "npc_organ_tris.bin: little-endian uint16 organ part id per NPC_Organs triangle.",
        "coordinateSystem": "NPC local: metres, Y-up, feet y=0, face -Z, anatomical left = -X",
        "tris": int(len(OF)), "verts": int(len(OV)), "partCount": len(organ_recs),
        "groups": GROUPS, "parts": organ_recs,
    }
    json.dump(org_json, open(os.path.join(QUEST, "npc_organs.json"), "w"), separators=(",", ":"))

    # ---------------- 5. anatomy index: every labelled mesh structure in the atlas
    log("scanning all atlas structures")
    surface_by_raw = {}
    for r in part_recs:
        surface_by_raw.setdefault(r["raw"], []).append(r["id"])
    organ_by_raw = {}
    for r in organ_recs:
        organ_by_raw.setdefault(r["raw"], []).append(r["id"])
    structures = []
    by_sys = {}
    z._mesh_cache.clear()
    for o, info in z.objs.items():
        if not info["mesh"]:
            continue
        nm = info["name"]
        if nm.endswith(".j") or nm.endswith(".g"):
            continue
        tc = z.tri_count(info["mesh"])
        if tc <= 0:
            continue
        V, F = tris_from_mesh(z, info)
        if V is None or len(F) == 0:
            continue
        Vn = to_npc(V)
        disp = display_name(nm)
        m = match_ta2(disp, ta2)
        sysname = obj_sys.get(o, "Other")
        by_sys[sysname] = by_sys.get(sysname, 0) + 1
        rec = {"name": disp, "raw": nm, "side": side_of(nm), "system": sysname,
               "path": " > ".join(obj_path.get(o, [])[-4:]), "tris": int(len(F)),
               "centroid": [round(float(x), 3) for x in Vn.mean(0)],
               "bbox": [[round(float(x), 3) for x in Vn.min(0)], [round(float(x), 3) for x in Vn.max(0)]],
               "latin": m[2] if m else None, "ta2": m[0] if m else None}
        if nm in surface_by_raw:
            rec["surfacePart"] = surface_by_raw[nm]
        if nm in organ_by_raw:
            rec["organPart"] = organ_by_raw[nm]
            for oid in organ_by_raw[nm]:
                rec.setdefault("organ", organ_recs[oid]["organ"])
        structures.append(rec)
    log(f"atlas structures: {len(structures)}; by system: {by_sys}")
    idx_json = {
        "source": "Z-Anatomy (Gauthier Kervyn et al., CC BY-SA 4.0; models BodyParts3D, CC BY-SA 2.1 Japan) "
                  "Startup.blend, plus TA2 (Terminologia Anatomica 2) names from the Z-Anatomy repository.",
        "coordinateSystem": "NPC local: metres, Y-up, feet y=0, face -Z, NPC left = +X. "
                            "The NPC surface mesh is '4: Muscular system' + posterior eyeballs + 28 teeth.",
        "counts": {"structures": len(structures), "systems": by_sys,
                   "npcSurfaceParts": len(part_recs), "organParts": len(organ_recs),
                   "surfaceTris": int(len(IDX)), "organTris": int(len(OF))},
        "structures": structures,
    }
    json.dump(idx_json, open(os.path.join(QUEST, "anatomy_index.json"), "w"), separators=(",", ":"))

    # ---------------- 6. copy to game/assets
    import shutil
    for fn in ("npc_anatomy_quest_full.glb", "npc_parts.json", "npc_organs.json",
               "npc_organ_tris.bin", "anatomy_index.json"):
        shutil.copyfile(os.path.join(QUEST, fn), os.path.join(ASSETS, fn))
    shutil.copyfile(os.path.join(WORK, "npc_part_tris.bin"), os.path.join(QUEST, "npc_part_tris.bin"))
    shutil.copyfile(os.path.join(WORK, "npc_part_tris.bin"), os.path.join(ASSETS, "npc_part_tris.bin"))
    stats = {
        "npc": {"parts": len(part_recs), "tris": int(len(IDX)), "ta2": sum(1 for r in part_recs if r["ta2"]),
                "components": int(ncomp), "meanVoteConfidence": round(float(np.mean(list(conf.values()))), 4)},
        "organs": {"parts": len(organ_recs), "tris": int(len(OF)), "verts": int(len(OV)),
                   "sourceTris": total_src, "groups": organ_stats, "missing": missing},
        "atlas": {"structures": len(structures), "bySystem": by_sys,
                  "ta2": sum(1 for r in structures if r["ta2"])},
        "glbKB": size // 1024,
    }
    json.dump(stats, open(os.path.join(WORK, "anatomy_build_stats.json"), "w"), indent=2)
    log("ANATOMY BUILD COMPLETE in %.0f s" % (time.time() - t0))
    log(json.dumps(stats)[:1200])


if __name__ == "__main__":
    main()
