"""v17 packaging: docs (v17 notes), sync game/src + bundle + assets to the handoff and
download sites, remove stale old GLBs (archived in work/backup_v17_pre/stale_assets/),
refresh assets-manifest.json + fetch-assets.sh, rebuild the two v17 zips, copy them to
the download site and update worker.js."""
import hashlib, json, os, shutil, zipfile

ROOT = '/workspace/chats/49df1dafeb22a3c0c322fc66/'
CELL = ROOT + 'the-cell/'
GAME = CELL + 'game/'
HO = ROOT + 'the-cell-ai-handoff/'
PUB = ROOT + 'the-cell-dopamine-download/public/'
DLS = ROOT + 'the-cell-dopamine-download/'
BAK = CELL + 'work/backup_v17_pre/'
STALE = ['npc_organs_v3.glb', 'npc_organs_v4.glb', 'npc_organs_v5.glb',
         'npc_anatomy_quest_skinned.glb', 'npc_skin_regions_quest.glb']
CHANGED = ['npc_skin_solid.glb', 'npc_anatomy_quest_full.glb', 'npc_organs_v6.glb',
           'npc_parts.json', 'npc_part_tris.bin', 'npc_organ_tris.bin', 'npc_organs.json']


def cp(src, dst):
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    shutil.copy2(src, dst)


