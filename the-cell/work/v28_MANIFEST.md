# v28 — fixed NPC hands + VR "feel" pass (grabbing, pickups, punching, weapons)

Date: 2026-12-20
Scope: `the-cell/work/v26_bake_dummy.py` + `the-cell/game/assets/npc_dummy.*` (hands),
`the-cell/game/src/npcActor.js`, `the-cell/game/src/handCombat.js`, `the-cell/game/src/main.js`.
Final bundle 5,655,882 B, sha256
`68af28551168b871844c06233172f301ef9ea497993c261b1b89e9526d34449d`.

## A. NPC hands — what was wrong

1. **Both hands were mirrored (wrong chirality).** In `anatomy_dummy_v26.glb` the dummy's right
   arm ended in a left-hand mesh and the left arm in a right-hand mesh (thumbs on the body side
   in the A-pose). Raw renders: `work/previews/v28raw_hand{L,R}_{front,back,outer,inner}.png`.
2. **The palm faced outward.** The wrist physics body can spin about the arm axis, so in the
   guard the hands often showed a flat palm to the player ("stop" hand) instead of a fist with
   the palm toward the body.
3. The thumb folded the wrong way for the mirrored geometry.

## A. Fix

- `v26_bake_dummy.py`:
  - `handshift` now applies to every `*_hand_L/R` group (it shifts the hand meshes and the
    `skeleton_hand_bone_L/R` seat bone by the same small forearm offset).
  - New `HAND_MIRROR` block: `_mirror_hand` negates x about the wrist bone x for each hand part
    (skin `F_SKIN`, skeleton `F_SKL`): vertex positions, normals, triangle winding (a, c, b) and
    normal x flipped, so each arm now carries a hand of its own side. `FINGER_REST` x is mirrored
    too, so the finger bones follow the mirrored meshes.
  - Re-bake results (counts unchanged): GLB 5,276,676 B, sha256 `c908b0f1d8267e40ffa53c7eb602104a5e76b5aef9ca36a8d6b1a3e7f79d81aa`
    (was `0941af1e…`); skin 16,281 v / 27,210 tris, fat 4,383 / 7,124, muscle 17,187 / 27,860,
    organs 16,241 / 27,184, skeleton 31,497 / 49,724, eyes 270 / 448; 114 parts; 35 organs in
    51 groups; fingers 8,760 verts / 30 bones. Other tables: `npc_dummy_parts.json` `31b2c64d…`,
    `npc_dummy_part_tris.bin` `260cfc56…`, `npc_dummy_organs.json` `4fcd4bd5…`,
    `npc_dummy_organ_tris.bin` `ce2f5e02…`.
  - Joint check after the bake: `joint_finger_thumb_1_L` local T x -0.0318, `index_1_L` -0.0213,
    `pinky_1_L` +0.0205 (thumb on the outer side of the left hand).
- `npcActor.js`:
  - `_handRoll(bone, bones, weight)` (module helper): turns the hand bone about its own finger
    axis (`-Y` local, `fwd`) so the palm (local `-Z`) faces the nearest point of the spine
    (pelvis -> head). Only a roll is corrected: the palm is projected into the plane
    perpendicular to the fingers first (a flexed wrist tilts the palm toward the fingers; a bare
    `atan2` on the unprojected palm settled at a wrong fixed point). Fallback when the fingers
    point straight at / away from the spine (a straight punch, sine < 0.25): palm down and a bit
    in. RightHand = the dummy's left hand, LeftHand = its right hand.
  - `_fingerUpdate`: the thumb `rotation.z` sign is flipped (`sd` = +1 for `_L`), the roll runs
    every frame (also when the finger curl has settled), with full weight because
    `binding.sync()` resets the wrist from the physics body each frame; the target only depends
    on smooth inputs (hand position, finger axis, spine).
- `handCombat.js`: `requestGrab(k)` / `h.grabRetry` — a squeeze that is slightly too early is
  kept for 0.18 s and the grab fires by itself as soon as the hand is slow enough (< 1.6 m/s)
  and inside range (`grabBodyBest`). No change to the grab physics or limits.

