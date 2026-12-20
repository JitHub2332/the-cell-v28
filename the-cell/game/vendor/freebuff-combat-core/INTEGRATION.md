# FreeBuff Combat Core - Integration Guide

How to bind this package onto a new humanoid body / character mesh, and what every
packaged file does. Read `README.md` first for the overview.

## 1. Complete file manifest

Every packaged file (source, docs, test, bundle):

| Path | Lines (approx.) | Role |
| --- | --- | --- |
| `package.json` | 20 | ESM package metadata, `exports`, peer deps. |
| `index.js` | 5 | Single entry point: re-exports all four modules. |
| `README.md` | 130 | Overview, folder map, required behaviours, exclusions. |
| `INTEGRATION.md` | this file | File manifest, bone slots, sockets, setup steps, API, tuning. |
| `FreeBuffCombatCore.single.js` | ~9.2k | Generated one-file bundle: documentation header + all package source. Same API as `index.js`; imports `three` and `@dimforge/rapier3d-compat` as external peer deps. |
| `CoreRagdoll/index.js` | 3 | Re-exports constants, ragdoll, `createHitReactionSystem`. |
| `CoreRagdoll/constants.js` | 170 | Hierarchy, anchors, limits, neutral posture, PD gains/ratios, fracture table, time base, knockdown profile. |
| `CoreRagdoll/ragdoll.js` | 4.3k | 15-body active ragdoll physics: bodies, joints, PD drives, stance/balance, hit reaction, knockdown, damping, friction, yaw clamp, dangle, neutral pose, reset. |
| `CoreRagdoll/reaction.js` | 445 | Orchestrator: fixed 120 Hz clock, 30 Hz control, state machine, hit/surface/shove/knockdown/stagger/fracture/reset, events, gore/audio hooks. |
| `HitDetection/index.js` | 4 | Re-exports math, fist, trauma, body. |
| `HitDetection/math.js` | 264 | Impact math (punch, hit load, head drop, body gap) + bruise/zone helpers. |
| `HitDetection/body.js` | 834 | Trauma model: pain, concussion, wear, bruises, cuts, bleed sites, teeth, joints, KO/death. |
| `HitDetection/fist.js` | 217 | Compound fist envelope, contact velocity, held weapon, fist colliders, impulse. |
| `HitDetection/trauma.js` | 155 | Mass/hardness g, rotational load, concussion, KO classification, surface/edge impact. |
| `GoreSystem/index.js` | 162 | `createGoreSystem` facade: `attachRig`, `onHit`, `update`, `reset`, `stats`. |
| `GoreSystem/blood.js` | 614 | Splatter raycast, decal ring (48), burst pool (24), pools (64 nodes / 0.22 m), drops, teeth, bleed sources, knuckle blood. |
| `GoreSystem/facial.js` | 321 | Face masks (bruise/normal), zones, cuts, nosebleed, eyes, morphs, knuckle paint. |
| `GoreSystem/wicking.js` | 241 | 1024x1024 soak masks + wet albedo/roughness shader hook. |
| `GoreSystem/audio.js` | 255 | 4-layer spatial impact audio, 16-source ring. |
| `RigMapping/index.js` | 2 | Re-exports skeletonMap, twistWeights. |
| `RigMapping/skeletonMap.js` | 262 | Default bone names, sockets, body map + validate, 1.78 m normalise, resolver, rig binding. |
| `RigMapping/twistWeights.js` | 81 | 3-ring forearm twist + wrist weight blending. |
| `test/smoke_test.mjs` | 310 | Headless smoke test of all modules (74 checks). |

Not packaged: any game file, `doll.js`/`vr.js`/`character.js`/`hands.js`/`dopamine.js`/
`combat.js`/`audio.js`/`sfx.js`, assets, scenes, meshes, menus, or environments.

## 2. Namespace and reference skeleton

- Facing `-Z`, `+Y` up, `+X` is the character's LEFT. Units: metres, radians, N*s.
- 1.78 m reference height, eye height 1.66 m. Stature scaling `STATURE_MIN = 0.85` to
  `STATURE_MAX = 1.12` multiplies the whole skeleton.