# ------------------------------------------------------------------ docs text
MD17 = """### v17 — clean symmetric SDF body, kneecaps, narrow nose, closed groin, fat + muscle shells, stable shoulders (2026-12-19) — the newest change

- **New skin = one procedural SDF shell** (`work/v17_base.py`, `work/v17_build_skin.py`,
  `work/v17_paint.py`, `work/v17_render.py`): body, head and feet come from one signed-distance
  model built symmetric with `|x|`, so left and right match exactly. It is one watertight
  surface (0 open boundary edges, 0 non-manifold edges): **closed groin**, **closed buttocks**
  with a shallow cleft, **kneecaps** (patella bulge on the front of each knee) and a **narrow
  nose** (bridge + tip, not the wide flat old nose). The old face atlas, old eyes and old hands
  are gone; skin = 75,454 tris / 46,869 verts (SDF body 49,998 tris + school `hand.glb`
  12,728 tris per hand, 100 % `LowerArm` weight, wrist taper under the cuff; 2,048 skin atlas,
  1.25 MB PNG). **No penis in the skin, fat or muscle shell** — it exists only in `NPC_Organs`
  (parts 1221 Corpus cavernosum of penis, 1222 Corpus spongiosum of penis, 1223 Glans penis,
  plus 1214 / 1215 testis).
- **Layer plan** (`work/v17_base.py`, `work/v17_build_skin.py`, `work/v17_build_layers.py`): the
  fat shell (`NPC_Fat`, 14,986 tris) and the muscle shell (`NPC_Body`, 25,984 tris) are derived
  from the same SDF as the skin, so they follow the skin shape with a gap of at least 6 mm under
  it. Weights are analytic on the skin (elbow 1.055–1.140, knee 0.443–0.505, ankle 0.075–0.115,
  neck 1.445–1.505, hip 0.830–0.905, shoulder blend 1.295–1.345) and transferred to fat,
  muscle, organs and fascia. `NPC_Body` is the hit / label mesh: `COLOR_0 = muscle RGB + A =
  regionId / 255`; labels in `npc_parts.json` + `npc_part_tris.bin` (392 of 699 parts used,
  mean vote confidence 0.640). `NPC_Fat`, `NPC_Organs` and `NPC_Fascia` live in
  `npc_organs_v6.glb`.
- **Layers follow the new skin** (`work/v17_build_layers.py`): organs and fascia are clamped
  inside the new skin (organs: 4,890 pushed in round 1, 8 tiny verts still up to 2 mm under;
  fascia: 1,779 pushed, then all inside) and re-weighted from the skin surface; centres and
  bboxes in `npc_organs.json` (290 parts moved, max shift 43.8 mm). The old hand-mounted inner
  geometry (collapsed palm blob at the old wrist + old finger parts lying by the hips) was
  removed from `NPC_Organs` / `NPC_Fascia` (154 organ parts removed; 72,682 organ tris and
  9,537 fascia tris left; new `npc_organ_tris.bin`): with the school hands those triangles
  stretched into 0.7 m spikes when the arm posed (106 organ + 26 fascia triangles, now 0
  triangles over 0.32 m).
- **Runtime** (`src/main.js`, `src/npcActor.js`, `src/npcGaze.js`, `src/damage.js`,
  `src/skinFx.js`, `src/teeth.js`): `main.js` loads `npc_organs_v6.glb` and takes `NPC_Fat` from
  it; `npcActor.js` holds `fatMesh`, `setFat`, `setLayer`, `layers.fat`, `allShareSkeleton`.
  Face landmarks moved to the v17 head: iris discs at ±0.0315 / y 1.5865 (z −0.0994, front
  −0.0785), nose zone (0, 1.550, −0.118), lips 1.5205 / 1.5075, cheeks ±0.043, mouth box half
  width 0.040, y 1.480–1.548. New test API: `__game.setFat(on)`, `__game.fat()`,
  `__game.setLayer('skin' | 'fat' | 'muscles' | 'organs' | 'fascia', on)`.
- **Arm webs fixed (exact cause):** in the first v17 skin the arm weight gate for y < 1.02 was
  `sstep(0.165, 0.185, |x|)`, but the hip / thigh outer surface reaches |x| 0.180 at y 0.94–0.98
  and the inner forearm reaches |x| 0.177 at y 1.04–1.06. Thigh verts got 5–82 % arm weight and
  inner arm verts got torso weight, so lifting the arm stretched skin from the arm down to the
  hip (the "wing" in the stance). The shoulder blend also started at y 1.265 (below the armpit),
  so chest-side arm verts followed the torso. Fix (`work/v17_build_skin.py`): the arm / torso
  split threshold follows the gap per height (`interp`: 0.187 at y ≤ 0.945, 0.179 at 0.975,
  0.173 at 1.005, 0.1545 at ≥ 1.04), the shoulder blend only starts above the armpit
  (y 1.295–1.345) and nothing below y 0.895 gets arm weight. Partial arm-weight verts below
  y 1.12: 0. The SDF body has a real 2 cm gap between arm and torso below the armpit.
- **Shoulder windmill fixed (exact cause):** the joint event added a spin kick of 22–42 rad/s to
  the child bone, a dislocated joint relaxed its cone (`extra ≥ 0.5`), the arm was still driven
  by the full postural motor, and hurt limbs had no spin rail. Changes: `behaviour/dopamine.js`
  `STATE_LIMIT` dislocated 0.9 → 0.30 and `STATE_MOTOR` dislocated 0.02; the joint-event spin
  kick is 3.0–5.0 rad/s (dislocated) with a 1.2 m/s pull; `CoreRagdoll/ragdoll.js` caps the
  relative spin at 5 rad/s (shoulder) / 7 rad/s (other joints) when the joint is hurt,
  swing-twist PD / projection early-return only at `extra ≥ 0.95`, and `clampVelocities` caps
  the spin of a limb on a hurt joint (shoulder 4.5, others 6, broken 8 rad/s).
- **Checked** (desktop headless Chromium, preview build): build OK (bundle 5.3 MB); boot with
  0 errors; skin 75,454 tris; `__game.inner().allShareSkeleton` true; fat / muscle / organ
  screenshots (organs: 0 stretched spikes over 0.32 m; the 0.7 m spikes are gone); knife stab
  to the chest → surface "Left pectoral fascia", organ "Right ventricle · Heart", dead in
  < 1 s, blood 5.20 → 5.11 L; fist on the mouth vertex → "Lower right second premolar", tooth
  cracked (Lower right lateral incisor), lip swelling 3.9 / 4.4 mm, HUD bruise 1, cheek / jaw
  laceration 0.45 mL/s; hammer to the head kills; gaze bound, irises visible in the eyes;
  dislocated shoulder keeps the hand below the shoulder (0 frames above shoulder height,
  elevation −53°..−18°, upper arm ω capped at 4.5 rad/s; a healthy arm with the same synthetic
  kick reaches 11 rad/s). **Not checked:** Quest 3S hardware, VR controllers, device frame
  rate, long-session blood / bruise visuals after many hits on the new atlas, and the organ /
  muscle visual inside the hands (the school hands have no organ layer).

"""