Dev checks (headless browser, dev server port 3001, paused loop, `__game.*`):
- All 30 finger bones driven, thumb folds inward, fingers curl (index joint chain at curl 1.0:
  base 3.5 cm up, then back toward the palm, tip beside the palm).
- Guard (`guard` 0.98, curl 1.0), sampled every 0.1 s for 1.4 s (16 samples): the palm's
  projected direction equals the spine target every time (`palm dot target = 1.000`); the
  unprojected `palm dot toSpine` is 0.35-1.0 because a pure roll cannot remove the wrist tilt
  along the finger axis (the guard fist points up-forward, so the spine is ~35-60 deg off the
  plane perpendicular to the fingers).
- Screenshots (`work/previews/`): `v28_guard_fists.png`, `v28_guard_fists2.png`,
  `v28_guard_fists3.png` (both fists up at the cheeks, symmetric, thumbs across the front, palm
  toward the face), `v28_guard_fist_zoom.png` (close-up from the NPC's left side; thumb on the
  nose side = correct chirality). Earlier raw hand checks: `v28_crop_handA.png`, `v28_crop_handB.png`.

## B. VR feel pass (grabbing, pickups, punching, weapons)

Two web research reports in this session were used as the target numbers (VR interaction
guidance: Meta Quest grab guidance, Owlchemy Labs VR design talks, GDC talks on Batman: Arkham
Shadow and Skydance VR titles, Half-Life: Alyx / Boneworks grab behaviour, haptics and hit-stop
study numbers, 1-euro filter smoothing).

| Feel item | Choice |
|---|---|
| hit-stop on a landed blow | 40-100 ms at 0.15x simulation speed (fist 0.035-0.08 s, knife 0.035-0.08 s, hammer 0.05-0.09 s by hit weight), never slows the player's hands |
| haptics per strike | fist 16-30 ms, knife 22-32 ms, hammer 55-80 ms; a second softer pulse 35 ms later; pickup 45 ms at 0.5, drop 20 ms at 0.25; hover tick 14 ms at 0.18 |
| grab retry window | 0.18 s late-grab (see A) |
| pickup hover affordance | nearest free floor weapon within 0.50 m of a hand glows (emissive gold, 14/s in, 6/s out) and ticks once on entry |
| pickup seat blend | the weapon model blends 0.09 s (ease-out cubic) from its floor world pose into the hand mount |
| anti tap-drop | a squeeze-end within 0.15 s of the pickup does not drop the weapon |
| swing trail | additive ribbon (12 samples, 0.10 s life) behind the knife blade (heel -> tip) or hammer head (base -> head), only above 1.8 m/s tip speed, brighter with speed |

Code locations:
- `npcActor.js`: `this._hitStopT`, `hitStop(sec)` (clamped to 0.10 s), `update(dt)` computes
  `sdt = dt * 0.15` while `_hitStopT > 0`, decrements by real `dt` and uses `sdt` for
  `behaviour.preUpdate`, `rig.update`, `coupling.update`, `behaviour.postUpdate`.
- `handCombat.js`: `_impactFeel(k, jj, dir, speed, guarded, twist, commit, kind)` — per-kind
  haptic ms, delayed pulse, `actor.hitStop(kind === 'hammer' ? 0.05 + 0.04*heavy : 0.035 + 0.045*heavy)`;
  `_weaponRecord` passes the weapon kind; `preUpdate` runs the `grabRetry` loop; `summary()`
  adds `hitStop` and `grabRetry`.
- `main.js`: slot fields `pickT`, `seat`; squeeze-end anti tap-drop; `holdWeapon` captures
  `seat` (fromPos/fromQuat from the floor holder, toPos/toQuat on the hand mount) when the slot
  is connected in XR (or has a synthetic test hand); `tryPickupWeapon` / `dropWeapon` haptics;
  `PICK_R = 0.5`, `updatePickupFeel(dt)` (nearest-weapon hover glow + tick, seat blend);
  `TRAIL_N = 12`, `TRAIL_LIFE = 0.10`, `TRAIL_MIN_SPEED = 1.8`, `makeTrail`,
  `resetWeaponTrails`, `updateWeaponTrails(dt)`; `triggerAttack` haptic ms per weapon +
  hit-stop (hammer 0.075, knife 0.05, fist 0.055); `loop()` and `advance()` call
  `updatePickupFeel(dt)` and `updateWeaponTrails(dt)`; `resetWeapons` / `resetAll` clear
  seat / pickT / glow / nearHand / trail; `__game.feel()` returns
  `{hitStop, hover, near, seat, trail, grabRetry}`.

