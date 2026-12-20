# THE CELL — Quest 3S VR anatomy combat test

A padded cell, one écorché human model with labelled anatomy (699 surface parts + 1,244 organ
structures in 42 groups, incl. skull, full skeleton and deep fascia), a knife and a hammer. WebXR (`immersive-vr`, `local-floor`) for Quest 3S; desktop
test mode in any browser.

**Live (preview) link:** https://the-cell-vr-anatomy-test-9q9hlr-preview.freebuff.site
(public; open in Meta Quest Browser, wait for “Ready”, tap ENTER VR).

## v17 — clean symmetric SDF body, kneecaps, narrow nose, closed groin, fat + muscle shells, stable shoulders (2026-12-19) — the newest change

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

## v16 — clean body, real hands, tracking eyes, hair texture, sweat when a weapon is near (2026-12-19)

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

## v15 — item 2: muscles, organs, skeleton and skin move as one; nothing pokes out of the skin (2026-12-19)

- **One rig for every layer:** `NPC_Skin` (solid skin, 62,217 tris), `NPC_Body` (muscles, 26,506
  tris), `NPC_Organs` + `NPC_Fascia` (skeleton + organs + fascia, 79,937 + 9,954 tris) are skinned
  to the same 15-bone `THREE.Skeleton` and bind matrix. In `NpcActor.update()`, `syncLayers()`
  runs after the behaviour step (`root.updateMatrixWorld(true)` + `skeleton.update()`), so all
  four meshes read the same bone matrices in the same frame.
- **Skin weights on the inner layers:** `work/patch_inner.py` gives every muscle, organ and fascia
  vertex the weights of the closest point on the solid skin (barycentric blend of the 3 skin
  verts -> top 4 joints). Before, the inner layers used their own weights (mean diff 0.16-0.21;
  22-26 % of verts changed by more than 0.25).
- **Nothing outside the skin:** `work/clamp_inner.py` pulled every vertex that stuck out of the
  outer skin surface back under it (up to 4.5 mm below the outer skin along its normal, light
  halo smoothing first, then plain projection). Outside verts before -> after in the rest pose:
  muscles 5,376 -> 107, organs 6,519 -> 154, fascia 2,681 -> 25 (max poke before 45-63 mm). The
  rest sit 3-5 mm under the skin at hairline shell seams (neck, wrists, crotch). Normals
  recomputed; both GLBs patched in place (same size).
- **Files:** `assets/npc_anatomy_quest_full.glb` (patched `NPC_Body`), `assets/npc_organs_v4.glb`
  (patched `NPC_Organs` + `NPC_Fascia`, loaded by `main.js`; `npc_organs_v3.glb` stays as the old
  copy), `assets/npc_organs.json` (part centroids / bboxes moved with the mesh, 391 of 1,244
  parts shifted; compacted to 622 KB). Backups: `work/backup_inner_v3/`.
- **Pose check** (`work/pose_check.py`, linear-blend skinning with the real 15-bone hierarchy;
  outside verts old -> new): pose 0 (elbows 95°, knees 95°, arm raised 70°, hip 55°, chest twist
  25°, neck 35°): muscles 16.6 % -> 0.9 %, organs 13.0 % -> 0.9 %, fascia 44.3 % -> 1.2 %.
  pose 1 (arm raised 110°, arm across 70°, hip 45°, chest back 30°, knee 50°, head tilt):
  muscles 21.1 % -> 3.1 %, organs 15.6 % -> 1.8 %, fascia 51.1 % -> 1.9 %.
- **Layer state (desktop Chromium):** skin drawn; muscles `colorWrite=false` (hit mesh only,
  `renderOrder -1`); organs and fascia hidden. Revealed by hand in the console, the écorché
  muscles and the skeleton + organs sit inside the skin silhouette; the normal skin view is
  unchanged. Knife stab through the chest still reports sternum, left lung, heart, radiate
  ligament; thigh stab hits 1 organ; the wound bleeds.
- **Test API:** `__game.inner()` -> `actor.layerSummary()`: per layer `{mesh, tris, verts,
  visible, drawn, skinned, skeletonShared, bindShared, renderOrder, colorWrite}`, plus
  `allShareSkeleton`, `skinSolid`, `skeletonBones: 15`.
- **Still open:** a few residual verts can poke through the hairline seams in extreme poses (~1-3 %
  at a 110° arm raise); the clamp flipped some tris on hidden inner faces (muscles 637, organs
  4,072, fascia 286); no Quest 3S hardware test yet.

## v15 — item 1: X-ray view removed (archived), left-controller Y = full reset (2026-12-19)

- **X-ray removed:** nothing toggles the see-through organ view any more. VR right-hand empty
  squeeze never changes the view; the desktop `X` key is gone; `__game.toggleXray()` is a stub that
  returns `false`; `actor.setXray()` / `toggleXray()` return `false`; `snapshot().xray` is always
  `false`; `organMesh.visible` stays `false`; `__game.xrayLegacy` is `false`. The NPC is always
  solid skin.
- **Copy kept:** the old see-through code (`setXray` / `toggleXray` and the three `main.js` hooks)
  is archived in `xray-legacy/xrayMode.js` + `xray-legacy/README.md` (not loaded by the game).
  The organ model (`NPC_Organs` + `NPC_Fascia` in `assets/npc_organs_v3.glb`) stays in assets and
  in the scene, hidden: knife stabs still ray-test it.
- **Reset button (Quest 3S):** **Y on the left controller** (`xr-standard` `buttons[5]` of the left
  gamepad) calls `resetAll('Y')`: the NPC (`actor.reset()`), both hands / weapons
  (`handCombat.reset()`, `resetWeapons()`), player motion and the HUD all go back to the start
  state. Edge-triggered (`resetLatch`): holding Y does one reset until you let go; Y does nothing
  while the settings menu is open. Left menu button (`buttons[7]`) still opens / closes the
  settings menu. Right controller B and left X do nothing.
- **Other reset paths:** desktop `R` key and `__game.reset()` call the same `resetAll`.
- **Test API:** `__game.xrButton(hand, index, pressed)` simulates a controller button edge (returns
  `{ hand, index, pressed, menuOpen, latch }`); `__game.resetButtons()` clears the button latches.
- **Checked (desktop Chromium):** squeeze on both empty hands and `X` key leave the X-ray off
  (organ mesh hidden, skin visible); Y on the left controller resets a dead, armed NPC (alive,
  `hitLog` 0, knife and hammer back at the door, hands bare fists); held Y does not reset twice;
  release + press resets again; right-hand button 5 and left-hand button 4 do not reset; menu
  button still toggles the menu; `R` still resets; 0 console errors. NOT checked: Quest 3S hardware.

