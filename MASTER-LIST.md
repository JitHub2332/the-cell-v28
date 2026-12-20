# THE CELL — Master List (v18, 19 Dec 2026)

Every request from the current and earlier messages. Status: **DONE** (already in v15–v17),
**DONE v18** (this round), **PARTLY** (part done, note says what is left), **OPEN** (queued, not built yet).
The pickup/slam system is frozen (v17 copy in `the-cell/work/backup_v18_pre_slampickup/`, sha256 verified);
only the strength modifier and the pickup floor-teleport guards touch it. Nothing else in it changed.

## A. Pickup / slam system (frozen — do NOT rework)
- [x] **Backup of the exact v17 pickup/slam system:** `the-cell/work/backup_v18_pre_slampickup/`
      (`handCombat.js`, `behaviour/gesture.js`, `behaviour/yank.js`, `behaviour/combat.js`,
      `ragdoll.js`, `main.js`, `bundle_v17.js`, `npc_skin_solid_v17.glb`, `knife_quest_v17.glb`,
      `MANIFEST.md` with sha256 — `sha256sum -c` passes on all 7 code files).
- [x] **v18 T1 — Strength modifier:** `settings.strengthModifier` (`__game.setStrength`, 0.25–5) now
      also scales the grip / lift / slam / throw strength in `HandCombat` (it already scaled punches
      and hand destruction): grip servo budgets (lift / sideways / total force), pelvis hip cap,
      takedown & slam momentum, judo power, pivot lift & turn impulses, release / sling momentum.
      Thresholds, timing and states are unchanged. Live: 0.35 = no lift (grip lost); 1.0 = lifts
      0.35 m in 2.5 s and holds; 3.5 = lifts 0.42 m in 1.8 s and holds.
- [x] **v18 T2 — Floor teleport on pickup (guards only):** in `ragdoll.js` the standing ground rail
      no longer snaps a grabbed / lifted body down to hip height; the safety reset does not
      `resetAt()` a carried body (zeroes velocities instead); the limp and recover get-up clocks do
      not run while he is carried. The pickup / slam math is untouched. Live KO'd limp body one-hand
      pelvis lift: 0.13 → 0.64 m, held; fast drop = TAKEDOWN + SLAM pelvis; max per-frame pelvis
      step 0.10 m, no reset to the floor. NOTE: the original "teleport to the floor sometimes" was
      NOT reproduced in the headless probes, so the guards are the fix and need a VR check.

## B. Hands (school game hands on the NPC)
- [x] **v18 T3 — Bring the wobble campus school hands over.** v17 merged the school hand mesh onto
      the forearm as a rigid blob (flipper hands). v18 strips those triangles from
      `npc_skin_solid.glb` (`work/v18_strip_skin_hands.py`), extends both skin forearms down to the
      wrist bones (`work/v18_extend_forearms.py`, sleeves weighted 100 % forearm, same skin paint),
      and attaches the real school `hand.glb` (`school_hand.glb`, same `rigHand` / `applyCurlTo`
      closed-fist curl as the school game, side-mirrored like school `character.js`, scale 0.95 ×
      stature = 0.908, NPC skin colour, roughness 0.72) to the NPC hand bones at runtime
      (`src/npcHands.js`, called from `npcActor.syncLayers()`). Live: guard pose shows two real
      curled fists at the ends of the arms (screenshots `work/previews/v18_final_guard*.png`,
      `v18_slash_live.png`), no flipper geometry, no gap. Hands follow punches, grabs and ragdoll.

## C. Blood / knife
- [x] **v18 T4 — Arterial / wound blood spray follows the NPC:** every wound now stores its entry
      point, outward normal and weapon direction in the part's bone rest space and re-projects them
      through the bone matrix each frame in `bloodFlow.update()`. Live: a slash wound on the arm
      moved with the arm (entry moved 0.146 m while the chest moved 0.563 m), spurts / rivulets /
      skin flow all emit from the moved wound. Screenshot `work/previews/v18_slash_live.png`.