HO17 = """## What is new in v17 (2026-12-19)

- **One procedural SDF skin** (`work/v17_base.py`, `work/v17_build_skin.py`, `work/v17_paint.py`):
  body + head + feet from one signed-distance model, symmetric with `|x|`, one watertight
  surface (0 boundary / 0 non-manifold edges). Closed groin, closed buttocks (shallow cleft),
  kneecaps, narrow nose. Old face atlas / eyes / hands removed; skin = 75,454 tris / 46,869
  verts (body 49,998 + school `hand.glb` 12,728 per hand, 100 % `LowerArm`). **No penis in skin,
  fat or muscle** — it exists only in `NPC_Organs` (parts 1214/1215 testis, 1221–1223 penis).
- **Fat + muscle shells from the same SDF** (`work/v17_build_layers.py`): `NPC_Fat` (14,986 tris)
  and `NPC_Body` muscle (25,984 tris) sit at least 6 mm under the skin. `NPC_Body` is the hit /
  label mesh with `COLOR_0 = muscle RGB + A = regionId / 255`; labels in `npc_parts.json` /
  `npc_part_tris.bin` (392 parts used, mean vote confidence 0.640). `npc_organs_v6.glb` holds
  `NPC_Fat`, `NPC_Organs`, `NPC_Fascia`; `npc_anatomy_quest_full.glb` holds the new muscle shell.
  Organs / fascia clamped inside the new skin and re-weighted from it; `npc_organs.json` shifted
  (290 parts moved, max 43.8 mm). Old hand-mounted inner geometry removed (154 organ parts;
  organ tris 72,682, fascia 9,537; new `npc_organ_tris.bin`) — it stretched into 0.7 m spikes
  when the arm posed (now 0 triangles over 0.32 m).
- **Runtime:** `main.js` loads `npc_organs_v6.glb` and `NPC_Fat`; `npcActor.js` has `fatMesh`,
  `setFat`, `setLayer`, `layers.fat`. Landmarks for the v17 face in `npcGaze.js` (iris discs
  ±0.0315, y 1.5865, z −0.0994), `damage.js` (`EYE_C`), `skinFx.js` (nose 1.550 / −0.118, lips
  1.5205 / 1.5075, cheeks ±0.043), `teeth.js` (mouth half width 0.040, y 1.480–1.548).
  Test API: `__game.setFat(on)`, `__game.fat()`, `__game.setLayer(name, on)`.
- **Arm webs (exact cause):** first v17 arm-gate `sstep(0.165, 0.185, |x|)` for y < 1.02
  overlapped the thigh outer surface (|x| 0.180 at y 0.94–0.98) and the inner forearm
  (|x| 0.177 at y 1.04), and the shoulder blend started at y 1.265 (below the armpit). Fix:
  height-dependent split threshold (`interp`: 0.187 → 0.1545), shoulder blend y 1.295–1.345,
  no arm weight below y 0.895. Partial arm-weight verts below y 1.12: 0.
- **Shoulder windmill (exact cause):** joint event spin kick 22–42 rad/s + dislocated cone
  relaxed at `extra ≥ 0.5` + full postural motor + no spin rail on hurt limbs. Fix:
  `STATE_LIMIT` dislocated 0.30, `STATE_MOTOR` dislocated 0.02, event spin kick 3.0–5.0 rad/s
  (dislocated) + 1.2 m/s pull (`behaviour/dopamine.js`); hurt relative spin cap 5 rad/s
  (shoulder) / 7 rad/s, PD/projection early return only at `extra ≥ 0.95`, and hurt-limb spin
  caps 4.5 (shoulder) / 6 / 8 (broken) rad/s in `clampVelocities`
  (`vendor/freebuff-combat-core/CoreRagdoll/ragdoll.js`).
- **Measured** (desktop headless Chromium, preview build): boot 0 errors; skin 75,454 tris;
  `__game.inner().allShareSkeleton` true; organs 0 spikes over 0.32 m; chest stab → "Left
  pectoral fascia" + "Right ventricle · Heart", dead in < 1 s (blood 5.20 → 5.11 L); fist on the
  mouth vertex → "Lower right second premolar", tooth cracked, lip swelling 3.9 / 4.4 mm, HUD
  bruise 1, laceration 0.45 mL/s; hammer to the head kills; dislocated shoulder: hand never
  above the shoulder (elevation −53°..−18°), upper arm ω 4.5 rad/s cap (healthy arm 11 rad/s
  with the same synthetic kick). **Not tested:** Quest 3S hardware, VR controllers, device
  frame rate, long-session blood / bruise visuals on the new atlas, organ layer inside the
  school hands (none).

"""