## v14 — Hold-to-hold grip, smooth locomotion and smooth turn (2026-12-19)

- **Grip is hold-to-hold like BONELAB**, never a toggle: hold squeeze near a floor weapon = pick it
  up, let go = drop it; hold squeeze near him = grab / lift, drag = slam, let go = release / throw.
- **Smooth locomotion** on the left stick and **smooth turn** on the right stick (no snap turn);
  player movement is resolved against the cell walls and colliders (`cellCollision.js`).
- **Weapon swings** work from any direction through `handCombat._strikesAndPush`; an empty hand is
  a bare fist and `toggleFist()` only reports the weapon name.
- Replaces the v13 squeeze-toggle pick/drop and right-stick-click fist toggle.

## v13 — Knife and hammer on the floor by the door, pickable (2026-12-19)

- **Start state:** both hands are bare fists (`weaponName: 'fist'`). The knife lies at (0.72, 0,
  2.16) and the hammer at (1.18, 0, 2.18) flat on the floor in the door recess (`WEAPON_SPOTS`,
  `initWeapons()` in `src/main.js`). The door face is at z 2.44.
- **VR:** squeeze near a weapon on the floor = pick it up into that hand; squeeze again away from
  the NPC = drop it on the floor below the hand (kept inside the room walls). Right stick click
  drops the right-hand weapon back to bare fist. An empty hand punches (trigger) and its swings
  go through HandCombat as before.
- **Desktop:** click a weapon on the floor = pick it up (knife → right hand, hammer → left hand).
  Click on the NPC = right hand: knife stab / hammer blow / bare-fist punch; Shift+click or
  right-click = left hand the same way. `R` / `__game.reset()` puts both weapons back by the door.
- **Test API:** `__game.weapons()`, `__game.pickupWeapon(id, hand)`, `__game.dropWeapon(hand)`,
  `__game.resetWeapons()`; `snapshot().weapons` has `hands` and `ground`.
- **Checked (desktop Chromium):** weapons visible on the floor by the door; click pick-up of knife
  and hammer; stab / hammer / bare-fist attacks; drop; reset; 0 console errors. VR squeeze pick-up
  was NOT tested on a Quest headset.

## v12 — Skin mesh rebuild (2026-12-19)

- **`assets/npc_skin_solid.glb` rebuilt** (`work/skin_parts.py` + `work/assemble_skin.py`): one
  continuous body instead of the fragmented v1 patchwork — smooth shoulders and collar, closed
  chest (no keyhole pocket / no overhang), torso weighted Hips -> Chest -> Head only along the neck,
  upper chest to the arms at the shoulder line. 40,710 verts / 62,217 tris, 2048 base-colour atlas,
  15-bone weights, 4,476,056 bytes. No game source file changed in v12; the bruise / cut / blood /
  swelling overlay still paints on the new skin (same UV + material pipeline).
- **Known limits:** a small gap can show at the armpit when an arm is raised high; a few ragged
  strips remain on the inner forearm; feet are procedural; the teeth mesh pokes slightly through
  the lips in idle (separate teeth system, unchanged).
- **Browser check (desktop Chromium):** stance close-up, full-body stance, guard pose, knife stab
  to the left forearm (1 fresh bruise, slit cut, blood drops on the new skin, 0 console errors).
  No Quest 3S hardware test.

## v11 — DOPAMINE behaviour layer + VR hand combat

- **NPC:** walks in to fighting range, guards (hands-low opens the head, hands-high opens the body),
  throws jab / cross / hook / uppercut with step-in, hip and shoulder lead, guard hand and a
  block check against your hands; flinches, staggers, braces, takes body shots, breaks grips,
  goes down and gets back up (brain `dopamine.js` + `style.js`, driven by `behaviour/controller.js`).
  Hits still resolve through the cell's own `rig` / `_punch`, so bruising, skin, blood flow,
  teeth, organs and the readout are unchanged.
- **VR hands:** squeeze near him = grab a part (chest, sleeve, jeans, hair, hand, shin); squeeze
  with the other hand = second grip (two hands lift a standing man by the hips; two different
  shirt spots on the chest); squeeze again = let go (a moving hand slings him). Drag down = slam /
  takedown; both hands over the shoulder = judo / pivot / hip toss; an empty squeeze away from
  him does nothing (the old X-ray toggle is removed in v15; see `xray-legacy/`). Bare fist (right
  stick click): swings hit from any
  angle (straight, hook, uppercut, backhand, sideways) with swept contact; a slow hand on him
  pushes him (he steps and stumbles through the brain).
- **Desktop test API:** `__game.behaviour()`, `__game.combatHands()`, `__game.grabHand('R')`,
  `__game.releaseHand('R')`, `__game.setHand('R', [x,y,z], { weapon: 'fist' })`, `__game.clearHands()`.

## Layout

```
game/
  index.html            overlay, HUD readout, help, status; loads dist/bundle.js
  src/main.js           WebXR rig, controllers, weapons, swings, panels, desktop input, window.__game
  src/npcActor.js       NpcActor: skinned body + organ mesh, stabRay/hammerRay/punchRay, organ rules, death, trauma hooks
  src/damage.js         trauma rules: weapon energies/forces, site table, eye zone, fist/hammer/knife classifiers
  src/skinFx.js         2048² bruise + blood overlay textures, shader hook (colour, roughness, swelling), UV lookup
  src/bloodFlow.js      own blood flow: wounds, clotting, pulse, rivulets on skin, drops, floor pools
  src/handModel.js      Task 3: 26-bone OpenXR hands, 1024 atlas, 512 RGBA8 trauma mask, 120 Hz telemetry
  src/ragdollCoupling.js   task set 2: bone map (15 bones) + animated/ragdoll transitions, velocity-clamped recovery;
                           brainDriven = physics pose only
  src/behaviour/           v11 DOPAMINE layer: dopamine.js + style.js + combat.js + impact.js + yank.js
                           + gesture.js (pure rules from the old game) + controller.js (NPC driver)
  src/handCombat.js        v11 player hand combat: any-angle fists, pushes, grab / lift / slam /
                           takedown / judo / two-hand pivot / hip toss, player torso capsule,
                           hit feedback (head-pop spring + haptics)
  src/heightCalibration.js task set 2: eye height + arm span calibration pass, reach/move/grab/NPC normalization
  src/combatResolver.js    task set 2: one strike pipeline (hit detect, dedupe, grip modifiers, directional stagger)
  src/anatomy.js        loads NPC parts/organs/atlas; labels, find(), resolveOrgan(), zone rules
  src/bodyMap.js        16 mesh regions -> combat-core parts (side swap documented)
  vendor/freebuff-combat-core/   physics package as delivered (unchanged)
  assets/npc_anatomy_quest_full.glb   NPC_Body (26,506 tris, UV atlas)
  assets/npc_organs_v4.glb   v3.1 organ layer (v15 item 2: clamped under the skin + skin weights): NPC_Organs (79,937 tris, hidden; organ hit mesh) + NPC_Fascia (9,954 tris)
  assets/npc_skin_solid.glb   optional v4 one-piece skin (?skin=solid, 63,868 tris, own UV atlas)
  assets/npc_parts.json, npc_part_tris.bin      699 TA2-labelled surface parts
  assets/npc_organs.json, npc_organ_tris.bin    1,244 organ structures in 42 groups + rules
  assets/npc_fascia.json, npc_fascia_tris.bin   fascia labels; npc_organ_ranges.json triangle ranges
  assets/anatomy_index.json                     2,952-structure Z-Anatomy atlas (searchable)
  assets/npc_rig_meta.json              rest pose of the 15 combat-core bones at NPC stature
  assets/padded_cell_quest.glb, hammer_quest.glb, knife_quest.glb
  dist/bundle.js        esbuild bundle (three + rapier + core + app)
  server.mjs            static file server
  README.md             this file
ANATOMY.md              data model, organ rules, query API, limits, licences (repo root)
site/                   static deploy bundle (index.html, dist, assets, worker.js)
site_manifest.json      Sites deploy manifest (entrypoint site/worker.js, assets site/)
```