- 15 rigid bodies, 14 articulated joints (the pelvis is the root body with no parent joint).

| Body id | Parent | Joint | PD tmax (N*m) | Torque ratio | Limit summary |
| --- | --- | --- | --- | --- | --- |
| `pelvis` | - | - | 40 | - | root; balance + ground contact |
| `chest` | `pelvis` | `spine` | 80 | 1.000 | swing [0.50, 0.55, 0.80], twist 0.65 |
| `head` | `chest` | `neck` | 16 | 0.200 | swing [0.70, 0.75, 0.90], twist 1.25 |
| `uarmL` | `chest` | `shL` | 34 | 0.425 | swing [2.75, 2.85, 1.05], twist 1.65, clamp 2.85 |
| `farmL` | `uarmL` | `elL` | 30 | 0.375 | hinge [-0.05, 2.90], side 0.07, valgus 0.25 |
| `handL` | `farmL` | `wrL` | 14 | 0.175 | swing [0.60, 1.25, 1.25], twist 0.95 |
| `uarmR` | `chest` | `shR` | 34 | 0.425 | same as shL |
| `farmR` | `uarmR` | `elR` | 30 | 0.375 | same as elL |
| `handR` | `farmR` | `wrR` | 14 | 0.175 | same as wrL |
| `thighL` | `pelvis` | `hipL` | 140 | 1.750 | swing [0.85, 2.05, 0.55], twist 0.85 |
| `shinL` | `thighL` | `knL` | 90 | 1.125 | hinge **[-2.05, -0.04]**, side 0.02 |
| `footL` | `shinL` | `anL` | 60 | 0.750 | pitch [-0.70, 0.36], roll 0.40, yaw 0.45 |
| `thighR` | `pelvis` | `hipR` | 140 | 1.750 | same as hipL |
| `shinR` | `thighR` | `knR` | 90 | 1.125 | same as knL |
| `footR` | `shinR` | `anR` | 60 | 0.750 | same as anL |

`NEUTRAL_POSTURE_RAD`: all joints `0` except `knL = knR = -0.04` rad.

## 3. Bone-mapping slots

`DEFAULT_BONE_MAP` maps each of the 15 body ids to candidate bone names (first match in
the rig wins; namespace prefixes such as `mixamorig:` are stripped automatically). Pass
explicit `THREE.Object3D` refs in `opts.bones` to skip name matching.

| Body slot | Default candidates (in order) |
| --- | --- |
| `pelvis` | `Hips`, `pelvis`, `Root`, `mixamorig:Hips` |
| `chest` | `Spine2`, `Chest`, `chest`, `Spine1`, `mixamorig:Spine2` |
| `head` | `Head`, `head`, `mixamorig:Head` |
| `uarmL` | `LeftUpperArm`, `LeftArm`, `upper_arm.L`, `UpperArm_L`, `mixamorig:LeftArm` |
| `farmL` | `LeftLowerArm`, `LeftForeArm`, `lower_arm.L`, `LowerArm_L`, `mixamorig:LeftForeArm` |
| `handL` | `LeftHand`, `hand.L`, `Hand_L`, `mixamorig:LeftHand` |
| `uarmR` | `RightUpperArm`, `RightArm`, `upper_arm.R`, `UpperArm_R`, `mixamorig:RightArm` |
| `farmR` | `RightLowerArm`, `RightForeArm`, `lower_arm.R`, `LowerArm_R`, `mixamorig:RightForeArm` |
| `handR` | `RightHand`, `hand.R`, `Hand_R`, `mixamorig:RightHand` |
| `thighL` | `LeftUpperLeg`, `LeftUpLeg`, `thigh.L`, `UpperLeg_L`, `mixamorig:LeftUpLeg` |
| `shinL` | `LeftLowerLeg`, `LeftLeg`, `shin.L`, `LowerLeg_L`, `mixamorig:LeftLeg` |
| `footL` | `LeftFoot`, `foot.L`, `Foot_L`, `mixamorig:LeftFoot` |
| `thighR` | `RightUpperLeg`, `RightUpLeg`, `thigh.R`, `UpperLeg_R`, `mixamorig:RightUpLeg` |
| `shinR` | `RightLowerLeg`, `RightLeg`, `shin.R`, `LowerLeg_R`, `mixamorig:RightLeg` |
| `footR` | `RightFoot`, `foot.R`, `Foot_R`, `mixamorig:RightFoot` |