- [x] **v18 T5 — Knife slashing:** `npcActor.slashRay()` + `damage.classifySlash()`; in
      `handCombat._strikesAndPush` a held knife first tries a slash (swing crosses the skin at an
      angle, |dir·n| ≤ 0.62) and falls back to the normal thrust stab (head-on). A slash draws a
      long incised gash aligned with the swing direction (length 0.08 + 0.045·speed, 5–32 cm,
      shape 'gash'), shallow (2–5 cm), bleeding by length (capillary / venous, arterial for a long
      neck or thigh cut), with a light blade shove. Live: a synthetic knife hand sweeping across
      the belly at 4.4 m/s logged "SLASH pelvis (knife)", cut + wound created; a direct tangential
      slash made a 32 cm gash; a head-on test returned null and the thrust stab still works.
- [x] **v18 T6 — Realistic knife model:** `knife_real.glb` (CC0 chef knife from mint.gg, 19,636
      tris, 1.24 MB, PBR textures, grip at origin, +Y to the tip, blade 0.25 m, total 0.475 m)
      replaces the broken `knife_quest.glb`. Source + licence note: `work/knife_in/SOURCE.txt`.
      Loaded in `main.js` boot; `bodyMap.WEAPONS.knife` and `damage.WEAPONS.knife` updated.
      NOT yet checked: how the new knife looks in the hand / on the floor in a rendered view.

## D. Earlier requests — still OPEN (not done yet)
- [ ] **D1 — Organic procedural gibbing** (head / body / limbs).
- [ ] **D2 — Sound effects:** hammer, knife stab, punch, shove, slam, plus gore sounds scaled
      by damage.
- [ ] **D3 — Torn layers:** skin / muscle / organs / bones torn, chipped and beaten away.
- [ ] **D4 — Chunks** pulled from the head and body.
- [ ] **D5 — Extreme face swelling** around eyes, nose and lips.
- [ ] **D6 — Shorts on the NPC** (from `the-cell/work/shorts_in/`) with blood-soaking physics.
- [ ] **D7 — Knife / hammer weight + physics.**
- [ ] **D8 — Hammer must not instantly kill.**
- [ ] **D9 — Knife stabbing** was broken / iffy: v18 live check: thrust stab returns type 'stab'
      with a cut and bleeding wound; full stab feel in VR not re-checked.
- [ ] **D10 — Weapon pickup** must not be toggleable (check).
- [ ] **D11 — Multi-angle hits:** knife swing any-angle works (v18); fists / hammer multi-angle
      not re-checked.

## E. Earlier requests — DONE in v15–v17 (kept for the record)
- [x] Remove the see-through X-ray view (`toggleXray` stub returns false; archive in
      `the-cell/xray-legacy/`).
- [x] Inner layers move in unison on one skeleton (skin, fat, muscles, organs, fascia).
- [x] v17 skin: symmetric SDF body, no arm webs, narrow nose, kneecaps, closed groin and
      buttocks, no penis, no butt holes, shoulder windmill rail.
- [x] Fat layer, clamped organs, fascia, teeth, sweat, gaze, height calibration.

## v18 file hashes (sha256)
- `game/assets/npc_skin_solid.glb`  1bcf5130a55d934ec9a273430aaf729989d1f275a70d42fb4b3e2db685d92286 (v18: body + forearm sleeves, no merged hands, 30,284 verts / 51,198 tris, 3.69 MB)
- `game/assets/school_hand.glb`     4e9a6219f4147f80fbd29cd4c349e1ae1d59d436d81822a0da8247984cb2d4e9 (copied from `game/assets/hand.glb`)
- `game/assets/knife_real.glb`      885b6bbc58054ec359f0213c77acc8a90d55a6bbff69d01ba0b4d2d62250bf92
- `game/dist/bundle.js`             3351c3c564e1e73ef57873d53e4045a41d8f534d3d12a4fe3ab7da76f1e4a998 (v18 build)