## Controls

**In VR (Quest 3S):** hold **right squeeze** near a floor weapon = pick it up into that hand;
let go = drop it. Hold squeeze near him = grab (chest, sleeve, jeans, hair, hand, shin); drag =
slam; let go = release / throw. **Right trigger** = weapon strike / bare-fist swing; **left
trigger** = left-hand strike / swing; fast real swings also hit. **Left Y = reset** (NPC + weapons
back to the start). **Left menu button** = settings menu. X-ray toggle: none (removed in v15).
Left stick moves, right stick smooth-turns. In-world panels show CONTROLS and the live ANATOMY
READOUT (+ TRAUMA lines). Start button is the audio unlock gesture.

**Desktop:** click a floor weapon = pick it up; click the NPC = right-hand knife stab / hammer
blow / bare-fist punch; Shift+click / right-click = left hand; **middle-click / F** = bare-fist
punch; R = reset (NPC + weapons); K = knockdown; H = head onto concrete; G = knife grip; C =
height calibration; M = settings menu; drag = orbit; wheel = zoom. `?autostart=1` skips the
overlay (used by tests). There is no X-ray key.

## How it works

1. **Skeleton**: `npc_anatomy_quest_full.glb` was built from the raw Z-Anatomy NPC by rotating it
   180° about Y (true chirality: faces -Z, anatomical left = -X) and weighting it to 15 bones named
   per the core's `DEFAULT_BONE_MAP`. Core `Left*` bodies sit at +X, so anatomical-left regions
   drive core `*R` bodies at -X. `NpcActor` passes `stature = 1.701 / 1.78` to the rig.
2. **Sync**: every frame `rig.update(dt)` runs physics, then `binding.sync()` copies the 15 body
   transforms to the 15 bones. Bones are world-space inside an identity root group.
   `NpcActor.update()` then calls `syncLayers()` (v15 item 2) so the skin, muscles, organs and
   fascia all draw from the same bone matrices in the same frame.
3. **Hits**: a ray hits `NPC_Body` at a triangle -> TA2-labelled surface part + region -> physics
   part. For a knife stab the same ray continues through `NPC_Organs` for the 0.30 m blade reach,
   collecting every organ group crossed. Rules live in `npc_organs.json` (see `ANATOMY.md`).
4. **Death**: the smallest fatal delay starts a clock on the actor; at 0 the ragdoll is knocked
   down and killed (`dead = true`, phase limp). Core deaths (hammer head trauma, blood loss) also
   count. The organ meshes are never shown since v15 (no X-ray view; archived in `xray-legacy/`).
5. **Trauma** (`damage.js`): each hit classifies into energy / impulse / peak force / contact time
   and a site (scalp, brow, face, lip, neck, chest, abdomen, back, arm, thigh, shin, hand, foot):
   fist → oval 8–9.6 cm bruise + swelling; hammer → striker-face round/doughnut bruise, depression,
   8–11 mm swelling, split/stellate laceration on bony sites; knife → no bruise, clean 30 mm slit,
   hilt ring only on full-depth thrust. Eyes (4 cm around each eye centre) never bruise or split.
6. **Skin effects** (`skinFx.js`): two 2048² CanvasTextures (bruises, blood) injected into
   `NPC_Atlas` after `map_fragment` (blood also makes the surface wet: roughness 0.16) and up to
   six vertex swellings/depressions in the vertex shader. Bruise colours follow real haemoglobin
   breakdown (red → purple-blue → green rim → green → yellow → fade) on a compressed clock
   (`BIO_SECONDS_PER_REAL_SECOND = 7200`: full 2 weeks in ~3 min).
7. **Blood flow** (`bloodFlow.js`): wounds bleed at researched rates (capillary 0.04–0.1, muscle
   0.25, organ vessels 0.3–0.8, carotid/femoral 5.8–6.0 mL/s pulsatile, never clotting). Rivulets
   are snapped to the skinned mesh, run down the surface under projected gravity, paint a wet
   trail into the blood texture, hop to the hand across the wrist, drip off undersides as 4 mm
   drops (g 9.81, terminal 7.6 m/s), splat or re-run on other body parts, and pool on the floor
   via `gore.blood.pool` with area = mL × 2.04e-4 (1.2 mm film). The vendor gore keeps impact
   splatter/decals/pools; its own site-bleeding is hidden so the only wound bleeding is BloodFlow.

8. **Hands (Task 3, `handModel.js`)**: each hand is one skinned mesh (788 tris, 1 material, 1 draw
   call) on a 26-bone OpenXR hierarchy (wrist, palm, thumb x4, index/middle/ring/little x5; +Z
   distal, +Y dorsal) with one 1024x1024 atlas (albedo / normal / roughness quadrants), knuckle
   creases, tendons, nails and a dark tactical cuff with a closed end. Poses: relaxed, grip
   (hammer), knife, fist. Each hand has a 512x512 RGBA8 trauma mask: R erythema/abrasions,
   G bruising (colour ages with the bio clock), B swelling (vertex displacement up to 6 mm),
   A blood (wet roughness 0.14). `HandTrauma` steps at 120 Hz: fist punch -> knuckle R/G/B,
   hammer -> left-hand grip R/G/B, knife -> blood A on the gripping hand (more for arterial
   wounds). `__game.reset()` clears both masks. API: `__game.hands()`.