Override example:

```js
const map = createBodyMap({
  bones:   { chest: ['Spine_02'], handR: ['Hand_R'] },
  sockets: { weaponR: { body: 'handR', offset: [0, -0.12, 0] } },
  align:   { handR: { x: 0, y: 0, z: 0, w: 1 } }   // rest-orientation fix per body
});
map.validate();   // { ok: true, problems: [] }
```

### Attachment sockets (`DEFAULT_SOCKETS`)

Offsets are in the body's local frame, 1.78 m reference size, scaled by `doll.stature`
(front is `-Z` on the head/chest/pelvis frames; `+Y` runs up the bone).

| Socket | Body | Offset [x, y, z] | Typical use |
| --- | --- | --- | --- |
| `eyeL` / `eyeR` | `head` | [±0.032, 0.060, -0.078] | eye impact / gaze |
| `nose` | `head` | [0, -0.005, -0.105] | nosebleed origin |
| `mouth` | `head` | [0, -0.052, -0.088] | blood sputter |
| `throat` | `head` | [0, -0.110, -0.030] | choke / bleed |
| `chestFront` | `chest` | [0, 0.00, -0.150] | chest hit / grab |
| `sternum` | `chest` | [0, 0.03, -0.145] | chest hit variant |
| `belly` | `pelvis` | [0, 0.04, -0.115] | gut hit / grab |
| `gripL` / `gripR` | `handL` / `handR` | [0, -0.050, 0] | grab attach |
| `fistL` / `fistR` | `handL` / `handR` | [0, -0.070, 0] | fist strike origin |
| `weaponL` / `weaponR` | `handL` / `handR` | [±0.010, -0.090, 0] | held weapon attach |
| `footL` / `footR` | `footL` / `footR` | [0, -0.035, -0.050] | foot placement |
| `crown` | `head` | [0, 0.110, 0] | top-of-head hits |

Add or replace sockets with `createBodyMap({ sockets: { name: { body, offset, rotation } } })`.
Read a socket in world space each frame with `binding.getSocket('weaponR')` ->
`{ position: {x,y,z}, quaternion: {x,y,z,w} }`.

## 4. Setup steps for a new humanoid mesh

Dependencies (host project): `npm i three @dimforge/rapier3d-compat`. Copy this folder
into the project (or import `FreeBuffCombatCore.single.js` directly).