Dev checks (final bundle, paused loop, `__game.*`, synthetic hands via `setHand`):
- Hover: hand 0.05 m above the knife -> `near.knife true`, `hover.knife` 0.99 -> 1.00,
  `near.hammer false`, `hover.hammer 0`; at the midpoint knife stays the only glow; after the
  pickup the glow decays 0.41 -> 0.12.
- Seat: `pickupWeapon('knife','R')` -> `seat.R` 0.03 -> 0.07 -> null after 0.17 s of steps.
- Punch (fist, 5.8 m/s, chest): record `punch` / `chest` / `Chest muscle`, `hitStop` 0.032
  right after the landing step, 0 after 0.3 s.
- Hammer (tracked hand 4.4 m/s, chest): record `hammer` / `chest` / `mild`, `hitStop` 0.036
  right after, 0 after 0.25 s.
- Grab retry: `grabHand('R')` at 0.46 m from the chest centre (gap 0.26 > 0.12) -> false,
  `grabRetry.R` 0.18; the hand then moves in over 6 steps (0.18 s) -> grab fires by itself:
  `grip = chest / left-chest`, `grabRetry` 0.
- Trail: 6 samples, `visible true` after a fast knife sweep (hand moved 0.1 m per 20 ms step);
  0 samples, `visible false` after 0.25 s; cleared at once when the weapon is put away.
- Regression: teeth 32/32, finger bones 30, elbow blend verts 1,812, grip null after reset,
  hit-stop 0 after reset. Console: only the pre-existing `favicon.ico` 404, WebGL ReadPixels
  warning and Canvas2D `willReadFrequently` warnings; no JS errors.

## Live check (preview)

- Synced `the-cell-dopamine-download/public/` (`src`, `vendor`, `dist`, `assets` + root files),
  deployed to preview site `c859ef3e-7049-4437-95fc-613eb76a96a2`
  (`https://the-cell-dopamine-akcpg8-preview.freebuff.site`, requestId
  `thecell-v28-20261220-0420`, deployed 2026-12-20 04:18 UTC, published = true).
- curl: live `dist/bundle.js` 5,655,882 B, sha256 `68af2855…` = local; live
  `assets/npc_dummy.glb` 5,276,676 B, sha256 `c908b0f1…` = local; `npc_dummy_parts.json` 200
  (37,458 B), `npc_dummy_organs.json` 200 (23,975 B), `index.html` 200 (11,717 B).
- Browser on `?v=28live`: boot OK, anatomy 114 parts / 35 organs / 51 groups, teeth 32/32,
  fingers 30, elbow blend 1,812 verts, `rightWeapon` knife <-> fist OK, `feel()` answers,
  guard 0.98 / curl 1.0, palm-to-spine-target angle 0.0 deg on both hands. Only failed
  requests: `favicon.ico` 404 (pre-existing).

## Not checked / limits

- Not tested on a real Quest 3S. Haptics (`pulse(strength, ms)`) are no-ops on desktop: the
  durations / strengths are in the code and the probe shows the code path runs, but the feel on
  a controller was not felt.
- Hover / seat were tested with synthetic test hands only (in XR they need `xrActive` and a
  connected controller); the live XR controller path was not run.
- Knife hit-stop was not landed by a synthetic test cut (the test hand's knife path did not
  cross the chest surface); it uses the same `_impactFeel` function as the hammer and fist,
  which were verified. `triggerAttack` (desktop click) hit-stop was not separately probed.
- The swing trail was checked by sample counts and the `visible` flag only; its look on screen
  was not viewed (it is an additive ribbon drawn without depth test). The NPC's straight-punch
  roll fallback (palm down) was not captured in a screenshot.
- The wrist still bends at the dummy's rigid hand/forearm seam in extreme guard poses (same
  mesh seam as v26, not changed).
