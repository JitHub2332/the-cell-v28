# THE CELL — full game source drop (one link)

This site is the single, complete source hand-off for THE CELL VR anatomy game.
It holds every source file needed to rebuild, run and check the game, plus this README.
Nothing else is included: no previews, no screenshots, no scratch files, no node_modules, no build output.

State of this drop: **v17** (clean symmetric SDF body with kneecaps, narrow nose, closed groin and buttocks; fat + muscle shells from the same SDF; school hands; no arm webs; dislocated shoulders stop windmilling) on top of **v16** (clean body, school hands, tracking eyes, sweat) and **v15 item 2** — the muscles, organs, skeleton and fascia hidden under the
skin now share the skin's skeleton and weights and are clamped inside the skin, so nothing shows
through it; **v15 item 1** — the see-through X-ray view is removed (archive in `xray-legacy/`)
and **Y on the left Quest 3S controller resets** the NPC and both weapons to the start; on top of
**v14 hold-to-hold grip + smooth locomotion / turn**, **v13 weapon pick-up**, **v12 skin mesh
rebuild** and **v11 DOPAMINE behaviour + hand combat**. The knife and the hammer lie on the floor
by the door; either hand can pick them up and drop them again; the NPC body mesh is one continuous
body (updated 2026-12-19). Main game file version 17, preview build.

Contents at a glance:
- `README.md` / `README.html` — this document (how to run, architecture, every function).
- `game/` — the complete game: `src/` (16 ES modules), `vendor/` (Freebuff Combat Core), `assets/`
  (3D models, anatomy data, rig metadata), `index.html`, `package.json`, `package-lock.json`,
  `server.mjs`, `README.md`.
- `xray-legacy/` — archive of the removed X-ray see-through view (`README.md` + `xrayMode.js`).
  Not loaded by the game; kept so the view can be reused later.
- `tools/` — asset builders and headless browser verification scripts.
- `work/` — skin-repair scripts: v12 rebuild (`skin_parts.py`, `assemble_skin.py`, `skin_tools.py`,
  `remesh_skin.py`, `pose_test.py`, `compose_test.py`) and the earlier v10 scripts
  (`build_skin_final.py`, `build_skin_fix.py`, `patch_weights.py`).

## 1. Newest game updates (exact state of this drop)

### v17 — clean symmetric SDF body, kneecaps, narrow nose, closed groin, fat + muscle shells, stable shoulders (2026-12-19) — the newest change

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

### v16 — clean body, real hands, tracking eyes, hair texture, sweat when a weapon is near (2026-12-19)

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

### v15 — item 2: muscles, organs, skeleton and skin move as one; nothing pokes out of the skin (2026-12-19) — the newest change
- **One rig for every layer:** `NPC_Skin` (solid skin, 62,217 tris), `NPC_Body` (muscles, 26,506
  tris) and `NPC_Organs` + `NPC_Fascia` (skeleton, organs, fascia: 79,937 + 9,954 tris) are
  skinned to the same 15-bone skeleton and bind matrix. `NpcActor.update()` calls the new
  `syncLayers()` after the behaviour step (`root.updateMatrixWorld(true)` + `skeleton.update()`),
  so all four meshes read the same bone matrices in the same frame.
- **Skin weights on the inner layers** (`work/patch_inner.py`): every muscle, organ and fascia
  vertex takes the weights of the closest point on the solid skin (barycentric blend of the 3
  skin verts -> top 4 joints). Before, the inner layers used their own weights (22-26 % of verts
  changed by more than 0.25).
- **Nothing outside the skin** (`work/clamp_inner.py`): every vertex that stuck out of the outer
  skin surface was pulled back under it (up to 4.5 mm below the outer skin, light halo smoothing
  first, then plain projection). Outside verts in the rest pose, before -> after: muscles
  5,376 -> 107, organs 6,519 -> 154, fascia 2,681 -> 25 (max poke before 45-63 mm). The rest sit
  3-5 mm under the skin at hairline shell seams (neck, wrists, crotch). Normals recomputed; the
  GLBs were patched in place (same size).
- **Files:** `assets/npc_anatomy_quest_full.glb` (patched `NPC_Body`), new
  `assets/npc_organs_v4.glb` (patched `NPC_Organs` + `NPC_Fascia`, loaded by `main.js`;
  `npc_organs_v3.glb` stays as the old copy), `assets/npc_organs.json` (part centroids / bboxes
  moved with the mesh: 391 of 1,244 parts shifted; compacted to 622 KB). Backups:
  `work/backup_inner_v3/`.
- **Pose check** (`work/pose_check.py`, linear-blend skinning with the real 15-bone hierarchy;
  outside verts old -> new): pose 0 (elbows 95°, knees 95°, arm raised 70°, hip 55°, chest twist
  25°, neck 35°): muscles 16.6 % -> 0.9 %, organs 13.0 % -> 0.9 %, fascia 44.3 % -> 1.2 %;
  pose 1 (arm raised 110°, arm across 70°, hip 45°, chest back 30°, knee 50°, head tilt):
  muscles 21.1 % -> 3.1 %, organs 15.6 % -> 1.8 %, fascia 51.1 % -> 1.9 %.
- **Layer state (desktop Chromium):** skin drawn; muscles `colorWrite=false` (hit mesh only);
  organs and fascia hidden. Revealed by hand in the console, the écorché muscles and the skeleton
  + organs sit inside the skin silhouette; the normal skin view is unchanged. Knife stab through
  the chest still reports sternum, left lung, heart, radiate ligament; thigh stab hits 1 organ;
  the wound bleeds.
- **Test API:** `__game.inner()` -> `actor.layerSummary()`: per layer `{mesh, tris, verts,
  visible, drawn, skinned, skeletonShared, bindShared, renderOrder, colorWrite}`, plus
  `allShareSkeleton`, `skinSolid`, `skeletonBones: 15`.
- **Still open:** a few residual verts can poke through the hairline seams in extreme poses (~1-3 %
  at a 110° arm raise); the clamp flipped some tris on hidden inner faces (muscles 637, organs
  4,072, fascia 286); no Quest 3S hardware test yet.

### v15 — item 1: X-ray removed (archived) + left-controller Y reset (2026-12-19)
- **X-ray removed:** the see-through view is gone from the game. VR right-hand empty squeeze never
  changes the view; the desktop `X` key is removed; `actor.setXray()` / `toggleXray()` and
  `__game.toggleXray()` are stubs that return `false`; `snapshot().xray` is always `false`;
  `__game.xrayLegacy` is `false`. The organ mesh stays loaded and hidden (knife stabs still
  ray-test it). `organMesh.visible` is always `false`, the skin always solid.
- **Copy kept:** `xray-legacy/xrayMode.js` holds the exact v14 `setXray` / `toggleXray` code and
  the three `main.js` hooks; `xray-legacy/README.md` says how to restore it. The see-through body
  asset itself (`NPC_Organs` + `NPC_Fascia` in `game/assets/npc_organs_v3.glb`) is unchanged.
- **Reset button:** Y on the **left** Quest 3S controller (`buttons[5]` of the left `xr-standard`
  gamepad, handled in `handleXRInput`) calls `resetAll('Y')`: `handCombat.reset()`,
  `actor.reset()`, `resetWeapons()`, `resetLocomotionVelocities()`, readout / HUD / help / status
  redraw and a `reset` flash. Edge-triggered with `resetLatch`: hold Y = one reset until release;
  Y is ignored while the settings menu is open. Left menu button (`buttons[7]`) still opens and
  closes the settings menu. Desktop `R` and `__game.reset()` call the same `resetAll`.
- **Test API:** `__game.xrButton(hand, index, pressed)` simulates a button edge and returns
  `{ hand, index, pressed, menuOpen, latch }`; `__game.resetButtons()` clears the latches.
- **Checked (desktop Chromium):** empty squeeze on both hands and the `X` key leave the X-ray off
  (organ mesh hidden, skin visible); Y on the left controller resets a dead, armed NPC (alive,
  `hitLog` 0, knife and hammer back at the door, hands bare fists); a second press without release
  does not reset; release + press resets again; right-hand button 5 and left-hand button 4 do
  nothing; menu button still works; `R` still resets; 0 console errors. NOT checked: Quest 3S
  hardware.

### v14 — Hold-to-hold grip, smooth locomotion and smooth turn (2026-12-19)
- Grip is hold-to-hold like BONELAB (never a toggle): hold squeeze near a floor weapon = pick it
  up, let go = drop; hold squeeze near him = grab / lift, drag = slam, let go = release / throw.
- Smooth locomotion on the left stick and smooth turn on the right stick (snap turn removed).
- Weapon swings work from any angle through `handCombat._strikesAndPush`; `toggleFist()` only
  returns the weapon name; `updateHands()` is a no-op.
- Known open bug carried into v15: rays along ±x through the chest on `NPC_Body` return 0 hits, so
  some lateral / rear weapon strikes miss (fix planned with the weapon physics work).

### v13 — Knife and hammer lie on the floor by the door; hands can pick them up (2026-12-19) — the newest change
- The knife and the hammer no longer start in the hands. They lie flat on the floor in the door
  recess (`WEAPON_SPOTS` in `src/main.js`: knife at x 0.72, z 2.16; hammer at x 1.18, z 2.18;
  door face at z 2.44). Both hands start as bare fists (`weaponName: 'fist'`).
- Pick up / drop: VR squeeze near a weapon on the floor = pick it up into that hand; squeeze
  again (away from the NPC) = drop it on the floor below the hand, inside the room walls.
  Desktop: click a weapon on the floor = pick it up (knife to the right hand, hammer to the left
  hand). A click on the NPC uses what the right hand holds: knife = stab, hammer = hammer blow,
  empty = bare-fist punch; Shift / right-click uses the left hand the same way.
- Right stick click (VR) drops the right-hand weapon and returns to bare fist. `reset()` / R puts
  both weapons back by the door.
- Test API: `__game.weapons()`, `__game.pickupWeapon(id, hand)`, `__game.dropWeapon(hand)`,
  `__game.resetWeapons()`; `snapshot().weapons` now includes `hands` and `ground`.
- Checked (desktop Chromium, preview build): weapons start at the door on the floor, visible in
  the door recess; mouse click picks up knife (R) and hammer (L); click on the NPC = knife stab
  (pelvis wound), Shift+click = hammer blow (chest); empty hand click = bare-fist punch; drop puts
  the weapon on the floor below the hand; reset returns both to the door; 0 console errors.
  NOT checked: VR squeeze pick-up with real Quest controllers (no headset in this workspace).

### v12 — Skin mesh rebuild: continuous torso, smooth shoulders, closed chest (2026-12-19)
Rebuilt `game/assets/npc_skin_solid.glb` from parts. The v1 skin was a fragmented patchwork
(2,126 loose components, ragged shoulders, a chest keyhole, skin breaking around the skeleton).
- Parts (`work/skin_parts.py`): body = 2.5 mm voxel remesh of the best old shell with the neck
  taper, shoulder caps, chest/neck fills (flush sternum plate, upper sternum, throat collar) and
  the old keyhole tail closed; head = the v2 face (hair, eyes, mouth) with the neck cuff shrunk
  to the neck; hands = hand remesh + mirror; feet = procedural SDF marching cubes.
- Assembly (`work/assemble_skin.py`): decimate (body 43k, hands 4.6k, feet 2.6k) -> soft-weight
  relax at the neck/shoulder notch and shoulders -> combine -> xatlas 2048 atlas -> procedural
  skin/face texture bake (eyes, brows, lips, hair, skin tone) -> nearest weights from the 35k
  écorché `NPC_Body` in `npc_organs_v3.glb` + 10 diffusion passes -> trunk override (Hips ->
  Chest, Chest -> Head only at the neck, |x| < 0.145) and upper-chest arm override -> smooth normals.
- Result: 40,710 vertices / 62,217 triangles, 4,476,056 bytes, one 2048 UV atlas, 15-bone weights,
  same material and UV pipeline as before. The cell's bruise / cut / blood / swelling overlay still
  paints on the new skin (browser test: stab to the left forearm -> 1 fresh bruise, slit cut, blood
  drops on the atlas, readout 5.19 L, 0.25 mL/s).
- Chest profile (rest, front z for x = +-0.02..0.09, y 1.24 to 1.40): -0.118..-0.129 -> -0.117..-0.130
  -> -0.107..-0.127 -> -0.099..-0.117 -> -0.095..-0.106 -> -0.079..-0.095 -> -0.069..-0.092 ->
  -0.063..-0.091 -> -0.059..-0.092: one continuous surface, no pocket, no overhang.
- Other v12 scripts: `work/skin_tools.py` (GLB read + software render), `work/remesh_skin.py`
  (voxel remesh), `work/pose_test.py` (offline linear-blend-skinning pose test, matched to the
  browser `applyBoneTransform` to 4 decimals), `work/compose_test.py` (skin + old body at a pose).
- Checked in browser (desktop Chromium, preview build): stance close-up (chest smooth, keyhole gone),
  full-body stance, guard pose, knife stab to the forearm (bruise + cut + blood on the new skin),
  0 console errors. NOT checked: Quest 3S hardware; Manus raw OBJ (not in this workspace).
- Limits: a small gap can show at the armpit when an arm is raised high; a few ragged strips remain
  on the inner forearm; feet are procedural approximations; the teeth mesh pokes slightly through
  the lips in the idle face (separate teeth system, unchanged).

### v11 — DOPAMINE behaviour layer + VR hand combat (2026-12-19)
Ported the old DOPAMINE game's NPC behaviour and hand physics into THE CELL. The cell's own
bleed / bruise / skin / blood / teeth / organ pipeline is unchanged and still resolves every hit.

New files (`game/src/`):
- `behaviour/dopamine.js`, `behaviour/style.js`, `behaviour/combat.js`, `behaviour/impact.js`,
  `behaviour/yank.js` — the old game's pure behaviour rules (brain, stance style, boxing form,
  impact math, standing-yank balance); `behaviour/gesture.js` holds the grip rules
  (`shirtGrabSpot`, `twoHandsHold`, `gripMomentum`, `gripServoForce`).
- `behaviour/controller.js` — driver for the cell NPC: creates the brain on the cell's doll
  (`doll.setBrain`), forwards every `rig` hit into `brain.onHit`, steps the guard up/down
  (hands-low / hands-high trade-off), walks him in / backs him off, faces the player, throws
  the brain's own punches (jab / cross / hook / uppercut, step-in, hip + shoulder lead, guard
  hand, broken-arm flop, block check against the player's hands) and drains brain events.
- `handCombat.js` — the player's hands: tracked-hand sampling (ring buffer, window velocity),
  any-angle fist strikes (straight, hook, uppercut, backhand, sideways; swept contact; twist /
  follow-through / combo scaling) routed through `actor._punch` so bruises, cuts, blood, teeth
  and readout stay the cell's; slow-hand pushes; the grab / lift / slam / takedown / judo /
  two-hand pivot / hip-toss physics (grip servo force, coherent momentum, release momentum);
  player torso capsule (kinematic, NPCs cannot pass through the player); head-pop spring and
  haptics when the NPC lands.

Changed files:
- `src/npcActor.js`: creates the behaviour, `behaviour.preUpdate` before `rig.update`,
  `behaviour.postUpdate` after coupling, resets it, adds `behaviour` to the snapshot,
  `coupling.brainDriven = true`.
- `src/ragdollCoupling.js`: `brainDriven` flag — the physics pose is always the visible pose
  (the animated rest pose no longer overrides walking / guarding / punching).
- `src/main.js`: creates `HandCombat` after the actor, squeeze near the NPC = grab / second
  hand (squeeze away from him on the right hand = X-ray as before; squeeze again = let go /
  throw), bare-fist swings now go through `HandCombat` (the old forward-only ray swing is
  removed), loop order hand preUpdate -> actor.update -> hand postUpdate, desktop observer
  camera follows the NPC while the desktop player is a virtual body at the VR spawn, the
  player stand-off guard now measures from the NPC wherever he is, help text updated.
- `window.__game` additions: `behaviour()`, `combatHands()`, `grabHand(kind)`, `releaseHand(kind)`,
  `setHand(kind, [x,y,z], {weapon})` / `clearHands()` (synthetic tracked hands for tests).

What was NOT ported: the old facial damage and blood system (the cell's reworked skin,
bruises and blood flow are the only ones), the school / students / props / clothes system.

Checks (desktop headless Chromium, preview build): NPC walks in from spawn and throws
jab/cross/hook/uppercut (10 punches in 13 s, 4 landed on the player, head-pop offset applied);
blocking with the hands stops punches (`blocked` 5/6); straight, side and upward synthetic
hand swings all hit (`actor._punch`: pelvis 45-52 N*s, bruise + hit log created); knife stab
after the change still cuts and bleeds (1 wound, 1.4 mL in 2 s); two-hand hip lift raises a
standing man (pelvis 0.97 -> 1.34 m, lifted/held flags), slam fires (`SLAM pelvis`, takedown),
release slings him 6 m/s into the floor cushion, he lies limp and then gets up (`recover` ->
`stance`, brain `fight`); `reset()` clears grip, flags, stats and pose. No Quest 3S hardware
test of the new layer.

### v10 — Skin fix is the default (2026-12-19)
- The old textured ecorche body is **not** the default anymore. The visible body is the repaired
  one-piece skin in `game/assets/npc_skin_solid.glb` (42,577 vertices, 56,555 triangles, 2048 base-colour
  texture, 2048 UV atlas, 15-bone weights).
- How the skin was built (scripts included in `work/`):
  1. `work/build_skin_final.py`: start from the delivered v4 solid skin; keep only outward-facing faces
     (53,926 of 63,868 triangles; the inner duplicate shell of 9,942 faces is dropped); close the holes
     with `pymeshfix` (28,800 vertices / 58,040 triangles); light smoothing that protects the head and
     hands; relax the pelvis; cut the fused feet and graft the clean old-body feet (2,101 triangles);
     recompute smooth normals; build a new UV atlas with `xatlas`; bake the 2048 skin texture from the
     3D rest position (skin tone, painted eyes / brows / eyelids / lips / nostrils, hairline, redness,
     nipples, navel, ambient occlusion); write the GLB with embedded PNG texture.
  2. `work/patch_weights.py`: skin weights. For each skin vertex a ray is cast inward along the
     vertex normal onto the old body mesh and the barycentric weights of the hit triangle are copied
     (39,384 of 42,577 vertices hit); vertices on folds use a normal-filtered k-nearest-neighbour blend;
     120 Laplacian smoothing passes over the skin mesh graph; the 4 strongest weights are kept and
     normalised. This makes the new skin follow the same 15-bone skeleton as the old body.
- Runtime changes: `game/src/main.js` loads the skin by default as mesh `NPC_Skin` bound to the
  `NPC_Body` skeleton. `NPC_Body` still answers anatomy raycasts and labels, but its material has
  `colorWrite = false` and `depthWrite = false`, so it is not drawn. `?skin=old` shows the old textured
  body for comparison. The rejected v3.1 region-skin code path was removed.
  `game/src/npcActor.js` draws the one-piece skin single-sided (roughness 0.72); X-ray makes the skin a
  16 % ghost and shows the organs; `game/src/skinFx.js` binds to `NPC_Skin` because it has UVs, so
  bruises, swelling, face zones, cuts and blood paint through the new atlas.
- Checks passed local and live: `tools/verify_v4_merge.py` 24/24, `tools/verify_blood_physics.py`
  50/50, `tools/verify_vr.py` 53/53 (headless Chromium + SwiftShader). No Quest 3S hardware test.
- Known limits: in the hunched idle stance (hands clasped at the groin) some fold and seam artifacts
  remain at the pelvis and shoulders because the source skin is a thin shell over the old body; the
  face is painted, not scanned.

### v9 — Drive update pack (2026-12-18)
- v3.1 organ layer: `game/assets/npc_organs_v3.glb` — folded skull and full skeleton (1,244 organ
  structures in 42 groups, 79,937 triangles) plus deep fascia sheets (9,954 triangles, `NPC_Fascia`,
  hidden by default, `setFascia(true)` shows them). Both are rebound to the `NPC_Body` skeleton.
- v4: one-piece skin file (`npc_skin_solid.glb`, repaired in v10), face zones in `skinFx.js`
  (eyes, nose, lips, cheeks, jaw swelling and nose shift), bone-break swelling hook (`onBoneBreak`).
- v4.1: wet blood materials (`game/vendor/freebuff-combat-core/GoreSystem/blood.js`,
  `game/src/bloodFlow.js`, `game/src/floorBlood.js`) — clearcoat, normal map, IOR 1.36, glossy flow drops.

### v8 — Blood physics (2026-12-18)
- Blood on every mesh surface: floor, walls, ceiling, door (`floorBlood.js`), flow drops with a
  glossy highlight (`bloodFlow.js`), dopamine / blood-volume rules in the combat core.

### v7 — Padded cell fix (2026-12-18)
- Wall colliders, soft cushion impacts and floor blood paint: `game/src/cellCollision.js` and
  `game/src/cushionImpacts.js`; `game/assets/padded_cell_quest.glb`.

### v6 — Settings menu and teeth (2026-12-18)
- Hand damage toggle and persistent settings (`game/src/settings.js`), 28-tooth mouth model
  (`game/src/teeth.js`) with per-tooth breakage and oral blood.

### v5 — Task set 2 (2026-12-18)
- Bone mapping and ragdoll coupling (`game/src/ragdollCoupling.js`), height calibration
  (`game/src/heightCalibration.js`), `game/src/handModel.js` (hand mesh, grip poses, trauma mask).

### v1–v4 — Task set 1 and merged build (2026-12-18)
- The Cell room, anatomy database, blood flow, trauma model, combat resolver, hand physics,
  Freebuff Combat Core vendor library. See `game/README.md` for the earlier history.

## 2. How to run, build and check

Requirements: Node.js 18 or newer, npm, a modern browser. Python 3 with `numpy`, `scipy`,
`trimesh`, `Pillow`, `xatlas`, `pygltflib`, `pymeshfix`, `scikit-image` is needed only for the
asset build tools in `tools/` and `work/`.

```bash
cd game
npm install                 # installs three, @dimforge/rapier3d-compat, esbuild from package-lock.json
npm run build               # esbuild src/main.js -> dist/bundle.js (minified ESM bundle)
npm start                   # node server.mjs -> http://127.0.0.1:5173  (static server for index.html + dist + assets)
```

Open `http://127.0.0.1:5173/?autostart=1` to start the desktop test view without the menu.
URL switches:
- `?autostart=1` — auto start the game (test mode)
- `?skin=old` — show the old textured ecorche body instead of the one-piece skin (comparison only)

Automated browser checks (headless Chromium + SwiftShader, Python Playwright) live in `tools/`:
`verify_vr.py` (53 checks), `verify_v4_merge.py` (24), `verify_blood_physics.py` (50),
`verify_trauma.py` (48), `verify_next3.py` (65), `verify_settings_teeth.py` (42), `verify_game.py`,
`verify_hands.py`. Set `GAME_URL` to point a check at another URL (default `http://127.0.0.1:5173`).
Asset builders (`tools/build_*.py`, `tools/build_anatomy.py`, `work/*.py`) regenerate the GLB/JSON
files in `game/assets/` from the raw sources; they are not needed to run the game.

## 3. How the game is put together

- **Entry point:** `game/index.html` loads `game/dist/bundle.js` (built from `game/src/main.js`).
  `game/src/main.js` boots Three.js (WebGL / WebXR), Rapier physics, loads the cell, the NPC GLBs,
  the anatomy index and the weapons, builds the player rig, the NPC actor, combat, blood, settings,
  teeth and the UI (menu, HUD, readout, settings panel, hands, weapons).
- **NPC drawing stack:** `NPC_Body` (old skinned body: raycast + anatomy labels only, not drawn),
  `NPC_Skin` (repaired one-piece skin, drawn by default), `NPC_Organs` (v3.1 organs/skeleton,
  X-ray only), `NPC_Fascia` (hidden sheets, optional). All four share the same 15-bone skeleton
  driven by the ragdoll rig.
- **Hit pipeline:** `combatResolver.js` takes every strike (knife, hammer, fist, thrown object).
  It raycasts the body, maps the triangle to an anatomy part (`anatomy.js`, `bodyMap.js`), asks
  `damage.js` for the trauma result, updates blood (`bloodFlow.js`, `floorBlood.js`), skin effects
  (`skinFx.js`), teeth (`teeth.js`), hand trauma (`handModel.js`) and the ragdoll
  (`ragdollCoupling.js`, `cushionImpacts.js`).
- **Physics:** Rapier world in `main.js`; `cellCollision.js` defines the padded cell walls and the
  door recess; `ragdollCoupling.js` blends rest pose, procedural idle, ragdoll and recovery;
  `heightCalibration.js` maps real player height to the camera rig.
- **Vendor library:** `game/vendor/freebuff-combat-core/` is the Freebuff Combat Core (ragdoll,
  hit detection, trauma zones, gore/blood, rig mapping). Game code imports it directly.

## 4. Complete file list