```js
import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import * as core from './freebuff-combat-core/index.js';
// or: import * as core from './freebuff-combat-core/FreeBuffCombatCore.single.js';

await RAPIER.init();

// 1. HOST owns the physics world and the floor. The package creates NO floor.
const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
world.timestep = core.FIXED_DT;
const groundBody = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, -0.05, 0));
world.createCollider(RAPIER.ColliderDesc.cuboid(30, 0.05, 30).setFriction(0.94).setRestitution(0.01), groundBody);
const floorY = (x, z) => 0;

// 2. Load the new humanoid mesh + armature. Normalise it to the 1.78 m reference.
const gltf = await new GLTFLoader().loadAsync('character.glb');
const root = gltf.scene;
scene.add(root);
const norm = core.normalizeArmature(root, { height: core.REFERENCE_HEIGHT_M, groundFeet: true });

// 3. Map the 15 physics bodies to its bones.
const map = core.createBodyMap({
  // bones: { chest: ['Spine_02'] },   // only if the default names do not match
  // sockets: { weaponR: { body: 'handR', offset: [0, -0.12, 0] } }
});
const bindingPreview = core.resolveBones(root, {}, map);   // inspect which names matched

// 4. Create gore + audio (optional, headless-safe). The host supplies scene, floorY,
//    a raycast(origin, dir, maxDist) -> { point, normal, distance } | null, and cloth
//    surfaces. `head` is any object with morphTargetDictionary / morphTargetInfluences.
const gore = core.createGoreSystem({
  scene,                                   // THREE.Scene for decals/pools (optional)
  floorY, raycast,                         // raycast optional; floorY is the fallback
  head: meshWithMorphTargets,              // optional facial morphs
  surfaces: [{ mesh: shirtMesh, material: shirtMesh.material }], // optional wicking
  surfaceFor: (part, out) => (part === 'chest' ? 0 : null),      // optional mapping
  ctx: audioContext,                       // optional; omitted = headless recording
  audioBuffers: { body: [...], flesh: [...], bone: [...], cloth: [...] }
});

// 5. Create the hit-reaction system. Pass gore/audio to wire events automatically.
const rig = core.createHitReactionSystem(RAPIER, world, {
  floorY,                                  // floor height under the body
  gore, audio: gore.audio,
  // ground: true,                         // ONLY for a test: creates its own floor
  // stature: 1.0, massScale: 1.0, lethal: false, startGuard: 0, settle: 0.28
});
gore.attachRig(rig);

// 6. Bind the physics skeleton to the visual bones.
const binding = core.createRigBinding({ doll: rig.doll, root, map });
// binding.missing -> any body ids with no bone (map them explicitly and re-create)

// 7. Deterministic reset at the spawn point.
rig.reset({ x: 0, z: 0, yaw: 0 });

// 8. Frame loop: one update call drives everything (physics, control, gore, audio).
const clock = new THREE.Clock();
function frame() {
  const dt = Math.min(clock.getDelta(), core.MAX_DELTA_TIME);
  rig.update(dt);                 // 120 Hz fixed physics, 30 Hz control, clamped dt
  binding.sync();                 // physics pose -> visual bones (world -> parent local)
  // twist rings, if the mesh has them: core.applyTwistRings({ rings: [r0, r1, r2], hand }, angle)
  renderer.render(scene, camera);
}
```

### Hooking external hit / grab / reset calls

```js
// Fist or held-weapon hit from the host's tracked hand:
rig.applyHandHit({
  handPose: { p: handPos, q: handQuat },        // world pose of the striking hand
  handVel: handLinVel, handOmega: handAngVel,   // world-space m/s and rad/s
  handSide: 'R',                                // 'L' | 'R' (knuckle blood + smear side)
  part: 'head',                                 // body id or 'head'/'chest'/...
  point: contactWorldPoint,                     // optional; defaults to body centre
  gloved: false, weapon: null                   // optional held weapon { linVel, angVel, r, mass, hardness }
});
// v_contact = v_hand + cross(omega_hand, r_offset), where r_offset = point - handPose.p.
// The surface (knuckle/palm/thumb/underside) is classified from palmNormal vs dir.

// Direct impulse hit:
rig.applyHit({ part: 'chest', point, dir, impulse: 60, surface: 'knuckle' });

// Hard scenery / floor impact on the head or body:
rig.applySurfaceImpact({ part: 'head', speedDrop: 4.2, surface: 'concrete', edge: false });
// surface: 'knuckle' | 'palm' | 'glove' | 'concrete' | 'edge' | 'curb' | 'wood' | 'soft' | ...

// Sustained push (call every fixed step, or pass dt):
rig.shove({ part: 'chest', dir, forceN: 300 });
rig.stagger(0.6, dir);
rig.knockdown(2.0, { cause: 'ko' });

// External grab: hold a body part at a world target; release with an optional throw velocity:
rig.grab('handR', targetWorldPos, { strength: 1 });       // strength 0.1..3, both: true for two hands
rig.release('handR', handThrowVelocity);                 // omit part to release all grips
rig.doll.gripState();                                    // [{ part, target, point, err, forceN, ... }]

// Reset everything (physics, joints, trauma, fractures, blood, audio):
rig.reset({ x: 0, z: 0, yaw: 0 });

// Events (also queued; drainEvents() returns and clears the queue):
rig.on('hit', (e) => {});
rig.on('fracture', (e) => {});
rig.on('knockdown', (e) => {}); rig.on('down', ...); rig.on('recover-start', ...);
rig.on('ready', (e) => {});     rig.on('stagger', ...); rig.on('death', ...);
rig.on('grab', ...); rig.on('release', ...);
const events = rig.drainEvents();
```