## F. v20 (add-on fingers + clothes, eyes, blood seams, lamp, dead-NPC hits)
- [x] Breakable fingers: 30 add-on finger parts, fist/hammer/knife break them (segment + outer segments).
- [x] Clothing: hoodie + shorts from the add-on; toggle in settings (DOM row + VR menu CLOTHING card, button 7 left controller).
- [x] Clothing tearing: 7 preset panels (hoodie torso, 2 sleeves, hood, shorts hip, 2 legs) tear off on strong hits near the panel.
- [x] Eyes visible on the skin layer (NPC_Eyes), track the viewer, glance to the weapon on pickup and back (npcGaze surface-hugging irises).
- [x] Floor/wall blood: overlay triangles overlap 7 mm, no white seam lines (synthetic pool + wall runs checked).
- [x] Ceiling: old LightBulb hidden, clean emissive lamp (CellLamp) at the old bulb spot.
- [x] Dead / unconscious NPC: still grabbable, punchable, stabbable (live check on dead body).
- [ ] Not checked on a real Quest 3S headset (pointer click on the CLOTHING card).

## G. v21 (final fixes: seams, ceiling, dead body, hands, shirt pull, hitboxes, bones)
- [x] Blood overlay rebuilt watertight (`floorBlood.js::_buildSurfaces`): no white seam lines on floor, wall, ceiling, door.
- [x] Ceiling lamp fixed (pendant `CellLamp`, old gloss/metal maps off the `Cell_Atlas` mat, softer hemisphere).
- [x] Dead / unconscious NPC: grab, punch, knife, drag all still work (tracked-hand tests on a dead body; dead is limp).
- [x] Player hands: school mapping (`GRIP_FIX` in `main.js`, wrist at the grip origin, `MOUNT_SCALE 1.0`, HAND_SCALE 0.9, cuff 0.9); R hand present (16 bones, 12,728 tris).
- [x] Knuckle point for the school mapping: grip-space `(±0.018, -0.055, 0)` in `readTrackedHands`.
- [x] Shirt pulling physics ported from the wobble school game (`npcActor.js` `clothPullHold/Release`): smoothstep patch, pinned grab, max stretch (uarm 0.12, chest 0.26, collar 0.34), 5 cm pinch, eases back on release. ONLY hoodie torso, sleeves and hood (`shirt: true`); shorts/skin never stretch.
- [x] Bare-hand hitboxes: 11 sample points over the whole hand (`_handSamples`) + forgiving radius + swept samples; `_meshHit` has 8-direction surface fallback.
- [x] Weapon hitboxes: tracked knife/hammer try up to 15 ray origins (contact, hand, hand samples, mid-swing, ahead) with longer reach; no longer need the hand centre near the body.
- [x] Bruising + blood on the new dummy model: punch -> bruise on skin UV (`skinFx`), knife -> cut + bleeding wound + rivulets.
- [x] Eyes: gaze bound and tracking (yaw/pitch follow camera, eyes on head bone).
- [x] Bones shatter: hammer breaks limb joints (arm >= 5, leg >= 6.5 m/s), skull >= 6.5 m/s, ribs >= 7.5 m/s (`_strike_hammer` -> `rig.fractureJoint`); verified `skull`, `elL`, `elR`, `knR`.
- [ ] NOT done: local flaying / chipping away of muscle, fat and organs (layers can be toggled with `setLayer`, organs can be pulled, but layers do not erode or flake off).
- [ ] Not checked on a real Quest 3S headset.
- v21 bundle sha256 `7ba28af0fe25143a11e03c96d58cfdc360e05311070ea1b83329cb17e71e01ad` (v21a2 live before it was `6ea5a987…`).

