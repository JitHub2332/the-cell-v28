"""v16 packaging: docs (v16 notes), sync game/src + bundle + assets to the handoff and
download sites, refresh assets-manifest.json + fetch-assets.sh, rebuild the two v16 zips,
copy them to the download site and update worker.js."""
import hashlib, json, os, shutil, zipfile

ROOT = '/workspace/chats/49df1dafeb22a3c0c322fc66/'
CELL = ROOT + 'the-cell/'
GAME = CELL + 'game/'
HO = ROOT + 'the-cell-ai-handoff/'
PUB = ROOT + 'the-cell-dopamine-download/public/'
DLS = ROOT + 'the-cell-dopamine-download/'

def cp(src, dst):
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    shutil.copy2(src, dst)

# ------------------------------------------------------------------ docs text
MD16 = """### v16 — clean body, real hands, tracking eyes, hair texture, sweat when a weapon is near (2026-12-19) — the newest change

- **Skin rebuild** (`work/v16_body.py`, `work/v16_assemble.py`, `work/build_skin_v16_paint.py`,
  `work/v16_hand_rebuild.py`): torso / back / arms / thighs come from the wrapped shell (closed
  with x-ray parity + 15 mm closing; the closed chest air bubble is dropped); hips and legs below
  are the procedural pelvis block + capsule legs, blended under the skin; the head is the v15
  skin with its 74 flipped-winding faces fixed (no face holes); the neck is thinner (r 0.0495 →
  0.0555) and the head sits 1.2 cm lower and 1.8 cm forward; hair has a strand-flow texture and a
  wispy hairline; the eyes are painted sclera only (the irises are runtime discs).
- **Hands = the school `hand.glb`**: both hands are the full 12,728-tri watertight school hand
  (same rest pose as before, finger fan narrowed 36 %), smooth outward normals, a uniform clean
  skin UV block, 100 % `LowerArm` weight (the mesh spans the rig's elbow→wrist segment). The
  earlier import had been decimated with `fast_simplification` (agg=7) into ~1,900 open boundary
  edges per hand and inverted winding, which caused see-through / confetti hands in the live
  render — `work/v16_hand_rebuild.py` replaces the hand zone with the closed source hands.
- **Inner layers follow the new skin** (`work/v16_inner.py`, `work/v16_poke_fix.py`): muscles,
  organs + skeleton and fascia were warped with the head shift, re-clamped under the new skin,
  re-weighted from the new skin surface; old long-hand inner parts (hand zone) are collapsed to
  a hidden blob inside the palm; muscle / organ / fascia vertices that escaped in raised-arm
  poses are pushed inward (3 test poses, rest + 3.4k / 894 / 109 outside verts before, see the
  log in `work/v16_poke_fix.py`). Assets: `assets/npc_anatomy_quest_full.glb`,
  `assets/npc_organs_v5.glb` (replaces `npc_organs_v4.glb`), `assets/npc_organs.json`.
- **Tracking eyes** (`game/src/npcGaze.js`, new): two iris discs on the sclera, skinned by the head
  bone. They look at the viewer camera every frame and glance for 1.7 s at the knife / hammer
  hand when the held weapon changes.
- **Sweat** (`game/src/skinFx.js`, uniform `uSweat`): beads + wet sheen on forehead / face, neck,
  upper chest and upper back. It rises 0.42 / s while a knife or hammer hand is within 1.55 m of
  the NPC and falls 0.16 / s when the weapon moves away.
- **Test API:** `__game.gaze()` → `{bound, yaw, pitch, glanceT, glancing, eyes[2]}`, `__game.sweat()`
  → `{level, weaponNear, glanceT, zone}`, `__game.glance(seconds)`.
- **Checked** (desktop headless Chromium, preview build): build OK; skin 79,090 tris / 43,502
  verts; `__game.inner().allShareSkeleton` true; hands attached in stance / guard; knife switch →
  `glanceT 1.6`, `glancing true`, yaw / pitch turn toward the weapon hand; weapon near → sweat
  0 → 1 in 3 s, far → 0.44 after 3.5 s; 0 console errors (only the favicon 404).
  **Not checked:** Quest 3S hardware, VR controllers, device frame rate.

"""