# the-cell/README.md
p = CELL + 'README.md'; s = open(p).read()
if '### v17 — clean symmetric SDF body' not in s:
    anchor = '### v16 — clean body, real hands, tracking eyes, hair texture, sweat when a weapon is near (2026-12-19) — the newest change'
    assert s.count(anchor) == 1
    s = s.replace(anchor, '### v16 — clean body, real hands, tracking eyes, hair texture, sweat when a weapon is near (2026-12-19)', 1)
    anchor = '### v16 — clean body, real hands, tracking eyes, hair texture, sweat when a weapon is near (2026-12-19)'
    s = s.replace(anchor, MD17 + anchor, 1)
    old_state = 'State of this drop: **v16** (clean body & head, watertight school hands, tracking eyes, hair texture, sweat when a weapon is near)'
    assert old_state in s
    s = s.replace(old_state, 'State of this drop: **v17** (clean symmetric SDF body with kneecaps, narrow nose, closed groin and buttocks; fat + muscle shells from the same SDF; school hands; no arm webs; dislocated shoulders stop windmilling)', 1)
    s = s.replace('Main game file version 16, preview build.', 'Main game file version 17, preview build.', 1)
    open(p, 'w').write(s)

# game/README.md
p = GAME + 'README.md'; s = open(p).read()
if '## v17 — clean symmetric SDF body' not in s:
    anchor = '## v16 — clean body, real hands, tracking eyes, hair texture, sweat when a weapon is near (2026-12-19) — the newest change'
    assert s.count(anchor) == 1
    s = s.replace(anchor, '## v16 — clean body, real hands, tracking eyes, hair texture, sweat when a weapon is near (2026-12-19)', 1)
    anchor = '## v16 — clean body, real hands, tracking eyes, hair texture, sweat when a weapon is near (2026-12-19)'
    s = s.replace(anchor, MD17.replace('### v17', '## v17', 1) + anchor, 1)
    open(p, 'w').write(s)

# AI-HANDOFF.md
p = HO + 'AI-HANDOFF.md'; s = open(p).read()
if '## What is new in v17' not in s:
    old_title = '# THE CELL — AI handoff (v16: clean body, watertight school hands, tracking eyes, hair texture, sweat; on top of v15 item 2 inner layers, v15 item 1 X-ray removed + left Y reset, v14 grips/locomotion, v13 weapon pick-up, v12 skin, v11 behaviour)'
    assert old_title in s
    s = s.replace(old_title, '# THE CELL — AI handoff (v17: clean symmetric SDF body, kneecaps, narrow nose, closed groin, fat + muscle shells from the same SDF, school hands, stable dislocated shoulders; on top of v16 clean body / school hands / tracking eyes / sweat, v15 item 2 inner layers, v15 item 1 X-ray removed + left Y reset, v14 grips/locomotion, v13 weapon pick-up, v12 skin, v11 behaviour)', 1)
    s = s.replace('This package is the complete source of THE CELL at version **v15 item 2** (2026-12-19):',
                  'This package is the complete source of THE CELL at version **v17** (2026-12-19) on top of **v16** and **v15 item 2**:', 1)
    anchor = '## What is new in v16 (2026-12-19)'
    assert s.count(anchor) == 1
    s = s.replace(anchor, HO17 + anchor, 1)
    old_api = '- `__game.gaze()`, `__game.sweat()`, `__game.glance(seconds)` (v16).'
    assert old_api in s
    s = s.replace(old_api, old_api + '\n- `__game.setFat(on)`, `__game.fat()`, `__game.setLayer(\'skin\'|\'fat\'|\'muscles\'|\'organs\'|\'fascia\', on)`, `__game.inner()` (shows `fat` as well) (v17).', 1)
    old_meas = '- NOT tested: real Quest 3S controllers / haptics / VO.'
    assert old_meas in s
    s = s.replace(old_meas, '- v17: boot 0 errors; skin 75,454 tris; allShareSkeleton true; organ / fascia spikes > 0.32 m = 0;\n  chest stab -> "Left pectoral fascia", "Right ventricle · Heart", dead < 1 s; mouth punch -> tooth\n  cracked, lip swelling 3.9 / 4.4 mm, bruise 1; dislocated shoulder hand below shoulder\n  (0 frames above), upper arm 4.5 rad/s cap vs 11 rad/s healthy synthetic kick.\n' + old_meas, 1)
    open(p, 'w').write(s)

# ------------------------------------------------------------------ stale assets (archive, then remove)
for f in STALE:
    src = GAME + 'assets/' + f
    if os.path.exists(src):
        cp(src, BAK + 'stale_assets/' + f)
        os.remove(src)