## H. v22 (skin/cloth clipping, fingers + palms, organ pull, wall/ceiling blood)
- [x] Fingers no longer fly away / stay far from the hands: bake applies the add-on node world transform to the 30 finger parts (they were in finger-bone local space); finger skin sits at the hands and moves with the hand bones.
- [x] Palms restored: `skin_hand_L/R` back in the skin bake (skin 13,683 verts / 22,060 tris); both hands show palm + fingers in stance.
- [x] Skin clipping through hoodie / shorts: covered body skin pushed inward under the worn panels (`_buildSkinMask` / `_skinMaskUpdate`, 2,580 verts, depths sleeve 0.030 / shorts 0.030 / torso 0.020 / hood 0.016), restored when the panel tears or clothes are off. Authored cloth weights kept (nearest-skin weight transfer disabled: it shredded sleeves).
- [x] Organ pulling verified end-to-end: heart from chest opening, intestine rope from a low belly slash (small_intestine odds 0.685 -> 0.748), rope pays out to 5.5 m, hangs at the floor point, re-grabs and resumes, full length out, face terror + wide eyes + sounds.
- [x] Blood on walls / ceilings: `BloodFlow.spray` on slash and hammer, faster + more upward arterial spurts; 42 drops -> 26 wall hits, 15 wall ops + 11 ceiling ops + 1 door op on the overlay.
- [ ] Remaining: elbow skin can still peek at the sleeve cuff rim when the elbow bends hard in the guard (short sleeve ends at the elbow; armpit seam gap when the arm lifts high).
- [ ] NOT done: local flaying / chipping away of muscle, fat and organs.
- [ ] Not checked on a real Quest 3S headset.
- v22 bundle sha256 `b66fd105a1080930dde81a175d7a4dfb7ac6f88d5dd8990c0f3b1922c1e2cd94`.

## I. v23 (flaying layers, fists + finger bones, elbow / hood fixes, arm-hand alignment)
- [x] Flaying layers: knife stab, knife slash and hammer peel the outer layer at the hit point: skin -> yellow fat -> red muscle; the next hole shows organs and bone. Fat / organ / skeleton meshes switch on at the first peel, the muscle layer is drawn, muscle part labels stay correct (`triMap`), skin mesh is the ray fallback through a muscle hole. `reset()` restores all layers. Hooks `flay(point, r)`, `flayState()`.
- [x] Fists: 30 finger bones (`joint_finger_*`) in the baked GLB under the hand bones; fingers curl into a fist while the guard is up and relax otherwise (`fingerCurl(curl)` hook).
- [x] Hands on the wrist: far end of the visual forearm sheared inboard to the wrist pivot, palm + fingers shifted so the palm top meets the forearm end (no forearm stub poking through the fist, no floating palm).
- [x] Elbows through fabric: soft-elbow weight blend on skin, fat and muscle layers (rest y 1.07 ± 0.075); sleeve cuffs follow the sheared forearm end. Guard stance shows clean sleeves.
- [x] Hood inside transparent: cloth panels render DoubleSide (hood, sleeves, shorts interior show fabric).
- [x] Skin mask: no longer masks the head/face for the hood; clamped to 4 mm while flay layers are open so the fat shell stays under the skin (no yellow face or yellow torso through the hoodie).
- [ ] Flay holes are triangle-edged (angular) because skin triangles are large.
- [ ] Not checked on a real Quest 3S headset.
- v23 bundle sha256 `4caf7d918c2e00776499f1835c02da806e31da65011418804b0964b27e4b7647`.

