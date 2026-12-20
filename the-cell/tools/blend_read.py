"""Minimal read-only Blender .blend parser (64/32-bit, little/big endian).

Reads the SDNA and gives raw access to structs / blocks without loading the
file into Blender (Blender runs out of RAM on the 300 MB Z-Anatomy file).
"""
import struct
import sys

BASE_SIZES = {
    'char': 1, 'uchar': 1, 'int8_t': 1, 'uint8_t': 1,
    'short': 2, 'ushort': 2, 'int16_t': 2, 'uint16_t': 2,
    'int': 4, 'uint': 4, 'int32_t': 4, 'uint32_t': 4, 'float': 4,
    'long': 4, 'ulong': 4,
    'int64_t': 8, 'uint64_t': 8, 'double': 8,
}


class Blend:
    def __init__(self, path):
        self.path = path
        self.f = open(path, 'rb')
        hdr = self.f.read(12)
        if hdr[:7] != b'BLENDER':
            raise ValueError('not a blend file')
        self.psize = 8 if hdr[7:8] == b'-' else 4
        self.endian = '<' if hdr[8:9] == b'v' else '>'
        self.version = int(hdr[9:12])
        self.blocks = []          # (code, len, old, sdna_nr, nr, data_off)
        self.by_old = {}          # old ptr -> first block tuple
        self.multi = {}           # old ptr -> list of blocks (old addresses can collide)
        self.f.seek(0, 2)
        self.size = self.f.tell()
        pos = 12
        self.f.seek(12)
        hl = 24 if self.psize == 8 else 20
        fmt = self.endian + ('4siQii' if self.psize == 8 else '4siiii')
        while pos < self.size:
            h = self.f.read(hl)
            if len(h) < hl:
                break
            code, ln, old, sdna, nr = struct.unpack(fmt, h)
            if code == b'ENDB':
                break
            off = pos + hl
            blk = (code, ln, old, sdna, nr, off)
            self.blocks.append(blk)
            if old:
                if old not in self.by_old:
                    self.by_old[old] = blk
                self.multi.setdefault(old, []).append(blk)
            pos = off + ln
            self.f.seek(pos)
        # DNA
        for code, ln, old, sdna, nr, off in self.blocks:
            if code == b'DNA1':
                self.f.seek(off)
                self._parse_dna(self.f.read(ln))
                break
        else:
            raise ValueError('no DNA1 block')
        self._off_cache = {}

    # ---- SDNA ----
    def _parse_dna(self, dna):
        e = self.endian
        assert dna[:8] == b'SDNANAME'
        p = 8
        n = struct.unpack_from(e + 'i', dna, p)[0]; p += 4
        names = []
        for _ in range(n):
            q = dna.index(b'\0', p)
            names.append(dna[p:q].decode('latin1'))
            p = q + 1
        p = (p + 3) & ~3
        assert dna[p:p + 4] == b'TYPE'
        p += 4
        n = struct.unpack_from(e + 'i', dna, p)[0]; p += 4
        types = []
        for _ in range(n):
            q = dna.index(b'\0', p)
            types.append(dna[p:q].decode('latin1'))
            p = q + 1
        p = (p + 3) & ~3
        assert dna[p:p + 4] == b'TLEN'
        p += 4
        # TLEN has no count field: one int16 length per type (in TYPE order)
        n = len(types)
        tlen = list(struct.unpack_from(e + '%dh' % n, dna, p)); p += 2 * n
        self.type_sizes = dict(zip(types, tlen))
        p = (p + 3) & ~3
        assert dna[p:p + 4] == b'STRC'
        p += 4
        n = struct.unpack_from(e + 'i', dna, p)[0]; p += 4
        self.structs = []
        for _ in range(n):
            ti, nf = struct.unpack_from(e + 'hh', dna, p); p += 4
            fields = []
            for _ in range(nf):
                ft, fn = struct.unpack_from(e + 'hh', dna, p); p += 4
                fields.append((types[ft], names[fn]))
            self.structs.append((types[ti], tlen[ti], fields))
        self.struct_by_name = {}
        self._tidx = {}
        self._fields_raw = {}
        for i, (name, _size, _fields) in enumerate(self.structs):
            self._tidx.setdefault(name, i)
        for name, size, fields in self.structs:
            self._fields_raw[name] = fields
        self._align_memo = {}

        def alignof(base, ptr):
            if ptr:
                return self.psize
            if base in ('char', 'uchar', 'int8_t', 'uint8_t'):
                return 1
            if base in BASE_SIZES:
                return min(BASE_SIZES[base], 8)
            return struct_align(base)

        def struct_align(sname):
            if sname in self._align_memo:
                return self._align_memo[sname]
            self._align_memo[sname] = 1  # cycle guard
            al = 1
            for ft, fn in self._fields_raw.get(sname, []):
                base, ptr, arr, nm = self._field_info(ft, fn)
                al = max(al, alignof(base, ptr))
            self._align_memo[sname] = al
            return al

        for name, size, fields in self.structs:
            off = 0
            fl = {}
            maxal = 1
            for ft, fn in fields:
                base, ptr, arr, fname = self._field_info(ft, fn)
                al = alignof(base, ptr)
                off = (off + al - 1) & ~(al - 1)
                sz = self._field_size(base, ptr, arr, tlen)
                fl[fname] = (off, base, ptr, arr)
                off += sz
                maxal = max(maxal, al)
            off = (off + maxal - 1) & ~(maxal - 1)
            assert off == size, (name, off, size)
            self.struct_by_name[name] = (size, fl)

    def _field_info(self, ft, fn):
        ptr = 0
        while ft.startswith('*'):
            ptr += 1
            ft = ft[1:]
        while fn.startswith('*'):
            ptr += 1
            fn = fn[1:]
        if fn.startswith('(') and '*' in fn:  # function pointer field e.g. '(*free)()'
            ptr += 1
            fn = fn.strip('()').lstrip('*')
        arr = []
        name = fn
        if '[' in fn:
            name, rest = fn.split('[', 1)
            for d in rest.rstrip(']').split(']['):
                arr.append(int(d))
        return ft, ptr, arr, name

    def _field_size(self, base, ptr, arr, tlen):
        if ptr:
            sz = self.psize
        elif base in self.type_sizes:
            sz = self.type_sizes[base]
        elif base in BASE_SIZES:
            sz = BASE_SIZES[base]
        else:
            sz = self.struct_by_name[base][0]
        for a in arr:
            sz *= a
        return sz

    def _type_index(self, tname):
        return self._tidx[tname]

    def struct_name(self, sdna):
        return self.structs[sdna][0]

    # ---- raw reads ----
    def read(self, off, n):
        self.f.seek(off)
        return self.f.read(n)

    def blk_data(self, blk):
        return self.read(blk[5], blk[1])

    def blk(self, old):
        return self.by_old.get(old)

    def find_block(self, old, sname=None):
        """Find block by old pointer; prefer the one with SDNA struct name sname."""
        blks = self.multi.get(old)
        if not blks:
            return None
        if sname:
            for b in blks:
                if self.struct_name(b[3]) == sname:
                    return b
        return blks[0]

    def struct_fields(self, sname):
        return self.struct_by_name[sname][1]

    def get(self, sname, data, field, idx=None):
        """Read field from raw bytes of struct sname. Returns python value / bytes."""
        off, base, ptr, arr = self.struct_fields(sname)[field]
        dims = ([1] if ptr and base == 'char' and arr == [] else []) + (arr if arr else [])
        if ptr:
            if base == 'char' and not arr:
                # pointer: read pointer value (not string)
                return struct.unpack_from(self.endian + ('Q' if self.psize == 8 else 'I'), data, off)[0]
            val = struct.unpack_from(self.endian + ('Q' if self.psize == 8 else 'I'), data, off)[0]
            return val
        if base in ('char', 'uchar', 'int8_t', 'uint8_t'):
            if arr:
                raw = data[off:off + lenv(arr)]
                return raw
            return struct.unpack_from(self.endian + 'B', data, off)[0]
        fmtc = {'short': 'h', 'ushort': 'H', 'int16_t': 'h', 'uint16_t': 'H',
                'int': 'i', 'uint': 'I', 'int32_t': 'i', 'uint32_t': 'I', 'float': 'f',
                'long': 'q' if self.psize == 8 else 'i', 'ulong': 'Q' if self.psize == 8 else 'I',
                'int64_t': 'q', 'uint64_t': 'Q', 'double': 'd'}[base]
        if kind(base) == 'struct':
            # nested struct (e.g. ID inside Object)
            return data[off:off + self.struct_by_name[base][0]]
        cnt = 1
        for a in arr:
            cnt *= a
        vals = struct.unpack_from(self.endian + fmtc * cnt, data, off)
        if idx is not None:
            return vals[idx]
        return vals if arr else vals[0]

    def cstr(self, raw):
        q = raw.find(b'\0')
        return raw[:q if q >= 0 else len(raw)].decode('latin1')