## 5. Core APIs

### `createHitReactionSystem(RAPIER, world, opts)` - `CoreRagdoll/reaction.js`
Returns `{ doll, body, clock, world, state, dead, fractures, applyHit, applyHandHit,
applySurfaceImpact, shove, stagger, knockdown, grab, release, fractureJoint, checkFracture,
update, reset, snapshot, on, drainEvents }`.

- `update(dt)` clamps `dt` to `MAX_DELTA_TIME` (0.1 s), accumulates fixed 1/120 s steps
  (max 12 per call), runs the 30 Hz control tick on every 4th physics step, then calls
  `doll.step(1/120)` and `gore.update(dt)` / `audio.update(dt)`.
- `applyHit(hit)` -> `{ part, impulse, appliedImpulse, dir, point, surface, contactVelocity,
  zone, handSide, ko, death, fracture, traumaClass, g, omega, coords: { partLocal, headLocal } }`.
  For the head it adds `traumaClass` from `headTraumaClass` (recoverable KO vs critical
  head trauma). For non-head parts it runs `checkFracture`.
- `applyHandHit(hit)` computes `v_contact`, the fist surface via `classifyFistContact`,
  the impulse via `punchImpulse` (or `heldWeaponContact` when `hit.weapon` is given),
  and returns the hit result plus `rebound` (hand-knockback vector) and `speed`.
- `applySurfaceImpact(info)` runs `surfaceImpact` and applies the result as a hit;
  `edge: true` uses the edge surface class.
- `knockdown(seconds, info)` -> `doll.knockout(seconds)`, state `knocked_down`.
- `stagger(strength, dir, info)` -> sets `hitT`/balance/step target, state `stagger`.
- `grab(part, target, info)` -> `doll.grip(...)` (hold a body part at a world point;
  `info`: `{ strength, both, local, vel }`), emits `grab`. `release(part, vel)` ->
  `doll.releaseGrip(part, vel)` (optional throw velocity), emits `release`. `reset`
  releases all grips.
- `reset(info)` -> zero velocities on all 15 bodies, `doll.neutralPose(x, z, yaw, floorY)`,
  clears `ctl.motor/limit/free/dangle`, `body.reset()`, fractures, clocks, event queue,
  `gore.reset()`, `audio.reset()`, state `idle`. Second argument default `settle: 0.28 s`
  holds the neutral pose with velocities zeroed while the PD drives come back.
- `snapshot()` -> `{ state, dead, phase, body, fractures, clock, neutralPosture, doll }`.

### `CoreRagdoll/constants.js`
`REFERENCE_HEIGHT_M` 1.78; `FIXED_DT` 1/120; `CONTROL_HZ` 30; `CONTROL_DT` 1/30;
`MAX_DELTA_TIME` 0.1; `MAX_SUBSTEPS` 12; `PHYSICS_SUBSTEPS_PER_CONTROL` 4;
`KNOCKDOWN_UPRIGHT_RECOVER_GAIN` 0.0; `PASSIVE_COMPLIANCE` 0.03; `DOWNED_ANGULAR_DRAG`
4.5; `BASE_LINEAR_DRAG` 0.2; `BASE_ANGULAR_DRAG` 1.2; `GROUND_FRICTION` 0.92;
`FOOT_FRICTION` 0.95; `SHOVE_YAW_RATE_MAX` 2.5; `KNOCKDOWN_YAW_RATE_MAX` 1.5;
`JOINT_HIERARCHY` (15); `JOINT_ANCHORS` (14); `JOINT_LIMITS` (14); `NEUTRAL_POSTURE_RAD`
(14); `PD_GAINS` (15); `PD_TORQUE_RATIOS` (14); `FRACTURE`; `STATURE_MIN` 0.85;
`STATURE_MAX` 1.12; `RIG_EYE_HEIGHT` 1.66.