## J. v24 (new knife + grips, blade hitboxes, embedded seams, organic slicing, per-triangle cloth)
- [x] New realistic knife model: procedural chef knife in `src/weaponModels.js` (pakkawood handle, 3 rivets, bolster, 21.6 cm steel blade, env map). `knife_real.glb` no longer loaded. Hammer keeps `hammer_quest.glb` (+ env / roughness).
- [x] Grip fixed: weapons are children of the hand mount and use the hand's grip frame (handle from heel of palm to thumb web, edge faces palm); no wrist float.
- [x] Hitboxes follow the drawn weapon: `weaponPoints()` gives blade base / tip / heel / dir (or hammer head); blade samples swept prev→cur (`bladeSweep`); stab vs slash by motion vs blade axis; hammer = swept head sphere + `hammerRay`.
- [x] Seam: stab embeds the blade; push = deeper, sideways draw = opens the cut wider (lateral 0.093 m -> halfWidth 0.037), cut follows the tip through skin / fat / muscle and cuts the cloth above; blade exits when the tip is > 7.5 cm outside the body for 0.1 s.
- [x] Organic slicing: per-triangle removal in rest space (stab slit along the blade, slash band along the swing outermost layer first, hammer hole); no precut panels. `reset()` restores all.
- [x] Cloth per triangle: knife slit, hammer hole, high-force fist hole; no whole-panel rip on a hit.
- [x] Cloth pull + tear: shirt (chest / sleeve) and shorts (pelvis / thigh) stretch, then rip the held patch off when pulled past the limit (0.25 m torso, 0.30 collar, 0.16 sleeve, 0.21 shorts); rag drops (no physics); torn spot holds no fabric until release.
- [x] Fixed: torn cloth turned black (shared cloth normals were recomputed to zero) and the rag rendered black (no vertex colours).
- [ ] Not checked on a real Quest 3S.
- [ ] Hole edges are triangle-edged; rag is a rigid patch; slash cuts the outermost layer only; cloth cuts / tears assume near-rest pose.
- v24 bundle sha256 `e790be21b667c4f0c24fbebcd05597ac223887bd0ec5c706b804afc8eedd99be`.

## K. v25 (real-recorded punch / slam SFX, 12 vocal reaction categories, sound director)
- [x] Removed the synthesized combat-core impact audio from gameplay: `NpcActor` builds the gore system with `audio: null` and passes `src/combatSound.js` (`createCombatSound`) as the rig's `audio`; the gore double-play is gone.
- [x] Real SFX bank (58 WAVs, 3.9 MB with voices): Freesound CC0 (Kinoton face punch 4x / power kick 7x, CLARKS body blows, wrestler mat slams, bone cracks, knife stab, slicing flesh, gushing flesh, punch / slap takes, floor fall), Mixkit free license (12 recordings, 2 as preview MP3) and vinish.dev CC BY 4.0 (7 impacts). `assets/audio/sfx/`, credits in `assets/audio/CREDITS.md`.
- [x] 15 layered recipes (1-4 layers, gain / rate jitter / delay, no-repeat bags) + compressor on the SFX and voice buses: `punch_light`, `punch_med`, `punch_hard`, `head_light`, `head_hard`, `slap`, `body_hit`, `body_hit_hard`, `hammer`, `stab`, `slash`, `slam_hard`, `slam_soft`, `bone`, `wet`.
- [x] Vocal reactions: 40 working Vocaroo clips -> 44 trimmed, loudness-matched MP3s in 12 categories (`slap`, `head_light`, `head_hard`, `body_hard`, `body_soft`, `stab`, `ribs`, `limb`, `picked_up`, `grabbed_injured`, `severed`, `choked` with the two long choking clips split into 3 takes each). Priority, per-category cooldowns, 0.10 s gap, no-repeat bag, fade-out on interruption.
- [x] Wiring: `NpcActor.arm()` hints in `_punch` / `_strike_knife` / `slashRay` / `_strike_hammer`; rig events `fracture`, `joint` (dislocated), `ribcrack`; `cushionImpacts._afterStep` -> `playCushion`; `handCombat` grab / lift / choke hooks; `organPull.PainAudio.hook` (squelch / pop / voice use real clips when decoded); `main.js` `makeAudio` / `ensureStarted` attach ctx + `load()`; `server.mjs` audio MIME types.
- [x] Hooks: `__game.sound()`, `soundLog(n)`, `soundReady()`, `unlockAudio()`, `voice(cat, opts)`, `sfx(recipe, opts)`.
- [x] Dev checks (headless Chrome, dev server): 102/102 files decoded (0 errors); all 12 vocal categories and 15 SFX recipes play; punches at 2.4 / 4.8 / 7.6 m/s and chest 4.6 / 7.6 map to slap / head_light / head_hard / body_soft / body_hard; hammer -> `hammer` + fracture `bone` + `ribs` / `limb` / `head_hard`; stab -> `stab` + `wet` + `stab`; slash -> `slash` + `wet` + `severed`; ribcrack -> `bone` + `ribs`; cushions (`playCushion`, `toss`) -> `slam_soft` / `slam_hard` + voices; lift -> `picked_up`; grab on fractured ribs -> `grabbed_injured`; head hold -> `choked`; organ hook -> `wet` / `stab` / `severed`.
- [ ] 4th `head_hard` link (`voca.ro/1n2HrP30MVcq`) is dead (HTTP 404 on `media.vocaroo.com`); only 3 `head_hard` clips exist. The user must re-upload that clip.
- [ ] Not listened to; no real Quest 3S run. No gib system: `severed` stands in for deep limb / neck slashes and organ screams. Freesound sources are 128 kbps previews.
- v25 bundle sha256 `92577175cdaa9ecceca4df07aa2a7f54b10adf2092bdd23a0947ac72bd5cee53`.