```
game/
  - README.md — 16.7 KB
  - index.html — 11.2 KB
  - package-lock.json — 14.3 KB
  - package.json — 477 B
  - server.mjs — 1.7 KB
  assets/
    - NPC_v3_1_report.md — 6.2 KB
    - anatomy_index.json — 932.2 KB
    - hammer_quest.glb — 1.47 MB
    - knife_quest.glb — 1.52 MB
    - npc_anatomy_quest_full.glb — 10.76 MB
    - npc_anatomy_quest_skinned.glb — 10.29 MB
    - npc_body_regions.json — 3.5 KB
    - npc_fascia.json — 19.6 KB
    - npc_fascia_tris.bin — 19.4 KB
    - npc_organ_ranges.json — 117.8 KB
    - npc_organ_tris.bin — 156.1 KB
    - npc_organs.json — 607.2 KB (compacted in v15 item 2; part centroids moved)
    - npc_organs_v3.glb — 7.05 MB (old copy)
    - npc_organs_v4.glb — 7.05 MB (v15 item 2: clamped under the skin + skin weights)
    - npc_part_tris.bin — 51.8 KB
    - npc_parts.json — 274.0 KB
    - npc_rig_meta.json — 5.5 KB
    - npc_skin_regions.json — 103.0 KB
    - npc_skin_regions_quest.glb — 1.25 MB
    - npc_skin_solid.glb — 4.46 MB
    - padded_cell_quest.glb — 2.98 MB
    - spike_repair_log.json — 2.3 KB
  src/
    - anatomy.js — 8.1 KB
    - bloodFlow.js — 26.6 KB
    - bodyMap.js — 4.0 KB
    - cellCollision.js — 4.6 KB
    - combatResolver.js — 11.5 KB
    - cushionImpacts.js — 10.5 KB
    - damage.js — 18.5 KB
    - floorBlood.js — 28.7 KB
    - handModel.js — 39.4 KB
    - heightCalibration.js — 10.5 KB
    - main.js — 78.3 KB
    - npcActor.js — 36.8 KB
    - ragdollCoupling.js — 19.0 KB
    - settings.js — 1.3 KB
    - skinFx.js — 44.9 KB
    - teeth.js — 15.6 KB
  vendor/
    freebuff-combat-core/
      - INTEGRATION.md — 24.8 KB
      - README.md — 7.4 KB
      - index.js — 213 B
      - package.json — 628 B
      CoreRagdoll/
        - constants.js — 8.5 KB
        - index.js — 119 B
        - ragdoll.js — 241.1 KB
        - reaction.js — 22.1 KB
      GoreSystem/
        - audio.js — 11.2 KB
        - blood.js — 34.1 KB
        - facial.js — 15.5 KB
        - index.js — 7.4 KB
        - wicking.js — 10.6 KB
      HitDetection/
        - body.js — 41.9 KB
        - fist.js — 10.7 KB
        - index.js — 110 B
        - math.js — 12.7 KB
        - trauma.js — 7.8 KB
      RigMapping/
        - index.js — 69 B
        - skeletonMap.js — 12.2 KB
        - twistWeights.js — 3.8 KB
      test/
        - smoke_test.mjs — 23.2 KB
tools/
  - blend_collections.py — 3.9 KB
  - blend_inspect.py — 1.8 KB
  - blend_objects.py — 2.4 KB
  - blend_read.py — 10.0 KB
  - build_anatomy.py — 49.5 KB
  - build_quest_cell.py — 29.9 KB
  - build_quest_hammer.py — 6.5 KB
  - build_quest_knife.py — 14.7 KB
  - build_quest_npc.py — 31.0 KB
  - build_quest_npc_skinned.py — 16.2 KB
  - cell_common.py — 4.7 KB
  - glb_preview.py — 7.6 KB
  - glb_writer.py — 5.3 KB
  - knife_common.py — 1.1 KB
  - mesh_render.py — 11.4 KB
  - npc_extract.py — 2.8 KB
  - npc_preview_raw.py — 3.5 KB
  - preview_optimized.py — 7.1 KB
  - verify_blood_physics.py — 28.2 KB
  - verify_game.py — 8.8 KB
  - verify_hands.py — 17.9 KB
  - verify_next3.py — 31.8 KB
  - verify_settings_teeth.py — 22.6 KB
  - verify_trauma.py — 24.5 KB
  - verify_v4_merge.py — 13.4 KB
  - verify_vr.py — 20.4 KB
  - zanatomy.py — 6.6 KB
work/
  - build_skin_final.py — 21.3 KB
  - build_skin_fix.py — 18.9 KB
  - patch_weights.py — 4.9 KB
```

## 5. Game source modules — every file and every function

Each module starts with the original header comment from the file (what the module does and its
rules), then a list of every class, function, arrow function and method in that file with its
line number and the purpose comment from the source. Where the source has no comment above a
function, the entry says so and gives the line to read.

### `game/src/anatomy.js` (163 lines, 8.1 KB)

**What this module does (from the file header):**

> Anatomy database for the NPC.
> Loads the labelled surface parts (699 Z-Anatomy parts), the organ mesh parts (135,
> 33 organ groups) and the full atlas index (2,952 labelled structures) built by
> tools/build_anatomy.py.  Every triangle of NPC_Body and NPC_Organs maps to a label.
> surfaceByIdx(triIndex) -> surface part record   (npc_part_tris.bin)
> organByIdx(triIndex)   -> organ structure       (npc_organ_tris.bin)
> groups[organId]        -> gameplay rule for the organ

**Functions and classes (8 functions/methods, 0 classes):**