9. **Bone mapping & ragdoll coupling (`ragdollCoupling.js`)**: all 15 NPC bones (torso: pelvis +
   chest; upper body: head, 6 arm bones; limbs: 6 leg bones) are mapped to the combat core's
   PD drives (kp, kd, tmax, torque ratio) with the 14 joint limits. Animated idle pose ->
   blend (0.24 s on a hit, 0.10 s on a knock-down) -> ragdoll -> recovery. While the rig gets
   up every physics body is clamped to 1.6 m/s and 5 rad/s, and the visual blend back to the
   animated pose is clamped to 6 rad/s per bone; a live check reports joints over their limits.
   API: `__game.coupling()`.
10. **Height calibration & scale normalization (`heightCalibration.js`)**: a pass at startup
   (2.5 s in VR) or while paused (key `C`) measures eye height (camera height above the floor)
   and arm span (widest distance between the two grips). Derived values: scale
   clamp(eye/1.66, 0.85..1.12), stature, reach (knife/fist/hammer rays), move speed, NPC
   stand-off, grab distance = clamp(span/2 - 0.10, 0.38..0.78 m). The NPC stays fixed at
   1.701 m (never scaled); its ratios follow the player height. API: `__game.calibration()`,
   `__game.calibrate()`, `__game.setPlayerMetrics()`.
11. **Combat core & trauma resolution (`combatResolver.js`)**: every stab / hammer / punch
   goes through one resolver: pre-pass hit detection, dedupe (same kind + hand + part +
   5 cm contact cell inside 0.10 s of game time = same hit, returns the first record marked
   duplicate and changes nothing), knife grip modifiers (forward/saber vs reverse/icepick:
   +10 % track, 1.25x bleeding, 1.15x impulse, 0.92x speed), directional impulse + one
   stagger call scaled by impulse and body part (head 1.3, chest 1.0, hand 0.35), and one
   trauma event per contact. Controls: `G` toggles the knife grip; API `__game.trauma()`,
   `__game.setKnifeGrip()`, `__game.toggleKnifeGrip()`.
12. **Settings menu + hand damage (`settings.js`, `main.js`, `index.html`, `handModel.js`)**:
   the Quest 3S left controller Menu button (three lines, WebXR button 7) opens a settings
   menu aimed with a controller ray and trigger. Desktop: the top-right burger button (three
   lines) or `M`; `Esc` / CLOSE closes. The menu has one toggle: **Hand damage ON/OFF**.
   OFF skips all hand trauma (bruises, swelling, blood on your hand model). ON keeps the
   current hand trauma and arms the future strength rule: with `strengthModifier >= 2.5`
   and a hard bare-knuckle punch (>= 8 m/s), `HandTrauma` destroys that hand (integrity 0)
   and the same punch hits the NPC harder (`NpcActor.strengthModifier` scales the fist
   impulse / damage). Strength modifiers are not in the UI yet; default strength 1.0.
   API: `__game.menu()`, `__game.openMenu()`, `__game.closeMenu()`, `__game.toggleMenu()`,
   `__game.menuButton()`, `__game.setHandDamage()`, `__game.toggleHandDamage()`,
   `__game.setStrength()`.
13. **Teeth system (`teeth.js`, `npcActor.js`)**: 28 individual Z-Anatomy teeth (14 upper,
   14 lower, left/right) with states intact -> cracked -> broken -> knocked out -> shattered.
   Only two sources damage teeth for now: (a) hammer hits in the mouth area (speed 2.0+;
   4.0+ breaks, 6.0+ knocks out, 8.6+ shatters the nearest tooth, neighbours step down),
   (b) punches at 6.2+ m/s (hard 7.6+ m/s; 9.2 m/s breaks on a hard single hit) with damage
   accumulating per tooth and per mouth area (left/centre/right, upper/lower) so repeated
   punches to the same teeth area spread damage and escalate to knock-out / shatter.
   Cracked/broken/missing/shattered teeth show dark overlays on the mouth (skinned to the
   head bone); knocked-out / shattered teeth throw ivory fragments through the gore system.
   Readout, HUD and `__game.teeth()` report each tooth and its state; reset restores all 28.
   The core body model's random placeholder tooth loss is disabled (`teethManaged: true`).
14. **Drive update pack (v3.1 + v4 + v4.1, merged)**: the v3.1 organ layer (skull, full skeleton,
   1,244 structures, 42 groups) and 44 deep fascia sheets are loaded from `npc_organs_v4.glb`
   and rebound to NPC_Body's skeleton; `__game.setFascia(true)` shows the fascia. `NPC_Organs`
   hit rules: a stab that only crosses bone / nerve / lymph / small gland still applies the neck
   or thigh vessel zone rule. **Face swelling** (v4): nine face zones (lids, nose, lips, cheeks)
   build swelling with repeat blunt hits; nose bridge bends/flattens; face bruise colour comes in
   after ~3 bio hours. **Bone-break hook**: `__game.onBoneBreak(part, severity, {restPoint})`
   swells the skin around that bone (swell slots 6 → 10). **`?skin=solid`**: v4 one-piece skin
   (blotchy torso colours / soft face, off by default; `__game.skinInfo()`, `__game.face()`).
   **v4.1 blood realism**: gore decals/pools use a lit wet `MeshPhysicalMaterial` (clearcoat,
   IOR 1.36, per-decal material, normal map from the alpha), dry on their own clocks (pools stay
   wet ~1 min, then dry ~5 min; fed pools stay fresh); the real-mesh blood overlay is a wet
   clearcoat physical material; drops and splat sprites have a glossy hot spot. API:
   `__game.face()`, `__game.onBoneBreak()`, `__game.setFascia()`, `__game.fascia()`,
   `__game.skinInfo()`.

## Run / build / deploy

```
node game/server.mjs 5173            # local: http://127.0.0.1:5173/
cd game && npm run build             # rebuild dist/bundle.js (esbuild)
# redeploy the static site: copy game/index.html, game/dist/bundle.js and the 10 used
# assets (see site/assets) into site/, then sites deploy (manifest site_manifest.json)
```

Site ID and URLs are stored in `work/site.json`; the live site is deployed to the **preview**
environment (`https://the-cell-vr-anatomy-test-9q9hlr-preview.freebuff.site`, published).

## Verify