## L. v26 (updated anatomy dummy: new face, real teeth + teeth system, more organs)
- [x] New single-source GLB (`work/npc_in_v26/anatomy_dummy_v26.glb`, 4.78 MB) baked by new `work/v26_bake_dummy.py`: 388 nodes, 335 meshes, same 52 joints, same 1.701 m height / joints as v20. Assets in `game/assets/npc_dummy.*` (GLB 5,276,676 B, sha256 `0941af1ef8e7776413b7e17bf8ff5cc3eabcb78ab4e5acc09a4ecdd2dd44582b`).
- [x] New face: `skin_face` (3,315 v, 6,400 tris; rigid `joint_head` skin part), real eyelids, sclera eyes (2 x 135 v, old 1.30x / 19.5 mm hack removed), 12 new facial muscles / fat pads (labelled in `MUSCLE_NAMES`), gums, maxilla, mandible. Eyebrows and iris / pupil meshes are not baked (2D decals of `NpcFace` / `NpcGaze`).
- [x] Teeth: 32 `skeleton_tooth_*` meshes added to the parts table (114 parts = 52 muscle + 30 finger + 32 teeth) -> `TeethSystem` works (32/32 present; was 0 on v19–v25). Mouth punch 8.0 -> cracked; 8.6–11 -> knocked out / broken / shattered + fragments; hammer 7.5 -> 3 damaged.
- [x] Organs: 26 new meshes, 35 organ parts, 9 new groups (diaphragm, esophagus, aorta fatal 1.0, vena cava 2.0, pulmonary veins 2.0, iliac vessels 6.0, renal vessels 6.0, ureter, urethra) -> 51 groups. `stabOrgan` hits new and old organs; organ pull end to end OK.
- [x] Runtime retuned: `npcGaze.js` (EYE_CZ -0.07955, EYE_R 0.0178), `npcFace.js` (BROW 0.0366 / 1.6320 / -0.1064, w 0.050, h 0.014, yaw 0.30), `damage.js` comment. `npcActor.js` unchanged.
- [x] Dev checks: load clean, face / terror / skull / organs views viewed, front punches (eye spared, brow 'forehead / brow', cheek 'cheek / jaw'), face zones, cloth 7 panels + cut, flay, fingers 30, gaze, skin mask 2,519 verts.
- [x] Preview synced + deployed (`thecell-v26-20261220-0225`), live checked: bundle + GLB hashes match, teeth 32, tooth crack, organ stabs, face close-up viewed.
- [ ] Not checked on a real Quest 3S. Brow / gaze constants are tuned to this head mesh (re-measure on the next head change).
- v26 bundle sha256 `899fd6085b10ccedf79ccceaaf241037af29c302da84cdd4c3390fa1bde2fa1d`. Details: `the-cell/work/v26_MANIFEST.md`.