HO16 = """## What is new in v16 (2026-12-19)

- **Skin** rebuilt clean: wrapped torso / arms / thighs + procedural hips and legs, closed chest
  bubble removed, head from v15 with 74 flipped faces fixed (no face holes), thinner neck, head
  1.2 cm lower & 1.8 cm forward, hair strand texture + wispy hairline, sclera-only eye paint
  (irises are runtime discs). See `work/v16_body.py`, `work/v16_assemble.py`,
  `work/build_skin_v16_paint.py`, `work/skin_diag_v16.py`.
- **Hands** are now the full watertight school `hand.glb` hands (12,728 tris each, finger fan
  narrowed 36 %, clean skin UV block, 100 % `LowerArm`). `fast_simplification` (agg=7) had
  cracked the first import into ~1,900 boundary edges per hand — `work/v16_hand_rebuild.py`
  rebuilds the skin GLB from the current asset + the closed source hands (it keeps the body,
  head, feet and atlas; do not decimate the hand with agg=7 again).
- **Inner layers**: `work/v16_inner.py` warps, re-clamps and re-weights muscles / organs / fascia
  on the new skin (writes `npc_anatomy_quest_full.glb`, `npc_organs_v5.glb` — **not v4 any more**,
  and `npc_organs.json`); `work/v16_poke_fix.py` collapses the old hand-zone inner verts to a
  hidden blob in the palm and pushes armpit / shoulder verts inward with a 3-pose LBS test
  (`pose_check.py` helpers + a rest pose, 5 / 2 / 2 rounds).
- **Gaze** (`src/npcGaze.js`, new module): `NpcGaze` adds two iris discs (canvas texture) skinned
  by the head bone, looks at the viewer camera, and glances for 1.7 s at the knife / hammer hand
  on weapon change. `main.js`: `gaze = new NpcGaze(actor)`, `updateV16(dt)` (called from the loop
  and `__game.advance`), `__game.gaze()`, `__game.sweat()`, `__game.glance(sec)`.
- **Sweat** (`src/skinFx.js`, new uniform `uSweat`, cache key `cell-skinfx-v16-sweat`): shader
  beads + wet sheen on head / neck / upper chest / back; `updateV16` raises it 0.42 / s while a
  knife or hammer hand is within 1.55 m of the NPC (pelvis + 0.30 m) and lets it fall 0.16 / s.
  `skinFx.summary()` now reports `sweat`.
- **Measured** (desktop headless Chromium, preview build): skin 79,090 tris / 43,502 verts;
  inner allShareSkeleton true; knife switch → glanceT 1.6, glancing true, head yaw 0.03 → −0.27,
  pitch −0.43; sweat 0 → 0.042 (0.1 s) → 1.0 (3 s near), far 2.5 m → 0.44 after 3.5 s, weaponNear
  false; 0 console errors (only the favicon 404). Pose-fix log: muscles outside rest 81 → 131,
  pose1 871 → 366; organs pose1 894 → 353; fascia pose1 109 → 74 (hand zone excluded).
  **Not tested:** Quest 3S hardware, VR controllers, performance on device.
- **Still open (not started):** v15 item 3 (procedural gibbing of head / body / limbs),
  item 4 (combat SFX), item 5 (slam & NPC pickup rework), item 6 (layered tear / chip / beating,
  gorier sounds, face swelling, chunks pulled out); v14: shorts model, knife / hammer physics +
  weight, `NPC_Body` ±x chest raycast miss.

"""

# the-cell/README.md
p = CELL + 'README.md'; s = open(p).read()
if '### v16 — clean body' not in s:
    anchor = '### v15 — item 2:'
    assert s.count(anchor) == 1
    s = s.replace(anchor, MD16.replace('### ', '### ', 1) + anchor, 1)
    s = s.replace('State of this drop: **v15 item 2**', 'State of this drop: **v16** (clean body & head, watertight school hands, tracking eyes, hair texture, sweat when a weapon is near) on top of **v15 item 2**', 1)
    s = s.replace('Main game file version 15, preview build.', 'Main game file version 16, preview build.', 1)
    open(p, 'w').write(s)

# game/README.md
p = GAME + 'README.md'; s = open(p).read()
if '## v16 — clean body' not in s:
    anchor = '## v15 — item 2:'
    assert s.count(anchor) == 1
    s = s.replace(anchor, MD16.replace('### v16', '## v16', 1) + anchor, 1)
    open(p, 'w').write(s)