### `createActiveRagdoll(RAPIER, world, cfg)` - `CoreRagdoll/ragdoll.js`
The physics engine behind the reaction system. `cfg`: `{ floorY, ground: false, stature,
massScale, rand, passiveCompliance, groundFriction, angularDrag, linearDrag, yaw rates,
startGuard, settle, ... }`. API includes `doll.step(dt)`, `doll.hitAt(part, dir, j,
point, extra)`, `doll.shove(part, dir, forceN, dt, point)`, `doll.knockout(seconds)`,
`doll.kill()`, `doll.neutralPose(x, z, yaw, floorY)`, `doll.reset()`, `doll.state()`,
`doll.bodies` (Map of 15 bodies `{ rb, ... }`), `doll.list` (array), `doll.ctl`
(`motor`, `limit`, `free`, `dangle`, `handTarget`, ...), `doll.S` (state: `phase`
`stance|falling|limp|recover`, `hitT`, `downT`, `settle`, `balance`, ...).
`RIG` metadata (15 body specs, 14 joints) is exported for rig mapping.

### `HitDetection`
- `createBodyModel(opts)` -> `{ B, hit, update, hurtJoint, reset, state, ... }`.
  `B`: `pain`, `conc`, `wear`, `faceBlood`, `bruises[]`, `sites[]` (bleed sources
  `{ part, local, rate }`), `teeth`, `joints` (`{ elL: { state } }`), `state`
  (`ok|ko|dead`), `koT`, `downT`, `boxing`, `lethal`.
- `headZone(local)` -> `'nose' | 'eyeL' | 'eyeR' | 'mouth' | 'brow' | 'cheek' | 'jaw' | 'temple' | 'face' | ...`
- `SURFACE`, `CONTACT_MS` (surface hardness and contact duration table, incl. `edge`, `curb`).
- Fist: `FIST_ENVELOPE`, `FIST_MASS` (2.2 kg, gloved 3.0), `WEAPON_HARDNESS` (2.8),
  `fistParts({ side, gloved })` (9 parts), `contactVelocity(handVel, handOmega, rOffset)`,
  `heldWeaponContact(...)` (adds weapon linear/angular contribution), `fistEnvelopeWorld`,
  `fistGapAt(point, pose)` -> `{ gap, part, role }`, `createFistColliders(RAPIER, rb, opts)`,
  `classifyFistContact({ closed, dir, palmNormal })`, `punchImpulse({ speed, gloved, open,
  scale, weapon, cap })`.
- Trauma: `massHardnessG({ j, targetMass, surface, hardness, contactMs })`,
  `rotationalLoad(j, isHead)`, `concussionAdd(...)`, `concussiveKO(...)`,
  `headTraumaClass({ g, omega, hardness, boxing, conc, wear, lethal })` ->
  `{ recoverableKO, criticalHeadTrauma, fatal, koNow, koSeconds, ... }`,
  `surfaceFromCollider({ shape, half, arena })`, `surfaceImpact({ part, speedDrop, surface,
  edge, hardness, boxing, conc, wear, lethal })`, `limbKind(part)`.
- Math: `classifyStaticSurface`, `headImpact`, `headOnScenery`, `coreTwist`, `punchCommit`,
  `PUNCH_MAX`, `punchScale`, `hitLoad`, `bodyGapAt`, `handHitSpeed`, `bruiseTint`,
  `bruiseGain`, `bruiseFade`, `bodyZone`, `BODY_ZONE_K`, `liverDelay`.

### `GoreSystem`
`createGoreSystem(opts)` -> `{ blood, facial, wicking, audio, attachRig, onHit, update,
reset, stats }`. `opts`: `{ scene, floorY, raycast, ctx, destination, audioBuffers,
surfaces, mapPoint, head, rand, blood, facial, wicking, audio, surfaceFor }`.

