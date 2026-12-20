"""List objects / meshes / armatures from a .blend using tools/blend_read.py."""
import sys
from collections import Counter
import blend_read as br

bl = br.Blend(sys.argv[1])
print('version', bl.version, 'blocks', len(bl.blocks), flush=True)
cnt = Counter(b[0] for b in bl.blocks)
print('codes', cnt.most_common(10), flush=True)

objs = br.blocks_by_code(bl, b'OB\x00\x00')
print('objects:', len(objs))
s_ob = bl.struct_name(objs[0][3])
print('Object fields:', list(bl.struct_fields(s_ob).keys()))
print('Object type field idx:', bl.get(s_ob, bl.blk_data(objs[0]), 'type'))
me_blocks = br.blocks_by_code(bl, b'ME\x00\x00')
print('mesh blocks:', len(me_blocks))
print('Mesh fields:', list(bl.struct_fields('Mesh').keys()))
ar = br.blocks_by_code(bl, b'AR\x00\x00')
print('armature blocks:', len(ar), [list(bl.struct_fields(bl.struct_name(a[3])).keys())[:12] for a in ar[:1]])
# collect
rows = []
colls = []
for o in objs:
    d = bl.blk_data(o)
    name = br.id_name(bl, s_ob, d)
    otype = bl.get(s_ob, d, 'type')
    dptr = bl.get(s_ob, d, 'data')
    sb, db = br.resolve(bl, dptr)
    r = dict(name=name, type=otype, data=sb, ptr=dptr, tris=None, verts=0)
    if db is not None and sb == 'Mesh':
        dd = bl.blk_data(db)
        r['verts'] = bl.get('Mesh', dd, 'totvert')
        r['polys'] = bl.get('Mesh', dd, 'totpoly')
        r['loops'] = bl.get('Mesh', dd, 'totloop')
    rows.append(r)
tc = Counter((r['data'], r['type']) for r in rows)
print('by data-block struct/type:', tc)
meshes = [r for r in rows if r['data'] == 'Mesh']
meshes.sort(key=lambda r: -(r['polys'] or 0))
tot_v = sum(r['verts'] for r in meshes)
tot_p = sum(r.get('polys') or 0 for r in meshes)
print('meshes:', len(meshes), 'total verts', tot_v, 'total polys', tot_p, flush=True)
print('--- top 25 by polys ---')
for r in meshes[:25]:
    print(f"  polys={r.get('polys'):7d} verts={r['verts']:7d} name={r['name']!r}")
print('--- all object names (first 120) ---')
print([r['name'] for r in rows[:120]])
print('--- non-mesh ---')
for r in rows:
    if r['data'] != 'Mesh':
        print(' ', r['type'], r['data'], repr(r['name'])[:80])
print('--- keyword hits ---')
kw = ('body', 'skin', 'male', 'human', 'muscle', 'skeleton', 'skelet', 'integument', 'man', 'figure', 'corps', 'silhouette', 'surface', 'outer', 'whole', 'full')
hits = [r['name'] for r in rows if any(k in r['name'].lower() for k in kw)]
print(len(hits), hits[:100])