# ------------------------------------------------------------------ sync game files
for f in ('README.md', 'index.html', 'package.json', 'package-lock.json', 'server.mjs'):
    cp(GAME + f, HO + 'game/' + f); cp(GAME + f, PUB + f)
for sub in ('src', 'vendor', 'dist'):
    for dp, dn, fn in os.walk(GAME + sub):
        dn[:] = sorted(dn)
        for f in sorted(fn):
            src = os.path.join(dp, f); rel = os.path.relpath(src, GAME)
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
for f in STALE:
    if os.path.exists(A + f):
        os.remove(A + f)
for f in CHANGED:
    cp(GAME + 'assets/' + f, A + f)


def sha(pth):
    h = hashlib.sha256()
    with open(pth, 'rb') as fh:
        for b in iter(lambda: fh.read(1 << 20), b''): h.update(b)
    return h.hexdigest()


old = json.load(open(HO + 'assets-manifest.json'))
names = [x['name'] for x in old['files'] if x['name'] not in STALE]
if 'npc_organs_v6.glb' not in names:
    idx = names.index('npc_organs.json') + 1 if 'npc_organs.json' in names else len(names)
    names.insert(idx, 'npc_organs_v6.glb')
files = []
for n in names:
    pth = A + n
    if not os.path.exists(pth):
        print('MISSING in public/assets:', n); raise SystemExit(1)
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
    if x['name'] in CHANGED:
        print('  ', x['name'], x['size'], x['sha256'][:16])

# ------------------------------------------------------------------ zips
def add(zf, path, arc):
    zf.write(path, arc, compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)

for old_z in os.listdir(HO):
    if old_z.endswith('.zip'): os.remove(os.path.join(HO, old_z))
z_ho = HO + 'TheCell-v17-AI-HANDOFF.zip'
with zipfile.ZipFile(z_ho, 'w') as zf:
    for dp, dn, fn in os.walk(HO):
        dn[:] = sorted(d for d in dn if d != '__pycache__')
        for f in sorted(fn):
            if f.endswith('.zip'): continue
            pth = os.path.join(dp, f); add(zf, pth, os.path.relpath(pth, HO))

z_p = HO + 'TheCell-v17-patch.zip'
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
lines = w.split('\n')
assert lines[0].startswith('// THE CELL — v16')
lines[0] = ('// THE CELL — v17 (clean symmetric SDF body, kneecaps, narrow nose, closed groin, fat + muscle shells, '
            'stable dislocated shoulders, no arm webs) on top of v16 (clean body, school hands, tracking eyes, sweat), '
            'v15 item 2 (inner layers move as one), v15 item 1 (X-ray removed + left Y reset), v14 grips/locomotion, '
            'v13 weapon pick-up, v12 skin mesh rebuild, v11 DOPAMINE behaviour + hand combat.')
w = '\n'.join(lines)
a = "const FILES = new Set(['/TheCell-v16-patch.zip', '/TheCell-v16-AI-HANDOFF.zip', '/DROP-README.md', '/README.md']);"
assert a in w
w = w.replace(a, "const FILES = new Set(['/TheCell-v17-patch.zip', '/TheCell-v17-AI-HANDOFF.zip', '/DROP-README.md', '/README.md']);", 1)
a = '<title>THE CELL - v16: clean body, real hands, tracking eyes, hair texture, sweat</title>'
assert a in w
w = w.replace(a, '<title>THE CELL - v17: clean SDF body, kneecaps, narrow nose, fat + muscle layers, stable shoulders</title>', 1)
a = '<h1>THE CELL &mdash; v16: clean body, real hands, tracking eyes, hair texture, sweat</h1>'
assert a in w
w = w.replace(a, '<h1>THE CELL &mdash; v17: clean SDF body, kneecaps, narrow nose, fat + muscle layers, stable shoulders</h1>', 1)
i0 = w.index('<p class="sub">'); i1 = w.index('</p>', i0) + 4
new_sub = ("<p class=\"sub\">New in v17: one clean, mirror-symmetric SDF body with kneecaps, a narrow nose, closed groin and buttocks, and no arm webs; "
           "fat and muscle shells come from the same SDF and sit under the skin; the old organ spikes are gone; a dislocated shoulder hangs instead of windmilling. "
           "On top of v16 (clean body, full watertight school hands, tracking eyes, sweat), v15 item 2 (inner layers share the skin skeleton), "
           "v15 item 1 (X-ray removed, left Y resets everything), v14 hold-to-hold grip + smooth locomotion, v13 weapon pick-up and the cell's own bruise / skin / blood / teeth / organ system.</p>")