```
node game/server.mjs 5173 &
export LD_LIBRARY_PATH=$(find /tmp/pwlibs2 -name "*.so*" -printf "%h\n" | sort -u | tr '\n' ':') FONTCONFIG_FILE=/tmp/pwlibs2/fonts.conf
/tmp/pw/bin/python tools/verify_vr.py                                   # local: 53/53 pass
/tmp/pw/bin/python tools/verify_trauma.py                               # local: 48/48 pass
/tmp/pw/bin/python tools/verify_hands.py                                # local: 30/30 pass (Task 3)
/tmp/pw/bin/python tools/verify_next3.py                                 # local: 65/65 pass (task set 2)
/tmp/pw/bin/python tools/verify_settings_teeth.py                         # local: 42/42 pass (settings + teeth)
/tmp/pw/bin/python tools/verify_v4_merge.py                               # local: 24/24 pass (v3.1 organs/fascia + v4 + v4.1)
GAME_URL=https://the-cell-vr-anatomy-test-9q9hlr-preview.freebuff.site SHOTS_DIR=previews/live /tmp/pw/bin/python tools/verify_vr.py        # live: 53/53 pass
GAME_URL=https://the-cell-vr-anatomy-test-9q9hlr-preview.freebuff.site SHOTS_DIR=previews/live_trauma /tmp/pw/bin/python tools/verify_trauma.py  # live: 48/48 pass
GAME_URL=https://the-cell-vr-anatomy-test-9q9hlr-preview.freebuff.site SHOTS_DIR=previews/live_settings_teeth /tmp/pw/bin/python tools/verify_settings_teeth.py  # live
```

`verify_trauma.py` checks: shader hook compiled; fist numbers (63.7 J, 19.1 N·s, 2.0 kN, 9 ms),
oval bruise radius/swelling; HUD TRAUMA lines; bruise colour timeline at 0/10/40/110/150/220/640 h
(red → blue-purple → purple with green rim → green → yellow → resolved); eye zone immune to fist
and hammer (no bruise, cut or wound after 30 bio hours); hammer vs fist peak force and contact on
bone (shin), round striker-face bruise, knife = slit + bleeding only; swelling uniforms; forearm
stab (rivulets in 0.6 s, drops land, pools form, paint ops, emitted ≈ rate × time); carotid stab
(5.8 mL/s, spurts, drops, pools, emitted ≈ 5.8 × 4 s); hammer shin laceration; clotting ramp
(0.012 mL/s → slows by 60 s → 0 by 120 s); reset clears everything; no page/console errors.
Screenshots: `previews/trauma/bruise_10h_red.png`, `bruise_40h_purple.png`,
`bruise_110h_green_rim.png`, `bruise_150h_green.png`, `bruise_220h_yellow.png`,
`blood_stab_forearm.png`, `hammer_shin_lac.png`, `blood_arterial_neck.png`.

The script checks boot, anatomy counts, labels/queries, chirality (left/right organs), heart ->
death in 1.0 s, Left ventricle, brain -> death, eye stab -> brainstem death, shallow eye stab ->
blindness only, liver/lung/spleen clocks, kidney/stomach (non-fatal), hammer head -> death,
knockdown/reset, X-ray, overlay buttons, mouse stab/hammer with readout, X key, no page errors
and no failed requests. Screenshots: `previews/vr_idle.png`, `vr_hit.png`, `vr_xray.png`,
`vr_dead.png`, `vr_overlay.png`, `vr_desktop.png` (and `previews/live/` for the deployed site).

## Not verified

No real Quest 3S / Meta Quest Browser run was possible here: WebXR entry, controller rays, swing
detection, the right-stick fist toggle, in-world panel legibility and 72 fps performance are
code-reviewed/budgeted only. Headless SwiftShader fps numbers say nothing about the headset.
The Quest Touch Plus Menu button mapping (buttons[7]) and the VR settings-panel ray selection
(trigger on hand damage / close) are code-reviewed only; the desktop menu, toggle and world
panel build are tested in the browser. The v4 one-piece solid skin (`?skin=solid`) is tested
for load, UV binding and skinFx painting only; its look (soft face, blotchy torso colours) is
not tuned. The v2/v3 full-body rebuild (`NPC_Body` 65k mats, `NPC_Skin` region layer) is not
used: it has no UV atlas, which breaks the bruise/blood skin textures. Audio output was not listened to. Bleeding/weapon feel
(haptic strength) is not device-tested. Strength modifiers are not added yet; only the
`strengthModifier` hook and hand-destruction rule are in place and tested via the API.


## v24 — new knife, hand grip, blade hitboxes, embedded seams, per-triangle cloth

- New knife: procedural chef knife in `src/weaponModels.js` (`buildKnife`): pakkawood handle with
  three rivets, steel bolster, 21.6 cm steel blade with bevel, small environment map for the steel.
  `assets/knife_real.glb` is no longer loaded. The hammer stays `hammer_quest.glb` (env map,
  roughness 0.42).
- Grip: the weapon is a child of `slot.handMount`, the same grip frame as the hand model
  (`weaponGripPose`). The handle axis runs from the heel of the palm to the thumb web; the knife edge
  faces the palm. `weaponPoints()` gives the world blade base, tip, heel and direction (or the hammer
  head centre) from the tracked hand pose, and the hit tests use those exact points.
- Knife and hammer hits: 7 blade samples from base to tip are swept from the previous pose to the
  current pose (`bladeSweep`). A hit where the motion runs along the blade is a stab; a lateral
  sweep is a slash (`slashRay`); the hammer uses a swept head sphere plus `hammerRay`. Stab / slash
  cooldown 0.22 s, hammer 0.26 s.
- Seam: a stab embeds the blade (`knifeEmbedStart` / `knifeEmbedFollow` / `knifeEmbedEnd`). While
  embedded, the tip follows the hand: pushing along the blade goes deeper, a sideways draw lets the
  blade slip back a little and widens the cut. The cut follows the tip through skin, fat and muscle
  in body rest space; the cloth above the blade is cut by the same draw. The blade leaves the body
  when the tip is more than 7.5 cm outside the body shell for 0.1 s.
- Slicing layers (`_flayRemoveBand`, `_flayCutSegment`, `_flayCutLine`): stab = slit along the blade
  (skin always; fat when the tip is 1 cm past the muscle surface; muscle from 2 cm); slash = band
  along the swing, outermost layer first; hammer = local hole in the outermost layer. `reset()`
  restores all indices.
