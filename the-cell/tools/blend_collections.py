"""Print collection tree with object/mesh/poly counts from a .blend."""
import sys
sys.path.insert(0, 'tools')
import blend_read as br

bl = br.Blend(sys.argv[1])
s_ob = 'Object'

# object info by old pointer
obj_info = {}
ob_blocks = br.blocks_by_code(bl, b'OB\x00\x00')
for o in ob_blocks:
    d = bl.blk_data(o)
    nm = br.id_name(bl, s_ob, d)[2:]
    otype = bl.get(s_ob, d, 'type')
    dptr = bl.get(s_ob, d, 'data')
    polys = verts = 0
    sb, db = br.resolve(bl, dptr)
    if db is not None and sb == 'Mesh':
        dd = bl.blk_data(db)
        polys = bl.get('Mesh', dd, 'totpoly')
        verts = bl.get('Mesh', dd, 'totvert')
    obj_info[o[2]] = dict(name=nm, type=otype, sb=sb, polys=polys, verts=verts)

# collections
coll_blocks = [b for b in bl.blocks if bl.struct_name(b[3]) == 'Collection']
coll_info = {}
for c in coll_blocks:
    d = bl.blk_data(c)
    nm = br.id_name(bl, 'Collection', d)[2:]
    coll_info[c[2]] = dict(name=nm, blk=c, data=d)


def read_ptr(struct_data, sname, field='first'):
    off = bl.struct_fields(sname)[field][0]
    import struct as st
    return st.unpack_from('<Q' if bl.psize == 8 else '<I', struct_data, off)[0]


def listbase(data, off):
    import struct as st
    fmt = '<QQ' if bl.psize == 8 else '<II'
    return st.unpack_from(fmt, data, off)


def walk_obj(c):
    d = c['data']
    off = bl.struct_fields('Collection')['gobject'][0]
    nxt, last = listbase(d, off)
    n = 0
    polys = 0
    types = {}
    while nxt:
        b = bl.by_old.get(nxt)
        if not b:
            break
        cd = bl.blk_data(b)
        obp = read_ptr(cd, 'CollectionObject', 'ob')
        info = obj_info.get(obp)
        if info:
            n += 1
            polys += info['polys']
            types[info['sb']] = types.get(info['sb'], 0) + 1
        nxt = read_ptr(cd, 'CollectionObject', 'next')
    return n, polys, types


tree_lines = []
totals = {}
seen = set()


def walk(ptr, depth, parent):
    c = coll_info.get(ptr)
    if not c or ptr in seen:
        return
    seen.add(ptr)
    n, polys, types = walk_obj(c)
    kids = []
    off = bl.struct_fields('Collection')['children'][0]
    nxt, last = listbase(c['data'], off)
    while nxt:
        b = bl.by_old.get(nxt)
        if not b:
            break
        cd = bl.blk_data(b)
        cp = read_ptr(cd, 'CollectionChild', 'collection')
        kids.append(cp)
        nxt = read_ptr(cd, 'CollectionChild', 'next')
    sub_n = n
    sub_p = polys
    for k in kids:
        a, b = count_tree(k)
        sub_n += a
        sub_p += b
    tree_lines.append(f"{'  ' * depth}{c['name']}  [objs={n} polys={polys} types={types}] total=[objs={sub_n} polys={sub_p}]")
    for k in kids:
        walk(k, depth + 1, ptr)


def count_tree(ptr, stack=None):
    c = coll_info.get(ptr)
    if not c:
        return 0, 0
    seen2 = set()
    def rec(p):
        cc = coll_info.get(p)
        if not cc or p in seen2:
            return 0, 0
        seen2.add(p)
        n, polys, types = walk_obj(cc)
        off = bl.struct_fields('Collection')['children'][0]
        nxt, last = listbase(cc['data'], off)
        while nxt:
            b = bl.by_old.get(nxt)
            if not b:
                break
            cd = bl.blk_data(b)
            cp = read_ptr(cd, 'CollectionChild', 'collection')
            a, q = rec(cp)
            n += a
            polys += q
            nxt = read_ptr(cd, 'CollectionChild', 'next')
        return n, polys
    return rec(ptr)


# scene master collection
sc = br.blocks_by_code(bl, b'SC\x00\x00')[0]
sd = bl.blk_data(sc)
off = bl.struct_fields('Scene')['master_collection'][0]
import struct as st
mc = st.unpack_from('<Q' if bl.psize == 8 else '<I', sd, off)[0]
print('master collection ptr', mc, 'found', mc in coll_info)
walk(mc, 0, None)
# print top-level and depth<=3
print('total collections visited', len(seen))
for line in tree_lines:
    depth = (len(line) - len(line.lstrip(' '))) // 2
    if depth <= int(sys.argv[2] if len(sys.argv) > 2 else 2):
        print(line[:220])