- `gore.onHit(out, bodyEvent, B)` (called by `rig.applyHit` automatically): facial hit
  (bruise/normal masks, cuts, nosebleed splatter, eye droplets, morphs), heavy body
  splatter / teeth, persistent knuckle blood + smear on the striking hand, cloth soak,
  4-layer impact audio.
- `gore.update(dt)`: blood droplets/pools/decals, facial mask evolution, wicking spread,
  audio voice cleanup, and continuous bleed sites from `B.sites` -> world-anchored pools
  (stale `site:i` sources removed).

- `createBloodSystem(opts)` -> `BLOOD_LIMITS` `{ MAX_DECALS: 48, MAX_SPRAY_BURSTS: 24,
  MAX_POOL_NODES: 64, REANCHOR_DIST: 0.22, MAX_DROPS: 220, MAX_TEETH: 12,
  MAX_BLEED_SOURCES: 32, POOL_MAX_RADIUS: 0.5 }`; methods `splatter({ origin, dir, amount })`,
  `splash(x, y, z, r)`, `pool(...)`, `streak(...)`, `drip(...)`, `spurt(x, y, z, dir, n)`,
  `burst(origin, dir, opts)`, `teeth(x, y, z, dir, n)`, `smear(handSide, point, dir, size)`,
  `setBleedSource(id, { pos, rate, dir })`, `removeBleedSource(id)`, `update(dt)`,
  `clear()`, `reset()`, decal ring, burst ring, `poolGroup` (children of the scene-level
  root; never parented to a bone), `knuckleBlood`, `stats()`, `decalCount()`,
  `burstCount()`, `poolNodeCount()`, `poolRadius()`.
- `createFacialTrauma(opts)` -> `{ hit(info), paintKnuckle(side, point, dir, amount),
  setMorph(name, value), sampleMask(u, v), update(dt), reset(), knuckles(), state,
  faceUV, FACE_POINTS, DEFAULT_MORPH_SLOTS, textures }`; masks 512x512, `hit(info)` accepts
  `{ part, headLocal, local, g, omega, surface, boxing, zone }` and returns
  `{ zone, cut, nosebleed, bruise, swell, points, ... }`.
  Morph slot names default to `eyeBlink_L/R`, `cheekSwell_L/R`, `noseSwell`, `mouthFrown`,
  `browDown_L/R` (pass `morphTargets` to rename). Can be driven through a real mesh or
  `applyMorph(name, value)`.
- `createBloodWicking(opts)` -> `{ size: 1024, SOAK_MASK_SIZE, surfaces, maskOf(i),
  projectToUV(i, point), paint(i, point, radius), update(dt), reset(), sampleMask(i, u, v),
  wetAlbedo(i, u, v, baseColor), wetRoughness(i, u, v, dryRoughness?), stats(), ... }`;
  attaches to each surface material via `onBeforeCompile` (injects `uSoakMap`, `uWetColor`,
  `uWetRoughness`, `uSoakDarken` into map/roughness shaders). Opened surface maps accept
  `{ mesh, material, mapPoint, size }`.
- `createImpactAudio(opts)` -> 16 voices x 4 layers; `playImpact(hit, bodyEvent)`,
  `play(spec)`, `setListener(pos, forward, up)`, `update(dt)`, `reset()`, `stats()`,
  `layerGainsFor(...)`, `spatialFor(...)`. `IMPACT_AUDIO_LIMITS = { SOURCES: 16, LAYERS: 4 }`,
  `AUDIO_LAYERS = ['body','flesh','bone','cloth']`.