- Cloth: per-triangle removal on hoodie and shorts panels (no whole-panel preset tear; `_tearPanel`
  stays as a test helper). Knife = slit, hammer = local hole (force >= 3), fist = hole only at
  force >= 11. Cloth pull: shirt (chest / upper arm) and shorts (pelvis / thigh) stretch with the old
  soft patch; tear limits 0.25 m torso (0.30 collar, 0.16 sleeve) and 0.21 m shorts. A harder pull
  rips the held patch off: those triangles become a falling rag mesh (max 24), the torn spot holds
  no fabric until release, and the rest of the fabric un-stretches.
- Hooks: `weaponGrip(kind, side)`, `flayCut`, `knifeEmbed()`, `knifeFollow(p)`, `knifeEmbedEnd()`,
  `clothCut(p, dir, opts)`, `rags()`.
- Dev checks (synthetic hands, headless Chrome on the dev server):
  - belly stab: stab lands at the chest/belly, skin 2 / fat 2 / muscle 64 tris removed at entry,
    cloth slit 2 tris; 3 push steps -> depth 0.057 m, muscle 113; 7 sideways steps -> depth 0.035,
    lateral 0.093 m, halfWidth 0.037, seam 0.161 m, skin 6 / fat 4 / muscle 263, cloth 8 tris,
    7.5 ms per step.
  - chest slash (1.3 m/s): 1 slash, skin 4 tris (outermost layer), cloth slit 8 tris (torso + sleeve L).
  - hammer swing (3.6 m/s): cloth hole 12 tris, skin 12 tris.
  - chest pull: tear at 0.252 m, 17 tris of hoodie torso, rag falls and rests on the floor
    (y 0.008), a second grab on the same spot holds no fabric.
  - shorts pull: tear at 0.224 m, 24 tris of shorts hip.
  - `reset()`: cloth 0, rags 0, flay 0, no stale tear.
- Screenshots: `previews/v24_grip_test2.png`, `v24_stab_drag2.png`, `v24_cloth_tear2.png`,
  `v24_shorts_tear.png`.
- Not checked / limits: no real Quest 3S run. Hole edges are triangle-edged. The rag has no cloth
  physics (it falls as a rigid patch). Layer depth is measured from the muscle-mesh hit point and
  loose cloth is assumed ~4 cm above it. A slash cuts only the outermost layer per pass. Cloth cut
  and tear tests use rest-space triangles, so they assume the body part is near its rest pose.

## v25 — real-recorded punches, slams and the supplied vocal reactions

- The synthesized combat-core impact audio is gone. `NpcActor` creates the gore system with
  `audio: null` (no second, synthetic impact play) and passes a new sound director
  (`src/combatSound.js`, `createCombatSound`) as `audio:` to `createHitReactionSystem`.
- Every sound is a real recording under `assets/audio/` (4.0 MB, 102 files, all fetched with
  same-origin `fetch` + `decodeAudioData` once the AudioContext exists):
  - `sfx/` — 58 one-shot WAVs (44.1 kHz mono, peak -1 dBFS) cut from Freesound CC0 recordings
    (Kinoton face punches / power kicks, CLARKS body blows, wrestler mat slams, bone cracks,
    knife stab, slicing flesh, gushing flesh, punch / slap takes, body-fall thuds), Mixkit
    free-license SFX (short punch, boxing-glove punch, boxer hit, hard quick punch, strong punch
    impact, slap/clap, falling hit, sand fall, body cutting impact, knife slice, saber cut, sword
    cutting flesh, blood splash) and vinish.dev CC BY 4.0 impacts (heavy hook, body kick, quick
    jab, body hit, slap, body fall, ground slam). Credits: `assets/audio/CREDITS.md`.
  - `voice/` — 44 clips in 12 categories from the 40 working Vocaroo links: `slap` (2),
    `head_light` (3), `head_hard` (3), `body_hard` (4), `body_soft` (3), `stab` (4), `ribs` (2),
    `limb` (6), `picked_up` (3), `grabbed_injured` (4), `severed` (4), `choked` (6 takes split
    from the two long choking recordings at their pauses). Trimmed to the active sound, high-pass
    70 Hz, matched to -18 dBFS active RMS, limited at -1 dBFS, 48 kHz mono MP3 128 kbps.
    The 4th `head_hard` link (`1n2HrP30MVcq`) returned HTTP 404, so only 3 clips exist there.
  - `manifest.json` — bank lists, layered recipes (layer gain, playback-rate range, delay jitter)
    and per-category vocal gains.
- Layering (`combatSound.sfx`): each recipe mixes 1-4 recordings with a no-repeat bag per bank,
  rate jitter (slow hits are pitched down) and small layer delays. Recipes: `punch_light`,
  `punch_med`, `punch_hard`, `head_light`, `head_hard`, `slap`, `body_hit`, `body_hit_hard`,
  `hammer`, `stab`, `slash`, `slam_hard`, `slam_soft`, `bone`, `wet`. A DynamicsCompressor
  (-7 dB, 3.5:1) and master gain sit after the SFX and voice buses.
- `NpcActor` arms a transient hint before each rig call (`arm({kind:'punch', speed, gloved})`,
  `stab`, `slash`, `hammer`), which `playImpact` consumes. Mapping:
  - bare fist, head: `palm` or speed < 3.0 / impulse < 9 -> `slap` SFX + `slap` voice;
    speed 3.0-6.3 -> `head_light`; speed >= 6.3 or impulse >= 26 -> `head_hard`.
  - bare fist, chest / pelvis: speed >= 6.0 or impulse >= 22 -> `body_hit_hard` + `body_hard`;
    medium -> `body_hit` + `body_soft`; light -> `body_hit` + `body_soft` (soft).
  - limbs / blocks: `punch_light` / `punch_med` / `punch_hard` only (no voice).
  - hammer: `hammer` recipe; head -> `head_hard` / `head_light`; torso -> `body_hard` /
    `body_soft`; limbs -> `body_soft` (soft). Fractures add `bone`.
  - knife stab: `stab` (+ `wet` when deep); torso / head -> `stab` voice; deep limb hit ->
    `severed`. Slash: `slash` (+ `wet`); neck, deep torso or deep limb slash -> `severed`; other
    torso / head slash -> `stab`.
  - rig events: `fracture` -> `bone` + `ribs` (joint `ribs`), `head_hard` (joint `skull`),
    `limb` (arm / leg joints; rate 0.94 for legs, 1.04 for arms); `joint` state `dislocated` ->
    soft `bone` + `limb`; `ribcrack` -> `bone` + `ribs`.
  - cushions (`cushionImpacts._afterStep` -> `sound.playCushion`, strongest contact of the frame
    flushed in `update`): closing < 2.4 -> `slam_soft`, >= 2.4 -> `slam_hard`; head >= 3.0 ->
    `head_light`, >= 5.4 -> `head_hard`; torso >= 1.5 -> `body_soft`, >= 3.4 -> `body_hard`.
  - grips (`handCombat`): lift (feet off the floor) -> `picked_up` once per grip; grab on a part
    with a broken / dislocated joint or an open wound -> `grabbed_injured`; sustained head / hair
    hold -> `choked` after 0.75 s, then every 1.7-2.9 s (takes played up to 2.6 s).
  - organ pulling (`organPull.PainAudio.hook`): squelch / pop -> `wet` (+ `stab` for the pop);
    scream -> `severed` or `stab`, groan / whimper -> `stab`. The synthetic PainAudio code stays
    only as a fallback for when no real clip is decoded.