- **`formatPartLabel(p)`** _exported, line 12_ — No comment above; code: if (!p) return 'Unknown structure'; const w = SIDE_WORD[p.side] || '';
- **`formatOrganLabel(o)`** _exported, line 21_ — No comment above; code: if (!o) return 'Unknown organ'; return formatPartLabel(o);
- **`formatCode(rec)`** _exported, line 26_ — No comment above; code: if (!rec) return ''; const bits = [];
- **`loadAnatomy(base = './assets/')`** _exported, line 49_ — No comment above; code: const j = (f) => fetch(base + f).then((r) => { if (!r.ok) throw new Error('fetch ' + f + ': ' + r.status); return r.json(); }); const b = (f) => fetch(base + f).then((...
  - `surfaceByIdx(tri)` _(line 76)_ — No comment above; code: if (tri == null || tri < 0 || tri >= partTri.length) return null; return parts[partTri[tri]] || null;
  - `organByIdx(tri)` _(line 80)_ — No comment above; code: if (tri == null || tri < 0 || tri >= organTri.length) return null; return organs[organTri[tri]] || null;
  - `find(query, limit = 20)` _(line 87)_ — resolve an organ by id or name ("heart", "Heart", "left ventricle" -> structure)
  - `resolveOrgan(organQuery, structureQuery = null)` _(line 121)_ — resolve an organ query to organ part record(s). Accepts: "heart", "left eye", "left lung", "Left ventricle", "kidney", "Superior lobe of left lung"... Optional structureQuery narrows within the group.

### `game/src/bloodFlow.js` (552 lines, 26.6 KB)

**What this module does (from the file header):**

> bloodFlow.js — own blood flow system: wounds bleed, blood runs DOWN the skin, drips off
> low points (chin, fingers, elbow, knee, toes), falls under gravity, and pools on the floor.
> Physics anchors (see ANATOMY.md "Blood flow"):
> - volume: 1 mL = 1000 mm3; drops are 0.025-0.08 mL (= 3.6-5.3 mm spheres)
> - flow down skin: Nusselt film, thin rivulet 0.06-0.25 m/s; blood beads on skin (partial wetting)
> - falling drop: g = 9.81 m/s2, terminal velocity capped at 7.6 m/s (0.05 mL drop)
> - floor pool: film ~1.2 mm on tile -> radius r = sqrt(V / (pi * h)); mapped to gore.blood.pool
> - clotting: capillary / small wounds stop in 2-5 min, venous 5-8 min, arterial / heart never
> - arterial spurts: pulsatile, 1.6-1.7 Hz, 1.2-4 m/s (systolic jet), mean rate matches mL/s

**Functions and classes (22 functions/methods, 1 classes):**

- **`dropRadius(volML)`** _(line 19)_ — No comment above; code: const v = Math.max(1e-4, volML) * 1e-6; // mL -> m3 (1 mL = 1e-6 m3 = 1000 mm3) return Math.cbrt((3 * v) / (4 * Math.PI));
- **`makeDropTexture()`** _(line 24)_ — No comment above; code: const s = 64; const cv = document.createElement('canvas'); cv.width = cv.height = s; const c = cv.getContext('2d');
- **`segClosest(px, py, pz, ax, ay, az, bx, by, bz, out)`** _(line 39)_ — No comment above; code: const abx = bx - ax, aby = by - ay, abz = bz - az; const l2 = abx * abx + aby * aby + abz * abz || 1e-12;
- **class `BloodFlow`** _exported, line 49_ — no inline comment in the source; read the body at line 49 of `game/src/bloodFlow.js`.
  - `addWound(opts)` _(line 87)_ — No comment above; code: const bl = opts.bleeding; if (!bl || !(bl.rateMLs > 0)) return null;
  - `_rateNow(w)` _(line 110)_ — No comment above; code: if (!w.active) return 0; const age = this.time - w.born;
  - `_pulseFactor(w)` _(line 126)_ — No comment above; code: if (w.bleedKind !== 'arterial' && w.bleedKind !== 'cardiac') return 1; if (this._isDead()) return 0.3; // no pulse after death
  - `_freeParticle()` _(line 134)_ — No comment above; code: const N = this.particles.length; for (let k = 0; k < N; k++) {
  - `_spawnRivulet(part, worldPoint, volML, tone, woundId, speedUp = 0)` _(line 146)_ — spawn a rivulet that creeps down the skin from a surface point
  - `_spawnDrop(pos, vel, volML, tone, originPart, grace = 0.0)` _(line 164)_ — No comment above; code: const p = this._freeParticle(); if (!p) return null;
  - `_capsules()` _(line 175)_ — No comment above; code: const caps = this._caps; caps.length = 0;
  - `_nearestCapsule(x, y, z, preferPart = '')` _(line 197)_ — nearest capsule surface for a world point (distance to the capsule surface; negative = inside)
  - `_depositFloor(x, z, volML, speed, tone)` _(line 211)_ — No comment above; code: const fy = this.floorY(); if (this.blood) {
  - `_depositWall(hit, volML, speed, vel)` _(line 232)_ — A falling drop that crosses a cell wall, the recessed door or the ceiling sticks to that surface: a directional splat + gravity run on the real bumpy mesh (through cellBlood).
  - `_wallHit(x0, y0, z0, x1, y1, z1)` _(line 256)_ — segment (x0,y0,z0) -> (x1,y1,z1) against the padded cell planes: returns the first hit
- **`test(t, nx, ny, nz, check)`** _(line 260)_ — No comment above; code: if (!(t >= 0 && t <= 1)) return; if (best && t >= best.t) return;
  - `update(dtRaw)` _(line 290)_ — No comment above; code: const dt = clamp(dtRaw, 0, 0.05); this.time += dt;
  - `_stepRivulet(p, dt)` _(line 372)_ — No comment above; code: const caps = this._caps; let cap = null;
  - `_detachRivulet(p, nx, ny, nz)` _(line 446)_ — No comment above; code: const d = this._spawnDrop(p.pos, this._v1.set(p.vel.x + nx * 0.04, Math.min(0, p.vel.y) - 0.02, p.vel.z + nz * 0.04), p.volML, p.tone, p.part, 0.0);
  - `_stepDrop(p, dt, fy)` _(line 453)_ — No comment above; code: p.vel.y -= G * dt; const sp = Math.hypot(p.vel.x, p.vel.y, p.vel.z);
  - `summary()` _(line 512)_ — No comment above; code: let riv = 0, drop = 0; for (const p of this.particles) if (p.alive) { if (p.type === 'rivulet') riv++; else drop++; }
  - `advance(seconds, step = 1 / 40)` _(line 538)_ — test helper: advance the simulation deterministically without rendering
  - `reset()` _(line 544)_ — No comment above; code: for (const p of this.particles) { p.alive = false; p.pos.set(0, -100, 0); } this.wounds.length = 0; this.time = 0; this._nextId = 1; this._nextP = 0;

### `game/src/bodyMap.js` (79 lines, 4.0 KB)

**What this module does (from the file header):**

> Body-part mapping for the Z-Anatomy NPC.
> Connects the 16 vertex-colour body regions baked into the NPC mesh (COLOR_0.a) to
> the 15 FreeBuff Combat Core physics bodies and to the core's hit-zone vocabulary.
> mesh vertex COLOR_0 = (1, 1, 1, regionId / 255)   -> region id 0..15
> region id -> physics body id used by rig.applyHit / rig.applyHandHit / gore

**Functions and classes (4 functions/methods, 0 classes):**

- **`regionOfVertex(mesh, vertexIndex)`** _exported, line 40_ — read the body region id of a mesh vertex from the COLOR_0 attribute
- **`regionOfIntersection(mesh, hit)`** _exported, line 51_ — read the body region id of a Raycaster intersection on the skinned NPC mesh
- **`partFromRegion(regionId)`** _exported, line 56_ — No comment above; code: if (regionId == null || regionId < 0 || regionId >= PART_BY_REGION.length) return null; return PART_BY_REGION[regionId];
- **`regionName(regionId)`** _exported, line 61_ — No comment above; code: const r = REGION_INFO[regionId]; return r ? r.name : 'unknown';

### `game/src/cellCollision.js` (106 lines, 4.6 KB)

**What this module does (from the file header):**

> cellCollision.js — padded-cell room collision shared by the player and the NPC.
> The room is not a plain box: the door wall has a 0.90 m opening and a recessed
> closed door (z = 2.44 m). Each wall cushion is an axis-aligned collider in XZ.
> The player is kept out with a circle (radius 0.24 m) that slides along walls.
> The NPC gets fixed Rapier cuboids with the same faces, so it cannot leave the cell.
> Measured from padded_cell_quest.glb (metres):
> inner wall cushions: x = -2.21 .. +2.21, z = -2.48 .. +1.96
> door recess: x = 0.50 .. 1.40, z = 1.96 .. 2.44 (closed door face at 2.44)

**Functions and classes (4 functions/methods, 0 classes):**

- **`resolveCircle(x, z, radius = PLAYER_RADIUS, walls = CELL_WALLS)`** _exported, line 36_ — Push a 2D circle (x, z, radius) out of all wall rectangles. This gives natural sliding because only the overlap is removed; the tangent part of a step is kept.
- **`movePlayerXZ(x, z, dx, dz, radius = PLAYER_RADIUS, walls = CELL_WALLS)`** _exported, line 71_ — Move a player from (x, z) by (dx, dz) and slide along the cushions.
- **`createCushionColliders(RAPIER, world, walls = CELL_WALLS)`** _exported, line 80_ — Fixed Rapier wall colliders so the NPC ragdoll cannot pass through the cushions or the closed door. Cushions are soft: zero restitution and high friction.
- **`cellSummary(playerPos = null)`** _exported, line 98_ — No comment above; code: return { radius: PLAYER_RADIUS,

### `game/src/combatResolver.js` (223 lines, 11.5 KB)

**What this module does (from the file header):**

> combatResolver.js — Combat Core & Trauma Resolution for THE CELL.
> One front door for every strike (knife thrust / slash, hammer blow, bare fist). The
> resolver owns the whole pipeline so a contact updates the damage state exactly once:
> 1. HIT DETECTION  : ray / blade sweep against the skinned NPC mesh -> body part,
> surface part, contact point. A pre-pass raycast finds the contact
> BEFORE any damage is applied, so duplicates can be rejected early.
> 2. DEDUPE         : same weapon kind + hand + body part + contact point (5 cm grid)
> inside DEDUPE_WINDOW_S = 0.10 s is the same hit (e.g. a trigger
> press and a swing frame landing together). It returns the first
> record marked duplicate:true and applies NOTHING again.
> 3. GRIP MODIFIERS : knife forward (saber) vs reverse (icepick) grip:
> reverse -> deeper track (+10 %), 1.25x bleeding, 1.15x impulse,
> 0.92x thrust speed, 0.90x reach (see damage.js KNIFE_GRIPS).
> 4. DIRECTIONAL IMPULSE + STAGGER : impulse vector = dir * impulse; the rig gets the
> hit once with its direction, then one stagger call scaled by
> impulse and body part (head 1.3, chest 1.0, limbs 0.35-0.7).
> 5. TRAUMA STATE   : the actor's low-level strike applies skin / blood / organ effects
> once; the resolver records the event, per-part accumulated
> trauma, the last direction / stagger / impulse, and calls the
> actor's _record + onTrauma listener once.
> Sources:
> - Valve Developer Community, "Hitboxes" / "Collision detection": a single hit event
> per contact, no double hits from the same attack.
> https://developer.valvesoftware.com/wiki/Hitbox
> - GDC / Game Programming Patterns "Game Loop" + "Command": route every input through
> one command path so the effect happens once.
> https://gameprogrammingpatterns.com/command.html
> - "Weapon grip types" — forward (saber) and reverse (icepick) grips change reach,
> penetration and bleeding:
> https://en.wikipedia.org/wiki/Knife_fighting
> - "Stagger" mechanics: directional impulses cause hit reactions / loss of balance:
> https://en.wikipedia.org/wiki/Stagger_(fighting_games)
> - previous THE CELL notes in ANATOMY.md "Trauma model" (damage.js).

**Functions and classes (9 functions/methods, 1 classes):**

- **`partStaggerFactor(part)`** _exported, line 56_ — No comment above; code: return PART_STAGGER[part] != null ? PART_STAGGER[part] : 0.6;
- **`staggerFor(impulseNs, part)`** _exported, line 60_ — No comment above; code: const imp = Math.max(0, +impulseNs || 0); return round(clamp((imp / STAGGER_IMPULSE_REF) * partStaggerFactor(part), 0, STAGGER_MAX));
- **class `CombatResolver`** _exported, line 65_ — no inline comment in the source; read the body at line 65 of `game/src/combatResolver.js`.
  - `constructor(actor, opts = {})` _(line 66)_ — No comment above; code: }) {
  - `setKnifeGrip(g)` _(line 82)_ — No comment above; code: const id = g === 'reverse' ? 'reverse' : 'forward'; this.knifeGrip = id;
  - `gripState()` _(line 88)_ — No comment above; code: const G = knifeGrip(this.knifeGrip); return { knife: this.knifeGrip, label: G.label, grip: G, all: Object.keys(KNIFE_GRIPS) };
  - `reset()` _(line 95)_ — No comment above; code: this.seq = 0; this.recent.clear();
  - `strike(kind, origin, dir, opts = {})` _(line 107)_ — kind: 'knife' | 'hammer' | 'fist'. Returns the strike record (same shape the game already uses) or null when nothing is hit. A duplicate returns the first record with duplicate:true and does not change any damage state.
  - `commit(rec, ctx, { dir, point, opts = {} } = {})` _(line 163)_ — No comment above; code: dir, point, opts = {} } = {}) {
  - `summary()` _(line 211)_ — No comment above; code: const parts = Object.values(this.state.parts || {}).map((p) => ({ ...p })); const rigState = this.rig ? this.rig.state : null;

### `game/src/cushionImpacts.js` (273 lines, 10.5 KB)

**What this module does (from the file header):**

> cushionImpacts.js — soft padded-cell impacts for the NPC ragdoll.
> Every wall cushion, the padded door and the padded floor are soft:
> - any contact removes inward normal speed, damps tangential speed and spin;
> - light contacts never hurt;
> - a hard slam on a cushion still stuns (stagger) or knocks out (knockdown).
> The core ragdoll runs its own world.step() inside doll.step(). We wrap that call
> once, compare the body velocities before and after the step, and read contacts
> against the same wall rectangles that keep the ragdoll inside the cell.

**Functions and classes (14 functions/methods, 1 classes):**

- **class `CushionImpacts`** _exported, line 33_ — no inline comment in the source; read the body at line 33 of `game/src/cushionImpacts.js`.
  - `constructor(actor, { walls = CELL_WALLS } = {})` _(line 34)_ — No comment above; code: walls = CELL_WALLS } = {}) {
  - `_blankStats()` _(line 48)_ — No comment above; code: return { wallDamps: 0, floorDamps: 0, stuns: 0, kos: 0, light: 0, maxClosing: 0 };
  - `reset()` _(line 52)_ — No comment above; code: this.stats = this._blankStats(); this.lastImpact = null;
  - `_bodyRadius(b)` _(line 59)_ — No comment above; code: const sp = b.spec || {}; if (sp.box) return Math.min(sp.box[0], sp.box[1], sp.box[2]);
  - `_snapshot()` _(line 65)_ — No comment above; code: const list = this.doll.list; const snap = this._snap;
  - `_wrapStep()` _(line 81)_ — No comment above; code: if (this._wrapped) return; const doll = this.doll;
  - `_contactWall(s, radius)` _(line 95)_ — No comment above; code: let best = null; for (const w of this.walls) {
  - `_contactFloor(s)` _(line 124)_ — No comment above; code: const radius = s.radius != null ? s.radius : 0.06; const bottom = s.y - radius;
  - `_dampWall(b, hit)` _(line 134)_ — No comment above; code: const rb = b.rb; const v = rb.linvel(), w = rb.angvel();
  - `_dampFloor(b, hit)` _(line 152)_ — No comment above; code: const rb = b.rb; const v = rb.linvel(), w = rb.angvel();
  - `_thresholds(part)` _(line 167)_ — No comment above; code: const k = PART_KIND(part); if (k === 'head') return { stun: CUSHION.HEAD_STUN, ko: CUSHION.HEAD_KO, base: 3.5, span: 1.4 };
  - `_react(part, hit, dt)` _(line 174)_ — No comment above; code: if (!part || this.rig.dead || this.actor.dead) return; const now = this.rig.clock.time;
  - `_afterStep(pre)` _(line 228)_ — No comment above; code: const list = this.doll.list; for (let i = 0; i < list.length; i++) {
  - `summary()` _(line 264)_ — No comment above; code: return { ...this.stats,

### `game/src/damage.js` (274 lines, 18.5 KB)

**What this module does (from the file header):**

> damage.js — research-based trauma model for THE CELL.
> Sources used for the numbers (see ANATOMY.md "Trauma model"):
> - Punch: 2.6 kg effective mass, 6-8 m/s, 26 ms contact, ~19 N*s impulse, 0.7-1.5 kN peak
> (PMC8036214 untrained adults: 1.52 kN, 7.7 m/s, 19.6 N*s, 26 ms).
> - Hammer: 1.35 kg effective mass, bone contact ~4 ms with e=0.4 (4.5-14 kN measured for
> 0.3-1.5 kg hammers, Ramsthaler 2019), soft-tissue contact ~11 ms; absorbed energy ~57 %.
> - Knife: mean thrust 5.8 m/s, 36 J, ~150 N unrestrained peak; rib 0.9-1.2 kN; clean cut = no
> bruise, hilt mark only on full insertion; skin entry slit ~ blade width - 2 mm.
> - Bruising thresholds: ~6.5 J absorbed (Desmoulin & Anderson 2011); punch bruise ~8 x 5 cm
> (Yukawa); hammer bruise <= striker face, doughnut with central sparing (Black 2019);
> palms/soles/scalp bruise poorly; eyelid/orbit excluded by request.
> - Bleeding: arterial 3-6 mL/s with pulse (femoral ~350 mL/min), capillary ooze 0.03-0.1 mL/s,
> deep muscle stab ~0.25 mL/s, heart/lung/liver mostly bleed inward with a smaller external
> welling stream; small wounds clot in 2-7 min, big/arterial wounds do not.

**Functions and classes (8 functions/methods, 0 classes):**

- **`isEyeZone(restLocal, surface)`** _exported, line 54_ — true when a surface point is the eyeball / eyelid / orbital skin: these do not bruise.
- **`siteOf({ region = '', surface = null, restLocal = null } = {})`** _exported, line 63_ — No comment above; code: region = '', surface = null, restLocal = null } = {}) {
- **`classifyFist({ speed = 7.0, region, surface, restLocal } = {})`** _exported, line 92_ — No comment above; code: speed = 7.0, region, surface, restLocal } = {}) {
- **`classifyHammer({ speed = 6.5, region, surface, restLocal, fracture = false } = {})`** _exported, line 132_ — No comment above; code: speed = 6.5, region, surface, restLocal, fracture = false } = {}) {
- **`knifeBleed({ organIds = [], zone = null, bladeLength = 0.30, region = '', surface = null } = {})`** _exported, line 203_ — No comment above; code: organIds = [], zone = null, bladeLength = 0.30, region = '', surface = null } = {}) {
- **`knifeGrip(g)`** _exported, line 227_ — No comment above; code: return KNIFE_GRIPS[g === 'reverse' ? 'reverse' : 'forward'];
- **`classifyKnife({ speed = 4.6, bladeLength = 0.30, region, surface, restLocal, organIds = [], zone = null, grip = 'forward' } = {})`** _exported, line 229_ — No comment above; code: speed = 4.6, bladeLength = 0.30, region, surface, restLocal, organIds = [], zone = null, grip = 'forward' } = {}) {
- **`damageSummary(d)`** _exported, line 261_ — No comment above; code: if (!d) return null; return {

### `game/src/floorBlood.js` (683 lines, 28.7 KB)

**What this module does (from the file header):**

> floorBlood.js — blood painted onto EVERY real surface of the padded cell.
> The cell is not a flat box: the floor, walls, ceiling and door are bumpy padded
> cushions (y = 0 .. 0.055 m, wall bumps up to ~7 cm). Flat planes at y = 0.005 sit
> under the bumps, float in mid-air on walls, or clip through the cushions.
> This layer clones the real cell triangles (Cell mesh + door) per surface plane and
> overlays them 1.8 mm above the actual mesh, UV-mapped in world space. Blood is
> painted into six transparent canvases (floor, ceiling, 4 walls + door) so every
> drop follows each bump, seam and the door handle.
> Liquid behaviour:
> - floor pools: soft-edged blood stamps grow from the deposit point and merge
> - wall / door hits: a directional splat plus a gravity run (rivulet) that creeps
> down the cushion, leaves a wet bead at the tip and pools on the floor at the base
> - ceiling hits: splat only (no run against gravity)
> Old name kept (CellFloorBlood) because the rest of the game imports it; it now
> covers all surfaces. The hook API is paintSurface({ x, y, z, normal, area, shape,
> rot, sx, alpha, kind, dir, speed, volML }) and paint(info) for floor-only callers.

**Functions and classes (28 functions/methods, 1 classes):**

- **`mulberry32(seed)`** _(line 53)_ — No comment above; code: let s = seed >>> 0; return () => {
- **`planeFromNormal(nx, ny, nz, z)`** _(line 63)_ — No comment above; code: const ax = Math.abs(nx), ay = Math.abs(ny), az = Math.abs(nz); if (ay >= ax && ay >= az) return ny > 0 ? 'floor' : 'ceiling';
- **`makeStamp(size, draw)`** _(line 72)_ — No comment above; code: const cv = document.createElement('canvas'); cv.width = cv.height = size;
- **`softBlob(c, x, y, r, stops)`** _(line 80)_ — No comment above; code: const g = c.createRadialGradient(x, y, 0, x, y, r); for (const [t, col] of stops) g.addColorStop(t, col);
- **`drawPoolStamp(c, S)`** _(line 90)_ — pool stamp: a lumpy, smooth-edged pool with a darker coagulated rim and a wet body
- **`drawSplatStamp(c, S)`** _(line 119)_ — directional splat: central blob, radiating spikes and satellite droplets (+X = travel)
- **`drawDropStamp(c, S)`** _(line 149)_ — single drop: soft round bead
- **`drawSmearStamp(c, S)`** _(line 160)_ — smear: stretched streak along +X
- **class `CellFloorBlood`** _exported, line 180_ — no inline comment in the source; read the body at line 180 of `game/src/floorBlood.js`.
  - `constructor({ cellRoot, size = 1024, bounds = FLOOR_BOUNDS } = {})` _(line 181)_ — No comment above; code: cellRoot, size = 1024, bounds = FLOOR_BOUNDS } = {}) {
  - `_toCanvas(key, x, y, z)` _(line 241)_ — No comment above; code: const d = PLANES[key]; const spanA = d.a[1] - d.a[0], spanB = d.b[1] - d.b[0];
  - `_uv(key, x, y, z)` _(line 262)_ — No comment above; code: const p = this.planes[key]; const c = this._toCanvas(key, x, y, z);
  - `_worldYFromCanvas(key, py)` _(line 268)_ — No comment above; code: const d = PLANES[key]; const spanB = d.b[1] - d.b[0];
  - `_worldAFromCanvas(key, px)` _(line 274)_ — No comment above; code: const d = PLANES[key]; return d.a[0] + (px / d.w) * (d.a[1] - d.a[0]);
  - `_buildSurfaces()` _(line 280)_ — No comment above; code: this.cellRoot.updateMatrixWorld(true); const sources = [];
  - `_mark(key)` _(line 362)_ — No comment above; code: const p = this.planes[key]; p.dirty = true;
  - `_drawStamp(key, stampName, px, py, rx, ry, { angle = 0, sx = 1, sy = 1, alpha = 1 } = {})` _(line 369)_ — draw a stamp centred at (px, py) with pixel half-sizes (rx, ry)
  - `_paintFloor({ x, z, area = 0.0004, shape = 'pool', rot = null, sx = 1, alpha = 0.92, kind = '' } = {})` _(line 384)_ — No comment above; code: x, z, area = 0.0004, shape = 'pool', rot = null, sx = 1, alpha = 0.92, kind = '' } = {}) {
  - `_paintWallOrCeiling(key, info)` _(line 422)_ — No comment above; code: const { x, y, z } = info; if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return false;
  - `_startRun(key, px, py, hit, radPx, lenM, info)` _(line 473)_ — No comment above; code: const p = this.planes[key]; const availM = Math.max(0, (hit.y - 0.015));
  - `_baseFloorPoint(run, tipPx, halfShort, halfLong)` _(line 497)_ — Where a run that reaches the floor leaves its puddle: on the floor overlay, next to the wall base but fully clear of the wall cushion mesh and of the floor overlay edges.
  - `paint(info = {})` _(line 517)_ — Floor-only legacy entry: paint({ x, z, area, shape, rot, sx, alpha, kind })
  - `paintSurface(info = {})` _(line 522)_ — Unified entry for floor pools, gore decals, wall splats and falling blood drops.
  - `surfaceImpact(info = {})` _(line 536)_ — A blood drop splashes onto a wall / door / ceiling: splat + gravity run.
  - `update(dt = 1 / 60)` _(line 542)_ — No comment above; code: const h = clamp(+dt || 0, 0, 0.1); if (h > 0 && this._runs.length) {
  - `_finishRun(index, hitBottom)` _(line 599)_ — No comment above; code: const r = this._runs[index]; if (!r) return;
  - `reset()` _(line 641)_ — No comment above; code: for (const key of PLANE_KEYS) { const p = this.planes[key];
  - `_pixelCount(key)` _(line 656)_ — No comment above; code: const p = this.planes[key]; if (p._pixelCache != null) return p._pixelCache;
  - `summary()` _(line 666)_ — No comment above; code: const planes = {}; for (const key of PLANE_KEYS) {

### `game/src/handModel.js` (809 lines, 39.4 KB)

**What this module does (from the file header):**

> THE CELL — Task 3: VR hand models & persistent trauma rendering.
> 26-bone OpenXR humanoid hand hierarchy (wrist, palm, thumb x4, index/middle/ring/little x5),
> every bone with +Z distal along the bone and +Y dorsal.
> One skinned mesh per hand (<= 3,500 tris, 1 draw call, 1 material) with ONE 1024x1024 atlas
> that packs albedo / normal / roughness (3 quadrants, sampled through repeat/offset).
> Realistic topology: knuckle creases, tendon relief, finger nails, dark tactical wrist cuff
> with a closed rounded end (no stump).
> Per-hand persistent trauma mask: 512x512 RGBA8 canvas texture
> R = micro-abrasions / erythema, G = subcutaneous bruising (colour ages with the bio clock),
> B = vertex swelling (inflates the hand along the normal in the vertex shader),
> A = accumulated surface blood (dark red, wet roughness).
> Driven by 120 Hz fixed-step point-of-impact telemetry (HandTrauma) and cleared by
> ResetMatchAndScene() (window.__game.reset()).

**Functions and classes (26 functions/methods, 2 classes):**

- **`fingerUc(strip)`** _(line 50)_ — No comment above; code: HAND_UV.stripU0 + strip * HAND_UV.stripStep;
- **`rng(seed)`** _(line 60)_ — No comment above; code: let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
- **`buildAtlas()`** _(line 65)_ — No comment above; code: const Q = 512; const alb = document.createElement('canvas'); alb.width = alb.height = Q;
- **`crease(x0, y0, c1x, c1y, c2x, c2y, x1, y1, lw)`** _(line 106)_ — palm creases (life line + heart line)
- **`nailPath()`** _(line 164)_ — No comment above; code: a.beginPath(); a.moveTo(nx0 + nr, ny0); a.lineTo(nx1 - nr, ny0); a.quadraticCurveTo(nx1, ny0, nx1, ny0 + nr); a.lineTo(nx1, ny1 - nr * 1.4);
- **`atlasTexture(atlasCanvas, ox, oy, colorSpace)`** _(line 255)_ — No comment above; code: const t = new THREE.CanvasTexture(atlasCanvas); t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
- **`buildHandGeometry(bi, sx = 1)`** _(line 267)_ — No comment above; code: const pos = [], uvs = [], si = [], sw = [], idx = []; const mirror = sx < 0;
- **`pushV(x, y, z, u, v, b0, w0, b1, w1)`** _(line 270)_ — No comment above; code: const i = pos.length / 3; pos.push(x * sx, y, z); uvs.push(u, v);
- **`addTube({ base, dirs, lens, r0, r1, strip, prefix, boneSeq, bootBone })`** _(line 311)_ — No comment above; code: base, dirs, lens, r0, r1, strip, prefix, boneSeq, bootBone }) {
- **class `HandModel`** _exported, line 416_ — no inline comment in the source; read the body at line 416 of `game/src/handModel.js`.
  - `constructor(side = 'R')` _(line 417)_ — No comment above; code: this.side = side === 'L' ? 'L' : 'R'; this.sx = this.side === 'R' ? 1 : -1;
- **`addBone(name, parent, x, y, z, quat)`** _(line 429)_ — No comment above; code: bi[name] = Object.keys(bi).length; const b = new THREE.Bone(); b.name = name;
  - `update(dt)` _(line 538)_ — No comment above; code: const tgt = POSES[this.targetPose] || POSES.relaxed; const k = 1 - Math.exp(-Math.min(0.1, dt) * 14);
  - `_rot(bone, x, y, z)` _(line 565)_ — No comment above; code: _eTmp.set(x, y, z); _qTmp.setFromEuler(_eTmp);
  - `paintTrauma({ u, v, radius = 0.05, r = 0, g = 0, b = 0, a = 0 })` _(line 572)_ — No comment above; code: u, v, radius = 0.05, r = 0, g = 0, b = 0, a = 0 }) {
  - `_writeMask()` _(line 594)_ — No comment above; code: const S = HAND_MASK_SIZE, d = this.maskData, img = this.maskImage.data; for (let i = 0; i < d.length; i++) img[i] = Math.round(Math.min(1, d[i]) * 255);
  - `clearTrauma()` _(line 606)_ — No comment above; code: this.maskData.fill(0); this._writeMask();
  - `channelSums()` _(line 612)_ — No comment above; code: const d = this.maskData; const out = [0, 0, 0, 0]; for (let i = 0; i < d.length; i += 4) { out[0] += d[i]; out[1] += d[i + 1]; out[2] += d[i + 2]; out[3] += d[i + 3]; }
  - `maxChannel(ch)` _(line 619)_ — No comment above; code: const d = this.maskData; let mx = 0; for (let i = ch; i < d.length; i += 4) if (d[i] > mx) mx = d[i];
  - `summary()` _(line 627)_ — No comment above; code: const sums = this.channelSums(); return {
- **class `HandTrauma`** _exported, line 674_ — no inline comment in the source; read the body at line 674 of `game/src/handModel.js`.
  - `constructor(hands, { bioHours = null, enabled = true, strength = 1.0 } = {})` _(line 675)_ — No comment above; code: bioHours = null, enabled = true, strength = 1.0 } = {}) {
  - `resetHands()` _(line 693)_ — No comment above; code: for (const h of Object.values(this.hands)) if (h) { h.integrity = 1; h.destroyed = false; }
  - `strike(side, rec)` _(line 698)_ — queue a hand impact from a strike record (punch / hammer recoil / knife blood transfer)
  - `update(dt)` _(line 743)_ — fixed 120 Hz stepping
  - `_step()` _(line 762)_ — No comment above; code: if (!this.events.length) return; this.steps++;
  - `clearAll()` _(line 789)_ — No comment above; code: for (const h of Object.values(this.hands)) if (h) h.clearTrauma(); this.resetHands();
  - `summary()` _(line 798)_ — No comment above; code: const side = (h) => h ? Object.assign(h.summary(), { integrity: +(h.integrity == null ? 1 : h.integrity).toFixed(3), destroyed: !!h.destroyed }) : null;

### `game/src/heightCalibration.js` (200 lines, 10.5 KB)

**What this module does (from the file header):**

> heightCalibration.js — Height Calibration & Scale Normalization for THE CELL.
> One calibration pass (startup, or pause: key C / __game.calibrate) measures the player:
> eye height  = tracked head height above the floor (local-floor: camera world Y)
> arm span    = widest distance between the two tracked hands during the pass
> and derives every player-relative number from it, so a short or tall player gets the
> same feel:
> scale        = clamp(eyeHeight / 1.66 m, 0.85, 1.12)        (core STATURE_MIN..MAX)
> stature      = eyeHeight * 1.78 / 1.66                      (eye = 93.3 % of stature)
> armSpan      = measured span, else stature (span ~ height)
> reach        = base reach * armSpanScale                    (knife / fist / hammer rays)
> move speed   = 1.25 m/s * scale                             (locomotion bound)
> NPC stand-off= 0.55 m * armSpanScale                        (keeps hands off the NPC)
> grab distance= clamp(armSpan / 2 - 0.10 m, 0.38, 0.78)      (palm centre reach)
> The NPC is NEVER scaled by the player: its 1.701 m height and 0.9556 stature stay fixed
> (npc.scaledByPlayer = false), and grab distance is reported as a fraction of NPC height
> (npc.grabRatio) so the NPC proportions stay consistent for every player height.
> Sources:
> - Ready Player Me, "Setup the Player Avatar — Player Height Calibration": clamp the
> tracked head height (1.35..2.2 m), scale = height / default height.
> https://docs.readyplayer.me/ready-player-me/integration-guides/unity/setup-for-xr-beta/setup-the-player-avatar
> - VirtualCast, "Motion filter" / calibration: arm length (shoulder-wrist) ~ height*0.34,
> leg ~ height*0.52, shoulder width ~ height*0.25; scale the play area by eye/avatar ratio.
> https://blog.virtualcast.jp/blog/2019/12/motionfilter
> - Epic XR forum, "How to calibrate HMD to player height": read the headset height from
> the floor, use the controllers for arm length, keep a player/avatar height ratio.
> https://forums.unrealengine.com/t/how-to-calibrate-hmd-to-player-height/57480
> - VRC School, "Designing Scale-Friendly Systems": relative effects (reach, distances)
> scale with avatar height.
> https://vrc.school/docs/Other/Scale-Friendly
> - Meta Horizon OS "Grab specs" (grab reach / cone limits):
> https://developers.meta.com/horizon/design/grab_specs
> - A. Zenner / ACM CHI "Reach-bounded non-linear input amplification" (reach-bounded
> scaling of virtual arm reach):
> https://dl.acm.org/doi/fullHtml/10.1145/3313831.3376687

**Functions and classes (10 functions/methods, 1 classes):**

- **`median(arr)`** _(line 60)_ — No comment above; code: if (!arr.length) return null; const s = arr.slice().sort((a, b) => a - b);
- **class `HeightCalibration`** _exported, line 67_ — no inline comment in the source; read the body at line 67 of `game/src/heightCalibration.js`.
  - `constructor(opts = {})` _(line 68)_ — No comment above; code: }) {
  - `beginPass({ mode = this.mode, durationS = CAL_PASS_S } = {})` _(line 84)_ — Start a pass. At startup it runs in the background; when the game is paused (key C) the pass runs while the actor is frozen and ends on its own or on Done.
  - `samplePass(dt, { eyeHeightM = null, left = null, right = null } = {})` _(line 91)_ — Feed one frame of tracking data into the pass. Returns the summary when the pass ends.
  - `endPass()` _(line 105)_ — No comment above; code: const p = this.pass; if (!p) return this.summary();
  - `setMetrics({ eyeHeightM, armSpanM, source = 'manual' } = {})` _(line 133)_ — No comment above; code: eyeHeightM, armSpanM, source = 'manual' } = {}) {
  - `reset()` _(line 140)_ — No comment above; code: this.metrics = { eyeHeightM: REF_EYE_HEIGHT_M, armSpanM: REF_ARM_SPAN_M, source: 'default' }; this.pass = null;
  - `applyMetrics()` _(line 148)_ — No comment above; code: const eye = this.metrics.eyeHeightM, span = this.metrics.armSpanM; this.eyeHeightM = round(eye);
  - `summary()` _(line 175)_ — No comment above; code: const p = this.pass; return {
  - `text()` _(line 195)_ — one-line text for the HUD / status bar

### `game/src/main.js` (1559 lines, 78.3 KB)

**What this module does (from the file header):**

> THE CELL — Quest 3S VR anatomy combat test.
> Padded cell + Z-Anatomy NPC (skinned 15-bone body + inner organ mesh) + FreeBuff Combat
> Core + two weapons (knife / hammer) + a labelled readout of every strike.
> VR : WebXR immersive-vr, local-floor. Right controller = knife, left = hammer.
> Trigger = aimed strike, real swings also hit, right grip = X-ray organs,
> left stick = move, right stick = snap turn.
> Desktop test: mouse orbit, LMB = stab, RMB / Shift+LMB = hammer, X = X-ray, R = reset.

**Functions and classes (75 functions/methods, 0 classes):**

- **`floorY()`** _(line 23)_ — No comment above; code: FLOOR_Y;
- **`applyCamera()`** _(line 82)_ — No comment above; code: const cp = Math.cos(orbit.pitch), sp = Math.sin(orbit.pitch); camera.position.set(
- **`cellRaycast(o, d, maxDist)`** _(line 121)_ — analytic raycast for blood: the padded cell planes (floor, ceiling, 4 cushions, recessed door). O(1) per ray, so every blood drop can test the walls each frame without a triangle raycast against the 8k-triangle room. Re…
- **`add(t, nx, ny, nz, x, y, z)`** _(line 125)_ — No comment above; code: if (!(t >= 0 && t <= maxDist)) return; if (best && t >= best.t) return;
- **`recordHandStrike(rec, side)`** _(line 187)_ — No comment above; code: if (rec) handTrauma.strike(side === 'L' ? 'L' : 'R', rec);
- **`syncHandPoses()`** _(line 188)_ — No comment above; code: for (const s of slots) if (s.handRig) s.handRig.setPose(s.weaponName === 'fist' ? 'fist' : (s.weaponName === 'knife' ? 'knife' : 'grip'));
- **`bindHandToSlot(slot)`** _(line 192)_ — No comment above; code: const rig = hands[slot.hand === 'left' ? 'L' : 'R']; if (slot.handRig && slot.handRig.group.parent) slot.handRig.group.parent.remove(slot.handRig.group);
- **`makeSlot(index, defaultHand)`** _(line 200)_ — No comment above; code: const c = renderer.xr.getController(index); const g = renderer.xr.getControllerGrip(index);
- **`attachWeapon(slot)`** _(line 229)_ — each slot owns its own weapon model; the right hand can also be a bare fist
- **`rightSlot()`** _(line 243)_ — No comment above; code: return slots.find((q) => q.hand === 'right') || slots[0];
- **`toggleFist()`** _(line 244)_ — No comment above; code: const rs = rightSlot(); return setRightWeapon(rs.weaponName === 'fist' ? 'knife' : 'fist');
- **`setRightWeapon(name)`** _(line 248)_ — No comment above; code: const rs = rightSlot(); rs.weaponName = name === 'fist' ? 'fist' : 'knife';
- **`haptic(slot, strength = 0.5, ms = 55)`** _(line 258)_ — No comment above; code: try { if (slot.haptic && slot.haptic.pulse) slot.haptic.pulse(strength, ms); } catch (e) { /* ignore */ }
- **`triggerAttack(slot)`** _(line 262)_ — No comment above; code: if (!actor || !xrActive || menuState.open) return; const now = performance.now() / 1000;
- **`updateHands(dt, frame)`** _(line 282)_ — physics-following swings: the knife blade segment and the hammer head are tested each frame (every 2nd frame while the weapon moves fast) against the NPC.
- **`updateLocomotion(dt)`** _(line 336)_ — No comment above; code: const session = renderer.xr.getSession(); if (!session) return;
- **`movePlayerBy(dx, dz)`** _(line 384)_ — Move the VR floor rig with real room collision: wall cushions, door recess and closed door.
- **`constrainXRPlayer()`** _(line 401)_ — Room-scale guard: if the headset tracking carries the head into a cushion, push the whole floor rig back inside. This runs every XR frame, also while paused.
- **`makePanel(w, h)`** _(line 413)_ — No comment above; code: const cv = document.createElement('canvas'); cv.width = 768; cv.height = 432;
- **`wrapLines(c, text, maxW, maxLines = 2)`** _(line 450)_ — No comment above; code: const words = String(text || '').split(/\s+/); const lines = [];
- **`panelFrame(p, title, sub)`** _(line 463)_ — No comment above; code: const c = p.c, W = p.cv.width, H = p.cv.height; c.fillStyle = '#07090d'; c.fillRect(0, 0, W, H);
- **`drawKV(p, y, label, value, valueColor, small, maxLines = 2)`** _(line 475)_ — No comment above; code: const c = p.c, W = p.cv.width; c.fillStyle = '#7f8aa0'; c.font = '700 17px sans-serif'; c.textBaseline = 'top';
- **`stateText(s)`** _(line 490)_ — No comment above; code: if (s.dead) return 'DEAD — ' + (s.deathCause || 'fatal injury'); if (s.fatal) return 'ALIVE — fatal: ' + s.fatal.cause + ' (death in ' + s.fatal.remaining.toFixed(1) +...
- **`fmtForce(n)`** _(line 496)_ — No comment above; code: return n >= 1000 ? (n / 1000).toFixed(1) + ' kN' : Math.round(n) + ' N';
- **`drawDamageLines(p, y, dmg)`** _(line 497)_ — No comment above; code: if (!dmg) return y; const c = p.c;
- **`renderReadout()`** _(line 522)_ — No comment above; code: const p = readout; panelFrame(p, 'ANATOMY READOUT', 'FreeBuff Combat Core × Z-Anatomy');
- **`drawHelpPanel()`** _(line 582)_ — No comment above; code: const p = helpPanel; panelFrame(p, 'CONTROLS', actor && actor.xray ? 'X-RAY ON' : 'Z-Anatomy · Quest 3S');
- **`drawSettingsPanel()`** _(line 608)_ — No comment above; code: const p = settingsPanel, c = p.c, W = p.cv.width, H = p.cv.height; const on = !!settings.get('handDamage');
- **`renderSettingsMenu()`** _(line 656)_ — No comment above; code: const on = !!settings.get('handDamage'); if (settingsEl) settingsEl.classList.toggle('hidden', !(menuState.open && !xrActive));
- **`openSettingsMenu()`** _(line 669)_ — No comment above; code: menuState.open = true; menuState.hover = null; menuState.pointer = null; menuState._lastPx = null; menuState._lastPy = null; renderSettingsMenu();
- **`closeSettingsMenu()`** _(line 675)_ — No comment above; code: menuState.open = false; menuState.hover = null; menuState.pointer = null; if (menuLaser) menuLaser.visible = false;
- **`toggleSettingsMenu()`** _(line 682)_ — No comment above; code: return menuState.open ? closeSettingsMenu() : openSettingsMenu();
- **`setHandDamage(on)`** _(line 684)_ — No comment above; code: settings.set('handDamage', !!on); renderSettingsMenu();
- **`setStrength(x)`** _(line 691)_ — No comment above; code: settings.set('strengthModifier', x); handTrauma.setStrength(settings.get('strengthModifier'));
- **`settingsPanelPoint(slot)`** _(line 700)_ — No comment above; code: if (!slot || !slot.controller || !settingsPanel.mesh.visible) return null; settingsPanel.mesh.updateWorldMatrix(true, false);
- **`updateSettingsMenuPointer()`** _(line 721)_ — No comment above; code: if (!menuState.open || !xrActive) { if (menuLaser) menuLaser.visible = false;
- **`handleMenuSelect(slot)`** _(line 750)_ — No comment above; code: if (!menuState.open) return false; const hit = settingsPanelPoint(slot);
- **`escapeHtml(s)`** _(line 760)_ — No comment above; code: return String(s).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
- **`renderHud()`** _(line 763)_ — No comment above; code: if (!actor) { hudEl.innerHTML = 'loading…'; return; } const s = actor.snapshot();
- **`updateHelpDom()`** _(line 822)_ — No comment above; code: helpEl.innerHTML = `<kbd>Click</kbd> knife stab at cursor<br>` +
- **`updateStatus()`** _(line 835)_ — No comment above; code: if (!actor) { statusEl.textContent = 'loading…'; return; } const s = actor.snapshot();
- **`makeAudio()`** _(line 851)_ — No comment above; code: try { const AC = window.AudioContext || window.webkitAudioContext;
- **`ensureStarted(ctx = null)`** _(line 861)_ — No comment above; code: if (started) return actor; if (!npcGltf || !anatomy) throw new Error('assets are not loaded yet');
- **`hideOverlay()`** _(line 888)_ — No comment above; code: overlayEl.classList.add('hidden');
- **`showOverlay()`** _(line 889)_ — No comment above; code: overlayEl.classList.remove('hidden');
- **`onDesktopStart()`** _(line 891)_ — No comment above; code: const ctx = makeAudio(); ensureStarted(ctx);
- **`onVRStart()`** _(line 901)_ — No comment above; code: if (!navigator.xr) { ovStatus.textContent = 'WebXR is not available in this browser.'; return; } let session;
- **`screenRay(clientX, clientY)`** _(line 959)_ — No comment above; code: const r = canvas.getBoundingClientRect(); pointer.x = ((clientX - r.left) / r.width) * 2 - 1;
- **`stabAtScreen(clientX, clientY, { speed = 4.6, bladeLength = 0.30 } = {})`** _(line 967)_ — No comment above; code: speed = 4.6, bladeLength = 0.30 } = {}) {
- **`hammerAtScreen(clientX, clientY, { speed = 7.5 } = {})`** _(line 977)_ — No comment above; code: speed = 7.5 } = {}) {
- **`punchAtScreen(clientX, clientY, { speed = 7.0 } = {})`** _(line 986)_ — No comment above; code: speed = 7.0 } = {}) {
- **`tossNpc(opts = {})`** _(line 999)_ — Grab the NPC by the chest, lift him and throw him across the cell (DOPAMINE throw physics). Direction: toward the room centre (so the far wall cushion stops him); if he is already near the centre, toward the door wall (…
- **`shoveNpc(opts = {})`** _(line 1024)_ — Sustained chest shove toward the room centre (DOPAMINE shove physics: balance loss + steps).
- **`clampNum(v, a, b)`** _(line 1042)_ — No comment above; code: return v < a ? a : v > b ? b : v;
- **`flash(msg)`** _(line 1095)_ — No comment above; code: statusEl.dataset.flash = msg;
- **`updateCalibOverlay()`** _(line 1098)_ — No comment above; code: if (!calibBody) return; const s = calibration.summary(), p = s.pass;
- **`openPauseCalibration()`** _(line 1114)_ — No comment above; code: paused = true; calibPaused = true; calibration.beginPass({ mode: xrActive ? 'xr' : 'desktop', durationS: xrActive ? CAL_PASS_S : 0.8 });
- **`closePauseCalibration()`** _(line 1121)_ — No comment above; code: if (calibration.pass) calibration.endPass(); paused = false; calibPaused = false;
- **`sampleCalibration(dt, data = null)`** _(line 1131)_ — Feed one frame into the active calibration pass. `data` lets tests inject samples.
- **`updateCalibrationPass(dt)`** _(line 1159)_ — No comment above; code: if (!calibration.pass) return; if (xrActive || calibPaused || (calibration.pass && calibration.pass.mode === 'desktop')) sampleCalibration(dt, null);
- **`boot()`** _(line 1171)_ — No comment above; code: await RAPIER.init(); world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
- **`loop()`** _(line 1315)_ — No comment above; code: frameNo++; const dt = Math.min(clock.getDelta(), core.MAX_DELTA_TIME);
- **`serializeRecord(rec)`** _(line 1355)_ — No comment above; code: if (!rec) return null; const o = rec.out || {};
  - `cell()` _(line 1387)_ — No comment above; code: return { ...cellSummary(player.position),
  - `setPlayerPos(x, z)` _(line 1396)_ — No comment above; code: const r = resolveCircle(+x || 0, +z || 0, PLAYER_RADIUS, CELL_WALLS); player.position.x = r.x; player.position.z = r.z;
  - `walk(dx, dz, steps = 1)` _(line 1401)_ — No comment above; code: let r = null; for (let i = 0; i < Math.max(1, steps | 0); i++) r = movePlayerBy(+dx || 0, +dz || 0);
  - `physics()` _(line 1409)_ — No comment above; code: if (!actor) return null; const rig = actor.rig, doll = rig.doll, S = doll.S;
  - `hitScreen(x, y, { heavy = false } = {})` _(line 1440)_ — No comment above; code: heavy = false } = {}) {
  - `calibrate(opts = {})` _(line 1453)_ — No comment above; code: }) {
  - `menu()` _(line 1486)_ — No comment above; code: return { open: menuState.open, handDamage: settings.get('handDamage'), strengthModifier: settings.get('strengthModifier'),
  - `stabOrgan(organ, structure = null, { from = [0, 0, 1], dist = 0.75, bladeLength = 0.30, speed = 4.6, offset = [0, 0, 0] } = {})` _(line 1506)_ — stab an organ by name from a chosen direction: from=[0,0,1] (front), [1,0,0] (NPC's left), ...
  - `organCenter(organ, structure = null)` _(line 1516)_ — No comment above; code: if (!actor) return null; const c = structure ? actor.organWorldCenter(organ, structure) : actor.organGroupCenter(organ, null);
  - `snapshot()` _(line 1524)_ — No comment above; code: if (!actor) return null; return {
  - `labelsAtScreen(x, y)` _(line 1536)_ — No comment above; code: if (!actor) return null; const rc = screenRay(x, y);
  - `projectWorld(v)` _(line 1546)_ — No comment above; code: const p = new THREE.Vector3(v[0] ?? v.x, v[1] ?? v.y, v[2] ?? v.z).project(camera); return { x: (p.x * 0.5 + 0.5) * window.innerWidth, y: (-p.y * 0.5 + 0.5) * window.i...

### `game/src/npcActor.js` (723 lines, 36.8 KB)

**What this module does (from the file header):**

> NpcActor: binds the Z-Anatomy NPC (skinned 15-bone body + skinned organ mesh) to the
> FreeBuff Combat Core, and routes every hit through the anatomy database.
> NPC_Body    : 26,506 tris, 699 Z-Anatomy parts (npc_part_tris.bin labels every triangle)
> NPC_Organs  : 79,937 tris, 1,244 organ structures in 42 organ groups (v3.1 organ layer)
> NPC_Fascia  : 9,954 tris deep fascia sheets (v3.1, hidden; setFascia(true))
> NPC_Skin    : optional v4 one-piece solid skin GLB (?skin=solid)
> physics     : rig = createHitReactionSystem (15 Rapier bodies, 120 Hz, lethal: true)
> hit routing : knife stab -> surface part + organ ray (vital rules -> injury / death)
> hammer     -> blunt core hit through applyHandHit (weapon impulse)

**Functions and classes (26 functions/methods, 1 classes):**

- **`rng(seed)`** _exported, line 26_ — No comment above; code: let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
- **class `NpcActor`** _exported, line 34_ — no inline comment in the source; read the body at line 34 of `game/src/npcActor.js`.
  - `_captureRest()` _(line 202)_ — No comment above; code: this.root.updateMatrixWorld(true); this._rest = { rootWorld: this.root.matrixWorld.clone(), bones: {} };
  - `reset(x = this.spawn.x, z = this.spawn.z, yaw = this.spawn.yaw)` _(line 212)_ — No comment above; code: this.rig.reset({ x, z, yaw, floorY: this.floorY() }); this.binding.sync();
  - `update(dt)` _(line 234)_ — No comment above; code: this.rig.update(dt); this.binding.sync();
  - `setXray(on)` _(line 260)_ — No comment above; code: if (!this.organMesh) return false; this.xray = !!on;
  - `snapshot()` _(line 277)_ — No comment above; code: const B = this.rig.body.B; return {
  - `regionAtHit(hit)` _(line 315)_ — No comment above; code: return regionOfIntersection(this.mesh, hit);
  - `surfaceAtHit(hit)` _(line 319)_ — No comment above; code: if (!hit || hit.faceIndex == null) return null; return this.anatomy ? this.anatomy.surfaceByIdx(hit.faceIndex) : null;
  - `organAtHit(hit)` _(line 324)_ — No comment above; code: if (!hit || hit.faceIndex == null) return null; return this.anatomy ? this.anatomy.organByIdx(hit.faceIndex) : null;
  - `_ray(origin, dir, far = 10)` _(line 329)_ — No comment above; code: const o = origin.isVector3 ? origin : Array.isArray(origin) ? new THREE.Vector3(origin[0], origin[1], origin[2]) : new THREE.Vector3(origin.x, origin.y, origin.z);
  - `_record(rec)` _(line 339)_ — No comment above; code: this.lastRecord = rec; const entry = { type: rec.type, t: +this.rig.clock.time.toFixed(2), surface: rec.surfaceLabel,
  - `_applyOrgan(organRec, rule, { part, dir, point, speed = 0 })` _(line 351)_ — No comment above; code: part, dir, point, speed = 0 }) {
  - `die(cause, info = {})` _(line 385)_ — No comment above; code: }) {
  - `_coreDeath(e)` _(line 402)_ — No comment above; code: this.dead = true; this.deathCause = e.cause || 'fatal injury';
  - `_strike_knife(origin, dir, { reach = 2.0, bladeLength = 0.30, speed = 4.5, impulse = 14, handSide = 'R', grip = 'forward' } = {}, ctx = null)` _(line 427)_ — Ray from `origin` along `dir`: first body-surface hit, then the blade inside the body (up to bladeLength) is tested against the organ mesh.
  - `_applyDamage(dmg, frame, { part, hit })` _(line 527)_ — Applies the trauma model to the skin + blood flow: bruise (eye rule enforced in SkinFx), cut / laceration on the blood layer, and a bleeding wound for BloodFlow.
  - `_applyZone(zone, rule, { part })` _(line 564)_ — No comment above; code: part }) {
  - `_strike_hammer(origin, dir, { reach = 2.0, speed = 6.5, handSide = 'L', handOrigin = null } = {}, ctx = null)` _(line 580)_ — No comment above; code: reach = 2.0, speed = 6.5, handSide = 'L', handOrigin = null } = {}, ctx = null) {
  - `_handPose(point, dir)` _(line 622)_ — No comment above; code: const d = dir.clone().normalize(); const p = point.clone().addScaledVector(d, -0.055);
  - `_punch(hit, { dir = null, speed = 7.0, side = null, gloved = false, quiet = true } = {})` _(line 629)_ — No comment above; code: dir = null, speed = 7.0, side = null, gloved = false, quiet = true } = {}) {
  - `_strike_fist(origin, dir, { reach = 1.3, speed = 7.0, handSide = 'R' } = {}, ctx = null)` _(line 669)_ — No comment above; code: reach = 1.3, speed = 7.0, handSide = 'R' } = {}, ctx = null) {
  - `hitPart(part, { dir = { x: 0, y: 0, z: -1 }, impulse = 45, surface = 'knuckle', contactVelocity = null } = {})` _(line 678)_ — Direct impulse hit on the physics body centre (no mesh raycast).
  - `_organPointWorld(v, organMesh, boneId)` _(line 688)_ — Skinning transform of a rigid organ vertex: world = bone.matrixWorld * boneInverse * p. (The combat-core bones are written in world space; the GLB root stays at identity.)
  - `organWorldCenter(organQuery, structureQuery = null)` _(line 701)_ — World-space centre of an organ structure in the current pose (rest pose is exact; after a knock-down the organ proxy follows its bone).
  - `organGroupCenter(organQuery, structureQuery = null)` _(line 710)_ — World-space centre of an organ group (for tests: cast from in front of it).
  - `weaponWorldPose(side = 'R')` _(line 719)_ — No comment above; code: return this.binding.getSocket(side === 'R' ? 'weaponR' : 'weaponL');

### `game/src/ragdollCoupling.js` (393 lines, 19.0 KB)

**What this module does (from the file header):**

> ragdollCoupling.js — Bone Mapping & Ragdoll Coupling for THE CELL.
> Wires the humanoid rig's 15 bones (torso: pelvis + chest; upper body: head + arms;
> limbs: legs) into the combat core's active physics drives and keeps the visual pose
> clean across the animated <-> ragdoll transition:
> ANIMATED  (weight 0)  : bones = rest pose + procedural idle (head look, arm sway). The torso
> stays in the clean rest stance so surface labels and hit points
> match the anatomy map used by the trauma rules.
> BLEND     (0..1)      : after an impact the rig reacts; the visual pose eases from the
> animated pose to the physics pose over BLEND_IN_S (hit) or
> BLEND_KNOCK_S (knock-down), never jumping in one frame
> RAGDOLL   (weight 1)  : bones = physics (binding.sync), the ragdoll owns the body
> RECOVER               : physics recovery is velocity-clamped: every body's linear
> speed <= RECOVER_LIN_MAX and spin <= RECOVER_ANG_MAX, so the
> get-up cannot snap or fling; when the rig is back in stance the
> visual blends back to the animated pose over BLEND_OUT_S with
> per-bone angular speed <= BONE_ANG_MAX and pelvis speed
> <= RECOVER_LIN_MAX (velocity-clamped recovery, visual + physics)
> Joint limits: every articulated joint exposes the core JOINT_LIMITS entry (swing cone /
> twist for spherical joints, fold range for elbows and knees); a live check counts any
> joint whose swing angle is over its limit (soft tolerance 0.25 rad).
> Sources:
> - Vulkan Documentation Project, "The Ragdoll Handoff": ANIMATED -> BLENDED -> RAGDOLL
> states, capture the character velocity at the handoff, blend over a few frames.
> https://docs.vulkan.org/tutorial/latest/Advanced_glTF/Physics_Integration/04_ragdoll_handoff.html
> - Player Motion, "Animation to Ragdoll Blending Steps": copy the animated velocities
> at the switch, blend physics weight up over 0.1-0.3 s, snapshot the ragdoll pose and
> blend back into the get-up.
> https://playermotion.games/answers/ragdoll-blend-after-animation
> - Terry L, "Ragdoll Physics in Three.js with Rapier: Joints and Impulses" (kinematic
> lower body, dynamic upper body, hold 0.12 s after the hit then ramp the correction up
> over 0.45 s).
> https://terryl.in/en/blog/three-js-ragdoll
> - MasterAllArts, "Physics-Driven Animation — Active Ragdolls" (ANIM / RAGDOLL / BLENDING
> states, lerp from ragdoll pose to target anim pose).
> https://masterallarts.com/learn/threejs-from-zero/s3-06-physics-driven-animation
> - hashhackers, "Ragdoll Physics in Games: Constraints, Joints, and Blending" (~0.3 s

**Functions and classes (13 functions/methods, 1 classes):**

- **`limitAngleRad(lim)`** _exported, line 86_ — max allowed swing angle of a joint limit, radians
- **`limitLabel(lim)`** _exported, line 93_ — No comment above; code: if (!lim) return 'root (no joint)'; if (lim.type === 'hinge') return `hinge [${lim.min}, ${lim.max}] rad`;
- **class `RagdollCoupling`** _exported, line 101_ — no inline comment in the source; read the body at line 101 of `game/src/ragdollCoupling.js`.
  - `constructor(actor)` _(line 102)_ — No comment above; code: this.actor = actor; this.rig = actor.rig;
  - `_bindEvents()` _(line 148)_ — No comment above; code: this.rig.on('hit', (e) => { const imp = +(e && e.impulse) || 0;
  - `_resetState()` _(line 162)_ — No comment above; code: this.t = 0; this.w = 0;
  - `reset()` _(line 174)_ — No comment above; code: for (const id of this.order) { const b = this.bones[id];
  - `_animatedDelta(id, t)` _(line 190)_ — shift. Torso (pelvis, chest) stays at rest: a moving chest surface changes which skin triangle a ray hits (e.g. pectoral fascia vs pectoralis major), and the trauma labels must stay stable. Local-space Euler offsets in…
  - `_writeAnimated(t)` _(line 206)_ — No comment above; code: for (const id of this.order) { const b = this.bones[id];
  - `checkJointLimits()` _(line 219)_ — No comment above; code: const over = []; for (const id of this.order) {
  - `update(dt)` _(line 239)_ — Call right after actor.update(dt) (binding.sync has written the physics pose).
  - `_clampBodies(dt)` _(line 293)_ — No comment above; code: let clamped = 0; for (const id of this.order) {
  - `_blendVisual(dt, w)` _(line 320)_ — Visual blend: slerp(animated pose, physics pose, w) per bone, with a speed clamp so the visual pose can never jump (bone spin <= BONE_ANG_MAX, bone travel <= RECOVER_LIN_MAX).
  - `summary()` _(line 368)_ — No comment above; code: const bones = this.order.map((id) => { const b = this.bones[id];

### `game/src/settings.js` (39 lines, 1.3 KB)

**What this module does (from the file header):**

> settings.js — small persistent settings store for THE CELL.
> Hand damage is a real gameplay setting now (your hands take trauma only when ON).
> strengthModifier is reserved for the later strength system: very high strength plus
> hand damage ON can destroy your hands on a hard bare-knuckle punch.

**Functions and classes (3 functions/methods, 1 classes):**

- **class `GameSettings`** _exported, line 11_ — no inline comment in the source; read the body at line 11 of `game/src/settings.js`.
  - `constructor(initial = {})` _(line 12)_ — No comment above; code: }) {
  - `set(key, value)` _(line 19)_ — No comment above; code: if (!(key in DEFAULT_SETTINGS)) return false; const next = key === 'handDamage' ? !!value : Math.max(0.25, Math.min(5, +value || 1));
  - `toggle(key)` _(line 29)_ — No comment above; code: if (key !== 'handDamage') return this.get(key); this.set(key, !this.values.handDamage);

### `game/src/skinFx.js` (930 lines, 44.9 KB)

**What this module does (from the file header):**

> skinFx.js — dynamic real-skin response layer for the NPC body (Z-Anatomy écorché atlas).
> Two UV-space overlay layers on the real NPC base-colour atlas (2048² UV0):
> uBruiseMap : evolving contusions / haematomas / hilt rings (colour goes through the real
> haemoglobin breakdown: red -> dark red -> purple/blue -> green -> yellow -> fade;
> the rim ages faster than the core; deeper bruises appear later and last longer)
> uBloodMap  : blood ON the skin — stab slits, split lacerations, trickle trails, spatter;
> wet and glossy at first, drying darker (tint pass) over the next minutes
> plus vertex swelling / depression in the bind pose (uSwell[6]) so blows deform the body:
> fist = soft oedema bump peaking at ~24 h; hammer = stronger haematoma or a depressed centre
> on bone. The overlay textures follow every bone, so they stay on the skin in any pose.
> Real biological time for bruises: 1 real second = 2 biological hours (BIO_SCALE 7200), so the
> whole 2-week colour sequence plays out in about 3 minutes. Blood flow, clotting and drying run
> in real seconds (see bloodFlow.js).

**Functions and classes (38 functions/methods, 1 classes):**

- **`stageColour(hours)`** _exported, line 67_ — No comment above; code: const h = Math.max(0, hours); for (let i = 0; i < STAGES.length - 1; i++) {
- **`stageName(hours)`** _exported, line 79_ — No comment above; code: if (hours < 12) return 'fresh red'; if (hours < 24) return 'red-purple';
- **`bruiseLook(ageH, b = {})`** _exported, line 92_ — Full look of a bruise at biological age hours: core colour, rim colour (faster ageing), alpha (0..1) and the stage name.
- **`swellingCurve(hours, intensity = 0.8)`** _exported, line 119_ — swelling fraction over time: starts within minutes, peaks ~24 h, resolves over days, leaves a firmer residue for deep haematomas.
- **`closestOnTri(px, py, pz, ax, ay, az, bx, by, bz, cx, cy, cz, out)`** _(line 139)_ — closest point on triangle (Ericson, Real-Time Collision Detection)
- **class `SkinFx`** _exported, line 188_ — no inline comment in the source; read the body at line 188 of `game/src/skinFx.js`.
  - `constructor({ actor, size = 2048, bioScale = BIO_SECONDS_PER_REAL_SECOND } = {})` _(line 189)_ — No comment above; code: actor, size = 2048, bioScale = BIO_SECONDS_PER_REAL_SECOND } = {}) {
- **`mk()`** _(line 209)_ — No comment above; code: const cv = document.createElement('canvas'); cv.width = cv.height = size; const tex = new THREE.CanvasTexture(cv);
  - `_hookMaterial()` _(line 242)_ — No comment above; code: const mat = this.mesh.material; const prev = mat.onBeforeCompile;
  - `_buildLookup()` _(line 291)_ — No comment above; code: const geo = this.mesh.geometry; const pos = geo.attributes.position, uv = geo.attributes.uv;
  - `uvLookup(x, y, z)` _(line 330)_ — nearest bind-pose surface point + UV for a rest-local point
- **`scan(xx, yy, zz)`** _(line 335)_ — No comment above; code: if (xx < 0 || yy < 0 || zz < 0 || xx >= L.nx || yy >= L.ny || zz >= L.nz) return; const cell = L.cells[(zz * L.ny + yy) * L.nx + xx];
  - `restDirToUvAngle(dir, Tu, Tv)` _(line 380)_ — rest-space unit direction -> angle in canvas pixels (atan2(dyUp, dx) with canvas y down)
  - `_boneMatrix(part)` _(line 392)_ — No comment above; code: const bone = this.actor.binding.bones[part]; const sk = this.mesh.skeleton;
  - `worldToRest(worldPoint, part)` _(line 405)_ — world point -> rest-local point (bone bind space)
  - `restToWorld(restPoint, part)` _(line 412)_ — rest-local point -> world
  - `surfaceSnap(worldPoint, part)` _(line 419)_ — World point on a body part -> exact skin point + UV + outward normal (hugs the real mesh)
  - `hitFrame(hit, part, weaponDir = null)` _(line 435)_ — Raycast hit (mesh, skinned) -> rest-local position, UV frame, outward normal, rest direction
  - `addBruise(opts)` _(line 458)_ — Adds a contusion. The eye / eyelid rule is enforced here: returns null and counts eyeSkipped.
  - `_drawBruise(ctx, b, ageH)` _(line 497)_ — No comment above; code: const look = bruiseLook(ageH, b); if (!look || look.alpha <= 0.004) return;
- **`layer(col, alpha, rad, ring, mid, core)`** _(line 512)_ — No comment above; code: ctx.save(); ctx.translate(cx + jx, cy + jy);
  - `redrawBruiseCanvas()` _(line 569)_ — No comment above; code: const c = this.bruise.c, S = this.size; c.setTransform(1, 0, 0, 1, 0, 0);
  - `paintBloodStroke(u0, v0, u1, v1, widthM, mPerUv, alpha = 0.85, tone = 'venous')` _(line 590)_ — No comment above; code: const S = this.size; if (Math.abs(u1 - u0) > 0.12 || Math.abs(v1 - v0) > 0.12) return 0;
  - `paintBloodDab(u, v, radiusM, mPerUv, alpha = 0.85, tone = 'venous')` _(line 622)_ — No comment above; code: const S = this.size; const pxPerM = this._uvScale(mPerUv);
  - `addCut({ uv, mPerUv, lengthM, widthM = 0.002, angle = 0, shape = 'slit', born = null, tone = 'dark' })` _(line 644)_ — cut / laceration / stab slit on the skin: stored and drawn once (plus fresh bleeding rim)
  - `_drawCut(cut)` _(line 653)_ — No comment above; code: const S = this.size, c = this.blood.c; const pxPerM = this._uvScale(cut.mPerUv);
  - `splatOnSkin(worldPoint, part, radiusM = 0.004, n = 3, tone = 'venous')` _(line 681)_ — splash / spatter drops landing on the body
  - `update(dt)` _(line 702)_ — No comment above; code: const h = Math.max(0, Math.min(0.1, dt)); this.bioTime += h * this.bioScale;
  - `_updateSwell()` _(line 737)_ — No comment above; code: const entries = []; for (const b of this.bruises) {
  - `_initFace()` _(line 774)_ — No comment above; code: this.face = FACE_ZONES.map((z) => ({ id: z.id, load: 0, hits: 0, born: -1, last: -1, ampM: 0, shift: [0, 0, 0], flatM: 0 }));
  - `faceHit(rest, opts = {})` _(line 782)_ — Register a blow at a rest-local point. Returns true when it landed on the face. Each zone near the impact gains load; swelling = maxM * (1 - e^(-k*load)), so the 2nd, 3rd, 4th hit on the same spot each make it bigger, w…
  - `_updateFace()` _(line 816)_ — No comment above; code: if (!this.face || !this.u.uFace) return; FACE_ZONES.forEach((Z, i) => {
  - `faceSummary()` _(line 833)_ — No comment above; code: if (!this.face) return []; return this.face.filter((s) => s.hits > 0).map((s) => ({ zone: s.id, hits: s.hits, load: +s.load.toFixed(2),
  - `_computeBoneCenters()` _(line 843)_ — Bone breaks are not built yet. When they are, call onBoneBreak(part, severity) (part = body id such as 'forearmL', 'shinR', 'head'; severity 0..1) and the skin swells around the bone with the same time curve as bruises:…
  - `onBoneBreak(part, severity = 0.6, { restPoint = null } = {})` _(line 859)_ — No comment above; code: restPoint = null } = {}) {
  - `bruiseList()` _(line 879)_ — No comment above; code: return this.bruises.map((b) => { const ageH = (this.bioTime - b.born) / 3600;
  - `sampleBruiseRgb(id)` _(line 894)_ — No comment above; code: const b = this.bruises.find((x) => x.id === id); if (!b) return null;
  - `summary()` _(line 903)_ — No comment above; code: const l = this.bruiseList(); return {
  - `reset()` _(line 915)_ — No comment above; code: this.bruises.length = 0; this.cuts.length = 0; this._nextId = 1; this.eyeSkipped = 0; this.bioTime = 0; this._bruiseAcc = 1; this._bruiseForce = false; this._bloodAcc ...

### `game/src/teeth.js` (378 lines, 15.6 KB)

**What this module does (from the file header):**

> teeth.js — per-tooth damage for the NPC mouth.
> 28 teeth come from the Z-Anatomy parts (category "teeth"): 14 upper + 14 lower,
> left / right. Each tooth keeps its own state:
> intact -> cracked -> broken -> knocked out (missing) -> shattered
> For now teeth are damaged only by:
> - hammer hits to the mouth area (any solid hit escalates the nearest teeth)
> - punches thrown hard (speed threshold) and repeated punches to the same teeth
> area (damage accumulates and spreads to neighbouring teeth)
> A knocked-out / shattered tooth is covered in the mouth by a dark socket overlay
> (rigidly skinned to the head bone) and throws ivory fragments through the combat
> core's gore system. Reset clears all tooth state and overlays.

**Functions and classes (19 functions/methods, 1 classes):**

- **`toothStateForDamage(damage)`** _exported, line 39_ — No comment above; code: const t = TEETH_RULES.punch.thresholds; if (damage >= t.shattered) return 'shattered';
- **class `TeethSystem`** _exported, line 48_ — no inline comment in the source; read the body at line 48 of `game/src/teeth.js`.
  - `constructor({ actor })` _(line 49)_ — No comment above; code: actor }) {
  - `_buildVisuals()` _(line 85)_ — No comment above; code: const actor = this.actor; const sk = actor.mesh && actor.mesh.skeleton;
  - `_refreshVisual(t)` _(line 147)_ — No comment above; code: if (!t.vis) return; const g = t.vis.group;
  - `_syncFrame()` _(line 159)_ — No comment above; code: if (!this.headBone) return; this.headBone.updateWorldMatrix(true, false);
  - `update(dt)` _(line 179)_ — No comment above; code: void dt; this._syncFrame();
  - `_mouthInfo(rest)` _(line 185)_ — No comment above; code: const r = Array.isArray(rest) ? rest : [rest.x, rest.y, rest.z]; const x = +r[0], y = +r[1], z = +r[2];
  - `_zoneFor(info)` _(line 196)_ — No comment above; code: const near = info.sorted[0].t; const x = info.rest[0];
  - `_setState(t, newState, cause, extra = {})` _(line 203)_ — No comment above; code: }) {
  - `_escalate(t, addRanks, cause, extra)` _(line 232)_ — No comment above; code: const newRank = clamp(t.rank + Math.max(0, addRanks | 0), 0, 4); const newState = TOOTH_STATES[newRank];
  - `_addDamage(t, dmg, cause, extra)` _(line 241)_ — No comment above; code: if (!(dmg > 0)) return null; t.hits++;
  - `_toothWorld(t)` _(line 250)_ — No comment above; code: this._tmpV.set(t.cx, t.cy, t.frontZ - 0.006).applyMatrix4(this._frame); return { x: this._tmpV.x, y: this._tmpV.y, z: this._tmpV.z };
  - `_spawnFragments(t, count, extra = {}, cause = '')` _(line 255)_ — No comment above; code: }, cause = '') {
  - `impact(kind, { restLocal = null, speed = 0, dir = null, point = null, strength = 1 } = {})` _(line 270)_ — kind: 'hammer' | 'fist'. Returns { mouth, changed, ... } or null when not the mouth.
  - `counts()` _(line 332)_ — No comment above; code: const c = { intact: 0, cracked: 0, broken: 0, missing: 0, shattered: 0 }; for (const t of this.teeth) c[t.state] = (c[t.state] || 0) + 1;
  - `presentCount()` _(line 337)_ — No comment above; code: const c = this.counts(); return this.teeth.length - c.missing - c.shattered;
  - `lostCount()` _(line 341)_ — No comment above; code: const c = this.counts(); return c.missing + c.shattered;
  - `reset()` _(line 346)_ — No comment above; code: for (const t of this.teeth) { t.state = 'intact'; t.rank = 0; t.damage = 0; t.hits = 0; t.lastCause = null; t.lastT = 0;
  - `summary()` _(line 361)_ — No comment above; code: const counts = this.counts(); return {

## 6. Vendor library — Freebuff Combat Core (`game/vendor/freebuff-combat-core/`)

A third-party combat library bundled with the game. It provides the physics ragdoll
(`CoreRagdoll`), hit detection and trauma zones (`HitDetection`), gore and blood (`GoreSystem`),
and the rig-to-physics mapping (`RigMapping`). Game modules import it as `../../vendor/...`.

- `vendor/freebuff-combat-core/INTEGRATION.md` — 24.8 KB (documentation / package metadata)
- `vendor/freebuff-combat-core/README.md` — 7.4 KB (documentation / package metadata)
### `vendor/freebuff-combat-core/index.js` (6 lines)

> FreeBuff Combat Core - single package entry point.

_No named functions found in this file (data or config only)._

- `vendor/freebuff-combat-core/package.json` — 628 B (documentation / package metadata)
### `vendor/freebuff-combat-core/CoreRagdoll/constants.js` (171 lines)

> CoreRagdoll/constants.js - every tunable of the active-ragdoll core.
> Reference skeleton: 15 rigid bodies, 14 articulated joints, 1.78 m human.
> Angles are radians. Impulses are N*s. Lengths are metres.

_No named functions found in this file (data or config only)._

### `vendor/freebuff-combat-core/CoreRagdoll/index.js` (4 lines)

_No named functions found in this file (data or config only)._

### `vendor/freebuff-combat-core/CoreRagdoll/ragdoll.js` (4321 lines)

> doll.js - the active ragdoll, with no renderer in it.
> 15 Rapier bodies, spherical joints, capped torque drives ("muscles"), a balance
> controller, and punch impulses at the contact point. Runs in the browser and in node.
> Design rules taken from the active-ragdoll references (see reports/haymaker-research.md):
> - critical damping: kd ~ 2*sqrt(kp * I), drives capped in N.m
> - per-group stiffness: legs stiff, spine softer, arms floppy
> - a hit weakens the drives at the struck body, so the impulse reaches the body first
> - balance is a capped helper torque on the pelvis plus a COM-over-feet force

- **`swingLimitAt(lim, vx, vz)`** _(line 62)_ — No comment above; code: const h = Math.hypot(vx, vz); if (h < 1e-6) return Math.min(lim[0], lim[1], lim[2]);
- **`_hingeTune(g, m)`** _exported, line 113_ — No comment above; code: HINGE_GAIN = g; HINGE_KMAX = m;
- **`qSlerp(a, b, t)`** _(line 198)_ — No comment above; code: let bx = b.x, by = b.y, bz = b.z, bw = b.w; let d = a.x * bx + a.y * by + a.z * bz + a.w * bw;
- **`axisOf(q, out)`** _(line 223)_ — rotate the +Y unit vector by a quaternion, so we can compare body axes
- **`quatFromAxisAngle(ax, ang)`** _(line 232)_ — No comment above; code: const s = Math.sin(ang / 2); return { x: ax.x * s, y: ax.y * s, z: ax.z * s, w: Math.cos(ang / 2) };
- **`angleTo(a, b)`** _(line 236)_ — No comment above; code: const d = Math.max(-1, Math.min(1, V.dot(a, b))); return Math.acos(d);
- **`qMul(a, b)`** _(line 242)_ — No comment above; code: return { x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
- **`rotVec(q, v)`** _(line 250)_ — No comment above; code: const { x, y, z, w } = q; const tx = 2 * (y * v.z - z * v.y);
- **`qConj(q)`** _(line 257)_ — No comment above; code: return { x: -q.x, y: -q.y, z: -q.z, w: q.w };
- **`qDelta(qa, qb)`** _(line 259)_ — axis * angle of the shortest rotation from qa to qb
- **`statureForEye(playerEye)`** _exported, line 274_ — Height match: the scale that puts an actor's eyes level with a reference eye height. Clamped so a bad calibration reading cannot make a giant or a child.
- **`massScaleForBuild(build)`** _exported, line 282_ — No comment above; code: return BUILD_MASS[build] ?? 1;
- **`createDoll(RAPIER, world, cfg)`** _exported, line 288_ — No comment above; code: cfg = Object.assign({ iterations: 6, driveScale: 1, footFriction: FOOT_FRICTION, groundFriction: GROUND_FRICTION,
- **`emit(t, extra)`** _(line 513)_ — No comment above; code: if (events.length > 64) events.shift(); events.push(Object.assign({ t }, extra || {}));
- **`setResidual(fn)`** _(line 531)_ — No comment above; code: residualFn = fn || null; ctl.residual = {};
- **`upOf(b)`** _(line 536)_ — No comment above; code: return axisOf(b.rb.rotation(), tmp);
- **`setPose(x, z, yaw, floorY, railed)`** _(line 557)_ — No comment above; code: if (railed) { const dx = x - pose.x, dz = z - pose.z;
- **`localToWorld(lx, ly, lz, out)`** _(line 587)_ — No comment above; code: const c = Math.cos(pose.yaw), s = Math.sin(pose.yaw); lx *= ST; ly *= ST; lz *= ST; // DOPAMINE: arm poses follow the rig's height
- **`poseBodyTo(id, lx, ly, lz, k)`** _(line 608)_ — No comment above; code: const b = bodies.get(id), chest = bodies.get('chest'); if (!b || !chest) return;
- **`poseArm(side, kind, w, dt)`** _(line 686)_ — pose one arm only: a man with a hurt eye guards it with that hand
- **`poseArms(kind, w, dt)`** _(line 704)_ — No comment above; code: poseArm(1, kind, w, dt); poseArm(-1, kind, w * 0.72, dt);
- **`poseHitArms(dt)`** _(line 714)_ — arm counters, and the hands rise only as much as pain/load asks. Targets are continuous offsets from the chest, driven by the live load and balance, so no two hits share a stored pose and nothing plays back as a clip.
- **`react(partId, dirIn, jIn)`** _(line 741)_ — direction and angle, its force, and his current balance/fatigue/pain/damage decide how much tone, step and stance he loses. Direction is expressed in his local frame so the step follows the actual push (diagonal, side,…
- **`brace(dirIn)`** _(line 791)_ — a thrown object is coming: hands up and turn away, before it lands
- **`cover()`** _(line 802)_ — rocked: keep the hands high for a moment
- **`aimArmAt(side, t)`** _(line 814)_ — the SAME direction target, so the arm stays straight and the elbow hinge stays in its range (two independent direction targets made the elbow joint stall the arm). The drives then carry the arm to the target instead of…
- **`reactionStep(dt)`** _(line 832)_ — No comment above; code: if (R.kind !== 'none') { R.t += dt;
- **`getupStageId()`** _(line 939)_ — attached; a brainless doll (app/fp, headless tests) derives it from hip height so he still goes hands-and-knees -> plant -> rise instead of levitating to guard with no hands down.
- **`getupFootFwd(stage, side)`** _(line 950)_ — all4/roll both feet trail behind the hips so the shins kneel on the floor; plant puts the right foot flat in front (right hand on that knee, left hand down) and trails the left knee; rise feet under hips.
- **`reanchorPose(dt)`** _(line 960)_ — to be dragged back by the root servo. When an outside force (a hit, your hands, or a capture point outside his feet) has moved the body, the spot he defends follows the body instead. The feet then re-plant under him.
- **`quatDownTo(dx, dy, dz)`** _(line 995)_ — No comment above; code: const l = Math.hypot(dx, dy, dz) || 1; const nx = dx / l, ny = dy / l, nz = dz / l;
- **`legIK(side)`** _(line 1009)_ — the law of cosines gives the knee, and the knee is always bent toward his front (the pole that is left of the leg axis is removed). The thigh and shin are driven to those directions, so the joint — not three separate se…
- **`applyRoot(dt)`** _(line 1190)_ — No comment above; code: if (S.phase === 'limp') { S.hitT = 0; return; } const feetGrounded = (() => {
- **`spot(lx, lz)`** _(line 1214)_ — No comment above; code: ({
- **`riseAssist(dt, strength)`** _(line 1602)_ — thigh and shin and the foot servo owns the feet. The old last-resort pose blend was a hard setRotation/setTranslation on every body (including legs) and ran even when he was in your hands. It is now gated and uses a bou…
- **`kick(a, b, ax, k)`** _(line 1654)_ — No comment above; code: const wb = b.rb.angvel(), wa = a.rb.angvel(); b.rb.setAngvel({ x: wb.x + ax.x * k, y: wb.y + ax.y * k, z: wb.z + ax.z * k }, true);
- **`turnAbout(body, off, ax, ang, free)`** _(line 1661)_ — turn a body by ang about the world axis ax, around its joint point (local offset off). It is never moved down by this, so a limb cannot be pushed through the floor.
- **`floorTop(bd)`** _(line 1675)_ — lowest legal centre height for a segment lying on the deck
- **`turnSubtree(body, off, ax, ang, free)`** _(line 1685)_ — elbow sideways 33 deg in mechanics_test, from hip/shoulder projections the shin/forearm never followed. The subtree keeps distal relative angles exactly; only the projected joint changes.
- **`elbowStop(bone)`** _(line 1707)_ — the elbow clamp, called once before the step and again after it: the drives run after applyBones and would undo a pre-step only correction, which is why kneeStop() runs in finish() as well.
- **`ankleAngles(side)`** _(line 1799)_ — No comment above; code: const shin = bodies.get('shin' + side), foot = bodies.get('foot' + side); if (!shin || !foot) return null;
- **`ankleStop()`** _(line 1811)_ — No comment above; code: if (S.phase === 'limp' && (S.downT > 0 || S.dead)) return; if (S.phase === 'stance' || S.phase === 'falling') return; // drives own the feet; kicking them broke walk...
- **`coneStop()`** _(line 1852)_ — The velocity kick in applyBones cannot hold the cone against the get-up servos + floor: measured head-centre 7 cm from chest centre. Rotate the child back onto its cone about the joint, bounded per step (no teleport).
- **`ankleProject()`** _(line 1875)_ — ANKLE PROJECTION: same story - the velocity kick let the foot roll 87 deg during get-up. Bounded rotation back into pitch/roll range, recover/limp only (stance/falling drives own the feet; KO settle owns the floor body).
- **`inertiaOf(b)`** _(line 1916)_ — moved the child by k and the parent by a flat 0.4k whatever the masses, so a wrist correction shoved the forearm and a spine correction barely touched the pelvis it needed to move.
- **`pdKick(a, b, axis, over, kp, cap, minShareB)`** _(line 1924)_ — it is critically damped by construction and cannot rubber-band: a joint arriving fast is braked, a joint held past range is walked back at a bounded rate, and neither gains energy.
- **`swingTwistOf(bone)`** _(line 1942)_ — rotation about that axis (2*atan2(qr.y, qr.w) is the swing-twist split for a Y long axis). Rest pose is identity-relative for every spherical joint here (guard arms are pure X rotations), so no rest offset is needed.
- **`swingTwistPD(bone)`** _(line 1959)_ — pre-step: soft band + hard PD on swing and twist, so the solver never receives a joint already travelling through its limit (tunnelling is how a 120 Hz step turns a limit into a suggestion).
- **`swingTwistProject()`** _(line 2021)_ — renderer sees; the bound (<=0.18 rad/step) is what keeps it from reading as a teleport, and a limp KO body gets the smallest bound so the flop still flops - it just stops where a real neck/shoulder/hip stops.
- **`projectAnchors(iters)`** _(line 2069)_ — EVERY bone including a held/yanked arm - that grab is exactly when the old code skipped arms and measured a 12 cm wrist gap. The parent moving toward the child is what drags the body after a grabbed limb.
- **`plantedFoot(side)`** _(line 2092)_ — slips a planted foot), so double support keeps the old endpoint closure, which never moves a foot directly except the ankle's own protected share.
- **`plantProject(dt)`** _(line 2162)_ — Locomotion only (walking/walkTo): stance, never the swing foot, never while held/yanked, and a hit, disturbance or body-shot hunker lets the feet shuffle/step back instead of nailing him down (FAILURE 5).
- **`applyBones()`** _(line 2208)_ — No comment above; code: for (const bone of bones) { const { a, b } = bone;
- **`jointStrain()`** _(line 2312)_ — No comment above; code: const out = {}; for (const bone of bones) if (HINGE[bone.name] || /^sh/.test(bone.name)) out[bone.name] = { over: bone.over || 0, strain: bone.strain || 0, peak: bone....
- **`qm(a, b)`** _(line 2321)_ — DOPAMINE's aimQ (one direction for both leg bones) is gone: FAILURE 4 replaced it with legIK(), which gives a hip and a knee angle. Only the quaternion product is left.
- **`applyDrives(dt)`** _(line 2327)_ — No comment above; code: if (S.phase === 'stance' && residualFn) residualFn(dt); const seiz = ctl.seizure && ctl.seizure.t > 0 ? ctl.seizure : null;
- **`postArmDrive()`** _(line 2558)_ — No comment above; code: const ht = ctl.handTarget; if (!ht) return;
- **`spinAbout(body, point, ax, ang)`** _(line 2640)_ — turn a body about a world point by ang; the point stays where it is
- **`kneeStop()`** _(line 2650)_ — No comment above; code: for (const bone of bones) { const h = HINGE[bone.name];
- **`isGaitWalking()`** _(line 2712)_ — One gait predicate gates all walking-only balance and posture controllers. Keeping this in the physics owner prevents fight-footwork and ordinary walking from receiving contradictory support rules.
- **`gaitFootTarget(side)`** _(line 2729)_ — speed, so the swing target (servo and leg IK read the same shifted target) leads the brain's spot along his facing. The planted foot is never shifted: it stays where it landed.
- **`applyBalance()`** _(line 2741)_ — No comment above; code: const pelvis = bodies.get('pelvis'); const up = upOf(pelvis);
- **`isDown()`** _(line 2852)_ — while he was still falling it capped spin at 0.25 rad/s and braked the fall, so a KO sometimes floated down in slow motion (uppercut read perfect because the launch, not the fall, carried it)
- **`clampVelocities()`** _(line 2858)_ — No comment above; code: const calm = S.hitT <= 0 && !S.held && !S.yanked && (ctl.sit || 0) <= 0 && S.sit <= 0.5 && (S.phase === 'stance' || S.phase === 'recover');
- **`setBrain(b)`** _(line 2935)_ — No comment above; code: brain = b;
- **`lowPelvis()`** _(line 2949)_ — untouched (gravity, contacts and real hits are not controller writes). on the floor (sitting, kneeling, crawling); a standing 'recover' (hunker-recover, stagger) is locomotion and keeps its own momentum, or he could not…
- **`bodyMomentum()`** _(line 2950)_ — No comment above; code: let px = 0, py = 0, pz = 0; for (const b of list) { const v = b.rb.linvel(), m = b.mass || (b.mass = b.rb.mass()); px += v.x * m; py += v.y * m; pz += v.z * m; }
- **`prepare(dt)`** _(line 2955)_ — No comment above; code: const conserve = cfg.conserveMomentum !== false && !S.held && !S.lifted && !S.yanked && !S.grabbed && (S.phase === 'falling' || S.phase === 'limp' || (S.phase === 'rec...
- **`prepareInner(dt)`** _(line 2974)_ — No comment above; code: const liftNow = !!(S.lifted || S.held); if (liftNow) S._wasLifted = true;
- **`grip(partId, target, opts)`** _(line 3071)_ — No comment above; code: const b = bodies.get(partId); if (!b || !target) return false;
- **`syncGripFlags()`** _(line 3105)_ — No comment above; code: if (!grips.size) return; S.grabbed = true;
- **`releaseGrip(partId, vel)`** _(line 3126)_ — No comment above; code: const parts = partId ? [partId] : [...grips.keys()]; let released = 0, threw = false;
- **`gripState()`** _(line 3169)_ — No comment above; code: return [...grips.entries()].map(([part, g]) => { const b = bodies.get(part), p = b.rb.translation();
- **`applyGrips(dt)`** _(line 3179)_ — No comment above; code: if (!grips.size) return; syncGripFlags(); // flags are re-asserted every tick: nothing drops the hold
- **`gripProject(dt)`** _(line 3269)_ — when the summed hand force cap beats body weight - one hand under a heavy body lags vertically instead of detaching or hoisting him. Whole-body translation preserves every joint anchor exactly.
- **`antiTeleport()`** _(line 3301)_ — No comment above; code: if (!S.prevPos) S.prevPos = new Map(); for (const b of list) {
- **`floorGuard()`** _(line 3326)_ — UNDER the floor in one solver step; the contact then propels the limp body like a sled for metres (measured 4.8 m) with legs scissoring through the deck. No body centre legitimately goes below the floor.
- **`dollContactPush()`** _(line 3363)_ — Whole-body push-apart between different dolls in the same world. Each skeleton moves as one piece, so no joint is stretched and a doll never hits itself.
- **`seg(p, q, r, sPt)`** _(line 3381)_ — closest points between the two spine segments (pelvis -> chest)
- **`finish(dt)`** _(line 3446)_ — No comment above; code: const conserve = cfg.conserveMomentum !== false && !S.held && !S.lifted && !S.yanked && !S.grabbed && (S.phase === 'falling' || S.phase === 'limp' || (S.phase === 'rec...
- **`finishInner(dt)`** _(line 3518)_ — No comment above; code: if (S.phase === 'recover' && !S.held && !S.yanked && S._preQY) { const pel = bodies.get('pelvis');
- **`freeze(t)`** _(line 3773)_ — taps. Now the velocities the punch gave him are stored when the hold starts, he is held still, and the stored motion is handed back the moment the hold ends: the stop-then-snap that makes a hit crack and then carry weig…
- **`headSnap(head, dir, jj, point, conc)`** _(line 3793)_ — fast about the neck before the trunk has moved at all; the chest follows a beat later and smaller. Rotation axis = (neck -> contact) x blow direction, so a hook turns the face, an uppercut tips the chin up and back, a s…
- **`lagStep(dt)`** _(line 3828)_ — No comment above; code: if (S.snapQ && S.snapQ.n > 0) { const h = bodies.get('head'), w = h.rb.angvel(), q = S.snapQ;
- **`collapseStep(dt)`** _(line 3857)_ — No comment above; code: S.collapseT += dt; const t = S.collapseT;
- **`step(dt)`** _(line 3868)_ — No comment above; code: const n = dt > FIXED * 1.05 ? Math.min(4, Math.ceil(dt / FIXED)) : 1; if (n === 1) { prepare(dt); world.step(); return finish(dt); }
- **`knockout(sec)`** _(line 3885)_ — the body model owns this: he is out for `sec` seconds
- **`kill()`** _(line 3898)_ — No comment above; code: S.phase = 'limp'; S.dead = true;
- **`guardEye(side)`** _(line 3907)_ — No comment above; code: if (S.phase !== 'stance') return; R.kind = 'eyeguard';
- **`neutralPose(x, z, yaw, floorY)`** _(line 3917)_ — NEUTRAL POSTURE: forward kinematics from NEUTRAL_POSTURE_RAD. Places all 15 bodies, zeroes all linear/angular velocities and resets the PD targets to neutral.
- **`reset()`** _(line 3956)_ — No comment above; code: for (const b of list) { const sp0 = spawn.get(b.spec.id);
- **`resetAt(x, z, yaw, floorY)`** _(line 4001)_ — FIX: reset and stand him at a spot, facing yaw (reset() alone puts him at 0,0)
- **`pelvisOk()`** _(line 4014)_ — No comment above; code: S.headY = bodies.get('head').rb.translation().y;
- **`strike(kind, side)`** _(line 4022)_ — No comment above; code: const s = STRIKE[kind]; if (!s) return null; const b = bodies.get('head'); if (!b) return null;
- **`worldDirToLocal(d)`** _(line 4060)_ — No comment above; code: const c = Math.cos(pose.yaw), sn = Math.sin(pose.yaw); return { x: d.x * c - d.z * sn, z: d.x * sn + d.z * c };
- **`shove(partId, dirIn, forceN, dt, pointIn)`** _(line 4073)_ — root yields while it lasts, and the feet are sent stepping WITH the push in proportion to the momentum taken in, so he stumbles back over as many steps as it takes, or goes over. doll.shove('chest', {x,y,z}, 300, FIXED,…
- **`impact(id, strength)`** _(line 4113)_ — an outside body (a first person fist) landed: the muscles go slack there for a moment and the stance root lets go, so the contact impulse can move the body.
- **`hitAt(id, dirIn, j, pointIn, info)`** _(line 4133)_ — a share of it into the pelvis, so the punch turns the whole man, not one joint. The same physical rule runs for every part: contact point gives the torque, force + angle + current body state give the balance cost and tr…
- **`state()`** _(line 4225)_ — No comment above; code: const pelvis = bodies.get('pelvis').rb.translation(); _stateExtra.blendRuns = S.blendRuns || 0;
- **`stretch()`** _(line 4266)_ — how far the anchors of the worst joint have come apart: 0 means the skeleton is whole. This is the number that tells a stretched limb from a solid one.
- **`momentum()`** _(line 4282)_ — HANDOFF G: momentum summary for release/throw conservation. Linear COM momentum and an approximate angular momentum (0.4 m r^2 inertia per body; Rapier inertia is not exposed by the compat build).

### `vendor/freebuff-combat-core/CoreRagdoll/reaction.js` (482 lines)

> CoreRagdoll/reaction.js - the active-ragdoll orchestrator.
> Owns one 15-body ragdoll (ragdoll.js), one trauma model (HitDetection/body.js) and a
> 120 Hz fixed physics clock with a decoupled 30 Hz control loop. It is the clean
> external interface for hit, shove, knockdown and reset calls:
> const rig = createHitReactionSystem(RAPIER, world, { floorY: () => 0 });
> rig.applyHandHit({ handPose, handVel, handOmega, part: 'head', point, dir });
> rig.applyHit({ part: 'chest', point, dir, impulse: 60, surface: 'knuckle' });
> rig.applySurfaceImpact({ part: 'head', speedDrop: 4.2, surface: 'concrete' });

- **`qConj(q)`** _(line 34)_ — quaternion helpers (plain {x,y,z,w}, no library dependency)
- **`rotVec(q, v)`** _(line 35)_ — No comment above; code: const { x, y, z, w } = q; const tx = 2 * (y * v.z - z * v.y), ty = 2 * (z * v.x - x * v.z), tz = 2 * (x * v.y - y * v.x);
- **`createHitReactionSystem(RAPIER, world, opts = {})`** _exported, line 41_ — No comment above; code: }) {
- **`emit(type, data)`** _(line 67)_ — No comment above; code: const ev = Object.assign({ type, t: +clock.time.toFixed(4) }, data || {}); eventQueue.push(ev);
- **`on(type, fn)`** _(line 78)_ — No comment above; code: if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(fn);
- **`drainEvents()`** _(line 83)_ — No comment above; code: return eventQueue.splice(0, eventQueue.length);
- **`partFrame(partId)`** _(line 85)_ — No comment above; code: const b = doll.bodies.get(partId); if (!b) return null;
- **`toLocal(partId, point)`** _(line 90)_ — No comment above; code: const f = partFrame(partId); if (!f) return { x: 0, y: 0, z: 0 };
- **`fractureJoint(joint, { dir = null, sev = 1, impulse = 0, velocity = 0 } = {})`** _(line 97)_ — No comment above; code: dir = null, sev = 1, impulse = 0, velocity = 0 } = {}) {
- **`checkFracture(part, { impulse = 0, velocity = 0, torque = 0, dir = null } = {})`** _(line 125)_ — No comment above; code: impulse = 0, velocity = 0, torque = 0, dir = null } = {}) {
- **`knockdown(seconds, info = {})`** _(line 142)_ — No comment above; code: }) {
- **`stagger(strength = 0.5, dir = null, info = {})`** _(line 153)_ — No comment above; code: }) {
- **`grab(part, target, info = {})`** _(line 170)_ — Hold a body part at a world-space target (hand / weapon / grab point). Pass a throw velocity on release to turn the tracked hand speed into body momentum.
- **`release(part, vel)`** _(line 176)_ — No comment above; code: const sp = vel ? Math.hypot(vel.x || 0, vel.y || 0, vel.z || 0) : 0; const dir = sp > 1e-4 ? { x: vel.x / sp, y: vel.y / sp, z: vel.z / sp } : null;
- **`applyHit(hit = {})`** _(line 198)_ — No comment above; code: }) {
- **`applyHandHit(hit = {})`** _(line 291)_ — Fist / held-weapon entry point: computes contact velocity from the hand pose and builds the impulse with the compound fist envelope rules.
- **`applySurfaceImpact(info = {})`** _(line 331)_ — Hard scenery / floor impact on the head or body.
- **`shove(info = {})`** _(line 356)_ — Sustained push. Call each fixed step or let reaction.js repeat it for `duration`.
- **`emitBodyEvent(e)`** _(line 370)_ — No comment above; code: if (!e || e.t === 'hit') return; emit(e.t, e);
- **`controlTick(dt)`** _(line 376)_ — No comment above; code: const pev = body.update(dt); if (pev) for (const e of pev) emitBodyEvent(e);
- **`update(dtRaw)`** _(line 401)_ — No comment above; code: const dt = clamp(typeof dtRaw === 'number' && isFinite(dtRaw) ? dtRaw : 0, 0, MAX_DELTA_TIME); clock.frame++;
- **`reset(info = {})`** _(line 432)_ — 2. reset the skeleton to NEUTRAL_POSTURE_RAD (before the PD drives re-enable; the short settle window keeps the muscles quiet until the pose is in place) 3. clear trauma, fractures, blood/gore and audio state
- **`snapshot()`** _(line 461)_ — No comment above; code: return { state, dead, phase: doll.S.phase,

### `vendor/freebuff-combat-core/GoreSystem/audio.js` (256 lines)

> GoreSystem/audio.js - 4-layer spatialized impact audio with a 16-source ring buffer.
> Every impact is a composite of four layers, all routed through one spatial panner:
> body  - low thump (body mass / impulse)
> flesh - mid smack (skin contact, speed)
> bone  - high crack (hardness: bone, hard surface, edges)
> cloth - short high rustle (clothing / secondary)
> 16 reusable spatial sources (PannerNode + per-layer gains) are used in a ring: when
> all 16 are busy the oldest voice is recycled. Procedural synthesis by default (no

- **`createImpactAudio(opts = {})`** _exported, line 22_ — No comment above; code: }) {
- **`ensureNoise()`** _(line 69)_ — No comment above; code: if (noise || !ctx) return; try {
- **`stopVoice(v)`** _(line 79)_ — No comment above; code: if (!ctx) { v.active = false; return; } for (const n of v.nodes) { try { n.stop ? n.stop(0) : n.disconnect(); } catch (e) { /* ignore */ } try { n.disconnect(); } catc...
- **`layerGainsFor(impact = {})`** _(line 87)_ — per-layer gains from the impact description
- **`spatialFor(point, listener)`** _(line 102)_ — No comment above; code: const l = listener || { position: { x: 0, y: 1.6, z: 0 }, forward: { x: 0, y: 0, z: -1 }, up: { x: 0, y: 1, z: 0 } }; const p = point || { x: 0, y: 1.2, z: 0 };
- **`synthLayer(v, layer, gain, when, variant)`** _(line 117)_ — Synthesize one layer into the voice's layer gain node.
- **`addNoise(freq, type, dur, peak, q = 0.8, rate = 1)`** _(line 122)_ — No comment above; code: if (!noise) return; const src = ctx.createBufferSource(); src.buffer = noise; src.playbackRate.value = rate;
- **`addTone(freq, freqTo, dur, peak)`** _(line 135)_ — No comment above; code: const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.setValueAtTime(freq * variant, when);
- **`playImpact(impact = {}, extra = null)`** _(line 153)_ — No comment above; code: }, extra = null) {
- **`setListener(pos = { x: 0, y: 1.6, z: 0 }, forward = { x: 0, y: 0, z: -1 }, up = { x: 0, y: 1, z: 0 })`** _(line 200)_ — No comment above; code: x: 0, y: 1.6, z: 0 }, forward = { x: 0, y: 0, z: -1 }, up = { x: 0, y: 1, z: 0 }) {
- **`update(dt = 0)`** _(line 224)_ — No comment above; code: time += Math.max(0, dt); if (!ctx) return;
- **`reset()`** _(line 233)_ — No comment above; code: for (const v of voices) stopVoice(v); ringNext = 0; plays = 0; dropped = 0; time = 0; history.length = 0;
- **`stats()`** _(line 238)_ — No comment above; code: return { sources, layers: AUDIO_LAYERS.slice(),

### `vendor/freebuff-combat-core/GoreSystem/blood.js` (756 lines)

> GoreSystem/blood.js - blood decals, pooled spray bursts, world-anchored pooling.
> Fixed budgets:
> - decal ring buffer .......... 48 slots (oldest overwritten)
> - pooled spray bursts ........ 24 slots (ring)
> - world-space pool nodes ..... 64 nodes (ring), re-anchored every 0.22 m
> - blood drops ................ 220 particles (one THREE.Points cloud)
> Pool nodes live in a scene-root group at world coordinates. They are NEVER parented
> to a moving bone. A continuous bleed source keeps its own anchor; when the source

- **`makeTexture(size, draw)`** _(line 32)_ — No comment above; code: if (typeof document !== 'undefined') { const cv = document.createElement('canvas');
- **`poolTexture()`** _(line 58)_ — No comment above; code: return makeTexture(256, (c, size) => { const cx = size / 2, cy = size / 2, lobes = [];
- **`splatTexture()`** _(line 80)_ — No comment above; code: return makeTexture(192, (c, size) => { const cx = size / 2, cy = size / 2, n = 11;
- **`spatterTexture()`** _(line 97)_ — No comment above; code: return makeTexture(128, (c, size) => { const cx = size / 2, cy = size / 2;
- **`dropDecalTexture()`** _(line 110)_ — No comment above; code: return makeTexture(64, (c, size) => { const cx = size / 2, cy = size / 2;
- **`smearTexture()`** _(line 118)_ — No comment above; code: return makeTexture(128, (c, size) => { for (let i = 0; i < 7; i++) {
- **`dropSpriteTexture()`** _(line 130)_ — No comment above; code: return makeTexture(64, (c, size) => { const g = c.createLinearGradient(0, 0, 0, size);
- **`normalFromAlpha(tex, strength = 3.0)`** _(line 145)_ — REALISM PATCH (v4.1): build a normal map from a decal's alpha so pools/splats get a raised, rounded meniscus edge that catches the lights (surface tension bulge at the rim).
- **`wetBloodMaterial(map, normalMap)`** _(line 184)_ — REALISM PATCH (v4.1): wet blood material. Fresh = near-mirror clearcoat; dries over ~2 min (roughness up, colour toward dark brown-red, clearcoat fades).
- **`setWetness(mat, dry)`** _(line 192)_ — No comment above; code: const k = Math.min(1, Math.max(0, dry)); mat.roughness = 0.18 + 0.6 * k;
- **`createBloodSystem(opts = {})`** _exported, line 200_ — No comment above; code: }) {
- **`paintFloor(info)`** _(line 212)_ — No comment above; code: if (surfacePaint) { try { surfacePaint(Object.assign({ normal: { x: 0, y: 1, z: 0 } }, info)); } catch (e) { /* ignore */ }
- **`writeDecal(d)`** _(line 261)_ — No comment above; code: if (!d.used) { d.mesh.visible = false; return; } d.mesh.visible = true;
- **`putDecal(shape, x, z, y, r, rot = rand() * 6.283, sx = 1, normal = null, dir = null)`** _(line 275)_ — claim the next decal slot (ring: overwrite the oldest) normal: surface normal at the hit (default: up = floor plane); dir: travel velocity.
- **`writePool(p)`** _(line 305)_ — No comment above; code: if (!p.used || onFloorPaint || surfacePaint) { p.mesh.visible = false; return; } p.mesh.visible = true;
- **`paintPool(x, z, y, area, kind = 'pool')`** _(line 313)_ — No comment above; code: if (!onFloorPaint && !surfacePaint) return; paintFloor({ x, z, y, area: Math.max(1e-5, area), shape: 'pool', kind });
- **`eachPool(fn)`** _(line 317)_ — No comment above; code: for (const p of pools) if (p.used) fn(p);
- **`pool(x, z, y = floorY(), area = 0.02, anchor = null)`** _(line 319)_ — world-space pool node: merges into a nearby pool or claims the next node of 64
- **`drip(x, y, z, vx = 0, vy = -0.6, vz = 0, floor = null, burstId = -1)`** _(line 368)_ — No comment above; code: const i = dropNext; dropNext = (dropNext + 1) % limits.MAX_DROPS; const d = dropState[i];
- **`spurt(x, y, z, dir, n = 5, floor = null)`** _(line 376)_ — No comment above; code: const d = dir || { x: 0, y: 0.2, z: 0 }; for (let k = 0; k < n; k++) {
- **`burst(origin, dir, info = {})`** _(line 390)_ — No comment above; code: }) {
- **`splatter(info = {})`** _(line 415)_ — Directional raycast splatter: find the surface along the blood direction and lay decals + a burst there. Falls back to the floor plane when no raycast hook exists.
- **`splash(x, z, y = null, r = 0.16, dir = null)`** _(line 453)_ — No comment above; code: if (y == null) y = floorY(); if (r >= 0.12) {
- **`streak(x, z, y, dx, dz, len = 0.3)`** _(line 482)_ — No comment above; code: if (y == null) y = floorY(); return putDecal('smear', x, z, y, Math.max(0.08, len * 0.35), Math.atan2(-dz, dx), 2.8);
- **`teeth(x, y, z, dir, n = 1, floor = null)`** _(line 504)_ — No comment above; code: const fl = floor == null ? floorY() : floor; const d = dir || { x: 0, y: 0.2, z: 1 };
- **`smear(side, point, dir, amount = 0.3)`** _(line 522)_ — No comment above; code: const k = side === 'R' ? 'R' : 'L'; knuckleBlood[k] = Math.min(1, knuckleBlood[k] + amount);
- **`clearKnuckles()`** _(line 531)_ — No comment above; code: knuckleBlood.L = 0; knuckleBlood.R = 0; knuckleMarks.L.length = 0; knuckleMarks.R.length = 0;
- **`setBleedSource(id, info)`** _(line 535)_ — No comment above; code: if (!info || !(info.rate > 0)) { sources.delete(id); return null; } let s = sources.get(id);
- **`removeBleedSource(id)`** _(line 548)_ — No comment above; code: sources.delete(id);
- **`updateSource(s, dt)`** _(line 550)_ — No comment above; code: s.dropAcc += s.rate * dt; const dropVol = 0.00025;
- **`update(dt = 1 / 60)`** _(line 580)_ — No comment above; code: const h = Math.max(0, Math.min(0.05, dt)); for (const s of sources.values()) updateSource(s, h);
- **`clear()`** _(line 695)_ — No comment above; code: for (const d of decals) { d.used = false; d.age = 0; writeDecal(d);
- **`stats()`** _(line 717)_ — No comment above; code: return { decals: decals.filter((d) => d.used).length, maxDecals: limits.MAX_DECALS,
- **`surfaceHit(info = {})`** _(line 732)_ — Paint a blood deposit on any real surface (wall / door / ceiling). Falls back to a floor splash when no surface hook exists.

### `vendor/freebuff-combat-core/GoreSystem/facial.js` (322 lines)

> GoreSystem/facial.js - localized face / body hit-zone trauma.
> - zones come from the shared head map (forehead, temple, eyeL/R, nose, cheek, jaw,
> lip/mouth, back, neck) and from part-local points on the body
> - procedural bruise mask (R = bruise, G = swelling, B = blood/cut) and a derived
> normal mask for skin shading; applied localized in face UV space
> - blendshape / morph-target driver for eye squint, cheek/nose swelling, mouth
> - nosebleed and eye-impact reactions (event hooks for blood + droplets)
> - persistent knuckle blood: accumulates on each hand and is cleared only by reset()

- **`faceUV(local)`** _exported, line 24_ — No comment above; code: const x = local && local.x != null ? local.x : 0; const y = local && local.y != null ? local.y : 0;
- **`createFacialTrauma(opts = {})`** _exported, line 57_ — No comment above; code: }) {
- **`dataTex(data)`** _(line 70)_ — No comment above; code: const t = new THREE.DataTexture(data, size, size, THREE.RGBAFormat); t.colorSpace = THREE.NoColorSpace;
- **`paintMask(u, v, radius, amount, swell, blood)`** _(line 94)_ — No comment above; code: if (radius <= 0 || amount <= 0) return; const cx = Math.round(clamp(u, 0, 1) * (size - 1));
- **`sampleMask(u, v)`** _(line 130)_ — No comment above; code: const x = Math.round(clamp(u, 0, 1) * (size - 1)); const y = Math.round(clamp(v, 0, 1) * (size - 1));
- **`morphObject(name)`** _(line 143)_ — No comment above; code: if (!head) return null; const dict = head.morphTargetDictionary || (head.mesh && head.mesh.morphTargetDictionary);
- **`setMorph(key, weight)`** _(line 152)_ — No comment above; code: const w = clamp(weight, 0, 1); state.morphWeights[key] = w;
- **`faceBruise(zone, local, amount, deform)`** _(line 166)_ — No comment above; code: const uv = faceUV(local); const r = 0.022 / FACE_UV.width * (0.9 + 0.8 * clamp(amount, 0, 1));
- **`hit(info = {})`** _(line 181)_ — Main entry: apply one localized hit to the face/head or body. { part='head', headLocal, local, g=0, omega=0, surface='knuckle', boxing=false }
- **`paintKnuckle(side, point, dir, amount = 0.3)`** _(line 278)_ — Persistent knuckle blood: accumulates per hand, cleared only by reset().
- **`update(dt = 0)`** _(line 289)_ — No comment above; code: const h = Math.max(0, Math.min(0.1, dt)); for (const m of state.marks) m.age += h;
- **`reset()`** _(line 300)_ — No comment above; code: bruiseData.fill(0); for (let i = 0; i < size * size; i++) {

### `vendor/freebuff-combat-core/GoreSystem/index.js` (160 lines)

> GoreSystem/index.js - one entry point for blood, facial trauma, wicking and audio.
> const gore = createGoreSystem({ scene, floorY, raycast, ctx, surfaces, head });
> rig = createHitReactionSystem(..., { gore, audio: gore.audio });
> gore.attachRig(rig);
> onHit() turns a hit result into localized blood: facial bruise/cut/nosebleed,
> directional splatter, persistent knuckle blood, cloth soak; update() feeds the
> body model's continuous bleed sites into world-anchored pools.

- **`rotQ(q, v)`** _(line 22)_ — No comment above; code: const { x, y, z, w } = q; const tx = 2 * (y * v.z - z * v.y), ty = 2 * (z * v.x - x * v.z), tz = 2 * (x * v.y - y * v.x);
- **`createGoreSystem(opts = {})`** _exported, line 28_ — No comment above; code: }) {
- **`attachRig(r)`** _(line 43)_ — No comment above; code: rig = r || null; return rig;
- **`frame(part)`** _(line 44)_ — No comment above; code: if (!rig || !rig.doll) return null; const b = rig.doll.bodies.get(part);
- **`localToWorld(part, local)`** _(line 50)_ — No comment above; code: const f = frame(part); if (!f) return null;
- **`onHit(out, bodyEvent, B)`** _(line 58)_ — Turn a hit result (from reaction.js) into localized gore.
- **`update(dt = 1 / 60)`** _(line 125)_ — No comment above; code: if (blood) blood.update(dt); if (facial) facial.update(dt);
- **`reset()`** _(line 147)_ — No comment above; code: if (blood) blood.reset(); if (facial) facial.reset();
- **`stats()`** _(line 154)_ — No comment above; code: return { blood: blood ? blood.stats() : null, facial: facial ? { marks: facial.state.marks.length, knuckles: facial.knuckles() } : null, wicking: wicking ? wicking.sta...

### `vendor/freebuff-combat-core/GoreSystem/wicking.js` (242 lines)

> GoreSystem/wicking.js - skin / clothing blood wicking with 1024x1024 soak masks.
> Each attached surface gets a 1024x1024 soak mask (R = soak density, G = active
> wicking/fresh, B = downward run). Paint a world point: the point is mapped to the
> surface UV through the rig mapping hook (or a planar projection fallback), then the
> wet spot keeps spreading down and outward for a few seconds. Materials receive a
> shader hook that darkens albedo toward wet blood and lowers roughness where soaked.

- **`createBloodWicking(opts = {})`** _exported, line 26_ — No comment above; code: }) {
- **`makeSurface(desc)`** _(line 31)_ — No comment above; code: const mask = new Uint8Array(size * size); // single channel soak 0..255 const fresh = new Uint8Array(size * size); // wicking activity 0..255
- **`boundsOfMesh(mesh)`** _(line 51)_ — No comment above; code: try { if (!mesh.geometry) return null;
- **`attachShader(s)`** _(line 63)_ — Attach the wet-soak shader hook to a MeshStandardMaterial (or any lit material with map_fragment / roughnessmap_fragment chunks). Safe to call multiple times.
- **`projectToUV(si, worldPoint)`** _(line 93)_ — World point -> UV on a surface. Mapping hook first, planar local fallback.
- **`paintUV(s, u, v, radius, amount)`** _(line 120)_ — Paint a soak blot at UV. Grows outward with downward bias (gravity runs toward lower v = down on the cloth) so blood runs down the fabric.
- **`paint(surfaceIndex, worldPoint, amount = 0.2, info = {})`** _(line 155)_ — Paint a world-space blot on a surface.
- **`update(dt = 0)`** _(line 170)_ — No comment above; code: const h = Math.max(0, Math.min(0.1, dt)); for (const s of surfaces) {
- **`sampleMask(surfaceIndex, u, v)`** _(line 194)_ — No comment above; code: const s = surfaces[surfaceIndex]; if (!s) return 0;
- **`wetAlbedo(surfaceIndex, u, v, baseColor = [1, 1, 1])`** _(line 202)_ — CPU shading fallback: wet albedo and roughness at a UV.
- **`wetRoughness(surfaceIndex, u, v, dryRoughness = 0.85)`** _(line 207)_ — No comment above; code: const k = sampleMask(surfaceIndex, u, v); const dry = options.dryRoughness != null ? options.dryRoughness : dryRoughness;
- **`addSurface(desc)`** _(line 213)_ — No comment above; code: return makeSurface(desc || {});
- **`reset()`** _(line 215)_ — No comment above; code: for (const s of surfaces) { s.mask.fill(0); s.fresh.fill(0);

### `vendor/freebuff-combat-core/HitDetection/body.js` (836 lines)

> body.js - the simulated body under the ragdoll: brain, nervous system, blood.
> This is the one place where damage is decided. doll.js only moves the body; this file
> says what an impact does to the man. Numbers come from the head-injury literature
> (see reports/trauma-research.md): a 12 ms knuckle contact to the chin of 2.5 kN is
> about 150 g and 7 krad/s^2, a basketball is 20-40 ms and soft, and concrete is 2-6 ms
> and gives the skull no time to slow down.
> Units: impulses in N*s, accelerations in g, angular speed in rad/s.

- **`gauss(rand = Math.random)`** _(line 66)_ — No comment above; code: let u = 0, v = 0; while (u === 0) u = rand();
- **`clamp(v, a, b)`** _(line 73)_ — No comment above; code: return v < a ? a : v > b ? b : v;
- **`len(x, y, z)`** _(line 74)_ — No comment above; code: return Math.hypot(x, y, z);
- **`headZone(local)`** _exported, line 79_ — where on the face/head the contact landed, from the point in the head's own frame. The head mesh looks along its own -Z, the same way the body rig faces, so the face is at negative z and the back of the skull at positiv…
- **`createBodyModel(opts = {})`** _exported, line 91_ — No comment above; code: }) {
- **`event(e)`** _(line 144)_ — No comment above; code: B.events.push(e); return e;
- **`hit(part, j, point, headLocal, surfaceName, info)`** _(line 149)_ — part: a doll body id. point: world position of the contact. j: impulse N*s. surfaceName: what he was hit with or what he hit ('knuckle', 'ball', 'concrete'...)
- **`injure(kind, area, side, sev, dir, e)`** _(line 398)_ — No comment above; code: let inj = B.injuries.find((i) => i.kind === kind && i.area === area); if (inj) { inj.sev = clamp(Math.max(inj.sev, sev) + 0.1, 0, 1); }
- **`hurtJoint(joint, state, sev, dir, e)`** _(line 408)_ — No comment above; code: const old = B.joints[joint]; if (old && JRANK[old.state] >= JRANK[state]) { old.sev = clamp(old.sev + sev * 0.3, 0, 1); return old; }
- **`bleedInside(rate, area, e)`** _(line 417)_ — No comment above; code: B.internal = Math.min(0.004, B.internal + rate); injure('internal', area, 0, clamp(B.internal / 0.002, 0.2, 1), null, e);
- **`bodyInjury(part, imp, g, surfaceName, e, info)`** _(line 423)_ — body parts: ribs, gut, joints. dir/side ride in on opts.dir from the caller
- **`maybeSeize(g, e)`** _(line 477)_ — PART 2: the fencing response and the concussive seizure. Called once, at the KO.
- **`headInjury(zone, imp, g, surf, surfaceName, e)`** _(line 497)_ — No comment above; code: const weapon = !!WEAPON[surfaceName], hard = !!HARD[surfaceName]; if (zone === 'nose') {
- **`knockdown()`** _(line 528)_ — he hit the ground hard enough to count as going down
- **`addMark(part, local, force)`** _(line 536)_ — body bruises: a blunt mark per spot that darkens, then ages red -> purple -> green and fades (combat.js bruiseTint/bruiseFade; character.js paints B.marks). local is the contact in the part's own frame, so the mark sits…
- **`hurts()`** _(line 559)_ — what hurts, worst first, for the behaviour layer: where to hold, how to move
- **`siteFromZone(zone, local)`** _(line 570)_ — situational bleed points: blood comes from the NOSTRIL under the nose (side of the hit), not the nose tip; mouth blood comes from the lip/mouth line where he was hit, not a fixed cheek point. local = contact in head fra…
- **`addBruise(zone, local, g, surf, omega, gain = 1)`** _(line 603)_ — No comment above; code: const soft = surf <= 0.6; const base = (clamp((g - 18) / 90, 0, 1) * 0.55 + clamp((omega - 20) / 60, 0, 1) * 0.75) *
- **`addSite(site)`** _(line 651)_ — No comment above; code: const old = B.sites.find((s) => s.zone === site.zone); if (old) { old.rate = Math.max(old.rate, site.rate); return old; }
- **`cut(part, zone, depth = 1)`** _(line 661)_ — a knife or a sharp edge: a long cut that keeps running
- **`update(dt)`** _(line 670)_ — No comment above; code: let lost = 0; for (const s of B.sites) {
- **`drive()`** _(line 770)_ — what the body wants the doll to do, each tick
- **`occluded()`** _(line 777)_ — No comment above; code: return clamp(0.5 * B.eye.L + 0.5 * B.eye.R + (B.conc > 0.5 ? 0.15 : 0), 0, 0.9);
- **`state()`** _(line 782)_ — No comment above; code: return { state: B.state, dead: B.dead, conc: +B.conc.toFixed(2), pain: +B.pain.toFixed(2),
- **`vitals()`** _(line 803)_ — FAILURE 6 / Euphoria rule D: the one definition of strength and health, from the injury model. The behaviour layer adds its own short-term daze on top; nothing else should invent its own numbers, and KO chance must neve…
- **`reset()`** _(line 813)_ — Deterministic body reset: clears trauma, fractures/joints, blood states and temporary timers. The caller re-enables the ragdoll PD drives after this.
- **`arenaSurface(name)`** _exported, line 833_ — the surface a body lands on in each arena

### `vendor/freebuff-combat-core/HitDetection/fist.js` (218 lines)

> HitDetection/fist.js - closed-fist compound collider envelope and contact velocity.
> Hand frame (same convention as the reference hand model):
> origin = wrist, fingers point -Z, palm faces -Y, back of hand +Y,
> +X = thumb side on a LEFT hand (mirror with side = -1 for the right hand).
> The closed fist is a compound of three regions:
> - knuckles: four metacarpal-head spheres + a ridge capsule across them
> - thumb ridge: capsule lying across the curled index/middle phalanges
> - palm / underside: box for the palm mass plus a flatter box for the heel/underside

- **`fistParts(opts = {})`** _exported, line 46_ — Flattened list of compound collider parts, used for both physics colliders and swept overlap tests.
- **`mx(a)`** _(line 50)_ — No comment above; code: [a[0] * mirror * s, a[1] * s, a[2] * s];
- **`quatRot(q, v)`** _(line 73)_ — No comment above; code: const { x, y, z, w } = q; const tx = 2 * (y * v.z - z * v.y), ty = 2 * (z * v.x - x * v.z), tz = 2 * (x * v.y - y * v.x);
- **`contactVelocity(handVel, handOmega, rOffset)`** _exported, line 82_ — v_contact = v_hand + cross(omega_hand, r_offset) handVel / handOmega: world linear velocity and angular velocity of the hand. rOffset: world vector from the hand's origin (tracked wrist) to the contact point.
- **`heldWeaponContact({ handVel, handOmega, rOffset, weaponLinVel = null, weaponAngVel = null, rWeapon = null })`** _exported, line 92_ — Held-weapon contact: the weapon rides a socket offset from the hand. Its point of contact may add the weapon's own rigid motion (if the weapon is also simulated).
- **`fistEnvelopeWorld(pose, opts = {})`** _exported, line 100_ — World-space representation of the closed-fist envelope for a hand pose.
- **`fistGapAt(point, pose, opts = {})`** _exported, line 114_ — Signed gap from a world point to the nearest fist-envelope part. Negative = inside.
- **`invQ(q)`** _(line 143)_ — No comment above; code: return { x: -q.x, y: -q.y, z: -q.z, w: q.w };
- **`createFistColliders(RAPIER, rb, opts = {})`** _exported, line 148_ — Build the compound Rapier colliders for a closed fist attached to a rigid body (the tracked hand's physics body). Total mass is split across the parts so the knuckles carry the contact mass while the palm fills the enve…
- **`quatFromUnitVectors(from, to)`** _(line 183)_ — No comment above; code: const d = from.x * to.x + from.y * to.y + from.z * to.z; if (d > 0.999999) return { x: 0, y: 0, z: 0, w: 1 };
- **`classifyFistContact({ closed = true, dir, palmNormal })`** _exported, line 196_ — Which part of the closed fist leads into a contact along `dir` (world). `palmDir` is the hand's palm normal in world space. Returns the surface name used by the trauma model: 'knuckle' | 'thumb' | 'palm' | 'backhand' |…
- **`punchImpulse({ speed, gloved = false, open = false, scale = 1, weapon = null, cap = 95 })`** _exported, line 207_ — Punch impulse from contact speed and the hand's state (same scale as the game). gloved / open hands are softer & bigger; a held weapon uses weaponMass + hardness.

### `vendor/freebuff-combat-core/HitDetection/index.js` (5 lines)

_No named functions found in this file (data or config only)._

### `vendor/freebuff-combat-core/HitDetection/math.js` (265 lines)

> impact.js - the small pure decisions behind a hit.
> vr.js owns the physics; these functions only do arithmetic, so a headless test can
> check them without a browser. Nothing here touches Rapier or three.

- **`classifyStaticSurface(o = {})`** _exported, line 19_ — floorY: the fighters' floor Returns a surface name from body.js's SURFACE table, or null for the deck, which checkFloor() already owns.
- **`headImpact(o = {})`** _exported, line 42_ — No comment above; code: }) {
- **`headOnScenery(o = {})`** _exported, line 58_ — in one place, so the test measures the same path the game runs and not a copy of it. collider: { arena, shape, half, y, floorY } for the fixed thing the head touched Returns { surf, j, drop }, or null for the deck, a so…
- **`coreTwist(o = {})`** _exported, line 72_ — Your whole body turning into the punch. The fist's tangent about your head is the way it travels when you turn; the more that lines up with the blow, the more of your turn is in the hit. 0 = arm only, 1 = all of it.
- **`punchCommit(hist)`** _exported, line 93_ — commit = the fist's speed now, over its fastest of the last six frames. Over 0.9 means you drove through the blow; under 0.6 means you pulled it.
- **`punchScale(o = {})`** _exported, line 105_ — The two factors together, under the cap the readme asks for. An arm-only punch at its peak is about 1.1x; a pulled one is below 1; a twisting, committed one reaches the cap.
- **`hitLoad(o = {})`** _exported, line 120_ — balance, fatigue, pain, conc, dmg, feet: current 0..1 body state horizontal: 0..1 share of the blow that is horizontal Returns force/load/toneDip/stepReach/balanceCost.
- **`rotateInv(q, x, y, z)`** _(line 158)_ — angle and while the student is rotated (arms raised, bent over, lying on the floor), so the test must follow the body's own orientation instead of a fixed upright cylinder. Returns gap minus `extra`; negative = inside t…
- **`bodyGapAt(dx, dy, dz, q, spec, extra = 0)`** _exported, line 170_ — No comment above; code: const l = rotateInv(q, dx, dy, dz); if (spec.hitOffset) {
- **`handHitSpeed(o = {})`** _exported, line 193_ — uppercut, backhand, sideways slap). closing = speed along the line to the body centre; hv = tracked hand velocity; sweepSpeed = fist travel over the last step. A fast angled swing still counts; a resting hand (all near…
- **`bruiseTint(age = 0, amount = 0, f = 1)`** _exported, line 211_ — colour MULTIPLIER (1,1,1 = untouched skin) for a bruise of amount 0..1 at age seconds, at falloff f (1 = centre of the mark). Fresh red -> purple peak -> yellow-green.
- **`bruiseGain(sev, hits = 1, current = 0)`** _exported, line 236_ — how much one hit adds to a mark (severity in, amount out)
- **`bruiseFade(amount, age, dt)`** _exported, line 243_ — fade: amount left after dt seconds
- **`bodyZone(part, local)`** _exported, line 249_ — body-shot zones in chest-local space (+x his left, -z front, y relative to centre)
- **`liverDelay(imp, wear)`** _exported, line 261_ — delayed liver shutdown: 2-4 s after a solid liver shot; returns delay s or 0

### `vendor/freebuff-combat-core/HitDetection/trauma.js` (156 lines)

> HitDetection/trauma.js - mass / hardness trauma scaling and concussive KO thresholds.
> Pure arithmetic: no Rapier, no THREE. The stateful body model lives in body.js and
> uses the same constants; this file exposes the pure decisions for callers that
> need to classify an impact before or instead of applying it to a body model.

- **`massHardnessG({ j, targetMass = 6, surface = 'knuckle', hardness = null, contactMs = null })`** _exported, line 50_ — Effective head acceleration (g) from impulse and hardness. targetMass: mass of the struck part (head 5 kg, torso 22 kg, limb 6 kg)
- **`rotationalLoad(j, isHead = true)`** _exported, line 58_ — Rotational load on the head about the neck, rad/s.
- **`concussionAdd({ g, omega, zone = 'face', hardness = 1, boxing = false })`** _exported, line 63_ — Concussion index added by one head impact (0..1.1 scale).
- **`concussiveKO({ g = 0, omega = 0, hardness = 1, boxing = false, conc = 0, wear = 0 })`** _exported, line 76_ — Pure KO decision for a head impact.
- **`headTraumaClass({ g = 0, omega = 0, surface = 'knuckle', hardness = null, boxing = false, conc = 0, wear = 0, lethal = false, contactMs = null})`** _exported, line 85_ — Full head trauma classification: recoverable KO vs critical head trauma.
- **`surfaceFromCollider({ shape = 'other', half = null, arena = null } = {})`** _exported, line 118_ — Impact of a fixed collider / scenery on the head. `shape` is 'cuboid' | 'cylinder' | 'ball' | 'capsule' | 'edge' | 'other'. `half` are cuboid half extents. Returns the surface name and whether the collider is an edge/th…
- **`surfaceImpact({ part = 'head', speedDrop = 0, surface = 'concrete', edge = false, hardness = null, boxing = false, conc = 0, wear = 0, lethal = false })`** _exported, line 139_ — Hard-surface vs recoverable head impact for the floor / wall / edge case. `speedDrop` is the head speed lost in one step (m/s). `j = 5 * drop * 0.9` is the game-scale impulse the floor pass gives the body model.
- **`limbKind(part)`** _exported, line 151_ — Quick check whether a part id is an arm or a leg (used for fracture thresholds).

### `vendor/freebuff-combat-core/RigMapping/index.js` (3 lines)

_No named functions found in this file (data or config only)._

### `vendor/freebuff-combat-core/RigMapping/skeletonMap.js` (263 lines)

> RigMapping/skeletonMap.js - map the 15-body physics skeleton onto any humanoid rig.
> No character mesh is hardcoded. A map is plain data:
> bones:   body id -> bone slot (one or more candidate names, resolved in the rig,
> or an explicit Object3D passed in opts.bones)
> sockets: named attachment points on a body (eye, mouth, grip, weapon, foot, ...)
> align:   optional rest-orientation fix quaternion per body (default identity)
> normalizeArmature() scales a skinned rig to the 1.78 m reference armature.
> createRigBinding().sync() writes every physics body transform to its mapped bone

- **`createBodyMap(overrides = {})`** _exported, line 66_ — Build / validate a body map. Overrides merge shallowly onto the defaults: createBodyMap({ bones: { chest: ['Spine_02'] }, sockets: { weaponR: { body:'handR', offset:[0,-0.12,0] } } })
  - `validate()` _(line 97)_ — No comment above; code: const problems = []; for (const id of BODY_IDS) if (!bones[id] || !bones[id].length) problems.push(`missing bone slot for ${id}`);
- **`normalizeArmature(root, opts = {})`** _exported, line 110_ — Scale a loaded humanoid so its height is the 1.78 m reference armature. Measures the object's world bounding box, sets root.scale uniformly, and returns the factor.
- **`resolveBones(root, explicit = {}, map = createBodyMap())`** _exported, line 129_ — Resolve a candidate bone name overrides the explicit bone table first, then traverses the rig root by exact name (with or without a namespace prefix).
- **`createRigBinding(opts = {})`** _exported, line 160_ — createRigBinding({ doll, root, bones, map }).sync() copies each physics body pose to its mapped bone. Works with any Object3D-like target (position + quaternion).
- **`bodyWorld(id, out)`** _(line 177)_ — No comment above; code: const b = doll.bodies.get(id); if (!b) return null;
- **`syncRaw()`** _(line 195)_ — raw physics transforms (world space) for custom skinners
- **`sync()`** _(line 204)_ — write transforms into the mapped bones. Bones with a parent are converted to the parent's local space; bones without a parent are written in world space (the caller's rig root must then be identity, e.g. a group holding…
- **`getSocket(name, out)`** _(line 231)_ — socket world transform: body transform * local offset
- **`listSockets()`** _(line 246)_ — No comment above; code: return Object.keys(map.sockets);
- **`applyNeutralPosture(info = {})`** _(line 249)_ — deterministic reset to the neutral posture (then re-sync the visual rig)

### `vendor/freebuff-combat-core/RigMapping/twistWeights.js` (83 lines)

> RigMapping/twistWeights.js - 3-ring forearm twist / wrist weight blending.
> A forearms twists along its length (pronation / supination). Skin or a sleeve that
> follows only the forearm or only the hand shears at the wrist. This splits the twist
> across three rings and blends the wrist between forearm and hand weights.
> Pure math + an optional helper that writes the rotations onto three ring objects.

- **`ringWeights(t)`** _exported, line 21_ — Quadratic-bezier partition across the 3 rings for a normalized twist progress t (0 = twist held at the elbow, 1 = twist arrived at the wrist). Weights sum to 1.
- **`distributeTwist(angleRad, opts = {})`** _exported, line 32_ — Distribute an axial twist angle (radians) across 3 forearm rings + hand. Returns ring rotations (radians about the forearm long axis), the hand rotation, per-ring [forearm, hand] skin blend weights and the total.
- **`wristBlendWeights(bendRad = 0, t = 0.5, opts = {})`** _exported, line 50_ — Wrist bend weight blending: hand bone and forearm bone share the wrist band as a smooth function of bend angle (radians) and a normalized ring position t (0 = forearm side, 1 = hand side). Returns weights that sum to 1…
- **`applyTwistRings(bones = {}, angleRad = 0, opts = {})`** _exported, line 68_ — quaternion with setFromAxisAngle(x, y, z, angle) like THREE.Quaternion). rings: [ring0, ring1, ring2] forearm twist rings (optional) hand: hand/forearm end object (optional)
- **`setRot(obj, ang)`** _(line 71)_ — No comment above; code: if (obj && obj.quaternion && obj.quaternion.setFromAxisAngle) { obj.quaternion.setFromAxisAngle(axis, ang);

### `vendor/freebuff-combat-core/test/smoke_test.mjs` (325 lines)

> freebuff-combat-core/test/smoke_test.mjs
> Headless verification of the whole package: skeleton/active ragdoll, hit detection,
> gore/blood/audio, rig mapping. Run from freebuff-combat-core/:  node test/smoke_test.mjs
> Needs @dimforge/rapier3d-compat and three resolvable from this folder.

- **`check(name, cond, detail = '')`** _(line 12)_ — No comment above; code: results.push({ name, ok: !!cond, detail }); console.log((cond ? 'PASS ' : 'FAIL ') + name + (detail ? ' [' + detail + ']' : ''));
- **`makeWorld()`** _(line 35)_ — No comment above; code: const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 }); world.timestep = core.FIXED_DT;
- **`rng(seed)`** _(line 42)_ — No comment above; code: let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
- **`floorY()`** _(line 47)_ — No comment above; code: 0;
- **`raycast(o, d, maxDist)`** _(line 50)_ — No comment above; code: rayHits.push({ o, d, maxDist }); if (d.y < -1e-5) {
- **`relKneeAngle()`** _(line 65)_ — reset posture: velocities zero, knee relative angle = neutral -0.04 (check via body rotations)


## 7. Tools — asset builders and verification scripts (`tools/`)

Python scripts. Asset builders regenerate files in `game/assets/`; `verify_*.py` scripts run
headless Chromium checks against a running server (`GAME_URL`, default `http://127.0.0.1:5173`).

### `tools/blend_collections.py` (3.9 KB)

> """Print collection tree with object/mesh/poly counts from a .blend."""

- **`read_ptr(struct_data, sname, field='first')`** _exported, line 34_ — no inline comment in the source; read the body at line 34 of `tools/blend_collections.py`.
- **`listbase(data, off)`** _exported, line 40_ — no inline comment in the source; read the body at line 40 of `tools/blend_collections.py`.
- **`walk_obj(c)`** _exported, line 46_ — no inline comment in the source; read the body at line 46 of `tools/blend_collections.py`.
- **`walk(ptr, depth, parent)`** _exported, line 73_ — no inline comment in the source; read the body at line 73 of `tools/blend_collections.py`.
- **`count_tree(ptr, stack=None)`** _exported, line 101_ — no inline comment in the source; read the body at line 101 of `tools/blend_collections.py`.
- **`rec(p)`** _(line 106)_ — no inline comment in the source; read the body at line 106 of `tools/blend_collections.py`.

### `tools/blend_inspect.py` (1.8 KB)

> """Dump object / mesh / armature summary of a .blend (run inside Blender)."""

_No named functions found in this file (data or config only)._

### `tools/blend_objects.py` (2.4 KB)

> """List objects / meshes / armatures from a .blend using tools/blend_read.py."""

_No named functions found in this file (data or config only)._

### `tools/blend_read.py` (10.0 KB)

> """Minimal read-only Blender .blend parser (64/32-bit, little/big endian).

- **`__init__(self, path)`** _(line 19)_ — no inline comment in the source; read the body at line 19 of `tools/blend_read.py`.
- **`_parse_dna(self, dna)`** _(line 64)_ — no inline comment in the source; read the body at line 64 of `tools/blend_read.py`.
- **`alignof(base, ptr)`** _(line 111)_ — no inline comment in the source; read the body at line 111 of `tools/blend_read.py`.
- **`struct_align(sname)`** _(line 120)_ — no inline comment in the source; read the body at line 120 of `tools/blend_read.py`.
- **`_field_info(self, ft, fn)`** _(line 147)_ — no inline comment in the source; read the body at line 147 of `tools/blend_read.py`.
- **`_field_size(self, base, ptr, arr, tlen)`** _(line 166)_ — no inline comment in the source; read the body at line 166 of `tools/blend_read.py`.
- **`_type_index(self, tname)`** _(line 179)_ — no inline comment in the source; read the body at line 179 of `tools/blend_read.py`.
- **`struct_name(self, sdna)`** _(line 182)_ — no inline comment in the source; read the body at line 182 of `tools/blend_read.py`.
- **`read(self, off, n)`** _(line 186)_ — no inline comment in the source; read the body at line 186 of `tools/blend_read.py`.
- **`blk_data(self, blk)`** _(line 190)_ — no inline comment in the source; read the body at line 190 of `tools/blend_read.py`.
- **`blk(self, old)`** _(line 193)_ — no inline comment in the source; read the body at line 193 of `tools/blend_read.py`.
- **`find_block(self, old, sname=None)`** _(line 196)_ — no inline comment in the source; read the body at line 196 of `tools/blend_read.py`.
- **`struct_fields(self, sname)`** _(line 207)_ — no inline comment in the source; read the body at line 207 of `tools/blend_read.py`.
- **`get(self, sname, data, field, idx=None)`** _(line 210)_ — no inline comment in the source; read the body at line 210 of `tools/blend_read.py`.
- **`cstr(self, raw)`** _(line 240)_ — no inline comment in the source; read the body at line 240 of `tools/blend_read.py`.
- **`lenv(a)`** _exported, line 245_ — no inline comment in the source; read the body at line 245 of `tools/blend_read.py`.
- **`kind(base)`** _exported, line 252_ — no inline comment in the source; read the body at line 252 of `tools/blend_read.py`.
- **`id_name(blend, sname, data)`** _exported, line 257_ — convenience
- **`blocks_by_code(blend, code4)`** _exported, line 266_ — no inline comment in the source; read the body at line 266 of `tools/blend_read.py`.
- **`resolve(blend, ptr)`** _exported, line 270_ — no inline comment in the source; read the body at line 270 of `tools/blend_read.py`.

### `tools/build_anatomy.py` (49.5 KB)

> """Build the anatomy layer for the Z-Anatomy NPC.

- **`log(msg)`** _exported, line 68_ — no inline comment in the source; read the body at line 68 of `tools/build_anatomy.py`.
- **`side_of(raw)`** _exported, line 73_ — no inline comment in the source; read the body at line 73 of `tools/build_anatomy.py`.
- **`display_name(raw)`** _exported, line 81_ — no inline comment in the source; read the body at line 81 of `tools/build_anatomy.py`.
- **`norm_key(s)`** _exported, line 96_ — no inline comment in the source; read the body at line 96 of `tools/build_anatomy.py`.
- **`load_ta2()`** _exported, line 102_ — no inline comment in the source; read the body at line 102 of `tools/build_anatomy.py`.
- **`match_ta2(disp, table)`** _exported, line 120_ — no inline comment in the source; read the body at line 120 of `tools/build_anatomy.py`.
- **`part_category(name, kind)`** _exported, line 150_ — no inline comment in the source; read the body at line 150 of `tools/build_anatomy.py`.
- **`region_of(c, ax_th=0.155, z_arm=0.875, z_elbow=1.13, z_hip=0.84, z_knee=0.47, z_ankle=0.09)`** _exported, line 165_ — no inline comment in the source; read the body at line 165 of `tools/build_anatomy.py`.
- **`tris_from_mesh(z, info)`** _exported, line 191_ — no inline comment in the source; read the body at line 191 of `tools/build_anatomy.py`.
- **`fix_winding(info, V, T)`** _exported, line 218_ — no inline comment in the source; read the body at line 218 of `tools/build_anatomy.py`.
- **`extract_raw_npc_parts(z)`** _exported, line 224_ — no inline comment in the source; read the body at line 224 of `tools/build_anatomy.py`.
- **`read_glb(path)`** _exported, line 257_ — no inline comment in the source; read the body at line 257 of `tools/build_anatomy.py`.
- **`acc_array(J, B, ai)`** _exported, line 274_ — no inline comment in the source; read the body at line 274 of `tools/build_anatomy.py`.
- **`write_glb(path, J, B)`** _exported, line 284_ — no inline comment in the source; read the body at line 284 of `tools/build_anatomy.py`.
- **`vertex_normals(V, F)`** _exported, line 299_ — no inline comment in the source; read the body at line 299 of `tools/build_anatomy.py`.
- **`compact_mesh(V, F)`** _exported, line 309_ — no inline comment in the source; read the body at line 309 of `tools/build_anatomy.py`.
- **`decimate(V, F, target)`** _exported, line 316_ — no inline comment in the source; read the body at line 316 of `tools/build_anatomy.py`.
- **`main()`** _exported, line 605_ — no inline comment in the source; read the body at line 605 of `tools/build_anatomy.py`.
- **`to_npc(V)`** _(line 653)_ — no inline comment in the source; read the body at line 653 of `tools/build_anatomy.py`.
- **`add_view(data, target=None)`** _(line 875)_ — no inline comment in the source; read the body at line 875 of `tools/build_anatomy.py`.
- **`add_acc(arr, ctype, atype, target=None, minmax=False, normalized=False)`** _(line 886)_ — no inline comment in the source; read the body at line 886 of `tools/build_anatomy.py`.

### `tools/build_quest_cell.py` (29.9 KB)

> """Build the Quest 3S-ready padded cell from the raw OBJ.

- **`log(msg)`** _exported, line 49_ — no inline comment in the source; read the body at line 49 of `tools/build_quest_cell.py`.
- **`vertex_normals_angle(P, F)`** _exported, line 56_ — Geometry helpers
- **`ang(u, v)`** _(line 61)_ — no inline comment in the source; read the body at line 61 of `tools/build_quest_cell.py`.
- **`vertex_tangents(P, F, UV, N)`** _exported, line 77_ — no inline comment in the source; read the body at line 77 of `tools/build_quest_cell.py`.
- **`tri_area(P, F)`** _exported, line 110_ — no inline comment in the source; read the body at line 110 of `tools/build_quest_cell.py`.
- **`signed_volume(P, F)`** _exported, line 115_ — no inline comment in the source; read the body at line 115 of `tools/build_quest_cell.py`.
- **`decimate(P, F, target_tris, name="")`** _exported, line 120_ — no inline comment in the source; read the body at line 120 of `tools/build_quest_cell.py`.
- **`rasterize_uv(UV_tri, res)`** _exported, line 130_ — no inline comment in the source; read the body at line 130 of `tools/build_quest_cell.py`.
- **`texel_geometry(P_tri, N_tri, UV_tri, tid, w)`** _exported, line 166_ — no inline comment in the source; read the body at line 166 of `tools/build_quest_cell.py`.
- **`ortho_basis(n, T, B)`** _exported, line 183_ — no inline comment in the source; read the body at line 183 of `tools/build_quest_cell.py`.
- **`barycentric(tris, p)`** _exported, line 191_ — no inline comment in the source; read the body at line 191 of `tools/build_quest_cell.py`.
- **`closest_on_high(tm_hi, hi_Ncorner, pts, chunk=200000)`** _exported, line 210_ — no inline comment in the source; read the body at line 210 of `tools/build_quest_cell.py`.
- **`dilate(img, covered, fill=None)`** _exported, line 232_ — no inline comment in the source; read the body at line 232 of `tools/build_quest_cell.py`.
- **`png_bytes(arr_u8)`** _exported, line 241_ — no inline comment in the source; read the body at line 241 of `tools/build_quest_cell.py`.
- **`main()`** _exported, line 250_ — Main
- **`extract(mask)`** _(line 323)_ — no inline comment in the source; read the body at line 323 of `tools/build_quest_cell.py`.

### `tools/build_quest_hammer.py` (6.5 KB)

> """Package the Poly Haven 'Cross Pein Hammer' (CC0) as a Quest 3S GLB.

- **`log(m)`** _exported, line 28_ — no inline comment in the source; read the body at line 28 of `tools/build_quest_hammer.py`.
- **`acc_read(g, BIN, i)`** _exported, line 32_ — no inline comment in the source; read the body at line 32 of `tools/build_quest_hammer.py`.
- **`main()`** _exported, line 41_ — no inline comment in the source; read the body at line 41 of `tools/build_quest_hammer.py`.

### `tools/build_quest_knife.py` (14.7 KB)

> """Build Quest 3S knife from the Thingiverse print OBJ (thing:7129012, 3D-mon).

- **`log(m)`** _exported, line 37_ — no inline comment in the source; read the body at line 37 of `tools/build_quest_knife.py`.
- **`noise3(p, freq=1.0)`** _exported, line 41_ — no inline comment in the source; read the body at line 41 of `tools/build_quest_knife.py`.
- **`h(a, b, c)`** _(line 42)_ — no inline comment in the source; read the body at line 42 of `tools/build_quest_knife.py`.
- **`main()`** _exported, line 48_ — no inline comment in the source; read the body at line 48 of `tools/build_quest_knife.py`.
- **`xform(V)`** _(line 60)_ — rotation (det +1): new = (dz, -dx, -dy) -> blade +Y, blade width along X, thickness along Z
- **`material(pos, n)`** _(line 124)_ — no inline comment in the source; read the body at line 124 of `tools/build_quest_knife.py`.

### `tools/build_quest_npc.py` (31.0 KB)

> """Build the Quest 3S-ready NPC from the Z-Anatomy atlas (Blender 3.5 Startup.blend).

- **`log(msg)`** _exported, line 69_ — no inline comment in the source; read the body at line 69 of `tools/build_quest_npc.py`.
- **`part_category(name, kind)`** _exported, line 73_ — no inline comment in the source; read the body at line 73 of `tools/build_quest_npc.py`.
- **`part_color_rough(name, cat)`** _exported, line 88_ — no inline comment in the source; read the body at line 88 of `tools/build_quest_npc.py`.
- **`region_of(c_bl, ax_th=0.155, z_arm=0.875, z_elbow=1.13, z_hip=0.84, z_knee=0.47, z_ankle=0.09)`** _exported, line 102_ — no inline comment in the source; read the body at line 102 of `tools/build_quest_npc.py`.
- **`tris_from_mesh(z, info)`** _exported, line 133_ — no inline comment in the source; read the body at line 133 of `tools/build_quest_npc.py`.
- **`fix_winding(info, V, T)`** _exported, line 162_ — no inline comment in the source; read the body at line 162 of `tools/build_quest_npc.py`.
- **`load_parts()`** _exported, line 169_ — no inline comment in the source; read the body at line 169 of `tools/build_quest_npc.py`.
- **`main()`** _exported, line 234_ — no inline comment in the source; read the body at line 234 of `tools/build_quest_npc.py`.
- **`to_gl(P)`** _(line 250)_ — no inline comment in the source; read the body at line 250 of `tools/build_quest_npc.py`.
- **`cast(orig, dirs)`** _(line 443)_ — no inline comment in the source; read the body at line 443 of `tools/build_quest_npc.py`.
- **`transfer(pos, nlow)`** _(line 447)_ — no inline comment in the source; read the body at line 447 of `tools/build_quest_npc.py`.
- **`noise3(p)`** _(line 502)_ — no inline comment in the source; read the body at line 502 of `tools/build_quest_npc.py`.
- **`h(a, b, c)`** _(line 503)_ — no inline comment in the source; read the body at line 503 of `tools/build_quest_npc.py`.

### `tools/build_quest_npc_skinned.py` (16.2 KB)

> """Skin the Quest NPC GLB to the FreeBuff Combat Core 15-body physics skeleton.

- **`qx(a)`** _exported, line 90_ — no inline comment in the source; read the body at line 90 of `tools/build_quest_npc_skinned.py`.
- **`qmul(a, b)`** _exported, line 94_ — no inline comment in the source; read the body at line 94 of `tools/build_quest_npc_skinned.py`.
- **`rot(q, v)`** _exported, line 103_ — no inline comment in the source; read the body at line 103 of `tools/build_quest_npc_skinned.py`.
- **`qmat(q)`** _exported, line 112_ — no inline comment in the source; read the body at line 112 of `tools/build_quest_npc_skinned.py`.
- **`mat4(R, t)`** _exported, line 120_ — no inline comment in the source; read the body at line 120 of `tools/build_quest_npc_skinned.py`.
- **`seg_dist(P, a, b)`** _exported, line 153_ — no inline comment in the source; read the body at line 153 of `tools/build_quest_npc_skinned.py`.
- **`read_glb(path)`** _exported, line 161_ — no inline comment in the source; read the body at line 161 of `tools/build_quest_npc_skinned.py`.
- **`acc(j, b, idx)`** _exported, line 185_ — no inline comment in the source; read the body at line 185 of `tools/build_quest_npc_skinned.py`.
- **`add_view(data, target=None)`** _exported, line 275_ — no inline comment in the source; read the body at line 275 of `tools/build_quest_npc_skinned.py`.
- **`add_acc(arr, ctype, atype, target=None, normalized=False, minmax=False)`** _exported, line 289_ — no inline comment in the source; read the body at line 289 of `tools/build_quest_npc_skinned.py`.

### `tools/cell_common.py` (4.7 KB)

> """Shared loader / helpers for the raw padded-cell OBJ."""

- **`load_obj_corners(path=RAW_OBJ, scale=SCALE)`** _exported, line 17_ — no inline comment in the source; read the body at line 17 of `tools/cell_common.py`.
- **`load_raw_obj(path=RAW_OBJ)`** _exported, line 56_ — no inline comment in the source; read the body at line 56 of `tools/cell_common.py`.
- **`connected_components(n_verts, faces)`** _exported, line 94_ — no inline comment in the source; read the body at line 94 of `tools/cell_common.py`.
- **`find(x)`** _(line 97)_ — no inline comment in the source; read the body at line 97 of `tools/cell_common.py`.
- **`vertex_normals(V, F)`** _exported, line 113_ — no inline comment in the source; read the body at line 113 of `tools/cell_common.py`.
- **`corner_normals_welded(V, F)`** _exported, line 124_ — no inline comment in the source; read the body at line 124 of `tools/cell_common.py`.
- **`compact(V, F, extra=None)`** _exported, line 130_ — no inline comment in the source; read the body at line 130 of `tools/cell_common.py`.

### `tools/glb_preview.py` (7.6 KB)

> """Generic GLB preview renderer: loads a GLB (attributes + embedded textures) and renders

- **`load_glb(path)`** _exported, line 23_ — no inline comment in the source; read the body at line 23 of `tools/glb_preview.py`.
- **`accessor(gltf, BIN, idx)`** _exported, line 37_ — no inline comment in the source; read the body at line 37 of `tools/glb_preview.py`.
- **`image_arr(gltf, BIN, tex_index, srgb=True)`** _exported, line 53_ — no inline comment in the source; read the body at line 53 of `tools/glb_preview.py`.
- **`primitive_corners(gltf, BIN, prim)`** _exported, line 66_ — no inline comment in the source; read the body at line 66 of `tools/glb_preview.py`.
- **`render_glb(glb_path, views, out_png=None, bg=(0.035, 0.035, 0.045)`** _exported, line 78_ — no inline comment in the source; read the body at line 78 of `tools/glb_preview.py`.

### `tools/glb_writer.py` (5.3 KB)

> """Minimal glTF 2.0 binary (.glb) writer used to export the optimised cell."""

- **`__init__(self, generator="Freebuff padded-cell pipeline")`** _(line 8)_ — no inline comment in the source; read the body at line 8 of `tools/glb_writer.py`.
- **`_pad(self, align=4)`** _(line 23)_ — no inline comment in the source; read the body at line 23 of `tools/glb_writer.py`.
- **`add_view(self, data, target=None)`** _(line 27)_ — no inline comment in the source; read the body at line 27 of `tools/glb_writer.py`.
- **`add_accessor(self, array, ctype, atype, target, minmax=False, normalized=False)`** _(line 37)_ — no inline comment in the source; read the body at line 37 of `tools/glb_writer.py`.
- **`add_image(self, data, mime="image/png", name=None)`** _(line 50)_ — no inline comment in the source; read the body at line 50 of `tools/glb_writer.py`.
- **`add_image_png(self, png_bytes, name=None)`** _(line 58)_ — no inline comment in the source; read the body at line 58 of `tools/glb_writer.py`.
- **`add_sampler(self, mag=9729, minf=9987, wrap_s=10497, wrap_t=10497)`** _(line 61)_ — no inline comment in the source; read the body at line 61 of `tools/glb_writer.py`.
- **`add_texture(self, image_index, sampler_index=None, name=None)`** _(line 65)_ — no inline comment in the source; read the body at line 65 of `tools/glb_writer.py`.
- **`add_material(self, mat)`** _(line 74)_ — no inline comment in the source; read the body at line 74 of `tools/glb_writer.py`.
- **`add_primitive(self, positions, normals, uvs, indices, material, extra_attrs=None)`** _(line 78)_ — no inline comment in the source; read the body at line 78 of `tools/glb_writer.py`.
- **`add_mesh(self, primitives, name=None)`** _(line 95)_ — no inline comment in the source; read the body at line 95 of `tools/glb_writer.py`.
- **`add_node(self, node)`** _(line 102)_ — no inline comment in the source; read the body at line 102 of `tools/glb_writer.py`.
- **`write(self, path, scene_nodes, scene_name="Scene")`** _(line 106)_ — no inline comment in the source; read the body at line 106 of `tools/glb_writer.py`.

### `tools/knife_common.py` (1.1 KB)

> """Fast OBJ loader for the 3Demon combat knife (v + f only, 2.19M tris)."""

- **`load_obj(path)`** _exported, line 5_ — no inline comment in the source; read the body at line 5 of `tools/knife_common.py`.

### `tools/mesh_render.py` (11.4 KB)

> """Small software rasterizer for previewing meshes without GPU/Blender.

- **`_look_at(eye, target, up)`** _exported, line 11_ — no inline comment in the source; read the body at line 11 of `tools/mesh_render.py`.
- **`_clip_near(P, attrs, near)`** _exported, line 23_ — no inline comment in the source; read the body at line 23 of `tools/mesh_render.py`.
- **`_sample(tex, u, v)`** _exported, line 54_ — no inline comment in the source; read the body at line 54 of `tools/mesh_render.py`.
- **`render(P, F, N=None, UV=None, *, eye, target, up=(0, 1, 0)`** _exported, line 70_ — no inline comment in the source; read the body at line 70 of `tools/mesh_render.py`.
- **`area_of(t)`** _(line 145)_ — painter-friendly order: big triangles first
- **`composite_views(images, gap=4)`** _exported, line 263_ — no inline comment in the source; read the body at line 263 of `tools/mesh_render.py`.

### `tools/npc_extract.py` (2.8 KB)

> """Extract meshes of selected Z-Anatomy collections into one world-space triangle soup.

_No named functions found in this file (data or config only)._

### `tools/npc_preview_raw.py` (3.5 KB)

> """Quick preview of the Z-Anatomy muscular-system figure (decimated per part)."""

_No named functions found in this file (data or config only)._

### `tools/preview_optimized.py` (7.1 KB)

> """Load the delivered GLB from disk, verify its structure and render previews

- **`load_glb(path)`** _exported, line 22_ — no inline comment in the source; read the body at line 22 of `tools/preview_optimized.py`.
- **`accessor(gltf, BIN, idx)`** _exported, line 37_ — no inline comment in the source; read the body at line 37 of `tools/preview_optimized.py`.
- **`image_of(gltf, BIN, img_idx)`** _exported, line 53_ — no inline comment in the source; read the body at line 53 of `tools/preview_optimized.py`.
- **`main()`** _exported, line 60_ — no inline comment in the source; read the body at line 60 of `tools/preview_optimized.py`.

### `tools/verify_blood_physics.py` (28.2 KB)

> !/usr/bin/env python3
> """End-to-end check of THE CELL: DOPAMINE physics (hit reactions, wobble, shove,

- **`check(name, ok, detail="")`** _exported, line 29_ — no inline comment in the source; read the body at line 29 of `tools/verify_blood_physics.py`.
- **`run()`** _exported, line 47_ — no inline comment in the source; read the body at line 47 of `tools/verify_blood_physics.py`.
- **`cam(tgt, yaw, pitch, rad)`** _(line 64)_ — no inline comment in the source; read the body at line 64 of `tools/verify_blood_physics.py`.

### `tools/verify_game.py` (8.8 KB)

> """Headless browser verification of the NPC + FreeBuff Combat Core binding.

- **`check(name, cond, detail="")`** _exported, line 24_ — no inline comment in the source; read the body at line 24 of `tools/verify_game.py`.

### `tools/verify_hands.py` (17.9 KB)

> !/usr/bin/env python3
> """Task 3 checks for THE CELL: 26-bone OpenXR hand models, atlas / draw-call budget,

- **`check(name, ok, detail="")`** _exported, line 24_ — no inline comment in the source; read the body at line 24 of `tools/verify_hands.py`.
- **`run()`** _exported, line 42_ — no inline comment in the source; read the body at line 42 of `tools/verify_hands.py`.
- **`hexrgb(s)`** _(line 212)_ — no inline comment in the source; read the body at line 212 of `tools/verify_hands.py`.
- **`place_hand(weapon, yaw=-0.75, pitch=0.35, radius=0.34, pos=(0.42, 1.12, 1.02)`** _(line 225)_ — no inline comment in the source; read the body at line 225 of `tools/verify_hands.py`.

### `tools/verify_next3.py` (31.8 KB)

> !/usr/bin/env python3
> """verify_next3.py — checks for the second task set of THE CELL:

- **`check(name, ok, detail='')`** _exported, line 20_ — no inline comment in the source; read the body at line 20 of `tools/verify_next3.py`.
- **`qdiff(a, b)`** _(line 77)_ — no inline comment in the source; read the body at line 77 of `tools/verify_next3.py`.

### `tools/verify_settings_teeth.py` (22.6 KB)

> !/usr/bin/env python3
> """verify_settings_teeth.py — checks for THE CELL settings menu, hand damage toggle

- **`check(name, ok, detail="")`** _exported, line 26_ — no inline comment in the source; read the body at line 26 of `tools/verify_settings_teeth.py`.
- **`run()`** _exported, line 32_ — no inline comment in the source; read the body at line 32 of `tools/verify_settings_teeth.py`.

### `tools/verify_trauma.py` (24.5 KB)

> !/usr/bin/env python3
> """End-to-end check of the trauma model in THE CELL: evolving bruises, eye rule,

- **`check(name, ok, detail="")`** _exported, line 26_ — no inline comment in the source; read the body at line 26 of `tools/verify_trauma.py`.
- **`run()`** _exported, line 44_ — no inline comment in the source; read the body at line 44 of `tools/verify_trauma.py`.

### `tools/verify_v4_merge.py` (13.4 KB)

> !/usr/bin/env python3
> """Verify the merged Drive deliverables on the live game:

- **`check(name, ok, detail='')`** _exported, line 15_ — no inline comment in the source; read the body at line 15 of `tools/verify_v4_merge.py`.
- **`run()`** _exported, line 21_ — no inline comment in the source; read the body at line 21 of `tools/verify_v4_merge.py`.

### `tools/verify_vr.py` (20.4 KB)

> !/usr/bin/env python3
> """End-to-end check of THE CELL (Quest 3S anatomy combat test) in headless Chromium.

- **`check(name, ok, detail="")`** _exported, line 25_ — no inline comment in the source; read the body at line 25 of `tools/verify_vr.py`.
- **`snapshot(pg)`** _exported, line 31_ — no inline comment in the source; read the body at line 31 of `tools/verify_vr.py`.
- **`wait_dead(pg, timeout=30.0)`** _exported, line 35_ — no inline comment in the source; read the body at line 35 of `tools/verify_vr.py`.
- **`run()`** _exported, line 44_ — no inline comment in the source; read the body at line 44 of `tools/verify_vr.py`.
- **`stab(organ, structure=None, frm=(0, 0, 1)`** _(line 110)_ — no inline comment in the source; read the body at line 110 of `tools/verify_vr.py`.

### `tools/zanatomy.py` (6.6 KB)

> """Helpers to read Z-Anatomy Startup.blend (Blender 3.5) meshes without Blender.

- **`__init__(self, path)`** _(line 13)_ — no inline comment in the source; read the body at line 13 of `tools/zanatomy.py`.
- **`_list(self, blk, d, sname, listfield, lbstruct, ptrfield)`** _(line 37)_ — no inline comment in the source; read the body at line 37 of `tools/zanatomy.py`.
- **`find_coll(self, name)`** _(line 54)_ — no inline comment in the source; read the body at line 54 of `tools/zanatomy.py`.
- **`coll_objects(self, ptr, recursive=True)`** _(line 60)_ — no inline comment in the source; read the body at line 60 of `tools/zanatomy.py`.
- **`rec(p)`** _(line 65)_ — no inline comment in the source; read the body at line 65 of `tools/zanatomy.py`.
- **`_pick_array(self, old, sname, count)`** _(line 80)_ — no inline comment in the source; read the body at line 80 of `tools/zanatomy.py`.
- **`read_mesh(self, mesh_ptr)`** _(line 91)_ — no inline comment in the source; read the body at line 91 of `tools/zanatomy.py`.
- **`tri_count(self, mesh_ptr)`** _(line 156)_ — no inline comment in the source; read the body at line 156 of `tools/zanatomy.py`.

## 8. Skin-repair build scripts (`work/`)

These scripts produced the default skin (`game/assets/npc_skin_solid.glb`). They need
Python 3 with `numpy`, `scipy`, `trimesh`, `rtree`, `Pillow`, `xatlas`, `pygltflib`, `pymeshfix`
(and `scikit-image`, `fast-simplification` for the v12 scripts). The current skin is built by
the v12 scripts: `python3 work/skin_parts.py` then `python3 work/assemble_skin.py` (writes
`work/out/npc_skin_v3.glb`; copy it over `game/assets/npc_skin_solid.glb`). The v10 scripts
build it with `python3 work/build_skin_final.py` then `python3 work/patch_weights.py`.
Paths inside the scripts point at `/workspace/chats/...`; change the `ROOT` constant to your own
folder before running, and run from `work/` with `PYTHONPATH` = the `work/` folder plus your
Python library path.

### v12 scripts (current skin)
- `work/skin_parts.py` — builds `work/out/parts.npz`: body (voxel remesh of the best old shell + neck taper + shoulder caps + chest/neck fills + flush sternum plate), head (v2 face + shrunken neck cuff), hands (remesh + mirror), feet (procedural SDF marching cubes).
- `work/assemble_skin.py` — decimate -> relax + soft-weight relax -> combine -> xatlas 2048 atlas -> texture bake -> weights (org65k nearest + 10 passes + trunk/arm overrides) -> smooth normals -> `work/out/npc_skin_v3.glb`.
- `work/skin_tools.py` — GLB read (`mesh`) and software render (`render`); `work/remesh_skin.py` — voxel/parity remesh helpers; `work/pose_test.py` — offline LBS pose test; `work/compose_test.py` — skin + old body at a pose.

### v10 scripts (previous skin)

### `work/build_skin_final.py` (392 lines)

> !/usr/bin/env python3

- **`load_glb(fn, name=None)`** _exported, line 35_ — no inline comment in the source; read the body at line 35 of `work/build_skin_final.py`.
- **`acc(i)`** _(line 38)_ — no inline comment in the source; read the body at line 38 of `work/build_skin_final.py`.
- **`adjacency(F, n)`** _exported, line 80_ — no inline comment in the source; read the body at line 80 of `work/build_skin_final.py`.
- **`sm(t)`** _exported, line 169_ — no inline comment in the source; read the body at line 169 of `work/build_skin_final.py`.
- **`surf_col(p, nn)`** _exported, line 172_ — no inline comment in the source; read the body at line 172 of `work/build_skin_final.py`.
- **`tint(cx, cy, cz, sx, sy, sz, rgb, a)`** _(line 181)_ — broad redness on soft / pressure areas (cheeks, nose, ears, elbows, knees)
- **`mixc(rgb, a)`** _(line 215)_ — no inline comment in the source; read the body at line 215 of `work/build_skin_final.py`.
- **`add(arr, ctype, atype, target=None, minmax=False, normalized=False)`** _exported, line 348_ — no inline comment in the source; read the body at line 348 of `work/build_skin_final.py`.

### `work/build_skin_fix.py` (347 lines)

> !/usr/bin/env python3

- **`load_glb(fn, name=None)`** _exported, line 35_ — no inline comment in the source; read the body at line 35 of `work/build_skin_fix.py`.
- **`acc(i)`** _(line 38)_ — no inline comment in the source; read the body at line 38 of `work/build_skin_fix.py`.
- **`sm(t)`** _exported, line 123_ — no inline comment in the source; read the body at line 123 of `work/build_skin_fix.py`.
- **`surf_col(p, nn)`** _exported, line 126_ — no inline comment in the source; read the body at line 126 of `work/build_skin_fix.py`.
- **`tint(cx, cy, cz, sx, sy, sz, rgb, a)`** _(line 135)_ — broad redness on soft / pressure areas (cheeks, nose, ears, elbows, knees)
- **`mixc(rgb, a)`** _(line 169)_ — no inline comment in the source; read the body at line 169 of `work/build_skin_fix.py`.
- **`add(arr, ctype, atype, target=None, minmax=False, normalized=False)`** _exported, line 302_ — no inline comment in the source; read the body at line 302 of `work/build_skin_fix.py`.

### `work/patch_weights.py` (83 lines)

> Skin-weight transfer for the repaired one-piece skin:
> 1. raycast from each skin vertex inward (along -normal) onto the old body mesh and take the
> barycentric weights of the hit triangle (so forearm skin takes forearm weights, hip skin
> takes hip weights, even where the two surfaces touch);
> 2. non-hit vertices (skin folds with no surface behind) use a normal-filtered kNN blend;
> 3. Laplacian smoothing over the skin mesh graph; keep 4 weights per vertex.

- **`load_glb(path)`** _exported, line 10_ — no inline comment in the source; read the body at line 10 of `work/patch_weights.py`.
- **`acc(i)`** _(line 13)_ — no inline comment in the source; read the body at line 13 of `work/patch_weights.py`.
- **`slot(ai)`** _exported, line 75_ — no inline comment in the source; read the body at line 75 of `work/patch_weights.py`.

## 9. Game assets (`game/assets/`)

| File | Size | Purpose |
| --- | --- | --- |
| `NPC_v3_1_report.md` | 6.2 KB | Report on the v3.1 organ/fascia asset conversion. |
| `anatomy_index.json` | 932.2 KB | Full Z-Anatomy atlas index (2,952 labelled structures, groups, codes). |
| `hammer_quest.glb` | 1.47 MB | Hammer weapon model. |
| `knife_quest.glb` | 1.52 MB | Knife weapon model. |
| `npc_anatomy_quest_full.glb` | 10.76 MB | Old textured body `NPC_Body` (26,506 tris, 15-bone skeleton, anatomy labels) and legacy organs. Drawn only with `?skin=old`; always used for raycasts, labels and the skeleton. |
| `npc_anatomy_quest_skinned.glb` | 10.29 MB | Older skinned NPC copy kept from earlier builds; not loaded by the current game. |
| `npc_body_regions.json` | 3.5 KB | The 16 vertex-colour body regions of `NPC_Body`. |
| `npc_fascia.json` | 19.6 KB | Fascia sheet records. |
| `npc_fascia_tris.bin` | 19.4 KB | uint16 fascia id per fascia triangle. |
| `npc_organ_ranges.json` | 117.8 KB | Triangle ranges per organ structure. |
| `npc_organ_tris.bin` | 156.1 KB | uint16 organ id per `NPC_Organs` triangle. |
| `npc_organs.json` | 607.2 KB | Organ structure records (v3.1; compacted in v15 item 2, part centroids/bboxes moved with the clamped mesh) with labels and codes. |
| `npc_organs_v3.glb` | 7.05 MB | Old copy of the organ layer (before v15 item 2). |
| `npc_organs_v4.glb` | 7.05 MB | v3.1 organs + skull + full skeleton `NPC_Organs` (79,937 tris) and deep fascia `NPC_Fascia` (9,954 tris), v15 item 2: clamped under the skin + skin weights; also holds the unused v3.1 body/skin. |
| `npc_part_tris.bin` | 51.8 KB | uint16 part id per `NPC_Body` triangle (26,506 entries). |
| `npc_parts.json` | 274.0 KB | 699 surface part records for the body triangles. |
| `npc_rig_meta.json` | 5.5 KB | Rest transforms, capsules and joint names of the 15 combat-core bones. |
| `npc_skin_regions.json` | 103.0 KB | Region ids for the delivered skin (not loaded). |
| `npc_skin_regions_quest.glb` | 1.25 MB | Old region-skin asset from the delivered pack; not loaded. |
| `npc_skin_solid.glb` | 4.27 MB | THE DEFAULT SKIN (v12): rebuilt one-piece `NPC_Skin`, 40,710 verts / 62,217 tris, 2048 UV atlas, baked skin/face texture, 15-bone weights. |
| `padded_cell_quest.glb` | 2.98 MB | The padded cell room mesh (walls, cushions, floor, ceiling, door). |
| `spike_repair_log.json` | 2.3 KB | Log of the spike repair done on the v3.1 organ mesh. |

## 10. Limits and notes for the next developer

- Hardware: no Quest 3S was available. Desktop headless Chromium + SwiftShader checks pass;
  real VR on a headset is NOT verified.
- The v12 skin is a rebuilt shell (voxel-remeshed body + old face/hands). A small gap can show
  at the armpit when an arm is raised high, a few ragged strips remain on the inner forearm, the
  feet are procedural approximations, and the face texture is procedural (painted).
  Improve `work/build_skin_final.py` (geometry/texture) and `work/patch_weights.py` (weights) if needed.
- The old textured body is still in the package as `?skin=old` and as the raycast skeleton source.
- `game/vendor/freebuff-combat-core/` is a vendored copy; do not reformat it.
- The in-project `game/README.md` is the earlier developer log; this README supersedes it for
  the hand-off.
