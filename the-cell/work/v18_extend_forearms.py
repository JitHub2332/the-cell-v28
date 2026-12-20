"""v18 skin, part 2: body-only skin + forearm sleeves down to the wrist bones.

The v17 body ended at raw y 0.922 (it was trimmed so the merged 'flipper' hand could cover
it). With the real school hands attached at the NPC hand bones (rest y 0.812) a 11 cm gap
showed between the arm stump and the hand. This script strips the v17 merged hands (same
as v18_strip_skin_hands.py) AND adds a tapered forearm sleeve from inside the existing
forearm down to the wrist bone, skinned 100 % to the forearm joint, UVs copied from the
nearest forearm skin vertex (the v17 base colour is painted in 3D rest space, so the
sleeve gets the exact same skin tone).

Inputs : work/out/v17_skin_final.npz, work/previews/skin_v17_basecolor.png
Output : work/out/npc_skin_v18.glb and game/assets/npc_skin_solid.glb
Run    : PYTHONPATH=/tmp/pylibs python3 -u work/v18_extend_forearms.py
"""
import os, sys
import numpy as np
from scipy.spatial import cKDTree

CELL = '/workspace/chats/49df1dafeb22a3c0c322fc66/the-cell'
OUT = CELL + '/work/out'
A = CELL + '/game/assets'

z = np.load(f'{OUT}/v17_skin_final.npz')
V = z['V'].astype(np.float64); F = z['F'].astype(np.int64)
N = z['N'].astype(np.float64); UV = z['UV'].astype(np.float64)
COL = z['COL'].astype(np.uint8); J = z['J'].astype(np.int64); W = z['W'].astype(np.float64)
is_body = z['is_body']
keep_f = is_body[F].all(1)
F = F[keep_f]
dom = J[np.arange(len(V)), np.argmax(W, axis=1)]

# ---------------------------------------------------------------- forearm sleeves
NSEG = 24
RINGS_Y = [1.035, 1.015, 0.995, 0.975, 0.950, 0.920, 0.890, 0.860, 0.835, 0.812]
RADII = {1.035: (0.0325, 0.042), 1.015: (0.033, 0.041), 0.995: (0.0335, 0.0385),
         0.975: (0.0325, 0.035), 0.950: (0.030, 0.031), 0.920: (0.0285, 0.0285),
         0.890: (0.027, 0.0265), 0.860: (0.0255, 0.0248), 0.835: (0.0242, 0.0232),
         0.812: (0.0232, 0.022)}
CAP = [0.008, 0.014, 0.018]                  # rounded wrist end below y 0.812 (radius factor sqrt(1-(d/0.020)^2))


def center(u):
    """quadratic Bezier centreline in (cx, cz) along u: 0 = top (y 1.025), 1 = wrist (y 0.812)."""
    b0 = np.array([0.2245, 0.008]); b1 = np.array([0.2585, 0.0253]); b2 = np.array([0.186, 0.0])
    return (1 - u) ** 2 * b0 + 2 * u * (1 - u) * b1 + u ** 2 * b2


def radii(y):
    ys = sorted(RADII.keys(), reverse=True)
    if y >= ys[0]: return RADII[ys[0]]
    if y <= ys[-1]: return RADII[ys[-1]]
    for a, b in zip(ys[:-1], ys[1:]):
        if b <= y <= a:
            t = (a - y) / (a - b)
            ra, rb = RADII[a], RADII[b]
            return (ra[0] + (rb[0] - ra[0]) * t, ra[1] + (rb[1] - ra[1]) * t)
    return RADII[ys[-1]]