- Voices: per-category priority (slap / head_light / body_soft 1, picked_up / grabbed_injured 2,
  head_hard / body_hard / limb / stab / choked 3, ribs / severed 4), cooldowns 0.7-1.6 s, a
  0.10 s minimum gap, no immediate repeats (shuffled bag per category), fade-out of the old clip
  (70 ms) when a higher-priority reaction interrupts.
- `server.mjs`: MIME types for `.mp3`, `.wav`, `.ogg`, `.m4a`, `.flac`.
- Test / debug hooks: `__game.sound()`, `soundLog(n)`, `soundReady()` (promise), `unlockAudio()`,
  `voice(cat, opts)`, `sfx(recipe, opts)`, plus `actor.sound.arm/playImpact/playCushion/vocal/sfx`.
- Build script: `the-cell/work/audio_v25/build_audio.py` (numpy + imageio-ffmpeg) rebuilds the
  voice clips, SFX cuts, `manifest.json` and `CREDITS.md` from `work/audio_v25/{voice_raw,src}`.
- Dev checks (headless Chrome, dev server on port 3001, paused loop, `__game.advance`):
  - all 102 audio files fetched (HTTP 200) and decoded, 0 errors, AudioContext `running`.
  - all 12 voice categories returned clips from `__game.voice()`; two calls in a row never
    returned the same clip. All 15 SFX recipes returned 1-4 layers.
  - `punchRay` head at 2.4 / 4.8 / 7.6 m/s -> `slap` + `slap`, `head_light` + `head_light`,
    `head_hard` + `head_hard`; chest at 4.6 / 7.6 -> `body_hit` + `body_soft`,
    `body_hit_hard` + `body_hard`.
  - `hammerRay` head 7.2 -> `hammer`, `head_hard`, fracture `skull` -> `bone`, `head_hard`;
    chest 8.0 -> `hammer`, `body_hard`, fracture `ribs` -> `bone`, `ribs`; arm 7.6 -> fracture
    `shR` -> `bone`, `limb`, `hammer` (impact voice skipped: limb voice has higher priority).
  - `stabRay` chest 5.0 -> `stab`, `wet`, `stab`.
  - `slashRay` 7.0 across the arm (hit `uarmL`, cut 0.32 m, fracture `shL`) -> `bone`, `limb`,
    `slash`, `wet`, `severed`.
  - `rig.applyHit` chest 60 N·s weapon -> `stab`, `stab`, rib crack -> `bone`, `ribs`.
  - cushion: `playCushion` chest 4.2 / 1.9, head 6.0 -> `slam_hard` + `body_hard`,
    `slam_soft` + `body_soft`, `slam_hard` + `head_hard`; `toss()` with real-time steps ->
    `slam_soft` x3 + `slam_hard` (maxClosing 3.22 m/s, no stun/KO).
  - grabs with synthetic hands: chest grip + lift -> `picked_up` (then `slam_hard` on the drop);
    fractured ribs + chest grip -> `grabbed_injured`; hair grip held 0.9 s -> `choked`.
  - organ hook: squelch -> `wet`, pop -> `wet`, `stab`, scream -> `severed`.
  - no page errors; the only failed request is the pre-existing `favicon.ico` 404.
- Not checked / limits: the audio was not listened to (headless browser only); no real Quest 3S
  run. Freesound files are the 128 kbps MP3 previews (originals need a login). There is no gib
  system, so `severed` plays on deep limb / neck slashes and organ screams. Squelch / pop now
  also use real clips. `picked_up` / `choked` are triggered by the player-hand grip code, not by
  the behaviour-driven NPC grabs. Cushion sounds repeat at most once per 0.10 s.

## v26 — updated anatomy dummy (new face, real teeth, teeth system live, more organs)

- New source file: `work/npc_in_v26/anatomy_dummy_v26.glb` (Drive upload, 4.78 MB, one
  self-contained file: 388 nodes, 335 meshes, same 52 joints as before). Baked by the new
  single-source baker `work/v26_bake_dummy.py` (replaces the base + add-on `v20_bake_dummy.py`);
  scale / offset come from the body skin meshes only, so the height stays 1.701 m and the joint
  positions stay the same.
- New head: `skin_face` (3,315 v, 6,400 tris, skinned head .878 / jaw .121 -> baked as one rigid
  `joint_head` skin part), real eyelids (2 upper + 2 lower), 2 eyeballs / sclera (2 x 135 v;
  the old 1.30x / 19.5 mm eye hack is removed), 12 new facial muscles / fat pads, gums, maxilla,
  mandible parts. `skin_eyebrow_L/R` and `organs_iris_L/R`, `organs_pupil_L/R` are not baked:
  the 2D brow decals (`NpcFace`) and iris / pupil discs (`NpcGaze`) draw them.
- 32 individual `skeleton_tooth_*` meshes are now in the parts table as category `teeth`
  (`npc_dummy_parts.json`: 114 parts = 52 muscle + 30 finger + 32 teeth), so `TeethSystem`
  works (32 teeth present; the v19–v25 dummy had 0).
- Organs: 26 new meshes -> 35 organ parts. New organs map to old groups where possible; 9 new
  groups in `npc_dummy_organs.json` (`EXTRA_GROUPS` in the baker): `diaphragm`, `esophagus`
  (no fatal), `aorta` (fatal 1.0), `vena_cava` (fatal 2.0), `pulmonary_veins` (fatal 2.0),
  `iliac_vessels`, `renal_vessels` (fatal 6.0), `ureter`, `urethra` -> 51 groups. New facial
  muscles are labelled in `MUSCLE_NAMES`.
- Runtime constants retuned: `npcGaze.js` (EYE_CZ -0.07955, EYE_R = 0.0178, EYE_LIFT 0.0018,
  IRIS_R 0.0098, GAZE_X 0.0065, GAZE_Y 0.0040), `npcFace.js` (BROW = 0.0366, 1.6320, -0.1064,
  w 0.050, h 0.014, yaw 0.30; MOUTH unchanged), `damage.js` (EYE_C z comment -0.0796).
  Finger skin is still 8,760 verts appended last in `NPC_Skin` / `NPC_Body`; `npcActor.js` is
  unchanged.