# AI-HANDOFF.md
p = HO + 'AI-HANDOFF.md'; s = open(p).read()
if '## What is new in v16' not in s:
    s = s.replace('# THE CELL — AI handoff (v15 item 2: living inner layers under the skin; item 1 X-ray removed + left Y reset; on top of v14 grips/locomotion, v13 weapon pick-up, v12 skin, v11 behaviour)',
                  '# THE CELL — AI handoff (v16: clean body, watertight school hands, tracking eyes, hair texture, sweat; on top of v15 item 2 inner layers, v15 item 1 X-ray removed + left Y reset, v14 grips/locomotion, v13 weapon pick-up, v12 skin, v11 behaviour)', 1)
    anchor = '## What is new in v15 item 2 (2026-12-19)'
    assert s.count(anchor) == 1
    s = s.replace(anchor, HO16 + anchor, 1)
    s = s.replace("- `__game.snapshot()` (has `hitLog`), `__game.bruises()`, `__game.stabRay(...)`.",
                  "- `__game.gaze()`, `__game.sweat()`, `__game.glance(seconds)` (v16).\n- `__game.snapshot()` (has `hitLog`), `__game.bruises()`, `__game.stabRay(...)`.", 1)
    s = s.replace("- NOT tested: real Quest 3S controllers / haptics / VO.",
                  "- v16: knife switch -> `glanceT 1.6`, `glancing true`; weapon near -> sweat `level` 0 -> 1 in 3 s,\n  far -> 0.44 after 3.5 s, `weaponNear false`; skin 79,090 tris; 0 console errors.\n- NOT tested: real Quest 3S controllers / haptics / VO.", 1)
    open(p, 'w').write(s)

# ------------------------------------------------------------------ sync game files
for f in ('README.md', 'index.html', 'package.json', 'package-lock.json', 'server.mjs'):
    cp(GAME + f, HO + 'game/' + f); cp(GAME + f, PUB + f)
for sub in ('src', 'vendor', 'dist'):
    for dp, dn, fn in os.walk(GAME + sub):
        dn[:] = sorted(dn)
        for f in sorted(fn):
            src = os.path.join(dp, f); rel = os.path.relpath(src, GAME)
            if sub == 'vendor' and not os.path.exists(os.path.join(PUB, rel)):
                cp(src, PUB + rel)
            else:
                cp(src, PUB + rel)
            if sub != 'dist' or f == 'bundle.js':
                cp(src, HO + 'game/' + rel)
cp(GAME + 'index.html', HO + 'game/index.html')
cp(GAME + 'README.md', PUB + 'README.md')
cp(CELL + 'README.md', HO + 'README.md')
cp(HO + 'AI-HANDOFF.md', PUB + 'DROP-README.md')
for f in sorted(os.listdir(CELL + 'work')):
    if f.endswith('.py'):
        cp(CELL + 'work/' + f, HO + 'work/' + f)
for dp, dn, fn in os.walk(CELL + 'xray-legacy'):
    for f in sorted(fn):
        cp(os.path.join(dp, f), HO + 'xray-legacy/' + f)

# ------------------------------------------------------------------ assets
A = PUB + 'assets/'
for f in ('npc_skin_solid.glb', 'npc_anatomy_quest_full.glb', 'npc_organs_v5.glb', 'npc_organs.json'):
    cp(GAME + 'assets/' + f, A + f)

def sha(pth):
    h = hashlib.sha256()
    with open(pth, 'rb') as fh:
        for b in iter(lambda: fh.read(1 << 20), b''): h.update(b)
    return h.hexdigest()

old = json.load(open(HO + 'assets-manifest.json'))
names = [x['name'] for x in old['files']]
if 'npc_organs_v5.glb' not in names:
    names.insert(names.index('npc_organs_v4.glb') + 1, 'npc_organs_v5.glb')
files = []
for n in names:
    pth = A + n
    if not os.path.exists(pth): print('MISSING in public/assets:', n); continue
    files.append({'name': n, 'size': os.path.getsize(pth), 'sha256': sha(pth)})
json.dump({'base': old['base'], 'files': files}, open(HO + 'assets-manifest.json', 'w'), indent=1)
total = sum(x['size'] for x in files)
sh = ['#!/usr/bin/env bash', '# Downloads game/assets/ (%d files, %d MB) from the play site and checks sha256.' % (len(files), round(total / 1e6)),
      'set -euo pipefail', 'BASE=' + old['base'], 'DIR="$(cd "$(dirname "$0")" && pwd)/game/assets"', 'mkdir -p "$DIR"', 'files=(']
sh += ['  "%s"' % x['name'] for x in files] + [')', 'hashes=('] + ['  "%s"' % x['sha256'] for x in files] + [')']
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
    if x['name'] in ('npc_skin_solid.glb', 'npc_anatomy_quest_full.glb', 'npc_organs_v5.glb', 'npc_organs.json'):
        print('  ', x['name'], x['size'], x['sha256'][:16])

