"""v15 item 2 packaging: sync game files + assets to the handoff / download sites, refresh the
asset manifest + fetch-assets.sh, rebuild the two v15 zips, and copy them to the download site."""
import hashlib, json, os, shutil, zipfile

ROOT = '/workspace/chats/49df1dafeb22a3c0c322fc66/'
CELL = ROOT + 'the-cell/'
GAME = CELL + 'game/'
HO = ROOT + 'the-cell-ai-handoff/'
PUB = ROOT + 'the-cell-dopamine-download/public/'

def cp(src, dst):
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    shutil.copy2(src, dst)

# 1. code, bundle, docs
for f in ('src/main.js', 'src/npcActor.js', 'dist/bundle.js'):
    cp(GAME + f, HO + 'game/' + f); cp(GAME + f, PUB + f)
cp(GAME + 'README.md', HO + 'game/README.md'); cp(GAME + 'README.md', PUB + 'README.md')
cp(CELL + 'README.md', HO + 'README.md')
cp(HO + 'AI-HANDOFF.md', PUB + 'DROP-README.md')
# work scripts that built v15 item 2
for f in ('inner_common.py', 'outer_scan.py', 'clamp_inner.py', 'patch_inner.py', 'pose_check.py'):
    cp(CELL + 'work/' + f, HO + 'work/' + f)
# 2. assets -> public site (handoff fetches them with fetch-assets.sh)
A = PUB + 'assets/'
for f in ('npc_anatomy_quest_full.glb', 'npc_organs_v4.glb', 'npc_organs.json'):
    cp(GAME + 'assets/' + f, A + f)

def sha(p):
    h = hashlib.sha256()
    with open(p, 'rb') as fh:
        for b in iter(lambda: fh.read(1 << 20), b''): h.update(b)
    return h.hexdigest()

# 3. manifest + fetch script
old = json.load(open(HO + 'assets-manifest.json'))
names = [x['name'] for x in old['files']]
if 'npc_organs_v4.glb' not in names:
    names.insert(names.index('npc_organs_v3.glb') + 1, 'npc_organs_v4.glb')
files = []
for n in names:
    p = A + n
    if not os.path.exists(p): print('MISSING in public/assets:', n); continue
    files.append({'name': n, 'size': os.path.getsize(p), 'sha256': sha(p)})
json.dump({'base': old['base'], 'files': files}, open(HO + 'assets-manifest.json', 'w'), indent=1)
total = sum(x['size'] for x in files)
sh = ['#!/usr/bin/env bash', '# Downloads game/assets/ (%d files, %d MB) from the play site and checks sha256.' % (len(files), round(total / 1e6)),
      'set -euo pipefail', 'BASE=' + old['base'], 'DIR="$(cd "$(dirname "$0")" && pwd)/game/assets"', 'mkdir -p "$DIR"', 'files=(']
sh += ['  "%s"' % x['name'] for x in files] + [')', 'hashes=('] + ['  "%s"' % x['sha256'] for x in files] + [')']
sh += open(HO + 'fetch-assets.sh').read().split('for i in "${!files[@]}"')[1].join(['for i in "${!files[@]}"', '']).splitlines()[0:0]
tail = '''for i in "${!files[@]}"; do
  f="${files[$i]}"; want="${hashes[$i]}"; out="$DIR/$f"
  if [ -f "$out" ] && [ "$(sha256sum "$out" | cut -d" " -f1)" = "$want" ]; then echo "ok   $f (already there)"; continue; fi
  echo "get  $f"
  curl -fsSL "$BASE$f" -o "$out.tmp"
  got="$(sha256sum "$out.tmp" | cut -d" " -f1)"
  if [ "$got" != "$want" ]; then echo "BAD SHA256 $f"; rm -f "$out.tmp"; exit 1; fi
  mv "$out.tmp" "$out"
  echo "ok   $f"
done
echo "All ${#files[@]} assets ready in $DIR"
'''
open(HO + 'fetch-assets.sh', 'w').write('\n'.join(sh) + '\n' + tail)
os.chmod(HO + 'fetch-assets.sh', 0o755)
print('manifest: %d files, %.1f MB' % (len(files), total / 1e6))
for x in files:
    if x['name'] in ('npc_anatomy_quest_full.glb', 'npc_organs.json', 'npc_organs_v4.glb', 'npc_organs_v3.glb'):
        print('  ', x['name'], x['size'], x['sha256'][:16])

# 4. zips
def add(zf, path, arc):
    zf.write(path, arc, compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)

z_ho = HO + 'TheCell-v15-AI-HANDOFF.zip'
with zipfile.ZipFile(z_ho, 'w') as zf:
    for dp, dn, fn in os.walk(HO):
        dn[:] = sorted(d for d in dn if d != '__pycache__')
        for f in sorted(fn):
            if f.endswith('.zip'): continue
            p = os.path.join(dp, f); add(zf, p, os.path.relpath(p, HO))

z_p = HO + 'TheCell-v15-patch.zip'
with zipfile.ZipFile(z_p, 'w') as zf:
    add(zf, CELL + 'README.md', 'README.md')
    for f in ('README.md', 'index.html', 'package.json', 'package-lock.json', 'server.mjs'):
        add(zf, GAME + f, 'game/' + f)
    add(zf, GAME + 'dist/bundle.js', 'game/dist/bundle.js')
    for sub in ('src', 'vendor'):
        for dp, dn, fn in os.walk(GAME + sub):
            dn[:] = sorted(dn)
            for f in sorted(fn):
                p = os.path.join(dp, f); add(zf, p, os.path.relpath(p, GAME))
    for sub in ('xray-legacy',):
        for dp, dn, fn in os.walk(CELL + sub):
            for f in sorted(fn):
                p = os.path.join(dp, f); add(zf, p, os.path.relpath(p, CELL))
    for f in sorted(os.listdir(CELL + 'work')):
        if f.endswith('.py'): add(zf, CELL + 'work/' + f, 'work/' + f)

for z in (z_ho, z_p):
    cp(z, PUB + os.path.basename(z))
    n = len(zipfile.ZipFile(z).namelist())
    print('%s: %d entries, %.2f MB (%d B)' % (os.path.basename(z), n, os.path.getsize(z) / 1e6, os.path.getsize(z)))