### `RigMapping`
`createBodyMap(overrides)` -> map `{ height, bodyIds (15), jointIds (14), bones, sockets,
align, jointLimits, jointAnchors, neutralPostureRad, pdTorqueRatios, rig, validate() }`.
`normalizeArmature(root, { height = 1.78, groundFeet })` -> scale factor uniform scale to
1.78 m `{ scale, measuredHeight, targetHeight, footY, normalized }`.
`resolveBones(root, explicit, map)`; `createRigBinding({ doll, root, bones, map, mapOverrides })`
-> `{ map, bones (resolved writable), missing, sync(), syncRaw(), getSocket(name),
listSockets(), applyNeutralPosture(info), bodyWorld(id) }`.
Twist: `TWIST_RING_COUNT = 3`, `DEFAULT_RING_FRACTIONS = [0.25, 0.35, 0.40]`,
`DEFAULT_WRIST_TWIST_SHARE = 0.15`, `ringWeights(t)`, `distributeTwist(angleRad, opts)`
-> `{ rings[3], hand, weights[3], total }`, `wristBlendWeights(bendRad, t, opts)` ->
`{ forearm, hand, bendK, t }`, `applyTwistRings({ rings, hand }, angleRad, opts)`.

## 6. Tuning knobs

| Constant | Default | Effect |
| --- | --- | --- |
| `FIXED_DT` / `CONTROL_HZ` | 1/120 / 30 | Physics cadence and control decoupling (4 physics steps per control tick). |
| `MAX_DELTA_TIME` / `MAX_SUBSTEPS` | 0.1 s / 12 | Frame clamp and substep cap. |
| `KNOCKDOWN_UPRIGHT_RECOVER_GAIN` | 0.0 | No pelvis-righting torque while knocked down. |
| `PASSIVE_COMPLIANCE` | 0.03 | Limp/knocked-out joint stiffness = 3% of PD gains. |
| `DOWNED_ANGULAR_DRAG` | 4.5 | Angular damping on every body while falling/down. |
| `GROUND_FRICTION` / `FOOT_FRICTION` | 0.92 / 0.95 | Downed ground friction band. |
| `SHOVE_YAW_RATE_MAX` / `KNOCKDOWN_YAW_RATE_MAX` | 2.5 / 1.5 rad/s | Pelvis yaw-rate clamps. |
| `PD_TORQUE_RATIOS` / `PD_GAINS` | chest = 1.0 | Scale one master torque for a new rig. |
| `FRACTURE.armImpulse/legImpulse` | 40 / 70 N*s | Bone-snap impulse thresholds. |
| `FRACTURE.armVelocity/legVelocity` | 7.0 / 9.5 m/s | Bone-snap contact velocity thresholds. |
| `FRACTURE.dangleCompliance` | 0.04 | Fractured limb passive compliance (0.04x). |
| `FRACTURE.fractureAngulationRad` | 0.55 rad | Permitted permanent angulation of a broken limb. |
| `opts.settle` in `reset` | 0.28 s | Neutral-pose hold before PD drives move the joints. |
| `opts.lethal` | false | Critical head trauma = long recoverable KO unless true. |

## 7. Provenance and verification notes

- Ported from Free Buff game physics with the same math and constants: the ragdoll body
  (from `doll.js`), the trauma model (from `body.js`), impact math (from `impact.js`),
  and the hard-coded knockdown profile values, now exposed as named constants.
- Rewritten/added to meet this package spec: `constants.js`, `reaction.js`, `fist.js`,
  `trauma.js`, `blood.js`, `facial.js`, `wicking.js`, `audio.js`, `GoreSystem/index.js`,
  `skeletonMap.js`, `twistWeights.js`, docs and smoke test.
- The game's FIST_MASS (2.2 kg bare, 3.0 kg gloved) and surface/contact tables were kept
  so impulses and g thresholds stay on the original scale.
- Removed from the ragdoll: game-only phone/eating/friendly pose routines. Removed from
  the package: all imports of game files and all environment/floor creation (floor is
  host-owned; `ground: true` is opt-in for tests only).
- Verified: `node test/smoke_test.mjs` -> 74/74 PASS (headless, real Rapier + three).
  Not verified: live rendering in a browser/headset, real `AudioContext` output with
  buffers, a real skinned character mesh (test uses a synthetic THREE bone tree), and
  native VR hand tracking.