# ------------------------------------------------------------------ zips
def add(zf, path, arc):
    zf.write(path, arc, compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)

for old_z in os.listdir(HO):
    if old_z.endswith('.zip'): os.remove(os.path.join(HO, old_z))
z_ho = HO + 'TheCell-v16-AI-HANDOFF.zip'
with zipfile.ZipFile(z_ho, 'w') as zf:
    for dp, dn, fn in os.walk(HO):
        dn[:] = sorted(d for d in dn if d != '__pycache__')
        for f in sorted(fn):
            if f.endswith('.zip'): continue
            pth = os.path.join(dp, f); add(zf, pth, os.path.relpath(pth, HO))

z_p = HO + 'TheCell-v16-patch.zip'
with zipfile.ZipFile(z_p, 'w') as zf:
    add(zf, CELL + 'README.md', 'README.md')
    for f in ('README.md', 'index.html', 'package.json', 'package-lock.json', 'server.mjs'):
        add(zf, GAME + f, 'game/' + f)
    add(zf, GAME + 'dist/bundle.js', 'game/dist/bundle.js')
    for sub in ('src', 'vendor'):
        for dp, dn, fn in os.walk(GAME + sub):
            dn[:] = sorted(dn)
            for f in sorted(fn):
                pth = os.path.join(dp, f); add(zf, pth, os.path.relpath(pth, GAME))
    for dp, dn, fn in os.walk(CELL + 'xray-legacy'):
        for f in sorted(fn):
            pth = os.path.join(dp, f); add(zf, pth, os.path.relpath(pth, CELL))
    for f in sorted(os.listdir(CELL + 'work')):
        if f.endswith('.py'): add(zf, CELL + 'work/' + f, 'work/' + f)

for f in os.listdir(PUB):
    if f.endswith('.zip'): os.remove(os.path.join(PUB, f))
for z in (z_ho, z_p):
    cp(z, PUB + os.path.basename(z))
    n = len(zipfile.ZipFile(z).namelist())
    print('%s: %d entries, %.2f MB (%d B)' % (os.path.basename(z), n, os.path.getsize(z) / 1e6, os.path.getsize(z)))

ho_mb = round(os.path.getsize(z_ho) / 1e6, 1)
p_mb = round(os.path.getsize(z_p) / 1e6, 1)
nm = len(files); mb = round(total / 1e6)

# ------------------------------------------------------------------ worker.js
wp = DLS + 'worker.js'; w = open(wp).read()
w = w.replace("v15 item 2 (muscles / organs / skeleton / skin move as one, nothing outside the skin) on top of v15 item 1 (X-ray removed + left Y reset), v14 grips/locomotion, v13 weapon pick-up, v12 skin mesh rebuild, v11 DOPAMINE behaviour + hand combat.",
              "v16 (clean body, watertight school hands, tracking eyes, hair texture, sweat when a weapon is near) on top of v15 item 2 (inner layers move as one), v15 item 1 (X-ray removed + left Y reset), v14 grips/locomotion, v13 weapon pick-up, v12 skin mesh rebuild, v11 DOPAMINE behaviour + hand combat.", 1)
w = w.replace("const FILES = new Set(['/TheCell-v15-patch.zip', '/TheCell-v15-AI-HANDOFF.zip', '/DROP-README.md', '/README.md']);",
              "const FILES = new Set(['/TheCell-v16-patch.zip', '/TheCell-v16-AI-HANDOFF.zip', '/DROP-README.md', '/README.md']);", 1)
w = w.replace("<title>THE CELL - v15: living inner layers, no X-ray, left Y reset</title>", "<title>THE CELL - v16: clean body, real hands, tracking eyes, hair texture, sweat</title>", 1)
w = w.replace("<h1>THE CELL &mdash; v15: living inner layers, no X-ray, left Y reset</h1>", "<h1>THE CELL &mdash; v16: clean body, real hands, tracking eyes, hair texture, sweat</h1>", 1)
old_sub = w[w.index('<p class="sub">'):w.index('</p>', w.index('<p class="sub">')) + 4]
new_sub = ('<p class="sub">New in v16: the body is rebuilt clean (no face holes, thin neck, head lower and forward), the hands are the full watertight school hands, '
           'the hair has a strand texture, the eyes track the player and glance at a weapon when it is picked up, and he sweats while a knife or hammer is held near him. '
           'On top of v15 item 2 (inner layers share the skin skeleton and stay inside the skin), v15 item 1 (X-ray removed, left Y resets everything), v14 hold-to-hold grip + smooth locomotion, '
           'v13 weapon pick-up and the cell\'s own bruise / skin / blood / teeth / organ system.</p>')