def lenv(a):
    n = 1
    for x in a:
        n *= x
    return n


def kind(base):
    return 'base' if base in BASE_SIZES else 'struct'


# convenience
def id_name(blend, sname, data):
    # ID is first field of most ID structs
    f = blend.struct_fields(sname)
    off_id = f['id'][0]
    idraw = data[off_id:off_id + blend.struct_by_name['ID'][0]]
    raw = blend.get('ID', idraw, 'name')
    return blend.cstr(raw)


def blocks_by_code(blend, code4):
    return [b for b in blend.blocks if b[0] == code4]


def resolve(blend, ptr):
    """Return (sname, block) for a pointer."""
    b = blend.by_old.get(ptr)
    if not b:
        return None, None
    return blend.struct_name(b[3]), b


if __name__ == '__main__':
    bl = Blend(sys.argv[1])
    from collections import Counter
    cnt = Counter(b[0] for b in bl.blocks)
    print('version', bl.version, 'psize', bl.psize, 'blocks', len(bl.blocks))
    print('top codes', [(k, v) for k, v in cnt.most_common(12)])
    for c in (b'OB\0\0', b'ME\0\0', b'AR\0\0', b'DA\0\0'):
        bs = blocks_by_code(bl, c)
        print(c, len(bs))
        if bs:
            s = bl.struct_name(bs[0][3])
            d = bl.blk_data(bs[0])
            print('  struct', s, 'name', id_name(bl, s, d)[:40])
            if c == b'ME\0\0':
                print('  fields', [k for k in bl.struct_fields(s) if not k.startswith('_')][:80])
            if c == b'OB\0\0':
                print('  fields', list(bl.struct_fields(s).keys())[:60])