## M. v27 (round peel holes: local skin / fat triangle refinement)
- [x] `_flayEditor` + `_flayRefine` in `src/npcActor.js`: crossing skin / fat triangles split 1 -> 4 (midpoints: rest pos, normal, colour/uv average, merged skin weights) until edges <= 4 mm (max depth 7); wholly inside removed; bounding sphere outside kept.
- [x] `_flayRemove` (hammer / peel circle, world space) and `_flayRemoveBand` (knife slit band, rest space) use it for skin and fat; muscles keep the old centroid passes + triMap.
- [x] `_flayInit` snapshots original skin / fat attributes; `_flayReset` restores index + attributes (no vertex growth across resets).
- [x] Dev checks: 55 mm peel -> skin 567 / fat 528 / muscles 14 tris (was 5 / 5), 61 ms; hammer 7.5 -> 1,921 skin tris, 58 ms; stab band 30 cm -> 2,291 / 1,862 / 254 tris; slit 478 skin tris, 39 ms; labels OK after muscle peel; reset exact counts; no NaN; skinning OK in pose; no JS errors.
- [x] Screenshots: `v27_before_chest.png`, `v27_after_chest.png`, `v27_after_zoom.png`, `v27_after_pose.png`, `v27_after_slit.png`.
- [ ] Not checked on a real Quest 3S; per-peel JS cost 10-60 ms on the VM; 4 mm steps at 30 cm camera; muscles keep the centroid rule.
- v27 bundle sha256 `5ea464ba2c0a2173b18d160b326e7dcd0a9b45c659243f683cea17f8bf271899`. Details: `the-cell/work/v27_MANIFEST.md`.

## N. v28 (fixed NPC hands + VR feel pass: grabbing, pickups, punching, weapons)
- [x] Hand chirality fixed at the source: `work/v26_bake_dummy.py` mirrors each hand part (skin + skeleton, x about the wrist bone, winding + normal x flipped), mirrors `FINGER_REST`, shifts the hand seat bone with the hand mesh. Re-baked `game/assets/npc_dummy.*`: GLB 5,276,676 B, sha256 `c908b0f1d8267e40ffa53c7eb602104a5e76b5aef9ca36a8d6b1a3e7f79d81aa` (was `0941af1e…`, v26 note above keeps the old hash); counts unchanged (skin 16,281 / 27,210, fat 4,383 / 7,124, muscle 17,187 / 27,860, organs 16,241 / 27,184, skeleton 31,497 / 49,724, eyes 270 / 448; 114 parts, 35 organs / 51 groups, fingers 8,760 verts / 30 bones).
- [x] Hand roll (`npcActor.js` `_handRoll`): each hand bone turns about its finger axis so the palm faces the nearest point of the spine; palm projected perpendicular to the fingers first; palm-down fallback when the fingers point straight at the spine; runs every frame after the physics wrist sync. Thumb fold sign flipped in `_fingerUpdate`.
- [x] Guard check: palm dot target 1.000 in all 16 samples over 1.4 s; screenshots `v28_guard_fists.png`, `v28_guard_fists2.png`, `v28_guard_fists3.png`, `v28_guard_fist_zoom.png` (fists up at the cheeks, thumbs across, thumb on the nose side = correct chirality).
- [x] Feel pass: hit-stop 0.15x for 35-100 ms on a landed blow (`NpcActor.hitStop`, `HandCombat._impactFeel`, `triggerAttack`); per-strike haptic lengths + delayed pulse; pickup / drop / hover-tick haptics; 0.18 s late-grab retry (`requestGrab`); nearest-weapon hover glow + tick (0.50 m); 0.09 s pickup seat blend; 0.15 s anti tap-drop; knife / hammer swing trail (12 samples, 0.10 s, gated 1.8 m/s); `__game.feel()` hook.
- [x] Dev checks: hover near / glow, seat 0.03 -> 0.07 -> done, punch hit-stop 0.032 s, hammer hit-stop 0.036 s (both back to 0), late grab (false + 0.18 s -> auto grab chest), trail 6 samples -> 0, teeth 32, fingers 30, elbow verts 1,812, no JS errors.
- [ ] Not checked on a real Quest 3S: haptics not felt; hover / seat with real controllers not run (synthetic hands only); knife hit-stop not landed by a synthetic cut (same code path as hammer / fist); trail look on screen not viewed; wrist seam in extreme poses unchanged.
- v28 bundle sha256 `68af28551168b871844c06233172f301ef9ea497993c261b1b89e9526d34449d`. Details: `the-cell/work/v28_MANIFEST.md`.