w = w.replace(old_sub, new_sub, 1)
i0 = w.index('  <a class="btn" href="/TheCell-v15-AI-HANDOFF.zip"'); i1 = w.index('  <a class="btn alt" href="/DROP-README.md"')
new_btns = ('  <a class="btn" href="/TheCell-v16-AI-HANDOFF.zip" download>Download the AI handoff package (ZIP)<small>TheCell-v16-AI-HANDOFF.zip &middot; %s MB &middot; everything a new AI needs: game/src (all code, incl. npcGaze.js, v16 sweat shader hooks, v15 reset and inner-layer sync), vendor, dist/bundle.js, package files, tools, work (incl. v16 skin / hand / inner-layer scripts), xray-legacy, both READMEs, AI-HANDOFF.md (v16 / v15 / v14 / v13 notes, setup steps, architecture, test API, rules, next tasks), assets-manifest.json + fetch-assets.sh (downloads the %d asset files, %d MB, from this site and checks sha256)</small></a>\n'
           '  <a class="btn alt" href="/TheCell-v16-patch.zip" download>Download the source + build patch (ZIP)<small>TheCell-v16-patch.zip &middot; %s MB &middot; game/src (incl. npcGaze.js, skinFx.js, main.js), vendor, dist/bundle.js, index.html, package files, README, xray-legacy, v16 skin / hand / inner-layer scripts &mdash; copy over your original drop (the %d MB assets are not duplicated; get the assets with fetch-assets.sh or from /assets/ on this site)</small></a>\n') % (ho_mb, nm, mb, p_mb, mb)
w = w[:i0] + new_btns + w[i1:]
sec16 = '''  <h2>v16 (what is new)</h2>
  <ul>
    <li><b>Clean body:</b> face holes gone (74 flipped faces in the head shell fixed), neck thinner, head 1.2 cm lower and 1.8 cm forward, chest air bubble removed, hips / legs closed and smooth. Hair has a strand texture and a wispy hairline.</li>
    <li><b>Real hands:</b> both hands are the full watertight school <code>hand.glb</code> (12,728 tris each). The cracked decimated import (1,900 open edges per hand) was replaced by <code>work/v16_hand_rebuild.py</code>; hands follow <code>LowerArm</code> so they stay attached.</li>
    <li><b>Inner layers:</b> muscles, organs and fascia were warped to the new head / skin, re-clamped, re-weighted; old hand-zone inner parts are collapsed out of sight; armpit poke-through pushed in with a 3-pose LBS test. New <code>assets/npc_organs_v5.glb</code> (replaces v4).</li>
    <li><b>Tracking eyes + glances:</b> iris discs skinned by the head bone look at the viewer camera; a 1.7 s glance at the knife / hammer hand on weapon change (<code>src/npcGaze.js</code>).</li>
    <li><b>Sweat:</b> beads and wet sheen on face, neck, upper chest and back when a knife or hammer hand is within 1.55 m (<code>uSweat</code> in <code>src/skinFx.js</code>).</li>
    <li><b>Test API:</b> <code>__game.gaze()</code>, <code>__game.sweat()</code>, <code>__game.glance(sec)</code>.</li>
  </ul>

'''
w = w.replace('  <h2>v15 item 2 (what is new)</h2>', sec16 + '  <h2>v15 item 2 (what is new)</h2>', 1)
w = w.replace('<code>assets/npc_organs_v4.glb</code> (patched organs + fascia; loaded by <code>main.js</code>)', '<code>assets/npc_organs_v4.glb</code> (patched organs + fascia; loaded by <code>main.js</code>; v16 uses <code>npc_organs_v5.glb</code> instead)', 1)
w = w.replace('<h2>VR controls (updated for v15)</h2>', '<h2>VR controls (updated for v16)</h2>', 1)
foot16 = 'Checked in desktop headless Chromium on the preview build: v16 skin loads (79,090 tris), all inner layers share the skeleton, hands attached in stance and guard, knife switch gives glanceT 1.6 / glancing true with the head turning to the hand, sweat 0 -> 1 in 3 s near and 0.44 after 3.5 s far, 0 console errors (favicon 404 only). No Quest 3S hardware test for v16. '
w = w.replace('<footer>Checked in desktop headless Chromium on the preview build: v15 item 2', '<footer>' + foot16 + 'v15 item 2', 1)
open(wp, 'w').write(w)
print('worker.js updated; bundle', os.path.getsize(GAME + 'dist/bundle.js'), 'B')
