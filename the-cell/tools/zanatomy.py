"""Helpers to read Z-Anatomy Startup.blend (Blender 3.5) meshes without Blender.

Blender's .blend keeps only runtime address ("old pointer") keys; old addresses
collide between blocks in this file, so arrays are matched by SDNA struct name
and element count.
"""
import struct
import numpy as np
import blend_read as br


class ZBlend:
    def __init__(self, path):
        self.bl = br.Blend(path)
        bl = self.bl
        self.objs = {}          # old ptr -> dict(name, type, mesh, obmat)
        for o in br.blocks_by_code(bl, b'OB\x00\x00'):
            d = bl.blk_data(o)
            nm = br.id_name(bl, 'Object', d)[2:]
            otype = bl.get('Object', d, 'type')
            dptr = bl.get('Object', d, 'data')
            db = bl.find_block(dptr, 'Mesh') if dptr else None
            sb = bl.struct_name(db[3]) if db is not None else None
            mesh_ptr = dptr if sb == 'Mesh' else None
            obmat = np.array(bl.get('Object', d, 'obmat'), dtype=np.float32).reshape(4, 4).T
            self.objs[o[2]] = dict(name=nm, type=otype, sb=sb, mesh=mesh_ptr, obmat=obmat)
        self.colls = {}         # old ptr -> dict(name, objs[list], children[list])
        for c in bl.blocks:
            if bl.struct_name(c[3]) == 'Collection':
                d = bl.blk_data(c)
                nm = br.id_name(bl, 'Collection', d)[2:]
                self.colls[c[2]] = dict(name=nm,
                                        objs=self._list(c, d, 'Collection', 'gobject', 'CollectionObject', 'ob'),
                                        children=self._list(c, d, 'Collection', 'children', 'CollectionChild', 'collection'))
        self._mesh_cache = {}

    def _list(self, blk, d, sname, listfield, lbstruct, ptrfield):
        off = self.bl.struct_fields(sname)[listfield][0]
        fmt = '<QQ' if self.bl.psize == 8 else '<II'
        nxt = struct.unpack_from(fmt, d, off)[0]
        out = []
        while nxt:
            b = self.bl.find_block(nxt, lbstruct)
            if not b:
                break
            cd = self.bl.blk_data(b)
            o = self.bl.struct_fields(lbstruct)[ptrfield][0]
            p = struct.unpack_from('<Q' if self.bl.psize == 8 else '<I', cd, o)[0]
            out.append(p)
            o = self.bl.struct_fields(lbstruct)['next'][0]
            nxt = struct.unpack_from('<Q' if self.bl.psize == 8 else '<I', cd, o)[0]
        return out

    def find_coll(self, name):
        for p, c in self.colls.items():
            if c['name'] == name:
                return p, c
        return None, None

    def coll_objects(self, ptr, recursive=True):
        seen_c = set()
        out = []
        out_set = set()

        def rec(p):
            if p in seen_c or p not in self.colls:
                return
            seen_c.add(p)
            c = self.colls[p]
            for o in c['objs']:
                if o not in out_set and o in self.objs:
                    out_set.add(o)
                    out.append(o)
            if recursive:
                for ch in c['children']:
                    rec(ch)
        rec(ptr)
        return out

    def _pick_array(self, old, sname, count):
        """Pick the block of struct sname whose length best matches count elements."""
        cands = [b for b in self.bl.multi.get(old, []) if self.bl.struct_name(b[3]) == sname]
        if not cands:
            return None
        sz = self.bl.struct_by_name[sname][0]
        target = count * sz
        # prefer exact match (count or count+1 slots), else smallest >= target, else closest
        best = min(cands, key=lambda b: (0 if b[1] in (target, target + sz) else 1, abs(b[1] - target)))
        return best

    def read_mesh(self, mesh_ptr):
        """dict(verts Nx3 float32 local, loops L int32, poly_start P, poly_len P, poly_mat P)."""
        if mesh_ptr in self._mesh_cache:
            return self._mesh_cache[mesh_ptr]
        bl = self.bl
        mb = bl.find_block(mesh_ptr, 'Mesh')
        md = bl.blk_data(mb)
        nv = bl.get('Mesh', md, 'totvert')
        npoly = bl.get('Mesh', md, 'totpoly')
        nl = bl.get('Mesh', md, 'totloop')
        vp = bl.get('Mesh', md, 'mvert')
        lp = bl.get('Mesh', md, 'mloop')
        pp = bl.get('Mesh', md, 'mpoly')
        bad = []
        verts = np.zeros((nv, 3), np.float32)
        vb = self._pick_array(vp, 'MVert', nv) if (vp and nv) else None
        if vb is not None:
            sz = bl.struct_by_name['MVert'][0]
            raw = bl.blk_data(vb)
            n_have = len(raw) // sz
            if n_have < nv:
                bad.append(('mvert', nv, n_have))
            n_take = min(nv, n_have)
            arr = np.frombuffer(raw, dtype=np.float32, count=n_take * sz // 4).reshape(n_take, sz // 4)
            verts[:n_take] = arr[:, :3]
        elif nv:
            bad.append(('mvert_missing', nv, 0))
        loops = np.zeros(nl, np.int32)
        lb = self._pick_array(lp, 'MLoop', nl) if (lp and nl) else None
        if lb is not None:
            raw = bl.blk_data(lb)
            sz = bl.struct_by_name['MLoop'][0]
            n_have = len(raw) // sz
            if n_have < nl:
                bad.append(('mloop', nl, n_have))
            ov = bl.struct_fields('MLoop')['v'][0]
            dt = np.dtype({'names': ['v'], 'formats': ['<i4'], 'offsets': [ov], 'itemsize': sz})
            n_take = min(nl, n_have)
            loops[:n_take] = np.frombuffer(raw, dtype=dt, count=n_take)['v']
        elif nl:
            bad.append(('mloop_missing', nl, 0))
        ps = np.zeros(npoly, np.int32)
        pl = np.zeros(npoly, np.int32)
        pm = np.zeros(npoly, np.int32)
        pb = self._pick_array(pp, 'MPoly', npoly) if (pp and npoly) else None
        if pb is not None:
            raw = bl.blk_data(pb)
            sz = bl.struct_by_name['MPoly'][0]
            f = bl.struct_fields('MPoly')
            n_have = len(raw) // sz
            if n_have < npoly:
                bad.append(('mpoly', npoly, n_have))
            dt = np.dtype({'names': ['ls', 'tl', 'mat'], 'formats': ['<i4', '<i4', '<i4'],
                           'offsets': [f['loopstart'][0], f['totloop'][0], f['mat_nr'][0]], 'itemsize': sz})
            n_take = min(npoly, n_have)
            a = np.frombuffer(raw, dtype=dt, count=n_take)
            ps[:n_take] = a['ls']; pl[:n_take] = a['tl']; pm[:n_take] = a['mat']
        elif npoly:
            bad.append(('mpoly_missing', npoly, 0))
        if bad:
            print('MESH COUNT MISMATCH', mesh_ptr, bad, flush=True)
        res = dict(verts=verts, loops=loops, poly_start=ps, poly_len=pl, poly_mat=pm)
        self._mesh_cache[mesh_ptr] = res
        return res

    def tri_count(self, mesh_ptr):
        m = self.read_mesh(mesh_ptr)
        return int(np.maximum(m['poly_len'] - 2, 0).sum())
