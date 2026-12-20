"""Minimal glTF 2.0 binary (.glb) writer used to export the optimised cell."""
import json
import struct
import numpy as np


class GLBWriter:
    def __init__(self, generator="Freebuff padded-cell pipeline"):
        self.generator = generator
        self.bin = bytearray()
        self.buffer_views = []
        self.accessors = []
        self.meshes = []
        self.materials = []
        self.textures = []
        self.images = []
        self.samplers = []
        self.nodes = []
        self.extensions_used = []
        self.scene_extras = None

    # -- binary helpers ---------------------------------------------------
    def _pad(self, align=4):
        while len(self.bin) % align:
            self.bin.append(0)

    def add_view(self, data, target=None):
        self._pad(4)
        offset = len(self.bin)
        self.bin.extend(data)
        view = {"buffer": 0, "byteOffset": offset, "byteLength": len(data)}
        if target is not None:
            view["target"] = target
        self.buffer_views.append(view)
        return len(self.buffer_views) - 1

    def add_accessor(self, array, ctype, atype, target, minmax=False, normalized=False):
        arr = np.ascontiguousarray(array)
        view = self.add_view(arr.tobytes(), target)
        acc = {"bufferView": view, "componentType": ctype, "count": int(arr.shape[0]), "type": atype}
        if normalized:
            acc["normalized"] = True
        if minmax:
            acc["min"] = [float(x) for x in arr.min(axis=0)]
            acc["max"] = [float(x) for x in arr.max(axis=0)]
        self.accessors.append(acc)
        return len(self.accessors) - 1

    # -- glTF objects -----------------------------------------------------
    def add_image(self, data, mime="image/png", name=None):
        view = self.add_view(data)
        img = {"bufferView": view, "mimeType": mime}
        if name:
            img["name"] = name
        self.images.append(img)
        return len(self.images) - 1

    def add_image_png(self, png_bytes, name=None):
        return self.add_image(png_bytes, "image/png", name)

    def add_sampler(self, mag=9729, minf=9987, wrap_s=10497, wrap_t=10497):
        self.samplers.append({"magFilter": mag, "minFilter": minf, "wrapS": wrap_s, "wrapT": wrap_t})
        return len(self.samplers) - 1

    def add_texture(self, image_index, sampler_index=None, name=None):
        tex = {"source": image_index}
        if sampler_index is not None:
            tex["sampler"] = sampler_index
        if name:
            tex["name"] = name
        self.textures.append(tex)
        return len(self.textures) - 1

    def add_material(self, mat):
        self.materials.append(mat)
        return len(self.materials) - 1

    def add_primitive(self, positions, normals, uvs, indices, material, extra_attrs=None):
        """positions (N,3) float32, normals (N,3) float32, uvs (N,2) float32 or None, indices (M,3)."""
        pos = np.asarray(positions, dtype=np.float32)
        nrm = np.asarray(normals, dtype=np.float32)
        idx = np.asarray(indices, dtype=np.uint32).reshape(-1)
        attrs = {
            "POSITION": self.add_accessor(pos, 5126, "VEC3", 34962, minmax=True),
            "NORMAL": self.add_accessor(nrm, 5126, "VEC3", 34962),
        }
        if uvs is not None:
            uv = np.asarray(uvs, dtype=np.float32)
            attrs["TEXCOORD_0"] = self.add_accessor(uv, 5126, "VEC2", 34962)
        if extra_attrs:
            attrs.update(extra_attrs)
        idx_acc = self.add_accessor(idx, 5125, "SCALAR", 34963)
        return {"attributes": attrs, "indices": idx_acc, "material": material, "mode": 4}

    def add_mesh(self, primitives, name=None):
        mesh = {"primitives": primitives}
        if name:
            mesh["name"] = name
        self.meshes.append(mesh)
        return len(self.meshes) - 1

    def add_node(self, node):
        self.nodes.append(node)
        return len(self.nodes) - 1

    def write(self, path, scene_nodes, scene_name="Scene"):
        self._pad(4)
        gltf = {
            "asset": {"version": "2.0", "generator": self.generator},
            "scene": 0,
            "scenes": [{"name": scene_name, "nodes": scene_nodes}],
            "nodes": self.nodes,
            "meshes": self.meshes,
            "materials": self.materials,
            "accessors": self.accessors,
            "bufferViews": self.buffer_views,
            "buffers": [{"byteLength": len(self.bin)}],
        }
        if self.textures:
            gltf["textures"] = self.textures
            gltf["images"] = self.images
        if self.samplers:
            gltf["samplers"] = self.samplers
        if self.extensions_used:
            gltf["extensionsUsed"] = sorted(set(self.extensions_used))
        if self.scene_extras is not None:
            gltf["scenes"][0]["extras"] = self.scene_extras
        json_bytes = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
        while len(json_bytes) % 4:
            json_bytes += b" "
        bin_bytes = bytes(self.bin)
        total = 12 + 8 + len(json_bytes) + 8 + len(bin_bytes)
        with open(path, "wb") as f:
            f.write(struct.pack("<III", 0x46546C67, 2, total))
            f.write(struct.pack("<II", len(json_bytes), 0x4E4F534A))
            f.write(json_bytes)
            f.write(struct.pack("<II", len(bin_bytes), 0x004E4942))
            f.write(bin_bytes)
        return total