- Dev checks (headless browser, dev server): load with no JS errors; teeth 32/32, fingers 30,
  cloth 7 panels, gaze / face bound; brow / eye / cheek punches from the front (eye spared),
  face zones and new facial muscle labels hit; mouth punches crack / knock out / shatter teeth;
  `stabOrgan` hits the new organs (aorta, vena cava, diaphragm, pulmonary veins, appendix,
  oesophagus, urethra, trachea, thyroid, small intestine) and old ones; organ pull still works
  end to end (heart stab -> stomach pulled out, scream, 1 organ out); cloth cut and flay work.
- Preview deployed and checked live (`?v=26live`, bundle sha256 `899fd608…`, GLB sha256
  `0941af1e…`): anatomy 114 parts / 35 organs / 51 groups, teeth 32, mouth punch cracks a tooth,
  new organ stabs hit, face close-up viewed. Details: `the-cell/work/v26_MANIFEST.md`.
- Not checked / limits: not viewed on a real Quest 3S (desktop browser only); the brow / gaze
  constants are tuned to this dummy head and need re-measuring if the head mesh changes again.

## v27 — round peel holes (local skin / fat triangle refinement)

- Before, `_flayRemove` removed whole triangles by centroid, so a peel hole in the skin / fat
  (large triangles: skin edges up to 7 cm, fat up to 28 cm) was a 4-5 sided polygon, and knife
  slits had the same angular chain edge.
- `npcActor.js` v27 helpers: `_flayEditor(obj)` appends midpoint vertices (rest position,
  normal, averaged colour / uv, merged skin weights) to growable copies of all vertex
  attributes. `_flayRefine(obj, makeTest, r2)` removes triangles wholly inside the hole, keeps
  triangles whose bounding sphere misses the hole, and splits crossing triangles 1 -> 4 with
  shared midpoints until edges are <= 4 mm (max depth 7); then the centroid decides.
- `_flayRemove` (hammer / peel circle) and `_flayRemoveBand` (knife slits) use `_flayRefine` for
  the skin and fat layers. Muscles keep the old centroid loops and the triangle -> part map.
- `_flayInit` snapshots the original skin / fat vertex attributes; `_flayReset` restores the
  index and the attributes, so `reset()` removes all refinement vertices again.
- Dev checks: 55 mm chest peel (3 flays) -> skin 567, fat 528, muscles 14 leaf triangles (was
  5 / 5); about 20-30 ms per layer; hammer blow 7.5 m/s -> 1,921 skin triangles, 58 ms; knife
  stab band 30 cm -> skin 2,291, fat 1,862, muscles 254; slit cut 478 skin triangles, 39 ms.
  Punch labels stay correct after the muscle peel; reset restores exact original vertex and
  triangle counts; no JS errors; skinning and pose look right (screenshots `v27_*.png`).
- Not checked / limits: not viewed on a real Quest 3S; peel cost is 10-60 ms JS per layer on the
  VM (not measured on the headset CPU); the edge shows 4 mm steps at 30 cm camera range.
  Details: `the-cell/work/v27_MANIFEST.md`.

## v28 — fixed NPC hands + VR feel pass (grabbing, pickups, punching, weapons)

- Hands (dummy): in the v26 GLB both arms carried a hand of the wrong side (mirrored).
  `work/v26_bake_dummy.py` now mirrors each hand part (skin + skeleton, x about the wrist bone)
  with flipped winding / normal x, mirrors `FINGER_REST`, and shifts the hand seat bone with the
  hand mesh. Re-baked: GLB 5,276,676 B, sha256 `c908b0f1…` (was `0941af1e…`); vertex and
  triangle counts unchanged; 114 parts, 35 organs / 51 groups, fingers 8,760 verts / 30 bones.
- Hands (runtime, `npcActor.js`): `_handRoll` turns each hand bone about its own finger axis
  so the palm faces the nearest point of the spine (pelvis -> head); the palm is projected into
  the plane perpendicular to the fingers first, with a palm-down fallback when the fingers point
  straight at the spine (a punch). The roll runs every frame after the physics wrist sync (full
  weight; the wrist physics body spins freely). The thumb fold sign in `_fingerUpdate` is
  flipped for the mirrored hands. Guard fists now show knuckles out and the palm toward the
  face; thumbs fold inward (`v28_guard_fists*.png`, `v28_guard_fist_zoom.png`).
- Feel pass (numbers from two web research reports on VR interaction):
  - hit-stop: a landed blow slows the NPC simulation to 0.15x for 35-100 ms (fist / knife /
    hammer by hit weight; the player's hands and camera are never slowed). `NpcActor.hitStop`,
    `HandCombat._impactFeel`, `triggerAttack`.
  - haptics per strike: fist 16-30 ms, knife 22-32 ms, hammer 55-80 ms, plus a softer second
    pulse 35 ms later; pickup 0.5 / 45 ms, drop 0.25 / 20 ms, hover tick 0.18 / 14 ms.
  - grabbing: `HandCombat.requestGrab` keeps a slightly early squeeze for 0.18 s and grabs by
    itself when the hand is slow (< 1.6 m/s) and inside range.
  - pickups: the nearest free floor weapon within 0.50 m of a hand glows and ticks once; the
    picked weapon blends 0.09 s (ease-out) from its floor pose into the hand; a squeeze-end
    within 0.15 s of the pickup does not drop it.
  - weapons: additive swing trail behind the blade / hammer head (12 samples, 0.10 s, gated
    above 1.8 m/s tip speed, brighter with speed).
  - test hook `__game.feel()` -> `{hitStop, hover, near, seat, trail, grabRetry}`.
- Dev checks (final bundle `68af2855…`): palm-to-spine target met every sampled frame in the
  guard (`palm dot target = 1.000`, 16 samples over 1.4 s); hover glow / tick, seat blend,
  punch and hammer hit-stop (0.032 / 0.036 s, back to 0 after 0.25-0.3 s), late-grab retry
  (false + 0.18 s -> auto grab chest), trail samples / fade / clear, teeth 32, fingers 30,
  elbow verts 1,812, no JS errors.
- Not checked / limits: no real Quest 3S (haptics were not felt; hover / seat tested with
  synthetic hands only); the knife hit-stop was not landed by a synthetic cut (same code path
  as hammer / fist); the trail look on screen was not viewed; the wrist still bends at the
  rigid hand / forearm seam in extreme poses. Details: `the-cell/work/v28_MANIFEST.md`.
