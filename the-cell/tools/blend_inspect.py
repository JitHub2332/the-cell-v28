"""Dump object / mesh / armature summary of a .blend (run inside Blender)."""
import bpy
import sys

print("=== BLEND INSPECT ===", bpy.data.filepath, flush=True)
types = {}
tris_total = 0
verts_total = 0
meshes = []
for o in bpy.data.objects:
    types[o.type] = types.get(o.type, 0) + 1
    if o.type == "MESH" and o.data:
        me = o.data
        me.calc_loop_triangles()
        n = len(me.loop_triangles)
        tris_total += n
        verts_total += len(me.vertices)
        meshes.append((n, o.name, len(me.vertices), len(me.materials), [c.name for c in o.users_collection][:2]))
print("object types:", types, flush=True)
print("total tris:", tris_total, "total verts:", verts_total, "meshes:", len(meshes), flush=True)
print("materials:", len(bpy.data.materials), "images:", len(bpy.data.images), "armatures:", len(bpy.data.armatures),
      "actions:", len(bpy.data.actions), "texts:", len(bpy.data.texts), flush=True)
meshes.sort(reverse=True)
print("--- top 30 meshes by tris ---", flush=True)
for m in meshes[:30]:
    print(f"  tris={m[0]:8d} verts={m[2]:8d} mats={m[3]} name={m[1]!r} colls={m[4]}", flush=True)
print("--- collections ---", flush=True)
for c in bpy.data.collections:
    print("  COLL", repr(c.name), "objs", len(c.objects), "children", len(c.children), flush=True)
print("--- armatures ---", flush=True)
for a in bpy.data.armatures:
    print("  ARM", repr(a.name), "bones", len(a.bones), [b.name for b in a.bones][:12], flush=True)
print("--- keywords in object names ---", flush=True)
kw = ("body", "skin", "male", "human", "muscle", "skeleton", "skelet", "integument", "man", "figure", "corps", "silhouette")
hits = [o.name for o in bpy.data.objects if any(k in o.name.lower() for k in kw)]
print(len(hits), hits[:80], flush=True)
print("=== END ===", flush=True)
