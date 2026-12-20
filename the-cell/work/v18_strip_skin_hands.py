"""v18 skin: strip the v17 merged 'flipper' hands from NPC_Skin and write the body-only GLB.

v17 merged the school hand mesh onto the forearm (y 0.80..0.985) instead of at the wrist,
so it read as a giant flat hand lying along the forearm. v18 removes those triangles and
attaches the real school hand.glb to the NPC hand bones at runtime (src/npcHands.js).

Inputs : work/out/v17_skin_final.npz (final atlas mesh + is_body / is_handL / is_handR masks)
         work/previews/skin_v17_basecolor.png (final 2048 base colour)
Output : work/out/npc_skin_v18.glb and game/assets/npc_skin_solid.glb
Run    : PYTHONPATH=/tmp/pylibs python3 -u work/v18_strip_skin_hands.py
"""
import os, sys
import numpy as np

CELL = '/workspace/chats/49df1dafeb22a3c0c322fc66/the-cell'
OUT = CELL + '/work/out'
A = CELL + '/game/assets'

z = np.load(f'{OUT}/v17_skin_final.npz')
V = z['V'].astype(np.float32); F = z['F'].astype(np.int64)
N = z['N'].astype(np.float32); UV = z['UV'].astype(np.float32)
COL = z['COL'].astype(np.uint8); J = z['J'].astype(np.uint16); W = z['W'].astype(np.float32)
is_body = z['is_body']
keep_f = is_body[F].all(1)
F2 = F[keep_f]
used = np.unique(F2)
remap = -np.ones(len(V), np.int64); remap[used] = np.arange(len(used))
F3 = remap[F2].astype(np.uint32)
V3, N3, UV3, COL3, J3, W3 = V[used], N[used], UV[used], COL[used], J[used], W[used]
print('v18 skin: verts %d -> %d ; tris %d -> %d (dropped %d hand verts, %d hand tris)' % (
    len(V), len(V3), len(F), len(F3), int((~is_body).sum()), int((~keep_f).sum())))
print('bbox', V3.min(0).round(3), V3.max(0).round(3))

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
    if normalized:
        a.normalized = True
    if minmax:
        a.min = arr.min(0).tolist(); a.max = arr.max(0).tolist()
    accs.append(a); return len(accs) - 1


Aidx = Attributes(
    POSITION=add(V3, 5126, 'VEC3', 34962, True),
    NORMAL=add(N3, 5126, 'VEC3', 34962),
    TEXCOORD_0=add(UV3, 5126, 'VEC2', 34962),
    COLOR_0=add(COL3, 5121, 'VEC4', 34962, normalized=True),
    JOINTS_0=add(J3.astype(np.uint16), 5123, 'VEC4', 34962),
    WEIGHTS_0=add(W3.astype(np.float32), 5126, 'VEC4', 34962),
)
ind = add(F3.reshape(-1).astype(np.uint32), 5125, 'SCALAR', 34963)
while len(blob) % 4:
    blob.append(0)
img_off = len(blob); blob.extend(png_bytes)
bvs.append(BufferView(buffer=0, byteOffset=img_off, byteLength=len(png_bytes)))
img_idx = len(bvs) - 1
g = GLTF2(asset=Asset(version='2.0', generator='the-cell skin v18 (body only; school hands attached at runtime)'),
          scene=0, scenes=[Scene(nodes=[0])],
          nodes=[Node(name='NPC_Skin', mesh=0)],
          meshes=[Mesh(name='NPC_Skin', primitives=[Primitive(attributes=Aidx, indices=ind, mode=4, material=0)])],
          materials=[Material(name='NPC_Skin_Solid',
                              pbrMetallicRoughness=PbrMetallicRoughness(baseColorFactor=[1, 1, 1, 1],
                                                                         baseColorTexture=TextureInfo(index=0),
                                                                         metallicFactor=0.0, roughnessFactor=0.72),
                              doubleSided=True)],
          textures=[Texture(source=0, sampler=0)],
          images=[GImage(bufferView=img_idx, mimeType='image/png', name='npc_skin_basecolor')],
          samplers=[Sampler(magFilter=9729, minFilter=9987, wrapS=33071, wrapT=33071)],
          accessors=accs, bufferViews=bvs, buffers=[Buffer(byteLength=len(blob))])
g.set_binary_blob(bytes(blob))
for dest in (f'{OUT}/npc_skin_v18.glb', f'{A}/npc_skin_solid.glb'):
    g.save_binary(dest)
    print('wrote', dest, os.path.getsize(dest))
