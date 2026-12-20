/* =====================================================================================
 * FreeBuffCombatCore.single.js  --  ONE-FILE SOURCE OF THE FREEBUFF COMBAT CORE
 * =====================================================================================
 * WHAT THIS IS
 *   A self-contained extraction of Free Buff's core hit reaction, gore, skeleton rig and
 *   active-ragdoll systems. It exposes the same API as `index.js` (which re-exports the
 *   four modular folders CoreRagdoll/, HitDetection/, GoreSystem/, RigMapping/).
 *   Everything below the documentation banner is the bundled source of those folders:
 *     CoreRagdoll/  constants.js, ragdoll.js (15-body active ragdoll), reaction.js
 *     HitDetection/ math.js, fist.js, trauma.js, body.js
 *     GoreSystem/   blood.js, facial.js, wicking.js, audio.js, index.js (facade)
 *     RigMapping/   skeletonMap.js, twistWeights.js
 *   Peer deps (NOT bundled): `three` (GoreSystem + RigMapping only) and
 *   `@dimforge/rapier3d-compat` (passed into the factories by the host, never imported here).
 *   The host project owns the world, floor, character mesh/armature, input and rendering.
 *
 * WHAT IS NOT INCLUDED (by design)
 *   No environments, levels, walls/doors, floor colliders, lighting, skybox or test scenes;
 *   no character/prop meshes, weapons, NPC AI, spawning, LOD directors or crowd assets;
 *   no VR rig, menus, locomotion, turning, pause/debug managers. Only the clean
 *   hit / grab / release / shove / knockdown / reset interface in createHitReactionSystem.
 *
 * REFERENCE SKELETON (1.78 m human, facing -Z, +Y up, +X = character LEFT)
 *   15 rigid bodies / 14 articulated joints:
 *     pelvis(root) - spine - chest - neck - head
 *     chest - shL - uarmL - elL - farmL - wrL - handL      (mirror R)
 *     pelvis - hipL - thighL - knL - shinL - anL - footL   (mirror R)
 *   Joint limits (rad): knee hinge [-2.05, -0.04] posterior; elbow hinge [-0.05, 2.90]
 *   (valgus 0.25, side 0.07); shoulder swing cone [2.75, 2.85, 1.05], twist 1.65, clamp 2.85;
 *   hip [0.85, 2.05, 0.55] twist 0.85; wrist [0.60, 1.25, 1.25] twist 0.95; ankle pitch
 *   [-0.70, 0.36]; spine [0.50,0.55,0.80]/0.65; neck [0.70,0.75,0.90]/1.25.
 *   NEUTRAL_POSTURE_RAD: knees -0.04, all other 13 joints 0.
 *   PD_TORQUE_RATIOS (tmax / chest 80 N*m): spine 1.0, neck 0.2, sh 0.425, el 0.375,
 *   wr 0.175, hip 1.75, kn 1.125, an 0.75. PD_GAINS holds kp/kd/tmax per body.
 *
 * KEY CONSTANTS (CoreRagdoll/constants.js)
 *   FIXED_DT = 1/120, CONTROL_HZ = 30, CONTROL_DT = 1/30, MAX_DELTA_TIME = 0.1,
 *   MAX_SUBSTEPS = 12; KNOCKDOWN_UPRIGHT_RECOVER_GAIN = 0.0; PASSIVE_COMPLIANCE = 0.03;
 *   DOWNED_ANGULAR_DRAG = 4.5; GROUND_FRICTION = 0.92; FOOT_FRICTION = 0.95;
 *   SHOVE_YAW_RATE_MAX = 2.5; KNOCKDOWN_YAW_RATE_MAX = 1.5; FRACTURE: armImpulse 40,
 *   legImpulse 70, armVelocity 7.0, legVelocity 9.5, armTorque 140, legTorque 180,
 *   dangleCompliance 0.04, fractureAngulationRad 0.55, breakLimitGive 0.8.
 *   BLOOD_LIMITS: MAX_DECALS 48, MAX_SPRAY_BURSTS 24, MAX_POOL_NODES 64, REANCHOR_DIST 0.22,
 *   MAX_DROPS 220, MAX_TEETH 12, MAX_BLEED_SOURCES 32, POOL_MAX_RADIUS 0.5.
 *   SOAK_MASK_SIZE 1024 (wicking); FACIAL_MASK_SIZE 512; IMPACT_AUDIO_LIMITS {SOURCES:16,
 *   LAYERS:4}; AUDIO_LAYERS ['body','flesh','bone','cloth']; FIST_MASS 2.2 (gloved 3.0);
 *   WEAPON_HARDNESS 2.8.
 *
 * PUBLIC API (import * as core from this file)
 *   CoreRagdoll: createHitReactionSystem(RAPIER, world, opts), createActiveRagdoll /
 *     createDoll(RAPIER, world, cfg), RIG, plus all constants above.
 *     rig = createHitReactionSystem(RAPIER, world, { floorY, gore, audio, ground:false,
 *       lethal:false, rand, stature, massScale, startGuard, settle })
 *     rig.update(dt)                 -> clamp dt, fixed 120 Hz steps (max 12), 30 Hz control,
 *                                       rig.doll.step(1/120), gore.update, audio.update
 *     rig.applyHit(hit)              -> { part, impulse, appliedImpulse, dir, point, surface,
 *                                       contactVelocity, zone, handSide, ko, death, fracture,
 *                                       traumaClass, g, omega, coords:{partLocal,headLocal} }
 *     rig.applyHandHit(hit)          -> v_contact = v_hand + cross(omega_hand, r_offset);
 *                                       hit: { handPose:{p,q}, handVel, handOmega, handSide,
 *                                       part, point, gloved, weapon, closed, scale } -> +rebound
 *     rig.applySurfaceImpact(info)   -> { part, speedDrop, surface, edge } -> recoverable KO
 *                                       vs critical head trauma (surfaceImpact/headTraumaClass)
 *     rig.shove({part,dir,forceN}), rig.stagger(strength,dir), rig.knockdown(seconds,info),
 *     rig.grab(part, worldTarget, {strength,both}), rig.release(part, throwVel),
 *     rig.fractureJoint(joint, info), rig.checkFracture(part, {impulse,velocity,torque}),
 *     rig.reset({x,z,yaw,floorY})    -> zero 15 body velocities, neutral pose (NEUTRAL_POSTURE_RAD)
 *                                       before PD re-enable, settle 0.28 s, clear ctl.motor/limit/
 *                                       free/dangle, body.reset(), fractures, delete grips, gore/audio
 *     rig.on(type, fn), rig.drainEvents(), rig.snapshot()
 *     Events: hit, fracture, knockdown, down, recover-start, ready, stagger, death,
 *             surface-impact, grab, release, grip-release, plus body events.
 *   HitDetection: createBodyModel, headZone, SURFACE, CONTACT_MS, FIST_ENVELOPE, fistParts,
 *     contactVelocity, heldWeaponContact, fistEnvelopeWorld, fistGapAt, createFistColliders,
 *     classifyFistContact, punchImpulse, massHardnessG, rotationalLoad, concussionAdd,
 *     concussiveKO, headTraumaClass, surfaceFromCollider, surfaceImpact, limbKind + math.
 *   GoreSystem: createGoreSystem({scene, floorY, raycast, ctx, surfaces, head, surfaceFor}) ->
 *     { blood, facial, wicking, audio, attachRig(rig), onHit(out, bodyEvent, B), update(dt),
 *       reset(), stats() }; createBloodSystem, createFacialTrauma, createBloodWicking,
 *     createImpactAudio, BLOOD_LIMITS, SOAK_MASK_SIZE, FACE_POINTS, faceUV, AUDIO_LAYERS.
 *   RigMapping: DEFAULT_BONE_MAP, BODY_IDS, DEFAULT_SOCKETS, createBodyMap, normalizeArmature,
 *     resolveBones, createRigBinding, TWIST_RING_COUNT, ringWeights, distributeTwist,
 *     wristBlendWeights, applyTwistRings.
 *
 * BONE SLOTS (DEFAULT_BONE_MAP; pass createBodyMap({bones, sockets, align}) to override)
 *   pelvis: Hips|pelvis|Root            chest: Spine2|Chest|Spine1     head: Head
 *   uarmL: LeftUpperArm|LeftArm|upper_arm.L    farmL: LeftLowerArm|LeftForeArm   handL: LeftHand
 *   uarmR: RightUpperArm|RightArm|upper_arm.R  farmR: RightLowerArm|RightForeArm handR: RightHand
 *   thighL: LeftUpperLeg|LeftUpLeg|thigh.L     shinL: LeftLowerLeg|LeftLeg       footL: LeftFoot
 *   thighR: RightUpperLeg|RightUpLeg|thigh.R   shinR: RightLowerLeg|RightLeg     footR: RightFoot
 *   (mixamorig: prefixed variants are also matched; explicit Object3D refs accepted in opts.bones)
 *   SOCKETS (body, offset [x,y,z], local to body, 1.78 m, scaled by stature):
 *     eyeL/R (head, +-0.032,0.060,-0.078), nose (head, 0,-0.005,-0.105), mouth (head,
 *     0,-0.052,-0.088), throat (head, 0,-0.110,-0.030), chestFront (chest, 0,0,-0.150),
 *     sternum (chest, 0,0.03,-0.145), belly (pelvis, 0,0.04,-0.115), gripL/R (handL/R,
 *     0,-0.050,0), fistL/R (handL/R, 0,-0.070,0), weaponL/R (handL/R, +-0.010,-0.090,0),
 *     footL/R (footL/R, 0,-0.035,-0.050), crown (head, 0,0.110,0).
 *
 * SETUP ON A NEW HUMANOID MESH
 *   1. npm i three @dimforge/rapier3d-compat; await RAPIER.init().
 *   2. Host creates RAPIER.World and its own ground collider, floorY(x,z) => height.
 *   3. Load mesh/armature; core.normalizeArmature(root, { height: 1.78, groundFeet: true }).
 *   4. map = core.createBodyMap({ bones?, sockets?, align? }); map.validate().
 *   5. gore = core.createGoreSystem({ scene, floorY, raycast, head, surfaces, ctx,
 *        audioBuffers, surfaceFor });  (all optional; headless-safe)
 *   6. rig = core.createHitReactionSystem(RAPIER, world, { floorY, gore, audio: gore.audio });
 *      gore.attachRig(rig).
 *   7. binding = core.createRigBinding({ doll: rig.doll, root, map });  // check binding.missing
 *   8. rig.reset({ x: 0, z: 0, yaw: 0 });
 *   9. Each frame: const dt = min(frameDt, MAX_DELTA_TIME); rig.update(dt); binding.sync();
 *      sockets: binding.getSocket('weaponR') -> { position, quaternion }.
 *
 * BEHAVIOUR GUARANTEES (tested by test/smoke_test.mjs, 74 checks, all pass headless)
 *   - 15 bodies, 14 joints, 120 Hz physics / 30 Hz control decoupling, clamped dt.
 *   - Knockdown is a pure ragdoll: upright gain 0, passive 0.03x, angularDrag 4.5, friction
 *     0.92/0.95, yaw clamps; recovers and stands after the KO timer.
 *   - Fracture on arm/leg impulse, velocity or torque thresholds: joint range freed,
 *     limb drive disabled to 0.04x dangle compliance, fracture angulation 0.55 rad,
 *     body joint state 'broken'; emits 'fracture'.
 *   - Reset is deterministic: zero velocities on all 15 bodies, NEUTRAL_POSTURE_RAD,
 *     clears fractures/limits/free limbs/grips/trauma/blood/facial/knuckle/audio.
 *   - Fist envelope: 4 knuckle balls + knuckle ridge + thumb ridge + palm + underside + heel;
 *     contact velocity includes rotational term; held weapon adds weapon momentum.
 *   - Trauma: mass/hardness g scaling, concussive KO thresholds, recoverable KO vs critical
 *     head trauma; concrete/edge surface impact classes.
 *   - Blood: 48 decals max, 24 spray bursts max, 64 world-anchored pool nodes re-anchored
 *     every 0.22 m (never parented to bones), directional raycast splatter.
 *   - Facial masks + morph slots, nosebleed, eye reaction, persistent knuckle blood.
 *   - 1024x1024 soak masks with wet albedo/roughness shader hook; 4-layer, 16-voice spatial audio.
 *   - 3-ring forearm twist + wrist weight blending; no hardcoded character meshes.
 *
 * INTEGRATING AI: start at createHitReactionSystem (CoreRagdoll/reaction.js) and
 * createGoreSystem (GoreSystem/index.js); the host needs only RAPIER, THREE, a world,
 * a floor height function, and a humanoid armature mapped via RigMapping/skeletonMap.js.
 * Full docs: README.md and INTEGRATION.md in freebuff-combat-core/.
 * ===================================================================================== */
// CoreRagdoll/constants.js
var REFERENCE_HEIGHT_M = 1.78;
var FIXED_DT = 1 / 120;
var CONTROL_HZ = 30;
var CONTROL_DT = 1 / CONTROL_HZ;
var MAX_DELTA_TIME = 0.1;
var MAX_SUBSTEPS = 12;
var PHYSICS_SUBSTEPS_PER_CONTROL = 4;
var KNOCKDOWN_UPRIGHT_RECOVER_GAIN = 0;
var PASSIVE_COMPLIANCE = 0.03;
var DOWNED_ANGULAR_DRAG = 4.5;
var BASE_LINEAR_DRAG = 0.2;
var BASE_ANGULAR_DRAG = 1.2;
var GROUND_FRICTION = 0.92;
var FOOT_FRICTION = 0.95;
var SHOVE_YAW_RATE_MAX = 2.5;
var KNOCKDOWN_YAW_RATE_MAX = 1.5;
var JOINT_HIERARCHY = [
  { id: "pelvis", parent: null, joint: null },
  { id: "chest", parent: "pelvis", joint: "spine" },
  { id: "head", parent: "chest", joint: "neck" },
  { id: "uarmL", parent: "chest", joint: "shL" },
  { id: "farmL", parent: "uarmL", joint: "elL" },
  { id: "handL", parent: "farmL", joint: "wrL" },
  { id: "uarmR", parent: "chest", joint: "shR" },
  { id: "farmR", parent: "uarmR", joint: "elR" },
  { id: "handR", parent: "farmR", joint: "wrR" },
  { id: "thighL", parent: "pelvis", joint: "hipL" },
  { id: "shinL", parent: "thighL", joint: "knL" },
  { id: "footL", parent: "shinL", joint: "anL" },
  { id: "thighR", parent: "pelvis", joint: "hipR" },
  { id: "shinR", parent: "thighR", joint: "knR" },
  { id: "footR", parent: "shinR", joint: "anR" }
];
var JOINT_ANCHORS = {
  spine: [0, 1.1, 0],
  neck: [0, 1.47, 0],
  shL: [0.19, 1.44, 0],
  shR: [-0.19, 1.44, 0],
  elL: [0.195, 1.16, 0],
  elR: [-0.195, 1.16, 0],
  wrL: [0.195, 0.89, 0],
  wrR: [-0.195, 0.89, 0],
  hipL: [0.1, 0.92, 0],
  hipR: [-0.1, 0.92, 0],
  knL: [0.1, 0.48, 0],
  knR: [-0.1, 0.48, 0],
  anL: [0.1, 0.07, 0],
  anR: [-0.1, 0.07, 0]
};
var JOINT_LIMITS = {
  spine: { type: "swing-twist", swing: [0.5, 0.55, 0.8], twist: 0.65 },
  neck: { type: "swing-twist", swing: [0.7, 0.75, 0.9], twist: 1.25 },
  shL: { type: "swing-twist", swing: [2.75, 2.85, 1.05], twist: 1.65, clamp: 2.85 },
  shR: { type: "swing-twist", swing: [2.75, 2.85, 1.05], twist: 1.65, clamp: 2.85 },
  wrL: { type: "swing-twist", swing: [0.6, 1.25, 1.25], twist: 0.95 },
  wrR: { type: "swing-twist", swing: [0.6, 1.25, 1.25], twist: 0.95 },
  hipL: { type: "swing-twist", swing: [0.85, 2.05, 0.55], twist: 0.85 },
  hipR: { type: "swing-twist", swing: [0.85, 2.05, 0.55], twist: 0.85 },
  elL: { type: "hinge", min: -0.05, max: 2.9, side: 0.07, valgus: 0.25, clamp: [-0.05, 2.9] },
  elR: { type: "hinge", min: -0.05, max: 2.9, side: 0.07, valgus: 0.25, clamp: [-0.05, 2.9] },
  knL: { type: "hinge", min: -2.05, max: -0.04, side: 0.02, posterior: [-2.05, -0.04] },
  knR: { type: "hinge", min: -2.05, max: -0.04, side: 0.02, posterior: [-2.05, -0.04] },
  anL: {
    type: "ankle",
    pitch: [-0.7, 0.36],
    roll: 0.4,
    yaw: 0.45,
    swing: [0.45, 0.45, 0.8],
    twist: 0.65
  },
  anR: {
    type: "ankle",
    pitch: [-0.7, 0.36],
    roll: 0.4,
    yaw: 0.45,
    swing: [0.45, 0.45, 0.8],
    twist: 0.65
  }
};
var NEUTRAL_POSTURE_RAD = {
  spine: 0,
  neck: 0,
  shL: 0,
  shR: 0,
  elL: 0,
  elR: 0,
  wrL: 0,
  wrR: 0,
  hipL: 0,
  hipR: 0,
  knL: -0.04,
  knR: -0.04,
  anL: 0,
  anR: 0
};
var PD_GAINS = {
  pelvis: { kp: 80, kd: 3, tmax: 40 },
  chest: { kp: 110, kd: 22, tmax: 80 },
  head: { kp: 70, kd: 4, tmax: 16 },
  uarmL: { kp: 120, kd: 4, tmax: 34 },
  uarmR: { kp: 120, kd: 4, tmax: 34 },
  farmL: { kp: 130, kd: 3, tmax: 30 },
  farmR: { kp: 130, kd: 3, tmax: 30 },
  handL: { kp: 90, kd: 2, tmax: 14 },
  handR: { kp: 90, kd: 2, tmax: 14 },
  thighL: { kp: 300, kd: 15, tmax: 140 },
  thighR: { kp: 300, kd: 15, tmax: 140 },
  shinL: { kp: 200, kd: 7.5, tmax: 90 },
  shinR: { kp: 200, kd: 7.5, tmax: 90 },
  footL: { kp: 60, kd: 2, tmax: 60 },
  footR: { kp: 60, kd: 2, tmax: 60 }
};
var PD_TORQUE_RATIOS = {
  spine: 1,
  neck: 0.2,
  shL: 0.425,
  shR: 0.425,
  elL: 0.375,
  elR: 0.375,
  wrL: 0.175,
  wrR: 0.175,
  hipL: 1.75,
  hipR: 1.75,
  knL: 1.125,
  knR: 1.125,
  anL: 0.75,
  anR: 0.75
};
var FRACTURE = {
  armImpulse: 40,
  // N*s through an arm joint
  legImpulse: 70,
  // N*s through a leg joint
  armVelocity: 7,
  // m/s contact velocity at an arm
  legVelocity: 9.5,
  // m/s contact velocity at a leg
  armTorque: 140,
  // N*m lever load at elbow/wrist
  legTorque: 180,
  // N*m lever load at hip/knee
  dangleCompliance: 0.04,
  // 0.04x passive compliance for a fractured limb
  fractureAngulationRad: 0.55,
  // permitted permanent angulation of the broken limb
  breakLimitGive: 0.8,
  // extra hinge/cone range (rad) freed at the break
  partToJoint: {
    uarmL: "shL",
    uarmR: "shR",
    farmL: "elL",
    farmR: "elR",
    handL: "wrL",
    handR: "wrR",
    thighL: "hipL",
    thighR: "hipR",
    shinL: "knL",
    shinR: "knR",
    footL: "anL",
    footR: "anR"
  },
  // bodies driven by each joint (the joint's child and everything under it)
  jointToBodies: {
    shL: ["uarmL", "farmL", "handL"],
    shR: ["uarmR", "farmR", "handR"],
    elL: ["farmL", "handL"],
    elR: ["farmR", "handR"],
    wrL: ["handL"],
    wrR: ["handR"],
    hipL: ["thighL", "shinL", "footL"],
    hipR: ["thighR", "shinR", "footR"],
    knL: ["shinL", "footL"],
    knR: ["shinR", "footR"],
    anL: ["footL"],
    anR: ["footR"]
  }
};
var STATURE_MIN = 0.85;
var STATURE_MAX = 1.12;
var RIG_EYE_HEIGHT = 1.66;

// HitDetection/math.js
var clamp = (v, a, b) => v < a ? a : v > b ? b : v;
function classifyStaticSurface(o = {}) {
  const floorY = o.floorY == null ? 0 : o.floorY;
  const y = o.y == null ? floorY : o.y;
  if (y <= floorY + 0.25) return null;
  const shape = o.shape || "other";
  if (shape === "cylinder" || shape === "ball" || shape === "capsule") return "metal";
  if (shape === "cuboid") {
    const h = o.half;
    if (!h) return "concrete";
    const thin = Math.min(h.x, h.y, h.z);
    const big = Math.max(h.x, h.y, h.z);
    if (thin <= 0.06) return o.arena === "ring" ? "metal" : "wood";
    if (big >= 1.5) return "concrete";
    return "wood";
  }
  return "concrete";
}
var HEAD_DROP = 3;
function headImpact(o = {}) {
  if (o.fistHit) return null;
  if (o.nearFloor) return null;
  const prev = o.prevSpeed == null ? 0 : o.prevSpeed;
  const now = o.speed == null ? 0 : o.speed;
  const drop = prev - now;
  if (!(drop > HEAD_DROP)) return null;
  return { drop: +drop.toFixed(2), j: 5 * drop * 0.9 };
}
function headOnScenery(o = {}) {
  const surf = classifyStaticSurface(o.collider || {});
  if (!surf) return null;
  const hit = headImpact({
    prevSpeed: o.prevSpeed,
    speed: o.speed,
    fistHit: o.fistHit,
    nearFloor: o.nearFloor
  });
  if (!hit) return null;
  return { surf, j: hit.j, drop: hit.drop };
}
function coreTwist(o = {}) {
  const yr = o.yawRate || 0;
  if (Math.abs(yr) < 1e-3) return 0;
  const hx = o.head && o.head.x || 0, hz = o.head && o.head.z || 0;
  const fx = o.fist && o.fist.x || 0, fz = o.fist && o.fist.z || 0;
  const rx = fx - hx, rz = fz - hz;
  const r = Math.hypot(rx, rz);
  if (r < 0.05) return 0;
  const d = o.dir || { x: 0, y: 0, z: 0 };
  const dl = Math.hypot(d.x, d.z);
  if (dl < 1e-4) return 0;
  const s = yr > 0 ? 1 : -1;
  const tx = s * (rz / r), tz = s * (-rx / r);
  const along = (tx * d.x + tz * d.z) / dl;
  return clamp(along, 0, 1) * Math.min(1, Math.abs(yr) / 4);
}
function punchCommit(hist) {
  const a = hist && hist.length ? hist : [0];
  let mx = 0;
  for (const v of a) mx = Math.max(mx, v || 0);
  const now = a[a.length - 1] || 0;
  return mx > 1e-4 ? clamp(now / mx, 0, 1) : 0;
}
var PUNCH_MAX = 1.47;
function punchScale(o = {}) {
  const twist = clamp(o.twist || 0, 0, 1);
  const commit = clamp(o.commit == null ? 1 : o.commit, 0, 1);
  return Math.min(PUNCH_MAX, (1 + 0.35 * twist) * (0.75 + 0.35 * commit));
}
function hitLoad(o = {}) {
  const j = Math.max(0, o.j || 0);
  const force = clamp(j / 95, 0, 1.7);
  const fatigue = clamp(o.fatigue || 0, 0, 1);
  const pain = clamp(o.pain || 0, 0, 1);
  const conc = clamp(o.conc || 0, 0, 1);
  const dmg = clamp(o.dmg || 0, 0, 1);
  const balance = o.balance == null ? 1 : clamp(o.balance, 0, 1);
  const feet = o.feet == null ? 1 : clamp(o.feet, 0, 1);
  const lateral = o.lateral == null ? 0 : clamp(Math.abs(o.lateral), 0, 1);
  const vertical = o.vertical == null ? 0 : clamp(o.vertical, -0.4, 0.6);
  const lever = o.lever == null ? 1 : clamp(o.lever, 0.4, 1.6);
  const horizontal = o.horizontal == null ? 1 : clamp(o.horizontal, 0, 1);
  const yieldK = clamp(0.55 + 0.35 * fatigue + 0.25 * pain + 0.24 * conc + 0.26 * dmg + 0.3 * (1 - balance) + 0.18 * (1 - feet), 0.32, 1.8);
  const angleK = 0.72 + 0.38 * lateral;
  const heightK = 0.86 + 0.24 * Math.max(0, lever - 0.55);
  const load = force * yieldK * angleK * heightK * (1 - 0.18 * Math.max(0, vertical)) * (0.55 + 0.45 * horizontal);
  return {
    force,
    yieldK,
    lateral,
    lever,
    load,
    stagger: clamp(load / 0.9, 0, 1.8),
    toneDip: clamp(0.9 * Math.max(0, load - 0.18), 0, 0.85),
    // moderate blows cost a little balance; only a real load spends most of it
    balanceCost: clamp(0.1 + 0.95 * Math.max(0, load - 0.15) * (1 + 0.35 * lateral) + 3 * Math.max(0, load - 0.38), 0, 1.25),
    stepReach: clamp(0.3 * force * (0.65 + 0.55 * yieldK) * (0.4 + 0.6 * horizontal), 0, 0.34)
  };
}
function rotateInv(q, x, y, z) {
  if (!q) return { x, y, z };
  const qx = -q.x, qy = -q.y, qz = -q.z, qw = q.w;
  const tx = 2 * (qy * z - qz * y);
  const ty = 2 * (qz * x - qx * z);
  const tz = 2 * (qx * y - qy * x);
  return {
    x: x + qw * tx + (qy * tz - qz * ty),
    y: y + qw * ty + (qz * tx - qx * tz),
    z: z + qw * tz + (qx * ty - qy * tx)
  };
}
function bodyGapAt(dx, dy, dz, q, spec, extra = 0) {
  const l = rotateInv(q, dx, dy, dz);
  if (spec.hitOffset) {
    l.x -= spec.hitOffset[0] || 0;
    l.y -= spec.hitOffset[1] || 0;
    l.z -= spec.hitOffset[2] || 0;
  }
  if (spec.box) {
    const bx = Math.abs(l.x) - spec.box[0], by = Math.abs(l.y) - spec.box[1], bz = Math.abs(l.z) - spec.box[2];
    const ox = Math.max(bx, 0), oy = Math.max(by, 0), oz = Math.max(bz, 0);
    const outside = Math.hypot(ox, oy, oz);
    const inside = Math.min(Math.max(bx, by, bz), 0);
    return outside + inside - extra;
  }
  const hh = spec.hh || 0, r = spec.r || 0.1;
  const cy = Math.max(-hh, Math.min(hh, l.y));
  return Math.hypot(l.x, l.y - cy, l.z) - r - extra;
}
function handHitSpeed(o = {}) {
  const hv = o.hv || { x: 0, y: 0, z: 0 };
  const handSpeed = Math.hypot(hv.x, hv.y, hv.z);
  const closing = Math.max(0, o.closing || 0);
  const sweepSpeed = Math.max(0, o.sweepSpeed || 0);
  return Math.max(closing * 1.5, handSpeed * 1.25, sweepSpeed * 1.25);
}
var _clamp = (v, a, b) => Math.max(a, Math.min(b, v));
var _lerp = (a, b, t) => a + (b - a) * t;
var _smooth = (t) => {
  t = _clamp(t, 0, 1);
  return t * t * (3 - 2 * t);
};
function bruiseTint(age = 0, amount = 0, f = 1) {
  const a = _clamp(amount, 0, 1), ff = _clamp(f, 0, 1);
  if (a <= 0.01 || ff <= 0) return { r: 1, g: 1, b: 1, t: 0 };
  const stops = [
    [0, 0.62, 0.16, 0.14],
    [18, 0.5, 0.13, 0.26],
    [60, 0.36, 0.12, 0.34],
    [150, 0.42, 0.24, 0.3],
    [300, 0.58, 0.52, 0.28]
  ];
  let cr = stops[stops.length - 1][1], cg = stops[stops.length - 1][2], cb = stops[stops.length - 1][3];
  for (let i = 0; i < stops.length - 1; i++) {
    const [t0, r0, g0, b0] = stops[i], [t1, r1, g1, b1] = stops[i + 1];
    if (age >= t0 && age <= t1) {
      const k = _smooth((age - t0) / Math.max(1, t1 - t0));
      cr = _lerp(r0, r1, k);
      cg = _lerp(g0, g1, k);
      cb = _lerp(b0, b1, k);
      break;
    }
  }
  const core = ff * (0.45 + 0.55 * ff);
  const t = _clamp(Math.pow(a, 0.72) * core * 1.05, 0, 0.96);
  return { r: 1 - (1 - cr) * t, g: 1 - (1 - cg) * t, b: 1 - (1 - cb) * t, t };
}
function bruiseGain(sev, hits = 1, current = 0) {
  const s = _clamp(sev, 0, 1);
  const repeat = 1 + Math.min(1.2, Math.max(0, hits - 1) * 0.25);
  return _clamp((0.16 + 0.55 * s) * repeat * (1 - 0.45 * _clamp(current, 0, 1)), 0, 1);
}
function bruiseFade(amount, age, dt) {
  const rate = age < 45 ? 6e-4 : age < 150 ? 22e-4 : 45e-4;
  return Math.max(0, amount - rate * dt);
}
function bodyZone(part, local) {
  if (part === "pelvis") return "gut";
  if (part !== "chest") return null;
  const l = local || { x: 0, y: -0.05, z: -0.12 };
  if (l.x < -0.055 && l.y < 0.02) return "liver";
  if (Math.abs(l.x) < 0.075 && l.y > -0.16 && l.y < 0.1) return "solar";
  if (Math.abs(l.x) >= 0.075) return l.x > 0 ? "ribsL" : "ribsR";
  return "solar";
}
var BODY_ZONE_K = { liver: 1.7, solar: 1.35, ribsL: 1.1, ribsR: 1.1, gut: 1 };
function liverDelay(imp, wear) {
  if (imp < 26 && !(wear > 0.4 && imp > 16)) return 0;
  return Math.max(2, Math.min(4, 4.2 - imp / 45 - wear * 1.2));
}

// CoreRagdoll/ragdoll.js
var FIXED = FIXED_DT;
var JOINT_LIMIT = {
  spine: 0.8,
  neck: 0.9,
  shL: 2.85,
  shR: 2.85,
  elL: 2.9,
  elR: 2.9,
  wrL: 1.25,
  wrR: 1.25,
  hipL: 2.05,
  hipR: 2.05,
  knL: 2.2,
  knR: 2.2,
  anL: 0.9,
  anR: 0.9
};
var SWING_TWIST = {
  spine: { swing: [0.5, 0.55, 0.8], twist: 0.65 },
  neck: { swing: [0.7, 0.75, 0.9], twist: 1.25 },
  shL: { swing: [2.75, 2.85, 1.05], twist: 1.65 },
  shR: { swing: [2.75, 2.85, 1.05], twist: 1.65 },
  wrL: { swing: [0.6, 1.25, 1.25], twist: 0.95 },
  wrR: { swing: [0.6, 1.25, 1.25], twist: 0.95 },
  hipL: { swing: [0.85, 2.05, 0.55], twist: 0.85 },
  hipR: { swing: [0.85, 2.05, 0.55], twist: 0.85 },
  anL: { swing: [0.45, 0.45, 0.8], twist: 0.65 },
  anR: { swing: [0.45, 0.45, 0.8], twist: 0.65 }
};
function swingLimitAt(lim, vx, vz) {
  const h = Math.hypot(vx, vz);
  if (h < 1e-6) return Math.min(lim[0], lim[1], lim[2]);
  const cx = vx / h, cz = vz / h, lz = cz >= 0 ? lim[1] : lim[2];
  return 1 / Math.sqrt(cx / lim[0] * (cx / lim[0]) + cz / lz * (cz / lz));
}
var KG = +(globalThis.process?.env?.KG ?? 1);
var HINGE = {
  elL: { fold: 1, hyp: 0.17, phi: 1.3 },
  elR: { fold: 1, hyp: 0.17, phi: 1.3 },
  knL: { fold: -1, hyp: 0.05, phi: 0.25, gain: KG },
  knR: { fold: -1, hyp: 0.05, phi: 0.25, gain: KG }
};
var ELBOW_MASK = 23;
var HINGE_JOINT = {
  elL: [JOINT_LIMITS.elL.min, JOINT_LIMITS.elL.max],
  elR: [JOINT_LIMITS.elR.min, JOINT_LIMITS.elR.max],
  knL: [JOINT_LIMITS.knL.min, JOINT_LIMITS.knL.max],
  knR: [JOINT_LIMITS.knR.min, JOINT_LIMITS.knR.max]
};
var ELBOW_SIDE = +(globalThis.process?.env?.ES ?? 0.25);
var FLIP = +(globalThis.process?.env?.EF ?? -1);
var OFF_MIN = 0.18;
var HINGE_GAIN = +(globalThis.process?.env?.HG ?? 40);
var HINGE_KMAX = 0;
var GETUP_LEGS = +(globalThis.process?.env?.GL ?? 0);
var HINGE_BLEND = +(globalThis.process?.env?.HB ?? 2);
function _hingeTune(g, m) {
  HINGE_GAIN = g;
  HINGE_KMAX = m;
}
var JOINT = {
  spine: [0, 1.1, 0],
  neck: [0, 1.47, 0],
  shL: [0.19, 1.44, 0],
  shR: [-0.19, 1.44, 0],
  elL: [0.195, 1.16, 0],
  elR: [-0.195, 1.16, 0],
  wrL: [0.195, 0.89, 0],
  wrR: [-0.195, 0.89, 0],
  hipL: [0.1, 0.92, 0],
  hipR: [-0.1, 0.92, 0],
  knL: [0.1, 0.48, 0],
  knR: [-0.1, 0.48, 0],
  anL: [0.1, 0.07, 0],
  anR: [-0.1, 0.07, 0]
};
var SPEC = [
  {
    id: "pelvis",
    parent: null,
    center: [0, 0.95, 0],
    mass: 10,
    r: 0.125,
    hh: 0.06,
    kp: 80,
    kd: 3,
    tmax: 40,
    dir: [0, 1, 0]
  },
  {
    id: "chest",
    parent: "pelvis",
    joint: "spine",
    center: [0, 1.27, 0],
    mass: 22,
    r: 0.15,
    hh: 0.14,
    kp: 110,
    kd: 22,
    tmax: 80,
    dir: [0, 1, 0]
  },
  {
    id: "head",
    parent: "chest",
    joint: "neck",
    center: [0, 1.6, 0],
    mass: 5,
    r: 0.11,
    hh: 0.01,
    kp: 70,
    kd: 4,
    tmax: 16,
    dir: [0, 1, 0]
  },
  {
    id: "uarmL",
    parent: "chest",
    joint: "shL",
    center: [0.195, 1.3, 0],
    mass: 2.2,
    r: 0.055,
    hh: 0.085,
    kp: 120,
    kd: 4,
    tmax: 34,
    dir: [0, 1, 0]
  },
  {
    id: "farmL",
    parent: "uarmL",
    joint: "elL",
    center: [0.195, 1.025, 0],
    mass: 1.7,
    r: 0.05,
    hh: 0.085,
    kp: 130,
    kd: 3,
    tmax: 30,
    dir: [0, 1, 0]
  },
  {
    id: "handL",
    parent: "farmL",
    joint: "wrL",
    center: [0.195, 0.85, 0],
    mass: 0.6,
    r: 0.06,
    hh: 0.01,
    kp: 90,
    kd: 2,
    tmax: 14,
    dir: [0, 1, 0]
  },
  {
    id: "uarmR",
    parent: "chest",
    joint: "shR",
    center: [-0.195, 1.3, 0],
    mass: 2.2,
    r: 0.055,
    hh: 0.085,
    kp: 120,
    kd: 4,
    tmax: 34,
    dir: [0, 1, 0]
  },
  {
    id: "farmR",
    parent: "uarmR",
    joint: "elR",
    center: [-0.195, 1.025, 0],
    mass: 1.7,
    r: 0.05,
    hh: 0.085,
    kp: 130,
    kd: 3,
    tmax: 30,
    dir: [0, 1, 0]
  },
  {
    id: "handR",
    parent: "farmR",
    joint: "wrR",
    center: [-0.195, 0.85, 0],
    mass: 0.6,
    r: 0.06,
    hh: 0.01,
    kp: 90,
    kd: 2,
    tmax: 14,
    dir: [0, 1, 0]
  },
  {
    id: "thighL",
    parent: "pelvis",
    joint: "hipL",
    center: [0.1, 0.7, 0],
    mass: 8,
    r: 0.08,
    hh: 0.14,
    kp: 300,
    kd: 15,
    tmax: 140,
    dir: [0, 1, 0]
  },
  {
    id: "shinL",
    parent: "thighL",
    joint: "knL",
    center: [0.1, 0.275, 0],
    mass: 3.6,
    r: 0.07,
    hh: 0.135,
    kp: 200,
    kd: 7.5,
    tmax: 90,
    dir: [0, 1, 0]
  },
  {
    id: "footL",
    parent: "shinL",
    joint: "anL",
    center: [0.1, 0.044, -0.05],
    mass: 1.2,
    r: 0.055,
    hh: 0.09,
    kp: 60,
    kd: 2,
    tmax: 60,
    dir: [0, 1, 0],
    box: [0.085, 0.045, 0.115]
  },
  {
    id: "thighR",
    parent: "pelvis",
    joint: "hipR",
    center: [-0.1, 0.7, 0],
    mass: 8,
    r: 0.08,
    hh: 0.14,
    kp: 300,
    kd: 15,
    tmax: 140,
    dir: [0, 1, 0]
  },
  {
    id: "shinR",
    parent: "thighR",
    joint: "knR",
    center: [-0.1, 0.275, 0],
    mass: 3.6,
    r: 0.07,
    hh: 0.135,
    kp: 200,
    kd: 7.5,
    tmax: 90,
    dir: [0, 1, 0]
  },
  {
    id: "footR",
    parent: "shinR",
    joint: "anR",
    center: [-0.1, 0.044, -0.05],
    mass: 1.2,
    r: 0.055,
    hh: 0.09,
    kp: 60,
    kd: 2,
    tmax: 60,
    dir: [0, 1, 0],
    box: [0.085, 0.045, 0.115]
  }
];
var HYBRID_HIT = {
  head: { r: 0.13, hh: 0.02, hitOffset: [0, 0.08, 0] },
  chest: { r: 0.19, hh: 0.17 },
  pelvis: { r: 0.16, hh: 0.07 },
  uarmL: { r: 0.075, hh: 0.14 },
  uarmR: { r: 0.075, hh: 0.14 },
  farmL: { r: 0.062, hh: 0.105 },
  farmR: { r: 0.062, hh: 0.105 },
  handL: { r: 0.07, hh: 0.015 },
  handR: { r: 0.07, hh: 0.015 },
  thighL: { r: 0.112, hh: 0.16 },
  thighR: { r: 0.112, hh: 0.16 },
  shinL: { r: 0.1, hh: 0.15 },
  shinR: { r: 0.1, hh: 0.15 },
  footL: { box: [0.085, 0.045, 0.15] },
  footR: { box: [0.085, 0.045, 0.15] }
};
var TARGET = {
  farmL: [1, 0, 0, 2.65],
  farmR: [1, 0, 0, 2.65],
  handL: [1, 0, 0, 2.4],
  handR: [1, 0, 0, 2.4],
  uarmL: [1, 0, 0, 0.85],
  uarmR: [1, 0, 0, 0.85]
};
var RELAX = {
  farmL: [1, 0, 0, 0.45],
  farmR: [1, 0, 0, 0.45],
  handL: [1, 0, 0, 0.3],
  handR: [1, 0, 0, 0.3],
  uarmL: [1, 0, 0, 0.12],
  uarmR: [1, 0, 0, 0.12]
};
function qSlerp(a, b, t) {
  let bx = b.x, by = b.y, bz = b.z, bw = b.w;
  let d = a.x * bx + a.y * by + a.z * bz + a.w * bw;
  if (d < 0) {
    bx = -bx;
    by = -by;
    bz = -bz;
    bw = -bw;
    d = -d;
  }
  if (d > 0.9995) {
    const x = a.x + (bx - a.x) * t, y = a.y + (by - a.y) * t, z = a.z + (bz - a.z) * t, w = a.w + (bw - a.w) * t;
    const l = Math.hypot(x, y, z, w) || 1;
    return { x: x / l, y: y / l, z: z / l, w: w / l };
  }
  const th = Math.acos(Math.max(-1, Math.min(1, d)));
  const s0 = Math.sin((1 - t) * th) / Math.sin(th), s1 = Math.sin(t * th) / Math.sin(th);
  return { x: a.x * s0 + bx * s1, y: a.y * s0 + by * s1, z: a.z * s0 + bz * s1, w: a.w * s0 + bw * s1 };
}
var V = {
  add: (a, b) => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z }),
  scale: (a, s) => ({ x: a.x * s, y: a.y * s, z: a.z * s }),
  sub: (a, b) => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z }),
  len: (a) => Math.hypot(a.x, a.y, a.z),
  dot: (a, b) => a.x * b.x + a.y * b.y + a.z * b.z,
  cross: (a, b) => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x }),
  norm: (a) => {
    const l = Math.hypot(a.x, a.y, a.z) || 1;
    return { x: a.x / l, y: a.y / l, z: a.z / l };
  }
};
function axisOf(q, out) {
  const { x, y, z, w } = q;
  const ux = 2 * (x * y - w * z);
  const uy = 1 - 2 * (x * x + z * z);
  const uz = 2 * (y * z + w * x);
  out.x = ux;
  out.y = uy;
  out.z = uz;
  return out;
}
function quatFromAxisAngle(ax, ang) {
  const s = Math.sin(ang / 2);
  return { x: ax.x * s, y: ax.y * s, z: ax.z * s, w: Math.cos(ang / 2) };
}
function angleTo(a, b) {
  const d = Math.max(-1, Math.min(1, V.dot(a, b)));
  return Math.acos(d);
}
function qMul(a, b) {
  return {
    x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
    w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z
  };
}
function rotVec(q, v) {
  const { x, y, z, w } = q;
  const tx = 2 * (y * v.z - z * v.y);
  const ty = 2 * (z * v.x - x * v.z);
  const tz = 2 * (x * v.y - y * v.x);
  return { x: v.x + w * tx + (y * tz - z * ty), y: v.y + w * ty + (z * tx - x * tz), z: v.z + w * tz + (x * ty - y * tx) };
}
function qConj(q) {
  return { x: -q.x, y: -q.y, z: -q.z, w: q.w };
}
function qDelta(qa, qb) {
  const d = qMul(qb, qConj(qa));
  const w = Math.max(-1, Math.min(1, d.w));
  const ang = 2 * Math.acos(w);
  const s = Math.sqrt(Math.max(0, 1 - w * w));
  if (s < 1e-6) return { x: 0, y: 0, z: 0, ang: 0 };
  return { x: d.x / s, y: d.y / s, z: d.z / s, ang };
}
function statureForEye(playerEye) {
  if (!(playerEye > 1.2 && playerEye < 2.1)) return 1;
  return Math.max(STATURE_MIN, Math.min(STATURE_MAX, playerEye / RIG_EYE_HEIGHT));
}
var BUILD_MASS = { scrawny: 0.78, lean: 0.9, average: 1, chubby: 1.12, athletic: 1.18, muscular: 1.32 };
function massScaleForBuild(build) {
  return BUILD_MASS[build] ?? 1;
}
var DOLL_WORLDS = /* @__PURE__ */ new WeakMap();
var DOLL_SEQ = 0;
function createDoll(RAPIER, world, cfg) {
  cfg = Object.assign({
    iterations: 6,
    driveScale: 1,
    footFriction: FOOT_FRICTION,
    groundFriction: GROUND_FRICTION,
    balanceScale: 1,
    feetGround: true,
    headOnlyGround: false,
    stature: 1,
    ground: false,
    // no environment/floor is created by default
    angularDrag: BASE_ANGULAR_DRAG,
    linearDrag: BASE_LINEAR_DRAG,
    passiveCompliance: PASSIVE_COMPLIANCE,
    knockdownUprightRecoverGain: KNOCKDOWN_UPRIGHT_RECOVER_GAIN,
    shoveYawRate: SHOVE_YAW_RATE_MAX,
    knockdownYawRate: KNOCKDOWN_YAW_RATE_MAX
  }, cfg || {});
  let RAND = typeof cfg.rand === "function" ? cfg.rand : Math.random;
  const ST = Math.max(STATURE_MIN, Math.min(STATURE_MAX, cfg.stature || 1));
  const SP = SPEC.map((s) => {
    const base = cfg.hitFit && HYBRID_HIT[s.id] ? Object.assign({}, s, HYBRID_HIT[s.id]) : s;
    return Object.assign({}, base, {
      center: base.center.map((v) => v * ST),
      box: base.box ? base.box.map((v) => v * ST) : base.box,
      r: base.r !== void 0 ? base.r * ST : base.r,
      hh: base.hh !== void 0 ? base.hh * ST : base.hh,
      hitOffset: base.hitOffset ? base.hitOffset.map((v) => v * ST) : void 0
    });
  });
  const JW = {};
  for (const k in JOINT) JW[k] = JOINT[k].map((v) => v * ST);
  const LEG = {
    thigh: Math.hypot(JW.hipL[0] - JW.knL[0], JW.hipL[1] - JW.knL[1], JW.hipL[2] - JW.knL[2]),
    shin: Math.hypot(JW.knL[0] - JW.anL[0], JW.knL[1] - JW.anL[1], JW.knL[2] - JW.anL[2])
  };
  if (world.integrationParameters) {
    world.integrationParameters.numSolverIterations = Math.max(4, cfg.iterations || 6);
    if (world.integrationParameters.numInternalPgsIterations !== void 0)
      world.integrationParameters.numInternalPgsIterations = Math.max(2, world.integrationParameters.numInternalPgsIterations || 1);
    if (world.integrationParameters.maxCcdSubsteps !== void 0)
      world.integrationParameters.maxCcdSubsteps = Math.max(2, world.integrationParameters.maxCcdSubsteps || 1);
  }
  const GROUP = 2 << 16 | 1;
  const bodies = /* @__PURE__ */ new Map();
  const list = [];
  if (cfg.ground === true) {
    if (cfg.floorBackstop !== false) {
      const back = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, -1.1, 0));
      world.createCollider(RAPIER.ColliderDesc.cuboid(30, 1, 30).setFriction(1).setRestitution(0).setCollisionGroups(1 << 16 | 65535), back);
    }
    const ground = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, -0.05, 0));
    world.createCollider(RAPIER.ColliderDesc.cuboid(30, 0.05, 30).setFriction(1).setRestitution(0.02).setCollisionGroups(1 << 16 | 65535), ground);
  }
  const spawn = /* @__PURE__ */ new Map();
  for (const spec of SP) {
    const t = TARGET[spec.id];
    const q = t ? quatFromAxisAngle(V.norm({ x: t[0], y: t[1], z: t[2] }), t[3]) : { x: 0, y: 0, z: 0, w: 1 };
    if (!spec.parent) {
      spawn.set(spec.id, { pos: { x: spec.center[0], y: spec.center[1], z: spec.center[2] }, q });
    } else {
      const par = spawn.get(spec.parent);
      const parSpec = SP.find((x) => x.id === spec.parent);
      const jw = JW[spec.joint];
      const jo = rotVec(par.q, { x: jw[0] - parSpec.center[0], y: jw[1] - parSpec.center[1], z: jw[2] - parSpec.center[2] });
      const joint = { x: par.pos.x + jo.x, y: par.pos.y + jo.y, z: par.pos.z + jo.z };
      const co = rotVec(q, { x: spec.center[0] - jw[0], y: spec.center[1] - jw[1], z: spec.center[2] - jw[2] });
      spawn.set(spec.id, { pos: { x: joint.x + co.x, y: joint.y + co.y, z: joint.z + co.z }, q });
    }
  }
  for (const spec of SP) {
    const sp0 = spawn.get(spec.id);
    const rb = world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic().setTranslation(sp0.pos.x, sp0.pos.y, sp0.pos.z).setRotation(sp0.q).setLinearDamping(cfg.linearDrag).setAngularDamping(cfg.angularDrag).setCcdEnabled(true).setCanSleep(false)
    );
    const cd = spec.box ? RAPIER.ColliderDesc.cuboid(spec.box[0], spec.box[1], spec.box[2]) : RAPIER.ColliderDesc.capsule(spec.hh, spec.r);
    if (spec.hitOffset) cd.setTranslation(spec.hitOffset[0] || 0, spec.hitOffset[1] || 0, spec.hitOffset[2] || 0);
    cd.setMass(spec.mass * Math.max(0.6, Math.min(1.6, cfg.massScale || 1))).setFriction(spec.id.startsWith("foot") ? cfg.footFriction : cfg.groundFriction).setRestitution(0).setCollisionGroups(spec.id.startsWith("foot") && !cfg.feetGround ? 0 : GROUP);
    world.createCollider(cd, rb);
    const b = {
      spec,
      rb,
      weaken: 1,
      dir: V.norm({ x: spec.dir[0], y: spec.dir[1], z: spec.dir[2] })
    };
    const t = TARGET[spec.id];
    b.qT0 = t ? quatFromAxisAngle(V.norm({ x: t[0], y: t[1], z: t[2] }), t[3]) : { x: 0, y: 0, z: 0, w: 1 };
    const rl = RELAX[spec.id];
    b.qRelax0 = rl ? quatFromAxisAngle(V.norm({ x: rl[0], y: rl[1], z: rl[2] }), rl[3]) : b.qT0;
    b.relaxQ = b.qRelax0;
    b.baseQ = b.qT0;
    b.qT = b.qT0;
    bodies.set(spec.id, b);
    list.push(b);
  }
  const bones = [];
  const linkOf = /* @__PURE__ */ new Map();
  for (const spec of SP) {
    if (!spec.parent) continue;
    const a = bodies.get(spec.parent), b = bodies.get(spec.id);
    const jw = JW[spec.joint];
    const self = { x: jw[0] - spec.center[0], y: jw[1] - spec.center[1], z: jw[2] - spec.center[2] };
    const pc = a.spec.center;
    const par = { x: jw[0] - pc[0], y: jw[1] - pc[1], z: jw[2] - pc[2] };
    const lim = HINGE_JOINT[spec.joint];
    const data = lim ? RAPIER.JointData.generic(
      { x: par.x, y: par.y, z: par.z },
      { x: self.x, y: self.y, z: self.z },
      { x: 1, y: 0, z: 0 },
      ELBOW_MASK
    ) : RAPIER.JointData.spherical(
      { x: par.x, y: par.y, z: par.z },
      { x: self.x, y: self.y, z: self.z }
    );
    let joint = null;
    try {
      joint = world.createImpulseJoint(data, a.rb, b.rb, true);
    } catch (e) {
    }
    try {
      if (joint && joint.setContactsEnabled) joint.setContactsEnabled(false);
    } catch (e) {
    }
    const limit = JOINT_LIMIT[spec.joint] !== void 0 ? JOINT_LIMIT[spec.joint] : 1.3;
    bones.push({
      a,
      b,
      self,
      par,
      joint,
      limit,
      lim,
      rigid: !!lim,
      name: spec.joint,
      st: SWING_TWIST[spec.joint] || null
    });
    linkOf.set(spec.id, bones[bones.length - 1]);
  }
  const subtreeOf = /* @__PURE__ */ new Map();
  for (const b of list) {
    const kids = [];
    const walk = (id) => {
      for (const c of list) if (c.spec.parent === id) {
        kids.push(c);
        walk(c.spec.id);
      }
    };
    walk(b.spec.id);
    subtreeOf.set(b.spec.id, kids);
  }
  for (const bone of bones) {
    bone.sub = [bone.b, ...subtreeOf.get(bone.b.spec.id)];
    const inSub = new Set(bone.sub);
    bone.rest = list.filter((x) => !inSub.has(x));
    bone.mSub = bone.sub.reduce((s, x) => s + x.spec.mass, 0);
    bone.mRest = bone.rest.reduce((s, x) => s + x.spec.mass, 0);
  }
  const S = {
    t: 0,
    limp: 0,
    phase: "stance",
    hits: 0,
    falls: 0,
    tilt: 0,
    comOffset: 0,
    headY: 1.6 * ST,
    lastImpulse: 0,
    hitT: 0,
    // POLISH reaction lock: how long he may not start an attack of his own because he is
    // still playing the reaction to the last hit. hitT is the muscle release the physics
    // needs; lockT is the readable beat, and it survives things that clear hitT.
    lockT: 0,
    snapT: 0,
    // DOPAMINE: seconds the neck stays loose after a head snap
    lag: [],
    // DOPAMINE: delayed impulses (the trunk follows the head a beat late)
    frozenV: null,
    // DOPAMINE: velocities held through a hit-stop, given back after it
    frozenHeavy: false,
    // DOPAMINE G2: the hold was a heavy hit
    frozenId: null,
    // DOPAMINE G2: the part that was struck (only it snaps out faster)
    lastHitId: null,
    // DOPAMINE G2: the part the last hitAt() landed on
    stepX: 0,
    stepZ: 0,
    stepTX: 0,
    stepTZ: 0,
    offT: 0,
    // seconds of lost balance: the stance lets go and the hit carries
    balance: 1,
    // 1 = feet under him. Hits spend it; when it runs out he goes down.
    downT: 0,
    // seconds he must stay down (a knockout)
    riseT: 0,
    // FIX getup: seconds since he started getting up
    dead: false,
    // he never gets up again
    // WEIGHT: a foot that is down holds its world spot until he has to step
    plant: { L: null, R: null },
    // IMPACT: a short hold on the struck body (hitstop), and the muscle tone dip
    freeze: 0,
    tone: 1,
    toneDip: 0,
    // COLLAPSE: staged loss of muscle, knees first, head last
    collapseT: -1,
    collapseTo: 0.15,
    // SPAWN: seconds the body is held still after it is placed, so the muscles and the
    // foot IK do not fight a skeleton that has not settled yet
    settle: 0.28,
    // HELD: a man in your hands goes limp, so the body deforms and whips
    held: false,
    // YANKED (FAILURE 2): a standing man being pulled keeps his legs, so only a carried
    // man goes soft. vr.js sets this while you drag a man who is still on his feet.
    yanked: false,
    // FALLING (FAILURE 3): seconds into the fall, and the knee pole per leg (FAILURE 4)
    fallT: 0,
    fallN: 0,
    pole: { L: null, R: null },
    // FAILURE 7: how many times the old eased get-up blend ran (the test wants 0)
    blendRuns: 0,
    blendEmitT: 0,
    getupResets: 0,
    // HANDOFF E: explicit carried/lifted + grabbed flags (never inferred from phase)
    lifted: false,
    grabbed: false,
    sit: 0
    // 0 standing .. 1 seated (eased toward ctl.sit)
  };
  const events = [];
  const emit = (t, extra) => {
    if (events.length > 64) events.shift();
    events.push(Object.assign({ t }, extra || {}));
  };
  const ctl = {
    motor: {},
    limit: {},
    free: {},
    dangle: null,
    handTarget: null,
    limpMotor: null,
    stance: 1,
    foot: { L: null, R: null },
    riseHold: 1.8,
    guard: 1,
    sit: 0,
    // RESIDUAL POLICY: small per-body target corrections (radians about the body's local X).
    // An optional residual function (setResidual) fills this on top of the game's own brain
    // targets. Empty = no correction, the doll behaves exactly as without a trainer.
    residual: {}
  };
  let residualFn = null;
  function setResidual(fn) {
    residualFn = fn || null;
    ctl.residual = {};
  }
  const tmp = { x: 0, y: 0, z: 0 };
  const _up = { x: 0, y: 1, z: 0 };
  function upOf(b) {
    return axisOf(b.rb.rotation(), tmp);
  }
  const ROOT = { x: 0, y: 0.95 * ST, z: 0 };
  const pose = { x: 0, z: 0, yaw: 0, y: 0 };
  let yawQ = { x: 0, y: 0, z: 0, w: 1 };
  const ROOT_STEP = 0.12;
  function setPose(x, z, yaw, floorY, railed) {
    if (railed) {
      const dx = x - pose.x, dz = z - pose.z;
      const d = Math.hypot(dx, dz);
      if (d > ROOT_STEP) {
        const k = ROOT_STEP / d;
        x = pose.x + dx * k;
        z = pose.z + dz * k;
      }
    }
    pose.x = x;
    pose.z = z;
    pose.yaw = yaw || 0;
    if (floorY !== void 0 && floorY !== null) pose.y = floorY;
    ROOT.x = x;
    ROOT.z = z;
    ROOT.y = 0.95 * ST + pose.y;
    const h = pose.yaw / 2;
    yawQ = { x: 0, y: Math.sin(h), z: 0, w: Math.cos(h) };
    for (const b of list) {
      b.baseQ = qMul(yawQ, b.qT0);
      b.relaxQ = qMul(yawQ, b.qRelax0 || b.qT0);
      b.qT = b.baseQ;
    }
  }
  const R = {
    kind: "none",
    t: 0,
    dur: 0,
    side: 1,
    dir: { x: 0, y: 0, z: 0 },
    local: { x: 0, z: 0 },
    load: 0,
    lever: 1,
    pain: 0,
    fatigue: 0,
    dmg: { head: 0, chest: 0, arms: 0, legs: 0 }
  };
  function localToWorld(lx, ly, lz, out) {
    const c = Math.cos(pose.yaw), s = Math.sin(pose.yaw);
    lx *= ST;
    ly *= ST;
    lz *= ST;
    out.x = pose.x + lx * c + lz * s;
    out.y = ly + pose.y;
    out.z = pose.z - lx * s + lz * c;
    return out;
  }
  const _lw = { x: 0, y: 0, z: 0 };
  const POSE_V = 2.6;
  function poseBodyTo(id, lx, ly, lz, k) {
    const b = bodies.get(id), chest = bodies.get("chest");
    if (!b || !chest) return;
    const cp = chest.rb.translation(), cq = chest.rb.rotation();
    const o = rotVec(cq, { x: lx * ST, y: ly * ST, z: lz * ST });
    _lw.x = cp.x + o.x;
    _lw.y = cp.y + o.y;
    _lw.z = cp.z + o.z;
    const hy = bodies.get("head").rb.translation().y;
    if (_lw.y > hy - 0.03) _lw.y = hy - 0.03;
    const p = b.rb.translation(), v = b.rb.linvel();
    const dx = _lw.x - p.x, dy = _lw.y - p.y, dz = _lw.z - p.z;
    const d = Math.hypot(dx, dy, dz);
    if (d < 1e-5) return;
    const pv = S.phase === "falling" ? /^(hand|farm)/.test(id) ? 3.4 : 2.2 : POSE_V;
    const want = Math.min(pv, d * 12) / d;
    const bl = Math.min(1, k * 2.2);
    b.rb.setLinvel({
      x: v.x + (dx * want - v.x) * bl,
      y: v.y + (dy * want - v.y) * bl,
      z: v.z + (dz * want - v.z) * bl
    }, true);
  }
  const POSE = {
    cover: {
      // hands to the face, elbows in
      hand: [0.14, 0.25, -0.2],
      farm: [0.17, 0.01, -0.13],
      uarm: [0.19, -0.17, -0.03]
    },
    gut: {
      // clutching ribs/belly with one hand (ctl.clutch)
      hand: [0.09, -0.21, -0.17],
      farm: [0.13, -0.08, -0.1],
      uarm: [0.18, -0.03, -0.02]
    },
    hunker: {
      // body shot: elbows tucked to ribs, hands UP in front of chest/face
      hand: [0.15, 0.12, -0.27],
      farm: [0.18, -0.08, -0.16],
      uarm: [0.2, -0.14, -0.04]
    },
    out: {
      // arms out for balance
      hand: [0.52, 0.05, -0.08],
      farm: [0.36, 0.02, -0.04],
      uarm: [0.25, 0.03, 0]
    },
    brace: {
      // hands down and forward to post on the floor in a fall
      hand: [0.3, -0.62, -0.3],
      farm: [0.26, -0.4, -0.18],
      uarm: [0.21, -0.16, -0.06]
    },
    braceBack: {
      // hands down and back to post behind the hips when he sits down or drops back
      hand: [0.3, -0.6, 0.34],
      farm: [0.26, -0.4, 0.24],
      uarm: [0.21, -0.16, 0.1]
    },
    eye: {
      // one hand up to the hurt eye, the other stays home
      hand: [0.09, 0.3, -0.15],
      farm: [0.14, 0.08, -0.12],
      uarm: [0.17, -0.06, -0.02]
    },
    phone: {
      // phone in hand at chest height, elbow tucked, head-down texting
      hand: [0.1, -0.02, -0.3],
      farm: [0.17, -0.24, -0.16],
      uarm: [0.2, -0.2, -0.02]
    },
    film: {
      // crowd filming a fight: phone up at face height, arm extended
      hand: [0.12, 0.22, -0.42],
      farm: [0.16, 0.02, -0.28],
      uarm: [0.19, -0.1, -0.08]
    },
    eat: {
      // food to the mouth: hand at chin height, elbow tucked down
      hand: [0.07, 0.27, -0.17],
      farm: [0.16, 0.02, -0.14],
      uarm: [0.2, -0.18, -0.02]
    },
    tray: {
      // food resting low over the tray between bites
      hand: [0.12, -0.18, -0.32],
      farm: [0.17, -0.28, -0.18],
      uarm: [0.2, -0.2, -0.02]
    },
    bump: {
      // fist extended forward to meet yours, elbow soft
      hand: [0.1, 0.02, -0.52],
      farm: [0.14, -0.06, -0.34],
      uarm: [0.19, -0.1, -0.08]
    },
    hug: {
      // arms open wide, ready to wrap
      hand: [0.55, 0.1, -0.28],
      farm: [0.4, 0.04, -0.16],
      uarm: [0.26, -0.02, -0.04]
    },
    hugclose: {
      // arms wrapped in
      hand: [0.16, 0.06, -0.42],
      farm: [0.3, 0, -0.3],
      uarm: [0.24, -0.04, -0.06]
    },
    reject: {
      // palm out, step-back energy: one hand up, stop
      hand: [0.14, 0.18, -0.42],
      farm: [0.17, -0.02, -0.26],
      uarm: [0.2, -0.14, -0.04]
    }
  };
  function poseArm(side, kind, w, dt) {
    const p = POSE[kind];
    if (!p) return;
    const k = Math.min(1, dt * 14) * w;
    const key = side > 0 ? "L" : "R";
    const sh = kind === "guard" ? ctl.styleHands : null;
    let dy = 0;
    if (sh) {
      dy = (key === "L" ? sh.lead || 0 : -(sh.rearDrop || 0)) + ((sh.guardH == null ? 1 : sh.guardH) - 1) * 0.12;
    }
    poseBodyTo("hand" + key, p.hand[0] * side, p.hand[1] + dy, p.hand[2], k);
    poseBodyTo("farm" + key, p.farm[0] * side, p.farm[1] + dy * 0.6, p.farm[2], k * 0.9);
    poseBodyTo("uarm" + key, p.uarm[0] * side, p.uarm[1], p.uarm[2], k * 0.75);
  }
  function poseArms(kind, w, dt) {
    poseArm(1, kind, w, dt);
    poseArm(-1, kind, w * 0.72, dt);
  }
  function poseHitArms(dt) {
    if (S.phase === "limp" || S.phase === "recover") return;
    const load = Math.max(0, Math.min(1.6, R.load || 0));
    const loss = Math.max(0, Math.min(1.2, 1 - (S.balance == null ? 1 : S.balance) + (S.tilt || 0) * 0.5));
    const lat = R.local ? R.local.x : 0;
    const painK = Math.max(0, Math.min(1, (R.pain || 0) * 0.55 + load * 0.45));
    const spread = Math.max(0.24, Math.min(0.55, 0.25 + 0.22 * load + 0.24 * loss));
    const lift = Math.max(0, Math.min(1, 0.25 * loss + 0.55 * painK));
    const w = Math.min(1, dt * 14);
    for (const side of [1, -1]) {
      const key = side > 0 ? "L" : "R";
      const pushed = Math.max(0, lat * side);
      const flare = Math.min(0.6, spread + 0.07 * pushed * load);
      const guard = painK * (0.55 + 0.35 * pushed);
      const hx = side * flare * (1 - 0.3 * guard);
      const hy = 0.03 + 0.1 * lift + 0.11 * guard;
      const hz = -0.08 - 0.16 * guard;
      poseBodyTo("hand" + key, hx, hy, hz, w * (0.55 + 0.45 * load));
      poseBodyTo("farm" + key, hx * 0.7, hy * 0.55, hz * 0.55, w * 0.9);
      poseBodyTo("uarm" + key, side * (0.2 + 0.06 * loss), -0.01 + 0.04 * lift, -0.01 - 0.04 * guard, w * 0.75);
    }
  }
  function react(partId, dirIn, jIn) {
    const d = V.norm(dirIn || { x: 0, y: 1, z: 0 });
    const j = Math.max(0, Math.min(120, jIn || 0));
    if (j <= 0) return "none";
    R.var = RAND();
    R.pain = Math.min(1, R.pain + j / 150);
    R.fatigue = Math.min(1, R.fatigue + j / 340 + 0.012);
    R.dir = d;
    R.side = d.x >= 0 ? 1 : -1;
    const L = worldDirToLocal(d);
    const hl = Math.hypot(d.x, d.z) || 1;
    const lateral = Math.abs(L.x) / (Math.abs(L.x) + Math.abs(L.z) + 1e-6);
    const hb = bodies.get(partId);
    const hp = hb ? hb.rb.translation() : null;
    const lever = hp ? Math.max(0.35, Math.min(1.55, (hp.y - pose.y) / (1.25 * ST))) : 1;
    const area = partId === "head" ? "head" : partId === "chest" || partId === "pelvis" ? "chest" : /^(uarm|farm|hand)/.test(partId) ? "arms" : "legs";
    R.dmg[area] = Math.min(1, R.dmg[area] + j / 220);
    const dmgMax = Math.max(R.dmg.head, R.dmg.chest, R.dmg.arms, R.dmg.legs);
    const E = brain && brain.E;
    const conc = Math.min(1, (E && E.daze ? E.daze : 0) * 0.7 + R.pain * 0.2);
    const feet = E && E.legL != null ? Math.min(E.legL || 0, E.legR == null ? 1 : E.legR) : 1;
    const ld = hitLoad({
      j,
      fatigue: R.fatigue,
      pain: R.pain,
      conc,
      dmg: dmgMax,
      balance: S.balance,
      feet,
      lateral,
      vertical: d.y,
      lever,
      horizontal: Math.hypot(d.x, d.z)
    });
    R.local.x = L.x / hl;
    R.local.z = L.z / hl;
    R.load = ld.load;
    R.lever = ld.lever;
    R.sev = ld.load * 100;
    if (S.phase === "limp" || S.phase === "recover") return R.kind;
    S.toneDip = Math.max(S.toneDip, ld.toneDip);
    R.kind = ld.stagger > 0.55 ? "stagger" : "flinch";
    R.t = 0;
    R.dur = (0.3 + 0.55 * Math.min(1, ld.stagger)) * (0.85 + R.var * 0.3);
    S.stepTX = Math.max(-0.32, Math.min(0.32, R.local.x * ld.stepReach * (0.85 + R.var * 0.3)));
    S.stepTZ = Math.max(-0.32, Math.min(0.32, R.local.z * ld.stepReach * (0.85 + R.var * 0.3)));
    if (hb) hb.weaken = Math.min(hb.weaken, Math.max(0.1, 0.55 - 0.28 * Math.min(1.6, ld.load)));
    for (const id of ["uarmL", "uarmR", "farmL", "farmR", "handL", "handR"]) {
      const arm = bodies.get(id);
      if (arm) arm.weaken = Math.min(arm.weaken, Math.max(0.18, 0.55 - 0.22 * Math.min(1.6, ld.load)));
    }
    return R.kind;
  }
  function brace(dirIn) {
    if (S.phase === "limp") return "none";
    const d = V.norm(dirIn || { x: 0, y: 0, z: -1 });
    R.dir = d;
    R.kind = "brace";
    R.t = 0;
    R.dur = 0.6;
    return "brace";
  }
  function cover() {
    if (S.phase === "limp") return "none";
    R.kind = "cover";
    R.t = 0;
    R.dur = 0.9;
    return "cover";
  }
  function aimArmAt(side, t) {
    const key = side > 0 ? "L" : "R";
    const ch = bodies.get("chest");
    if (!ch || !t) return;
    const cp = ch.rb.translation(), cq = ch.rb.rotation();
    const off = rotVec(cq, { x: (side > 0 ? 0.19 : -0.19) * ST, y: 0.17 * ST, z: 0 });
    let dx = t.x - (cp.x + off.x), dy = t.y - (cp.y + off.y), dz = t.z - (cp.z + off.z);
    const d = Math.hypot(dx, dy, dz) || 1e-4;
    dx /= d;
    dy /= d;
    dz /= d;
    const cy = Math.cos(pose.yaw), syw = Math.sin(pose.yaw);
    const lx = dx * cy - dz * syw, lz = dx * syw + dz * cy;
    const q = qMul(yawQ, quatDownTo(lx, dy, lz));
    for (const pre of ["uarm", "farm", "hand"]) {
      const b = bodies.get(pre + key);
      if (b) b.qT = q;
    }
  }
  function reactionStep(dt) {
    if (R.kind !== "none") {
      R.t += dt;
      if (R.t >= R.dur) R.kind = "none";
    }
    R.fatigue = Math.max(0, R.fatigue - dt * 0.02);
    R.pain = Math.max(0, R.pain - dt * 0.1);
    S.toneDip = Math.max(0, S.toneDip - dt * 2.8);
    S.tone = 1 - 0.4 * S.toneDip;
    const gd = Math.max(0, Math.min(1, ctl.guard == null ? 1 : ctl.guard));
    for (const b of list) b.qT = b.relaxQ && gd < 0.999 ? qSlerp(b.relaxQ, b.baseQ, gd) : b.baseQ;
    const postT = ctl.handTarget;
    if (postT && (S.phase === "stance" || S.phase === "falling" || S.phase === "limp")) {
      let aimed = false;
      for (const side of [1, -1]) {
        const t = postT[side > 0 ? "L" : "R"];
        if (t) {
          aimArmAt(side, t);
          aimed = true;
        }
      }
      if (aimed) return;
    }
    if (S.phase === "falling") {
      if (R.kind !== "fallcatch") {
        R.kind = "fallcatch";
        R.t = 0;
        R.dur = 0.9;
      }
      poseArms(brain && brain.E && brain.E.braceBack ? "braceBack" : "brace", 1, dt);
      return;
    }
    if (S.phase === "limp" || S.phase === "recover") return;
    if (S.foldT > 0) {
      S.foldT = Math.max(0, S.foldT - dt);
      const balFold = Math.max(0.15, Math.min(1, (S.balance == null ? 1 : S.balance) / 0.45));
      const amt = Math.min(1, S.foldT / 0.45) * 0.85 * balFold;
      const fa = S.foldAxis || { x: 1, y: 0, z: 0 };
      for (const id of ["chest", "head"]) {
        const b = bodies.get(id);
        if (b) b.qT = qMul(quatFromAxisAngle(fa, amt * (id === "head" ? 0.55 : 1)), b.qT);
      }
    }
    if (ctl.clutch && S.phase === "stance") {
      poseArm(ctl.clutch === "L" ? 1 : -1, "gut", 1, dt);
      if (R.kind === "none") return;
    }
    if (ctl.runAmp > 0.05 && R.kind === "none" && S.phase === "stance") {
      ctl.runPhase = (ctl.runPhase || 0) + dt * (7 + ctl.runAmp * 5);
      for (const side of [1, -1]) {
        const key = side > 0 ? "L" : "R";
        const sw = Math.sin(ctl.runPhase + (side > 0 ? 0 : Math.PI)) * 0.3 * ctl.runAmp;
        poseBodyTo("hand" + key, 0.2 * side, -0.18 + Math.abs(sw) * 0.25, -0.1 - sw, Math.min(1, dt * 16));
        poseBodyTo("farm" + key, 0.22 * side, -0.34, -0.04 - sw * 0.6, Math.min(1, dt * 14));
      }
      return;
    }
    const we = brain && brain.E;
    if (we && (we.walkAmt || 0) > 0.05 && (ctl.guard || 0) < 0.4 && R.kind === "none" && S.phase === "stance" && !S.held && !S.grabbed && !S.lifted && !S.yanked && !ctl.clutch) {
      const s0 = Math.sin(we.gaitPhase || 0);
      const amp = Math.min(1, we.walkAmt) * (0.55 + 0.3 * Math.min(1, (we.poseSpeed || 0) / 1.2));
      for (const side of [1, -1]) {
        const key = side > 0 ? "L" : "R";
        const sw = (side > 0 ? -s0 : s0) * amp;
        const k = Math.min(1, dt * 11);
        poseBodyTo("hand" + key, 0.2 * side, -0.325 + 0.035 * Math.abs(sw), -0.01 - sw * 0.185, k);
        poseBodyTo("farm" + key, 0.195 * side, -0.235, -0.01 - sw * 0.09, k * 0.9);
        poseBodyTo("uarm" + key, 0.195 * side, -0.01, -sw * 0.045, k * 0.8);
      }
      return;
    }
    if (R.kind === "cover" || R.kind === "brace") poseArms("cover", 1, dt);
    else if (R.kind === "eyeguard") poseArm(R.side || 1, "eye", 1, dt);
    else if (R.kind !== "none") poseHitArms(dt);
  }
  const STANCE = ["pelvis", "chest", "head", "thighL", "shinL", "footL", "thighR", "shinR", "footR"];
  const STANCE_POS = ["pelvis", "chest", "head", "footL", "footR"];
  function getupStageId() {
    if (S.phase !== "recover") return null;
    const st = brain && brain.E && brain.E.getupStage ? brain.E.getupStage.id : null;
    if (st) return st;
    const pelY = bodies.get("pelvis").rb.translation().y - pose.y;
    return pelY < 0.42 * ST ? "all4" : pelY < 0.5 * ST ? "plant" : "rise";
  }
  function getupFootFwd(stage, side) {
    if (stage === "roll" || stage === "all4") return -0.25;
    if (stage === "plant") return side === "R" ? 0.32 : -0.18;
    return 0;
  }
  function reanchorPose(dt) {
    const pel = bodies.get("pelvis").rb.translation();
    const dx = pel.x - pose.x, dz = pel.z - pose.z;
    const off = Math.hypot(dx, dz);
    if (off < (S.grabbed ? 4e-3 : 0.03)) return;
    const e = brain && brain.E;
    const cpErr = e && e.cpErr ? e.cpErr : 0;
    const external = S.hitT > 0 || S.held || S.lifted || S.grabbed || S.yanked || cpErr > 0.04 || e && e.disturbedT > 0;
    if (!external) return;
    if (cpErr > 0.1 && S.balance > 0.9 && !(e && e.walking) && S.hitT <= 0 && !(e && e.disturbedT > 0) && !S.held && !S.grabbed && !S.yanked) return;
    if (S.phase === "limp" || S.phase === "falling" || S.phase === "recover") return;
    const k = Math.min(1, dt * (S.held || S.grabbed ? 10 : S.hitT > 0 && (S.lastLoad || 0) > 0.2 ? 12 : off > 0.25 ? 6 : e && e.disturbedT > 0 ? 5 : 3));
    let pyaw = pose.yaw;
    if (S.pivotYaw) {
      const pelB = bodies.get("pelvis"), q = pelB && pelB.rb.rotation();
      if (q) {
        const yaw = Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.y * q.y + q.x * q.x));
        if (isFinite(yaw)) pyaw = yaw;
      }
    }
    setPose(pose.x + dx * k, pose.z + dz * k, pyaw, void 0, true);
  }
  const _qa = { x: 0, y: 0, z: 0, w: 1 };
  function quatDownTo(dx, dy, dz) {
    const l = Math.hypot(dx, dy, dz) || 1;
    const nx = dx / l, ny = dy / l, nz = dz / l;
    if (1 - ny < 1e-6) {
      _qa.x = 1;
      _qa.y = 0;
      _qa.z = 0;
      _qa.w = 0;
      return _qa;
    }
    const cx = -nz, cy = 0, cz = nx, w = 1 - ny;
    const n = Math.hypot(cx, cy, cz, w) || 1;
    _qa.x = cx / n;
    _qa.y = cy / n;
    _qa.z = cz / n;
    _qa.w = w / n;
    return _qa;
  }
  function legIK(side) {
    const th = bodies.get("thigh" + side), sh = bodies.get("shin" + side);
    const foot = bodies.get("foot" + side), pel = bodies.get("pelvis");
    if (!th || !sh || !foot || !pel) return null;
    const link = linkOf.get("thigh" + side);
    const pp = pel.rb.translation(), pq = pel.rb.rotation();
    const ho = link ? rotVec(pq, link.par) : rotVec(pq, { x: 0, y: -0.03 * ST, z: 0 });
    const hip = { x: pp.x + ho.x, y: pp.y + ho.y, z: pp.z + ho.z };
    const f = gaitFootTarget(side);
    const grounded = S.phase === "stance" || S.phase === "falling";
    const carriedNow = S.held || S.lifted;
    let fp;
    if (carriedNow) {
      const c0 = Math.cos(pose.yaw), s0 = Math.sin(pose.yaw);
      const lx = (side === "L" ? 0.12 : -0.12) * ST;
      const p0 = foot.rb.translation();
      fp = { x: hip.x + lx * c0 - 0.08 * ST * s0, y: Math.min(p0.y, hip.y - 0.55 * ST), z: hip.z - lx * s0 - 0.08 * ST * c0 };
    } else if (f && grounded) fp = { x: f.x, y: pose.y + 0.044 * ST + (f.lift || 0), z: f.z };
    else if (S.phase === "recover") {
      const c = Math.cos(pose.yaw), sn = Math.sin(pose.yaw);
      const lx = (side === "L" ? 0.14 : -0.14) * ST;
      const pc0 = pel.rb.translation();
      const fwd = getupFootFwd(getupStageId(), side) * ST;
      fp = { x: pc0.x + lx * c - fwd * sn, y: pose.y + 0.045, z: pc0.z - lx * sn - fwd * c };
    } else fp = { ...foot.rb.translation() };
    const footLink = linkOf.get("foot" + side);
    if (footLink) {
      const fq = f && f.roll && f.walk ? qMul(foot.baseQ || foot.rb.rotation(), quatFromAxisAngle({ x: 1, y: 0, z: 0 }, f.roll)) : foot.baseQ || foot.rb.rotation();
      const fa = rotVec(fq, footLink.self);
      fp = { x: fp.x + fa.x, y: fp.y + fa.y, z: fp.z + fa.z };
    }
    if (fp.y > hip.y - 0.1) fp.y = hip.y - 0.1;
    const sideX = Math.cos(pose.yaw), sideZ = -Math.sin(pose.yaw);
    const lat = (fp.x - hip.x) * sideX + (fp.z - hip.z) * sideZ;
    if (Math.abs(lat) > 0.35) {
      const pull = Math.abs(lat) - 0.35;
      fp = { x: fp.x - sideX * Math.sign(lat) * pull, y: fp.y, z: fp.z - sideZ * Math.sign(lat) * pull };
    }
    let dx = fp.x - hip.x, dy = fp.y - hip.y, dz = fp.z - hip.z;
    const d = Math.hypot(dx, dy, dz);
    if (d < 1e-4) return null;
    const L1 = LEG.thigh, L2 = LEG.shin;
    let dc = Math.max(Math.abs(L1 - L2) + 0.01, Math.min(L1 + L2 - 0.01, d));
    if (S.phase === "recover") dc = Math.min(dc, L1 + L2 - 0.02 * ST);
    if (carriedNow) dc = Math.min(dc, L1 + L2 - 0.22 * ST);
    if (S.phase === "stance") {
      const planted = !(f && f.swing) && !S.held;
      const ext = planted ? 0.02 * ST * Math.max(0, 1 - 0.5 * (S.kneel || 0)) * Math.max(0, 1 - S.sit) : 0;
      dc = Math.min(Math.max(dc, d + ext), L1 + L2 - 0.013 * ST);
    }
    if (S.phase === "falling") {
      const height = Math.max(0, Math.min(1, (pel.rb.translation().y - pose.y - 0.35) / 0.45));
      let fold = 0.06 + 0.07 * height;
      if (S.balance < 0.3 && S.downT <= 0) fold += side === "L" ? 0.09 : 0.02;
      dc = Math.min(dc, L1 + L2 - fold);
    }
    const ux = dx / d, uy = dy / d, uz = dz / d;
    const ca = (L1 * L1 + dc * dc - L2 * L2) / (2 * L1 * dc);
    const a = Math.acos(Math.max(-1, Math.min(1, ca)));
    const swingStep = !!(ctl.foot && (ctl.foot.L && ctl.foot.L.swing || ctl.foot.R && ctl.foot.R.swing));
    const stumblePole = S.phase === "stance" && swingStep;
    const fv = stumblePole || S.phase === "recover" ? rotVec(yawQ, { x: 0, y: 0, z: -1 }) : rotVec(pq, { x: 0, y: 0, z: -1 });
    const fx = fv.x, fy = fv.y, fz = fv.z;
    const pd = fx * ux + fy * uy + fz * uz;
    let px = fx - ux * pd, py = fy - uy * pd, pz = fz - uz * pd;
    let pl = Math.hypot(px, py, pz);
    const pole = S.pole[side] || { x: 0, y: 0, z: -1 };
    if (pl < 0.12) {
      px = pole.x;
      py = pole.y;
      pz = pole.z;
      pl = Math.hypot(px, py, pz) || 1;
    }
    px /= pl;
    py /= pl;
    pz /= pl;
    let cx = Math.cos(a);
    const sx2 = Math.sin(a);
    if (S.phase === "recover" && sx2 > 1e-4) {
      const kyNow = uy * cx + py * sx2;
      const maxKy = 0.02;
      if (kyNow > maxKy) {
        const ex0 = uy * pz - uz * py, ey0 = uz * px - ux * pz, ez0 = ux * py - uy * px;
        const el = Math.hypot(ex0, ey0, ez0) || 1;
        const qx = ex0 / el, qy = ey0 / el, qz = ez0 / el;
        const del = Math.atan2(qy, py), R2 = Math.hypot(py, qy);
        const m = (maxKy - uy * cx) / sx2;
        let phi = 0;
        if (R2 > 1e-6) {
          const ratio = m / R2;
          if (ratio <= -1) phi = -Math.PI / 2 - del;
          else if (ratio < 1 && Math.sin(del) > ratio) {
            const thc = Math.asin(ratio);
            let p1 = thc - del, p2 = Math.PI - thc - del;
            while (p1 > Math.PI) p1 -= 2 * Math.PI;
            while (p1 < -Math.PI) p1 += 2 * Math.PI;
            while (p2 > Math.PI) p2 -= 2 * Math.PI;
            while (p2 < -Math.PI) p2 += 2 * Math.PI;
            phi = Math.abs(p1) <= Math.abs(p2) ? p1 : p2;
          }
          const cp = Math.cos(phi), sp = Math.sin(phi);
          px = px * cp + qx * sp;
          py = py * cp + qy * sp;
          pz = pz * cp + qz * sp;
          cx = Math.cos(a);
        }
      }
    }
    S.pole[side] = { x: px, y: py, z: pz };
    const kx = ux * cx + px * sx2, ky = uy * cx + py * sx2, kz = uz * cx + pz * sx2;
    const knee = { x: hip.x + kx * L1, y: hip.y + ky * L1, z: hip.z + kz * L1 };
    let sx = fp.x - knee.x, sy = fp.y - knee.y, sz = fp.z - knee.z;
    const sl = Math.hypot(sx, sy, sz) || 1;
    sx /= sl;
    sy /= sl;
    sz /= sl;
    return { thighDir: { x: kx, y: ky, z: kz }, shinDir: { x: sx, y: sy, z: sz }, d, reach: d - dc };
  }
  function applyRoot(dt) {
    if (S.phase === "limp") {
      S.hitT = 0;
      return;
    }
    const feetGrounded = (() => {
      const fl = bodies.get("footL").rb.translation(), fr = bodies.get("footR").rb.translation();
      return fl.y - pose.y < 0.12 * ST && fr.y - pose.y < 0.12 * ST;
    })();
    const pv0 = bodies.get("pelvis").rb.linvel();
    const heldLimp = !!S.held;
    const walking = !!(ctl.walkTo && !heldLimp && !S.yanked && S.phase === "stance");
    if (!walking && S.sit < 0.5 && (S.phase === "stance" || S.phase === "falling")) reanchorPose(dt);
    const fallingNow = S.phase === "falling";
    const yankedNow = !!S.yanked && !heldLimp && (S.phase === "stance" || fallingNow);
    const hit = S.hitT > 0;
    const pc = Math.cos(pose.yaw), ps = Math.sin(pose.yaw);
    const spot = (lx, lz) => ({
      x: pose.x + lx * pc + lz * ps,
      z: pose.z - lx * ps + lz * pc
    });
    const hurt = Math.min(0.88, R.fatigue * 0.75 + R.dmg.head * 0.45 + R.dmg.chest * 0.35 + R.dmg.legs * 0.3);
    const gaitWalk = isGaitWalking();
    const cpOff = !gaitWalk && brain && brain.E && !brain.E.walking && brain.E.cpErr > 0.04 && S.balance > 0.9 && S.hitT <= 0 && !(brain.E.disturbedT > 0);
    const past = gaitWalk ? 0 : Math.max(0, S.tilt - 0.3) * 2.4;
    const balNow = Math.max(0, Math.min(1, S.balance == null ? 1 : S.balance));
    const loadNow = S.lastLoad == null ? Math.min(1, (S.lastImpulse || 0) / 95) : S.lastLoad;
    const off = S.offT > 0 ? Math.max(OFF_MIN, (1 - 0.7 * Math.min(1, loadNow / 0.62)) * (0.78 + 0.22 * balNow)) : 1;
    const bal = Math.max(0.06, Math.min(1, S.balance));
    const hitK = hit ? Math.max(0.16, 0.85 - 2.2 * loadNow) : 1;
    let strength = Math.max(0, (S.phase === "stance" ? 1 : 0.55) * hitK * off * bal * (1 - hurt) * (1 - Math.min(1, past)) * cfg.driveScale);
    if (fallingNow || S.balance < 0.3)
      strength *= Math.max(0.18, Math.min(1, 1 - Math.max(0, S.tilt - 0.32) * 1.25));
    if (fallingNow) {
      const pelY = bodies.get("pelvis").rb.translation().y - pose.y;
      strength *= Math.max(0.1, Math.min(1, (pelY - 0.32 * ST) / (0.42 * ST)));
    }
    const rising = S.phase === "recover";
    let risePelY = null, riseStage = null;
    if (rising) {
      riseStage = getupStageId();
      if (riseStage === "roll") risePelY = 0.34;
      else if (riseStage === "all4") risePelY = 0.48;
      else if (riseStage === "plant") risePelY = 0.62;
      else if (riseStage === "rise") risePelY = 0.9;
      const r = Math.min(1, S.riseT / 0.7);
      strength = r * r * (3 - 2 * r) * (1 - hurt * 0.4) * cfg.driveScale;
    }
    strength *= ctl.stance;
    if (S.held) strength *= 0.08;
    else if (S.grabbed && S.grabLimb) strength *= 0.75;
    if (S.landT > 0) strength *= 0.25 + 0.75 * (1 - S.landT / 0.25);
    const torsoGrip = grips.size && [...grips.keys()].some((p2) => !GRIP_LIMB.test(p2));
    if (yankedNow) strength *= torsoGrip ? 0.4 : S.grabbed ? 0.4 : 0.08;
    const styleHip = ctl.styleHipY ? ctl.styleHipY * ST : 0;
    const lean = ctl.styleLean || null;
    const walk = walking && !yankedNow ? ctl.walkTo : null;
    if (walk) {
      const wx = walk.x - pose.x, wz = walk.z - pose.z;
      const wd = Math.hypot(wx, wz);
      if (wd > 0.04) {
        const sp = Math.min(wd, (walk.speed || 0.35) * dt);
        let nyaw = pose.yaw;
        if (walk.yaw != null) {
          let dy = walk.yaw - pose.yaw;
          while (dy > Math.PI) dy -= 2 * Math.PI;
          while (dy < -Math.PI) dy += 2 * Math.PI;
          const maxTurn = (walk.yawRate || 2.5) * dt;
          nyaw = pose.yaw + Math.max(-maxTurn, Math.min(maxTurn, dy));
        }
        setPose(pose.x + wx / wd * sp, pose.z + wz / wd * sp, nyaw, void 0, true);
      }
    }
    const footBase = yankedNow ? 0.25 : hit ? 0.35 : 0.8;
    const footStr = !S.held && (ctl.foot.L || ctl.foot.R) && (S.phase === "stance" || fallingNow) ? Math.max(strength, footBase * Math.min(1, ctl.stance * 1.6) * cfg.driveScale) : strength;
    let reachCapY = Infinity, reachDip = 0;
    if (S.phase === "stance" && !heldLimp && !S.yanked && S.sit < 0.5 && !(ctl.kneel > 0)) {
      const legLen = LEG.thigh + LEG.shin - 0.012 * ST;
      for (const side of ["L", "R"]) {
        const fo = ctl.foot && ctl.foot[side];
        if (fo && fo.swing) continue;
        const fp = S.plant && S.plant[side] || fo;
        if (!fp) continue;
        const lx = (side === "L" ? 0.11 : -0.11) * ST;
        const pelNow = gaitWalk ? bodies.get("pelvis").rb.translation() : null;
        const bx = pelNow ? pelNow.x : pose.x, bz = pelNow ? pelNow.z : pose.z;
        const hx = bx + lx * pc, hz = bz - lx * ps;
        const horiz = Math.hypot(fp.x - hx, fp.z - hz);
        const vert = Math.sqrt(Math.max(0.2, legLen * legLen - horiz * horiz));
        reachCapY = Math.min(reachCapY, pose.y + 0.07 * ST + vert + 0.03 * ST);
      }
      if (Number.isFinite(reachCapY)) {
        reachCapY = Math.max(reachCapY, pose.y + 0.845 * ST);
        reachDip = Math.max(0, Math.min(0.11, pose.y + 0.946 * ST - reachCapY));
      }
    }
    if (strength > 0.01 || footStr > 0.01) {
      const gain = rising ? 6 : 9;
      const maxV = rising ? 1.7 : gaitWalk && (brain.E.poseSpeed || 0) > 1.5 ? Math.max(2.4, (brain.E.poseSpeed || 0) * 1.2) : 2.4;
      for (const id of STANCE_POS) {
        const b = bodies.get(id);
        if (!b) continue;
        if (ctl.free[id]) continue;
        if (rising && GETUP_LEGS && (id[0] === "t" || id[0] === "s")) continue;
        const c = b.spec.center;
        const lx = id === "footL" ? 0.1 * ST + S.stepX : id === "footR" ? -0.1 * ST + S.stepX : c[0];
        const lz = c[2] + (id === "footL" || id === "footR" ? S.stepZ - 0.4 * ST * S.sit : 0);
        let tx = pose.x + lx * pc + lz * ps;
        let tz = pose.z - lx * ps + lz * pc;
        let ty = (id === "footL" || id === "footR" ? 0.045 + (c[1] - 0.044) : c[1]) + pose.y;
        if (id === "pelvis") ty -= Math.max(0, 0.5 - S.balance) * 0.4;
        if (id === "pelvis" && !rising) ty -= 4e-3 * ST;
        if (S.sit > 0 && (id === "pelvis" || id === "chest" || id === "head"))
          ty -= 0.42 * ST * S.sit;
        if (S.kneel > 0 && (id === "pelvis" || id === "chest" || id === "head"))
          ty -= 0.38 * ST * S.kneel;
        if (id === "pelvis") ty += styleHip;
        if (id === "pelvis" && ctl.foot) {
          const lf = Math.max(ctl.foot.L ? ctl.foot.L.lift || 0 : 0, ctl.foot.R ? ctl.foot.R.lift || 0 : 0);
          ty += 8e-3 * Math.min(1, lf / 0.07);
        }
        if (id === "pelvis" && Number.isFinite(reachCapY)) ty = Math.min(ty, reachCapY);
        if ((id === "chest" || id === "head") && reachDip > 0) ty -= reachDip;
        if (id === "chest" && lean) {
          tx += lean.side * ST;
          tz += -lean.fwd * ST;
        }
        if (id === "pelvis" && risePelY !== null) {
          const cur = b.rb.translation().y - pose.y;
          const cap = riseStage === "rise" ? 0.95 : risePelY + 0.1;
          ty = pose.y + Math.max(risePelY * ST, Math.min(cur, cap * ST));
        }
        if (rising && risePelY !== null && (id === "chest" || id === "head")) {
          const spine = id === "chest" ? 0.34 : 0.62;
          ty = Math.min(ty, pose.y + (risePelY + spine) * ST);
          const pose2 = riseStage === "roll" ? { chest: [0.52, 0.22], head: [0.62, 0.3] } : riseStage === "all4" ? { chest: [0.6, 0.28], head: [0.7, 0.36] } : riseStage === "plant" ? { chest: [0.76, 0.2], head: [0.9, 0.26] } : null;
          if (pose2) {
            const [capY, fwd] = pose2[id];
            ty = Math.min(ty, pose.y + capY * ST);
            tx += -fwd * ST * ps;
            tz += -fwd * ST * pc;
          }
        }
        const side = id.endsWith("L") ? "L" : id.endsWith("R") ? "R" : null;
        if (heldLimp && side && /^foot/.test(id)) continue;
        if (rising && side && /^foot/.test(id)) {
          const pelNow = bodies.get("pelvis").rb.translation();
          const lx2 = (side === "L" ? 0.14 : -0.14) * ST;
          const fwd = getupFootFwd(riseStage, side) * ST;
          tx = pelNow.x + lx2 * pc - fwd * ps;
          tz = pelNow.z - lx2 * ps - fwd * pc;
          ty = pose.y + 0.045;
        }
        const fo = side && /^foot/.test(id) && !rising ? gaitFootTarget(side) : null;
        if (fo) {
          tx = fo.x;
          tz = fo.z;
          ty = pose.y + 0.045 + Math.min(0.3, Math.max(0, fo.lift || 0));
        }
        const pos = b.rb.translation(), v = b.rb.linvel();
        if (yankedNow && side && /^foot/.test(id)) {
          S.plant[side] = null;
          continue;
        } else if (side && /^foot/.test(id) && S.phase === "stance") {
          const swinging = !!(ctl.foot[side] && ctl.foot[side].swing);
          const near = Math.abs(pos.y - (pose.y + 0.045)) < 0.16;
          const pp2 = bodies.get("pelvis").rb.translation();
          const far = Math.hypot(pp2.x - pos.x, pp2.z - pos.z) > 0.42;
          const cpOut = !!(brain && brain.E && brain.E.cpErr > 0.04);
          const yankOff = S.yanked && Math.hypot(pp2.x - pose.x, pp2.z - pose.z) > 0.12 && Math.hypot(pos.x - pose.x, pos.z - pose.z) > 0.12;
          if (swinging || !near || far || yankOff || hit && cpOut) S.plant[side] = null;
          else if (!S.plant[side]) S.plant[side] = { x: pos.x, z: pos.z, yaw: pose.yaw };
          else if (Math.hypot(S.plant[side].x - tx, S.plant[side].z - tz) > 0.22) S.plant[side] = { x: pos.x, z: pos.z, yaw: pose.yaw };
          else {
            if (!hit && strength > 0.5 && !(brain && brain.E && brain.E.walking)) {
              S.plant[side].x += (tx - S.plant[side].x) * 0.03;
              S.plant[side].z += (tz - S.plant[side].z) * 0.03;
            }
            tx = S.plant[side].x;
            tz = S.plant[side].z;
          }
        }
        const mv = fo && fo.swing && fo.walk ? Math.max(6.2, gaitWalk && (brain.E.poseSpeed || 0) > 1.5 ? (brain.E.poseSpeed || 0) * 3.6 : 0) : fo && fo.swing ? 3.4 : maxV;
        const want = (a) => Math.max(-mv, Math.min(mv, a * gain));
        let blend = fo && fo.swing ? 0.85 : Math.min(0.6, 0.34 * (fo ? footStr : strength));
        if (rising && id === "pelvis") blend = Math.min(0.85, blend * 1.9);
        if ((id === "pelvis" || /^foot/.test(id)) && S.phase === "stance" && !hit && !(fo && fo.swing)) blend = Math.min(0.9, blend * 2.4);
        if (side && /^foot/.test(id) && ctl.weightL != null) {
          const wl = side === "L" ? ctl.weightL : 1 - ctl.weightL;
          blend *= 0.8 + 0.4 * Math.max(0, Math.min(1, wl));
        }
        if (blend <= 3e-3) continue;
        const ffx = fo && fo.swing ? fo.vx || 0 : 0;
        const ffz = fo && fo.swing ? fo.vz || 0 : 0;
        const ffy = fo && fo.swing && fo.walk ? fo.vy || 0 : 0;
        let wantY = ffy + want(ty - pos.y);
        const trunkId = id === "pelvis" || id === "chest" || id === "head";
        if (trunkId && fallingNow && !rising) wantY = Math.min(wantY, 0);
        let by = blend;
        if (S.phase === "stance" && !rising && id === "pelvis" && (S.hitT > 0 || S.offT > 0)) {
          const help = Math.max(0, Math.min(1, ((S.balance == null ? 1 : S.balance) - 0.3) / 0.4));
          const stand = Math.min(0.6, 0.45 * (1 - Math.min(1, past)) * (1 - hurt) * cfg.driveScale);
          by = Math.max(blend, stand * help);
        }
        const supportY = torsoGrip && trunkId && ty <= pos.y ? v.y : v.y + (wantY - v.y) * by;
        const blendH = cpOff && (id === "pelvis" || id === "chest" || id === "head") ? blend * 0.1 : blend;
        b.rb.setLinvel({
          x: v.x + (ffx + want(tx - pos.x) - v.x) * blendH,
          y: supportY,
          z: v.z + (ffz + want(tz - pos.z) - v.z) * blendH
        }, true);
      }
    }
    const p = bodies.get("pelvis");
    const up = upOf(p);
    const err = angleTo(up, _up);
    if (err > 1e-4 && !hit) {
      const axis = V.norm(V.cross(up, _up));
      const w = p.rb.angvel();
      const k = 10, b2 = Math.min(0.45, 0.35 * strength);
      p.rb.setAngvel({
        x: w.x + (axis.x * err * k - w.x) * b2,
        // Upright correction is a tilt task. Never damp the body's free yaw.
        y: w.y,
        z: w.z + (axis.z * err * k - w.z) * b2
      }, true);
    }
    if (rising) riseAssist(dt, strength);
  }
  function riseAssist(dt, strength) {
    const blend = Math.min(0.5, 0.4 * strength);
    const stage = getupStageId();
    for (const id of ["pelvis", "chest", "head"]) {
      const b = bodies.get(id);
      if (!b || !b.baseQ) continue;
      if (stage && stage !== "rise" && (id === "chest" || id === "head")) continue;
      const d = qDelta(b.rb.rotation(), b.baseQ);
      const w = b.rb.angvel();
      const k = Math.min(8, d.ang * 6);
      b.rb.setAngvel({
        x: w.x + (d.x * k - w.x) * blend,
        y: w.y + (d.y * k - w.y) * blend,
        z: w.z + (d.z * k - w.z) * blend
      }, true);
    }
    if (!S.held && !S.yanked && !S.lifted && S.riseT > Math.max(ctl.riseHold, 3)) {
      S.blendRuns = (S.blendRuns || 0) + 1;
      if (!(S.blendEmitT >= 0) || S.riseT - S.blendEmitT > 0.25) {
        S.blendEmitT = S.riseT;
        emit("getup-blend", {
          riseT: +S.riseT.toFixed(2),
          stage,
          pelvisY: +bodies.get("pelvis").rb.translation().y.toFixed(2)
        });
      }
      const kk = Math.min(1, dt * 8);
      const pc = Math.cos(pose.yaw), ps = Math.sin(pose.yaw);
      for (const id of ["pelvis", "chest", "head", "uarmL", "uarmR", "farmL", "farmR", "handL", "handR"]) {
        const b = bodies.get(id);
        if (!b) continue;
        const c = b.spec.center;
        const t = { x: pose.x + c[0] * pc + c[2] * ps, y: c[1] + pose.y, z: pose.z - c[0] * ps + c[2] * pc };
        const p = b.rb.translation(), v = b.rb.linvel();
        let vx = (t.x - p.x) * 6, vy = (t.y - p.y) * 6, vz = (t.z - p.z) * 6;
        const vs = Math.hypot(vx, vy, vz);
        if (vs > 2) {
          const s = 2 / vs;
          vx *= s;
          vy *= s;
          vz *= s;
        }
        b.rb.setLinvel({ x: v.x + (vx - v.x) * kk, y: v.y + (vy - v.y) * kk, z: v.z + (vz - v.z) * kk }, true);
        const d = qDelta(b.rb.rotation(), b.baseQ || yawQ);
        const ws = Math.min(6, d.ang * 8);
        const wx = d.x * ws, wy = d.y * ws, wz = d.z * ws;
        const w = b.rb.angvel();
        b.rb.setAngvel({ x: w.x + (wx - w.x) * kk, y: w.y + (wy - w.y) * kk, z: w.z + (wz - w.z) * kk }, true);
      }
    }
  }
  const _axis = { x: 0, y: 0, z: 0 };
  function kick(a, b, ax, k) {
    const wb = b.rb.angvel(), wa = a.rb.angvel();
    b.rb.setAngvel({ x: wb.x + ax.x * k, y: wb.y + ax.y * k, z: wb.z + ax.z * k }, true);
    a.rb.setAngvel({ x: wa.x - ax.x * k * 0.4, y: wa.y - ax.y * k * 0.4, z: wa.z - ax.z * k * 0.4 }, true);
  }
  function turnAbout(body, off, ax, ang, free) {
    const sh = Math.sin(ang / 2);
    const qc = { x: ax.x * sh, y: ax.y * sh, z: ax.z * sh, w: Math.cos(ang / 2) };
    const qb = body.rb.rotation(), pb = body.rb.translation();
    const anc = rotVec(qb, off);
    const qn = qMul(qc, qb);
    const nn = Math.hypot(qn.x, qn.y, qn.z, qn.w);
    qn.x /= nn;
    qn.y /= nn;
    qn.z /= nn;
    qn.w /= nn;
    const an2 = rotVec(qn, off);
    body.rb.setRotation(qn, true);
    const ny = pb.y + (free ? anc.y - an2.y : Math.max(0, anc.y - an2.y));
    body.rb.setTranslation({ x: pb.x + anc.x - an2.x, y: Math.max(ny, Math.min(pb.y, floorTop(body))), z: pb.z + anc.z - an2.z }, true);
  }
  function floorTop(bd) {
    const sp = bd.spec;
    return pose.y + (sp.box ? Math.min(sp.box[0], sp.box[1], sp.box[2]) : sp.r ?? 0.05);
  }
  function turnSubtree(body, off, ax, ang, free) {
    const sh = Math.sin(ang / 2);
    const qc = { x: ax.x * sh, y: ax.y * sh, z: ax.z * sh, w: Math.cos(ang / 2) };
    const pb = body.rb.translation(), qb = body.rb.rotation();
    const anc = rotVec(qb, off);
    const anchor = { x: pb.x + anc.x, y: pb.y + anc.y, z: pb.z + anc.z };
    for (const bd of [body, ...subtreeOf.get(body.spec.id) || []]) {
      const p = bd.rb.translation(), q = bd.rb.rotation();
      const r = rotVec(qc, { x: p.x - anchor.x, y: p.y - anchor.y, z: p.z - anchor.z });
      const qn = qMul(qc, q);
      const nn = Math.hypot(qn.x, qn.y, qn.z, qn.w) || 1;
      bd.rb.setRotation({ x: qn.x / nn, y: qn.y / nn, z: qn.z / nn, w: qn.w / nn }, true);
      let ny = free ? anchor.y + r.y : Math.max(p.y, anchor.y + r.y);
      ny = Math.max(ny, Math.min(p.y, floorTop(bd)));
      bd.rb.setTranslation({ x: anchor.x + r.x, y: ny, z: anchor.z + r.z }, true);
    }
  }
  function elbowStop(bone) {
    const a = bone.a, b = bone.b, h = HINGE[bone.name];
    if (!h || !bone.rigid) return;
    const qa0 = a.rb.rotation();
    const qb0 = b.rb.rotation();
    const qr = qMul(qConj(qa0), qb0);
    let rx = qr.x, ry = qr.y, rz = qr.z, rw = qr.w;
    if (rw < 0) {
      rx = -rx;
      ry = -ry;
      rz = -rz;
      rw = -rw;
    }
    const vAxis = rotVec(qr, { x: 0, y: 1, z: 0 });
    const foldA = Math.atan2(vAxis.z, vAxis.y);
    const sideA = -Math.asin(Math.max(-1, Math.min(1, vAxis.x)));
    const eF = foldA < bone.lim[0] ? foldA - bone.lim[0] : foldA > bone.lim[1] ? foldA - bone.lim[1] : 0;
    if (bone.prevFold !== void 0) {
      let dA = foldA - bone.prevFold;
      while (dA > Math.PI) dA -= 2 * Math.PI;
      while (dA < -Math.PI) dA += 2 * Math.PI;
      const rawJump = Math.abs(foldA - bone.prevFold);
      if (rawJump > 2.5) {
        bone.jolt = Math.max(bone.jolt || 0, rawJump / FIXED);
        bone.overTunnel = Math.max(bone.overTunnel || 0, 0.4);
      }
    }
    bone.prevFold = foldA;
    const sideLim = bone.name[0] === "k" ? 0.02 : bone.name[0] === "a" ? 0.4 : 0.07;
    const eS = Math.abs(sideA) > sideLim ? Math.sign(sideA) * (Math.abs(sideA) - sideLim) : 0;
    bone.over = Math.max(Math.abs(eF), Math.abs(eS), bone.overTunnel || 0);
    bone.overTunnel = 0;
    bone.overSide = Math.abs(eS);
    bone.overFold = Math.abs(eF);
    const wb = b.rb.angvel(), wa = a.rb.angvel();
    const axw = rotVec(qa0, { x: 1, y: 0, z: 0 });
    const dFold = (wb.x - wa.x) * axw.x + (wb.y - wa.y) * axw.y + (wb.z - wa.z) * axw.z;
    const hyperDir = bone.name[0] === "e" ? -1 : 1;
    if (eF && Math.sign(eF) === hyperDir && Math.sign(dFold) === Math.sign(eF)) bone.jolt = Math.max(bone.jolt || 0, Math.abs(dFold));
    if (Math.abs(dFold) > 80 && Math.sign(dFold) === hyperDir) {
      const dist = hyperDir > 0 ? bone.lim[1] - foldA : foldA - bone.lim[0];
      if (dist > 0 && dist / Math.abs(dFold) < 3 * FIXED) bone.jolt = Math.max(bone.jolt || 0, Math.abs(dFold));
    }
    const azw0 = rotVec(qa0, { x: 0, y: 0, z: 1 });
    const dSide0 = (wb.x - wa.x) * azw0.x + (wb.y - wa.y) * azw0.y + (wb.z - wa.z) * azw0.z;
    bone.sideSpin = eS && Math.sign(dSide0) === Math.sign(eS) ? Math.abs(dSide0) : 0;
    if (!eF && !eS) return;
    const fT = Math.max(bone.lim[0], Math.min(bone.lim[1], foldA));
    const sT = Math.max(-sideLim, Math.min(sideLim, sideA));
    const qF = { x: Math.sin(fT / 2), y: 0, z: 0, w: Math.cos(fT / 2) };
    const qS = { x: 0, y: 0, z: Math.sin(sT / 2), w: Math.cos(sT / 2) };
    const qbNew = qMul(qa0, qMul(qF, qS));
    const qc = qMul(qbNew, qConj(qb0));
    const pb = b.rb.translation();
    const anc = rotVec(qb0, bone.self);
    const jointPt = { x: pb.x + anc.x, y: pb.y + anc.y, z: pb.z + anc.z };
    const r = rotVec(qc, { x: pb.x - jointPt.x, y: pb.y - jointPt.y, z: pb.z - jointPt.z });
    const nl = Math.hypot(qbNew.x, qbNew.y, qbNew.z, qbNew.w) || 1;
    b.rb.setRotation({ x: qbNew.x / nl, y: qbNew.y / nl, z: qbNew.z / nl, w: qbNew.w / nl }, true);
    b.rb.setTranslation({ x: jointPt.x + r.x, y: Math.max(pb.y, jointPt.y + r.y) === pb.y && r.y < pb.y - jointPt.y ? pb.y : jointPt.y + r.y, z: jointPt.z + r.z }, true);
    const limpOnFloor = S.phase === "limp" && !S.held && !S.yanked;
    if (!limpOnFloor || bone.name[0] !== "k") {
      if (eF && Math.sign(dFold) === Math.sign(eF)) kick(a, b, axw, Math.abs(dFold) * 0.85);
      if (eS) {
        const azw = rotVec(qa0, { x: 0, y: 0, z: 1 });
        const dSide = (wb.x - wa.x) * azw.x + (wb.y - wa.y) * azw.y + (wb.z - wa.z) * azw.z;
        if (Math.sign(dSide) === Math.sign(eS)) kick(a, b, azw, Math.abs(dSide) * 0.85);
      }
    }
  }
  const ANKLE = { dorsi: 0.36, plantar: -0.7, roll: 0.4 };
  function ankleAngles(side) {
    const shin = bodies.get("shin" + side), foot = bodies.get("foot" + side);
    if (!shin || !foot) return null;
    const qr = qMul(qConj(shin.rb.rotation()), foot.rb.rotation());
    const up = rotVec(qr, { x: 0, y: 1, z: 0 });
    const toe = rotVec(qr, { x: 0, y: 0, z: -1 });
    return {
      pitch: Math.atan2(toe.y, Math.hypot(toe.x, toe.z)),
      // + toes up
      roll: Math.atan2(-up.x, up.y),
      yaw: Math.atan2(toe.x, -toe.z)
      // toes twisted sideways
    };
  }
  function ankleStop() {
    if (S.phase === "limp" && (S.downT > 0 || S.dead)) return;
    if (S.phase === "stance" || S.phase === "falling") return;
    for (const side of ["L", "R"]) {
      const extra = ctl.limit && ctl.limit["an" + side] ? ctl.limit["an" + side] : 0;
      if (extra >= 0.5) continue;
      const shin = bodies.get("shin" + side), foot = bodies.get("foot" + side);
      if (!shin || !foot) continue;
      if (ctl.foot && ctl.foot[side] && ctl.foot[side].swing) continue;
      const a = ankleAngles(side);
      if (!a) continue;
      const qa = shin.rb.rotation();
      const overP = a.pitch > ANKLE.dorsi ? a.pitch - ANKLE.dorsi : a.pitch < ANKLE.plantar ? a.pitch - ANKLE.plantar : 0;
      const overR = Math.abs(a.roll) > ANKLE.roll ? Math.sign(a.roll) * (Math.abs(a.roll) - ANKLE.roll) : 0;
      if (!overP && !overR) continue;
      const wb = foot.rb.angvel(), wa = shin.rb.angvel();
      if (overP) {
        const ax = rotVec(qa, { x: 1, y: 0, z: 0 });
        const rel = (wb.x - wa.x) * ax.x + (wb.y - wa.y) * ax.y + (wb.z - wa.z) * ax.z;
        let k = -overP * 13;
        if (Math.sign(rel) === Math.sign(overP)) k -= rel * 0.85;
        kick(shin, foot, ax, Math.max(-8, Math.min(8, k)));
      }
      if (overR) {
        const ax = rotVec(qa, { x: 0, y: 0, z: 1 });
        const rel = (wb.x - wa.x) * ax.x + (wb.y - wa.y) * ax.y + (wb.z - wa.z) * ax.z;
        let k = -overR * 22;
        if (Math.sign(rel) === Math.sign(overR)) k -= rel * 0.85;
        kick(shin, foot, ax, Math.max(-8, Math.min(8, k)));
      }
    }
  }
  function coneStop() {
    if (S.sit > 0.5) return;
    for (const bone of bones) {
      if (bone.name !== "neck" && bone.name !== "spine") continue;
      const da = axisOf(bone.a.rb.rotation(), { x: 0, y: 0, z: 0 });
      const db = axisOf(bone.b.rb.rotation(), { x: 0, y: 0, z: 0 });
      const ang = angleTo(da, db);
      const lim = bone.limit;
      if (ang <= lim) continue;
      const c = V.cross(db, da);
      const l = Math.hypot(c.x, c.y, c.z);
      if (l < 1e-6) continue;
      const fix = Math.min(ang - lim, 0.12);
      turnAbout(bone.b, bone.self, { x: c.x / l, y: c.y / l, z: c.z / l }, fix, true);
      const wb = bone.b.rb.angvel(), wa = bone.a.rb.angvel();
      const rel = (wb.x - wa.x) * c.x / l + (wb.y - wa.y) * c.y / l + (wb.z - wa.z) * c.z / l;
      if (rel < 0) kick(bone.a, bone.b, { x: c.x / l, y: c.y / l, z: c.z / l }, -rel * 0.7);
    }
  }
  function ankleProject() {
    if (S.phase === "falling") return;
    for (const side of ["L", "R"]) {
      const extra = ctl.limit && ctl.limit["an" + side] ? ctl.limit["an" + side] : 0;
      if (extra >= 0.5) continue;
      const shin = bodies.get("shin" + side), foot = bodies.get("foot" + side);
      if (!shin || !foot) continue;
      if (ctl.foot && ctl.foot[side] && ctl.foot[side].swing) continue;
      const bone = linkOf.get("foot" + side);
      const a = ankleAngles(side);
      if (!a || !bone) continue;
      const clamp9 = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
      const m = S.phase === "stance" ? 0.3 : 0;
      const pitch = clamp9(a.pitch, ANKLE.plantar - m, ANKLE.dorsi + m);
      const roll = clamp9(a.roll, -ANKLE.roll - m, ANKLE.roll + m);
      const yaw = clamp9(a.yaw, -0.45 - m, 0.45 + m);
      if (pitch === a.pitch && roll === a.roll && yaw === a.yaw) continue;
      const qx = { x: Math.sin(pitch / 2), y: 0, z: 0, w: Math.cos(pitch / 2) };
      const qz = { x: 0, y: 0, z: Math.sin(roll / 2), w: Math.cos(roll / 2) };
      const qy = { x: 0, y: Math.sin(-yaw / 2), z: 0, w: Math.cos(yaw / 2) };
      const qrT = qMul(qy, qMul(qx, qz));
      const qTarget = qMul(shin.rb.rotation(), qrT);
      const qc = qMul(qTarget, qConj(foot.rb.rotation()));
      let ang = 2 * Math.acos(Math.max(-1, Math.min(1, Math.abs(qc.w))));
      if (ang < 1e-4) continue;
      const sgn = qc.w < 0 ? -1 : 1;
      const sl = Math.hypot(qc.x, qc.y, qc.z) || 1;
      const ax = { x: sgn * qc.x / sl, y: sgn * qc.y / sl, z: sgn * qc.z / sl };
      turnAbout(foot, bone.self, ax, Math.min(ang, S.phase === "limp" ? 0.035 : 0.18), true);
    }
  }
  const inertiaOf = (b) => b.spec.mass * ((b.spec.hh || 0.05) * (b.spec.hh || 0.05) + 0.5 * (b.spec.r || 0.05) * (b.spec.r || 0.05) + 0.01);
  function pdKick(a, b, axis, over, kp, cap, minShareB) {
    const wb = b.rb.angvel(), wa = a.rb.angvel();
    const rel = (wb.x - wa.x) * axis.x + (wb.y - wa.y) * axis.y + (wb.z - wa.z) * axis.z;
    let d = kp * over - rel;
    d = Math.max(-cap * 0.6, Math.min(cap, d));
    if (Math.abs(d) < 1e-4) return;
    const ia = 1 / inertiaOf(a), ib = 1 / inertiaOf(b);
    let shareB = ib / (ia + ib);
    shareB = Math.max(minShareB || 0.55, Math.min(0.96, shareB));
    const shareA = 1 - shareB;
    b.rb.setAngvel({ x: wb.x + axis.x * d * shareB, y: wb.y + axis.y * d * shareB, z: wb.z + axis.z * d * shareB }, true);
    a.rb.setAngvel({ x: wa.x - axis.x * d * shareA, y: wa.y - axis.y * d * shareA, z: wa.z - axis.z * d * shareA }, true);
  }
  function swingTwistOf(bone) {
    const qa = bone.a.rb.rotation(), qb = bone.b.rb.rotation();
    const qr = qMul(qConj(qa), qb);
    const v = rotVec(qr, { x: 0, y: 1, z: 0 });
    const swing = Math.acos(Math.max(-1, Math.min(1, v.y)));
    let twist = 2 * Math.atan2(qr.y, qr.w);
    while (twist > Math.PI) twist -= 2 * Math.PI;
    while (twist < -Math.PI) twist += 2 * Math.PI;
    const extra = ctl.limit && ctl.limit[bone.name] ? ctl.limit[bone.name] : 0;
    const lim = swingLimitAt(bone.st.swing, v.x, v.z) + extra;
    const tlim = bone.st.twist + extra;
    return {
      qa,
      qb,
      v,
      swing,
      twist,
      lim,
      tlim,
      extra,
      over: swing - lim,
      overTwist: Math.abs(twist) - tlim
    };
  }
  function swingTwistPD(bone) {
    const st = swingTwistOf(bone);
    bone.overSwing = Math.max(0, st.over);
    bone.overTwist = Math.max(0, st.overTwist);
    if (st.extra >= 0.5) return;
    if (bone.name === "spine" && S.sit > 0.5) return;
    const limp = S.phase === "limp";
    const kpK = (limp ? 0.4 : 1) * (S.held || S.yanked ? 1.3 : 1);
    const db = axisOf(bone.b.rb.rotation(), { x: 0, y: 0, z: 0 });
    {
      const wb0 = bone.b.rb.angvel(), wa0 = bone.a.rb.angvel();
      const rx = wb0.x - wa0.x, ry = wb0.y - wa0.y, rz = wb0.z - wa0.z;
      const rl = Math.hypot(rx, ry, rz);
      const relCap = bone.name === "neck" ? 30 : bone.name[0] === "s" || bone.name[0] === "h" ? 20 : 15;
      if (rl > relCap) pdKick(
        bone.a,
        bone.b,
        { x: -rx / rl, y: -ry / rl, z: -rz / rl },
        0,
        0,
        (rl - relCap) * 0.7,
        0.85
      );
    }
    if (true) {
      const soft = 0.25;
      if (st.over > -soft) {
        const h = Math.hypot(st.v.x, st.v.z);
        const sl = Math.sin(st.lim), cl = Math.cos(st.lim);
        const t = h > 1e-4 ? { x: sl * st.v.x / h, y: cl, z: sl * st.v.z / h } : { x: sl, y: cl, z: 0 };
        const tw = rotVec(st.qa, t);
        const c = V.cross(db, tw), l = Math.hypot(c.x, c.y, c.z);
        if (l > 1e-6) {
          const axis = { x: c.x / l, y: c.y / l, z: c.z / l };
          if (st.over > 0) pdKick(bone.a, bone.b, axis, st.over, 26 * kpK, 14);
          else if (!limp && bone.name[0] !== "a" && bone.name[0] !== "h" && bone.name !== "spine")
            pdKick(bone.a, bone.b, axis, st.over + soft, 7, 5);
        }
      }
    }
    const wb = bone.b.rb.angvel(), wa = bone.a.rb.angvel();
    const relTwist = (wb.x - wa.x) * db.x + (wb.y - wa.y) * db.y + (wb.z - wa.z) * db.z;
    const rateCap = bone.name === "neck" ? 30 : 22;
    if (Math.abs(relTwist) > rateCap) {
      const sgn = Math.sign(relTwist);
      pdKick(
        bone.a,
        bone.b,
        { x: -sgn * db.x, y: -sgn * db.y, z: -sgn * db.z },
        0,
        0,
        (Math.abs(relTwist) - rateCap) * 0.6,
        0.85
      );
    }
    if (st.overTwist > -0.2) {
      const sgn = Math.sign(st.twist) || 1;
      const axis = { x: -sgn * db.x, y: -sgn * db.y, z: -sgn * db.z };
      if (st.overTwist > 0) pdKick(bone.a, bone.b, axis, st.overTwist, 26 * kpK, 14);
      else if (!limp) pdKick(bone.a, bone.b, axis, st.overTwist + 0.2, 7, 5);
    }
  }
  function swingTwistProject() {
    const settled = S.phase === "limp" && (S.downT > 0 || S.dead) && !S.held && !S.yanked && isDown();
    for (let pass = 0; pass < 2; pass++) for (const bone of pass ? [...bones].reverse() : bones) {
      if (!bone.st) continue;
      const distal = /^(wr|an)/.test(bone.name) || bone.name === "neck";
      const maxProj = settled && !distal ? 0.04 : S.held || S.yanked ? 0.18 : S.phase === "limp" ? 0.09 : 0.14;
      const bonus = settled && !distal ? 0.08 : 0.5;
      const free = !settled;
      const st = swingTwistOf(bone);
      if (st.extra >= 0.5) continue;
      if (bone.name === "spine" && S.sit > 0.5) continue;
      const db = axisOf(bone.b.rb.rotation(), { x: 0, y: 0, z: 0 });
      if (st.overTwist > 2e-3) {
        const sgn = Math.sign(st.twist) || 1;
        turnSubtree(bone.b, bone.self, db, -sgn * Math.min(st.overTwist, maxProj + st.overTwist * bonus), free);
      }
      if (st.over > 2e-3) {
        const st2 = swingTwistOf(bone);
        const db2 = axisOf(bone.b.rb.rotation(), { x: 0, y: 0, z: 0 });
        const h = Math.hypot(st2.v.x, st2.v.z);
        const sl = Math.sin(st2.lim), cl = Math.cos(st2.lim);
        const t = h > 1e-4 ? { x: sl * st2.v.x / h, y: cl, z: sl * st2.v.z / h } : { x: sl, y: cl, z: 0 };
        const tw = rotVec(st2.qa, t);
        const c = V.cross(db2, tw), l = Math.hypot(c.x, c.y, c.z);
        if (l > 1e-6) turnSubtree(
          bone.b,
          bone.self,
          { x: c.x / l, y: c.y / l, z: c.z / l },
          Math.min(st2.over, maxProj + st2.over * bonus),
          free
        );
      }
    }
  }
  function projectAnchors(iters) {
    const settled = S.phase === "limp" && (S.downT > 0 || S.dead) && !S.held && !S.yanked && isDown();
    for (let iter = 0; iter < iters; iter++)
      for (const bone of iter % 2 ? [...bones].reverse() : bones) {
        const pa = bone.a.rb.translation(), qa = bone.a.rb.rotation();
        const pb = bone.b.rb.translation(), qb = bone.b.rb.rotation();
        const ra = rotVec(qa, bone.par), rb = rotVec(qb, bone.self);
        const gx = pa.x + ra.x - (pb.x + rb.x);
        const gy = pa.y + ra.y - (pb.y + rb.y);
        const gz = pa.z + ra.z - (pb.z + rb.z);
        const g = Math.hypot(gx, gy, gz);
        const tol = 4e-3;
        if (g <= tol) continue;
        const corr = (g - tol) * (settled ? 0.45 : 0.85) / g;
        const plantedFoot = (side) => {
          if (S.phase !== "stance" || S.held || S.yanked || S.hitT > 0) return null;
          const f = ctl.foot && ctl.foot[side];
          if (f && f.swing) return null;
          const fb = bodies.get("foot" + side);
          return fb.rb.translation().y - pose.y < 0.17 ? fb : null;
        };
        const pL = plantedFoot("L"), pR = plantedFoot("R");
        const subPlant = bone.sub.some((x) => x === pL || x === pR);
        const restPlant = bone.rest.some((x) => x === pL || x === pR);
        let shareB, groupMove = !(subPlant && restPlant);
        if (groupMove) {
          shareB = bone.mRest / (bone.mSub + bone.mRest);
          if (subPlant) shareB = 0.05;
          else if (restPlant) shareB = 0.95;
        } else {
          const ma = bone.a.spec.mass, mb = bone.b.spec.mass;
          shareB = Math.max(0.8, Math.min(0.95, ma / (ma + mb)));
          if (bone.name[0] === "a" && bone.name[1] === "n") shareB = 0.05;
        }
        const shareA = 1 - shareB;
        const dxB = gx * corr * shareB, dyB = gy * corr * shareB, dzB = gz * corr * shareB;
        const dxA = -gx * corr * shareA, dyA = -gy * corr * shareA, dzA = -gz * corr * shareA;
        if (groupMove) {
          for (const x of bone.sub) {
            const p = x.rb.translation();
            x.rb.setTranslation({ x: p.x + dxB, y: p.y + dyB, z: p.z + dzB }, true);
          }
          for (const x of bone.rest) {
            const p = x.rb.translation();
            x.rb.setTranslation({ x: p.x + dxA, y: p.y + dyA, z: p.z + dzA }, true);
          }
        } else {
          bone.b.rb.setTranslation({ x: pb.x + dxB, y: pb.y + dyB, z: pb.z + dzB }, true);
          bone.a.rb.setTranslation({ x: pa.x + dxA, y: pa.y + dyA, z: pa.z + dzA }, true);
        }
        if (iter === 0 && !settled) {
          const nx = gx / g, ny = gy / g, nz = gz / g;
          const va = bone.a.rb.linvel(), wa = bone.a.rb.angvel();
          const vb = bone.b.rb.linvel(), wb = bone.b.rb.angvel();
          const vax = va.x + wa.y * ra.z - wa.z * ra.y, vay = va.y + wa.z * ra.x - wa.x * ra.z, vaz = va.z + wa.x * ra.y - wa.y * ra.x;
          const vbx = vb.x + wb.y * rb.z - wb.z * rb.y, vby = vb.y + wb.z * rb.x - wb.x * rb.z, vbz = vb.z + wb.x * rb.y - wb.y * rb.x;
          const sep = -((vbx - vax) * nx + (vby - vay) * ny + (vbz - vaz) * nz);
          if (sep > 0) {
            const k = sep * 0.8;
            bone.b.rb.setLinvel({ x: vb.x + nx * k * shareB, y: vb.y + ny * k * shareB, z: vb.z + nz * k * shareB }, true);
            bone.a.rb.setLinvel({ x: va.x - nx * k * shareA, y: va.y - ny * k * shareA, z: va.z - nz * k * shareA }, true);
          }
        }
      }
  }
  function plantProject(dt) {
    if (S.phase !== "stance" || S.held || S.yanked || S.hitT > 0) return;
    const e = brain && brain.E;
    const locomoting = ctl.walkTo || e && e.walking;
    if (!locomoting || (S.kneel || 0) > 0.02 || (ctl.kneel || 0) > 0.02) return;
    if (e && (e.disturbedT > 0 || e.bodyShot)) return;
    const cap = 0.025 * Math.max(0.5, Math.min(2, dt / FIXED));
    for (const side of ["L", "R"]) {
      const fo = ctl.foot && ctl.foot[side];
      if (fo && fo.swing) continue;
      if (ctl.free["foot" + side]) continue;
      const tgt = S.plant[side] || fo;
      if (!tgt) continue;
      const foot = bodies.get("foot" + side);
      const fp = foot.rb.translation();
      if (fp.y - pose.y > 0.17) continue;
      const dx = tgt.x - fp.x, dz = tgt.z - fp.z;
      const d = Math.hypot(dx, dz);
      const roll = fo && fo.roll || 0;
      const dy = pose.y + 0.045 * ST + 0.1 * ST * Math.abs(Math.sin(roll)) - fp.y;
      if (d < 1e-4 && Math.abs(dy) < 1e-4) continue;
      const k = Math.min(0.7, cap / Math.max(d, 1e-4));
      const ky = Math.min(0.7, cap / Math.max(1e-4, Math.abs(dy)));
      foot.rb.setTranslation({ x: fp.x + dx * k, y: fp.y + dy * ky, z: fp.z + dz * k }, true);
      const v = foot.rb.linvel();
      foot.rb.setLinvel({ x: v.x * 0.2, y: v.y, z: v.z * 0.2 }, true);
      const bone = linkOf.get("foot" + side);
      if (bone) {
        const qTgt = roll ? qMul(yawQ, quatFromAxisAngle({ x: 1, y: 0, z: 0 }, roll)) : yawQ;
        const qc = qMul(qTgt, qConj(foot.rb.rotation()));
        const ang = 2 * Math.acos(Math.max(-1, Math.min(1, Math.abs(qc.w))));
        if (ang > 1e-3) {
          const sgn = qc.w < 0 ? -1 : 1;
          const sl = Math.hypot(qc.x, qc.y, qc.z) || 1;
          turnAbout(foot, bone.self, { x: sgn * qc.x / sl, y: sgn * qc.y / sl, z: sgn * qc.z / sl }, Math.min(ang * 0.6, 0.18), true);
        }
      }
    }
  }
  function applyBones() {
    for (const bone of bones) {
      const { a, b } = bone;
      const da = axisOf(a.rb.rotation(), { x: 0, y: 0, z: 0 });
      const db = axisOf(b.rb.rotation(), { x: 0, y: 0, z: 0 });
      const ang = angleTo(da, db);
      const extra = ctl.limit && ctl.limit[bone.name] ? ctl.limit[bone.name] : 0;
      const lim = bone.limit + extra;
      bone.over = 0;
      if (bone.st) {
        swingTwistPD(bone);
        if (bone.name[0] === "s" && bone.name[1] === "h")
          bone.over = Math.max(bone.overSwing || 0, bone.overTwist || 0);
      }
      const h = HINGE[bone.name];
      if (h && bone.rigid) {
        elbowStop(bone);
      } else if (h && extra < 0.5 && HINGE_GAIN > 0 && !(S.phase === "recover" && S.riseT > ctl.riseHold && !HINGE_BLEND)) {
        const qa = a.rb.rotation();
        const v = rotVec(qConj(qa), db);
        const th = Math.acos(Math.max(-1, Math.min(1, v.y)));
        const ph = Math.atan2(v.x, h.fold * v.z);
        const oh = th - h.hyp, ol = Math.abs(ph) - h.phi;
        const blendUp0 = S.phase === "recover" && S.riseT > ctl.riseHold;
        if (oh > 0 && ol > 0) {
          const dTh = oh, dPh = Math.sin(th) * ol;
          const t = { x: v.x, y: v.y, z: v.z };
          let over;
          if (dPh <= dTh) {
            const p2 = Math.sign(ph) * h.phi, st = Math.sin(th);
            t.x = st * Math.sin(p2);
            t.z = h.fold * st * Math.cos(p2);
            t.y = Math.cos(th);
            over = dPh;
          } else {
            const st = Math.sin(h.hyp);
            t.x = st * Math.sin(ph);
            t.z = h.fold * st * Math.cos(ph);
            t.y = Math.cos(h.hyp);
            over = dTh;
          }
          const skipSide = blendUp0 && dPh <= dTh;
          const tw = rotVec(qa, t);
          const c = V.cross(db, tw);
          const l = Math.hypot(c.x, c.y, c.z);
          if (l > 1e-6 && !skipSide) {
            _axis.x = c.x / l;
            _axis.y = c.y / l;
            _axis.z = c.z / l;
            const wb = b.rb.angvel(), wa = a.rb.angvel();
            const d = (wb.x - wa.x) * _axis.x + (wb.y - wa.y) * _axis.y + (wb.z - wa.z) * _axis.z;
            const blendUp = S.phase === "recover" && S.riseT > ctl.riseHold;
            if (!blendUp) kick(a, b, _axis, d < 0 ? -d * 0.85 : 0);
            if (d < 0 && !blendUp && dPh > dTh) bone.jolt = Math.max(bone.jolt || 0, -d);
            const fix = blendUp && HINGE_BLEND > 1 ? over : Math.min(over, HINGE_GAIN * (h.gain || 1) * FIXED);
            if (fix > 1e-4) turnAbout(b, bone.self, _axis, fix, blendUp && HINGE_BLEND > 2);
            bone.over = over;
          }
        }
      }
      const o = bone.over;
      if (!bone.rigid) {
        const gripHeld = ctl.gripPart && ctl.gripPart.slice(-1) === bone.name.slice(-1) && /^(uarm|farm|hand)/.test(ctl.gripPart);
        if (gripHeld && o > 0.1 && S.phase !== "recover" && S.phase !== "falling") bone.strain = (bone.strain || 0) + (o - 0.1) * FIXED;
        else bone.strain = (bone.strain || 0) * (1 - FIXED * 3);
        bone.peak = Math.max((bone.peak || 0) * (1 - FIXED * 2), o);
      }
      bone.joltNow = bone.jolt || 0;
      bone.jolt = 0;
    }
  }
  function jointStrain() {
    const out = {};
    for (const bone of bones) if (HINGE[bone.name] || /^sh/.test(bone.name)) out[bone.name] = { over: bone.over || 0, strain: bone.strain || 0, peak: bone.peak || 0, jolt: bone.joltNow || 0, sideSpin: bone.sideSpin || 0 };
    return out;
  }
  const qm = (a, b) => ({
    x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
    w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z
  });
  function applyDrives(dt) {
    if (S.phase === "stance" && residualFn) residualFn(dt);
    const seiz = ctl.seizure && ctl.seizure.t > 0 ? ctl.seizure : null;
    const limp = S.phase === "limp" && !seiz;
    const falling = S.phase === "falling";
    const fallK = falling ? Math.max(0.12, 1 - (S.fallT || 0) / 0.45) : 1;
    const legT = { L: limp ? null : legIK("L"), R: limp ? null : legIK("R") };
    const stage = getupStageId();
    const headRel = (bodies.get("head").rb.translation().y - pose.y) / ST;
    for (const b of list) {
      const spec = b.spec;
      const isLeg = /^(thigh|shin|foot)/.test(spec.id);
      const isArm = /^(uarm|farm|hand)/.test(spec.id);
      let muscle = limp ? ctl.limpMotor ? ctl.limpMotor[spec.id] || 0 : 0 : ctl.motor[spec.id] !== void 0 ? ctl.motor[spec.id] : 1;
      if (falling && isLeg) muscle = Math.max(muscle, fallK);
      if (falling && (S.downT > 0 || S.dead))
        muscle *= Math.max(0.1, 0.55 - (S.fallT || 0) * 0.55);
      if (stage && isLeg) muscle = Math.max(muscle, stage === "roll" ? 0.5 : stage === "all4" ? 0.8 : 0.9);
      if (stage && (spec.id === "head" || spec.id === "chest")) muscle = Math.max(muscle, 0.75);
      if (stage && stage !== "rise" && isArm) muscle = Math.max(muscle, 0.85);
      if (S.yanked && !S.held && !isLeg) muscle *= 0.6;
      if (limp && !seiz && !S.held && !S.yanked)
        muscle = cfg.passiveCompliance != null ? cfg.passiveCompliance : PASSIVE_COMPLIANCE;
      const dangle = ctl.dangle && ctl.dangle[spec.id] !== void 0 ? ctl.dangle[spec.id] : null;
      if (seiz) {
        const want = isArm ? 1 : isLeg ? 0.8 : spec.id === "chest" ? 0.7 : spec.id === "head" ? 0.6 : muscle;
        muscle = Math.max(muscle, want);
      }
      if (dangle !== null) muscle = Math.min(muscle, dangle);
      const legSide = /^(thigh|shin)/.test(spec.id) ? spec.id.slice(-1) : null;
      const lt = legSide ? legT[legSide] : null;
      const footSide = spec.id === "footL" ? "L" : spec.id === "footR" ? "R" : null;
      const fo = footSide && ctl.foot ? ctl.foot[footSide] : null;
      let target = b.qT;
      if (fo && fo.roll) target = qMul(b.qT, quatFromAxisAngle({ x: 1, y: 0, z: 0 }, fo.roll));
      if (footSide && fo && fo.walk && (fo.swing || fo.roll) && S.phase === "stance" && S.hitT <= 0 && !(ctl.free && ctl.free[spec.id]) && !((ctl.limit && ctl.limit["an" + footSide] || 0) >= 0.5))
        muscle = Math.max(muscle, 0.9);
      if (lt) {
        const dir = spec.id[0] === "t" ? lt.thighDir : lt.shinDir;
        if (S.phase === "recover") {
          const parB = spec.id[0] === "t" ? bodies.get("pelvis") : bodies.get("thigh" + legSide);
          const pQ = parB ? parB.rb.rotation() : yawQ;
          const lv = rotVec(qConj(pQ), dir);
          target = qm(qMul(pQ, quatDownTo(lv.x, lv.y, lv.z)), b.qT0);
        } else {
          const cy = Math.cos(pose.yaw), sy = Math.sin(pose.yaw);
          const lxd = dir.x * cy - dir.z * sy, lzd = dir.x * sy + dir.z * cy;
          target = cfg.legYawFix === false ? qm(quatDownTo(dir.x, dir.y, dir.z), b.qT0) : qm(qMul(yawQ, quatDownTo(lxd, dir.y, lzd)), b.qT0);
        }
      } else if (limp && legSide) {
        const parB = spec.id[0] === "t" ? bodies.get("pelvis") : bodies.get("thigh" + legSide);
        const pQ = parB ? parB.rb.rotation() : yawQ;
        target = qMul(pQ, b.qT0);
      }
      if (seiz && isArm) {
        const sgn = spec.id.endsWith("L") ? 1 : -1;
        const ext = seiz.asym > 0 === sgn > 0;
        const dir = spec.id[0] === "u" ? ext ? { x: 0.34 * sgn, y: 0.62, z: -0.7 } : { x: 0.62 * sgn, y: 0.22, z: -0.75 } : spec.id[0] === "f" ? ext ? { x: 0.1 * sgn, y: 0.95, z: -0.28 } : { x: -0.62 * sgn, y: 0.42, z: 0.66 } : { x: 0.05 * sgn, y: 0.55, z: -0.83 };
        target = qMul(yawQ, quatDownTo(dir.x, dir.y, dir.z));
      }
      if (stage && isArm) {
        const sgn = spec.id.endsWith("L") ? 1 : -1;
        const u = spec.id[0] === "u", f = spec.id[0] === "f";
        let dir = null;
        if (stage === "roll") {
          dir = u ? { x: 0.3 * sgn, y: -0.7, z: -0.6 } : f ? { x: 0.4 * sgn, y: -0.55, z: -0.7 } : { x: 0.2 * sgn, y: -0.6, z: -0.75 };
        } else if (stage === "all4") {
          dir = u ? { x: 0.1 * sgn, y: -0.95, z: -0.3 } : f ? { x: 0.04 * sgn, y: -0.99, z: -0.12 } : { x: 0.03 * sgn, y: -0.95, z: -0.3 };
        } else if (stage === "plant") {
          const down = sgn > 0;
          dir = u ? down ? { x: 0.14 * sgn, y: -0.92, z: -0.35 } : { x: 0.25 * sgn, y: -0.45, z: -0.85 } : f ? down ? { x: 0.05 * sgn, y: -0.98, z: -0.18 } : { x: 0.15 * sgn, y: -0.15, z: -0.97 } : down ? { x: 0.04 * sgn, y: -0.92, z: -0.38 } : { x: 0.08 * sgn, y: -0.55, z: -0.82 };
        } else if (stage === "rise") {
          const up = headRel > 1.45;
          dir = u ? { x: 0.4 * sgn, y: -0.55, z: -0.73 } : f ? up ? { x: 0.3 * sgn, y: 0.62, z: -0.72 } : { x: 0.3 * sgn, y: 0.3, z: -0.9 } : up ? { x: 0.1 * sgn, y: 0.8, z: -0.59 } : { x: 0.1 * sgn, y: 0.45, z: -0.88 };
        }
        if (dir) target = qMul(yawQ, quatDownTo(dir.x, dir.y, dir.z));
      }
      if (S.phase === "stance" && ctl.residual) {
        const ra = +ctl.residual[spec.id] || 0;
        if (ra) target = qMul(target, quatFromAxisAngle({ x: 1, y: 0, z: 0 }, Math.max(-0.3, Math.min(0.3, ra))));
      }
      const d = qDelta(b.rb.rotation(), target);
      const w = b.rb.angvel();
      const postArm = !!isArm && !!ctl.handTarget && (S.phase === "stance" || S.phase === "falling" || S.phase === "limp");
      let mTone = muscle;
      if (S.grabbed && S.grabLimb && !S.held && (spec.id === "pelvis" || spec.id === "chest" || spec.id === "head")) mTone *= 0.3;
      let s = mTone * b.weaken * (1 - 0.35 * R.fatigue) * S.tone * (S.held ? 0.25 : 1);
      if (postArm) s = Math.max(s, 0.8);
      const k = Math.min(isLeg ? 60 : 30, spec.kp * 0.2 * cfg.driveScale);
      const blend = Math.min(isArm ? 0.5 : 0.9, k * dt * 8) * s;
      if (blend > 0) {
        const tx = d.x * d.ang * k, ty = d.y * d.ang * k, tz = d.z * d.ang * k;
        const l = Math.hypot(tx, ty, tz);
        const cap = postArm ? 24 : Math.min(
          spec.tmax * 0.4,
          spec.id === "head" ? 20 : spec.id === "chest" || spec.id === "pelvis" ? 8 : isLeg ? 24 : 16
        );
        const f = l > cap ? cap / l : 1;
        let nx = w.x + (tx * f - w.x) * blend;
        let ny = w.y + (ty * f - w.y) * blend;
        let nz = w.z + (tz * f - w.z) * blend;
        if (seiz) {
          const tr = 2.6 * (seiz.gain || 1);
          nx += (RAND() - 0.5) * tr;
          ny += (RAND() - 0.5) * tr * 0.4;
          nz += (RAND() - 0.5) * tr;
        }
        const link = linkOf.get(spec.id);
        if (link) {
          const pa = link.a.rb.translation(), qa = link.a.rb.rotation();
          const ra = rotVec(qa, link.par);
          const p = b.rb.translation();
          const rx = p.x - (pa.x + ra.x), ry = p.y - (pa.y + ra.y), rz = p.z - (pa.z + ra.z);
          const dwx = nx - w.x, dwy = ny - w.y, dwz = nz - w.z;
          const v = b.rb.linvel();
          let ax = dwy * rz - dwz * ry, ay = dwz * rx - dwx * rz, az = dwx * ry - dwy * rx;
          const al = Math.hypot(ax, ay, az), LINK_MAX = 1.8;
          if (al > LINK_MAX) {
            const s2 = LINK_MAX / al;
            ax *= s2;
            ay *= s2;
            az *= s2;
          }
          b.rb.setLinvel({ x: v.x + ax, y: v.y + ay, z: v.z + az }, true);
        }
        b.rb.setAngvel({ x: nx, y: ny, z: nz }, true);
      }
      if (b.weaken < 1 && (S.phase === "stance" || S.phase === "recover" || falling && S.downT <= 0 && !S.dead))
        b.weaken = Math.min(1, b.weaken + dt * 2.6);
    }
  }
  const POST_SPIN = 18, POST_GAIN = 16;
  function postArmDrive() {
    const ht = ctl.handTarget;
    if (!ht) return;
    if (!(S.phase === "stance" || S.phase === "falling" || S.phase === "limp")) return;
    if (S.held || S.yanked || S.grabbed || S.lifted) return;
    if (ctl.seizure && ctl.seizure.t > 0) return;
    const ch = bodies.get("chest");
    if (!ch) return;
    const cp = ch.rb.translation(), cq = ch.rb.rotation(), cv = ch.rb.linvel(), cw = ch.rb.angvel();
    for (const side of [1, -1]) {
      const key = side > 0 ? "L" : "R";
      const t = ht[key];
      if (!t) continue;
      const ua = bodies.get("uarm" + key), fa = bodies.get("farm" + key), hd = bodies.get("hand" + key);
      const lf = linkOf.get("farm" + key), lh = linkOf.get("hand" + key);
      if (!ua || !fa || !hd || !lf || !lh) continue;
      const so = rotVec(cq, { x: (side > 0 ? 0.19 : -0.19) * ST, y: 0.17 * ST, z: 0 });
      const sp = { x: cp.x + so.x, y: cp.y + so.y, z: cp.z + so.z };
      const av = {
        x: cv.x + cw.y * so.z - cw.z * so.y,
        y: cv.y + cw.z * so.x - cw.x * so.z,
        z: cv.z + cw.x * so.y - cw.y * so.x
      };
      let dx = t.x - sp.x, dy = t.y - sp.y, dz = t.z - sp.z;
      const dl = Math.hypot(dx, dy, dz) || 1e-4;
      dx /= dl;
      dy /= dl;
      dz /= dl;
      const hp = hd.rb.translation();
      let ax = hp.x - sp.x, ay = hp.y - sp.y, az = hp.z - sp.z;
      const al = Math.hypot(ax, ay, az) || 1e-4;
      ax /= al;
      ay /= al;
      az /= al;
      const cx = ay * dz - az * dy, cy = az * dx - ax * dz, cz = ax * dy - ay * dx;
      const cl = Math.hypot(cx, cy, cz);
      const ang = Math.acos(Math.max(-1, Math.min(1, ax * dx + ay * dy + az * dz)));
      let Wx = 0, Wy = 0, Wz = 0;
      if (cl > 1e-4 && ang > 0.015) {
        const rate = Math.min(POST_SPIN, ang * POST_GAIN);
        Wx = cx / cl * rate;
        Wy = cy / cl * rate;
        Wz = cz / cl * rate;
      }
      const uq = ua.rb.rotation();
      const hx = rotVec(uq, { x: 1, y: 0, z: 0 });
      const vY = rotVec(qMul(qConj(uq), fa.rb.rotation()), { x: 0, y: 1, z: 0 });
      const fold = Math.atan2(vY.z, vY.y);
      const unfold = fold > 0.02 ? Math.min(POST_SPIN, fold * POST_GAIN) : 0;
      const pu = ua.rb.translation();
      const ep = { x: pu.x + rotVec(uq, lf.par).x, y: pu.y + rotVec(uq, lf.par).y, z: pu.z + rotVec(uq, lf.par).z };
      ua.rb.setAngvel({ x: Wx, y: Wy, z: Wz }, true);
      ua.rb.setLinvel({
        x: av.x + Wy * (pu.y - sp.y) - Wz * (pu.z - sp.z),
        y: av.y + Wz * (pu.x - sp.x) - Wx * (pu.z - sp.z),
        z: av.z + Wx * (pu.y - sp.y) - Wy * (pu.x - sp.x)
      }, true);
      const ew = { x: Wx - hx.x * unfold, y: Wy - hx.y * unfold, z: Wz - hx.z * unfold };
      const vE = {
        x: av.x + Wy * (ep.y - sp.y) - Wz * (ep.z - sp.z),
        y: av.y + Wz * (ep.x - sp.x) - Wx * (ep.z - sp.z),
        z: av.z + Wx * (ep.y - sp.y) - Wy * (ep.x - sp.x)
      };
      const pf = fa.rb.translation();
      fa.rb.setAngvel(ew, true);
      fa.rb.setLinvel({
        x: vE.x + ew.y * (pf.z - ep.z) - ew.z * (pf.y - ep.y),
        y: vE.y + ew.z * (pf.x - ep.x) - ew.x * (pf.z - ep.z),
        z: vE.z + ew.x * (pf.y - ep.y) - ew.y * (pf.x - ep.x)
      }, true);
      const woff = rotVec(fa.rb.rotation(), lh.par);
      const wp = { x: pf.x + woff.x, y: pf.y + woff.y, z: pf.z + woff.z };
      const vW = {
        x: vE.x + ew.y * (wp.z - ep.z) - ew.z * (wp.y - ep.y),
        y: vE.y + ew.z * (wp.x - ep.x) - ew.x * (wp.z - ep.z),
        z: vE.z + ew.x * (wp.y - ep.y) - ew.y * (wp.x - ep.x)
      };
      const ph = hd.rb.translation();
      hd.rb.setAngvel(ew, true);
      hd.rb.setLinvel({
        x: vW.x + ew.y * (ph.z - wp.z) - ew.z * (ph.y - wp.y),
        y: vW.y + ew.z * (ph.x - wp.x) - ew.x * (ph.z - wp.z),
        z: vW.z + ew.x * (ph.y - wp.y) - ew.y * (ph.x - wp.x)
      }, true);
    }
  }
  const _kneeAxis = { x: 0, y: 0, z: 0 };
  const KEEN = +(globalThis.process?.env?.KEEN ?? 24);
  function spinAbout(body, point, ax, ang) {
    const sh = Math.sin(ang / 2), co = Math.cos(ang / 2);
    const qc = { x: ax.x * sh, y: ax.y * sh, z: ax.z * sh, w: co };
    const q = body.rb.rotation(), p = body.rb.translation();
    const nq = qMul(qc, q);
    const l = Math.hypot(nq.x, nq.y, nq.z, nq.w) || 1;
    const r = rotVec(qc, { x: p.x - point.x, y: p.y - point.y, z: p.z - point.z });
    body.rb.setRotation({ x: nq.x / l, y: nq.y / l, z: nq.z / l, w: nq.w / l }, true);
    body.rb.setTranslation({ x: point.x + r.x, y: point.y + r.y, z: point.z + r.z }, true);
  }
  function kneeStop() {
    for (const bone of bones) {
      const h = HINGE[bone.name];
      if (!h || bone.name !== "knL" && bone.name !== "knR") continue;
      if (S.phase === "limp") continue;
      const extra = ctl.limit && ctl.limit[bone.name] ? ctl.limit[bone.name] : 0;
      if (extra >= 0.5) continue;
      const qa = bone.a.rb.rotation(), qb = bone.b.rb.rotation();
      const v = rotVec(qConj(qa), rotVec(qb, { x: 0, y: 1, z: 0 }));
      const th = Math.acos(Math.max(-1, Math.min(1, v.y)));
      const ph = Math.atan2(v.x, h.fold * v.z);
      const oth = th - h.hyp, oph = Math.abs(ph) - h.phi;
      if (!(oth > 0 && oph > 0)) continue;
      const dTh = oth, dPh = Math.sin(th) * oph;
      const t = { x: v.x, y: v.y, z: v.z };
      let over;
      if (dPh <= dTh) {
        const p2 = Math.sign(ph) * h.phi, st = Math.sin(th);
        t.x = st * Math.sin(p2);
        t.z = h.fold * st * Math.cos(p2);
        t.y = Math.cos(th);
        over = dPh;
      } else {
        const st = Math.sin(h.hyp);
        t.x = st * Math.sin(ph);
        t.z = h.fold * st * Math.cos(ph);
        t.y = Math.cos(h.hyp);
        over = dTh;
      }
      const db = rotVec(qb, { x: 0, y: 1, z: 0 });
      const tw = rotVec(qa, t);
      const c = V.cross(db, tw);
      const l = Math.hypot(c.x, c.y, c.z);
      if (l < 1e-6) continue;
      _kneeAxis.x = c.x / l;
      _kneeAxis.y = c.y / l;
      _kneeAxis.z = c.z / l;
      const wb = bone.b.rb.angvel(), wa = bone.a.rb.angvel();
      const along = (wb.x - wa.x) * _kneeAxis.x + (wb.y - wa.y) * _kneeAxis.y + (wb.z - wa.z) * _kneeAxis.z;
      if (along < 0) kick(bone.a, bone.b, _kneeAxis, -along);
      if (S.phase !== "stance" && S.phase !== "falling" && S.phase !== "recover") continue;
      const wb2 = bone.b.rb.angvel();
      const back = Math.min(KEEN, (over + 0.05) / Math.max(FIXED, 1e-3) * 0.35);
      bone.b.rb.setAngvel({
        x: wb2.x + _kneeAxis.x * back,
        y: wb2.y + _kneeAxis.y * back,
        z: wb2.z + _kneeAxis.z * back
      }, true);
      const footB = bodies.get("foot" + bone.name.slice(-1));
      if (footB) {
        const wf = footB.rb.angvel(), fb = Math.min(back, KEEN * 0.7);
        footB.rb.setAngvel({ x: wf.x + _kneeAxis.x * fb, y: wf.y + _kneeAxis.y * fb, z: wf.z + _kneeAxis.z * fb }, true);
      }
      S.plant[bone.name.slice(-1)] = null;
    }
  }
  function isGaitWalking() {
    const e = brain && brain.E;
    return !!(e && e.walking && S.phase === "stance" && !S.held && !S.grabbed && !S.yanked && !S.lifted && S.hitT <= 0 && (S.balance == null || S.balance > 0.9) && (e.poseSpeed || 0) >= 0.08 && !(e.disturbedT > 0));
  }
  function gaitFootTarget(side) {
    const fo = ctl.foot && ctl.foot[side];
    if (!fo || !fo.swing || !fo.walk || !isGaitWalking()) return fo;
    const lead = Math.min(0.38, 0.95 * Math.max(0, (brain.E.poseSpeed || 0) - 1.15)) * ST;
    return Object.assign({}, fo, {
      x: fo.x - Math.sin(pose.yaw) * lead,
      z: fo.z - Math.cos(pose.yaw) * lead
    });
  }
  function applyBalance() {
    const pelvis = bodies.get("pelvis");
    const up = upOf(pelvis);
    const err = angleTo(up, _up);
    S.tilt = err;
    const walkNow = isGaitWalking();
    const uprightGain = S.phase === "stance" ? 1 : cfg.knockdownUprightRecoverGain ?? KNOCKDOWN_UPRIGHT_RECOVER_GAIN;
    if (S.phase === "stance" && err > 1e-4 && S.hitT <= 0) {
      const axis = V.norm(V.cross(up, _up));
      const w = pelvis.rb.angvel();
      const k = (walkNow ? 15 : 7) * cfg.balanceScale * uprightGain;
      const blend = Math.min(0.5, k * FIXED) * (S.phase === "stance" ? 1 : 0.5);
      pelvis.rb.setAngvel({
        x: w.x + (axis.x * err * k - w.x) * blend,
        // The balance servo owns roll/pitch only; yaw remains a free physical DOF.
        y: w.y,
        z: w.z + (axis.z * err * k - w.z) * blend
      }, true);
    }
    if (S.phase === "stance" && !S.held && !S.lifted && !(S.grabbed && S.grabLimb) && S.hitT <= 0) {
      const bal = Math.max(0, Math.min(1, S.balance == null ? 1 : S.balance));
      const bScale = bal * (ctl.stance == null ? 1 : ctl.stance) * (S.grabbed ? 0.5 : 1);
      for (const [id, sideK, half] of [["chest", 1, false], ["head", 0.5, true]]) {
        const b = bodies.get(id);
        if (!b) continue;
        const ub = upOf(b);
        const eb = angleTo(ub, _up);
        if (eb < 1e-4) continue;
        const ax = V.norm(V.cross(ub, _up));
        const wb = b.rb.angvel();
        const kk = (walkNow ? Math.min(14, eb * 10) : Math.min(8, eb * 6)) * sideK;
        const bl = Math.min(walkNow ? 0.45 : 0.4, (walkNow ? 0.55 : 0.35) * bScale * 8 * FIXED);
        b.rb.setAngvel({
          x: wb.x + (ax.x * kk - wb.x) * bl,
          y: wb.y,
          z: wb.z + (ax.z * kk - wb.z) * bl
        }, true);
      }
    }
    let cx = 0, cy = 0, cz = 0, m = 0;
    for (const b of list) {
      const p = b.rb.translation();
      cx += p.x * b.spec.mass;
      cy += p.y * b.spec.mass;
      cz += p.z * b.spec.mass;
      m += b.spec.mass;
    }
    cx /= m;
    cy /= m;
    cz /= m;
    const fl = bodies.get("footL").rb.translation();
    const fr = bodies.get("footR").rb.translation();
    const sx = (fl.x + fr.x) / 2, sz = (fl.z + fr.z) / 2;
    S.comOffset = Math.hypot(sx - cx, sz - cz);
    S.comY = cy;
    if (err < 0.55 && cfg.support !== false && S.hitT <= 0 && S.sit < 0.5) {
      const p = pelvis.rb.translation();
      const v = pelvis.rb.linvel();
      const s = cfg.balanceScale;
      const gain = 2.6 * s, maxV = 1.4 * s;
      const want = (a) => Math.max(-maxV, Math.min(maxV, a * gain));
      const be = brain && brain.E;
      const cpErr = be && be.cpErr ? be.cpErr : 0;
      const offFeet = cpErr > 0.04 || S.comOffset > 0.12;
      const blend = Math.min(0.3, 5 * FIXED) * (offFeet ? 0.15 : 1) * (S.held || S.lifted ? 0 : 1) * (S.grabbed ? 0.1 : 1) * (S.yanked ? 0.05 : 1);
      pelvis.rb.setLinvel({
        x: v.x + (want(sx - p.x) - v.x) * blend,
        y: v.y,
        z: v.z + (want(sz - p.z) - v.z) * blend
      }, true);
    }
  }
  const MAX_SPEED = 8, MAX_SPEED_HAND = 12, MAX_SPIN = 18, MAX_SPIN_HEAD = 48, MAX_UP = 3;
  const CALM_SPEED = 3.5, CALM_HAND = 5.5, CALM_SPIN = 11, CALM_SPIN_HEAD = 18;
  function isDown() {
    const pelY = bodies.get("pelvis").rb.translation().y - pose.y;
    const headY = bodies.get("head").rb.translation().y - pose.y;
    return pelY < 0.45 * ST || headY < 0.55 * ST || (S.koT || 0) > 1.2;
  }
  function clampVelocities() {
    const calm = S.hitT <= 0 && !S.held && !S.yanked && (ctl.sit || 0) <= 0 && S.sit <= 0.5 && (S.phase === "stance" || S.phase === "recover");
    const rising = S.phase === "recover" && !S.held && !S.yanked;
    const koSettle = S.phase === "limp" && (S.downT > 0 || S.dead) && !S.held && !S.yanked && isDown();
    const _hpv = S.held && !S.yanked ? bodies.get("pelvis").rb.linvel() : null;
    const heldSpinCap = _hpv && Math.hypot(_hpv.x, _hpv.y, _hpv.z) < 4 ? 10 : null;
    {
      const pelYawRb = bodies.get("pelvis");
      let wyMax = 0;
      if (S.phase === "falling" || S.phase === "limp" && !S.held && !S.yanked) wyMax = cfg.knockdownYawRate;
      else if (S.phase === "stance" && (S.offT > 0 || S.hitT > 0 || (S.lastImpulse || 0) > 0)) wyMax = cfg.shoveYawRate;
      if (wyMax > 0) {
        const pw = pelYawRb.rb.angvel();
        if (Math.abs(pw.y) > wyMax) pelYawRb.rb.setAngvel({ x: pw.x, y: Math.sign(pw.y) * wyMax, z: pw.z }, true);
      }
    }
    for (const b of list) {
      const id = b.spec.id;
      const fast = /^hand|^farm/.test(id);
      let spinMax = koSettle ? 0.25 : S.phase === "limp" && !S.held && !S.yanked ? 10 : S.phase === "falling" && !S.held && !S.yanked && id !== "head" ? 14 : id === "head" ? rising ? 6 : calm ? CALM_SPIN_HEAD : MAX_SPIN_HEAD : id === "chest" ? rising ? 3 : calm || S.phase === "limp" ? 8 : 30 : rising ? 3.2 : calm ? CALM_SPIN : MAX_SPIN;
      if (heldSpinCap && spinMax > heldSpinCap) spinMax = heldSpinCap;
      const v = b.rb.linvel();
      if (!Number.isFinite(v.x + v.y + v.z)) {
        b.rb.setLinvel({ x: 0, y: 0, z: 0 }, true);
        b.rb.setAngvel({ x: 0, y: 0, z: 0 }, true);
        continue;
      }
      const sp = Math.hypot(v.x, v.y, v.z);
      const limpCap = S.phase === "limp" && !S.held && !S.yanked ? 6.5 : Infinity;
      let cap = Math.min(limpCap, fast ? calm ? CALM_HAND : MAX_SPEED_HAND : calm ? CALM_SPEED : MAX_SPEED);
      if (calm && /^foot/.test(id) && isGaitWalking() && (brain.E.poseSpeed || 0) > 1.5) {
        const fo = ctl.foot && ctl.foot[id.slice(-1)];
        if (fo && fo.swing && fo.walk) cap = Math.max(cap, (brain.E.poseSpeed || 0) * 3.6);
      }
      if (sp > cap) {
        const s = cap / sp;
        b.rb.setLinvel({ x: v.x * s, y: v.y * s, z: v.z * s }, true);
      } else if (!S.held && !fast && v.y > MAX_UP) b.rb.setLinvel({ x: v.x, y: MAX_UP, z: v.z }, true);
      const w = b.rb.angvel();
      const ws = Math.hypot(w.x, w.y, w.z);
      if (ws > spinMax) {
        const s = spinMax / ws;
        b.rb.setAngvel({ x: w.x * s, y: w.y * s, z: w.z * s }, true);
      }
    }
    if (!S.held && !S.yanked) {
      const pel = bodies.get("pelvis");
      const maxY = pose.y + 1.12 * ST;
      const p = pel.rb.translation();
      if (p.y > maxY) {
        pel.rb.setTranslation({ x: p.x, y: maxY, z: p.z }, true);
        const pv = pel.rb.linvel();
        if (pv.y > 0) pel.rb.setLinvel({ x: pv.x, y: 0, z: pv.z }, true);
        S.groundStops = (S.groundStops || 0) + 1;
      }
    }
  }
  let brain = null;
  function setBrain(b) {
    brain = b;
  }
  function lowPelvis() {
    return (bodies.get("pelvis").rb.translation().y - pose.y) / ST < 0.55;
  }
  function bodyMomentum() {
    let px = 0, py = 0, pz = 0;
    for (const b of list) {
      const v = b.rb.linvel(), m = b.mass || (b.mass = b.rb.mass());
      px += v.x * m;
      py += v.y * m;
      pz += v.z * m;
    }
    return { x: px, y: py, z: pz };
  }
  function prepare(dt) {
    const conserve = cfg.conserveMomentum !== false && !S.held && !S.lifted && !S.yanked && !S.grabbed && (S.phase === "falling" || S.phase === "limp" || S.phase === "recover" && lowPelvis());
    const P0 = conserve ? bodyMomentum() : null;
    S._extJ = null;
    S._tickP = P0;
    prepareInner(dt);
    if (!conserve || S.freeze > 0) return;
    const P1 = bodyMomentum(), ext = S._extJ || { x: 0, y: 0, z: 0 };
    let M = 0;
    for (const b of list) M += b.mass;
    const ex = (P1.x - P0.x - ext.x) / M, ez = (P1.z - P0.z - ext.z) / M;
    let ey = (P1.y - P0.y - ext.y) / M;
    if (S.phase === "recover" || ey < 0) ey = 0;
    if (Math.abs(ex) + Math.abs(ey) + Math.abs(ez) < 1e-6) return;
    for (const b of list) {
      const v = b.rb.linvel();
      b.rb.setLinvel({ x: v.x - ex, y: v.y - ey, z: v.z - ez }, true);
    }
    S.momentumFix = (S.momentumFix || 0) + Math.hypot(ex, ez) * M;
  }
  function prepareInner(dt) {
    const liftNow = !!(S.lifted || S.held);
    if (liftNow) S._wasLifted = true;
    else if (S._wasLifted) {
      S._wasLifted = false;
      S.landT = 0.25;
      const pv = bodies.get("pelvis").rb.linvel();
      if (Math.hypot(pv.x, pv.z) > 0.8) S.balance = Math.min(S.balance == null ? 1 : S.balance, 0.6);
    }
    if (S.landT > 0) S.landT = Math.max(0, S.landT - dt);
    if (S.freeze > 0) {
      S.freeze -= dt;
      for (const b of list) {
        b.rb.setLinvel({ x: 0, y: 0, z: 0 }, true);
        b.rb.setAngvel({ x: 0, y: 0, z: 0 }, true);
      }
      if (S.freeze <= 0 && S.frozenV) {
        for (let i = 0; i < list.length; i++) {
          const fv = S.frozenV[i];
          if (!fv) continue;
          list[i].rb.setLinvel(fv.v, true);
          list[i].rb.setAngvel(fv.w, true);
        }
        if (S.frozenHeavy && S.frozenId) {
          const hit = bodies.get(S.frozenId);
          if (hit) {
            const v = hit.rb.linvel();
            hit.rb.setLinvel({ x: v.x * 1.15, y: v.y * 1.15, z: v.z * 1.15 }, true);
          }
        }
        S.frozenV = null;
        S.frozenHeavy = false;
        S.frozenId = null;
      }
    } else lagStep(dt);
    if (S.collapseT >= 0) collapseStep(dt);
    if (brain) brain.step(dt);
    {
      const wantDrag = S.phase === "limp" || S.phase === "falling" && S.downT > 0 || S.dead ? DOWNED_ANGULAR_DRAG : cfg.angularDrag;
      if (S._dragNow !== wantDrag) {
        S._dragNow = wantDrag;
        for (const b of list) if (b.rb.setAngularDamping) b.rb.setAngularDamping(wantDrag);
      }
    }
    if (S.settle > 0 && !grips.size) {
      S.settle = Math.max(0, S.settle - dt);
      for (const b of list) {
        b.rb.setLinvel({ x: 0, y: 0, z: 0 }, true);
        b.rb.setAngvel({ x: 0, y: 0, z: 0 }, true);
      }
      return;
    }
    const sitWant = S.phase === "stance" ? Math.max(0, Math.min(1, ctl.sit || 0)) : 0;
    S.sit += Math.max(-dt * 1.4, Math.min(dt * 1.4, sitWant - S.sit));
    const kneelWant = S.phase === "stance" ? Math.max(0, Math.min(1, ctl.kneel || 0)) : 0;
    S.kneel = (S.kneel || 0) + Math.max(-dt * 2.2, Math.min(dt * 2.2, kneelWant - (S.kneel || 0)));
    applyRoot(dt);
    reactionStep(dt);
    projectAnchors(2);
    applyBones();
    applyDrives(dt);
    postArmDrive();
    applyBalance();
    kneeStop();
    ankleStop();
    clampVelocities();
    applyGrips(dt);
    if (S.phase === "recover" && !S.held && !S.yanked) S._preQY = bodies.get("pelvis").rb.rotation();
    else S._preQY = null;
  }
  const grips = /* @__PURE__ */ new Map();
  const GRIP_LIMB = /^(uarm|farm|hand|thigh|shin|foot)/;
  function grip(partId, target, opts) {
    const b = bodies.get(partId);
    if (!b || !target) return false;
    opts = opts || {};
    let g = grips.get(partId);
    if (!g) {
      let local = opts.local;
      if (!local) {
        const p = b.rb.translation();
        local = rotVec(
          qConj(b.rb.rotation()),
          { x: target.x - p.x, y: target.y - p.y, z: target.z - p.z }
        );
        const ll = Math.hypot(local.x, local.y, local.z), maxL = 0.22 * ST;
        if (ll > maxL) {
          const k = maxL / ll;
          local = { x: local.x * k, y: local.y * k, z: local.z * k };
        }
      }
      const str0 = opts.strengthUpper ?? opts.strength;
      g = {
        local,
        target: { ...target },
        vel: { x: 0, y: 0, z: 0 },
        // BONELAB: strength is the PLAYER's upper-body strength multiplier.
        // It sets the hand's force cap and throw momentum; body mass
        // decides whether that force lifts him. It never sets persistence.
        strength: str0 == null ? 1 : Math.max(0.1, Math.min(3, str0)),
        both: !!opts.both,
        t: 0,
        forceN: 0,
        capN: 0,
        peakHandSpeed: 0
      };
      grips.set(partId, g);
      emit("grip", { part: partId });
    }
    g.target = { x: target.x, y: target.y, z: target.z };
    if (opts.vel) g.vel = { x: opts.vel.x || 0, y: opts.vel.y || 0, z: opts.vel.z || 0 };
    const strU = opts.strengthUpper ?? opts.strength;
    if (strU != null) g.strength = Math.max(0.1, Math.min(3, strU));
    if (opts.both != null) g.both = !!opts.both;
    syncGripFlags();
    return true;
  }
  function syncGripFlags() {
    if (!grips.size) return;
    S.grabbed = true;
    const parts = [...grips.keys()];
    S.grabLimb = parts.some((p) => GRIP_LIMB.test(p));
    ctl.gripPart = parts[parts.length - 1];
    S.yanked = true;
    const feetY = Math.min(
      bodies.get("footL").rb.translation().y,
      bodies.get("footR").rb.translation().y
    ) - pose.y;
    if (!S._gripHeld && feetY > 0.16 && bodies.get("pelvis").rb.translation().y - pose.y > 1.08) S._gripHeld = true;
    else if (S._gripHeld && feetY < 0.07 && bodies.get("pelvis").rb.translation().y - pose.y < 1.02) S._gripHeld = false;
    S.held = !!S._gripHeld;
    S.lifted = !!S._gripHeld;
  }
  function releaseGrip(partId, vel) {
    const parts = partId ? [partId] : [...grips.keys()];
    let released = 0, threw = false;
    for (const p of parts) {
      if (!grips.has(p)) continue;
      const gRel = grips.get(p);
      grips.delete(p);
      released++;
      emit("grip-release", { part: p });
      const rv = vel || gRel && gRel.vel;
      if (!threw && rv && Math.hypot(rv.x || 0, rv.y || 0, rv.z || 0) > 0.35) {
        threw = true;
        let M = 0;
        for (const b2 of list) M += b2.rb.mass();
        const b = bodies.get(p);
        const lead = GRIP_LIMB.test(p) ? 0.15 : 0.4;
        const str = gRel ? gRel.strength : 1;
        const pull = gRel ? Math.min(0.3, (gRel.peakHandSpeed || 0) * 0.045) : 0;
        let factor = (0.5 + 0.38 * str + pull) * (parts.length > 1 ? 1.15 : 1) * Math.max(0.5, Math.min(1.2, 72 / M));
        factor = Math.min(1.35, factor);
        let dv = { x: (rv.x || 0) * factor, y: (rv.y || 0) * factor, z: (rv.z || 0) * factor };
        const dvCap = 4 + 3.5 * str, dvS = Math.hypot(dv.x, dv.y, dv.z);
        if (dvS > dvCap) {
          const k = dvCap / dvS;
          dv = { x: dv.x * k, y: dv.y * k, z: dv.z * k };
        }
        for (const x of list) {
          const v = x.rb.linvel();
          x.rb.setLinvel({ x: v.x + dv.x, y: v.y + dv.y, z: v.z + dv.z }, true);
        }
        if (b) {
          const v = b.rb.linvel();
          b.rb.setLinvel({ x: v.x + dv.x * lead, y: v.y + dv.y * lead, z: v.z + dv.z * lead }, true);
        }
      }
    }
    if (released && !grips.size) {
      S.grabbed = false;
      S.grabLimb = false;
      ctl.gripPart = null;
      S.held = false;
      S.lifted = false;
      S.yanked = false;
      S._gripHeld = false;
      S.landT = Math.max(S.landT || 0, 0.25);
    } else if (released) syncGripFlags();
    return released;
  }
  function gripState() {
    return [...grips.entries()].map(([part, g]) => {
      const b = bodies.get(part), p = b.rb.translation();
      const o = rotVec(b.rb.rotation(), g.local);
      const point = { x: p.x + o.x, y: p.y + o.y, z: p.z + o.z };
      return {
        part,
        target: { ...g.target },
        point,
        err: Math.hypot(g.target.x - point.x, g.target.y - point.y, g.target.z - point.z),
        strength: g.strength,
        both: g.both,
        t: g.t,
        forceN: Math.round(g.forceN || 0),
        capN: Math.round(g.capN || 0)
      };
    });
  }
  function applyGrips(dt) {
    if (!grips.size) return;
    syncGripFlags();
    let M = 0;
    for (const b of list) M += b.rb.mass();
    for (const [part, g] of grips) {
      g.t += dt;
      g.peakHandSpeed = Math.max(
        g.peakHandSpeed || 0,
        Math.hypot(g.vel.x, g.vel.y, g.vel.z)
      );
      const b = bodies.get(part);
      if (!b) continue;
      const p = b.rb.translation(), q = b.rb.rotation();
      const r = rotVec(q, g.local);
      const point = { x: p.x + r.x, y: p.y + r.y, z: p.z + r.z };
      const v = b.rb.linvel(), w = b.rb.angvel();
      const pv = {
        x: v.x + w.y * r.z - w.z * r.y,
        y: v.y + w.z * r.x - w.x * r.z,
        z: v.z + w.x * r.y - w.y * r.x
      };
      const limb = GRIP_LIMB.test(part);
      const distal = /^(hand|foot|farm|shin)/.test(part);
      const kp = 24;
      let wx = g.vel.x + (g.target.x - point.x) * kp;
      let wy = g.vel.y + (g.target.y - point.y) * kp;
      let wz = g.vel.z + (g.target.z - point.z) * kp;
      const ws = Math.hypot(wx, wy, wz), wCap = 7;
      if (ws > wCap) {
        const k = wCap / ws;
        wx *= k;
        wy *= k;
        wz *= k;
      }
      const blend = limb ? 0.7 : 0.55;
      const mEff = limb ? distal ? 16 : 24 : M;
      let jx = (wx - pv.x) * mEff * blend;
      let jy = (wy - pv.y) * mEff * blend;
      let jz = (wz - pv.z) * mEff * blend;
      const fCap = 700 * g.strength * (g.both ? 2 : 1);
      g.capN = fCap;
      const jCap = fCap * dt, jl = Math.hypot(jx, jy, jz);
      if (jl > jCap) {
        const k = jCap / jl;
        jx *= k;
        jy *= k;
        jz *= k;
      }
      g.forceN = Math.hypot(jx, jy, jz) / dt;
      const lead = limb ? distal ? 0.55 : 0.4 : 0.22;
      for (const x of list) {
        const k = (1 - lead) * x.rb.mass() / M;
        x.rb.applyImpulse({ x: jx * k, y: jy * k, z: jz * k }, true);
      }
      b.rb.applyImpulseAtPoint({ x: jx * lead, y: jy * lead, z: jz * lead }, point, true);
      const ext = S._extJ || (S._extJ = { x: 0, y: 0, z: 0 });
      ext.x += jx;
      ext.y += jy;
      ext.z += jz;
      const handSpeed = Math.hypot(g.vel.x, g.vel.y, g.vel.z);
      if (!limb && handSpeed < 1.5) {
        for (const id of ["pelvis", "chest", "head"]) {
          const tb = bodies.get(id);
          const up = axisOf(tb.rb.rotation(), { x: 0, y: 0, z: 0 });
          const errA = angleTo(up, _up);
          const w0 = tb.rb.angvel();
          if (errA > 1e-4) {
            const ax = V.norm(V.cross(up, _up));
            const kk = Math.min(10, errA * 10), bl = Math.min(0.45, dt * 14);
            tb.rb.setAngvel({
              x: w0.x + (ax.x * kk - w0.x) * bl,
              y: w0.y * 0.99,
              z: w0.z + (ax.z * kk - w0.z) * bl
            }, true);
          } else {
            tb.rb.setAngvel({ x: w0.x * 0.97, y: w0.y * 0.99, z: w0.z * 0.97 }, true);
          }
        }
      }
    }
  }
  function gripProject(dt) {
    if (!grips.size) return;
    let M = 0;
    for (const b of list) M += b.rb.mass();
    let totalCap = 0;
    for (const g of grips.values()) totalCap += 700 * g.strength * (g.both ? 2 : 1);
    const canLift = totalCap > M * 9.81 * 1.02;
    const cap = 0.025 * Math.max(0.5, Math.min(2, dt / FIXED));
    for (const [part, g] of grips) {
      if (GRIP_LIMB.test(part)) continue;
      const b = bodies.get(part);
      const p = b.rb.translation();
      const o = rotVec(b.rb.rotation(), g.local);
      let dx = (g.target.x - (p.x + o.x)) * 0.35 / grips.size;
      let dy = (g.target.y - (p.y + o.y)) * 0.35 / grips.size;
      let dz = (g.target.z - (p.z + o.z)) * 0.35 / grips.size;
      if (!canLift && dy > 0) dy = 0;
      const d = Math.hypot(dx, dy, dz);
      if (d < 1e-5) continue;
      if (d > cap) {
        const k = cap / d;
        dx *= k;
        dy *= k;
        dz *= k;
      }
      for (const x of list) {
        const xp = x.rb.translation();
        x.rb.setTranslation({ x: xp.x + dx, y: xp.y + dy, z: xp.z + dz }, true);
      }
    }
  }
  const STEP_MAX = 0.13;
  function antiTeleport() {
    if (!S.prevPos) S.prevPos = /* @__PURE__ */ new Map();
    for (const b of list) {
      const id = b.spec.id;
      const p = b.rb.translation();
      const q = S.prevPos.get(id);
      if (q) {
        const dx = p.x - q.x, dy = p.y - q.y, dz = p.z - q.z;
        const d = Math.hypot(dx, dy, dz);
        if (d > STEP_MAX) {
          const s2 = STEP_MAX / d;
          b.rb.setTranslation({ x: q.x + dx * s2, y: q.y + dy * s2, z: q.z + dz * s2 }, true);
          const v = b.rb.linvel();
          b.rb.setLinvel({ x: v.x * 0.35, y: v.y * 0.35, z: v.z * 0.35 }, true);
          S.teleports = (S.teleports || 0) + 1;
        }
      }
      S.prevPos.set(id, { x: p.x, y: p.y, z: p.z });
    }
  }
  function floorGuard() {
    if (S.lifted || S.held) return;
    const down = S.phase === "falling" || S.phase === "limp";
    const minY = down ? pose.y - 0.02 : pose.y - 0.08;
    for (const side of ["L", "R"]) {
      let lift = 0;
      for (const id of ["shin" + side, "foot" + side]) {
        const p = bodies.get(id).rb.translation();
        lift = Math.max(lift, minY - p.y);
      }
      if (lift <= 0) continue;
      for (const id of ["thigh" + side, "shin" + side, "foot" + side]) {
        const b = bodies.get(id), p = b.rb.translation();
        b.rb.setTranslation({ x: p.x, y: p.y + lift, z: p.z }, true);
        const v = b.rb.linvel();
        const damp = down ? 0.5 : 0.7;
        b.rb.setLinvel({ x: v.x * damp, y: Math.max(0, v.y), z: v.z * damp }, true);
      }
    }
  }
  function dollContactPush() {
    const reg2 = DOLL_WORLDS.get(world);
    if (!reg2 || reg2.length < 2) return;
    const me = reg2.indexOf(api);
    if (me < 0) return;
    const pA = bodies.get("pelvis"), cA = bodies.get("chest");
    const pa = pA.rb.translation(), ca = cA.rb.translation();
    for (let j = 0; j < reg2.length; j++) {
      if (j === me) continue;
      const other = reg2[j];
      if (!other || other._world !== world || !other.bodies) continue;
      if (me > j) continue;
      const pB = other.bodies.get("pelvis"), cB = other.bodies.get("chest");
      if (!pB || !cB) continue;
      const pb = pB.rb.translation(), cb = cB.rb.translation();
      const sumR = 0.18 * ST + 0.18 * (other.stature || 1);
      if (Math.abs(pa.x - pb.x) > sumR + 0.6 || Math.abs(pa.z - pb.z) > sumR + 0.6) continue;
      const seg = (p, q2, r, sPt) => {
        const d1x = q2.x - p.x, d1y = q2.y - p.y, d1z = q2.z - p.z;
        const d2x = sPt.x - r.x, d2y = sPt.y - r.y, d2z = sPt.z - r.z;
        const rx = p.x - r.x, ry = p.y - r.y, rz = p.z - r.z;
        const a = d1x * d1x + d1y * d1y + d1z * d1z, e = d2x * d2x + d2y * d2y + d2z * d2z;
        const f = d2x * rx + d2y * ry + d2z * rz;
        const cl = (v2) => Math.max(0, Math.min(1, v2));
        let u = 0, v = 0;
        if (a <= 1e-9 && e <= 1e-9) {
          u = v = 0;
        } else if (a <= 1e-9) {
          v = cl(f / e);
        } else {
          const c = d1x * rx + d1y * ry + d1z * rz;
          if (e <= 1e-9) {
            v = 0;
            u = cl(-c / a);
          } else {
            const b = d1x * d2x + d1y * d2y + d1z * d2z;
            const den = a * e - b * b;
            u = den > 1e-9 ? cl((b * f - c * e) / den) : 0;
            v = (b * u + f) / e;
            if (v < 0) {
              v = 0;
              u = cl(-c / a);
            } else if (v > 1) {
              v = 1;
              u = cl((b - c) / a);
            }
          }
        }
        return {
          ax: p.x + d1x * u,
          ay: p.y + d1y * u,
          az: p.z + d1z * u,
          bx: r.x + d2x * v,
          by: r.y + d2y * v,
          bz: r.z + d2z * v
        };
      };
      const q = seg(pa, ca, pb, cb);
      let nx = q.bx - q.ax, nz = q.bz - q.az;
      const dist = Math.hypot(nx, q.by - q.ay, nz);
      if (dist >= sumR) continue;
      let nh = Math.hypot(nx, nz);
      if (nh < 1e-5) {
        nx = other.pose.x - pose.x;
        nz = other.pose.z - pose.z;
        nh = Math.hypot(nx, nz);
        if (nh < 1e-5) {
          nx = 1;
          nz = 0;
          nh = 1;
        }
      }
      nx /= nh;
      nz /= nh;
      const pen = Math.min(0.08, sumR - dist);
      const shift = pen * 0.5 + 2e-3;
      for (const b of list) {
        const p = b.rb.translation();
        b.rb.setTranslation({ x: p.x - nx * shift, y: p.y, z: p.z - nz * shift }, true);
      }
      for (const b of other.list) {
        const p = b.rb.translation();
        b.rb.setTranslation({ x: p.x + nx * shift, y: p.y, z: p.z + nz * shift }, true);
      }
      const closing = (pB.rb.linvel().x - pA.rb.linvel().x) * nx + (pB.rb.linvel().z - pA.rb.linvel().z) * nz;
      if (closing < 0) {
        const dv = Math.min(1.2, -closing * 0.5);
        const mA = pA.rb.mass() + cA.rb.mass(), mB = pB.rb.mass() + cB.rb.mass();
        const tot = mA + mB || 1;
        const kA = dv * mB / tot, kB = dv * mA / tot;
        for (const rb of [pA.rb, cA.rb]) {
          const v = rb.linvel();
          rb.setLinvel({ x: v.x - nx * kA, y: v.y, z: v.z - nz * kA }, true);
        }
        for (const rb of [pB.rb, cB.rb]) {
          const v = rb.linvel();
          rb.setLinvel({ x: v.x + nx * kB, y: v.y, z: v.z + nz * kB }, true);
        }
      }
    }
  }
  function finish(dt) {
    const conserve = cfg.conserveMomentum !== false && !S.held && !S.lifted && !S.yanked && !S.grabbed && (S.phase === "falling" || S.phase === "limp" || S.phase === "recover" && lowPelvis());
    const P0 = conserve ? bodyMomentum() : null;
    const r = finishInner(dt);
    if (conserve && S.phase !== "recover") {
      const P1 = bodyMomentum();
      const b0 = Math.hypot(P0.x, P0.z);
      let tx = 0, tz = 0;
      if (b0 > 1e-6) {
        const k = Math.max(0, Math.min(1, (P1.x * P0.x + P1.z * P0.z) / (b0 * b0)));
        tx = P0.x * k;
        tz = P0.z * k;
      }
      let M = 0;
      for (const b of list) M += b.mass;
      const ex = (P1.x - tx) / M, ez = (P1.z - tz) / M;
      const ey = S.phase === "recover" ? 0 : Math.max(0, (P1.y - Math.max(P0.y, 0)) / M) * (P1.y > 0 ? 1 : 0);
      if (Math.abs(ex) + Math.abs(ez) + ey > 1e-6)
        for (const b of list) {
          const v = b.rb.linvel();
          b.rb.setLinvel({ x: v.x - ex, y: v.y - ey, z: v.z - ez }, true);
        }
    }
    if (cfg.floorClamp !== false && !S.held && !S.lifted) {
      const fy = pose.y;
      const rec = S.phase === "recover";
      if (S.phase === "falling" || S.phase === "limp" || rec) {
        S._liftId = "";
        const tol = 0.015;
        const UPV = rec ? 2 : 0.6, GAIN = 15;
        for (const b of list) {
          const sp = b.spec, p = b.rb.translation();
          const rad = sp.box ? Math.min(sp.box[0], sp.box[1], sp.box[2]) : sp.r ?? 0.05;
          const pen = fy - (p.y - rad) - (rec ? 0.06 : tol);
          if (pen <= 0) continue;
          const v = b.rb.linvel(), up = Math.min(UPV, pen * GAIN);
          if (v.y < up) b.rb.setLinvel({ x: v.x, y: up, z: v.z }, true);
        }
      }
    }
    if (conserve && list.length) {
      const pel = bodies.get("pelvis").rb.translation();
      const pelH = (pel.y - pose.y) / ST;
      const nearFloor = pelH < 0.55 || S.headY - pose.y < 0.6 * ST;
      if (S.phase === "limp" || S.phase === "falling" && nearFloor || S.phase === "recover" && pelH < 0.55) {
        let px = 0, pz = 0, M = 0;
        for (const b of list) {
          const v = b.rb.linvel();
          px += v.x * b.mass;
          pz += v.z * b.mass;
          M += b.mass;
        }
        const vx = px / M, vz = pz / M, k = Math.min(1, dt * (S.phase === "recover" ? 14 : 35));
        for (const b of list) {
          const v = b.rb.linvel();
          b.rb.setLinvel({ x: v.x - vx * k, y: v.y, z: v.z - vz * k }, true);
        }
      }
    }
    return r;
  }
  function finishInner(dt) {
    if (S.phase === "recover" && !S.held && !S.yanked && S._preQY) {
      const pel = bodies.get("pelvis");
      const dq = qMul(pel.rb.rotation(), qConj(S._preQY));
      S._preQY = null;
      const sg = dq.w < 0 ? -1 : 1;
      const dyaw = 2 * Math.atan2(sg * dq.y, Math.hypot(dq.x, dq.z, dq.w));
      const YAW_STEP = 0.012;
      if (Math.abs(dyaw) > YAW_STEP) {
        const over = dyaw - Math.sign(dyaw) * YAW_STEP;
        const p0 = pel.rb.translation();
        const qc = quatFromAxisAngle({ x: 0, y: 1, z: 0 }, -over);
        for (const b of list) {
          const q = b.rb.rotation(), p = b.rb.translation();
          const nq = qMul(qc, q), nn = Math.hypot(nq.x, nq.y, nq.z, nq.w) || 1;
          b.rb.setRotation({ x: nq.x / nn, y: nq.y / nn, z: nq.z / nn, w: nq.w / nn }, true);
          const r = rotVec(qc, { x: p.x - p0.x, y: p.y - p0.y, z: p.z - p0.z });
          b.rb.setTranslation({ x: p0.x + r.x, y: p0.y + r.y, z: p0.z + r.z }, true);
        }
      }
    }
    floorGuard();
    clampVelocities();
    S.koT = S.phase === "limp" && (S.downT > 0 || S.dead) ? (S.koT || 0) + dt : 0;
    if (S.phase === "limp" && !S.held && !S.yanked) {
      const settleK = Math.max(0, Math.min(1, ((S.koT || 0) - 0.1) / 0.55));
      const ka = Math.exp(-(4 + 6 * settleK) * dt), kl = Math.exp(-(3 + 3 * settleK) * dt);
      const kb = Math.exp(-(10 + 8 * settleK) * dt);
      const spinCap = 3.2 - 1.8 * settleK;
      const down = isDown();
      for (const b of list) {
        const v = b.rb.linvel();
        const vy = v.y > 0 ? v.y * kb : v.y;
        if (!down) {
          if (vy !== v.y) b.rb.setLinvel({ x: v.x, y: vy, z: v.z }, true);
          continue;
        }
        const w = b.rb.angvel();
        let wx = w.x * ka, wy = w.y * ka, wz = w.z * ka;
        const ws = Math.hypot(wx, wy, wz);
        if (ws > spinCap) {
          const s = spinCap / ws;
          wx *= s;
          wy *= s;
          wz *= s;
        }
        b.rb.setAngvel({ x: wx, y: wy, z: wz }, true);
        b.rb.setLinvel({ x: v.x * kl, y: vy, z: v.z * kl }, true);
      }
    }
    kneeStop();
    ankleStop();
    coneStop();
    ankleProject();
    for (const bone of bones) if (bone.rigid) {
      elbowStop(bone);
      const o = bone.over || 0;
      const os = bone.overSide || 0;
      bone.sideLoad = (bone.sideLoad || 0) + ((bone.sideSpin || 0) - (bone.sideLoad || 0)) * Math.min(1, FIXED * 2.5);
      const gripHeld = ctl.gripPart && ctl.gripPart.slice(-1) === bone.name.slice(-1) && (bone.name[0] === "k" ? /^(thigh|shin|foot)/ : /^(uarm|farm|hand)/).test(ctl.gripPart);
      if (gripHeld && S.settle <= 0 && S.phase !== "recover" && S.phase !== "falling" && (os > 0.03 || bone.sideLoad > 1))
        bone.strain = (bone.strain || 0) + Math.max(0, os - 0.03) * FIXED + Math.max(0, bone.sideLoad - 1) * 0.15 * FIXED;
      else bone.strain = (bone.strain || 0) * (1 - FIXED * 0.5);
      bone.peak = Math.max((bone.peak || 0) * (1 - FIXED * 2), o);
    }
    plantProject(dt);
    gripProject(dt);
    swingTwistProject();
    antiTeleport();
    projectAnchors(6);
    floorGuard();
    clampVelocities();
    projectAnchors(4);
    dollContactPush();
    if (S.prevPos) for (const b of list) {
      const p = b.rb.translation();
      S.prevPos.set(b.spec.id, { x: p.x, y: p.y, z: p.z });
    }
    S.t += dt;
    if (S.hitT > 0) S.hitT = Math.max(0, S.hitT - dt);
    if (S.lockT > 0) S.lockT = Math.max(0, S.lockT - dt);
    if (S.offT > 0) S.offT = Math.max(0, S.offT - dt);
    if (S.shoveJ) S.shoveJ = S.shoveJ > 0.5 ? S.shoveJ * Math.max(0, 1 - dt * 2.5) : 0;
    if (S.phase !== "limp" && S.hitT <= 0 && S.tilt < 0.35) {
      S.balance = Math.min(1, S.balance + dt * 0.22);
    }
    S.stepX += (S.stepTX - S.stepX) * Math.min(1, dt * 9);
    S.stepZ += (S.stepTZ - S.stepZ) * Math.min(1, dt * 9);
    S.stepTX *= Math.max(0, 1 - dt * 1.1);
    S.stepTZ *= Math.max(0, 1 - dt * 1.1);
    const pp = bodies.get("pelvis").rb.translation();
    if (!isFinite(pp.x) || !isFinite(pp.y) || !isFinite(pp.z) || pp.y < pose.y - 1 || pp.y > pose.y + 4) {
      resetAt(pose.x, pose.z, pose.yaw, pose.y);
      S.phase = "stance";
      return S;
    }
    if (Math.abs(pp.x - pose.x) > 6 || Math.abs(pp.z - pose.z) > 6) {
      for (const b of list) {
        const v = b.rb.linvel(), w = b.rb.angvel();
        const sp = Math.hypot(v.x, v.y, v.z);
        if (sp > 3) b.rb.setLinvel({ x: v.x * 3 / sp, y: Math.min(v.y, 0), z: v.z * 3 / sp }, true);
        const ws = Math.hypot(w.x, w.y, w.z);
        if (ws > 4) b.rb.setAngvel({ x: w.x * 4 / ws, y: w.y * 4 / ws, z: w.z * 4 / ws }, true);
      }
      setPose(pp.x, pp.z, pose.yaw, pose.y, true);
      S.flingStops = (S.flingStops || 0) + 1;
    }
    const pelvis = bodies.get("pelvis");
    S.headY = bodies.get("head").rb.translation().y;
    const pelY = pelvis.rb.translation().y - pose.y;
    if (S.phase === "stance") {
      const seatedLow = S.sit > 0.5;
      const seatedSafe = (seatedLow || S.settle > 0) && S.hitT <= 0;
      const grabbedSafe = S.grabbed && !S.held && S.balance > 0.04;
      if (!seatedSafe && !grabbedSafe && (S.tilt > 0.9 || S.balance <= 1e-3 || !seatedLow && (S.headY - pose.y < 0.8 * ST || pelY < 0.5 * ST))) {
        S.phase = "falling";
        S.fallT = 0;
        S.fallN++;
        S.falls++;
        S.blendRuns = 0;
      }
    } else if (S.phase === "falling") {
      S.fallT += dt;
      const onFloor = S.headY - pose.y < 0.55 * ST || pelY < 0.3 * ST;
      if (onFloor || S.fallT > 0.75) {
        S.phase = "limp";
        S.limp = 1.3;
      }
    } else if (S.phase === "limp") {
      if (S.dead) {
        S.limp = 1;
        S.downT = 1;
        return S;
      }
      if (S.downT > 0) {
        S.downT -= dt;
        S.limp = Math.max(S.limp, 0.5);
        return S;
      }
      S.limp -= dt;
      if (S.limp <= 0) {
        S.phase = "recover";
        S.limp = 0;
        S.riseT = 0;
        {
          const hd0 = bodies.get("head").rb.translation();
          const hx = hd0.x - pp.x, hz = hd0.z - pp.z, hl = Math.hypot(hx, hz);
          setPose(pp.x, pp.z, hl > 0.25 * ST ? Math.atan2(-hx, -hz) : pose.yaw);
        }
        S.balance = Math.max(S.balance, 0.7);
        for (const b of list) b.weaken = Math.max(b.weaken, 0.85);
        S.stepX = S.stepZ = S.stepTX = S.stepTZ = 0;
      }
    } else if (S.phase === "recover") {
      S.riseT += dt;
      if (S.riseT > Math.max(ctl.riseHold || 1.8, 3) + 5 && !S.held && !S.yanked && !S.lifted) {
        const resetN = (S.getupResets || 0) + 1;
        const ev = { riseT: +S.riseT.toFixed(2), stage: getupStageId(), pelvisY: +pp.y.toFixed(2) };
        resetAt(pp.x, pp.z, pose.yaw, pose.y);
        S.getupResets = resetN;
        S.phase = "stance";
        S.riseT = 0;
        S.balance = Math.max(S.balance, 0.7);
        emit("getup-reset", ev);
        return S;
      }
      const riseDone = getupStageId() === "rise" && S.tilt < 0.8 && S.headY - pose.y > 1.4 * ST && pelY > 0.78 * ST;
      if ((S.tilt < 0.3 || riseDone) && S.headY - pose.y > 1.4 * ST && pelY > 0.78 * ST) {
        S.phase = "stance";
        S.riseT = 0;
        S.balance = Math.max(S.balance, 0.85);
        S.plant.L = null;
        S.plant.R = null;
        const qS = bodies.get("pelvis").rb.rotation();
        const fS = rotVec(qS, { x: 0, y: 0, z: -1 });
        if (Math.hypot(fS.x, fS.z) > 0.35) {
          const fyaw = Math.atan2(-fS.x, -fS.z);
          let dy = fyaw - pose.yaw;
          while (dy > Math.PI) dy -= 2 * Math.PI;
          while (dy < -Math.PI) dy += 2 * Math.PI;
          if (Math.abs(dy) > 0.02) setPose(pose.x, pose.z, fyaw, void 0, true);
        }
      }
    }
    return S;
  }
  function freeze(t) {
    const was = S.freeze > 0;
    const heavy = (t || 0) > 0.068;
    S.freeze = Math.max(S.freeze, Math.min(0.09, t || 0));
    if (!was && S.freeze > 0) {
      S.frozenV = list.map((b) => {
        const v = b.rb.linvel(), w = b.rb.angvel();
        return { v: { x: v.x, y: v.y, z: v.z }, w: { x: w.x, y: w.y, z: w.z } };
      });
      S.frozenHeavy = heavy;
      S.frozenId = S.lastHitId;
    }
  }
  function headSnap(head, dir, jj, point, conc) {
    const hp = head.rb.translation();
    const hq = head.rb.rotation();
    const up = rotVec(hq, { x: 0, y: 1, z: 0 });
    const neck = { x: hp.x - up.x * 0.1 * ST, y: hp.y - up.y * 0.1 * ST, z: hp.z - up.z * 0.1 * ST };
    const r = V.norm({ x: point.x - neck.x, y: point.y - neck.y, z: point.z - neck.z });
    const ax = V.cross(r, dir);
    const al = Math.hypot(ax.x, ax.y, ax.z);
    if (al < 0.05) return;
    const rattle = Math.max(0, Math.min(1, conc == null ? jj / 90 : conc));
    const wMag = Math.min(24, jj * 0.42) * Math.min(1, al * 1.4);
    const hld = hitLoad({
      j: jj,
      fatigue: R.fatigue,
      pain: R.pain,
      conc: rattle,
      dmg: R.dmg.head,
      balance: S.balance,
      lateral: Math.min(1, al * 2),
      vertical: dir.y,
      lever: Math.max(0.5, Math.min(1.5, (point.y - pose.y) / (1.25 * ST)))
    });
    S.toneDip = Math.max(S.toneDip, hld.toneDip * 0.8);
    S.snapQ = { x: ax.x / al * wMag, y: ax.y / al * wMag, z: ax.z / al * wMag, n: 4 };
    head.weaken = Math.min(head.weaken, 0.06);
    S.snapT = Math.max(S.snapT, 0.1 + Math.min(0.12, jj / 400));
    const tq = jj * 0.035;
    S.lag.push({
      t: 0.05,
      id: "chest",
      torque: { x: ax.x / al * tq, y: ax.y / al * tq, z: ax.z / al * tq },
      imp: { x: dir.x * jj * 0.1, y: dir.y * jj * 0.1, z: dir.z * jj * 0.1 }
    });
  }
  function lagStep(dt) {
    if (S.snapQ && S.snapQ.n > 0) {
      const h = bodies.get("head"), w = h.rb.angvel(), q = S.snapQ;
      h.rb.setAngvel({ x: w.x + q.x / 4, y: w.y + q.y / 4, z: w.z + q.z / 4 }, true);
      if (--q.n <= 0) S.snapQ = null;
    }
    if (S.snapT > 0) {
      S.snapT -= dt;
      const h = bodies.get("head");
      if (h) h.weaken = Math.min(h.weaken, 0.1);
    }
    for (let i = S.lag.length - 1; i >= 0; i--) {
      const l = S.lag[i];
      l.t -= dt;
      if (l.t <= 0) {
        const b = bodies.get(l.id);
        if (b) {
          if (l.torque) b.rb.applyTorqueImpulse(l.torque, true);
          if (l.imp) {
            b.rb.applyImpulse(l.imp, true);
            const e = S._extJ || (S._extJ = { x: 0, y: 0, z: 0 });
            e.x += l.imp.x;
            e.y += l.imp.y;
            e.z += l.imp.z;
          }
        }
        S.lag.splice(i, 1);
      }
    }
  }
  const COLLAPSE_DELAY = { thigh: 0, shin: 0, foot: 0, pelvis: 0.07, chest: 0.14, head: 0.22 };
  function collapseStep(dt) {
    S.collapseT += dt;
    const t = S.collapseT;
    for (const b of list) {
      const key = Object.keys(COLLAPSE_DELAY).find((k2) => b.spec.id.startsWith(k2)) || "chest";
      const k = Math.max(0, Math.min(1, (t - COLLAPSE_DELAY[key]) / 0.25));
      b.weaken = Math.min(b.weaken, 1 + (S.collapseTo - 1) * k);
    }
    if (t > 0.7) S.collapseT = -1;
  }
  function step(dt) {
    const n = dt > FIXED * 1.05 ? Math.min(4, Math.ceil(dt / FIXED)) : 1;
    if (n === 1) {
      prepare(dt);
      world.step();
      return finish(dt);
    }
    const h = dt / n, old = world.timestep;
    world.timestep = h;
    let r;
    for (let i = 0; i < n; i++) {
      prepare(h);
      world.step();
      r = finish(h);
    }
    world.timestep = old;
    return r;
  }
  function knockout(sec) {
    S.phase = isDown() ? "limp" : "falling";
    S.fallT = 0;
    S.limp = 0.8;
    S.downT = Math.max(0.6, sec);
    S.balance = 0;
    S.dead = false;
    R.kind = "none";
    S.collapseT = 0;
    S.collapseTo = 0.15;
  }
  function kill() {
    S.phase = "limp";
    S.dead = true;
    S.limp = 1;
    S.downT = 1;
    R.kind = "none";
    S.collapseT = 0;
    S.collapseTo = 0.1;
  }
  function guardEye(side) {
    if (S.phase !== "stance") return;
    R.kind = "eyeguard";
    R.side = side > 0 ? 1 : -1;
    R.t = 0;
    R.dur = 2.2;
  }
  function neutralPose(x, z, yaw, floorY) {
    x = x || 0;
    z = z || 0;
    yaw = yaw || 0;
    const fy = floorY == null ? pose.y : floorY;
    const half = yaw / 2;
    const yawQuat = { x: 0, y: Math.sin(half), z: 0, w: Math.cos(half) };
    const c = Math.cos(yaw), sn = Math.sin(yaw);
    const qs = /* @__PURE__ */ new Map(), ps = /* @__PURE__ */ new Map();
    for (const spec of SP) {
      const ang = spec.joint ? NEUTRAL_POSTURE_RAD[spec.joint] || 0 : 0;
      const qr = ang ? quatFromAxisAngle({ x: 1, y: 0, z: 0 }, ang) : { x: 0, y: 0, z: 0, w: 1 };
      const q = spec.parent ? qMul(qs.get(spec.parent), qr) : yawQuat;
      qs.set(spec.id, q);
      const b = bodies.get(spec.id), sp = b.spec;
      let p;
      if (!spec.parent) p = { x: 0, y: sp.center[1], z: 0 };
      else {
        const par = bodies.get(spec.parent).spec;
        const parP = ps.get(spec.parent);
        const jw = JW[spec.joint];
        const jOff = rotVec(qs.get(spec.parent), { x: jw[0] - par.center[0], y: jw[1] - par.center[1], z: jw[2] - par.center[2] });
        const cOff = rotVec(q, { x: sp.center[0] - jw[0], y: sp.center[1] - jw[1], z: sp.center[2] - jw[2] });
        p = { x: parP.x + jOff.x + cOff.x, y: parP.y + jOff.y + cOff.y, z: parP.z + jOff.z + cOff.z };
      }
      ps.set(spec.id, p);
      b.rb.setTranslation({ x: x + p.x * c + p.z * sn, y: p.y + fy, z: z - p.x * sn + p.z * c }, true);
      b.rb.setRotation(q, true);
      b.rb.setLinvel({ x: 0, y: 0, z: 0 }, true);
      b.rb.setAngvel({ x: 0, y: 0, z: 0 }, true);
      b.weaken = 1;
    }
    setPose(x, z, yaw, fy, true);
    for (const b of list) {
      b.qT = b.baseQ;
      b.rb.setLinvel({ x: 0, y: 0, z: 0 }, true);
      b.rb.setAngvel({ x: 0, y: 0, z: 0 }, true);
    }
    S.tilt = 0;
    S.headY = bodies.get("head").rb.translation().y;
  }
  function reset() {
    for (const b of list) {
      const sp0 = spawn.get(b.spec.id);
      b.rb.setTranslation({ x: sp0.pos.x, y: sp0.pos.y, z: sp0.pos.z }, true);
      b.rb.setRotation(sp0.q, true);
      b.rb.setLinvel({ x: 0, y: 0, z: 0 }, true);
      b.rb.setAngvel({ x: 0, y: 0, z: 0 }, true);
      if (b.rb.setAngularDamping) b.rb.setAngularDamping(cfg.angularDrag);
      b.weaken = 1;
    }
    S._dragNow = cfg.angularDrag;
    for (const k in ctl.motor) delete ctl.motor[k];
    for (const k in ctl.limit) delete ctl.limit[k];
    for (const k in ctl.free) delete ctl.free[k];
    ctl.dangle = null;
    ctl.handTarget = null;
    S.t = 0;
    S.phase = "stance";
    S.hits = 0;
    S.falls = 0;
    S.tilt = 0;
    S.limp = 0;
    S.downT = 0;
    S.dead = false;
    S.riseT = 0;
    S.stepX = 0;
    S.stepZ = 0;
    S.stepTX = 0;
    S.stepTZ = 0;
    S.offT = 0;
    S.balance = 1;
    S.freeze = 0;
    S.tone = 1;
    S.toneDip = 0;
    S.collapseT = -1;
    S.lockT = 0;
    S.foldT = 0;
    S.foldAxis = null;
    S.lastLoad = 0;
    S.frozenV = null;
    S.frozenHeavy = false;
    S.frozenId = null;
    S.lastHitId = null;
    S.snapT = 0;
    S.lag.length = 0;
    S.fallT = 0;
    S.fallN = 0;
    S.blendRuns = 0;
    S.blendEmitT = 0;
    S.getupResets = 0;
    S.lifted = false;
    S.grabbed = false;
    grips.clear();
    S._gripHeld = false;
    S.grabLimb = false;
    ctl.gripPart = null;
    S.grabLimb = false;
    ctl.gripPart = null;
    grips.clear();
    events.length = 0;
    S.settle = 0.28;
    S.pole.L = null;
    S.pole.R = null;
    S.yanked = false;
    S.yankDir = null;
    S.sit = 0;
    ctl.sit = 0;
    S.plant.L = null;
    S.plant.R = null;
    S.prevPos = null;
    ctl.foot.L = null;
    ctl.foot.R = null;
    ctl.walkTo = null;
    ctl.residual = {};
    R.kind = "none";
    R.t = 0;
    R.dur = 0;
    R.pain = 0;
    R.fatigue = 0;
    R.local = { x: 0, z: 0 };
    R.load = 0;
    R.lever = 1;
    R.sev = 0;
    R.dmg = { head: 0, chest: 0, arms: 0, legs: 0 };
    setPose(0, 0, 0);
    pelvisOk();
  }
  function resetAt(x, z, yaw, floorY) {
    reset();
    S.prevPos = null;
    const c = Math.cos(yaw || 0), sn = Math.sin(yaw || 0), fy = floorY || 0;
    const q = { x: 0, y: Math.sin((yaw || 0) / 2), z: 0, w: Math.cos((yaw || 0) / 2) };
    for (const b of list) {
      const sp = spawn.get(b.spec.id).pos;
      b.rb.setTranslation({ x: sp.x * c + sp.z * sn + x, y: sp.y + fy, z: -sp.x * sn + sp.z * c + z }, true);
      b.rb.setRotation(qMul(q, spawn.get(b.spec.id).q), true);
    }
    setPose(x, z, yaw || 0, fy);
    pelvisOk();
  }
  function pelvisOk() {
    S.headY = bodies.get("head").rb.translation().y;
  }
  const STRIKE = {
    straight: { impulse: 30, dir: [0, 0.05, 1] },
    hook: { impulse: 90, dir: [-0.45, 0.05, 0.89] },
    uppercut: { impulse: 55, dir: [-0.1, 0.5, 0.86] }
  };
  function strike(kind, side) {
    const s = STRIKE[kind];
    if (!s) return null;
    const b = bodies.get("head");
    if (!b) return null;
    const sgn = side || 1;
    const dir = V.norm({ x: s.dir[0] * (kind === "hook" ? sgn : 1), y: s.dir[1], z: s.dir[2] });
    const p = b.rb.translation();
    const q = b.rb.rotation();
    const point = { x: p.x + 0.06 * sgn, y: p.y + 0.02, z: p.z + 0.09 };
    b.rb.applyImpulseAtPoint({ x: dir.x * s.impulse, y: dir.y * s.impulse, z: dir.z * s.impulse }, point, true);
    b.weaken = 0.1;
    const pel = bodies.get("pelvis");
    const share = 0.55;
    pel.rb.applyImpulse({ x: dir.x * s.impulse * share, y: dir.y * s.impulse * share, z: dir.z * s.impulse * share }, true);
    pel.weaken = 0.55;
    const lever = p.y;
    const axis0 = V.norm(V.cross({ x: 0, y: 1, z: 0 }, dir));
    const wBody = Math.min(3.2, s.impulse * lever / 26);
    const pv = pel.rb.angvel();
    pel.rb.setAngvel({ x: pv.x + axis0.x * wBody, y: pv.y + axis0.y * wBody, z: pv.z + axis0.z * wBody }, true);
    S.hitT = 0.34;
    S.offT = Math.max(S.offT, Math.min(1.6, 0.25 + s.impulse / 45));
    S.balance = Math.max(0, S.balance - s.impulse / 150);
    const chest = bodies.get("chest");
    if (chest) chest.weaken = Math.min(chest.weaken, 0.5);
    for (const id of ["uarmL", "uarmR", "farmL", "farmR", "handL", "handR"]) {
      const arm = bodies.get(id);
      if (arm) arm.weaken = Math.min(arm.weaken, 0.25);
    }
    S.stepTX = Math.max(-0.26, Math.min(0.26, dir.x * s.impulse * 4e-3));
    S.stepTZ = Math.max(-0.26, Math.min(0.26, Math.abs(dir.z) * s.impulse * 45e-4));
    S.hits++;
    S.lastImpulse = s.impulse;
    return s.impulse;
  }
  function worldDirToLocal(d) {
    const c = Math.cos(pose.yaw), sn = Math.sin(pose.yaw);
    return { x: d.x * c - d.z * sn, z: d.x * sn + d.z * c };
  }
  function shove(partId, dirIn, forceN, dt, pointIn) {
    const b = bodies.get(partId);
    if (!b || !(forceN > 0)) return 0;
    if (S.held || S.lifted) return 0;
    const d = V.norm({ x: dirIn.x, y: Math.max(-0.3, Math.min(0.3, dirIn.y || 0)), z: dirIn.z });
    const F = Math.min(cfg.shoveMaxN || 900, forceN);
    const J = F * (dt || FIXED);
    const p = b.rb.translation();
    const point = pointIn || p;
    const legPart = /^(thigh|shin|foot)/.test(partId);
    const toPart = legPart ? 0.35 : 0.6;
    b.rb.applyImpulseAtPoint({ x: d.x * J * toPart, y: d.y * J * toPart, z: d.z * J * toPart }, point, true);
    const pel = bodies.get("pelvis");
    pel.rb.applyImpulse({ x: d.x * J * (1 - toPart), y: 0, z: d.z * J * (1 - toPart) }, true);
    const ext = S._extJ || (S._extJ = { x: 0, y: 0, z: 0 });
    ext.x += d.x * J;
    ext.y += d.y * J * toPart;
    ext.z += d.z * J;
    if (S.phase === "limp" || S.phase === "falling") return J;
    S.shoveJ = (S.shoveJ || 0) + J;
    S.shoveDir = d;
    S.offT = Math.max(S.offT, 0.12 + Math.min(0.5, S.shoveJ / 120));
    S.lastImpulse = Math.max(S.lastImpulse || 0, Math.min(95, S.shoveJ));
    S.hitT = Math.max(S.hitT, 0.12);
    S.balance = Math.max(0, S.balance - J / 260);
    if (pel) pel.weaken = Math.min(pel.weaken, 0.6);
    const chest = bodies.get("chest");
    if (chest) chest.weaken = Math.min(chest.weaken, 0.55);
    const L = worldDirToLocal(d);
    const reach = Math.min(0.34, S.shoveJ * 55e-4);
    if (Math.abs(L.x * reach) > Math.abs(S.stepTX)) S.stepTX = Math.max(-0.34, Math.min(0.34, L.x * reach));
    if (Math.abs(L.z * reach) > Math.abs(S.stepTZ)) S.stepTZ = Math.max(-0.34, Math.min(0.34, L.z * reach));
    if (R.kind !== "stagger" && S.shoveJ > 25) {
      R.kind = "stagger";
      R.t = 0;
      R.dur = 0.6 + Math.min(0.6, S.shoveJ / 150);
      R.dir = d;
    }
    events.push({ type: "shove", part: partId, j: J, total: S.shoveJ });
    return J;
  }
  function impact(id, strength) {
    const b = bodies.get(id);
    if (b) b.weaken = Math.min(b.weaken, 0.12);
    const chest = bodies.get("chest");
    if (chest && id !== "chest") chest.weaken = Math.min(chest.weaken, 0.45);
    const pel = bodies.get("pelvis");
    if (pel) pel.weaken = Math.min(pel.weaken, 0.8);
    for (const a of ["uarmL", "uarmR", "farmL", "farmR", "handL", "handR"]) {
      const arm = bodies.get(a);
      if (arm) arm.weaken = Math.min(arm.weaken, 0.4);
    }
    S.hitT = Math.max(S.hitT, 0.3);
    S.hits++;
    return S.hits;
  }
  function hitAt(id, dirIn, j, pointIn, info) {
    const b = bodies.get(id);
    if (!b) return 0;
    S.lastHitId = id;
    const dir = V.norm(dirIn);
    const raw = Math.max(1, j);
    const jj = Math.min(160, 110 * (1 - Math.exp(-raw / 110)) * 1.58);
    const p = b.rb.translation();
    const point = pointIn || { x: p.x + 0.06, y: p.y + 0.02, z: p.z + 0.09 };
    const L = worldDirToLocal(dir);
    const hl = Math.hypot(dir.x, dir.z) || 1;
    const lateral = Math.abs(L.x) / (Math.abs(L.x) + Math.abs(L.z) + 1e-6);
    const lever = Math.max(0.35, Math.min(1.55, (point.y - pose.y) / (1.25 * ST)));
    const E = brain && brain.E;
    const conc = Math.min(1, (E && E.daze ? E.daze : 0) * 0.7 + R.pain * 0.2);
    const feet = E && E.legL != null ? Math.min(E.legL || 0, E.legR == null ? 1 : E.legR) : 1;
    const dmgMax = Math.max(R.dmg.head, R.dmg.chest, R.dmg.arms, R.dmg.legs);
    const ld = hitLoad({
      j: jj,
      fatigue: R.fatigue,
      pain: R.pain,
      conc,
      dmg: dmgMax,
      balance: S.balance,
      feet,
      lateral,
      vertical: dir.y,
      lever,
      horizontal: hl
    });
    const chestB = bodies.get("chest"), headB = bodies.get("head");
    const torsoH = (point.y - pose.y) / ST;
    const torsoHit = Math.max(0, Math.min(1, 1 - Math.abs(torsoH - 1.05) / 0.55));
    const foldK = torsoHit * Math.min(1, ld.load * 3);
    const linearK = 1 - 0.64 * foldK;
    const axis0 = V.norm(V.cross({ x: 0, y: 1, z: 0 }, dir));
    const partK = 0.55 * linearK * Math.min(1, 105 / Math.max(105, jj));
    b.rb.applyImpulseAtPoint({ x: dir.x * jj * partK, y: dir.y * jj * partK, z: dir.z * jj * partK }, point, true);
    b.weaken = Math.min(b.weaken, Math.max(0.1, 0.55 - 0.28 * Math.min(1.6, ld.load)));
    if (id === "head") headSnap(b, dir, jj, point, info && info.conc);
    if (chestB) {
      const fold = Math.min(0.75, ld.load * 1.1) * torsoHit * (0.55 + 0.45 * hl) * (0.7 + 0.3 * RAND());
      if (fold > 0.02) {
        const cw = chestB.rb.angvel();
        chestB.rb.setAngvel({ x: cw.x + axis0.x * fold, y: cw.y + axis0.y * fold, z: cw.z + axis0.z * fold }, true);
        chestB.weaken = Math.min(chestB.weaken, Math.max(0.18, 0.55 - 0.25 * ld.load));
        if (headB) {
          const hw = headB.rb.angvel();
          headB.rb.setAngvel({ x: hw.x + axis0.x * fold * 0.55, y: hw.y + axis0.y * fold * 0.55, z: hw.z + axis0.z * fold * 0.55 }, true);
          headB.weaken = Math.min(headB.weaken, 0.3);
        }
        S.foldAxis = { x: axis0.x, y: axis0.y, z: axis0.z };
        S.foldT = Math.max(S.foldT || 0, (0.45 + 0.75 * Math.min(1, ld.load * 2.2)) * torsoHit * (0.6 + 0.4 * hl));
      }
    }
    const pel = bodies.get("pelvis");
    const share = 0.32 * linearK * Math.min(1, 105 / Math.max(105, jj));
    pel.rb.applyImpulse({ x: dir.x * jj * share, y: dir.y * jj * Math.abs(share), z: dir.z * jj * share }, true);
    pel.weaken = Math.min(pel.weaken, Math.max(0.25, 0.55 - 0.2 * ld.load));
    const leverM = Math.max(0.7, point.y - pose.y);
    const wBody = Math.min(2.4, jj * leverM / 40) * (0.55 + 0.45 * ld.yieldK) * (1 - 0.25 * Math.max(0, dir.y));
    const pv = pel.rb.angvel();
    pel.rb.setAngvel({ x: pv.x + axis0.x * wBody, y: pv.y + axis0.y * wBody, z: pv.z + axis0.z * wBody }, true);
    if (chestB) {
      const cw = chestB.rb.angvel(), tip = wBody * 0.28;
      chestB.rb.setAngvel({ x: cw.x + axis0.x * tip, y: cw.y + axis0.y * tip, z: cw.z + axis0.z * tip }, true);
      chestB.weaken = Math.min(chestB.weaken, Math.max(0.25, 0.55 - 0.2 * ld.load));
    }
    for (const a of ["uarmL", "uarmR", "farmL", "farmR", "handL", "handR"]) {
      const arm = bodies.get(a);
      if (arm) arm.weaken = Math.min(arm.weaken, Math.max(0.18, 0.55 - 0.22 * ld.load));
    }
    S.hitT = Math.max(S.hitT, 0.22 + 0.18 * Math.min(1, ld.load));
    S.lockT = Math.max(S.lockT, 0.16 + Math.min(0.1, ld.load * 0.08));
    S.offT = Math.max(S.offT, Math.min(1.8, 0.18 + 0.9 * Math.min(1, ld.load)));
    S.balance = Math.max(0, S.balance - ld.balanceCost);
    S.lastLoad = ld.load;
    S.hits++;
    S.lastImpulse = jj;
    return jj;
  }
  const _stateExtra = { blendRuns: 0, fallN: 0 };
  function state() {
    const pelvis = bodies.get("pelvis").rb.translation();
    _stateExtra.blendRuns = S.blendRuns || 0;
    _stateExtra.fallN = S.fallN || 0;
    const head = bodies.get("head");
    const hv = head.rb.linvel();
    let maxAngvel = 0, maxLinvel = 0;
    for (const b of list) {
      const w = b.rb.angvel(), v = b.rb.linvel();
      maxAngvel = Math.max(maxAngvel, Math.hypot(w.x, w.y, w.z));
      maxLinvel = Math.max(maxLinvel, Math.hypot(v.x, v.y, v.z));
    }
    return {
      phase: S.phase,
      tiltDeg: +(S.tilt * 180 / Math.PI).toFixed(1),
      comCm: +(S.comOffset * 100).toFixed(1),
      headY: +S.headY.toFixed(2),
      pelvisY: +pelvis.y.toFixed(2),
      headVel: +Math.hypot(hv.x, hv.y, hv.z).toFixed(2),
      hits: S.hits,
      falls: S.falls,
      blendRuns: _stateExtra.blendRuns,
      fallN: _stateExtra.fallN,
      riseT: +(S.riseT || 0).toFixed(2),
      getupStage: getupStageId(),
      getupResets: S.getupResets || 0,
      lifted: !!S.lifted,
      grabbed: !!S.grabbed,
      maxAngvel: +maxAngvel.toFixed(2),
      maxLinvel: +maxLinvel.toFixed(2),
      hitT: +S.hitT.toFixed(2),
      lockT: +S.lockT.toFixed(2),
      // the root the mesh and the leg IK stand on, and how high each foot is over the floor:
      // a man who floats has both feet over it, a man who teleports has the root jump
      pose: { x: +pose.x.toFixed(3), z: +pose.z.toFixed(3) },
      feetY: [
        +(bodies.get("footL").rb.translation().y - pose.y).toFixed(2),
        +(bodies.get("footR").rb.translation().y - pose.y).toFixed(2)
      ],
      reaction: R.kind,
      down: +Math.max(0, S.downT).toFixed(1),
      dead: S.dead,
      fatigue: +R.fatigue.toFixed(2),
      balance: +S.balance.toFixed(2),
      pain: +R.pain.toFixed(2),
      dmg: { head: +R.dmg.head.toFixed(2), chest: +R.dmg.chest.toFixed(2), arms: +R.dmg.arms.toFixed(2), legs: +R.dmg.legs.toFixed(2) },
      bodies: list.length
    };
  }
  function stretch() {
    let max = 0, at = null;
    for (const bone of bones) {
      const pa = bone.a.rb.translation(), qa = bone.a.rb.rotation();
      const pb = bone.b.rb.translation(), qb = bone.b.rb.rotation();
      const ra = rotVec(qa, bone.par), rb = rotVec(qb, bone.self);
      const d = Math.hypot(
        pa.x + ra.x - (pb.x + rb.x),
        pa.y + ra.y - (pb.y + rb.y),
        pa.z + ra.z - (pb.z + rb.z)
      );
      if (d > max) {
        max = d;
        at = bone.b.spec.id;
      }
    }
    return { max: +max.toFixed(3), at };
  }
  function momentum() {
    let m = 0, cx = 0, cy = 0, cz = 0, vx = 0, vy = 0, vz = 0;
    for (const b of list) {
      const mm = b.spec.mass || 0, p = b.rb.translation(), v = b.rb.linvel();
      m += mm;
      cx += p.x * mm;
      cy += p.y * mm;
      cz += p.z * mm;
      vx += v.x * mm;
      vy += v.y * mm;
      vz += v.z * mm;
    }
    if (m <= 0) return { mass: 0, com: { x: 0, y: 0, z: 0 }, vcom: { x: 0, y: 0, z: 0 }, angular: { x: 0, y: 0, z: 0 } };
    cx /= m;
    cy /= m;
    cz /= m;
    vx /= m;
    vy /= m;
    vz /= m;
    let lx = 0, ly = 0, lz = 0;
    for (const b of list) {
      const mm = b.spec.mass || 0, p = b.rb.translation(), v = b.rb.linvel(), w = b.rb.angvel();
      const rx = p.x - cx, ry = p.y - cy, rz = p.z - cz;
      const ux = v.x - vx, uy = v.y - vy, uz = v.z - vz;
      lx += mm * (ry * uz - rz * uy);
      ly += mm * (rz * ux - rx * uz);
      lz += mm * (rx * uy - ry * ux);
      const rad = b.spec.r || 0.12 * ST;
      const I = 0.4 * mm * rad * rad;
      lx += I * w.x;
      ly += I * w.y;
      lz += I * w.z;
    }
    return { mass: m, com: { x: cx, y: cy, z: cz }, vcom: { x: vx, y: vy, z: vz }, angular: { x: lx, y: ly, z: lz } };
  }
  const api = {
    ctl,
    setBrain,
    setResidual,
    jointStrain,
    bodies,
    list,
    step,
    prepare,
    finish,
    reset,
    resetAt,
    neutralPose,
    strike,
    impact,
    hitAt,
    state,
    stretch,
    S,
    V,
    pose,
    setPose,
    ankleAngles,
    grip,
    releaseGrip,
    gripState,
    react,
    shove,
    brace,
    cover,
    knockout,
    kill,
    guardEye,
    freeze,
    R,
    stature: ST,
    momentum,
    getupStageId,
    drainEvents: () => events.splice(0, events.length),
    _world: world,
    _dollId: ++DOLL_SEQ,
    _dbg: { applyDrives, applyBalance, clampVelocities, legIK, world, bones, projectAnchors, swingTwistProject }
  };
  let reg = DOLL_WORLDS.get(world);
  if (!reg) DOLL_WORLDS.set(world, reg = []);
  reg.push(api);
  return api;
}
var RIG = {
  SPEC,
  JOINT,
  JOINT_ANCHORS: JOINT,
  JOINT_LIMITS,
  SWING_TWIST,
  HINGE_JOINT,
  NEUTRAL_POSTURE_RAD,
  PD_GAINS,
  PD_TORQUE_RATIOS,
  JOINT_HIERARCHY
};
var createActiveRagdoll = createDoll;

// HitDetection/body.js
var SURFACE = {
  glove: 0.45,
  knuckle: 1,
  palm: 0.5,
  elbow: 1.15,
  ball: 0.3,
  foot: 1.6,
  canvas: 0.35,
  asphalt: 2.4,
  concrete: 2.6,
  wood: 1.8,
  metal: 3,
  steel: 3.2,
  brick: 2.6,
  bat: 2.8,
  pipe: 3,
  weapon: 2.8,
  edge: 3.4,
  curb: 3.2
};
var CONTACT_MS = { glove: 22, knuckle: 12, palm: 18, elbow: 9, ball: 30, foot: 10, hard: 4, bat: 5, pipe: 4, weapon: 5, edge: 3 };
var WEAPON = { bat: 1, pipe: 1, weapon: 1 };
var HARD = { asphalt: 1, concrete: 1, brick: 1, metal: 1, steel: 1, wood: 1 };
var PART_JOINT = {
  uarmL: "shL",
  uarmR: "shR",
  farmL: "elL",
  farmR: "elR",
  handL: "wrL",
  handR: "wrR",
  thighL: "hipL",
  thighR: "hipR",
  shinL: "knL",
  shinR: "knR",
  footL: "anL",
  footR: "anR"
};
var HEAD_MASS = 5;
var HEAD_I = 0.045;
var BRAIN_KO = 0.9;
var BRAIN_DEATH = 1.9;
var CONCUSSION_G = 45;
var BLOOD_L = 5.2;
var SEIZE_G = 255;
var SEIZE_G_SPAN = 260;
var SEIZE_CHANCE_MAX = 0.45;
var CONVULSION_SHARE = 0.14;
var SEIZE_MIN = 2;
var SEIZE_MAX = 16;
var SEIZE_MEAN = 6.3;
var SEIZE_SD = 4;
function gauss(rand = Math.random) {
  let u = 0, v = 0;
  while (u === 0) u = rand();
  while (v === 0) v = rand();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}
function clamp2(v, a, b) {
  return v < a ? a : v > b ? b : v;
}
function headZone(local) {
  const { x, y, z } = local;
  if (y < -0.095) return "neck";
  if (z > 0.02) return "back";
  if (y > 0.045) return Math.abs(x) > 0.055 ? "temple" : "forehead";
  if (y < -0.045) return "jaw";
  if (Math.abs(x) > 0.055) return "cheek";
  if (z < -0.07 && y > -0.01 && y < 0.035 && Math.abs(x) > 0.025) return x >= 0 ? "eyeR" : "eyeL";
  return "nose";
}
function createBodyModel(opts = {}) {
  let RAND = typeof opts.rand === "function" ? opts.rand : Math.random;
  const LETHAL = opts.lethal !== false;
  const B = {
    setRand: (fn) => {
      RAND = typeof fn === "function" ? fn : Math.random;
    },
    mass: opts.mass || 76,
    blood: BLOOD_L,
    conc: 0,
    // concussion index, 0..2+
    rot: 0,
    // remembered rotational load, rad/s
    coup: 0,
    // memory of the worst single hit
    pain: 0,
    fatigue: 0,
    eye: { L: 0, R: 0 },
    // 0..1 damage, 1 is useless for now
    guardEye: 0,
    // seconds left of holding the hurt eye
    sites: [],
    // open wounds: {part, local:{x,y,z}, zone, rate L/s, kind, poured L}
    bruise: [],
    // marks on the face: {zone, local:{x,y,z}, amount 0..1, r, deform 0..1, hits}
    soaked: 0,
    // 0..1 blood in the clothes
    faceBlood: 0,
    // 0..1 blood on the face
    state: "ok",
    // ok | dazed | ko | dead
    koT: 0,
    // seconds left unconscious
    downT: 0,
    // seconds left on the floor before trying to get up
    confusion: 0,
    // blank stare after waking
    ataxia: 0,
    // wobbly legs after waking
    seizure: null,
    // PART 2: { kind:'fencing'|'convulsion', t, g, sev } after a hard KO
    dead: false,
    surface: opts.surface || "asphalt",
    boxing: !!opts.boxing,
    // gloved hands: softer, blunter, damage comes in rounds
    // INJURY: no health bar. Trauma builds per area and heals; past a line it turns
    // into a lasting injury that stays for the fight and changes how he moves.
    trauma: { nose: 0, neck: 0, ribsL: 0, ribsR: 0, gut: 0, skull: 0 },
    teeth: 28,
    skullCracked: false,
    injuries: [],
    // {kind, area, side, sev 0..1, t, dir:{x,y,z}}
    joints: {},
    // joint id -> {state: 'sprain'|'dislocated'|'broken', sev, dir}
    internal: 0,
    // litres per second of hidden bleeding
    knockdowns: 0,
    marks: [],
    // body bruises: {part, local:{x,y,z}, amount, age}
    wear: 0,
    // 0..1 accumulated blunt head damage
    bodyWear: 0,
    // 0..1 accumulated body damage
    liverT: -1,
    liverSev: 0,
    // delayed liver shutdown countdown / severity
    liverDropT: 0,
    // active double-over + knee buckle (s left)
    windT: 0,
    // solar-plexus winded: guard down, gasping
    clutch: null,
    // 'L'|'R'|null side he clutches
    kneeT: 0,
    // took a knee from body damage
    events: []
  };
  function event(e) {
    B.events.push(e);
    return e;
  }
  function hit(part, j, point, headLocal, surfaceName, info) {
    const surf = SURFACE[surfaceName] ?? 1;
    const contact = (CONTACT_MS[surfaceName] ?? (surf > 1.5 ? 4 : 12)) / 1e3;
    const imp = Math.max(0, Math.min(200, j || 0));
    if (imp < 0.5) return null;
    const isHead = part === "head";
    const isChest = part === "chest" || part === "pelvis";
    const dv = imp / (isHead ? HEAD_MASS : isChest ? 22 : 6);
    const g = dv / contact / 9.81 * surf;
    const lever = isHead ? 0.075 : 0.02;
    const omega = imp * lever / HEAD_I;
    const rotNorm = omega / 40;
    B.pain = clamp2(B.pain + imp / 130 + (g > 60 ? 0.1 : 0), 0, 1);
    B.fatigue = clamp2(B.fatigue + imp / 700, 0, 1);
    const e = {
      t: "hit",
      part,
      j: +imp.toFixed(1),
      g: Math.round(g),
      omega: Math.round(omega),
      surface: surfaceName,
      zone: null,
      cut: false,
      ko: false,
      death: false,
      sting: surfaceName === "palm"
    };
    if (!isHead) {
      let zk = 1;
      if (isChest) {
        const zone2 = bodyZone(part, info && info.local);
        e.zone = zone2;
        zk = BODY_ZONE_K[zone2] || 1;
        if (zone2 === "liver") {
          const d = liverDelay(imp, B.bodyWear);
          if (d > 0 && B.liverT < 0) {
            B.liverT = d;
            B.liverSev = clamp2(imp / 70 + B.bodyWear * 0.5, 0.4, 1.2);
            e.liver = d;
          }
        } else if (zone2 === "solar" && imp > 22) {
          B.windT = Math.max(B.windT, 2.2 + imp / 35);
          e.wind = true;
        } else if (zone2 === "ribsL" || zone2 === "ribsR") {
          const tr = B.trauma[zone2] + imp / 260;
          if (tr > 0.5) {
            B.clutch = zone2 === "ribsL" ? "L" : "R";
            e.clutch = B.clutch;
          }
        }
      }
      B.bodyWear = clamp2(B.bodyWear + imp * (0.35 + 0.65 * zk) / 320, 0, 1);
      e.bodyWear = +B.bodyWear.toFixed(2);
      bodyInjury(part, imp, g, surfaceName, e, info);
      if (B.boxing) {
        B.bodyWear = clamp2(B.bodyWear + imp / 300, 0, 1);
        const stateLoad = imp * (0.45 + 0.55 * B.bodyWear) * (0.55 + 0.45 * (1 - B.fatigue));
        const dropChance = 0.25 + 0.55 * B.bodyWear + 0.2 * B.fatigue;
        if (!B.dead && B.state !== "ko" && stateLoad > 20 && RAND() < dropChance) {
          const flat = B.bodyWear > 0.64 || stateLoad > 52;
          if (!flat) {
            B.kneeT = Math.max(B.kneeT, 1.4 + Math.min(1.4, stateLoad / 55));
            B.windT = Math.max(B.windT, 1.2 + B.bodyWear);
            B.pain = clamp2(B.pain + 0.16 + 0.12 * B.bodyWear, 0, 1);
            e.knee = true;
            e.wind = true;
            event({ t: "knee", zone: "body", j: Math.round(imp) });
          } else {
            B.state = "ko";
            B.koT = 4 + 8 * B.bodyWear + (stateLoad > 60 ? 4 : 0);
            B.downT = B.koT + 4;
            B.confusion = 5 + 3 * B.bodyWear;
            B.ataxia = 9 + 8 * B.bodyWear;
            B.pain = clamp2(B.pain + 0.25 + 0.15 * B.bodyWear, 0, 1);
            e.ko = true;
            e.wind = true;
            e.bodyDrop = true;
            event({ t: "ko", seconds: +B.koT.toFixed(1), zone: "body", g: Math.round(g) });
          }
        }
      }
      B.events.push(e);
      return e;
    }
    const zone = headZone(headLocal || { x: 0, y: 0, z: -0.08 });
    e.zone = zone;
    const face = zone !== "back";
    let concAdd;
    if (B.boxing) {
      concAdd = clamp2((g - 30) / 250, 0, 1) * 0.35 + clamp2((omega - 25) / 80, 0, 1) * 0.45 + (zone === "jaw" || zone === "temple" ? 0.04 : 0);
      B.wear = clamp2(B.wear + imp / 640, 0, 1);
      concAdd *= 0.72;
    } else {
      concAdd = clamp2((g - CONCUSSION_G) / 260, 0, 1.1) * 0.55 + clamp2((omega - 35) / 70, 0, 1) * 0.45 + (zone === "jaw" || zone === "temple" ? 0.05 : 0);
      if (surf >= 2) concAdd *= 1.8;
    }
    B.conc = clamp2(B.conc + concAdd * (0.75 + 0.5 * B.conc), 0, 3);
    headInjury(zone, imp, g, surf, surfaceName, e);
    if (zone === "neck") {
      const nj = imp * (WEAPON[surfaceName] ? 2.4 : 1);
      if (nj > 70) e.snap = true;
    }
    B.rot = Math.max(B.rot, omega);
    B.coup = Math.max(B.coup, g);
    B.faceBlood = face ? B.faceBlood : B.faceBlood;
    const sharp = surf >= 0.9;
    const cutK = B.boxing ? 0.35 : 1;
    const bleedK = B.boxing ? 0.55 : 1;
    const bruiseK = B.boxing ? 1.45 : 1;
    const cutChance = (sharp ? 0.55 : 0.08) * clamp2((g - 55) / 140, 0, 1) * cutK;
    if (face && g > 55 && RAND() < cutChance) {
      const kind = zone === "nose" ? "nose" : zone === "jaw" ? "lip" : "gash";
      addSite(Object.assign({
        part: "head",
        zone,
        kind,
        rate: (kind === "nose" ? 16e-4 : 38e-4 + g / 9e4) * bleedK
      }, siteFromZone(zone, headLocal)));
      e.cut = true;
      B.faceBlood = clamp2(B.faceBlood + 0.35, 0, 1);
    } else if (face && zone === "nose" && g > 38) {
      addSite(Object.assign({ part: "head", zone, kind: "nose", rate: 12e-4 * bleedK }, siteFromZone(zone, headLocal)));
      if (g > 110) addSite(Object.assign({ part: "head", zone: "nose2", kind: "nose", rate: 9e-4 * bleedK }, siteFromZone("nose2", headLocal)));
      e.cut = true;
      e.nostril = true;
    }
    if (face && (zone === "lip" || zone === "jaw") && g > 48) {
      addSite(Object.assign({
        part: "head",
        zone: "mouth",
        kind: "mouth",
        rate: (16e-4 + g / 6e4) * bleedK
      }, siteFromZone("mouth", headLocal)));
      e.mouth = true;
      B.faceBlood = clamp2(B.faceBlood + 0.25, 0, 1);
    }
    const br = addBruise(zone, headLocal, g, surf, omega, bruiseK);
    if (br) {
      e.bruise = +br.amount.toFixed(2);
      e.swell = !!br.crossed;
      if (br.wasSwollen && g > 22) br.onSwollen = (br.onSwollen || 0) + 1;
      if (br.crossed) br.wasSwollen = true;
      if (br.onSwollen >= 3 && !br.split) {
        br.split = true;
        const s = addSite({
          part: "head",
          zone,
          kind: "split",
          rate: (6e-3 + 4e-3 * br.deform) * bleedK,
          local: { x: br.local.x, y: br.local.y, z: br.local.z }
        });
        s.kind = "split";
        e.split = true;
        e.cut = true;
        B.faceBlood = clamp2(B.faceBlood + 0.5, 0, 1);
      }
    }
    if ((zone === "jaw" || zone === "lip") && B.teeth > 0 && (surf >= 2 && g > 110 || !B.boxing && g > 170)) {
      const n = Math.min(B.teeth, 1 + Math.floor(RAND() * (g > 220 ? 3 : 2)));
      B.teeth -= n;
      e.teeth = n;
      addSite(Object.assign({ part: "head", zone: "mouth", kind: "mouth", rate: 3e-3 }, siteFromZone("mouth", headLocal)));
      e.cut = true;
    }
    if (zone === "eyeL" || zone === "eyeR") {
      const side = zone === "eyeR" ? "R" : "L";
      B.eye[side] = clamp2(B.eye[side] + (sharp ? 0.55 : 0.3) * clamp2((g - 30) / 120, 0.2, 1), 0, 1);
      B.guardEye = Math.max(B.guardEye, sharp ? 3.2 : 1.6);
      e.eye = side;
      e.squint = Math.round(B.eye[side] * 100);
    }
    const oneShot = B.boxing ? g >= 200 || omega >= 85 : g >= 158 && surf >= 1 || g >= 290;
    const koNow = B.conc >= BRAIN_KO * (B.boxing ? 1 - 0.55 * B.wear : 1) || oneShot;
    if (koNow && !B.dead && B.state !== "ko") {
      B.state = "ko";
      const sev = clamp2((B.conc - BRAIN_KO) / 1, 0, 1);
      B.koT = (B.boxing ? 4.5 : 3.5) + sev * (B.boxing ? 26 : 55) + (g > 180 ? 30 : 0);
      B.downT = B.koT + 2 + sev * 6;
      B.confusion = 4 + sev * 14;
      B.ataxia = 8 + sev * 40;
      e.ko = true;
      event({ t: "ko", seconds: +B.koT.toFixed(1), g: Math.round(g), zone });
      const sz = maybeSeize(g, e);
      if (sz) {
        B.koT += sz.t;
        B.downT = B.koT + 2 + sev * 6;
        B.confusion += sz.t * 0.6;
        B.ataxia += sz.t * 0.5;
      }
    }
    const skullOnHard = surf >= 2 && g >= 220;
    const brainTooFar = B.conc >= BRAIN_DEATH;
    if (!B.dead && (skullOnHard || brainTooFar)) {
      if (LETHAL) {
        B.dead = true;
        B.state = "dead";
        B.koT = Infinity;
        B.downT = Infinity;
        e.death = true;
        if (face) addSite(Object.assign({ part: "head", zone, kind: "gash", rate: 6e-3 }, siteFromZone(zone)));
        event({ t: "death", cause: skullOnHard ? "head on " + surfaceName : "brain injury", g: Math.round(g) });
      } else {
        B.state = "ko";
        B.koT = Math.max(B.koT, 35);
        B.downT = B.koT + 6;
        B.confusion = Math.max(B.confusion, 14);
        B.conc = Math.min(B.conc, BRAIN_DEATH * 0.92);
        e.ko = true;
        event({ t: "ko", seconds: +B.koT.toFixed(1), g: Math.round(g), zone, severe: true });
      }
    }
    B.events.push(e);
    return e;
  }
  function injure(kind, area, side, sev, dir, e) {
    let inj = B.injuries.find((i) => i.kind === kind && i.area === area);
    if (inj) {
      inj.sev = clamp2(Math.max(inj.sev, sev) + 0.1, 0, 1);
    } else {
      inj = { kind, area, side: side || 0, sev: clamp2(sev, 0, 1), t: 0, dir: dir || null };
      B.injuries.push(inj);
    }
    if (e) {
      e.injury = e.injury || [];
      e.injury.push(kind);
    }
    event({ t: "injury", kind, area, side: side || 0, sev: +inj.sev.toFixed(2) });
    return inj;
  }
  const JRANK = { sprain: 1, dislocated: 2, broken: 3 };
  function hurtJoint(joint, state2, sev, dir, e) {
    const old = B.joints[joint];
    if (old && JRANK[old.state] >= JRANK[state2]) {
      old.sev = clamp2(old.sev + sev * 0.3, 0, 1);
      return old;
    }
    B.joints[joint] = { state: state2, sev: clamp2(sev, 0, 1), dir: dir ? { x: dir.x, y: dir.y, z: dir.z } : null, t: 0 };
    B.pain = clamp2(B.pain + (state2 === "sprain" ? 0.25 : 0.6), 0, 1);
    if (e) {
      e.joint = joint;
      e.jointState = state2;
    }
    event({ t: "joint", joint, state: state2, sev: +sev.toFixed(2), dir: dir || null });
    return B.joints[joint];
  }
  function bleedInside(rate, area, e) {
    B.internal = Math.min(4e-3, B.internal + rate);
    injure("internal", area, 0, clamp2(B.internal / 2e-3, 0.2, 1), null, e);
  }
  function bodyInjury(part, imp, g, surfaceName, e, info) {
    const weapon = !!WEAPON[surfaceName], hard = !!HARD[surfaceName];
    const k = weapon ? 2.6 : hard ? 1.6 : B.boxing ? 0.55 : 1;
    const dir = info && info.dir ? info.dir : null;
    const side = info && info.side ? info.side : 0;
    const mk = addMark(part, info && info.local, imp * k);
    if (mk && (part === "chest" || part === "pelvis")) {
      mk.dent = Math.min(1, imp / 80);
      mk.dentAge = 0;
      e.dent = mk.dent;
    }
    if (mk) e.mark = +mk.amount.toFixed(2);
    if (part === "chest" || part === "pelvis") {
      const area = part === "pelvis" ? "gut" : side >= 0 ? "ribsL" : "ribsR";
      B.trauma[area] = clamp2(B.trauma[area] + imp * k / 260, 0, 2);
      if (area !== "gut" && (B.trauma[area] > 1 || imp * k > 120)) {
        const inj = injure("ribs", area, side, (B.trauma[area] - 0.6) * 0.8 + (weapon ? 0.3 : 0), dir, e);
        if (inj.sev > 0.7 || weapon && imp > 40) bleedInside(4e-4 + 6e-4 * inj.sev, area, e);
        e.crack = true;
        e.ribSide = area === "ribsL" ? "L" : "R";
        if (!inj.cracked) {
          inj.cracked = true;
          event({ t: "ribcrack", area, side: e.ribSide, sev: +inj.sev.toFixed(2) });
        }
      }
      if (area === "gut" && (B.trauma.gut > 1.2 || weapon && imp > 50)) bleedInside(5e-4, "gut", e);
    }
    const joint = PART_JOINT[part];
    if (joint) {
      const key = "j_" + joint;
      B.trauma[key] = clamp2((B.trauma[key] || 0) + imp * k / 140, 0, 3);
      const t = B.trauma[key];
      const frail = /^(kn|el)/.test(joint) ? 1.25 : /^(an|wr)/.test(joint) ? 1.1 : 0.85;
      const heavyObj = weapon || /^(brick|rock|chair)$/.test(surfaceName || "");
      const technique = surfaceName === "joint";
      if (technique && imp >= 35 || heavyObj && imp * frail > 55 || hard && imp > 110) {
        const state2 = technique && imp < 55 ? "dislocated" : /^sh|^hip/.test(joint) && !heavyObj ? "dislocated" : "broken";
        hurtJoint(joint, state2, clamp2(imp / 60, 0.4, 1), dir, e);
        e.snap = true;
      } else if (t * frail > 1.5) {
        hurtJoint(joint, "sprain", t / 3, dir, e);
      }
    }
  }
  function maybeSeize(g, e) {
    if (g < SEIZE_G) return null;
    const chance = Math.min(SEIZE_CHANCE_MAX, (g - SEIZE_G) / SEIZE_G_SPAN);
    if (RAND() >= chance) return null;
    const kind = RAND() < CONVULSION_SHARE ? "convulsion" : "fencing";
    const t = clamp2(SEIZE_MEAN + SEIZE_SD * gauss(RAND), SEIZE_MIN, SEIZE_MAX);
    const rec = { kind, t: +t.toFixed(1), g: Math.round(g), sev: +clamp2(0.55 + g / 600, 0.4, 1).toFixed(2) };
    B.seizure = rec;
    B.injuries.push({ kind: "brain", area: "head", side: 0, sev: rec.sev, t: 0, dir: null, seizure: kind });
    e.seizure = kind;
    e.seizureT = rec.t;
    event({ t: "seizure", kind, seconds: rec.t, g: Math.round(g) });
    return rec;
  }
  function headInjury(zone, imp, g, surf, surfaceName, e) {
    const weapon = !!WEAPON[surfaceName], hard = !!HARD[surfaceName];
    if (zone === "nose") {
      B.trauma.nose = clamp2(B.trauma.nose + imp / (B.boxing ? 260 : 120) * (weapon ? 2.5 : 1), 0, 2);
      if (B.trauma.nose > 1) {
        injure("nose", "nose", 0, B.trauma.nose - 0.6, null, e);
        e.crack = true;
      }
    }
    if (zone === "neck") {
      B.trauma.neck = clamp2(B.trauma.neck + imp / 90 * (weapon ? 2.5 : 1), 0, 2);
      B.pain = clamp2(B.pain + 0.2, 0, 1);
      e.choke = true;
      if (B.trauma.neck > 0.9) injure("neck", "neck", 0, B.trauma.neck - 0.5, null, e);
    }
    if (hard || weapon) {
      B.trauma.skull = clamp2(B.trauma.skull + (hard ? 0.18 : 0.4) + g / 600, 0, 3);
      if (!B.skullCracked && B.trauma.skull > 1.2) {
        B.skullCracked = true;
        e.skullCrack = true;
        const z = zone === "back" ? "back" : "forehead";
        addSite(Object.assign({ part: "head", zone: z, kind: "gash", rate: 5e-3 }, siteFromZone(z)));
        e.cut = true;
      }
      if (B.trauma.skull > 1 || g > 180) {
        injure("brain", "head", 0, B.trauma.skull / 2, null, e);
        if (B.trauma.skull > 1.6) bleedInside(4e-4, "head", e);
      }
    }
  }
  function knockdown() {
    B.knockdowns++;
    if (B.knockdowns >= 3) injure("brain", "head", 0, 0.25 * (B.knockdowns - 2), null, null);
  }
  function addMark(part, local, force) {
    const sev = clamp2((force - 6) / 62, 0, 1);
    if (sev <= 0.02) return null;
    const lp = local || { x: 0, y: 0, z: -0.08 };
    let m = B.marks.find((x) => x.part === part && Math.hypot(x.local.x - lp.x, x.local.y - lp.y, x.local.z - lp.z) < 0.07);
    if (!m) {
      if (B.marks.length >= 24) {
        B.marks.sort((a, b) => b.amount - a.amount);
        B.marks.length = 23;
      }
      m = {
        part,
        local: { x: +lp.x.toFixed(3), y: +lp.y.toFixed(3), z: +lp.z.toFixed(3) },
        amount: 0,
        age: 0,
        r: 0.04,
        hits: 0
      };
      B.marks.push(m);
    }
    m.hits = (m.hits || 0) + 1;
    m.amount = clamp2(m.amount + bruiseGain(sev, m.hits, m.amount), 0, 1);
    m.age = Math.min(m.age, 4);
    m.r = 0.04 + 0.055 * m.amount;
    return m;
  }
  function hurts() {
    const list = [];
    for (const i of B.injuries) list.push({ area: i.area, kind: i.kind, sev: i.sev, side: i.side });
    for (const j in B.joints) list.push({ area: j, kind: "joint:" + B.joints[j].state, sev: B.joints[j].sev, dir: B.joints[j].dir });
    if (B.sites.length) list.push({ area: "face", kind: "bleeding", sev: clamp2(B.faceBlood, 0.2, 1) });
    return list.sort((a, b) => b.sev - a.sev);
  }
  function siteFromZone(zone, local) {
    const lx = local ? local.x : 0;
    if (zone === "nose" || zone === "nose2") {
      const side = zone === "nose2" ? lx >= 0 ? -1 : 1 : lx >= 0 ? 1 : -1;
      return { local: { x: 0.013 * side, y: -0.021, z: -0.09 } };
    }
    if (zone === "lip" || zone === "mouth") {
      return { local: { x: clamp2(lx * 0.65, -0.032, 0.032), y: -0.052, z: -0.088 } };
    }
    const s = {
      nose: { x: 0.013, y: -0.021, z: -0.09 },
      lip: { x: 0, y: -0.052, z: -0.088 },
      mouth: { x: 0, y: -0.052, z: -0.088 },
      jaw: { x: 0.04, y: -0.06, z: -0.085 },
      forehead: { x: 0.02, y: 0.075, z: -0.075 },
      temple: { x: 0.085, y: 0.045, z: -0.045 },
      cheek: { x: 0.07, y: -0.01, z: -0.08 },
      eyeL: { x: -0.045, y: 0.015, z: -0.095 },
      eyeR: { x: 0.045, y: 0.015, z: -0.095 },
      back: { x: 0, y: 0.05, z: 0.09 },
      neck: { x: 0.03, y: -0.12, z: -0.04 }
    };
    return { local: s[zone] || s.forehead };
  }
  const BRUISE_ZONE = {
    nose: 1.15,
    lip: 1.05,
    eyeL: 1.2,
    eyeR: 1.2,
    cheek: 1,
    jaw: 1,
    temple: 0.95,
    forehead: 0.8,
    back: 0.45,
    neck: 0.9
  };
  function addBruise(zone, local, g, surf, omega, gain = 1) {
    const soft = surf <= 0.6;
    const base = (clamp2((g - 18) / 90, 0, 1) * 0.55 + clamp2((omega - 20) / 60, 0, 1) * 0.75) * (soft ? 1 : 0.85) * (BRUISE_ZONE[zone] ?? 1) * gain;
    if (base < 0.02) return null;
    let lp = local || { x: 0, y: 0, z: -0.09 };
    const eyeC = { x: lp.x >= 0 ? 0.045 : -0.045, y: 0.015, z: -0.092 };
    const eyeD = Math.hypot(lp.x - eyeC.x, lp.y - eyeC.y, lp.z - eyeC.z);
    if ((zone === "eyeL" || zone === "eyeR" || zone === "cheek" || zone === "temple" || zone === "nose" && Math.abs(lp.x) > 0.04) && eyeD < 0.058) {
      const k = zone === "eyeL" || zone === "eyeR" ? 0.62 : 0.5;
      lp = { x: lp.x + (eyeC.x - lp.x) * k, y: lp.y + (eyeC.y - lp.y) * k, z: lp.z + (eyeC.z - lp.z) * k };
      zone = lp.x >= 0 ? "eyeR" : "eyeL";
    }
    let s = B.bruise.find((b) => b.zone === zone || Math.hypot(b.local.x - lp.x, b.local.y - lp.y, b.local.z - lp.z) < 0.035);
    if (!s) {
      if (B.bruise.length >= 12) return null;
      s = {
        zone,
        local: { x: +lp.x.toFixed(3), y: +lp.y.toFixed(3), z: +lp.z.toFixed(3) },
        amount: 0,
        hits: 0,
        r: 0.042,
        deform: 0,
        crossed: false,
        age: 0
      };
      B.bruise.push(s);
    }
    s.hits++;
    s.amount = clamp2(s.amount + bruiseGain(clamp2(base, 0, 1), s.hits, s.amount) * Math.min(1.3, gain), 0, 1);
    s.age = Math.min(s.age || 0, 4);
    const wide = (gain > 1 ? 0.03 : 0.026) * (zone === "eyeL" || zone === "eyeR" ? 1.35 : 1);
    s.r = 0.022 + wide * s.amount;
    const before = s.deform;
    s.deform = gain > 1 ? clamp2((s.amount - 0.28) / 0.52, 0, 1) : clamp2((s.amount - 0.3) / 0.55, 0, 1);
    s.crossed = before < 0.4 && s.deform >= 0.4;
    return s;
  }
  function addSite(site) {
    const old = B.sites.find((s2) => s2.zone === site.zone);
    if (old) {
      old.rate = Math.max(old.rate, site.rate);
      return old;
    }
    const s = Object.assign({ poured: 0, t: 0, kind: "gash", part: "head" }, site);
    B.sites.push(s);
    return s;
  }
  function cut(part, zone, depth = 1) {
    const s = addSite(Object.assign({
      part,
      zone,
      kind: "knife",
      rate: 4e-3 + 6e-3 * clamp2(depth, 0, 1)
    }, siteFromZone(zone)));
    s.kind = "knife";
    event({ t: "cut", part, zone, rate: s.rate });
    return s;
  }
  function update(dt) {
    let lost = 0;
    for (const s of B.sites) {
      s.t += dt;
      const clot = s.kind === "knife" ? 0.35 : Math.max(0, 1 - s.t / (25 + 60 * (1 - B.soaked)));
      const rate = s.rate * clot;
      const pour = rate * dt;
      s.poured += pour;
      lost += pour;
      s.rateNow = rate;
    }
    if (B.internal > 0) {
      B.blood = Math.max(0, B.blood - B.internal * dt);
      B.internal = Math.max(0, B.internal - dt * 4e-6);
      B.fatigue = clamp2(B.fatigue + dt * B.internal * 4, 0, 1);
      B.pain = clamp2(B.pain + dt * B.internal * 8, 0, 1);
    }
    for (const k in B.trauma) B.trauma[k] = Math.max(0, B.trauma[k] - dt * 4e-3);
    for (const i of B.injuries) {
      i.t += dt;
      if (i.kind !== "internal") i.sev = Math.max(0.15, i.sev - dt * 15e-4);
    }
    for (const k in B.joints) {
      const j = B.joints[k];
      j.t += dt;
      if (j.state === "sprain") {
        j.sev -= dt * 6e-3;
        if (j.sev <= 0) delete B.joints[k];
      }
    }
    for (let i = B.marks.length - 1; i >= 0; i--) {
      const m = B.marks[i];
      m.age += dt;
      m.amount = bruiseFade(m.amount, m.age, dt);
      if (m.amount <= 0.01) B.marks.splice(i, 1);
    }
    for (let i = B.bruise.length - 1; i >= 0; i--) {
      const b = B.bruise[i];
      b.age = (b.age || 0) + dt;
      b.amount = bruiseFade(b.amount, b.age, dt);
      b.deform = clamp2((b.amount - 0.3) / 0.55, 0, 1);
      if (b.amount <= 0.01) B.bruise.splice(i, 1);
    }
    if (lost > 0) {
      B.blood = Math.max(0, B.blood - lost);
      B.soaked = clamp2(B.soaked + lost * 0.55, 0, 1);
      if (B.sites.some((s) => s.zone !== "nose")) B.faceBlood = clamp2(B.faceBlood + lost * 0.9, 0, 1);
    }
    if (!B.dead) {
      if (B.blood < 2.6 && B.state !== "ko") {
        B.state = "ko";
        B.koT = Math.max(B.koT, 8);
        B.downT = Math.max(B.downT, 10);
        B.confusion = 8;
        event({ t: "shock", blood: +B.blood.toFixed(2) });
      }
      if (B.blood < 1.9) {
        if (LETHAL) {
          B.dead = true;
          B.state = "dead";
          B.koT = Infinity;
          B.downT = Infinity;
          event({ t: "death", cause: "blood loss" });
        } else {
          B.blood = Math.max(1.9, B.blood);
          if (B.state !== "ko") {
            B.state = "ko";
            B.confusion = Math.max(B.confusion, 10);
          }
          B.koT = Math.max(B.koT || 0, 30);
          B.downT = Math.max(B.downT || 0, 36);
        }
      }
    }
    if (B.state === "ko") {
      B.koT -= dt;
      B.downT -= dt;
      if (B.koT <= 0 && !B.dead) {
        B.state = "dazed";
        event({ t: "wake", confusion: +B.confusion.toFixed(1) });
      }
    } else if (B.state === "dazed") {
      B.confusion -= dt;
      if (B.confusion <= 0) {
        B.state = "ok";
        event({ t: "recovered" });
      }
    }
    if (B.ataxia > 0) B.ataxia -= dt;
    if (B.liverT > 0) {
      B.liverT -= dt;
      if (B.liverT <= 0) {
        B.liverT = -1;
        B.liverDropT = 2.4 * B.liverSev;
        B.kneeT = Math.max(B.kneeT, 1.8);
        B.clutch = "R";
        B.pain = clamp2(B.pain + 0.35, 0, 1);
        B.fatigue = clamp2(B.fatigue + 0.18, 0, 1);
        event({ t: "liverdrop", sev: +B.liverSev.toFixed(2) });
      }
    }
    if (B.liverDropT > 0) B.liverDropT -= dt;
    if (B.windT > 0) B.windT -= dt;
    if (B.kneeT > 0) B.kneeT -= dt;
    if (B.liverDropT <= 0 && B.windT <= 0 && B.trauma.ribsL < 0.4 && B.trauma.ribsR < 0.4) B.clutch = null;
    if (B.guardEye > 0) B.guardEye -= dt;
    for (const k of ["L", "R"]) if (B.eye[k] > 0) B.eye[k] = Math.max(0, B.eye[k] - dt * 0.012);
    B.conc = Math.max(0, B.conc - dt * 25e-4);
    B.pain = Math.max(0, B.pain - dt * 0.06);
    B.fatigue = Math.max(0, B.fatigue - dt * 8e-3);
    B.wear = Math.max(0, B.wear - dt * 35e-4);
    B.bodyWear = Math.max(0, B.bodyWear - dt * 5e-3);
    B.rot = Math.max(0, B.rot - dt * 3);
    return B.events.length ? B.events.splice(0) : null;
  }
  function drive() {
    if (B.dead) return { phase: "dead" };
    if (B.state === "ko") return { phase: "ko" };
    if (B.state === "dazed") return { phase: "dazed", ataxia: B.ataxia > 0 };
    return { phase: "ok", guardEye: B.guardEye > 0 ? B.eye.L > B.eye.R ? "L" : "R" : null };
  }
  function occluded() {
    return clamp2(0.5 * B.eye.L + 0.5 * B.eye.R + (B.conc > 0.5 ? 0.15 : 0), 0, 0.9);
  }
  function state() {
    return {
      state: B.state,
      dead: B.dead,
      conc: +B.conc.toFixed(2),
      pain: +B.pain.toFixed(2),
      blood: +B.blood.toFixed(2),
      soaked: +B.soaked.toFixed(2),
      sites: B.sites.length,
      eyeL: +B.eye.L.toFixed(2),
      eyeR: +B.eye.R.toFixed(2),
      koT: +Math.min(999, B.koT).toFixed(1),
      ataxia: +Math.max(0, B.ataxia).toFixed(1),
      coup: Math.round(B.coup),
      seizure: B.seizure ? B.seizure.kind : null,
      wear: +B.wear.toFixed(2),
      bodyWear: +B.bodyWear.toFixed(2),
      bruise: B.bruise.length,
      marks: B.marks.length,
      bruiseAmt: +B.bruise.reduce((m, b) => Math.max(m, b.amount), 0).toFixed(2),
      markAmt: +B.marks.reduce((m, b) => Math.max(m, b.amount), 0).toFixed(2),
      internal: +(B.internal * 1e3).toFixed(2),
      injuries: B.injuries.map((i) => i.kind + ":" + i.area + ":" + i.sev.toFixed(2)),
      joints: Object.keys(B.joints).map((k) => k + ":" + B.joints[k].state),
      swell: +B.bruise.reduce((m, b) => Math.max(m, b.deform), 0).toFixed(2)
    };
  }
  function vitals() {
    let brain = 0;
    for (const i of B.injuries) if (i.kind === "brain") brain = Math.max(brain, i.sev);
    const strength = clamp2(1 - 0.6 * B.fatigue - 0.3 * B.pain - 0.25 * Math.min(1, brain), 0.15, 1);
    const health = clamp2(1 - 0.7 * B.conc - 0.5 * brain - 0.3 * (1 - B.blood / BLOOD_L), 0, 1);
    return { strength, health };
  }
  function reset() {
    B.blood = BLOOD_L;
    B.conc = 0;
    B.rot = 0;
    B.coup = 0;
    B.pain = 0;
    B.fatigue = 0;
    B.eye.L = 0;
    B.eye.R = 0;
    B.guardEye = 0;
    B.sites.length = 0;
    B.bruise.length = 0;
    B.marks.length = 0;
    B.soaked = 0;
    B.faceBlood = 0;
    B.state = opts.initialState || "ok";
    B.koT = 0;
    B.downT = 0;
    B.confusion = 0;
    B.ataxia = 0;
    B.seizure = null;
    B.dead = false;
    for (const k in B.trauma) B.trauma[k] = 0;
    B.teeth = 28;
    B.skullCracked = false;
    B.injuries.length = 0;
    B.joints = {};
    B.internal = 0;
    B.knockdowns = 0;
    B.wear = 0;
    B.bodyWear = 0;
    B.liverT = -1;
    B.liverSev = 0;
    B.liverDropT = 0;
    B.windT = 0;
    B.clutch = null;
    B.kneeT = 0;
    B.events.length = 0;
    return B;
  }
  return { B, hit, cut, update, drive, occluded, state, addSite, SURFACE, hurtJoint, injure, knockdown, hurts, vitals, reset };
}
function arenaSurface(name) {
  return name === "ring" ? "canvas" : "asphalt";
}

// HitDetection/trauma.js
var clamp3 = (v, a, b) => v < a ? a : v > b ? b : v;
var HARDNESS = {
  glove: 0.45,
  knuckle: 1,
  palm: 0.5,
  elbow: 1.15,
  ball: 0.3,
  foot: 1.6,
  canvas: 0.35,
  asphalt: 2.4,
  concrete: 2.6,
  wood: 1.8,
  metal: 3,
  steel: 3.2,
  brick: 2.6,
  bat: 2.8,
  pipe: 3,
  weapon: 2.8,
  edge: 3.4,
  curb: 3.2,
  glass: 3
};
var CONTACT_MS2 = {
  glove: 22,
  knuckle: 12,
  palm: 18,
  elbow: 9,
  ball: 30,
  foot: 10,
  hard: 4,
  bat: 5,
  pipe: 4,
  weapon: 5,
  edge: 3
};
var HEAD_MASS2 = 5;
var HEAD_INERTIA = 0.045;
var CONCUSSION_G2 = 45;
var KO = {
  brainKO: 0.9,
  // concussion index that loses consciousness
  brainDeath: 1.9,
  // concussion index of critical brain trauma
  bareKnuckleOneShotG: 158,
  glovedOneShotG: 200,
  universalOneShotG: 290,
  oneShotOmega: 85,
  // rad/s rotational speed of the head
  skullHardSurfaceG: 220,
  // hard surface (hardness >= 2.0) and g >= 220
  hardSurfaceMin: 2,
  recoverable: { minKoSeconds: 3.5, maxKoSeconds: 58.5, minGloved: 4.5, maxGloved: 30.5 },
  criticalKoSeconds: 35,
  seizureFloorG: 255
  // fencing response / convulsion only for very hard hits
};
function massHardnessG({ j, targetMass = 6, surface = "knuckle", hardness = null, contactMs = null }) {
  const hard = hardness != null ? hardness : HARDNESS[surface] ?? 1;
  const ms = contactMs != null ? contactMs : CONTACT_MS2[surface] ?? (hard > 1.5 ? 4 : 12);
  const dv = Math.max(0, j || 0) / Math.max(0.1, targetMass);
  return { g: dv / (ms / 1e3) / 9.81 * hard, hardness: hard, contactMs: ms };
}
function rotationalLoad(j, isHead = true) {
  return Math.max(0, j || 0) * (isHead ? 0.075 : 0.02) / HEAD_INERTIA;
}
function concussionAdd({ g, omega, zone = "face", hardness = 1, boxing = false }) {
  if (boxing) {
    const add4 = clamp3((g - 30) / 250, 0, 1) * 0.35 + clamp3((omega - 25) / 80, 0, 1) * 0.45 + (zone === "jaw" || zone === "temple" ? 0.04 : 0);
    return add4 * 0.72;
  }
  let add3 = clamp3((g - CONCUSSION_G2) / 260, 0, 1.1) * 0.55 + clamp3((omega - 35) / 70, 0, 1) * 0.45 + (zone === "jaw" || zone === "temple" ? 0.05 : 0);
  if (hardness >= 2) add3 *= 1.8;
  return add3;
}
function concussiveKO({ g = 0, omega = 0, hardness = 1, boxing = false, conc = 0, wear = 0 }) {
  const oneShot = boxing ? g >= KO.glovedOneShotG || omega >= KO.oneShotOmega : g >= KO.bareKnuckleOneShotG && hardness >= 1 || g >= KO.universalOneShotG;
  const threshold = KO.brainKO * (boxing ? 1 - 0.55 * wear : 1);
  return conc >= threshold || oneShot;
}
function headTraumaClass({
  g = 0,
  omega = 0,
  surface = "knuckle",
  hardness = null,
  boxing = false,
  conc = 0,
  wear = 0,
  lethal = false,
  contactMs = null
}) {
  const hard = hardness != null ? hardness : HARDNESS[surface] ?? 1;
  const ms = contactMs != null ? contactMs : CONTACT_MS2[surface] ?? (hard > 1.5 ? 4 : 12);
  const skullOnHard = hard >= KO.hardSurfaceMin && g >= KO.skullHardSurfaceG;
  const brainTooFar = conc >= KO.brainDeath;
  const criticalHeadTrauma = skullOnHard || brainTooFar;
  const koNow = concussiveKO({ g, omega, hardness: hard, boxing, conc, wear });
  const recoverableKO = koNow && !criticalHeadTrauma;
  const sev = clamp3((conc - KO.brainKO) / 1, 0, 1);
  let koSeconds = 0;
  if (koNow) {
    koSeconds = (boxing ? KO.recoverable.minGloved : KO.recoverable.minKoSeconds) + sev * (boxing ? 26 : 55) + (g > 180 ? 30 : 0);
  }
  let fatal = false;
  if (criticalHeadTrauma) {
    if (lethal) fatal = true;
    else koSeconds = Math.max(koSeconds, KO.criticalKoSeconds);
  }
  return {
    hardness: hard,
    contactMs: ms,
    koNow,
    recoverableKO,
    criticalHeadTrauma,
    fatal,
    koSeconds: +koSeconds.toFixed(2),
    severe: criticalHeadTrauma || g > 180
  };
}
function surfaceFromCollider({ shape = "other", half = null, arena = null } = {}) {
  if (shape === "cylinder" || shape === "ball" || shape === "capsule") return { surface: "metal", edge: false, hardness: HARDNESS.metal };
  if (shape === "edge") return { surface: "edge", edge: true, hardness: HARDNESS.edge };
  if (shape === "cuboid") {
    if (!half) return { surface: "concrete", edge: false, hardness: HARDNESS.concrete };
    const thin = Math.min(half.x, half.y, half.z);
    const big = Math.max(half.x, half.y, half.z);
    if (thin <= 0.06) {
      const edge = thin <= 0.025;
      return { surface: edge ? "edge" : arena === "ring" ? "metal" : "wood", edge, hardness: edge ? HARDNESS.edge : arena === "ring" ? HARDNESS.metal : HARDNESS.wood };
    }
    if (thin >= 0.4) return { surface: "concrete", edge: false, hardness: HARDNESS.concrete };
    if (big >= 1.5) return { surface: "concrete", edge: false, hardness: HARDNESS.concrete };
    return { surface: "wood", edge: false, hardness: HARDNESS.wood };
  }
  return { surface: "concrete", edge: false, hardness: HARDNESS.concrete };
}
function surfaceImpact({
  part = "head",
  speedDrop = 0,
  surface = "concrete",
  edge = false,
  hardness = null,
  boxing = false,
  conc = 0,
  wear = 0,
  lethal = false
}) {
  if (!(speedDrop > 0)) return null;
  const hard = hardness != null ? hardness : edge ? HARDNESS.edge : HARDNESS[surface] ?? 2.6;
  const j = 5 * speedDrop * 0.9;
  const { g } = massHardnessG({ j, targetMass: part === "head" ? HEAD_MASS2 : 22, hardness: hard, surface: edge ? "edge" : surface });
  const omega = part === "head" ? rotationalLoad(j, true) : 0;
  const cls = headTraumaClass({ g, omega, hardness: hard, boxing, conc, wear, lethal });
  return { j: +j.toFixed(2), g: Math.round(g), omega: Math.round(omega), surface: edge ? "edge" : surface, ...cls };
}
function limbKind(part) {
  if (/^(uarm|farm|hand)/.test(part || "")) return "arm";
  if (/^(thigh|shin|foot)/.test(part || "")) return "leg";
  return null;
}

// HitDetection/fist.js
var FIST_MASS = 2.2;
var WEAPON_HARDNESS = 2.8;
var FIST_ENVELOPE = {
  knuckles: {
    // four knuckle heads spread along X; middle/ring sit ~3 mm higher (dorsal)
    spheres: [
      { name: "knuckle_index", center: [0.03, 0.014, -0.108], radius: 0.0155 },
      { name: "knuckle_middle", center: [0.01, 0.017, -0.117], radius: 0.0165 },
      { name: "knuckle_ring", center: [-0.01, 0.016, -0.114], radius: 0.016 },
      { name: "knuckle_pinky", center: [-0.03, 0.012, -0.104], radius: 0.0145 }
    ],
    // ridge capsule across the knuckle row (proximal phalanx heads)
    ridge: { name: "knuckle_ridge", a: [-0.044, 4e-3, -0.098], b: [0.04, 6e-3, -0.1], radius: 0.0145 }
  },
  thumbRidge: {
    name: "thumb_ridge",
    a: [0.028, -6e-3, -0.052],
    b: [0.043, -0.02, -0.094],
    radius: 0.0135
  },
  palm: {
    name: "palm",
    shape: "box",
    center: [0, -0.01, -0.052],
    halfExtents: [0.04, 0.018, 0.045],
    radius: 0.018
  },
  underside: {
    name: "palm_underside",
    shape: "box",
    center: [0, -0.03, -0.05],
    halfExtents: [0.034, 0.011, 0.038],
    radius: 0.011
  },
  heel: { name: "heel_of_hand", center: [0, -0.012, -0.014], radius: 0.019 }
};
function fistParts(opts = {}) {
  const s = opts.scale || 1;
  const mirror = opts.side === -1 ? -1 : 1;
  const out = [];
  const mx = (a) => [a[0] * mirror * s, a[1] * s, a[2] * s];
  const K = FIST_ENVELOPE.knuckles;
  for (const sp of K.spheres)
    out.push({ name: sp.name, role: "knuckles", shape: "ball", center: mx(sp.center), radius: sp.radius * s });
  out.push({
    name: K.ridge.name,
    role: "knuckles",
    shape: "capsule",
    a: mx(K.ridge.a),
    b: mx(K.ridge.b),
    radius: K.ridge.radius * s
  });
  const T = FIST_ENVELOPE.thumbRidge;
  out.push({ name: T.name, role: "thumb", shape: "capsule", a: mx(T.a), b: mx(T.b), radius: T.radius * s });
  const P = FIST_ENVELOPE.palm, U = FIST_ENVELOPE.underside, H = FIST_ENVELOPE.heel;
  out.push({
    name: P.name,
    role: "palm",
    shape: "box",
    center: mx(P.center),
    halfExtents: [P.halfExtents[0] * s, P.halfExtents[1] * s, P.halfExtents[2] * s]
  });
  out.push({
    name: U.name,
    role: "underside",
    shape: "box",
    center: mx(U.center),
    halfExtents: [U.halfExtents[0] * s, U.halfExtents[1] * s, U.halfExtents[2] * s]
  });
  out.push({ name: H.name, role: "palm", shape: "ball", center: mx(H.center), radius: H.radius * s });
  return out;
}
var v3 = (x, y, z) => ({ x, y, z });
var add = (a, b) => v3(a.x + b.x, a.y + b.y, a.z + b.z);
var sub = (a, b) => v3(a.x - b.x, a.y - b.y, a.z - b.z);
var scale = (a, s) => v3(a.x * s, a.y * s, a.z * s);
var cross = (a, b) => v3(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x);
var quatRot = (q, v) => {
  const { x, y, z, w } = q;
  const tx = 2 * (y * v.z - z * v.y), ty = 2 * (z * v.x - x * v.z), tz = 2 * (x * v.y - y * v.x);
  return v3(v.x + w * tx + (y * tz - z * ty), v.y + w * ty + (z * tx - x * tz), v.z + w * tz + (x * ty - y * tx));
};
function contactVelocity(handVel, handOmega, rOffset) {
  const o = rOffset || v3(0, 0, 0);
  const w = handOmega || v3(0, 0, 0);
  const v = handVel || v3(0, 0, 0);
  const wxo = cross(w, o);
  return { x: v.x + wxo.x, y: v.y + wxo.y, z: v.z + wxo.z };
}
function heldWeaponContact({ handVel, handOmega, rOffset, weaponLinVel = null, weaponAngVel = null, rWeapon = null }) {
  const handPart = contactVelocity(handVel, handOmega, rOffset);
  if (!weaponLinVel && !weaponAngVel) return handPart;
  const extra = contactVelocity(weaponLinVel || v3(0, 0, 0), weaponAngVel || v3(0, 0, 0), rWeapon || v3(0, 0, 0));
  return add(handPart, extra);
}
function fistEnvelopeWorld(pose, opts = {}) {
  const p = pose.p || pose.position || v3(0, 0, 0);
  const q = pose.q || pose.quaternion || { x: 0, y: 0, z: 0, w: 1 };
  const parts = fistParts(opts);
  const arr = (a) => v3(a[0], a[1], a[2]);
  return parts.map((part) => {
    if (part.shape === "ball") return { ...part, center: add(p, quatRot(q, arr(part.center))) };
    if (part.shape === "capsule") return { ...part, a: add(p, quatRot(q, arr(part.a))), b: add(p, quatRot(q, arr(part.b))) };
    const c = add(p, quatRot(q, arr(part.center)));
    return { ...part, center: c, halfExtents: part.halfExtents };
  });
}
function fistGapAt(point, pose, opts = {}) {
  const parts = fistEnvelopeWorld(pose, opts);
  let best = Infinity, bestPart = null;
  for (const part of parts) {
    let d;
    if (part.shape === "ball") {
      d = Math.hypot(point.x - part.center.x, point.y - part.center.y, point.z - part.center.z) - part.radius;
    } else if (part.shape === "capsule") {
      const ab = sub(part.b, part.a);
      const ap = sub(point, part.a);
      const l2 = ab.x * ab.x + ab.y * ab.y + ab.z * ab.z || 1e-9;
      const t = Math.max(0, Math.min(1, (ap.x * ab.x + ap.y * ab.y + ap.z * ab.z) / l2));
      const c = add(part.a, scale(ab, t));
      d = Math.hypot(point.x - c.x, point.y - c.y, point.z - c.z) - part.radius;
    } else {
      const l = quatRot(
        invQ(pose.q || pose.quaternion || { x: 0, y: 0, z: 0, w: 1 }),
        sub(point, pose.p || pose.position || v3(0, 0, 0))
      );
      const c = part.center;
      const h = part.halfExtents;
      const dx = Math.abs(l.x - c.x) - h[0], dy = Math.abs(l.y - c.y) - h[1], dz = Math.abs(l.z - c.z) - h[2];
      const ox = Math.max(dx, 0), oy = Math.max(dy, 0), oz = Math.max(dz, 0);
      d = Math.hypot(ox, oy, oz) + Math.min(Math.max(dx, dy, dz), 0);
    }
    if (d < best) {
      best = d;
      bestPart = part;
    }
  }
  return { gap: best, part: bestPart ? bestPart.name : null, role: bestPart ? bestPart.role : null };
}
function invQ(q) {
  return { x: -q.x, y: -q.y, z: -q.z, w: q.w };
}
function createFistColliders(RAPIER, rb, opts = {}) {
  const parts = fistParts(opts);
  const mass = (opts.mass || FIST_MASS) / parts.length;
  const colliders = [];
  for (const part of parts) {
    let cd;
    if (part.shape === "ball") {
      cd = RAPIER.ColliderDesc.ball(part.radius).setTranslation(part.center[0], part.center[1], part.center[2]);
    } else if (part.shape === "capsule") {
      const a = v3(...part.a), b = v3(...part.b);
      const mid = scale(add(a, b), 0.5);
      const dir = sub(b, a);
      const len = Math.hypot(dir.x, dir.y, dir.z);
      const halfH = Math.max(1e-3, len * 0.5 - part.radius);
      cd = RAPIER.ColliderDesc.capsule(halfH, part.radius).setTranslation(mid.x, mid.y, mid.z);
      if (len > 1e-6) {
        const axis = scale(dir, 1 / len);
        const q = quatFromUnitVectors(v3(0, 1, 0), axis);
        cd.setRotation(q);
      }
    } else {
      cd = RAPIER.ColliderDesc.cuboid(part.halfExtents[0], part.halfExtents[1], part.halfExtents[2]).setTranslation(part.center[0], part.center[1], part.center[2]);
    }
    cd.setMass(mass).setRestitution(0.05).setFriction(0.7);
    if (opts.collisionGroups != null) cd.setCollisionGroups(opts.collisionGroups);
    const entry = { part: part.name, role: part.role, collider: null };
    if (opts.world && rb) entry.collider = opts.world.createCollider(cd, rb);
    else if (rb && rb.createCollider) entry.collider = rb.createCollider(cd);
    colliders.push(entry);
  }
  return colliders;
}
function quatFromUnitVectors(from, to) {
  const d = from.x * to.x + from.y * to.y + from.z * to.z;
  if (d > 0.999999) return { x: 0, y: 0, z: 0, w: 1 };
  if (d < -0.999999) return { x: 1, y: 0, z: 0, w: 0 };
  const c = cross(from, to);
  const w = 1 + d;
  const l = Math.hypot(c.x, c.y, c.z, w) || 1;
  return { x: c.x / l, y: c.y / l, z: c.z / l, w: w / l };
}
function classifyFistContact({ closed = true, dir, palmNormal }) {
  if (!closed) {
    const facing = palmNormal ? palmNormal.x * dir.x + palmNormal.y * dir.y + palmNormal.z * dir.z : 1;
    return facing > 0.15 ? "palm" : "backhand";
  }
  if (palmNormal && palmNormal.y > 0.6 && dir.y < -0.3) return "underside";
  return "knuckle";
}
function punchImpulse({ speed, gloved = false, open = false, scale: scale2 = 1, weapon = null, cap = 95 }) {
  const speedK = Math.max(0, speed || 0);
  if (weapon) {
    const mass2 = weapon.mass != null ? weapon.mass : 1.2;
    const hard = weapon.hardness != null ? weapon.hardness : WEAPON_HARDNESS;
    return Math.min(weapon.maxImpulse != null ? weapon.maxImpulse : 160, mass2 * speedK * 1.35 * hard * scale2);
  }
  const mass = gloved ? 3 : FIST_MASS;
  return Math.min(
    gloved ? Math.max(cap, 110) : cap,
    mass * speedK * (gloved ? 1.45 : open ? 1.45 : 1.7) * scale2
  );
}

// CoreRagdoll/reaction.js
var V3 = (x = 0, y = 0, z = 0) => ({ x, y, z });
var norm = (v) => {
  const l = Math.hypot(v.x, v.y, v.z) || 1;
  return { x: v.x / l, y: v.y / l, z: v.z / l };
};
var clamp4 = (v, a, b) => v < a ? a : v > b ? b : v;
function qConj2(q) {
  return { x: -q.x, y: -q.y, z: -q.z, w: q.w };
}
function rotVec2(q, v) {
  const { x, y, z, w } = q;
  const tx = 2 * (y * v.z - z * v.y), ty = 2 * (z * v.x - x * v.z), tz = 2 * (x * v.y - y * v.x);
  return { x: v.x + w * tx + (y * tz - z * ty), y: v.y + w * ty + (z * tx - x * tz), z: v.z + w * tz + (x * ty - y * tx) };
}
function createHitReactionSystem(RAPIER, world, opts = {}) {
  const floorY = typeof opts.floorY === "function" ? opts.floorY : () => opts.floorY || 0;
  const doll = createActiveRagdoll(RAPIER, world, Object.assign({
    ground: opts.ground === true,
    // package creates NO floor unless explicitly asked
    rand: opts.rand,
    stature: opts.stature,
    massScale: opts.massScale
  }, opts.doll || {}));
  const body = createBodyModel(Object.assign({
    surface: opts.surface || "concrete",
    boxing: false,
    lethal: opts.lethal === true,
    // default: critical head trauma = long recoverable KO
    rand: opts.rand,
    mass: opts.mass || 76
  }, opts.body || {}));
  const gore = opts.gore || null;
  const audio = opts.audio || null;
  const listeners = /* @__PURE__ */ new Map();
  const eventQueue = [];
  const fractures = /* @__PURE__ */ new Map();
  const clock = {
    time: 0,
    frame: 0,
    acc: 0,
    ctrlAcc: 0,
    physicsSteps: 0,
    controlSteps: 0,
    FIXED_DT,
    CONTROL_DT,
    CONTROL_HZ
  };
  let state = "idle";
  let dead = false;
  function emit(type, data) {
    const ev = Object.assign({ type, t: +clock.time.toFixed(4) }, data || {});
    eventQueue.push(ev);
    if (eventQueue.length > 256) eventQueue.shift();
    const set = listeners.get(type);
    if (set) for (const fn of set) {
      try {
        fn(ev);
      } catch (e) {
      }
    }
    const all = listeners.get("*");
    if (all) for (const fn of all) {
      try {
        fn(ev);
      } catch (e) {
      }
    }
    return ev;
  }
  function on(type, fn) {
    if (!listeners.has(type)) listeners.set(type, /* @__PURE__ */ new Set());
    listeners.get(type).add(fn);
    return () => listeners.get(type).delete(fn);
  }
  function drainEvents() {
    return eventQueue.splice(0, eventQueue.length);
  }
  function partFrame(partId) {
    const b = doll.bodies.get(partId);
    if (!b) return null;
    return { p: b.rb.translation(), q: b.rb.rotation() };
  }
  function toLocal(partId, point) {
    const f = partFrame(partId);
    if (!f) return { x: 0, y: 0, z: 0 };
    return rotVec2(qConj2(f.q), { x: point.x - f.p.x, y: point.y - f.p.y, z: point.z - f.p.z });
  }
  function fractureJoint(joint, { dir = null, sev = 1, impulse = 0, velocity = 0 } = {}) {
    if (!joint || fractures.has(joint)) return fractures.get(joint) || null;
    const limb = /^(el|wr|sh)/.test(joint) ? "arm" : /^(kn|an|hip)/.test(joint) ? "leg" : "other";
    const rec = {
      joint,
      limb,
      sev: clamp4(sev, 0.4, 1),
      dir: dir ? { ...dir } : null,
      impulse: +impulse.toFixed(1),
      velocity: +velocity.toFixed(2),
      // the broken joint keeps a permanent fracture angulation and its limb dangles
      angulationRad: FRACTURE.fractureAngulationRad,
      dangleCompliance: FRACTURE.dangleCompliance,
      bodies: (FRACTURE.jointToBodies[joint] || []).slice(),
      t: +clock.time.toFixed(3)
    };
    fractures.set(joint, rec);
    doll.ctl.limit[joint] = Math.max(doll.ctl.limit[joint] || 0, FRACTURE.breakLimitGive);
    if (!doll.ctl.dangle) doll.ctl.dangle = {};
    for (const id of rec.bodies) {
      doll.ctl.free[id] = true;
      doll.ctl.dangle[id] = FRACTURE.dangleCompliance;
    }
    if (body && body.hurtJoint) {
      try {
        body.hurtJoint(joint, "broken", rec.sev, dir, null);
      } catch (e) {
      }
    }
    emit("fracture", rec);
    return rec;
  }
  function checkFracture(part, { impulse = 0, velocity = 0, torque = 0, dir = null } = {}) {
    const joint = FRACTURE.partToJoint[part];
    if (!joint || fractures.has(joint)) return null;
    const kind = limbKind(part);
    if (!kind) return null;
    const impT = kind === "arm" ? FRACTURE.armImpulse : FRACTURE.legImpulse;
    const velT = kind === "arm" ? FRACTURE.armVelocity : FRACTURE.legVelocity;
    const tqT = kind === "arm" ? FRACTURE.armTorque : FRACTURE.legTorque;
    const byImpulse = impulse >= impT;
    const byVelocity = velocity >= velT;
    const byTorque = torque >= tqT;
    if (!byImpulse && !byVelocity && !byTorque) return null;
    const sev = clamp4(Math.max(impulse / impT, velocity / velT, torque / tqT) - 0.6, 0.5, 1);
    return fractureJoint(joint, { dir, sev, impulse, velocity });
  }
  function knockdown(seconds, info = {}) {
    const sec = Math.max(0.6, seconds || 3.5);
    body.B.state = "ko";
    body.B.koT = sec;
    body.B.downT = Math.max(body.B.downT || 0, sec + 2);
    doll.knockout(sec);
    state = "knocked_down";
    emit("knockdown", { seconds: sec, cause: info.cause || "ko", dir: info.dir || null });
    return sec;
  }
  function stagger(strength = 0.5, dir = null, info = {}) {
    if (doll.S.phase !== "stance" || dead) return false;
    const s = clamp4(strength, 0, 1.5);
    const d = dir ? norm(dir) : { x: 0, y: 0, z: -1 };
    doll.S.hitT = Math.max(doll.S.hitT, 0.18 + 0.22 * Math.min(1, s));
    doll.S.balance = Math.max(0, (doll.S.balance == null ? 1 : doll.S.balance) - 0.28 * s);
    const lx = Math.sin(doll.pose.yaw), lz = -Math.cos(doll.pose.yaw);
    const along = d.x * lx + d.z * lz;
    doll.S.stepTX = clamp4(along * 0.22 * s, -0.3, 0.3);
    state = "stagger";
    emit("stagger", { strength: +s.toFixed(2), dir: d, cause: info.cause || "hit" });
    return true;
  }
  function grab(part, target, info = {}) {
    if (!part || !target) return false;
    const ok = doll.grip(part, target, info);
    if (ok) emit("grab", { part, target: { x: target.x, y: target.y, z: target.z }, strength: info.strength != null ? info.strength : null });
    return ok;
  }
  function release(part, vel) {
    const n = doll.releaseGrip(part, vel);
    if (n > 0) emit("release", { part: part || "all", count: n, threw: !!(vel && Math.hypot(vel.x || 0, vel.y || 0, vel.z || 0) > 0.35) });
    return n;
  }
  function applyHit(hit = {}) {
    const part = hit.part || "chest";
    const b = doll.bodies.get(part);
    if (!b) return null;
    const dir = norm(hit.dir || { x: 0, y: 0, z: 1 });
    const j = Math.max(0, hit.impulse || 0);
    if (j < 0.5 && !(hit.contactVelocity || hit.velocity)) return null;
    const p = b.rb.translation();
    const point = hit.point ? { x: hit.point.x, y: hit.point.y, z: hit.point.z } : { x: p.x, y: p.y, z: p.z };
    const surface = hit.surface || "knuckle";
    const headFrame = partFrame("head");
    const headLocal = headFrame ? rotVec2(qConj2(headFrame.q), {
      x: point.x - headFrame.p.x,
      y: point.y - headFrame.p.y,
      z: point.z - headFrame.p.z
    }) : { x: 0, y: 0, z: -0.08 };
    const partLocal = toLocal(part, point);
    const chestFrame = partFrame("chest");
    const side = chestFrame ? rotVec2(qConj2(chestFrame.q), {
      x: point.x - chestFrame.p.x,
      y: 0,
      z: point.z - chestFrame.p.z
    }).x > 0 ? 1 : -1 : 1;
    const preConc = body.B.conc;
    const e = body.hit(part, j, point, headLocal, surface, { dir, local: partLocal, side });
    if (!e) return null;
    let cvel = 0;
    if (typeof hit.contactVelocity === "number") cvel = hit.contactVelocity;
    else if (hit.velocity != null) cvel = typeof hit.velocity === "number" ? hit.velocity : Math.hypot(hit.velocity.x, hit.velocity.y, hit.velocity.z);
    else if (hit.handVel) {
      const rOff = hit.handOrigin ? { x: point.x - hit.handOrigin.x, y: point.y - hit.handOrigin.y, z: point.z - hit.handOrigin.z } : { x: 0, y: 0, z: 0 };
      const cv = contactVelocity(hit.handVel, hit.handOmega || V3(), rOff);
      cvel = Math.hypot(cv.x, cv.y, cv.z);
    } else if (hit.speed != null) cvel = hit.speed;
    else if (j > 0) cvel = j / FIST_MASS;
    let traumaClass = null;
    if (part === "head") {
      const hard = hit.hardness != null ? hit.hardness : HARDNESS[surface] ?? 1;
      const zone = headZone(headLocal);
      const g = e.g != null ? e.g : massHardnessG({ j, targetMass: 5, surface, hardness: hard }).g;
      traumaClass = headTraumaClass({
        g,
        omega: e.omega != null ? e.omega : rotationalLoad(j, true),
        hardness: hard,
        boxing: !!body.B.boxing,
        conc: preConc,
        wear: body.B.wear,
        lethal: opts.lethal === true
      });
      e.traumaClass = traumaClass;
    }
    const jj = doll.hitAt(part, dir, j, point, { conc: body.B.conc });
    let fracture = null;
    if (part !== "head") {
      fracture = checkFracture(part, { impulse: j, velocity: cvel, torque: hit.torque || 0, dir });
    }
    if (e.death) {
      dead = true;
      doll.kill();
      state = "knocked_down";
      emit("death", { cause: e.cause || "head on " + surface, part, g: e.g || 0 });
    } else if (e.ko) {
      if (doll.S.phase === "stance" || doll.S.phase === "falling") {
        doll.knockout(body.B.koT);
        state = "knocked_down";
      }
    } else if (!fracture && doll.S.phase === "stance" && (doll.S.hitT > 0.2 || doll.S.balance < 0.65)) {
      state = "stagger";
    }
    const out = {
      part,
      impulse: j,
      appliedImpulse: +jj.toFixed(1),
      dir,
      point,
      surface,
      contactVelocity: +cvel.toFixed(2),
      zone: e.zone || null,
      handSide: hit.handSide || null,
      ko: !!e.ko,
      death: !!e.death,
      fracture,
      traumaClass,
      g: e.g || 0,
      omega: e.omega || 0,
      coords: { partLocal, headLocal }
    };
    emit("hit", Object.assign({ bodyEvent: e }, out));
    if (gore && gore.onHit) {
      try {
        gore.onHit(out, e, body.B);
      } catch (err) {
      }
    }
    if (audio && audio.playImpact) {
      try {
        audio.playImpact(out, e);
      } catch (err) {
      }
    }
    return out;
  }
  function applyHandHit(hit = {}) {
    const hand = hit.handPose || hit.hand;
    if (!hand || !hand.p) return null;
    const origin = hand.p, quat = hand.q || { x: 0, y: 0, z: 0, w: 1 };
    const part = hit.part || "head";
    const b = doll.bodies.get(part);
    if (!b) return null;
    const bp = b.rb.translation();
    const point = hit.point ? { x: hit.point.x, y: hit.point.y, z: hit.point.z } : { x: bp.x, y: bp.y, z: bp.z };
    const rOffset = { x: point.x - origin.x, y: point.y - origin.y, z: point.z - origin.z };
    const vc = contactVelocity(hit.handVel || V3(), hit.handOmega || V3(), rOffset);
    const speed = Math.hypot(vc.x, vc.y, vc.z);
    const dir = hit.dir ? norm(hit.dir) : speed > 1e-4 ? { x: vc.x / speed, y: vc.y / speed, z: vc.z / speed } : { x: 0, y: 0, z: 1 };
    const palmNormal = rotVec2(quat, { x: 0, y: -1, z: 0 });
    const closed = hit.closed !== false;
    const surface = hit.surface || classifyFistContact({ closed, dir, palmNormal });
    let impulse = hit.impulse;
    if (impulse == null) {
      if (hit.weapon) {
        const wv = heldWeaponContact({
          handVel: hit.handVel,
          handOmega: hit.handOmega,
          rOffset,
          weaponLinVel: hit.weapon.linVel || null,
          weaponAngVel: hit.weapon.angVel || null,
          rWeapon: hit.weapon.r || null
        });
        const wsp = Math.hypot(wv.x, wv.y, wv.z);
        impulse = punchImpulse({ speed: wsp, scale: hit.scale || 1, weapon: hit.weapon });
      } else {
        impulse = punchImpulse({ speed, gloved: !!hit.gloved, open: !closed, scale: hit.scale || 1, cap: hit.cap || 95 });
      }
    }
    const rebound = speed > 0.9 ? { x: -dir.x * speed * 0.12, y: -dir.y * speed * 0.12 + 0.12, z: -dir.z * speed * 0.12 } : V3();
    const out = applyHit(Object.assign({}, hit, {
      part,
      point,
      dir,
      surface,
      impulse,
      handVel: hit.handVel,
      handOmega: hit.handOmega,
      handOrigin: origin,
      contactVelocity: speed
    }));
    return out ? Object.assign(out, { rebound, speed: +speed.toFixed(2) }) : null;
  }
  function applySurfaceImpact(info = {}) {
    const part = info.part || "chest";
    const b = doll.bodies.get(part);
    if (!b) return null;
    const p = b.rb.translation();
    const point = info.point ? { ...info.point } : { x: p.x, y: p.y, z: p.z };
    const dir = norm(info.dir || { x: 0, y: 1, z: 0 });
    const surf = surfaceImpact({
      part,
      speedDrop: info.speedDrop || 0,
      surface: info.surface || "concrete",
      edge: !!info.edge,
      hardness: info.hardness,
      boxing: !!body.B.boxing,
      conc: body.B.conc,
      wear: body.B.wear,
      lethal: opts.lethal === true
    });
    if (!surf) return null;
    const out = applyHit({
      part,
      point,
      dir,
      impulse: surf.j,
      surface: info.edge ? "edge" : info.surface || "concrete",
      hardness: info.hardness,
      contactVelocity: info.contactVelocity
    });
    if (out) {
      out.surfaceClass = surf;
      emit("surface-impact", { part, surface: surf.surface, edge: !!info.edge, g: surf.g, class: surf });
    }
    return out;
  }
  function shove(info = {}) {
    const part = info.part || "chest";
    const dir = norm(info.dir || { x: 0, y: 0, z: 1 });
    const forceN = info.forceN != null ? info.forceN : 300;
    const dt = info.dt || FIXED_DT;
    const J = doll.shove(part, dir, forceN, dt, info.point || void 0);
    if (J > 0 && state === "idle" && doll.S.phase === "stance" && (doll.S.shoveJ || 0) > 25) {
      state = "stagger";
      emit("stagger", { strength: +clamp4((doll.S.shoveJ || 0) / 90, 0, 1.5).toFixed(2), dir, cause: "shove" });
    }
    return J;
  }
  function emitBodyEvent(e) {
    if (!e || e.t === "hit") return;
    emit(e.t, e);
    if (e.t === "death" && !dead) {
      dead = true;
      doll.kill();
      state = "knocked_down";
    }
  }
  function controlTick(dt) {
    const pev = body.update(dt);
    if (pev) for (const e of pev) emitBodyEvent(e);
    const ph = doll.S.phase;
    if (state === "stagger" && ph === "stance" && doll.S.hitT <= 0) {
      state = "idle";
      emit("ready", { reason: "stagger-end" });
    }
    if (state === "knocked_down" && ph === "limp" && (doll.S.downT || 0) > 0) {
      state = "down";
      emit("down", { seconds: +(doll.S.downT || 0).toFixed(2) });
    }
    if ((state === "knocked_down" || state === "down") && ph === "recover") {
      state = "recovering";
      emit("recover-start", {});
    }
    if ((state === "recovering" || state === "knocked_down" || state === "down") && ph === "stance") {
      if (dead) {
        emit("ready", { reason: "dead" });
        return;
      }
      state = "idle";
      emit("ready", { reason: "recovered" });
    }
  }
  function update(dtRaw) {
    const dt = clamp4(typeof dtRaw === "number" && isFinite(dtRaw) ? dtRaw : 0, 0, MAX_DELTA_TIME);
    clock.frame++;
    clock.acc += dt;
    clock.ctrlAcc += dt;
    let steps = 0, ctrl = 0;
    world.timestep = FIXED_DT;
    while (clock.acc >= FIXED_DT - 1e-12 && steps < MAX_SUBSTEPS) {
      clock.acc -= FIXED_DT;
      steps++;
      clock.physicsSteps++;
      clock.time += FIXED_DT;
      if (clock.ctrlAcc >= CONTROL_DT - 1e-9) {
        clock.ctrlAcc -= CONTROL_DT;
        clock.controlSteps++;
        ctrl++;
        try {
          controlTick(CONTROL_DT);
        } catch (e) {
        }
      }
      doll.step(FIXED_DT);
    }
    if (clock.acc > FIXED_DT * MAX_SUBSTEPS) clock.acc = 0;
    if (gore && gore.update) {
      try {
        gore.update(dt);
      } catch (e) {
      }
    }
    if (audio && audio.update) {
      try {
        audio.update(dt);
      } catch (e) {
      }
    }
    return { steps, control: ctrl, time: +clock.time.toFixed(4), phase: doll.S.phase, state };
  }
  function reset(info = {}) {
    const x = info.x || 0, z = info.z || 0, yaw = info.yaw || 0;
    const fy = info.floorY != null ? info.floorY : floorY();
    for (const b of doll.list) {
      b.rb.setLinvel(V3(), true);
      b.rb.setAngvel(V3(), true);
    }
    doll.reset();
    doll.ctl.guard = info.guard != null ? info.guard : opts.startGuard != null ? opts.startGuard : 0;
    doll.neutralPose(x, z, yaw, fy);
    doll.S.settle = info.settle != null ? info.settle : opts.settle != null ? opts.settle : 0.28;
    for (const k in doll.ctl.motor) delete doll.ctl.motor[k];
    for (const k in doll.ctl.limit) delete doll.ctl.limit[k];
    for (const k in doll.ctl.free) delete doll.ctl.free[k];
    doll.ctl.dangle = null;
    body.reset();
    fractures.clear();
    dead = false;
    state = "idle";
    clock.time = 0;
    clock.frame = 0;
    clock.acc = 0;
    clock.ctrlAcc = 0;
    clock.physicsSteps = 0;
    clock.controlSteps = 0;
    eventQueue.length = 0;
    if (gore && gore.reset) {
      try {
        gore.reset();
      } catch (e) {
      }
    }
    if (audio && audio.reset) {
      try {
        audio.reset();
      } catch (e) {
      }
    }
    return snapshot();
  }
  function snapshot() {
    return {
      state,
      dead,
      phase: doll.S.phase,
      body: body.state(),
      fractures: Array.from(fractures.values()).map((f) => ({ joint: f.joint, limb: f.limb, angulationRad: f.angulationRad })),
      clock: { time: +clock.time.toFixed(3), physicsSteps: clock.physicsSteps, controlSteps: clock.controlSteps },
      neutralPosture: NEUTRAL_POSTURE_RAD,
      grips: doll.gripState(),
      doll: doll.state()
    };
  }
  return {
    doll,
    body,
    clock,
    world,
    get state() {
      return state;
    },
    get dead() {
      return dead;
    },
    get fractures() {
      return fractures;
    },
    applyHit,
    applyHandHit,
    applySurfaceImpact,
    shove,
    stagger,
    knockdown,
    grab,
    release,
    fractureJoint,
    checkFracture,
    update,
    reset,
    snapshot,
    on,
    drainEvents
  };
}

// GoreSystem/blood.js
import * as THREE from "three";
var BLOOD_RGB = [112, 8, 10];
var BLOOD_LIMITS = {
  MAX_DECALS: 48,
  MAX_SPRAY_BURSTS: 24,
  MAX_POOL_NODES: 64,
  REANCHOR_DIST: 0.22,
  MAX_DROPS: 220,
  MAX_TEETH: 12,
  MAX_BLEED_SOURCES: 32,
  POOL_MAX_RADIUS: 0.5
};
var rgba = (a) => `rgba(${BLOOD_RGB[0]},${BLOOD_RGB[1]},${BLOOD_RGB[2]},${a.toFixed(3)})`;
var rim = (a) => `rgba(${BLOOD_RGB[0] * 0.62 | 0},${BLOOD_RGB[1] * 0.6 | 0},${BLOOD_RGB[2] * 0.6 | 0},${a.toFixed(3)})`;
function makeTexture(size, draw) {
  if (typeof document !== "undefined") {
    const cv = document.createElement("canvas");
    cv.width = cv.height = size;
    const c = cv.getContext("2d");
    draw(c, size);
    const t2 = new THREE.CanvasTexture(cv);
    t2.colorSpace = THREE.SRGBColorSpace;
    return t2;
  }
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const dx = (x / size - 0.5) * 2, dy = (y / size - 0.5) * 2;
    const d = Math.hypot(dx, dy);
    const a = Math.max(0, Math.min(1, 1 - d));
    const i = (y * size + x) * 4;
    data[i] = BLOOD_RGB[0];
    data[i + 1] = BLOOD_RGB[1];
    data[i + 2] = BLOOD_RGB[2];
    data[i + 3] = Math.round(255 * a);
  }
  const t = new THREE.DataTexture(data, size, size);
  t.colorSpace = THREE.SRGBColorSpace;
  t.needsUpdate = true;
  return t;
}
function poolTexture() {
  return makeTexture(256, (c, size) => {
    const cx = size / 2, cy = size / 2, lobes = [];
    for (let i = 0; i < 11; i++) {
      const a = i / 11 * Math.PI * 2 + 0.37 * i, d = size * (0.05 + 0.13 * (i * 7 % 5) / 5);
      lobes.push([cx + Math.cos(a) * d, cy + Math.sin(a) * d, size * (0.15 + 0.12 * (i * 3 % 4) / 4)]);
    }
    lobes.push([cx, cy, size * 0.27]);
    c.fillStyle = rim(0.95);
    for (const [x, y, r] of lobes) {
      c.beginPath();
      c.arc(x, y, r + size * 0.016, 0, 7);
      c.fill();
    }
    c.fillStyle = rgba(0.97);
    for (const [x, y, r] of lobes) {
      c.beginPath();
      c.arc(x, y, r, 0, 7);
      c.fill();
    }
    c.save();
    c.beginPath();
    for (const [x, y, r] of lobes) {
      c.moveTo(x + r, y);
      c.arc(x, y, r, 0, 7);
    }
    c.clip();
    const cg = c.createRadialGradient(cx, cy, 0, cx, cy, size * 0.24);
    cg.addColorStop(0, rim(0.5));
    cg.addColorStop(0.7, rim(0.2));
    cg.addColorStop(1, rim(0));
    c.fillStyle = cg;
    c.fillRect(0, 0, size, size);
    c.restore();
  });
}
function splatTexture() {
  return makeTexture(192, (c, size) => {
    const cx = size / 2, cy = size / 2, n = 11;
    c.fillStyle = rgba(0.95);
    for (let i = 0; i < n; i++) {
      const a = i / n * Math.PI * 2 + 0.23;
      const len = size * (0.16 + 0.12 * (i * 5 % 3) / 3), w = size * (0.012 + 0.02 * (i * 2 % 4) / 4);
      c.beginPath();
      c.moveTo(cx + Math.cos(a - 0.5) * w, cy + Math.sin(a - 0.5) * w);
      c.quadraticCurveTo(cx + Math.cos(a) * len * 0.6, cy + Math.sin(a) * len * 0.6, cx + Math.cos(a) * len, cy + Math.sin(a) * len);
      c.quadraticCurveTo(cx + Math.cos(a) * len * 0.6, cy + Math.sin(a) * len * 0.6, cx + Math.cos(a + 0.5) * w, cy + Math.sin(a + 0.5) * w);
      c.closePath();
      c.fill();
    }
    c.beginPath();
    c.arc(cx, cy, size * 0.15, 0, 7);
    c.fill();
  });
}
function spatterTexture() {
  return makeTexture(128, (c, size) => {
    const cx = size / 2, cy = size / 2;
    c.fillStyle = rgba(0.95);
    c.beginPath();
    c.arc(cx, cy, size * 0.16, 0, 7);
    c.fill();
    for (let i = 0; i < 16; i++) {
      const a = i * 2.399, d = size * (0.18 + 0.08 * (i * 3 % 5));
      c.fillStyle = rgba(0.78 + 0.04 * (i % 5));
      c.beginPath();
      c.ellipse(cx + Math.cos(a) * d, cy + Math.sin(a) * d, size * 0.03, size * 0.016, a, 0, 7);
      c.fill();
    }
  });
}
function dropDecalTexture() {
  return makeTexture(64, (c, size) => {
    const cx = size / 2, cy = size / 2;
    c.fillStyle = rim(0.95);
    c.beginPath();
    c.arc(cx, cy, size * 0.27, 0, 7);
    c.fill();
    c.fillStyle = rgba(0.95);
    c.beginPath();
    c.arc(cx, cy, size * 0.25, 0, 7);
    c.fill();
  });
}
function smearTexture() {
  return makeTexture(128, (c, size) => {
    for (let i = 0; i < 7; i++) {
      const y = size * (0.35 + 0.04 * i), w = size * (0.03 + 0.02 * (i % 3));
      const g = c.createLinearGradient(size * 0.1, 0, size * 0.95, 0);
      g.addColorStop(0, rgba(0.92));
      g.addColorStop(0.6, rgba(0.55));
      g.addColorStop(1, rgba(0));
      c.strokeStyle = g;
      c.lineWidth = w;
      c.lineCap = "round";
      c.beginPath();
      c.moveTo(size * 0.12, y);
      c.lineTo(size * (0.6 + 0.06 * (i % 4)), y);
      c.stroke();
    }
  });
}
function dropSpriteTexture() {
  return makeTexture(64, (c, size) => {
    const g = c.createLinearGradient(0, 0, 0, size);
    g.addColorStop(0, rgba(0.95));
    g.addColorStop(1, rgba(0.35));
    c.fillStyle = g;
    c.beginPath();
    c.ellipse(size / 2, size / 2, size * 0.11, size * 0.4, 0, 0, 7);
    c.fill();
  });
}
function createBloodSystem(opts = {}) {
  const scene = opts.scene || new THREE.Scene();
  const raycast = typeof opts.raycast === "function" ? opts.raycast : null;
  const floorY = typeof opts.floorY === "function" ? opts.floorY : () => opts.floorY || 0;
  const rand = typeof opts.rand === "function" ? opts.rand : Math.random;
  const limits = Object.assign({}, BLOOD_LIMITS, opts.limits || {});
  if (limits.MAX_DECALS !== 48) limits.MAX_DECALS = 48;
  if (limits.MAX_SPRAY_BURSTS !== 24) limits.MAX_SPRAY_BURSTS = 24;
  if (limits.MAX_POOL_NODES !== 64) limits.MAX_POOL_NODES = 64;
  const root = new THREE.Group();
  root.name = "blood-world-anchored";
  scene.add(root);
  const decalGroup = new THREE.Group();
  decalGroup.name = "blood-decals";
  const poolGroup = new THREE.Group();
  poolGroup.name = "blood-pools";
  root.add(poolGroup, decalGroup);
  const textures = {
    pool: poolTexture(),
    splat: splatTexture(),
    spatter: spatterTexture(),
    drop: dropDecalTexture(),
    smear: smearTexture(),
    sprite: dropSpriteTexture()
  };
  const geo = new THREE.PlaneGeometry(1, 1);
  const mats = {};
  for (const key of Object.keys(textures)) {
    if (key === "sprite") continue;
    mats[key] = new THREE.MeshBasicMaterial({
      map: textures[key],
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2
    });
  }
  const qFlat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);
  const qSpin = new THREE.Quaternion();
  const Y_AXIS = new THREE.Vector3(0, 1, 0);
  const decals = [];
  let decalNext = 0;
  for (let i = 0; i < limits.MAX_DECALS; i++) {
    const mesh = new THREE.Mesh(geo, mats.spatter);
    mesh.visible = false;
    mesh.frustumCulled = true;
    mesh.renderOrder = 2;
    decalGroup.add(mesh);
    decals.push({ i, used: false, shape: null, x: 0, y: 0, z: 0, r: 0.05, rot: 0, sx: 1, age: 0, mesh, _shape: "" });
  }
  function writeDecal(d) {
    if (!d.used) {
      d.mesh.visible = false;
      return;
    }
    d.mesh.visible = true;
    d.mesh.material = mats[d.shape] || mats.spatter;
    d.mesh.position.set(d.x, d.y + 4e-3, d.z);
    qSpin.setFromAxisAngle(Y_AXIS, d.rot);
    d.mesh.quaternion.copy(qSpin).multiply(qFlat);
    d.mesh.scale.set(d.r * 2 * d.sx, d.r * 2, 1);
  }
  function putDecal(shape, x, z, y, r, rot = rand() * 6.283, sx = 1) {
    const d = decals[decalNext];
    decalNext = (decalNext + 1) % limits.MAX_DECALS;
    Object.assign(d, { used: true, shape, x, y, z, r, target: r, rot, sx, age: 0 });
    writeDecal(d);
    return d;
  }
  const pools = [];
  let poolNext = 0;
  for (let i = 0; i < limits.MAX_POOL_NODES; i++) {
    const mesh = new THREE.Mesh(geo, mats.pool);
    mesh.visible = false;
    mesh.renderOrder = 2;
    poolGroup.add(mesh);
    pools.push({ i, used: false, x: 0, y: 0, z: 0, r: 0.04, target: 0.04, rot: 0, age: 0, amount: 0, mesh });
  }
  function writePool(p) {
    if (!p.used) {
      p.mesh.visible = false;
      return;
    }
    p.mesh.visible = true;
    p.mesh.position.set(p.x, p.y + 5e-3, p.z);
    qSpin.setFromAxisAngle(Y_AXIS, p.rot);
    p.mesh.quaternion.copy(qSpin).multiply(qFlat);
    p.mesh.scale.set(p.r * 2, p.r * 2, 1);
  }
  function eachPool(fn) {
    for (const p of pools) if (p.used) fn(p);
  }
  function pool(x, z, y = floorY(), area = 0.02, anchor = null) {
    const add3 = Math.max(1e-4, area) * 1.3;
    const newR = Math.sqrt(add3);
    let best = null, bestD = Infinity;
    eachPool((p2) => {
      if (Math.abs(p2.y - y) > 0.06) return;
      const d = Math.hypot(p2.x - x, p2.z - z);
      if (d > p2.r * 0.75 + newR * 0.9) return;
      if (d < bestD) {
        bestD = d;
        best = p2;
      }
    });
    if (best) {
      const a = best.target * best.target, b = add3;
      best.x = (best.x * a + x * b) / (a + b);
      best.z = (best.z * a + z * b) / (a + b);
      best.target = Math.min(limits.POOL_MAX_RADIUS, Math.sqrt(a + b));
      best.amount += area;
      if (anchor) best.anchor = { x: anchor.x, z: anchor.z };
      writePool(best);
      return best;
    }
    const p = pools[poolNext];
    poolNext = (poolNext + 1) % limits.MAX_POOL_NODES;
    Object.assign(p, {
      used: true,
      x,
      z,
      y,
      r: 0.04,
      target: Math.min(limits.POOL_MAX_RADIUS, newR),
      rot: rand() * 6.283,
      age: 0,
      amount: area,
      anchor: anchor || { x, z }
    });
    writePool(p);
    return p;
  }
  const dropGeo = new THREE.BufferGeometry();
  const dropPos = new Float32Array(limits.MAX_DROPS * 3);
  dropGeo.setAttribute("position", new THREE.BufferAttribute(dropPos, 3));
  const dropMat = new THREE.PointsMaterial({
    map: textures.sprite,
    transparent: true,
    depthWrite: false,
    color: 16777215,
    opacity: 0.95,
    sizeAttenuation: true,
    alphaTest: 0.02,
    size: 0.045
  });
  const dropsPoints = new THREE.Points(dropGeo, dropMat);
  dropsPoints.frustumCulled = false;
  dropsPoints.renderOrder = 3;
  root.add(dropsPoints);
  const dropState = [];
  for (let i = 0; i < limits.MAX_DROPS; i++) {
    dropState.push({ life: 0, vx: 0, vy: 0, vz: 0, floor: 0, burst: -1, prevY: 0 });
    dropPos[i * 3 + 1] = -100;
  }
  let dropNext = 0, landedCount = 0, stuckCount = 0;
  function drip(x, y, z, vx = 0, vy = -0.6, vz = 0, floor = null, burstId = -1) {
    const i = dropNext;
    dropNext = (dropNext + 1) % limits.MAX_DROPS;
    const d = dropState[i];
    d.life = 1e-3;
    d.vx = vx;
    d.vy = vy;
    d.vz = vz;
    d.floor = floor == null ? floorY() : floor;
    d.burst = burstId;
    d.prevY = y;
    dropPos[i * 3] = x;
    dropPos[i * 3 + 1] = y;
    dropPos[i * 3 + 2] = z;
    return i;
  }
  function spurt(x, y, z, dir, n = 5, floor = null) {
    const d = dir || { x: 0, y: 0.2, z: 0 };
    for (let k = 0; k < n; k++) {
      drip(
        x,
        y,
        z,
        d.x * (0.7 + rand()) + (rand() - 0.5) * 0.5,
        d.y * (0.5 + rand() * 0.8) + 0.4,
        d.z * (0.7 + rand()) + (rand() - 0.5) * 0.5,
        floor
      );
    }
  }
  const bursts = [];
  let burstNext = 0, burstCount = 0;
  for (let i = 0; i < limits.MAX_SPRAY_BURSTS; i++) bursts.push({ i, active: false, x: 0, y: 0, z: 0, dir: null, t: 0, life: 0.3, drops: 0 });
  function burst(origin, dir, info = {}) {
    const i = burstNext;
    burstNext = (burstNext + 1) % limits.MAX_SPRAY_BURSTS;
    const b = bursts[i];
    const n = Math.max(1, info.n != null ? info.n : 14);
    const speed = info.speed != null ? info.speed : 3;
    const d = dir ? { x: dir.x, y: dir.y, z: dir.z } : { x: 0, y: 0.3, z: 1 };
    Object.assign(b, { active: true, x: origin.x, y: origin.y, z: origin.z, dir: d, t: 0, life: 0.35, drops: n, speed });
    const floor = info.floor != null ? info.floor : floorY();
    for (let k = 0; k < n; k++) {
      const spread = (rand() - 0.5) * (info.spread != null ? info.spread : 0.45);
      const sp = speed * (0.55 + rand() * 0.75);
      drip(
        origin.x,
        origin.y,
        origin.z,
        d.x * speed + spread,
        d.y * speed * 0.6 + 1 + rand() * 1.2,
        d.z * speed + spread,
        floor,
        i
      );
      const idx = (dropNext - 1 + limits.MAX_DROPS) % limits.MAX_DROPS;
      dropState[idx].vx = (d.x * speed + spread) * 0.6;
      dropState[idx].vz = (d.z * speed + spread) * 0.6;
      void sp;
    }
    burstCount++;
    return b;
  }
  function splatter(info = {}) {
    const o = info.origin || { x: 0, y: 1.2, z: 0 };
    const dirRaw = info.dir || { x: 0, y: 0, z: 1 };
    const dl = Math.hypot(dirRaw.x, dirRaw.y, dirRaw.z) || 1;
    const dir = { x: dirRaw.x / dl, y: dirRaw.y / dl, z: dirRaw.z / dl };
    const maxDist = info.maxDist != null ? info.maxDist : 6;
    let hit = null;
    if (raycast) {
      try {
        hit = raycast(o, dir, maxDist);
      } catch (e) {
        hit = null;
      }
    }
    if (!hit) {
      const fy = info.floor != null ? info.floor : floorY();
      if (dir.y < -1e-4) {
        const t = (fy - o.y) / dir.y;
        if (t > 0 && t <= maxDist) hit = { point: { x: o.x + dir.x * t, y: fy, z: o.z + dir.z * t }, normal: { x: 0, y: 1, z: 0 }, distance: t };
      }
    }
    if (!hit) return { hit: null, burst: null };
    const amt = info.amount != null ? info.amount : 1;
    const hp = hit.point;
    const floor = info.floor != null ? info.floor : floorY();
    const b = burst(o, dir, { n: Math.round(8 + 8 * amt), speed: info.speed != null ? info.speed : 2.6, floor, spread: info.spread });
    const r0 = (info.radius != null ? info.radius : 0.09) * (0.7 + 0.5 * amt);
    const dirH = { x: dir.x, z: dir.z };
    if (Math.abs(hp.y - floor) < 0.08) {
      const dec2 = splash(hp.x, hp.z, floor, r0, dirH);
      if (amt >= 1.3) splash(hp.x + dir.x * 0.12, hp.z + dir.z * 0.12, floor, r0 * 0.65, dirH);
      return { hit, burst: b, decal: dec2 };
    }
    const dec = putDecal("splat", hp.x, hp.z, hp.y, r0, Math.atan2(-dir.z, dir.x), 1.45);
    return { hit, burst: b, decal: dec };
  }
  function splash(x, z, y = null, r = 0.16, dir = null) {
    if (y == null) y = floorY();
    if (r >= 0.12) {
      const p = pool(x, z, y, r * r * 0.6);
      return { shape: "pool", pool: p };
    }
    let fed = null;
    eachPool((p) => {
      if (fed || Math.abs(p.y - y) > 0.06) return;
      if (Math.hypot(p.x - x, p.z - z) < p.r * 0.55) {
        p.target = Math.min(limits.POOL_MAX_RADIUS, Math.sqrt(p.target * p.target + r * r * 0.3));
        fed = p;
      }
    });
    if (fed) return { shape: "pool", pool: fed };
    let rot = rand() * 6.283, sx = 1;
    if (dir) {
      const l = Math.hypot(dir.x, dir.z);
      if (l > 1e-4) {
        rot = Math.atan2(-dir.z / l, dir.x / l);
        sx = 1.45;
      }
    }
    const shape = r > 0.09 ? "splat" : r > 0.06 ? "spatter" : "drop";
    return putDecal(shape, x, z, y, r, rot, sx);
  }
  function streak(x, z, y, dx, dz, len = 0.3) {
    if (y == null) y = floorY();
    return putDecal("smear", x, z, y, Math.max(0.08, len * 0.35), Math.atan2(-dz, dx), 2.8);
  }
  const teethMesh = (() => {
    try {
      const g = new THREE.CapsuleGeometry(35e-4, 6e-3, 2, 5);
      const m = new THREE.MeshStandardMaterial({ color: 15854296, roughness: 0.35 });
      const im = new THREE.InstancedMesh(g, m, limits.MAX_TEETH);
      im.frustumCulled = false;
      for (let i = 0; i < limits.MAX_TEETH; i++) im.setMatrixAt(i, new THREE.Matrix4().makeScale(0, 0, 0));
      scene.add(im);
      return im;
    } catch (e) {
      return null;
    }
  })();
  const teethState = new Array(limits.MAX_TEETH).fill(null).map(() => ({
    on: false,
    p: new THREE.Vector3(),
    v: new THREE.Vector3(),
    q: new THREE.Quaternion(),
    w: new THREE.Vector3(),
    floor: 0,
    rest: false
  }));
  let toothNext = 0, teethOut = 0;
  function teeth(x, y, z, dir, n = 1, floor = null) {
    const fl = floor == null ? floorY() : floor;
    const d = dir || { x: 0, y: 0.2, z: 1 };
    for (let k = 0; k < n; k++) {
      const t = teethState[toothNext];
      toothNext = (toothNext + 1) % limits.MAX_TEETH;
      t.on = true;
      t.rest = false;
      t.floor = fl;
      t.p.set(x, y, z);
      t.v.set(d.x * 1.5 + (rand() - 0.5), 0.8 + rand(), d.z * 1.5 + (rand() - 0.5));
      t.w.set(rand() * 20, rand() * 20, rand() * 20);
      teethOut++;
      drip(x, y, z, t.v.x * 0.5, 0.2, t.v.z * 0.5, fl);
    }
  }
  const knuckleBlood = { L: 0, R: 0 };
  const knuckleMarks = { L: [], R: [] };
  function smear(side, point, dir, amount = 0.3) {
    const k = side === "R" ? "R" : "L";
    knuckleBlood[k] = Math.min(1, knuckleBlood[k] + amount);
    if (knuckleMarks[k].length < 8) knuckleMarks[k].push({ p: { ...point }, dir: dir ? { ...dir } : null, amount });
    if (typeof opts.onKnuckleBlood === "function") {
      try {
        opts.onKnuckleBlood(k, point, dir, amount);
      } catch (e) {
      }
    }
    return knuckleBlood[k];
  }
  function clearKnuckles() {
    knuckleBlood.L = 0;
    knuckleBlood.R = 0;
    knuckleMarks.L.length = 0;
    knuckleMarks.R.length = 0;
  }
  const sources = /* @__PURE__ */ new Map();
  function setBleedSource(id, info) {
    if (!info || !(info.rate > 0)) {
      sources.delete(id);
      return null;
    }
    let s = sources.get(id);
    if (!s) {
      if (sources.size >= limits.MAX_BLEED_SOURCES) return null;
      s = {
        id,
        x: info.pos.x,
        y: info.pos.y,
        z: info.pos.z,
        rate: info.rate,
        acc: 0,
        dropAcc: 0,
        poolNode: null,
        anchorX: info.pos.x,
        anchorZ: info.pos.z,
        dir: info.dir || { x: 0, y: -1, z: 0 }
      };
      sources.set(id, s);
    }
    s.x = info.pos.x;
    s.y = info.pos.y;
    s.z = info.pos.z;
    s.rate = info.rate;
    if (info.dir) s.dir = info.dir;
    return s;
  }
  function removeBleedSource(id) {
    sources.delete(id);
  }
  function updateSource(s, dt) {
    s.dropAcc += s.rate * dt;
    const dropVol = 25e-5;
    let guard = 0;
    while (s.dropAcc >= dropVol && guard++ < 4) {
      s.dropAcc -= dropVol;
      drip(
        s.x + (rand() - 0.5) * 0.01,
        s.y,
        s.z + (rand() - 0.5) * 0.01,
        (rand() - 0.5) * 0.12 + (s.dir.x || 0) * 0.2,
        -0.4 - rand() * 0.4,
        (rand() - 0.5) * 0.12 + (s.dir.z || 0) * 0.2,
        null
      );
    }
    const fy = floorY();
    const moved = Math.hypot(s.x - s.anchorX, s.z - s.anchorZ);
    if (!s.poolNode || moved >= limits.REANCHOR_DIST) {
      s.poolNode = pool(s.x, s.z, fy, Math.max(4e-4, s.rate * 0.035), { x: s.x, z: s.z });
      s.anchorX = s.x;
      s.anchorZ = s.z;
    } else if (Math.abs(s.poolNode.y - fy) < 0.1 && s.poolNode.anchor && Math.hypot(s.poolNode.anchor.x - s.x, s.poolNode.anchor.z - s.z) > 0.02 && Math.hypot(s.poolNode.anchor.x - s.x, s.poolNode.anchor.z - s.z) < limits.REANCHOR_DIST) {
      s.poolNode.anchor.x = s.x;
      s.poolNode.anchor.z = s.z;
    }
    s.poolNode.amount = (s.poolNode.amount || 0) + s.rate * dt;
    s.poolNode.target = Math.min(
      limits.POOL_MAX_RADIUS,
      Math.max(s.poolNode.target, Math.sqrt(Math.max(16e-4, s.poolNode.amount * 2.2)))
    );
  }
  let dryT = 0;
  function update(dt = 1 / 60) {
    const h = Math.max(0, Math.min(0.05, dt));
    for (const s of sources.values()) updateSource(s, h);
    let dirty = false;
    for (let i = 0; i < limits.MAX_DROPS; i++) {
      const d = dropState[i];
      if (!d.life) continue;
      d.life += h;
      d.vy -= 9.81 * h;
      const px = dropPos[i * 3], py = dropPos[i * 3 + 1], pz = dropPos[i * 3 + 2];
      const nx = px + d.vx * h, ny = py + d.vy * h, nz = pz + d.vz * h;
      dirty = true;
      if (raycast && h > 0) {
        const dx = nx - px, dy = ny - py, dz = nz - pz;
        const len = Math.hypot(dx, dy, dz);
        if (len > 1e-6) {
          let hit = null;
          try {
            hit = raycast({ x: px, y: py, z: pz }, { x: dx / len, y: dy / len, z: dz / len }, len);
          } catch (e) {
            hit = null;
          }
          if (hit && hit.point) {
            const hp = hit.point;
            if (Math.abs(hp.y - d.floor) < 0.08) {
              const sp = Math.hypot(d.vx, d.vy, d.vz);
              splash(hp.x, hp.z, d.floor, 0.03 + Math.min(0.08, sp * 0.015) + rand() * 0.02, { x: d.vx, z: d.vz });
              landedCount++;
            } else {
              putDecal("spatter", hp.x, hp.z, hp.y, 0.035 + Math.min(0.05, Math.abs(d.vy) * 8e-3), rand() * 6.283, 1.15);
              landedCount++;
            }
            dropPos[i * 3 + 1] = -100;
            d.life = 0;
            continue;
          }
        }
      }
      if (ny <= d.floor + 5e-3) {
        const sp = Math.hypot(d.vx, d.vy, d.vz);
        splash(nx, nz, d.floor, 0.03 + Math.min(0.08, sp * 0.015) + rand() * 0.02, { x: d.vx, z: d.vz });
        dropPos[i * 3 + 1] = -100;
        d.life = 0;
        landedCount++;
        continue;
      }
      dropPos[i * 3] = nx;
      dropPos[i * 3 + 1] = ny;
      dropPos[i * 3 + 2] = nz;
      if (d.life > 5) {
        dropPos[i * 3 + 1] = -100;
        d.life = 0;
      }
    }
    if (dirty) dropGeo.attributes.position.needsUpdate = true;
    for (const b of bursts) {
      if (!b.active) continue;
      b.t += h;
      if (b.t >= b.life) b.active = false;
    }
    let poolDirty = false;
    for (const p of pools) {
      if (!p.used) continue;
      if (p.r < p.target - 1e-3) {
        p.r += (p.target - p.r) * Math.min(1, h * 0.9);
        writePool(p);
        poolDirty = true;
      }
    }
    void poolDirty;
    dryT += h;
    if (dryT >= 0.5) {
      const step = dryT;
      dryT = 0;
      for (const d of decals) {
        if (!d.used) continue;
        d.age += step;
        const k = Math.min(1, d.age / 120);
        d.mesh.material.color.setRGB(1 - 0.45 * k, 1 - 0.58 * k, 1 - 0.62 * k);
      }
    }
    let td = false;
    const m4 = new THREE.Matrix4(), q2 = new THREE.Quaternion(), s3 = new THREE.Vector3(1, 1, 1);
    for (let i = 0; i < limits.MAX_TEETH; i++) {
      const t = teethState[i];
      if (!t.on || t.rest) continue;
      t.v.y -= 9.81 * h;
      t.p.addScaledVector(t.v, h);
      if (t.p.y < t.floor + 4e-3) {
        t.p.y = t.floor + 4e-3;
        t.v.y = -t.v.y * 0.35;
        t.v.x *= 0.6;
        t.v.z *= 0.6;
        t.w.multiplyScalar(0.5);
        if (Math.abs(t.v.y) < 0.15 && Math.hypot(t.v.x, t.v.z) < 0.05) t.rest = true;
      }
      q2.setFromAxisAngle(s3.copy(t.w).normalize(), t.w.length() * h);
      t.q.premultiply(q2);
      m4.compose(t.p, t.q, s3.set(1, 1, 1));
      if (teethMesh) teethMesh.setMatrixAt(i, m4);
      td = true;
    }
    if (td && teethMesh) teethMesh.instanceMatrix.needsUpdate = true;
  }
  function clear() {
    for (const d of decals) {
      d.used = false;
      d.age = 0;
      writeDecal(d);
      d.mesh.material.color.setRGB(1, 1, 1);
    }
    decalNext = 0;
    for (const p of pools) {
      p.used = false;
      p.amount = 0;
      writePool(p);
    }
    poolNext = 0;
    for (let i = 0; i < limits.MAX_DROPS; i++) {
      dropPos[i * 3 + 1] = -100;
      dropState[i].life = 0;
    }
    dropGeo.attributes.position.needsUpdate = true;
    for (const b of bursts) b.active = false;
    burstNext = 0;
    for (let i = 0; i < limits.MAX_TEETH; i++) {
      teethState[i].on = false;
      if (teethMesh) teethMesh.setMatrixAt(i, new THREE.Matrix4().makeScale(0, 0, 0));
    }
    if (teethMesh) teethMesh.instanceMatrix.needsUpdate = true;
    sources.clear();
    clearKnuckles();
    landedCount = 0;
    stuckCount = 0;
    teethOut = 0;
    burstCount = 0;
  }
  function stats() {
    return {
      decals: decals.filter((d) => d.used).length,
      maxDecals: limits.MAX_DECALS,
      bursts: bursts.filter((b) => b.active).length,
      maxBursts: limits.MAX_SPRAY_BURSTS,
      burstTotal: burstCount,
      poolNodes: pools.filter((p) => p.used).length,
      maxPoolNodes: limits.MAX_POOL_NODES,
      drops: dropState.filter((d) => d.life > 0).length,
      maxDrops: limits.MAX_DROPS,
      sources: sources.size,
      knuckles: { ...knuckleBlood },
      landed: landedCount,
      teethOut
    };
  }
  return {
    root,
    decalGroup,
    poolGroup,
    knuckleBlood,
    knuckleMarks,
    limits,
    splash,
    pool,
    streak,
    drip,
    spurt,
    burst,
    splatter,
    teeth,
    smear,
    setBleedSource,
    removeBleedSource,
    update,
    clear,
    reset: clear,
    stats,
    knuckles: () => ({ ...knuckleBlood }),
    poolRadius: () => pools.filter((p) => p.used).map((p) => +p.r.toFixed(3)),
    decalCount: () => decals.filter((d) => d.used).length,
    poolNodeCount: () => pools.filter((p) => p.used).length,
    burstCount: () => bursts.filter((b) => b.active).length,
    textures
  };
}

// GoreSystem/facial.js
import * as THREE2 from "three";
var FACIAL_MASK_SIZE = 512;
var FACE_UV = { cx: 0.5, cy: 0.5, width: 0.24, height: 0.3 };
function faceUV(local) {
  const x = local && local.x != null ? local.x : 0;
  const y = local && local.y != null ? local.y : 0;
  return {
    u: Math.max(0, Math.min(1, FACE_UV.cx + x / FACE_UV.width)),
    v: Math.max(0, Math.min(1, FACE_UV.cy + y / FACE_UV.height))
  };
}
var FACE_POINTS = {
  nostrilL: { x: 0.013, y: -0.021, z: -0.09 },
  nostrilR: { x: -0.013, y: -0.021, z: -0.09 },
  mouth: { x: 0, y: -0.052, z: -0.088 },
  eyeL: { x: -0.045, y: 0.015, z: -0.095 },
  eyeR: { x: 0.045, y: 0.015, z: -0.095 },
  noseTip: { x: 0, y: 0, z: -0.105 },
  forehead: { x: 0.02, y: 0.075, z: -0.075 },
  cheekL: { x: 0.07, y: -0.01, z: -0.08 },
  cheekR: { x: -0.07, y: -0.01, z: -0.08 }
};
var DEFAULT_MORPH_SLOTS = {
  eyeL: "eyeBlink_L",
  eyeR: "eyeBlink_R",
  cheekL: "cheekSwell_L",
  cheekR: "cheekSwell_R",
  nose: "noseSwell",
  mouth: "mouthFrown",
  browL: "browDown_L",
  browR: "browDown_R"
};
var clamp5 = (v, a, b) => v < a ? a : v > b ? b : v;
function createFacialTrauma(opts = {}) {
  const size = opts.size || FACIAL_MASK_SIZE;
  const head = opts.head || null;
  const random = typeof opts.rand === "function" ? opts.rand : Math.random;
  const onEvent = typeof opts.onEvent === "function" ? opts.onEvent : () => {
  };
  const morphSlots = Object.assign({}, DEFAULT_MORPH_SLOTS, opts.morphTargets || {});
  const bruiseData = new Uint8Array(size * size * 4);
  const normalData = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    normalData[i * 4] = 128;
    normalData[i * 4 + 1] = 128;
    normalData[i * 4 + 2] = 255;
    normalData[i * 4 + 3] = 0;
  }
  const dataTex = (data) => {
    const t = new THREE2.DataTexture(data, size, size, THREE2.RGBAFormat);
    t.colorSpace = THREE2.NoColorSpace;
    t.magFilter = THREE2.LinearFilter;
    t.minFilter = THREE2.LinearFilter;
    t.needsUpdate = true;
    return t;
  };
  const bruiseTexture = dataTex(bruiseData);
  const normalTexture = dataTex(normalData);
  const state = {
    marks: [],
    // face bruises {zone, u, v, r, amount, deform, hits, age}
    bodyMarks: [],
    // body bruises {part, local, amount, age, r}
    cuts: [],
    // face cuts {zone, u, v, kind, amount}
    eye: { L: 0, R: 0 },
    noseBleed: 0,
    noseBend: 0,
    faceBlood: 0,
    morphWeights: {},
    knuckleBlood: { L: 0, R: 0 },
    knucklePatches: { L: [], R: [] }
  };
  function paintMask(u, v, radius, amount, swell, blood) {
    if (radius <= 0 || amount <= 0) return;
    const cx = Math.round(clamp5(u, 0, 1) * (size - 1));
    const cy = Math.round(clamp5(v, 0, 1) * (size - 1));
    const radPx = Math.max(1, Math.round(radius * size));
    const x0 = Math.max(0, cx - radPx), x1 = Math.min(size - 1, cx + radPx);
    const y0 = Math.max(0, cy - radPx), y1 = Math.min(size - 1, cy + radPx);
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const d = Math.hypot(x - cx, y - cy) / radPx;
        if (d >= 1) continue;
        const f = (1 - d) * (1 - d * 0.4);
        const i = (y * size + x) * 4;
        const r = clamp5(bruiseData[i] / 255 + amount * f, 0, 1);
        const g = clamp5(bruiseData[i + 1] / 255 + swell * f, 0, 1);
        const b = clamp5(bruiseData[i + 2] / 255 + blood * f, 0, 1);
        bruiseData[i] = Math.round(r * 255);
        bruiseData[i + 1] = Math.round(g * 255);
        bruiseData[i + 2] = Math.round(b * 255);
        bruiseData[i + 3] = Math.round(Math.max(r, g, b) * 255);
        const ix = Math.min(size - 1, x + 1), iy = Math.min(size - 1, y + 1);
        const hC = bruiseData[i + 1] / 255;
        const hX = bruiseData[(y * size + ix) * 4 + 1] / 255;
        const hY = bruiseData[(iy * size + x) * 4 + 1] / 255;
        const nx = clamp5((hC - hX) * 3, -1, 1), ny = clamp5((hC - hY) * 3, -1, 1), nz = Math.sqrt(Math.max(0.05, 1 - nx * nx - ny * ny));
        normalData[i] = Math.round((nx * 0.5 + 0.5) * 255);
        normalData[i + 1] = Math.round((ny * 0.5 + 0.5) * 255);
        normalData[i + 2] = Math.round((nz * 0.5 + 0.5) * 255);
        normalData[i + 3] = Math.round(clamp5(hC, 0, 1) * 255);
      }
    }
    bruiseTexture.needsUpdate = true;
    normalTexture.needsUpdate = true;
  }
  function sampleMask(u, v) {
    const x = Math.round(clamp5(u, 0, 1) * (size - 1));
    const y = Math.round(clamp5(v, 0, 1) * (size - 1));
    const i = (y * size + x) * 4;
    return {
      bruise: bruiseData[i] / 255,
      swell: bruiseData[i + 1] / 255,
      blood: bruiseData[i + 2] / 255,
      normal: [
        normalData[i] / 255 * 2 - 1,
        normalData[i + 1] / 255 * 2 - 1,
        normalData[i + 2] / 255 * 2 - 1
      ]
    };
  }
  function morphObject(name) {
    if (!head) return null;
    const dict = head.morphTargetDictionary || head.mesh && head.mesh.morphTargetDictionary;
    const inf = head.morphTargetInfluences || head.mesh && head.mesh.morphTargetInfluences;
    if (!inf) return null;
    if (typeof name === "number") return { inf, index: name };
    if (dict && dict[name] != null) return { inf, index: dict[name] };
    return null;
  }
  function setMorph(key, weight) {
    const w = clamp5(weight, 0, 1);
    state.morphWeights[key] = w;
    if (typeof opts.applyMorph === "function") {
      opts.applyMorph(key, w, head);
      return;
    }
    const slot = morphSlots[key];
    if (slot == null) return;
    const targets = Array.isArray(slot) ? slot : [slot];
    for (const t of targets) {
      const m = morphObject(t);
      if (m) m.inf[m.index] = w;
    }
  }
  function faceBruise(zone, local, amount, deform) {
    const uv = faceUV(local);
    const r = 0.022 / FACE_UV.width * (0.9 + 0.8 * clamp5(amount, 0, 1));
    let m = state.marks.find((x) => x.zone === zone);
    if (!m) {
      m = { zone, u: 0, v: 0, r: 0.04, amount: 0, deform: 0, hits: 0, age: 0 };
      state.marks.push(m);
    }
    m.u = uv.u;
    m.v = uv.v;
    m.hits++;
    m.amount = clamp5(m.amount + amount * (1 - 0.35 * m.amount), 0, 1);
    m.deform = clamp5(Math.max(0, (m.amount - 0.3) / 0.55), 0, 1);
    m.r = r;
    m.age = Math.min(m.age, 2);
    paintMask(m.u, m.v, m.r, m.amount * 0.75, m.deform * 0.9, 0);
    return m;
  }
  function hit(info = {}) {
    const part = info.part || "head";
    const g = Math.max(0, info.g || 0);
    const omega = Math.max(0, info.omega || 0);
    const boxing = !!info.boxing;
    const out = { part, zone: null, bruise: null, cut: false, nosebleed: false, eye: null, marks: [], points: [] };
    if (part !== "head") {
      const force = g * 0.8 + omega * 0.5;
      if (force > 8) {
        const local2 = info.local || { x: 0, y: 0, z: -0.08 };
        const amount = clamp5((force - 8) / 70, 0, 1) * (boxing ? 1.3 : 1);
        let m = state.bodyMarks.find((x) => x.part === part && Math.hypot(x.local.x - local2.x, x.local.y - local2.y, x.local.z - local2.z) < 0.07);
        if (!m) {
          m = { part, local: { ...local2 }, amount: 0, age: 0, r: 0.05, hits: 0 };
          state.bodyMarks.push(m);
        }
        m.hits++;
        m.amount = clamp5(m.amount + amount, 0, 1);
        m.r = 0.04 + 0.055 * m.amount;
        m.age = 0;
        out.bruise = m;
        out.marks.push(m);
        if (state.bodyMarks.length > 24) state.bodyMarks.shift();
      }
      return out;
    }
    const local = info.headLocal || { x: 0, y: 0, z: -0.09 };
    const zone = info.zone || headZone(local);
    out.zone = zone;
    const face = zone !== "back" && zone !== "neck";
    const sharp = (info.surface || "knuckle") !== "glove" && (info.surface || "knuckle") !== "ball";
    const gain = boxing ? 1.45 : 1;
    if (g > 18 || omega > 20) {
      const amount = clamp5((clamp5((g - 18) / 90, 0, 1) * 0.55 + clamp5((omega - 20) / 60, 0, 1) * 0.75) * gain, 0, 1);
      if (amount > 0.02) {
        const m = faceBruise(zone, local, amount * 0.9, 0);
        out.bruise = m;
        out.marks.push(m);
        if (zone === "eyeL" || zone === "eyeR") setMorph(zone === "eyeL" ? "eyeL" : "eyeR", Math.max(state.eye[zone === "eyeR" ? "R" : "L"], m.deform));
        else if (zone === "cheek") {
          setMorph(local.x >= 0 ? "cheekL" : "cheekR", m.deform);
          if (local.x < 0) setMorph("cheekR", m.deform);
        } else if (zone === "nose") setMorph("nose", m.deform);
      }
    }
    const cutChance = (sharp ? 0.55 : 0.08) * clamp5((g - 55) / 140, 0, 1) * (boxing ? 0.35 : 1);
    if (face && g > 55 && (info.forceCut || random() < cutChance)) {
      const kind = zone === "nose" ? "nose" : zone === "jaw" || zone === "lip" ? "lip" : "gash";
      const uv = faceUV(local);
      state.cuts.push({ zone, u: uv.u, v: uv.v, kind, amount: 1 });
      paintMask(uv.u, uv.v, 0.022 / FACE_UV.width, 0.15, 0.1, 0.85);
      state.faceBlood = clamp5(state.faceBlood + 0.35, 0, 1);
      out.cut = true;
      out.cutKind = kind;
      out.points.push({ kind: "cut", zone, local: { ...local } });
      onEvent("facial-cut", { part, zone, kind, local: { ...local }, uv });
    }
    if (face && zone === "nose" && g > 38) {
      const side = local.x >= 0 ? 1 : -1;
      state.noseBleed = clamp5(state.noseBleed + (g > 110 ? 1 : 0.5), 0, 2);
      out.nosebleed = true;
      out.points.push({ kind: "nosebleed", side, local: { ...side > 0 ? FACE_POINTS.nostrilL : FACE_POINTS.nostrilR } });
      if (g > 110) out.points.push({ kind: "nosebleed", side: -side, local: { ...side > 0 ? FACE_POINTS.nostrilR : FACE_POINTS.nostrilL } });
      const uv = faceUV(local);
      paintMask(uv.u, uv.v, 0.02 / FACE_UV.width, 0.2, 0.25, 0.5);
      setMorph("nose", Math.max(state.morphWeights.nose || 0, 0.35));
      onEvent("nosebleed", { part, zone, side, g, points: out.points });
    }
    if (face && (zone === "lip" || zone === "jaw" || zone === "mouth") && g > 48) {
      out.points.push({ kind: "mouth", local: { ...FACE_POINTS.mouth } });
      state.faceBlood = clamp5(state.faceBlood + 0.25, 0, 1);
      paintMask(0.5, faceUV(FACE_POINTS.mouth).v, 0.02 / FACE_UV.width, 0.1, 0.1, 0.7);
      out.mouth = true;
    }
    if (zone === "nose" && g > 150) {
      state.noseBend = Math.min(1, state.noseBend + 0.5);
      setMorph("nose", 1);
    }
    if (zone === "eyeL" || zone === "eyeR" || (zone === "cheek" || zone === "temple") && Math.abs(local.x) > 0.04 && g > 45) {
      const side = zone === "eyeR" ? "R" : zone === "eyeL" ? "L" : local.x >= 0 ? "R" : "L";
      state.eye[side] = clamp5(state.eye[side] + (sharp ? 0.55 : 0.3) * clamp5((g - 30) / 120, 0.2, 1), 0, 1);
      out.eye = { side, squint: +state.eye[side].toFixed(2) };
      setMorph(side === "L" ? "eyeL" : "eyeR", state.eye[side]);
      setMorph(side === "L" ? "browL" : "browR", Math.min(1, state.eye[side] * 0.8));
      const uv = faceUV(side === "L" ? FACE_POINTS.eyeL : FACE_POINTS.eyeR);
      paintMask(uv.u, uv.v, 0.03 / FACE_UV.width, 0.35, state.eye[side] * 0.7, 0.15);
      onEvent("eye-impact", { part, side, g, squint: state.eye[side] });
      out.points.push({ kind: "eye", side, local: { ...side === "L" ? FACE_POINTS.eyeL : FACE_POINTS.eyeR } });
    }
    if (out.marks.length) onEvent("facial-bruise", { part, zone, marks: out.marks, g, omega });
    return out;
  }
  function paintKnuckle(side, point, dir, amount = 0.3) {
    const k = side === "R" ? "R" : "L";
    state.knuckleBlood[k] = clamp5(state.knuckleBlood[k] + amount, 0, 1);
    if (state.knucklePatches[k].length < 8) state.knucklePatches[k].push({ p: { ...point }, dir: dir ? { ...dir } : null, amount });
    if (typeof opts.onKnucklePaint === "function") {
      try {
        opts.onKnucklePaint(k, point, dir, amount);
      } catch (e) {
      }
    }
    return state.knuckleBlood[k];
  }
  function update(dt = 0) {
    const h = Math.max(0, Math.min(0.1, dt));
    for (const m of state.marks) m.age += h;
    for (const m of state.bodyMarks) m.age += h;
    for (const k of ["L", "R"]) state.eye[k] = Math.max(0, state.eye[k] - h * 0.012);
    if (state.eye.L < 1) setMorph("eyeL", state.eye.L);
    if (state.eye.R < 1) setMorph("eyeR", state.eye.R);
    state.noseBleed = Math.max(0, state.noseBleed - h * 0.02);
  }
  function reset() {
    bruiseData.fill(0);
    for (let i = 0; i < size * size; i++) {
      normalData[i * 4] = 128;
      normalData[i * 4 + 1] = 128;
      normalData[i * 4 + 2] = 255;
      normalData[i * 4 + 3] = 0;
    }
    bruiseTexture.needsUpdate = true;
    normalTexture.needsUpdate = true;
    state.marks.length = 0;
    state.bodyMarks.length = 0;
    state.cuts.length = 0;
    state.eye.L = 0;
    state.eye.R = 0;
    state.noseBleed = 0;
    state.noseBend = 0;
    state.faceBlood = 0;
    state.knuckleBlood.L = 0;
    state.knuckleBlood.R = 0;
    state.knucklePatches.L.length = 0;
    state.knucklePatches.R.length = 0;
    for (const k of Object.keys(state.morphWeights)) setMorph(k, 0);
    state.morphWeights = {};
  }
  return {
    size,
    state,
    textures: { bruise: bruiseTexture, normal: normalTexture },
    maskData: bruiseData,
    normalData,
    hit,
    paintKnuckle,
    faceUV,
    sampleMask,
    setMorph,
    paintMask,
    update,
    reset,
    knuckles: () => ({ L: state.knuckleBlood.L, R: state.knuckleBlood.R }),
    knucklePatches: (side) => state.knucklePatches[side === "R" ? "R" : "L"].slice()
  };
}

// GoreSystem/wicking.js
import * as THREE3 from "three";
var SOAK_MASK_SIZE = 1024;
var WET_DEFAULTS = {
  wetAlbedo: [0.16, 0.012, 0.015],
  // linear-ish dark maroon multiplier target
  dryRoughness: null,
  // null = keep the material's roughness
  wetRoughness: 0.22,
  // rough -> smooth where blood is wet
  soakDarken: 0.82,
  // blend amount toward wetAlbedo
  wickTime: 8,
  // seconds a wet spot keeps wicking
  wickSpread: 0.45,
  // rate of secondary spread per second
  maxWetSpots: 32
};
var clamp6 = (v, a, b) => v < a ? a : v > b ? b : v;
function createBloodWicking(opts = {}) {
  const size = SOAK_MASK_SIZE;
  const options = Object.assign({}, WET_DEFAULTS, opts);
  const surfaces = [];
  function makeSurface(desc) {
    const mask = new Uint8Array(size * size);
    const fresh = new Uint8Array(size * size);
    const data = new Uint8Array(size * size * 4);
    for (let i = 0; i < size * size; i++) data[i * 4 + 3] = 255;
    const texture = new THREE3.DataTexture(data, size, size, THREE3.RGBAFormat);
    texture.magFilter = THREE3.LinearFilter;
    texture.minFilter = THREE3.LinearFilter;
    texture.colorSpace = THREE3.NoColorSpace;
    texture.needsUpdate = true;
    const s = {
      mesh: desc.mesh || null,
      material: desc.material || desc.mesh && desc.mesh.material || null,
      bounds: desc.bounds || null,
      mask,
      fresh,
      data,
      texture,
      wet: [],
      soakTotal: 0,
      uniforms: null,
      _dirty: false,
      _boundsFromMesh: null
    };
    if (s.mesh && !s.bounds) s._boundsFromMesh = boundsOfMesh(s.mesh);
    surfaces.push(s);
    if (s.material) attachShader(s);
    return surfaces.length - 1;
  }
  function boundsOfMesh(mesh) {
    try {
      if (!mesh.geometry) return null;
      if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
      const bb = mesh.geometry.boundingBox;
      if (!bb) return null;
      return { min: { x: bb.min.x, y: bb.min.y, z: bb.min.z }, max: { x: bb.max.x, y: bb.max.y, z: bb.max.z } };
    } catch (e) {
      return null;
    }
  }
  function attachShader(s) {
    const mat = s.material;
    if (!mat || mat.userData.__soakHooked) return;
    mat.userData.__soakHooked = true;
    const prev = mat.onBeforeCompile;
    mat.onBeforeCompile = (shader, renderer) => {
      if (prev) prev(shader, renderer);
      const wetColor = new THREE3.Color().fromArray(options.wetAlbedo);
      shader.uniforms.uSoakMap = { value: s.texture };
      shader.uniforms.uWetColor = { value: wetColor };
      shader.uniforms.uWetRoughness = { value: options.wetRoughness };
      shader.uniforms.uSoakDarken = { value: options.soakDarken };
      s.uniforms = shader.uniforms;
      shader.vertexShader = shader.vertexShader.replace("void main() {", "varying vec2 vSoakUv;\nvoid main() {").replace("#include <uv_vertex>", "#include <uv_vertex>\n  vSoakUv = uv;");
      shader.fragmentShader = shader.fragmentShader.replace("void main() {", "uniform sampler2D uSoakMap;\nuniform vec3 uWetColor;\nuniform float uWetRoughness;\nuniform float uSoakDarken;\nvarying vec2 vSoakUv;\nvoid main() {").replace("#include <map_fragment>", `#include <map_fragment>
  float soakK = texture2D(uSoakMap, vSoakUv).r;
  diffuseColor.rgb = mix(diffuseColor.rgb, uWetColor, soakK * uSoakDarken);`).replace("#include <roughnessmap_fragment>", `#include <roughnessmap_fragment>
  float soakR = texture2D(uSoakMap, vSoakUv).r;
  roughnessFactor = mix(roughnessFactor, uWetRoughness, soakR * 0.9);`);
    };
    mat.customProgramCacheKey = () => "fb-soak-v1";
    mat.needsUpdate = true;
  }
  function projectToUV(si, worldPoint) {
    const s = surfaces[si];
    if (!s) return null;
    if (typeof opts.mapPoint === "function") {
      const r = opts.mapPoint({ index: si, mesh: s.mesh, material: s.material, point: worldPoint });
      if (r && r.u != null) return { u: clamp6(r.u, 0, 1), v: clamp6(r.v, 0, 1) };
    }
    if (s.mesh) {
      try {
        const inv = new THREE3.Matrix4();
        const p = new THREE3.Vector3(worldPoint.x, worldPoint.y, worldPoint.z);
        if (s.mesh.parent) s.mesh.updateWorldMatrix(true, false);
        inv.copy(s.mesh.matrixWorld).invert();
        p.applyMatrix4(inv);
        const b = s.bounds || s._boundsFromMesh;
        if (b) {
          const u = (p.x - b.min.x) / Math.max(1e-4, b.max.x - b.min.x);
          const v = 1 - (p.y - b.min.y) / Math.max(1e-4, b.max.y - b.min.y);
          return { u: clamp6(u, 0, 1), v: clamp6(v, 0, 1) };
        }
      } catch (e) {
      }
    }
    return null;
  }
  function paintUV(s, u, v, radius, amount) {
    if (!(amount > 0) || !(radius > 0)) return 0;
    const cx = Math.round(u * (size - 1)), cy = Math.round(v * (size - 1));
    const rad = Math.max(1, Math.round(radius * size));
    const x0 = Math.max(0, cx - rad), x1 = Math.min(size - 1, cx + rad);
    const down = Math.round(rad * 2.2);
    const y0 = Math.max(0, cy - rad), y1 = Math.min(size - 1, cy + down);
    let touched = 0;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const dx = (x - cx) / rad;
        const dy = (y - cy) / (y > cy ? down : rad);
        const d = Math.hypot(dx, dy);
        if (d >= 1) continue;
        const f = (1 - d) * (1 - d * 0.35);
        const i = y * size + x;
        const before = s.mask[i];
        const next = Math.min(255, before + Math.round(amount * f * 255));
        if (next !== before) {
          s.mask[i] = next;
          s.data[i * 4] = next;
          s.data[i * 4 + 1] = Math.min(255, s.fresh[i] + Math.round(amount * f * 180));
          s.fresh[i] = s.data[i * 4 + 1];
          s.data[i * 4 + 2] = Math.min(255, s.data[i * 4 + 2] + Math.round(amount * f * 60));
          touched++;
          s.soakTotal++;
        }
      }
    }
    if (touched) s._dirty = true;
    return touched;
  }
  function paint(surfaceIndex, worldPoint, amount = 0.2, info = {}) {
    const s = surfaces[surfaceIndex];
    if (!s) return 0;
    const uv = projectToUV(surfaceIndex, worldPoint);
    if (!uv) return 0;
    const radius = info.radius != null ? info.radius : (0.075 + 0.045 * clamp6(amount, 0, 1)) / 0.6;
    const touched = paintUV(s, uv.u, uv.v, clamp6(radius, 0.01, 0.5), amount);
    if (touched) {
      if (s.wet.length >= options.maxWetSpots) s.wet.shift();
      s.wet.push({ u: uv.u, v: uv.v, t: 0, amt: amount, aspect: 1 });
    }
    return touched;
  }
  function update(dt = 0) {
    const h = Math.max(0, Math.min(0.1, dt));
    for (const s of surfaces) {
      for (let i = s.wet.length - 1; i >= 0; i--) {
        const w = s.wet[i];
        w.t += h;
        if (w.t > options.wickTime) {
          s.wet.splice(i, 1);
          continue;
        }
        const spreadAmt = w.amt * h * options.wickSpread;
        const n = paintUV(s, w.u, Math.min(1, w.v + 4e-3 + h * 0.02), 0.075, spreadAmt * 0.5);
        if (n) s._dirty = true;
        w.amt *= Math.max(0, 1 - h * 0.35);
      }
      if (s._dirty) {
        for (let i = 0; i < size * size; i++) {
          if (s.data[i * 4 + 1] > 0) s.data[i * 4 + 1] = Math.max(0, s.data[i * 4 + 1] - Math.round(h * 60));
        }
        s.texture.needsUpdate = true;
        s._dirty = false;
      }
    }
  }
  function sampleMask(surfaceIndex, u, v) {
    const s = surfaces[surfaceIndex];
    if (!s) return 0;
    const x = Math.round(clamp6(u, 0, 1) * (size - 1)), y = Math.round(clamp6(v, 0, 1) * (size - 1));
    return s.mask[y * size + x] / 255;
  }
  function wetAlbedo(surfaceIndex, u, v, baseColor = [1, 1, 1]) {
    const k = sampleMask(surfaceIndex, u, v) * options.soakDarken;
    const w = options.wetAlbedo;
    return [baseColor[0] * (1 - k) + w[0] * k, baseColor[1] * (1 - k) + w[1] * k, baseColor[2] * (1 - k) + w[2] * k];
  }
  function wetRoughness(surfaceIndex, u, v, dryRoughness = 0.85) {
    const k = sampleMask(surfaceIndex, u, v);
    const dry = options.dryRoughness != null ? options.dryRoughness : dryRoughness;
    return dry * (1 - k * 0.9) + options.wetRoughness * (k * 0.9);
  }
  function addSurface(desc) {
    return makeSurface(desc || {});
  }
  function reset() {
    for (const s of surfaces) {
      s.mask.fill(0);
      s.fresh.fill(0);
      for (let i = 0; i < size * size; i++) {
        s.data[i * 4] = 0;
        s.data[i * 4 + 1] = 0;
        s.data[i * 4 + 2] = 0;
        s.data[i * 4 + 3] = 255;
      }
      s.wet.length = 0;
      s.soakTotal = 0;
      s.texture.needsUpdate = true;
    }
  }
  if (Array.isArray(opts.surfaces)) for (const d of opts.surfaces) makeSurface(d);
  else if (opts.mesh || opts.material) makeSurface({ mesh: opts.mesh, material: opts.material });
  return {
    size,
    maskSize: size,
    surfaces,
    options,
    addSurface,
    paint,
    update,
    reset,
    attachShader,
    projectToUV,
    sampleMask,
    wetAlbedo,
    wetRoughness,
    maskOf: (i) => surfaces[i] && surfaces[i].mask,
    textureOf: (i) => surfaces[i] && surfaces[i].texture,
    stats: () => ({
      surfaceCount: surfaces.length,
      maskSize: size,
      totalSoak: surfaces.reduce((a, s) => a + s.soakTotal, 0),
      activeWet: surfaces.reduce((a, s) => a + s.wet.length, 0)
    })
  };
}

// GoreSystem/audio.js
var IMPACT_AUDIO_LIMITS = { SOURCES: 16, LAYERS: 4 };
var AUDIO_LAYERS = ["body", "flesh", "bone", "cloth"];
var clamp7 = (v, a, b) => v < a ? a : v > b ? b : v;
function createImpactAudio(opts = {}) {
  const ctx = opts.ctx || null;
  const destination = opts.destination || ctx && ctx.destination || null;
  const rand = typeof opts.rand === "function" ? opts.rand : Math.random;
  const buffers = opts.buffers || null;
  const volume = opts.volume != null ? opts.volume : 0.9;
  const sources = IMPACT_AUDIO_LIMITS.SOURCES;
  let master = null, noise = null;
  if (ctx) {
    try {
      master = ctx.createGain();
      master.gain.value = volume;
      master.connect(destination);
    } catch (e) {
      master = null;
    }
  }
  const voices = [];
  for (let i = 0; i < sources; i++) {
    const v = { slot: i, active: false, everUsed: false, startedAt: 0, layerGains: null, panner: null, nodes: [], point: { x: 0, y: 0, z: 0 } };
    if (ctx && master) {
      try {
        const panner = ctx.createPanner ? ctx.createPanner() : null;
        if (panner) {
          panner.panningModel = "HRTF";
          panner.distanceModel = "inverse";
          panner.refDistance = 1;
          panner.maxDistance = 24;
          panner.rolloffFactor = 1.2;
          panner.connect(master);
        }
        v.panner = panner;
        v.layerGains = {};
        for (const layer of AUDIO_LAYERS) {
          const g = ctx.createGain();
          g.gain.value = 0;
          if (panner) g.connect(panner);
          else g.connect(master);
          v.layerGains[layer] = g;
        }
      } catch (e) {
      }
    }
    voices.push(v);
  }
  let ringNext = 0, plays = 0, dropped = 0, time = 0;
  const history = [];
  function ensureNoise() {
    if (noise || !ctx) return;
    try {
      const len = Math.floor(ctx.sampleRate * 0.5);
      noise = ctx.createBuffer(1, len, ctx.sampleRate);
      const d = noise.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = rand() * 2 - 1;
    } catch (e) {
      noise = null;
    }
  }
  function stopVoice(v) {
    if (!ctx) {
      v.active = false;
      return;
    }
    for (const n of v.nodes) {
      try {
        n.stop ? n.stop(0) : n.disconnect();
      } catch (e) {
      }
      try {
        n.disconnect();
      } catch (e) {
      }
    }
    v.nodes.length = 0;
    v.active = false;
  }
  function layerGainsFor(impact = {}) {
    const speed = clamp7(impact.speed != null ? impact.speed : impact.contactVelocity || 0, 0, 14);
    const impulse = clamp7(impact.impulse != null ? impact.impulse : 0, 0, 160);
    const hardness = impact.hardness != null ? impact.hardness : impact.surface === "edge" ? 3.4 : impact.surface === "concrete" || impact.surface === "steel" ? 3 : 1;
    const zone = impact.zone || impact.part || "body";
    const sizeK = zone === "chest" || zone === "pelvis" ? 1.25 : zone === "head" ? 0.9 : 0.7;
    const power = clamp7(0.25 + impulse / 90 + speed / 22, 0.2, 1.4);
    return {
      body: clamp7((0.35 + 0.65 * clamp7(impulse / 85, 0, 1)) * sizeK * power, 0, 1.5),
      flesh: clamp7((0.25 + 0.75 * clamp7(speed / 7, 0, 1)) * (zone === "head" ? 1.1 : 0.95) * power, 0, 1.5),
      bone: clamp7((hardness - 0.9) * 0.35 + (zone === "head" ? 0.25 : 0.05) + clamp7((speed - 3) / 12, 0, 0.5), 0, 1.5),
      cloth: clamp7(0.18 + 0.22 * power + (zone !== "head" ? 0.12 : 0), 0, 1)
    };
  }
  function spatialFor(point, listener) {
    const l = listener || { position: { x: 0, y: 1.6, z: 0 }, forward: { x: 0, y: 0, z: -1 }, up: { x: 0, y: 1, z: 0 } };
    const p = point || { x: 0, y: 1.2, z: 0 };
    const dx = p.x - l.position.x, dy = p.y - l.position.y, dz = p.z - l.position.z;
    const dist = Math.hypot(dx, dy, dz);
    return {
      position: { x: p.x, y: p.y, z: p.z },
      distance: +dist.toFixed(3),
      gain: +(1 / (1 + Math.max(0, dist - 1) * 1.2)).toFixed(3) * volume,
      pan: dist > 1e-4 ? { x: +(dx / dist).toFixed(3), y: +(dy / dist).toFixed(3), z: +(dz / dist).toFixed(3) } : { x: 0, y: 0, z: 0 }
    };
  }
  let listenerRef = { position: { x: 0, y: 1.6, z: 0 }, forward: { x: 0, y: 0, z: -1 }, up: { x: 0, y: 1, z: 0 } };
  function synthLayer(v, layer, gain, when, variant) {
    if (!ctx || !v.layerGains) return;
    const gOut = v.layerGains[layer];
    gOut.gain.setValueAtTime(Math.max(1e-4, gain), when);
    ensureNoise();
    const addNoise = (freq, type, dur, peak, q = 0.8, rate = 1) => {
      if (!noise) return;
      const src = ctx.createBufferSource();
      src.buffer = noise;
      src.playbackRate.value = rate;
      const f = ctx.createBiquadFilter();
      f.type = type;
      f.frequency.setValueAtTime(freq * variant, when);
      f.Q.value = q;
      const g = ctx.createGain();
      g.gain.setValueAtTime(1e-4, when);
      g.gain.exponentialRampToValueAtTime(Math.max(2e-4, peak), when + 4e-3);
      g.gain.exponentialRampToValueAtTime(1e-4, when + dur);
      src.connect(f);
      f.connect(g);
      g.connect(gOut);
      src.start(when);
      src.stop(when + dur + 0.02);
      v.nodes.push(src);
      return f;
    };
    const addTone = (freq, freqTo, dur, peak) => {
      const o = ctx.createOscillator();
      o.type = "sine";
      o.frequency.setValueAtTime(freq * variant, when);
      if (freqTo) o.frequency.exponentialRampToValueAtTime(freqTo * variant, when + dur);
      const g = ctx.createGain();
      g.gain.setValueAtTime(1e-4, when);
      g.gain.exponentialRampToValueAtTime(Math.max(2e-4, peak), when + 8e-3);
      g.gain.exponentialRampToValueAtTime(1e-4, when + dur);
      o.connect(g);
      g.connect(gOut);
      o.start(when);
      o.stop(when + dur + 0.02);
      v.nodes.push(o);
    };
    if (layer === "body") {
      addTone(92, 46, 0.16, gain * 0.55);
      addNoise(240, "lowpass", 0.13, gain * 0.32, 0.7);
    } else if (layer === "flesh") {
      addNoise(1300, "bandpass", 0.06, gain * 0.42, 1, 1.05);
      addNoise(420, "lowpass", 0.09, gain * 0.28, 0.7);
    } else if (layer === "bone") {
      addNoise(2600, "bandpass", 0.04, gain * 0.34, 2, 1.2);
      addNoise(3800, "highpass", 0.025, gain * 0.18, 1, 1.3);
    } else if (layer === "cloth") {
      addNoise(3e3, "highpass", 0.07, gain * 0.1, 0.8, 1.1);
    }
  }
  function playImpact(impact = {}, extra = null) {
    const point = impact.point || extra && extra.point || { x: 0, y: 1.2, z: 0 };
    const gains = layerGainsFor(Object.assign({}, impact, extra || {}));
    const spatial = spatialFor(point, listenerRef);
    const slot = ringNext;
    ringNext = (ringNext + 1) % sources;
    const v = voices[slot];
    const now = ctx ? ctx.currentTime + 2e-3 : time;
    if (v.everUsed) dropped++;
    stopVoice(v);
    v.active = true;
    v.everUsed = true;
    v.startedAt = now;
    v.point = spatial.position;
    v.gains = gains;
    v.spatial = spatial;
    v.layerOrder = AUDIO_LAYERS.slice();
    const variant = 0.94 + rand() * 0.12;
    plays++;
    if (ctx && v.layerGains) {
      try {
        if (v.panner) {
          if (v.panner.positionX) {
            v.panner.positionX.setValueAtTime(point.x, now);
            v.panner.positionY.setValueAtTime(point.y, now);
            v.panner.positionZ.setValueAtTime(point.z, now);
          } else if (v.panner.setPosition) v.panner.setPosition(point.x, point.y, point.z);
        }
        for (const layer of AUDIO_LAYERS) {
          const bufList = buffers && buffers[layer];
          if (bufList && bufList.length) {
            const src = ctx.createBufferSource();
            src.buffer = bufList[Math.floor(rand() * bufList.length)];
            const g = ctx.createGain();
            g.gain.value = gains[layer];
            src.connect(g);
            g.connect(v.layerGains[layer]);
            src.start(now);
            v.nodes.push(src);
            v.layerGains[layer].gain.setValueAtTime(1, now);
          } else {
            synthLayer(v, layer, gains[layer], now, variant);
          }
        }
      } catch (e) {
      }
    }
    const rec = { t: +time.toFixed(3), slot, point: spatial.position, gains, spatial, layers: AUDIO_LAYERS.slice() };
    history.push(rec);
    if (history.length > 64) history.shift();
    if (!ctx) v.active = false;
    return rec;
  }
  function setListener(pos = { x: 0, y: 1.6, z: 0 }, forward = { x: 0, y: 0, z: -1 }, up = { x: 0, y: 1, z: 0 }) {
    listenerRef = { position: { ...pos }, forward: { ...forward }, up: { ...up } };
    if (ctx && ctx.listener) {
      try {
        const L = ctx.listener;
        if (L.positionX) {
          L.positionX.setValueAtTime(pos.x, ctx.currentTime);
          L.positionY.setValueAtTime(pos.y, ctx.currentTime);
          L.positionZ.setValueAtTime(pos.z, ctx.currentTime);
          L.forwardX.setValueAtTime(forward.x, ctx.currentTime);
          L.forwardY.setValueAtTime(forward.y, ctx.currentTime);
          L.forwardZ.setValueAtTime(forward.z, ctx.currentTime);
          L.upX.setValueAtTime(up.x, ctx.currentTime);
          L.upY.setValueAtTime(up.y, ctx.currentTime);
          L.upZ.setValueAtTime(up.z, ctx.currentTime);
        } else {
          L.setPosition(pos.x, pos.y, pos.z);
          L.setOrientation(forward.x, forward.y, forward.z, up.x, up.y, up.z);
        }
      } catch (e) {
      }
    }
    return listenerRef;
  }
  function update(dt = 0) {
    time += Math.max(0, dt);
    if (!ctx) return;
    const now = ctx.currentTime;
    for (const v of voices) {
      if (v.active && now - v.startedAt > 0.75) stopVoice(v);
    }
  }
  function reset() {
    for (const v of voices) stopVoice(v);
    ringNext = 0;
    plays = 0;
    dropped = 0;
    time = 0;
    history.length = 0;
  }
  function stats() {
    return {
      sources,
      layers: AUDIO_LAYERS.slice(),
      voiceRing: sources,
      nextSlot: ringNext,
      active: voices.filter((v) => v.active).length,
      plays,
      recycled: dropped,
      history: history.length,
      live: !!ctx
    };
  }
  return {
    layers: AUDIO_LAYERS.slice(),
    sourceRingSize: sources,
    layerCount: IMPACT_AUDIO_LIMITS.LAYERS,
    playImpact,
    play: playImpact,
    setListener,
    update,
    reset,
    stats,
    voices,
    history,
    layerGainsFor,
    spatialFor,
    setVolume: (v) => {
      if (master) try {
        master.gain.value = v;
      } catch (e) {
      }
    }
  };
}

// GoreSystem/index.js
var V32 = (x, y, z) => ({ x, y, z });
var add2 = (a, b) => V32(a.x + b.x, a.y + b.y, a.z + b.z);
var rotQ = (q, v) => {
  const { x, y, z, w } = q;
  const tx = 2 * (y * v.z - z * v.y), ty = 2 * (z * v.x - x * v.z), tz = 2 * (x * v.y - y * v.x);
  return V32(v.x + w * tx + (y * tz - z * ty), v.y + w * ty + (z * tx - x * tz), v.z + w * tz + (x * ty - y * tx));
};
function createGoreSystem(opts = {}) {
  const blood = opts.blood === null ? null : createBloodSystem(Object.assign({
    scene: opts.scene,
    raycast: opts.raycast,
    floorY: opts.floorY,
    rand: opts.rand
  }, opts.blood || {}));
  const facial = opts.facial === null ? null : createFacialTrauma(Object.assign({
    head: opts.head,
    rand: opts.rand
  }, opts.facial || {}));
  const wicking = opts.wicking === null || !opts.surfaces ? null : createBloodWicking(Object.assign({ surfaces: opts.surfaces, mapPoint: opts.mapPoint }, opts.wicking || {}));
  const audio = opts.audio === null ? null : createImpactAudio(Object.assign({
    ctx: opts.ctx,
    destination: opts.destination,
    buffers: opts.audioBuffers,
    rand: opts.rand,
    volume: opts.volume
  }, typeof opts.audio === "object" ? opts.audio : {}));
  let rig = null;
  const knuckleSideHint = { L: false, R: false };
  function attachRig(r) {
    rig = r || null;
    return rig;
  }
  function frame(part) {
    if (!rig || !rig.doll) return null;
    const b = rig.doll.bodies.get(part);
    if (!b) return null;
    return { p: b.rb.translation(), q: b.rb.rotation() };
  }
  function localToWorld(part, local) {
    const f = frame(part);
    if (!f) return null;
    const st = rig.doll.stature || 1;
    return add2(f.p, rotQ(f.q, V32(local.x * st, local.y * st, local.z * st)));
  }
  function onHit(out, bodyEvent, B) {
    const part = out.part || "head";
    const point = out.point || V32(0, 1.5, 0);
    const dir = out.dir || V32(0, 0, 1);
    const g = out.g || 0, omega = out.omega || 0;
    const surface = out.surface || "knuckle";
    const boxing = bodyEvent && bodyEvent.boxing != null ? bodyEvent.boxing : false;
    if (facial) {
      const fh = facial.hit({
        part,
        headLocal: out.coords && out.coords.headLocal,
        local: out.coords && out.coords.partLocal,
        g,
        omega,
        surface,
        boxing,
        zone: out.zone || null
      });
      const hp = frame("head");
      if (fh.nosebleed && hp) {
        const origin = localToWorld("head", FACE_POINTS.noseTip) || point;
        if (blood) {
          blood.spurt(origin.x, origin.y, origin.z, { x: dir.x * 0.8, y: 0.4, z: dir.z * 0.8 }, 5);
          blood.splatter({ origin, dir: { x: dir.x, y: Math.min(-0.15, dir.y - 0.2), z: dir.z }, amount: 0.7 });
        }
      }
      if (fh.cut && blood) {
        const origin = localToWorld("head", out.coords && out.coords.headLocal) || point;
        blood.splatter({ origin, dir, amount: 1 });
      }
      if (fh.points) {
        for (const pt of fh.points) {
          if (pt.kind !== "eye") continue;
          const origin = localToWorld("head", pt.local);
          if (origin && blood) blood.burst(origin, { x: dir.x, y: 0.2, z: dir.z }, { n: 4, speed: 1.4 });
        }
      }
    }
    if (blood) {
      if (g > 90 || out.impulse > 70) {
        blood.splatter({ origin: point, dir, amount: Math.min(1.4, 0.5 + g / 260 + out.impulse / 220) });
      } else if (bodyEvent && (bodyEvent.teeth || bodyEvent.split)) {
        blood.burst(point, dir, { n: 14, speed: 2.8 });
        blood.splatter({ origin: point, dir, amount: 1.2 });
        if (bodyEvent.teeth) blood.teeth(point.x, point.y, point.z, dir, bodyEvent.teeth);
      } else if (g > 55 || out.impulse > 40) {
        blood.spurt(point.x, point.y, point.z, { x: dir.x * 0.6, y: 0.25, z: dir.z * 0.6 }, 4);
      }
    }
    const handKey = out.handSide || (facial && facial.state.faceBlood > 0.2 ? "R" : null);
    if (handKey && B && (B.faceBlood > 0.2 || B.sites && B.sites.length)) {
      const knSurface = /knuckle|palm|glove/.test(surface);
      if (knSurface) {
        if (blood) blood.smear(handKey, point, dir, 0.24);
        if (facial) facial.paintKnuckle(handKey, point, dir, 0.24);
        knuckleSideHint[handKey] = true;
      }
    }
    if (wicking) {
      const raw = typeof opts.surfaceFor === "function" ? opts.surfaceFor(part, out, wicking.surfaces) : 0;
      const si = raw == null ? -1 : Math.max(0, Math.min(wicking.surfaces.length - 1, raw | 0));
      if (raw != null && si >= 0 && wicking.surfaces.length) wicking.paint(si, point, 0.28);
    }
    if (audio) audio.playImpact(Object.assign({}, out, { bodyEvent }));
  }
  function update(dt = 1 / 60) {
    if (blood) blood.update(dt);
    if (facial) facial.update(dt);
    if (wicking) wicking.update(dt);
    if (audio) audio.update(dt);
    if (blood && rig && rig.body && rig.body.B) {
      const B = rig.body.B;
      const active = /* @__PURE__ */ new Set();
      for (let i = 0; i < B.sites.length; i++) {
        const s = B.sites[i];
        const id = "site:" + i;
        const pos = localToWorld(s.part || "head", s.local || { x: 0, y: 0, z: 0 });
        if (!pos) continue;
        const rate = s.rateNow != null ? s.rateNow : s.rate || 0;
        if (rate > 0) {
          blood.setBleedSource(id, { pos, rate, dir: V32(0, -1, 0) });
          active.add(id);
        }
      }
      for (let i = 0; i < 32; i++) {
        const id = "site:" + i;
        if (!active.has(id)) blood.removeBleedSource(id);
      }
    }
  }
  function reset() {
    if (blood) blood.reset();
    if (facial) facial.reset();
    if (wicking) wicking.reset();
    if (audio) audio.reset();
  }
  function stats() {
    return { blood: blood ? blood.stats() : null, facial: facial ? { marks: facial.state.marks.length, knuckles: facial.knuckles() } : null, wicking: wicking ? wicking.stats() : null, audio: audio ? audio.stats() : null };
  }
  return { blood, facial, wicking, audio, attachRig, onHit, update, reset, stats };
}

// RigMapping/skeletonMap.js
import * as THREE4 from "three";
var DEFAULT_BONE_MAP = {
  pelvis: ["Hips", "pelvis", "Root", "mixamorig:Hips"],
  chest: ["Spine2", "Chest", "chest", "Spine1", "mixamorig:Spine2"],
  head: ["Head", "head", "mixamorig:Head"],
  uarmL: ["LeftUpperArm", "LeftArm", "upper_arm.L", "UpperArm_L", "mixamorig:LeftArm"],
  farmL: ["LeftLowerArm", "LeftForeArm", "lower_arm.L", "LowerArm_L", "mixamorig:LeftForeArm"],
  handL: ["LeftHand", "hand.L", "Hand_L", "mixamorig:LeftHand"],
  uarmR: ["RightUpperArm", "RightArm", "upper_arm.R", "UpperArm_R", "mixamorig:RightArm"],
  farmR: ["RightLowerArm", "RightForeArm", "lower_arm.R", "LowerArm_R", "mixamorig:RightForeArm"],
  handR: ["RightHand", "hand.R", "Hand_R", "mixamorig:RightHand"],
  thighL: ["LeftUpperLeg", "LeftUpLeg", "thigh.L", "UpperLeg_L", "mixamorig:LeftUpLeg"],
  shinL: ["LeftLowerLeg", "LeftLeg", "shin.L", "LowerLeg_L", "mixamorig:LeftLeg"],
  footL: ["LeftFoot", "foot.L", "Foot_L", "mixamorig:LeftFoot"],
  thighR: ["RightUpperLeg", "RightUpLeg", "thigh.R", "UpperLeg_R", "mixamorig:RightUpLeg"],
  shinR: ["RightLowerLeg", "RightLeg", "shin.R", "LowerLeg_R", "mixamorig:RightLeg"],
  footR: ["RightFoot", "foot.R", "Foot_R", "mixamorig:RightFoot"]
};
var BODY_IDS = Object.keys(DEFAULT_BONE_MAP);
var DEFAULT_SOCKETS = {
  eyeL: { body: "head", offset: [0.032, 0.06, -0.078] },
  eyeR: { body: "head", offset: [-0.032, 0.06, -0.078] },
  nose: { body: "head", offset: [0, -5e-3, -0.105] },
  mouth: { body: "head", offset: [0, -0.052, -0.088] },
  throat: { body: "head", offset: [0, -0.11, -0.03] },
  chestFront: { body: "chest", offset: [0, 0, -0.15] },
  sternum: { body: "chest", offset: [0, 0.03, -0.145] },
  belly: { body: "pelvis", offset: [0, 0.04, -0.115] },
  gripL: { body: "handL", offset: [0, -0.05, 0] },
  gripR: { body: "handR", offset: [0, -0.05, 0] },
  fistL: { body: "handL", offset: [0, -0.07, 0] },
  fistR: { body: "handR", offset: [0, -0.07, 0] },
  weaponL: { body: "handL", offset: [0.01, -0.09, 0] },
  weaponR: { body: "handR", offset: [-0.01, -0.09, 0] },
  footL: { body: "footL", offset: [0, -0.035, -0.05] },
  footR: { body: "footR", offset: [0, -0.035, -0.05] },
  crown: { body: "head", offset: [0, 0.11, 0] }
};
var IDENTITY_Q = { x: 0, y: 0, z: 0, w: 1 };
function createBodyMap(overrides = {}) {
  const bones = {};
  for (const id of BODY_IDS) bones[id] = DEFAULT_BONE_MAP[id].slice();
  if (overrides.bones) {
    for (const id of Object.keys(overrides.bones)) {
      if (!bones[id]) throw new Error(`createBodyMap: unknown body id "${id}"`);
      const v = overrides.bones[id];
      bones[id] = Array.isArray(v) ? v.slice() : [v];
    }
  }
  const sockets = {};
  for (const k of Object.keys(DEFAULT_SOCKETS)) sockets[k] = { ...DEFAULT_SOCKETS[k], offset: DEFAULT_SOCKETS[k].offset.slice() };
  if (overrides.sockets) {
    for (const k of Object.keys(overrides.sockets)) {
      const s = overrides.sockets[k];
      if (!s || !bones[s.body]) throw new Error(`createBodyMap: socket "${k}" must name a valid body id`);
      sockets[k] = { body: s.body, offset: (s.offset || [0, 0, 0]).slice(), rotation: s.rotation || null };
    }
  }
  const align = {};
  for (const id of BODY_IDS) align[id] = overrides.align && overrides.align[id] || { ...IDENTITY_Q };
  const map = {
    height: REFERENCE_HEIGHT_M,
    bodyIds: BODY_IDS.slice(),
    jointIds: Object.keys(JOINT_LIMITS),
    bones,
    sockets,
    align,
    jointLimits: JOINT_LIMITS,
    jointAnchors: JOINT_ANCHORS,
    neutralPostureRad: NEUTRAL_POSTURE_RAD,
    pdTorqueRatios: PD_TORQUE_RATIOS,
    rig: overrides.rig || RIG,
    validate() {
      const problems = [];
      for (const id of BODY_IDS) if (!bones[id] || !bones[id].length) problems.push(`missing bone slot for ${id}`);
      for (const k of Object.keys(sockets)) if (!sockets[k] || !bones[sockets[k].body]) problems.push(`socket ${k} has no valid body`);
      for (const j of map.jointIds) if (!map.jointLimits[j]) problems.push(`missing joint limit for ${j}`);
      return { ok: problems.length === 0, problems };
    }
  };
  return map;
}
function normalizeArmature(root, opts = {}) {
  const target = opts.height || REFERENCE_HEIGHT_M;
  const box = new THREE4.Box3().setFromObject(root);
  const size = new THREE4.Vector3();
  box.getSize(size);
  const measured = size.y;
  if (!(measured > 1e-4)) return { scale: 1, measuredHeight: 0, targetHeight: target, normalized: false };
  const scale2 = target / measured;
  root.scale.multiplyScalar(scale2);
  root.updateMatrixWorld(true);
  const box2 = new THREE4.Box3().setFromObject(root);
  const footY = box2.min.y;
  root.userData = root.userData || {};
  root.userData.rigNormalization = { scale: scale2, measuredHeight: measured, targetHeight: target, footY };
  if (opts.groundFeet) root.position.y -= footY;
  return { scale: scale2, measuredHeight: measured, targetHeight: target, footY, normalized: true };
}
function resolveBones(root, explicit = {}, map = createBodyMap()) {
  const found = {};
  const byName = /* @__PURE__ */ new Map();
  if (root) root.traverse((o) => {
    if (o && o.name) byName.set(o.name, o);
  });
  for (const id of BODY_IDS) {
    let b = explicit && explicit[id] ? explicit[id] : null;
    if (!b && root) {
      for (const name of map.bones[id]) {
        if (byName.has(name)) {
          b = byName.get(name);
          break;
        }
        const bare = name.includes(":") ? name.split(":").pop() : name;
        if (byName.has(bare)) {
          b = byName.get(bare);
          break;
        }
      }
      if (!b) {
        for (const name of map.bones[id]) {
          for (const [n, o] of byName) {
            if (n === name || n.endsWith("|" + name) || n.endsWith("_" + name) || n.toLowerCase() === name.toLowerCase()) {
              b = o;
              break;
            }
          }
          if (b) break;
        }
      }
    }
    if (b) found[id] = b;
  }
  return found;
}
function createRigBinding(opts = {}) {
  const doll = opts.doll;
  if (!doll) throw new Error("createRigBinding: opts.doll is required");
  const map = opts.map || createBodyMap(opts.mapOverrides || {});
  const explicit = opts.bones || {};
  const root = opts.root || null;
  const resolved = resolveBones(root, explicit, map);
  const writable = {};
  for (const id of BODY_IDS) {
    if (explicit[id]) writable[id] = explicit[id];
    else if (resolved[id]) writable[id] = resolved[id];
  }
  const scale2 = doll.stature || 1;
  const _m = new THREE4.Matrix4(), _p = new THREE4.Vector3(), _q = new THREE4.Quaternion();
  const _pq = new THREE4.Quaternion(), _invQ = new THREE4.Quaternion(), _invM = new THREE4.Matrix4();
  const _parentPos = new THREE4.Vector3(), _parentQ = new THREE4.Quaternion(), _parentScale = new THREE4.Vector3();
  function bodyWorld(id, out) {
    const b = doll.bodies.get(id);
    if (!b) return null;
    const p = b.rb.translation(), q = b.rb.rotation();
    out = out || { position: { x: p.x, y: p.y, z: p.z }, quaternion: { x: q.x, y: q.y, z: q.z, w: q.w } };
    out.position.x = p.x;
    out.position.y = p.y;
    out.position.z = p.z;
    const a = map.align[id] || IDENTITY_Q;
    out.quaternion.x = q.x;
    out.quaternion.y = q.y;
    out.quaternion.z = q.z;
    out.quaternion.w = q.w;
    if (a && !(a.w === 1 && a.x === 0 && a.y === 0 && a.z === 0)) {
      _q.set(out.quaternion.x, out.quaternion.y, out.quaternion.z, out.quaternion.w);
      _pq.set(a.x, a.y, a.z, a.w);
      _q.multiply(_pq);
      out.quaternion.x = _q.x;
      out.quaternion.y = _q.y;
      out.quaternion.z = _q.z;
      out.quaternion.w = _q.w;
    }
    return out;
  }
  function syncRaw() {
    const out = {};
    for (const id of BODY_IDS) out[id] = bodyWorld(id);
    return out;
  }
  function sync() {
    const written = [];
    for (const id of BODY_IDS) {
      const bone = writable[id];
      if (!bone) continue;
      const w = bodyWorld(id);
      const parent = bone.parent;
      if (parent && parent.matrixWorld) {
        parent.updateWorldMatrix(true, false);
        _invM.copy(parent.matrixWorld).invert();
        _p.set(w.position.x, w.position.y, w.position.z).applyMatrix4(_invM);
        _pq.set(w.quaternion.x, w.quaternion.y, w.quaternion.z, w.quaternion.w);
        parent.matrixWorld.decompose(_parentPos, _parentQ, _parentScale);
        _invQ.copy(_parentQ).invert();
        _pq.premultiply(_invQ);
        bone.position.set(_p.x, _p.y, _p.z);
        bone.quaternion.set(_pq.x, _pq.y, _pq.z, _pq.w);
      } else {
        bone.position.set(w.position.x, w.position.y, w.position.z);
        bone.quaternion.set(w.quaternion.x, w.quaternion.y, w.quaternion.z, w.quaternion.w);
      }
      written.push(id);
    }
    return written;
  }
  function getSocket(name, out) {
    const sock = map.sockets[name];
    if (!sock) return null;
    const b = doll.bodies.get(sock.body);
    if (!b) return null;
    const p = b.rb.translation(), q = b.rb.rotation();
    _q.set(q.x, q.y, q.z, q.w);
    const off = sock.offset;
    _p.set(off[0] * scale2, off[1] * scale2, off[2] * scale2).applyQuaternion(_q);
    out = out || { position: { x: 0, y: 0, z: 0 }, quaternion: { x: 0, y: 0, z: 0, w: 1 } };
    out.position.x = p.x + _p.x;
    out.position.y = p.y + _p.y;
    out.position.z = p.z + _p.z;
    out.quaternion.x = _q.x;
    out.quaternion.y = _q.y;
    out.quaternion.z = _q.z;
    out.quaternion.w = _q.w;
    return out;
  }
  function listSockets() {
    return Object.keys(map.sockets);
  }
  function applyNeutralPosture(info = {}) {
    if (typeof doll.neutralPose === "function") {
      doll.neutralPose(info.x, info.z, info.yaw, info.floorY);
      syncRaw();
    }
    return syncRaw();
  }
  return {
    map,
    bones: writable,
    missing: BODY_IDS.filter((id) => !writable[id]),
    sync,
    syncRaw,
    getSocket,
    listSockets,
    applyNeutralPosture,
    bodyWorld
  };
}

// RigMapping/twistWeights.js
var TWIST_RING_COUNT = 3;
var DEFAULT_RING_FRACTIONS = [0.25, 0.35, 0.4];
var DEFAULT_WRIST_TWIST_SHARE = 0.15;
var clamp8 = (v, a, b) => v < a ? a : v > b ? b : v;
function ringWeights(t) {
  const x = clamp8(t, 0, 1);
  const a = (1 - x) * (1 - x);
  const b = 2 * x * (1 - x);
  const c = x * x;
  return [a, b, c];
}
function distributeTwist(angleRad, opts = {}) {
  const fractions = opts.ringFractions || DEFAULT_RING_FRACTIONS;
  const wristShare = opts.wristShare != null ? opts.wristShare : DEFAULT_WRIST_TWIST_SHARE;
  const handAngle = angleRad * wristShare;
  const forearmAngle = angleRad * (1 - wristShare);
  const rings = fractions.map((f) => forearmAngle * f);
  const weights = [0, 1, 2].map((i) => {
    const t = i / (TWIST_RING_COUNT - 1);
    const hand = clamp8(Math.pow(t, 1.6), 0, 1);
    return { forearm: +(1 - hand).toFixed(4), hand: +hand.toFixed(4) };
  });
  return { rings, hand: handAngle, weights, total: angleRad };
}
function wristBlendWeights(bendRad = 0, t = 0.5, opts = {}) {
  const maxBend = opts.maxBend || 1.25;
  const bendK = clamp8(Math.abs(bendRad) / maxBend, 0, 1);
  const x = clamp8(t + bendK * 0.15, 0, 1);
  const hand = x * x * (3 - 2 * x);
  return {
    forearm: +(1 - hand).toFixed(4),
    hand: +hand.toFixed(4),
    bendK: +bendK.toFixed(4),
    t: x
  };
}
function applyTwistRings(bones = {}, angleRad = 0, opts = {}) {
  const dist = distributeTwist(angleRad, opts);
  const axis = opts.axis || { x: 0, y: 1, z: 0 };
  const setRot = (obj, ang) => {
    if (obj && obj.quaternion && obj.quaternion.setFromAxisAngle) {
      obj.quaternion.setFromAxisAngle(axis, ang);
    } else if (obj && obj.rotation) {
      obj.rotation.y = ang;
    }
  };
  const rings = bones.rings || [];
  for (let i = 0; i < rings.length && i < dist.rings.length; i++) setRot(rings[i], dist.rings[i]);
  if (bones.hand) setRot(bones.hand, dist.hand);
  return dist;
}
export {
  AUDIO_LAYERS,
  BASE_ANGULAR_DRAG,
  BASE_LINEAR_DRAG,
  BLOOD_LIMITS,
  BODY_IDS,
  BODY_ZONE_K,
  BUILD_MASS,
  CONCUSSION_G2 as CONCUSSION_G,
  CONTACT_MS2 as CONTACT_MS,
  CONTROL_DT,
  CONTROL_HZ,
  DEFAULT_BONE_MAP,
  DEFAULT_RING_FRACTIONS,
  DEFAULT_SOCKETS,
  DEFAULT_WRIST_TWIST_SHARE,
  DOWNED_ANGULAR_DRAG,
  FACE_POINTS,
  FIST_ENVELOPE,
  FIST_MASS,
  FIXED,
  FIXED_DT,
  FOOT_FRICTION,
  FRACTURE,
  GROUND_FRICTION,
  HARDNESS,
  HEAD_DROP,
  HEAD_INERTIA,
  HEAD_MASS2 as HEAD_MASS,
  HYBRID_HIT,
  IMPACT_AUDIO_LIMITS,
  JOINT_ANCHORS,
  JOINT_HIERARCHY,
  JOINT_LIMITS,
  KNOCKDOWN_UPRIGHT_RECOVER_GAIN,
  KNOCKDOWN_YAW_RATE_MAX,
  KO,
  MAX_DELTA_TIME,
  MAX_SUBSTEPS,
  NEUTRAL_POSTURE_RAD,
  PASSIVE_COMPLIANCE,
  PD_GAINS,
  PD_TORQUE_RATIOS,
  PHYSICS_SUBSTEPS_PER_CONTROL,
  PUNCH_MAX,
  REFERENCE_HEIGHT_M,
  RIG,
  RIG_EYE_HEIGHT,
  SHOVE_YAW_RATE_MAX,
  SOAK_MASK_SIZE,
  STATURE_MAX,
  STATURE_MIN,
  SURFACE,
  TWIST_RING_COUNT,
  WEAPON_HARDNESS,
  _hingeTune,
  applyTwistRings,
  arenaSurface,
  bodyGapAt,
  bodyZone,
  bruiseFade,
  bruiseGain,
  bruiseTint,
  classifyFistContact,
  classifyStaticSurface,
  concussionAdd,
  concussiveKO,
  contactVelocity,
  coreTwist,
  createActiveRagdoll,
  createBloodSystem,
  createBloodWicking,
  createBodyMap,
  createBodyModel,
  createDoll,
  createFacialTrauma,
  createFistColliders,
  createGoreSystem,
  createHitReactionSystem,
  createImpactAudio,
  createRigBinding,
  distributeTwist,
  faceUV,
  fistEnvelopeWorld,
  fistGapAt,
  fistParts,
  handHitSpeed,
  headImpact,
  headOnScenery,
  headTraumaClass,
  headZone,
  heldWeaponContact,
  hitLoad,
  limbKind,
  liverDelay,
  massHardnessG,
  massScaleForBuild,
  normalizeArmature,
  punchCommit,
  punchImpulse,
  punchScale,
  resolveBones,
  ringWeights,
  rotationalLoad,
  statureForEye,
  surfaceFromCollider,
  surfaceImpact,
  wristBlendWeights
};