w = w[:i0] + new_sub + w[i1:]
i0 = w.index('  <a class="btn" href="/TheCell-v16-AI-HANDOFF.zip"'); i1 = w.index('  <a class="btn alt" href="/DROP-README.md"')
new_btns = ('  <a class="btn" href="/TheCell-v17-AI-HANDOFF.zip" download>Download the AI handoff package (ZIP)<small>TheCell-v17-AI-HANDOFF.zip &middot; ' + str(ho_mb) + ' MB &middot; everything a new AI needs: game/src (all code, incl. npcActor fat / layer API, npcGaze, v17 landmarks, v17 shoulder fixes), vendor, dist/bundle.js, package files, tools, work (incl. v17 SDF body / skin / inner-layer scripts), xray-legacy, both READMEs, AI-HANDOFF.md (v17 / v16 / v15 / v14 / v13 notes, setup steps, architecture, test API, rules, next tasks), assets-manifest.json + fetch-assets.sh (downloads the ' + str(nm) + ' asset files, ' + str(mb) + ' MB, from this site and checks sha256)</small></a>\n'
           '  <a class="btn alt" href="/TheCell-v17-patch.zip" download>Download the source + build patch (ZIP)<small>TheCell-v17-patch.zip &middot; ' + str(p_mb) + ' MB &middot; game/src, vendor, dist/bundle.js, index.html, package files, README, xray-legacy, v17 SDF / skin / inner-layer scripts &mdash; copy over your original drop (the ' + str(mb) + ' MB assets are not duplicated; get the assets with fetch-assets.sh or from /assets/ on this site)</small></a>\n')
w = w[:i0] + new_btns + w[i1:]
sec17 = '''  <h2>v17 (what is new)</h2>
  <ul>
    <li><b>One clean SDF body:</b> body, head and feet come from one mirror-symmetric signed-distance model (watertight, 0 boundary / 0 non-manifold edges): closed groin, closed buttocks, <b>kneecaps</b>, <b>narrow nose</b>. No penis in skin / fat / muscle &mdash; it exists only in the organ layer. Skin 75,454 tris (school hands 12,728 tris each).</li>
    <li><b>Fat + muscle shells from the same SDF:</b> <code>NPC_Fat</code> (14,986 tris) and muscle <code>NPC_Body</code> (25,984 tris, new hit + label mesh) follow the skin shape and stay inside it. Organs + fascia re-clamped and re-weighted; old hand-mounted inner geometry removed (no more 0.7 m spikes). New <code>assets/npc_organs_v6.glb</code>.</li>
    <li><b>No arm webs:</b> the arm-weight gate no longer catches thigh / hip verts and the shoulder blend starts at the armpit &mdash; lifting the arms no longer stretches skin to the hip.</li>
    <li><b>No shoulder windmill:</b> dislocated shoulder cone 0.30 rad, limp motor 0.02, small event tug (3&ndash;5 rad/s), hurt-limb spin caps (shoulder 4.5 rad/s). A dislocated arm hangs below the shoulder.</li>
    <li><b>Layers + test API:</b> <code>__game.setFat(on)</code>, <code>__game.fat()</code>, <code>__game.setLayer('skin'|'fat'|'muscles'|'organs'|'fascia', on)</code>.</li>
  </ul>

'''
a = '  <h2>v16 (what is new)</h2>'
assert a in w
w = w.replace(a, sec17 + a, 1)
a = '<h2>VR controls (updated for v16)</h2>'
assert a in w
w = w.replace(a, '<h2>VR controls (updated for v17)</h2>', 1)
a = '<footer>Checked in desktop headless Chromium on the preview build: v16 skin loads'
assert a in w
foot17 = ('<footer>Checked in desktop headless Chromium on the preview build: v17 boot with 0 errors, skin 75,454 tris, all layers share one skeleton, fat / muscle / organ views clean (0 stretched spikes over 0.32 m), knife stab to the chest kills through the heart (blood 5.20 &rarr; 5.11 L), fist to the mouth cracks a tooth with lip swelling / bruise / laceration, hammer to the head kills, dislocated shoulder hand stays below the shoulder with upper arm 4.5 rad/s cap. No Quest 3S hardware test for v17. ')
w = w.replace(a, foot17 + 'v16 skin loads', 1)
open(wp, 'w').write(w)
print('worker.js updated; bundle', os.path.getsize(GAME + 'dist/bundle.js'), 'B')