def build_sleeve(sgn, joint, region):
    """sgn +1 = raw +X arm (joint 4, region 6); -1 = raw -X arm (joint 7, region 7)."""
    y_top, y_bot = RINGS_Y[0], RINGS_Y[-1]
    rings = []                                # list of (list of 3D points)
    thetas = np.linspace(0, 2 * np.pi, NSEG, endpoint=False)
    for y in RINGS_Y:
        u = (y_top - y) / (y_top - y_bot)
        c = center(u); rx, rz = radii(y)
        pts = []
        for th in thetas:
            pts.append([sgn * (c[0] + rx * np.cos(th)), y, c[1] + rz * np.sin(th)])
        rings.append(np.array(pts))
    # rounded wrist cap
    u_end = 1.0
    c_end = center(u_end); rx0, rz0 = radii(y_bot)
    for d in CAP:
        k = np.sqrt(max(0.0, 1.0 - (d / 0.020) ** 2))
        pts = []
        for th in thetas:
            pts.append([sgn * (c_end[0] + rx0 * k * np.cos(th)), y_bot - d, c_end[1] + rz0 * k * np.sin(th)])
        rings.append(np.array(pts))
    # bottom pole vertex
    pole = np.array([[sgn * c_end[0], y_bot - 0.020, c_end[1]]])
    rr = len(rings)
    SV = np.concatenate(rings + [pole], 0)
    faces = []
    for i in range(rr - 1):
        a0 = i * NSEG; b0 = (i + 1) * NSEG
        for k in range(NSEG):
            k2 = (k + 1) % NSEG
            faces.append([a0 + k, a0 + k2, b0 + k2])
            faces.append([a0 + k, b0 + k2, b0 + k])
    last = (rr - 1) * NSEG; pole_i = rr * NSEG
    for k in range(NSEG):
        k2 = (k + 1) % NSEG
        faces.append([last + k, last + k2, pole_i])
    SF = np.array(faces, np.int64)
    # outward winding check (signed volume about the sleeve centroid)
    cen = SV.mean(0)
    vol = np.einsum('ij,ij->i', SV[SF[:, 0]] - cen, np.cross(SV[SF[:, 1]] - cen, SV[SF[:, 2]] - cen)).sum() / 6
    if vol < 0: SF = SF[:, [0, 2, 1]].copy(); vol = -vol
    # UVs: nearest forearm skin vertex of the same arm (3D rest-space paint -> exact skin tone)
    m = is_body & (dom == joint) & (np.sign(V[:, 0]) == sgn) & (V[:, 1] > 0.90) & (V[:, 1] < 1.07)
    tree = cKDTree(V[m]); _, idx = tree.query(SV)
    SUV = UV[m][idx].copy()
    return SV, SF, SUV, vol


sleeves = []
for sgn, joint, region in ((+1, 4, 6), (-1, 7, 7)):
    SV, SF, SUV, vol = build_sleeve(sgn, joint, region)
    print('sleeve sgn %+d: verts %d tris %d vol %+.5f' % (sgn, len(SV), len(SF), vol))
    sleeves.append((SV, SF, SUV, joint, region))

used = np.unique(F)
remap = -np.ones(len(V), np.int64); remap[used] = np.arange(len(used))
F2 = remap[F].astype(np.int64)
V2, N2, UV2, COL2, J2, W2 = V[used], N[used], UV[used], COL[used], J[used], W[used].astype(np.float64)
print('v18 skin: body verts %d tris %d (dropped %d hand verts)' % (len(V2), len(F2), int((~is_body).sum())))

addV = [V2]; addN = [N2]; addUV = [UV2]; addCOL = [COL2]; addJ = [J2]; addW = [W2]; addF = [F2]
base = len(V2)
for SV, SF, SUV, joint, region in sleeves:
    # smooth normals from the sleeve's own faces
    fn = np.cross(SV[SF[:, 1]] - SV[SF[:, 0]], SV[SF[:, 2]] - SV[SF[:, 0]])
    vn = np.zeros_like(SV)
    for k in range(3): np.add.at(vn, SF[:, k], fn)
    l = np.linalg.norm(vn, axis=1, keepdims=True); l[l < 1e-12] = 1.0; vn /= l
    addV.append(SV); addN.append(vn); addUV.append(SUV)
    addCOL.append(np.tile(np.array([255, 255, 255, region], np.uint8), (len(SV), 1)))
    addJ.append(np.zeros((len(SV), 4), np.int64)); addJ[-1][:, 0] = joint
    addW.append(np.zeros((len(SV), 4), np.float64)); addW[-1][:, 0] = 1.0
    addF.append(SF + base)
    base += len(SV)

Vf = np.concatenate(addV, 0).astype(np.float32); Nf = np.concatenate(addN, 0).astype(np.float32)
UVf = np.concatenate(addUV, 0).astype(np.float32); COLf = np.concatenate(addCOL, 0).astype(np.uint8)
Jf = np.concatenate(addJ, 0).astype(np.uint16); Wf = np.concatenate(addW, 0).astype(np.float32)
Ff = np.concatenate(addF, 0).astype(np.uint32)
print('final: verts %d tris %d  bbox %s..%s' % (len(Vf), len(Ff), Vf.min(0).round(3), Vf.max(0).round(3)))

png_bytes = open(CELL + '/work/previews/skin_v17_basecolor.png', 'rb').read()
from pygltflib import (GLTF2, Scene, Node, Mesh, Primitive, Attributes, Accessor, BufferView, Material,
                       PbrMetallicRoughness, Texture, Image as GImage, Sampler, TextureInfo, Buffer, Asset)
blob = bytearray(); bvs = []; accs = []


def add(arr, ctype, atype, target=None, minmax=False, normalized=False):
    while len(blob) % 4:
        blob.append(0)
    off = len(blob); b = np.ascontiguousarray(arr).tobytes(); blob.extend(b)
    bvs.append(BufferView(buffer=0, byteOffset=off, byteLength=len(b), target=target))
    a = Accessor(bufferView=len(bvs) - 1, componentType=ctype, count=len(arr), type=atype)
    if normalized: a.normalized = True
    if minmax: a.min = arr.min(0).tolist(); a.max = arr.max(0).tolist()
    accs.append(a); return len(accs) - 1


Aidx = Attributes(
    POSITION=add(Vf, 5126, 'VEC3', 34962, True),
    NORMAL=add(Nf, 5126, 'VEC3', 34962),
    TEXCOORD_0=add(UVf, 5126, 'VEC2', 34962),
    COLOR_0=add(COLf, 5121, 'VEC4', 34962, normalized=True),
    JOINTS_0=add(Jf, 5123, 'VEC4', 34962),
    WEIGHTS_0=add(Wf, 5126, 'VEC4', 34962),
)
ind = add(Ff.reshape(-1), 5125, 'SCALAR', 34963)
while len(blob) % 4:
    blob.append(0)
img_off = len(blob); blob.extend(png_bytes)
bvs.append(BufferView(buffer=0, byteOffset=img_off, byteLength=len(png_bytes)))
g = GLTF2(asset=Asset(version='2.0', generator='the-cell skin v18 (body + forearm sleeves; school hands attached at runtime)'),
          scene=0, scenes=[Scene(nodes=[0])],
          nodes=[Node(name='NPC_Skin', mesh=0)],
          meshes=[Mesh(name='NPC_Skin', primitives=[Primitive(attributes=Aidx, indices=ind, mode=4, material=0)])],
          materials=[Material(name='NPC_Skin_Solid',
                              pbrMetallicRoughness=PbrMetallicRoughness(baseColorFactor=[1, 1, 1, 1],
                                                                         baseColorTexture=TextureInfo(index=0),
                                                                         metallicFactor=0.0, roughnessFactor=0.72),
                              doubleSided=True)],
          textures=[Texture(source=0, sampler=0)],
          images=[GImage(bufferView=len(bvs) - 1, mimeType='image/png', name='npc_skin_basecolor')],
          samplers=[Sampler(magFilter=9729, minFilter=9987, wrapS=33071, wrapT=33071)],
          accessors=accs, bufferViews=bvs, buffers=[Buffer(byteLength=len(blob))])
g.set_binary_blob(bytes(blob))
for dest in (f'{OUT}/npc_skin_v18.glb', f'{A}/npc_skin_solid.glb'):
    g.save_binary(dest)
    print('wrote', dest, os.path.getsize(dest))
