// =====================================================================================
// doll.js - the active ragdoll, with no renderer in it.
//
// 15 Rapier bodies, spherical joints, capped torque drives ("muscles"), a balance
// controller, and punch impulses at the contact point. Runs in the browser and in node.
//
// Design rules taken from the active-ragdoll references (see reports/haymaker-research.md):
//   - critical damping: kd ~ 2*sqrt(kp * I), drives capped in N.m
//   - per-group stiffness: legs stiff, spine softer, arms floppy
//   - a hit weakens the drives at the struck body, so the impulse reaches the body first
//   - balance is a capped helper torque on the pelvis plus a COM-over-feet force
//   - velocity rails stop the solver from gaining energy
// =====================================================================================

import { hitLoad } from '../HitDetection/math.js';
import {
  FIXED_DT, NEUTRAL_POSTURE_RAD, JOINT_LIMITS, JOINT_HIERARCHY, PD_GAINS, PD_TORQUE_RATIOS,
  KNOCKDOWN_UPRIGHT_RECOVER_GAIN, PASSIVE_COMPLIANCE, DOWNED_ANGULAR_DRAG,
  BASE_LINEAR_DRAG, BASE_ANGULAR_DRAG, GROUND_FRICTION, FOOT_FRICTION,
  SHOVE_YAW_RATE_MAX, KNOCKDOWN_YAW_RATE_MAX, RIG_EYE_HEIGHT, STATURE_MIN, STATURE_MAX
} from './constants.js';

export const FIXED = FIXED_DT;

// how far a joint may separate before the skeleton is projected back together
const JOINT_GAP = 0.022;         // metres, so a limb keeps its length under a grab

// the largest angle each joint may fold through, radians. A knee does not bend
// backwards and an elbow does not fold flat: the range is what makes a body read as
// a body instead of a bag of limbs.
const JOINT_LIMIT = {
  spine: 0.8, neck: 0.9,
  shL: 2.85, shR: 2.85, elL: 2.9, elR: 2.9, wrL: 1.25, wrR: 1.25,
  hipL: 2.05, hipR: 2.05, knL: 2.2, knR: 2.2, anL: 0.9, anR: 0.9
};

// SWING-TWIST LIMITS for the spherical joints (Rapier spherical joints have no
// limits at all, which is how a spine twisted 173 deg and a shoulder folded
// 179 deg through the torso under a grab). A spherical joint gets two limits:
//   swing: cone angle of the child's long axis in the parent frame, but
//          DIRECTIONAL - a hip flexes 117 deg and extends 32, a shoulder
//          reaches overhead forward and barely behind the back. [side, z+, z-]
//          in the parent frame (front is -Z; z+ is flexion for shoulder/hip
//          because the child's +Y tips backward, extension for spine/neck),
//          interpolated as an elliptical polar limit between directions.
//   twist: rotation about the child's own long axis (head turn, humeral /
//          femoral rotation, wrist pronation). This was unlimited before.
// Elbow/knee are rigid hinges (below) and need neither. Ankle swing is owned
// by ankleStop/ankleProject; only its twist is taken from here.
const SWING_TWIST = {
  spine: { swing: [0.50, 0.55, 0.80], twist: 0.65 },
  neck:  { swing: [0.70, 0.75, 0.90], twist: 1.25 },
  shL:   { swing: [2.75, 2.85, 1.05], twist: 1.65 },
  shR:   { swing: [2.75, 2.85, 1.05], twist: 1.65 },
  wrL:   { swing: [0.60, 1.25, 1.25], twist: 0.95 },
  wrR:   { swing: [0.60, 1.25, 1.25], twist: 0.95 },
  hipL:  { swing: [0.85, 2.05, 0.55], twist: 0.85 },
  hipR:  { swing: [0.85, 2.05, 0.55], twist: 0.85 },
  anL:   { swing: [0.45, 0.45, 0.80], twist: 0.65 },
  anR:   { swing: [0.45, 0.45, 0.80], twist: 0.65 }
};
function swingLimitAt(lim, vx, vz) {
  const h = Math.hypot(vx, vz);
  if (h < 1e-6) return Math.min(lim[0], lim[1], lim[2]);
  const cx = vx / h, cz = vz / h, lz = cz >= 0 ? lim[1] : lim[2];
  return 1 / Math.sqrt((cx / lim[0]) * (cx / lim[0]) + (cz / lz) * (cz / lz));
}

// hinge joints: an elbow and a knee only fold one way. 'fold' is the sign of the child's
// +Y z-component (in the parent's frame) when the joint bends the normal way. 'hyp' is how
// far a sound joint bends the wrong way, 'phi' how far round from the true fold a bend
// still counts as a fold (the upper bone can twist), in radians.
// Pushing past these builds strain; enough strain, held, is what breaks the joint
// (see jointStrain and dopamine), so a punch alone does not snap an elbow, a lever does.
const KG = +(globalThis.process?.env?.KG ?? 1);   // was 0.25: knees were turned back at a quarter of the rate, too slow to stop backward bends
const HINGE = {
  elL: { fold: 1, hyp: 0.17, phi: 1.3 }, elR: { fold: 1, hyp: 0.17, phi: 1.3 },
  knL: { fold: -1, hyp: 0.05, phi: 0.25, gain: KG }, knR: { fold: -1, hyp: 0.05, phi: 0.25, gain: KG }
};

// HINGE JOINTS (option 1): the elbow is a generic joint with the linear axes and the twist
// (AngY) LOCKED, so only the fold (AngX) and a small sideways swing (AngZ) can move. A
// generic joint in Rapier 0.21 has no per-axis range, so both ranges are held here and the
// sideways angle past its budget is what a lever spends and reports. The mask is the set of
// LOCKED axes; measured on 0.21: mask 8 leaves AngY/AngZ free, 40 leaves only AngY, 23
// (LinX|LinY|LinZ|AngY) leaves AngX and AngZ free, which is this joint.
//   fold     -0.05 .. 2.9 rad   (straight .. hand to the chest)
//   sideways +/- 0.35 rad       (about 20 deg, the leverage an elbow really has)
const ELBOW_MASK = 23;
// Joint ranges come from the package limit table. The knee posterior bound is
// [-2.05, -0.04] rad: it folds back and never hyper-extends past a small flexion.
const HINGE_JOINT = {
  elL: [JOINT_LIMITS.elL.min, JOINT_LIMITS.elL.max],
  elR: [JOINT_LIMITS.elR.min, JOINT_LIMITS.elR.max],
  knL: [JOINT_LIMITS.knL.min, JOINT_LIMITS.knL.max],
  knR: [JOINT_LIMITS.knR.min, JOINT_LIMITS.knR.max]
};
// sideways give per hinge: the elbow has some leverage (0.25 rad measured). The knee has
// none here: a generic knee joint took the whole stance apart (3.5 m/s of vibration, the
// weight 64 cm off the feet), so the knee keeps the corrected socket until that is solved.
const HINGE_SIDE = { elL: 0.25, elR: 0.25 };
const ELBOW_SIDE = +(globalThis.process?.env?.ES ?? 0.25);
const FLIP = +(globalThis.process?.env?.EF ?? -1);   // sign of the correction (measured)




// the lowest the stance may fall to while a hit is landing: 0.18 keeps the heavy-hit flop,
// and the release is scaled by the size of the hit, so a jab does not drop him
const OFF_MIN = 0.18;
let HINGE_GAIN = +(globalThis.process?.env?.HG ?? 40), HINGE_KMAX = 0;   // Maya fix: was 0 (hinge limits OFF, so knees/elbows bent backwards freely and the lever break could never trigger). 40 with full knee gain keeps get-up passing; see FIX_README.   // 0 = off: at 40 it stops backward bends but can leave him stuck half-up after a run of hooks (see README)   // GAIN: rad/s the bone is turned back at
const GETUP_LEGS = +(globalThis.process?.env?.GL ?? 0), HINGE_BLEND = +(globalThis.process?.env?.HB ?? 2);   // Maya fix 2: HB=2 snaps a knee/elbow back to its range during the eased get-up (best measured). GL (legs follow hips) is off: it made uppercut knees worse
export function _hingeTune(g, m) { HINGE_GAIN = g; HINGE_KMAX = m; }

const JOINT = {
  spine: [0, 1.10, 0],
  neck: [0, 1.47, 0],
  shL: [0.19, 1.44, 0], shR: [-0.19, 1.44, 0],
  elL: [0.195, 1.16, 0], elR: [-0.195, 1.16, 0],
  wrL: [0.195, 0.89, 0], wrR: [-0.195, 0.89, 0],
  hipL: [0.10, 0.92, 0], hipR: [-0.10, 0.92, 0],
  knL: [0.10, 0.48, 0], knR: [-0.10, 0.48, 0],
  anL: [0.10, 0.07, 0], anR: [-0.10, 0.07, 0]
};

const SPEC = [
  { id: 'pelvis', parent: null, center: [0, 0.95, 0], mass: 10, r: 0.125, hh: 0.06,
    kp: 80, kd: 3, tmax: 40, dir: [0, 1, 0] },
  { id: 'chest', parent: 'pelvis', joint: 'spine', center: [0, 1.27, 0], mass: 22, r: 0.15, hh: 0.14,
    kp: 110, kd: 22, tmax: 80, dir: [0, 1, 0] },
  { id: 'head', parent: 'chest', joint: 'neck', center: [0, 1.60, 0], mass: 5, r: 0.11, hh: 0.01,
    kp: 70, kd: 4, tmax: 16, dir: [0, 1, 0] },
  { id: 'uarmL', parent: 'chest', joint: 'shL', center: [0.195, 1.30, 0], mass: 2.2, r: 0.055, hh: 0.085,
    kp: 120, kd: 4, tmax: 34, dir: [0, 1, 0] },
  { id: 'farmL', parent: 'uarmL', joint: 'elL', center: [0.195, 1.025, 0], mass: 1.7, r: 0.05, hh: 0.085,
    kp: 130, kd: 3, tmax: 30, dir: [0, 1, 0] },
  { id: 'handL', parent: 'farmL', joint: 'wrL', center: [0.195, 0.85, 0], mass: 0.6, r: 0.06, hh: 0.01,
    kp: 90, kd: 2, tmax: 14, dir: [0, 1, 0] },
  { id: 'uarmR', parent: 'chest', joint: 'shR', center: [-0.195, 1.30, 0], mass: 2.2, r: 0.055, hh: 0.085,
    kp: 120, kd: 4, tmax: 34, dir: [0, 1, 0] },
  { id: 'farmR', parent: 'uarmR', joint: 'elR', center: [-0.195, 1.025, 0], mass: 1.7, r: 0.05, hh: 0.085,
    kp: 130, kd: 3, tmax: 30, dir: [0, 1, 0] },
  { id: 'handR', parent: 'farmR', joint: 'wrR', center: [-0.195, 0.85, 0], mass: 0.6, r: 0.06, hh: 0.01,
    kp: 90, kd: 2, tmax: 14, dir: [0, 1, 0] },
  { id: 'thighL', parent: 'pelvis', joint: 'hipL', center: [0.10, 0.70, 0], mass: 8, r: 0.08, hh: 0.14,
    kp: 300, kd: 15, tmax: 140, dir: [0, 1, 0] },
  { id: 'shinL', parent: 'thighL', joint: 'knL', center: [0.10, 0.275, 0], mass: 3.6, r: 0.07, hh: 0.135,
    kp: 200, kd: 7.5, tmax: 90, dir: [0, 1, 0] },
  { id: 'footL', parent: 'shinL', joint: 'anL', center: [0.10, 0.044, -0.05], mass: 1.2, r: 0.055, hh: 0.09,
    kp: 60, kd: 2, tmax: 60, dir: [0, 1, 0], box: [0.085, 0.045, 0.115] },
  { id: 'thighR', parent: 'pelvis', joint: 'hipR', center: [-0.10, 0.70, 0], mass: 8, r: 0.08, hh: 0.14,
    kp: 300, kd: 15, tmax: 140, dir: [0, 1, 0] },
  { id: 'shinR', parent: 'thighR', joint: 'knR', center: [-0.10, 0.275, 0], mass: 3.6, r: 0.07, hh: 0.135,
    kp: 200, kd: 7.5, tmax: 90, dir: [0, 1, 0] },
  { id: 'footR', parent: 'shinR', joint: 'anR', center: [-0.10, 0.044, -0.05], mass: 1.2, r: 0.055, hh: 0.09,
    kp: 60, kd: 2, tmax: 60, dir: [0, 1, 0], box: [0.085, 0.045, 0.115] }
];

// HYBRID body hit profile (Dec 17): mesh-fitted collider shapes for the clean
// models-test bodies + Universal heads (only when createDoll is called with
// hitFit: true; legacy bodies and the models arena keep the original SPEC).
// Fit from the actual hybrid GLBs: full head sphere (offset up 8 cm, body origin
// stays at 1.60 for joints/skinning), broader chest/shoulders, longer arm capsules,
// fuller legs + longer foot boxes. Every joint anchor is unchanged.
export const HYBRID_HIT = {
  head:   { r: 0.130, hh: 0.020, hitOffset: [0, 0.080, 0] },
  chest:  { r: 0.190, hh: 0.170 },
  pelvis: { r: 0.160, hh: 0.070 },
  uarmL:  { r: 0.075, hh: 0.140 }, uarmR: { r: 0.075, hh: 0.140 },
  farmL:  { r: 0.062, hh: 0.105 }, farmR: { r: 0.062, hh: 0.105 },
  handL:  { r: 0.070, hh: 0.015 }, handR: { r: 0.070, hh: 0.015 },
  thighL: { r: 0.112, hh: 0.160 }, thighR: { r: 0.112, hh: 0.160 },
  shinL:  { r: 0.100, hh: 0.150 }, shinR:  { r: 0.100, hh: 0.150 },
  footL:  { box: [0.085, 0.045, 0.150] }, footR: { box: [0.085, 0.045, 0.150] }
};

// target orientation per body: [axisX, axisY, axisZ, angle] applied at spawn
// guard: upper arms forward and in, forearms up in front of the chest
// A body's local +Y points up the bone. To raise a forearm in front of the chest, its
// +Y tilts back (elbow low and behind, wrist high and in front), which is a positive
// rotation about X. The old values had the opposite sign, so the arms hung behind him
// with the hands at his hips: the "hands in pockets" guard.
const TARGET = {
  farmL: [1, 0, 0, 2.65], farmR: [1, 0, 0, 2.65],
  handL: [1, 0, 0, 2.4], handR: [1, 0, 0, 2.4],
  uarmL: [1, 0, 0, 0.85], uarmR: [1, 0, 0, 0.85]
};

// OWNER: every fighter spawned with his fists up, ready to fight. TARGET above is the GUARD
// pose, and it was also the spawn pose. These are the relaxed arms: they hang, with the
// elbows only slightly bent, and they are blended into the guard over about half a second
// when the fight starts (ctl.guard 0 -> 1). Nothing else in the pose changes.
const RELAX = {
  farmL: [1, 0, 0, 0.45], farmR: [1, 0, 0, 0.45],
  handL: [1, 0, 0, 0.3], handR: [1, 0, 0, 0.3],
  uarmL: [1, 0, 0, 0.12], uarmR: [1, 0, 0, 0.12]
};
function qSlerp(a, b, t) {
  let bx = b.x, by = b.y, bz = b.z, bw = b.w;
  let d = a.x * bx + a.y * by + a.z * bz + a.w * bw;
  if (d < 0) { bx = -bx; by = -by; bz = -bz; bw = -bw; d = -d; }
  if (d > 0.9995) {
    const x = a.x + (bx - a.x) * t, y = a.y + (by - a.y) * t, z = a.z + (bz - a.z) * t, w = a.w + (bw - a.w) * t;
    const l = Math.hypot(x, y, z, w) || 1;
    return { x: x / l, y: y / l, z: z / l, w: w / l };
  }
  const th = Math.acos(Math.max(-1, Math.min(1, d)));
  const s0 = Math.sin((1 - t) * th) / Math.sin(th), s1 = Math.sin(t * th) / Math.sin(th);
  return { x: a.x * s0 + bx * s1, y: a.y * s0 + by * s1, z: a.z * s0 + bz * s1, w: a.w * s0 + bw * s1 };
}

const V = {
  add: (a, b) => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z }),
  scale: (a, s) => ({ x: a.x * s, y: a.y * s, z: a.z * s }),
  sub: (a, b) => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z }),
  len: (a) => Math.hypot(a.x, a.y, a.z),
  dot: (a, b) => a.x * b.x + a.y * b.y + a.z * b.z,
  cross: (a, b) => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x }),
  norm: (a) => { const l = Math.hypot(a.x, a.y, a.z) || 1; return { x: a.x / l, y: a.y / l, z: a.z / l }; }
};

// rotate the +Y unit vector by a quaternion, so we can compare body axes
function axisOf(q, out) {
  // three's quaternion rotation of (0,1,0), done by hand
  const { x, y, z, w } = q;
  const ux = 2 * (x * y - w * z);
  const uy = 1 - 2 * (x * x + z * z);
  const uz = 2 * (y * z + w * x);
  out.x = ux; out.y = uy; out.z = uz;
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
function qConj(q) { return { x: -q.x, y: -q.y, z: -q.z, w: q.w }; }
// axis * angle of the shortest rotation from qa to qb
function qDelta(qa, qb) {
  const d = qMul(qb, qConj(qa));
  const w = Math.max(-1, Math.min(1, d.w));
  const ang = 2 * Math.acos(w);
  const s = Math.sqrt(Math.max(0, 1 - w * w));
  if (s < 1e-6) return { x: 0, y: 0, z: 0, ang: 0 };
  return { x: d.x / s, y: d.y / s, z: d.z / s, ang };
}

// DOPAMINE: the standing eye height of the unscaled rig. The mesh is fitted to 1.78 m
// (character.js) and the eyes sit about 0.12 m under the top of the head. Approximate:
// measure it on the real mesh and replace this number if it is off.
export { RIG_EYE_HEIGHT };
// Height match: the scale that puts an actor's eyes level with a reference eye height.
// Clamped so a bad calibration reading cannot make a giant or a child.
export function statureForEye(playerEye) {
  if (!(playerEye > 1.2 && playerEye < 2.1)) return 1;
  return Math.max(STATURE_MIN, Math.min(STATURE_MAX, playerEye / RIG_EYE_HEIGHT));
}

// Bonelab-style mass: build changes real segment mass (momentum in slams,
// throws, pile-ups), not just mesh width. Total base ~72 kg.
export const BUILD_MASS = { scrawny: 0.78, lean: 0.90, average: 1.0, chubby: 1.12, athletic: 1.18, muscular: 1.32 };
export function massScaleForBuild(build) { return BUILD_MASS[build] ?? 1; }
// Dolls that share a world push apart as whole bodies. Same-doll colliders stay
// filtered from each other, so this handles doll-vs-doll contact without self-collision.
const DOLL_WORLDS = new WeakMap();
let DOLL_SEQ = 0;

export function createDoll(RAPIER, world, cfg) {
  cfg = Object.assign({
    iterations: 6, driveScale: 1, footFriction: FOOT_FRICTION, groundFriction: GROUND_FRICTION,
    balanceScale: 1, feetGround: true, headOnlyGround: false, stature: 1,
    ground: false,                   // no environment/floor is created by default
    angularDrag: BASE_ANGULAR_DRAG, linearDrag: BASE_LINEAR_DRAG,
    passiveCompliance: PASSIVE_COMPLIANCE, knockdownUprightRecoverGain: KNOCKDOWN_UPRIGHT_RECOVER_GAIN,
    shoveYawRate: SHOVE_YAW_RATE_MAX, knockdownYawRate: KNOCKDOWN_YAW_RATE_MAX
  }, cfg || {});
  // every random roll in the rig (hit variety, seizure tremor) comes from one seedable
  // source: createDoll(RAPIER, world, { rand: rng(3) }) makes a run repeatable.
  let RAND = typeof cfg.rand === 'function' ? cfg.rand : Math.random;
  // DOPAMINE height match: every length of this rig is scaled by ST (masses are kept,
  // so a shorter man is not a lighter-feeling one). 1 = the original 1.78 m rig.
  const ST = Math.max(STATURE_MIN, Math.min(STATURE_MAX, cfg.stature || 1));
  const SP = SPEC.map((s) => {
    const base = (cfg.hitFit && HYBRID_HIT[s.id]) ? Object.assign({}, s, HYBRID_HIT[s.id]) : s;
    return Object.assign({}, base, {
      center: base.center.map((v) => v * ST),
      box: base.box ? base.box.map((v) => v * ST) : base.box,
      r: base.r !== undefined ? base.r * ST : base.r,
      hh: base.hh !== undefined ? base.hh * ST : base.hh,
      hitOffset: base.hitOffset ? base.hitOffset.map((v) => v * ST) : undefined
    });
  });
  const JW = {};
  for (const k in JOINT) JW[k] = JOINT[k].map((v) => v * ST);
  // FAILURE 4 (upd2 handoff): the real leg lengths, read from the joint table, so the
  // 2-bone IK below is right for any stature. No hardcoded 0.42 m.
  const LEG = {
    thigh: Math.hypot(JW.hipL[0] - JW.knL[0], JW.hipL[1] - JW.knL[1], JW.hipL[2] - JW.knL[2]),
    shin: Math.hypot(JW.knL[0] - JW.anL[0], JW.knL[1] - JW.anL[1], JW.knL[2] - JW.anL[2])
  };
  if (world.integrationParameters) {
    // joint chains this long (pelvis->chest->uarm->farm->hand) need more than
    // Rapier's default 4 iterations or the far end of the chain stretches;
    // PGS iterations and a second CCD substep are the cheap half of that.
    world.integrationParameters.numSolverIterations = Math.max(4, cfg.iterations || 6);
    if (world.integrationParameters.numInternalPgsIterations !== undefined)
      world.integrationParameters.numInternalPgsIterations = Math.max(2, world.integrationParameters.numInternalPgsIterations || 1);
    if (world.integrationParameters.maxCcdSubsteps !== undefined)
      world.integrationParameters.maxCcdSubsteps = Math.max(2, world.integrationParameters.maxCcdSubsteps || 1);
  }
  const GROUP = (0x0002 << 16) | 0x0001;
  const bodies = new Map();
  const list = [];

  // one floor per world: a second doll must not stack a second floor on the same spot,
  // or every foot resolves two overlapping contacts and the stance jitters
  if (cfg.ground === true) {
    // Optional test ground, OFF by default: the host app owns its floor/environment.
    // TUNNEL FIX: limbs driven more than 5 cm into this 10 cm slab crossed its centre and were
    // pushed out the BOTTOM (measured -45 cm under the deck), then the contact dragged the body
    // like a sled. The deck itself stays as it was (a 2 m slab changed standing contact enough to
    // fail quest_physics 'backs away'); a thick backstop slab under it catches anything that
    // gets through, and finish() lifts a sunk body back out (FLOOR FIX).
    if (cfg.floorBackstop !== false) {
      const back = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, -1.1, 0));
      world.createCollider(RAPIER.ColliderDesc.cuboid(30, 1.0, 30).setFriction(1.0).setRestitution(0)
        .setCollisionGroups((0x0001 << 16) | 0xFFFF), back);
    }
    const ground = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, -0.05, 0));
    world.createCollider(RAPIER.ColliderDesc.cuboid(30, 0.05, 30)  // school spans z +-19: a 15 m half-extent left dorm/class/cafe back rows with no floor
      .setFriction(1.0).setRestitution(0.02)
      .setCollisionGroups((0x0001 << 16) | 0xFFFF), ground);
  }

  // SPAWN POSE (root fix): bodies used to spawn identity-rotated at hanging-arm
  // positions while the drives targeted the guard pose, so every spawn whipped the
  // arms up and overshot the elbows past range (measured 0.24 rad over, strain
  // building at rest, unheld elbows breaking by "luck"). Spawn in the guard pose
  // itself: forward kinematics from the pelvis, each body at its target rotation,
  // joint anchors coincident by construction.
  const spawn = new Map();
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
      RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(sp0.pos.x, sp0.pos.y, sp0.pos.z)
        .setRotation(sp0.q)
        .setLinearDamping(cfg.linearDrag)
        .setAngularDamping(cfg.angularDrag)
        .setCcdEnabled(true)
        .setCanSleep(false)
    );
    const cd = spec.box
      ? RAPIER.ColliderDesc.cuboid(spec.box[0], spec.box[1], spec.box[2])
      : RAPIER.ColliderDesc.capsule(spec.hh, spec.r);
    if (spec.hitOffset) cd.setTranslation(spec.hitOffset[0] || 0, spec.hitOffset[1] || 0, spec.hitOffset[2] || 0);
    cd.setMass(spec.mass * Math.max(0.6, Math.min(1.6, cfg.massScale || 1))).setFriction(spec.id.startsWith('foot') ? cfg.footFriction : cfg.groundFriction).setRestitution(0.0)
      .setCollisionGroups(spec.id.startsWith('foot') && !cfg.feetGround ? 0 : GROUP);
    world.createCollider(cd, rb);
    const b = {
      spec, rb, weaken: 1,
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

  // bones: rigid ball joints. They were soft springs before, and a spring chain
  // cannot hold 70 kg up: he sank into a crouch, and a grabbed limb pulled away from
  // its parent like gum. A rigid joint keeps every bone its own length and lets the
  // pose drives and the impulses do the moving.
  const bones = [];
  const linkOf = new Map();         // body id -> the bone that joins it to its parent
  for (const spec of SP) {
    if (!spec.parent) continue;
    const a = bodies.get(spec.parent), b = bodies.get(spec.id);
    const jw = JW[spec.joint];
    const self = { x: jw[0] - spec.center[0], y: jw[1] - spec.center[1], z: jw[2] - spec.center[2] };
    const pc = a.spec.center;
    const par = { x: jw[0] - pc[0], y: jw[1] - pc[1], z: jw[2] - pc[2] };
    const lim = HINGE_JOINT[spec.joint];
    const data = lim
      ? RAPIER.JointData.generic(
        { x: par.x, y: par.y, z: par.z },
        { x: self.x, y: self.y, z: self.z },
        { x: 1, y: 0, z: 0 }, ELBOW_MASK)
      : RAPIER.JointData.spherical(
        { x: par.x, y: par.y, z: par.z },
        { x: self.x, y: self.y, z: self.z }
      );
    let joint = null;
    try { joint = world.createImpulseJoint(data, a.rb, b.rb, true); } catch (e) { /* older build */ }
    // parent-child collision filter: jointed capsules overlap at the joint by
    // construction, so contacts between them can only explode the solver.
    // (Self-collision is off via collision groups today; this keeps it safe
    // if groups ever let a doll touch itself.)
    try { if (joint && joint.setContactsEnabled) joint.setContactsEnabled(false); } catch (e) { /* older build */ }
    const limit = JOINT_LIMIT[spec.joint] !== undefined ? JOINT_LIMIT[spec.joint] : 1.3;
    bones.push({ a, b, self, par, joint, limit, lim, rigid: !!lim, name: spec.joint,
      st: SWING_TWIST[spec.joint] || null });
    linkOf.set(spec.id, bones[bones.length - 1]);
  }

  // descendants per body, for subtree rotation in limit projection
  const subtreeOf = new Map();
  for (const b of list) {
    const kids = [];
    const walk = (id) => { for (const c of list) if (c.spec.parent === id) { kids.push(c); walk(c.spec.id); } };
    walk(b.spec.id);
    subtreeOf.set(b.spec.id, kids);
  }
  // ANCHOR GROUPS: cutting one bone partitions the skeleton tree into the
  // child's subtree and everything else. Translating those two groups
  // rigidly is the only closure that preserves every OTHER anchor exactly;
  // moving the two endpoint bodies alone reopened the neighbouring joints,
  // so Gauss-Seidel chased its own tail and a limp impact still showed a
  // 3 cm spine gap after 7 passes (reanchor_test).
  for (const bone of bones) {
    bone.sub = [bone.b, ...subtreeOf.get(bone.b.spec.id)];
    const inSub = new Set(bone.sub);
    bone.rest = list.filter((x) => !inSub.has(x));
    bone.mSub = bone.sub.reduce((s, x) => s + x.spec.mass, 0);
    bone.mRest = bone.rest.reduce((s, x) => s + x.spec.mass, 0);
  }

  const S = {
    t: 0, limp: 0, phase: 'stance', hits: 0, falls: 0,
    tilt: 0, comOffset: 0, headY: 1.6 * ST, lastImpulse: 0, hitT: 0,
    // POLISH reaction lock: how long he may not start an attack of his own because he is
    // still playing the reaction to the last hit. hitT is the muscle release the physics
    // needs; lockT is the readable beat, and it survives things that clear hitT.
    lockT: 0,
    snapT: 0,         // DOPAMINE: seconds the neck stays loose after a head snap
    lag: [],          // DOPAMINE: delayed impulses (the trunk follows the head a beat late)
    frozenV: null,    // DOPAMINE: velocities held through a hit-stop, given back after it
    frozenHeavy: false,  // DOPAMINE G2: the hold was a heavy hit
    frozenId: null,   // DOPAMINE G2: the part that was struck (only it snaps out faster)
    lastHitId: null,  // DOPAMINE G2: the part the last hitAt() landed on
    stepX: 0, stepZ: 0, stepTX: 0, stepTZ: 0,
    offT: 0,          // seconds of lost balance: the stance lets go and the hit carries
    balance: 1,       // 1 = feet under him. Hits spend it; when it runs out he goes down.
    downT: 0,          // seconds he must stay down (a knockout)
    riseT: 0,          // FIX getup: seconds since he started getting up
    dead: false,       // he never gets up again
    // WEIGHT: a foot that is down holds its world spot until he has to step
    plant: { L: null, R: null },
    // IMPACT: a short hold on the struck body (hitstop), and the muscle tone dip
    freeze: 0, tone: 1, toneDip: 0,
    // COLLAPSE: staged loss of muscle, knees first, head last
    collapseT: -1, collapseTo: 0.15,
    // SPAWN: seconds the body is held still after it is placed, so the muscles and the
    // foot IK do not fight a skeleton that has not settled yet
    settle: 0.28,
    // HELD: a man in your hands goes limp, so the body deforms and whips
    held: false,
    // YANKED (FAILURE 2): a standing man being pulled keeps his legs, so only a carried
    // man goes soft. vr.js sets this while you drag a man who is still on his feet.
    yanked: false,
    // FALLING (FAILURE 3): seconds into the fall, and the knee pole per leg (FAILURE 4)
    fallT: 0, fallN: 0,
    pole: { L: null, R: null },
    // FAILURE 7: how many times the old eased get-up blend ran (the test wants 0)
    blendRuns: 0, blendEmitT: 0, getupResets: 0,
    // HANDOFF E: explicit carried/lifted + grabbed flags (never inferred from phase)
    lifted: false, grabbed: false,
    sit: 0          // 0 standing .. 1 seated (eased toward ctl.sit)
  };
  // HANDOFF C: small bounded event log for get-up diagnostics (tests and HUD).
  const events = [];
  const emit = (t, extra) => {
    if (events.length > 64) events.shift();
    events.push(Object.assign({ t }, extra || {}));
  };

  // DOPAMINE hooks: dopamine.js (the behaviour layer) writes these every tick. With no
  // behaviour layer attached they are neutral and the doll acts exactly as before.
  //   motor[id]   multiplies that body's muscle (a dazed brain does not reach a limb)
  //   limpMotor   muscle per body while 'limp' (arms bracing a fall, writhing, crawling)
  //   stance      multiplies the stance support (legs that will not do what he asks)
  //   foot.L/R    world {x,z,lift} where each foot is placed (real steps, not a slide)
  //   riseHold    seconds before the get-up is eased through (longer when dazed)
  const ctl = { motor: {}, limit: {}, free: {}, dangle: null, handTarget: null, limpMotor: null, stance: 1, foot: { L: null, R: null }, riseHold: 1.8, guard: 1, sit: 0,
    // RESIDUAL POLICY: small per-body target corrections (radians about the body's local X).
    // An optional residual function (setResidual) fills this on top of the game's own brain
    // targets. Empty = no correction, the doll behaves exactly as without a trainer.
    residual: {} };
  let residualFn = null;
  function setResidual(fn) { residualFn = fn || null; ctl.residual = {}; }

  const tmp = { x: 0, y: 0, z: 0 };
  const _up = { x: 0, y: 1, z: 0 };

  function upOf(b) { return axisOf(b.rb.rotation(), tmp); }

  // Pose control: bend each body's angular velocity toward the pose instead of
  // adding a torque. A torque on a small segment is unstable at 120 Hz; a velocity
  // target is stable for any gain, and a weakened body keeps its momentum.
  // Root harness: the stance point holds the pelvis up, like a fighting game root.
  // It is a spring, not a weld, so a punch still moves the body; when the tilt passes
  // the fall threshold the harness releases and the body is a free ragdoll.
  const ROOT = { x: 0, y: 0.95 * ST, z: 0 };
  // where his stance lives in the world: the feet and the root follow this, so he can
  // stand in front of a headset that is not at the world origin
  const pose = { x: 0, z: 0, yaw: 0, y: 0 };   // y: the floor he stands on
  let yawQ = { x: 0, y: 0, z: 0, w: 1 };
  // POLISH root rail: the root (pose) is what the mesh stands on and what the leg IK aims
  // at. When a step landed, or he stepped in to punch, one call could move it 0.7 m, and
  // the whole man snapped across the floor while his feet stayed put: that is what the
  // owner sees as "he flies around". No caller may move the root more than ROOT_STEP in
  // one call. Placing and resetting him pass force, because those are real teleports.
  // 0.02 m per call is 1.8 m/s at a 90 Hz step: faster than he ever walks, and a man who
  // is being dragged is moved by the physics and only followed by the root.
  const ROOT_STEP = 0.12;
  function setPose(x, z, yaw, floorY, railed) {
    if (railed) {
      const dx = x - pose.x, dz = z - pose.z;
      const d = Math.hypot(dx, dz);
      if (d > ROOT_STEP) { const k = ROOT_STEP / d; x = pose.x + dx * k; z = pose.z + dz * k; }
    }
    pose.x = x; pose.z = z; pose.yaw = yaw || 0;
    if (floorY !== undefined && floorY !== null) pose.y = floorY;
    ROOT.x = x; ROOT.z = z; ROOT.y = 0.95 * ST + pose.y;
    // the pose targets must turn with him, or his muscles slowly face world -Z again
    const h = pose.yaw / 2;
    yawQ = { x: 0, y: Math.sin(h), z: 0, w: Math.cos(h) };
    for (const b of list) {
      b.baseQ = qMul(yawQ, b.qT0);
      b.relaxQ = qMul(yawQ, b.qRelax0 || b.qT0);
      b.qT = b.baseQ;
    }
  }

  // ------------------------------------------------------------------ reactions
  // A small behaviour layer on top of the physics: sense the hit region, choose a
  // protective or balance response, pose the arms, and let the physics carry it.
  // Timings follow public descriptions of Euphoria-style reactions in Rockstar games (flinch 0.3 s,
  // brace 0.45 s, cover held while the threat lasts, stagger steps 0.3-1.5 s).
  const R = {
    kind: 'none', t: 0, dur: 0, side: 1, dir: { x: 0, y: 0, z: 0 },
    local: { x: 0, z: 0 }, load: 0, lever: 1,
    pain: 0, fatigue: 0, dmg: { head: 0, chest: 0, arms: 0, legs: 0 }
  };

  function localToWorld(lx, ly, lz, out) {
    const c = Math.cos(pose.yaw), s = Math.sin(pose.yaw);
    lx *= ST; ly *= ST; lz *= ST;     // DOPAMINE: arm poses follow the rig's height
    out.x = pose.x + lx * c + lz * s;
    out.y = ly + pose.y;
    out.z = pose.z - lx * s + lz * c;
    return out;
  }
  const _lw = { x: 0, y: 0, z: 0 };

  // pull a body toward a pose point: strong, short, and only while a reaction runs
  // ARM POSE FIX (owner: "their arms stiffen above their heads randomly"). The poses were
  // heights over the FLOOR, so the moment his chest dropped in a fall the hand target at
  // 1.32 m was 35 cm over his own head, and the arms stood there. They are offsets from
  // the chest now, in the chest's own frame, so a low body has low hands.
  // Measured with test/probe_arms.mjs: 6.4 s with a hand over the head after one shove
  // before the fix.
  // It is also a velocity pull now, not a position weld: the old code moved the limb and
  // set its speed to zero in the same step, so the arm went to the pose and stopped dead.
  // A capped steer keeps the momentum and the follow-through.
  const POSE_V = 2.6;                       // m/s the fastest a pose may pull a limb
  function poseBodyTo(id, lx, ly, lz, k) {
    const b = bodies.get(id), chest = bodies.get('chest');
    if (!b || !chest) return;
    const cp = chest.rb.translation(), cq = chest.rb.rotation();
    const o = rotVec(cq, { x: lx * ST, y: ly * ST, z: lz * ST });
    _lw.x = cp.x + o.x; _lw.y = cp.y + o.y; _lw.z = cp.z + o.z;
    // rail: no pose puts a hand above his head
    const hy = bodies.get('head').rb.translation().y;
    if (_lw.y > hy - 0.03) _lw.y = hy - 0.03;
    const p = b.rb.translation(), v = b.rb.linvel();
    const dx = _lw.x - p.x, dy = _lw.y - p.y, dz = _lw.z - p.z;
    const d = Math.hypot(dx, dy, dz);
    if (d < 1e-5) return;
    // a man going down reaches at about 1.3 m/s, not at the 2.6 a guard closes with: a fast
    // catch whips the body about the planted legs and kicks the knees out (falling_test)
    // fall post: a hand going to the floor to catch his weight is faster than a guard close
    const pv = S.phase === 'falling'
      ? (/^(hand|farm)/.test(id) ? 3.4 : 2.2)
      : POSE_V;
    const want = Math.min(pv, d * 12) / d;
    const bl = Math.min(1, k * 2.2);
    b.rb.setLinvel({
      x: v.x + (dx * want - v.x) * bl,
      y: v.y + (dy * want - v.y) * bl,
      z: v.z + (dz * want - v.z) * bl
    }, true);
  }

  // arm poses as offsets from the chest centre (chest sits at 1.27 m on the rig)
  const POSE = {
    cover: {  // hands to the face, elbows in
      hand: [0.14, 0.25, -0.20], farm: [0.17, 0.01, -0.13], uarm: [0.19, -0.17, -0.03]
    },
    gut: {    // clutching ribs/belly with one hand (ctl.clutch)
      hand: [0.09, -0.21, -0.17], farm: [0.13, -0.08, -0.10], uarm: [0.18, -0.03, -0.02]
    },
    hunker: { // body shot: elbows tucked to ribs, hands UP in front of chest/face
      hand: [0.15, 0.12, -0.27], farm: [0.18, -0.08, -0.16], uarm: [0.20, -0.14, -0.04]
    },
    out: {    // arms out for balance
      hand: [0.52, 0.05, -0.08], farm: [0.36, 0.02, -0.04], uarm: [0.25, 0.03, 0.0]
    },
    brace: {  // hands down and forward to post on the floor in a fall
      hand: [0.30, -0.62, -0.30], farm: [0.26, -0.40, -0.18], uarm: [0.21, -0.16, -0.06]
    },
    braceBack: {  // hands down and back to post behind the hips when he sits down or drops back
      hand: [0.30, -0.60, 0.34], farm: [0.26, -0.40, 0.24], uarm: [0.21, -0.16, 0.10]
    },
    eye: {    // one hand up to the hurt eye, the other stays home
      hand: [0.09, 0.30, -0.15], farm: [0.14, 0.08, -0.12], uarm: [0.17, -0.06, -0.02]
    },
    phone: {  // phone in hand at chest height, elbow tucked, head-down texting
      hand: [0.10, -0.02, -0.30], farm: [0.17, -0.24, -0.16], uarm: [0.20, -0.20, -0.02]
    },
    film: {   // crowd filming a fight: phone up at face height, arm extended
      hand: [0.12, 0.22, -0.42], farm: [0.16, 0.02, -0.28], uarm: [0.19, -0.10, -0.08]
    },
    eat: {    // food to the mouth: hand at chin height, elbow tucked down
      hand: [0.07, 0.27, -0.17], farm: [0.16, 0.02, -0.14], uarm: [0.20, -0.18, -0.02]
    },
    tray: {   // food resting low over the tray between bites
      hand: [0.12, -0.18, -0.32], farm: [0.17, -0.28, -0.18], uarm: [0.20, -0.20, -0.02]
    },
    bump: {   // fist extended forward to meet yours, elbow soft
      hand: [0.10, 0.02, -0.52], farm: [0.14, -0.06, -0.34], uarm: [0.19, -0.10, -0.08]
    },
    hug: {    // arms open wide, ready to wrap
      hand: [0.55, 0.10, -0.28], farm: [0.40, 0.04, -0.16], uarm: [0.26, -0.02, -0.04]
    },
    hugclose: { // arms wrapped in
      hand: [0.16, 0.06, -0.42], farm: [0.30, 0.0, -0.30], uarm: [0.24, -0.04, -0.06]
    },
    reject: { // palm out, step-back energy: one hand up, stop
      hand: [0.14, 0.18, -0.42], farm: [0.17, -0.02, -0.26], uarm: [0.20, -0.14, -0.04]
    }
  };

  // pose one arm only: a man with a hurt eye guards it with that hand
  function poseArm(side, kind, w, dt) {
    const p = POSE[kind];
    if (!p) return;
    const k = Math.min(1, dt * 14) * w;
    const key = side > 0 ? 'L' : 'R';
    // FAILURE 9: the fight style keeps the guard alive: the lead hand pumps, the rear hand
    // sags when he is tired, and the guard height rises when he is hurt. Small offsets.
    const sh = kind === 'guard' ? ctl.styleHands : null;
    let dy = 0;
    if (sh) {
      dy = (key === 'L' ? (sh.lead || 0) : -(sh.rearDrop || 0)) +
        ((sh.guardH == null ? 1 : sh.guardH) - 1) * 0.12;
    }
    poseBodyTo('hand' + key, p.hand[0] * side, p.hand[1] + dy, p.hand[2], k);
    poseBodyTo('farm' + key, p.farm[0] * side, p.farm[1] + dy * 0.6, p.farm[2], k * 0.9);
    poseBodyTo('uarm' + key, p.uarm[0] * side, p.uarm[1], p.uarm[2], k * 0.75);
  }

  function poseArms(kind, w, dt) {
    // one arm always lags a little, the way a real guard closes
    poseArm(1, kind, w, dt);
    poseArm(-1, kind, w * 0.72, dt);
  }

  // Procedural balance arms for any hit: the pushed side opens wider, the other
  // arm counters, and the hands rise only as much as pain/load asks. Targets are
  // continuous offsets from the chest, driven by the live load and balance, so no
  // two hits share a stored pose and nothing plays back as a clip.
  function poseHitArms(dt) {
    if (S.phase === 'limp' || S.phase === 'recover') return;
    const load = Math.max(0, Math.min(1.6, R.load || 0));
    const loss = Math.max(0, Math.min(1.2, 1 - (S.balance == null ? 1 : S.balance) + (S.tilt || 0) * 0.5));
    const lat = R.local ? R.local.x : 0;
    const painK = Math.max(0, Math.min(1, (R.pain || 0) * 0.55 + load * 0.45));
    const spread = Math.max(0.24, Math.min(0.55, 0.25 + 0.22 * load + 0.24 * loss));
    const lift = Math.max(0, Math.min(1, 0.25 * loss + 0.55 * painK));
    const w = Math.min(1, dt * 14);
    for (const side of [1, -1]) {
      const key = side > 0 ? 'L' : 'R';
      const pushed = Math.max(0, lat * side);
      const flare = Math.min(0.60, spread + 0.07 * pushed * load);
      const guard = painK * (0.55 + 0.35 * pushed);
      const hx = side * flare * (1 - 0.30 * guard);
      const hy = 0.03 + 0.10 * lift + 0.11 * guard;
      const hz = -0.08 - 0.16 * guard;
      poseBodyTo('hand' + key, hx, hy, hz, w * (0.55 + 0.45 * load));
      poseBodyTo('farm' + key, hx * 0.70, hy * 0.55, hz * 0.55, w * 0.9);
      poseBodyTo('uarm' + key, side * (0.20 + 0.06 * loss), -0.01 + 0.04 * lift, -0.01 - 0.04 * guard, w * 0.75);
    }
  }

  // Hit reaction: one continuous physical scale for every body part. The blow's
  // direction and angle, its force, and his current balance/fatigue/pain/damage
  // decide how much tone, step and stance he loses. Direction is expressed in his
  // local frame so the step follows the actual push (diagonal, side, front, back).
  function react(partId, dirIn, jIn) {
    const d = V.norm(dirIn || { x: 0, y: 1, z: 0 });
    const j = Math.max(0, Math.min(120, jIn || 0));
    if (j <= 0) return 'none';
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
    // record local damage for state/HUD, but the response below reads the whole body
    const area = partId === 'head' ? 'head'
      : (partId === 'chest' || partId === 'pelvis') ? 'chest'
        : /^(uarm|farm|hand)/.test(partId) ? 'arms' : 'legs';
    R.dmg[area] = Math.min(1, R.dmg[area] + j / 220);
    const dmgMax = Math.max(R.dmg.head, R.dmg.chest, R.dmg.arms, R.dmg.legs);
    const E = brain && brain.E;
    const conc = Math.min(1, (E && E.daze ? E.daze : 0) * 0.7 + R.pain * 0.2);
    const feet = E && E.legL != null ? Math.min(E.legL || 0, E.legR == null ? 1 : E.legR) : 1;
    const ld = hitLoad({
      j, fatigue: R.fatigue, pain: R.pain, conc, dmg: dmgMax,
      balance: S.balance, feet, lateral, vertical: d.y, lever,
      horizontal: Math.hypot(d.x, d.z)
    });
    R.local.x = L.x / hl; R.local.z = L.z / hl;
    R.load = ld.load; R.lever = ld.lever; R.sev = ld.load * 100;
    if (S.phase === 'limp' || S.phase === 'recover') return R.kind;
    S.toneDip = Math.max(S.toneDip, ld.toneDip);
    // kind is only a readable label for HUD/sound: the same force/state picks it
    R.kind = ld.stagger > 0.55 ? 'stagger' : 'flinch';
    R.t = 0;
    R.dur = (0.30 + 0.55 * Math.min(1, ld.stagger)) * (0.85 + R.var * 0.3);
    // step WITH the push in his own frame; angled hits step diagonally
    S.stepTX = Math.max(-0.32, Math.min(0.32, R.local.x * ld.stepReach * (0.85 + R.var * 0.3)));
    S.stepTZ = Math.max(-0.32, Math.min(0.32, R.local.z * ld.stepReach * (0.85 + R.var * 0.3)));
    // local tissue yields in proportion to load and current toughness
    if (hb) hb.weaken = Math.min(hb.weaken, Math.max(0.10, 0.55 - 0.28 * Math.min(1.6, ld.load)));
    for (const id of ['uarmL', 'uarmR', 'farmL', 'farmR', 'handL', 'handR']) {
      const arm = bodies.get(id);
      if (arm) arm.weaken = Math.min(arm.weaken, Math.max(0.18, 0.55 - 0.22 * Math.min(1.6, ld.load)));
    }
    return R.kind;
  }

  // a thrown object is coming: hands up and turn away, before it lands
  function brace(dirIn) {
    if (S.phase === 'limp') return 'none';
    const d = V.norm(dirIn || { x: 0, y: 0, z: -1 });
    R.dir = d;
    R.kind = 'brace';
    R.t = 0;
    R.dur = 0.6;
    return 'brace';
  }

  // rocked: keep the hands high for a moment
  function cover() {
    if (S.phase === 'limp') return 'none';
    R.kind = 'cover';
    R.t = 0;
    R.dur = 0.9;
    return 'cover';
  }

  // BTN POST: aim one whole arm at a world point on the floor. All three arm bones get
  // the SAME direction target, so the arm stays straight and the elbow hinge stays in its
  // range (two independent direction targets made the elbow joint stall the arm). The
  // drives then carry the arm to the target instead of the guard pose springing it back.
  function aimArmAt(side, t) {
    const key = side > 0 ? 'L' : 'R';
    const ch = bodies.get('chest');
    if (!ch || !t) return;
    const cp = ch.rb.translation(), cq = ch.rb.rotation();
    const off = rotVec(cq, { x: (side > 0 ? 0.19 : -0.19) * ST, y: 0.17 * ST, z: 0 });
    let dx = t.x - (cp.x + off.x), dy = t.y - (cp.y + off.y), dz = t.z - (cp.z + off.z);
    const d = Math.hypot(dx, dy, dz) || 1e-4;
    dx /= d; dy /= d; dz /= d;
    const cy = Math.cos(pose.yaw), syw = Math.sin(pose.yaw);
    const lx = dx * cy - dz * syw, lz = dx * syw + dz * cy;
    const q = qMul(yawQ, quatDownTo(lx, dy, lz));
    for (const pre of ['uarm', 'farm', 'hand']) {
      const b = bodies.get(pre + key);
      if (b) b.qT = q;
    }
  }

  function reactionStep(dt) {
    if (R.kind !== 'none') {
      R.t += dt;
      if (R.t >= R.dur) R.kind = 'none';
    }
    R.fatigue = Math.max(0, R.fatigue - dt * 0.02);
    R.pain = Math.max(0, R.pain - dt * 0.1);
    // the tone dip comes back over about a third of a second
    S.toneDip = Math.max(0, S.toneDip - dt * 2.8);
    S.tone = 1 - 0.4 * S.toneDip;
    // the drives read qT; the stance targets are rewritten every step so a finished
    // reaction hands the limbs back to the muscles, not to a stale pose
    const gd = Math.max(0, Math.min(1, ctl.guard == null ? 1 : ctl.guard));
    for (const b of list) b.qT = (b.relaxQ && gd < 0.999) ? qSlerp(b.relaxQ, b.baseQ, gd) : b.baseQ;
    // BTN POST: the brain asks the hands to post on the floor (world points). Point the
    // arm bones at those targets while he still stands, falls, or is down; this outranks
    // the guard, phone and hit-arm poses so the hand reaches the floor before the torso.
    const postT = ctl.handTarget;
    if (postT && (S.phase === 'stance' || S.phase === 'falling' || S.phase === 'limp')) {
      let aimed = false;
      for (const side of [1, -1]) {
        const t = postT[side > 0 ? 'L' : 'R'];
        if (t) { aimArmAt(side, t); aimed = true; }
      }
      if (aimed) return;
    }
    // FAILURE 3 (catchFall): in the fall the arms come out to catch him. This used to be
    // skipped, so the arms hung dead beside a body that was going over.
    if (S.phase === 'falling') {
      if (R.kind !== 'fallcatch') { R.kind = 'fallcatch'; R.t = 0; R.dur = 0.9; }
      // BTN POST: backward and butt-first falls put the hands BEHIND the hips;
      // forward and sideways falls keep the hands in front (dopamine sets ctl.braceBack)
      poseArms((brain && brain.E && brain.E.braceBack) ? 'braceBack' : 'brace', 1, dt);
      return;
    }
    if (S.phase === 'limp' || S.phase === 'recover') return;
    // trunk yield: the chest/head bend along the impact axis while foldT runs,
    // easing out - he stays bent with the hit instead of springing straight back
    if (S.foldT > 0) {
      S.foldT = Math.max(0, S.foldT - dt);
      // a man whose balance is nearly gone cannot keep doubling over; his trunk
      // goes with the fall instead of folding further forward
      const balFold = Math.max(0.15, Math.min(1, (S.balance == null ? 1 : S.balance) / 0.45));
      const amt = Math.min(1, S.foldT / 0.45) * 0.85 * balFold;
      const fa = S.foldAxis || { x: 1, y: 0, z: 0 };
      for (const id of ['chest', 'head']) {
        const b = bodies.get(id);
        if (b) b.qT = qMul(quatFromAxisAngle(fa, amt * (id === 'head' ? 0.55 : 1)), b.qT);
      }
    }
    // clutching a hurt side (liver/ribs): that hand pinned to the ribs,
    // guard gone on that side - the head is open (body.js clutch)
    if (ctl.clutch && S.phase === 'stance') {
      poseArm(ctl.clutch === 'L' ? 1 : -1, 'gut', 1, dt);
      if (R.kind === 'none') return;
    }
    // running arm swing (prefect pursuit / fast walk): anti-phase canned
    // swing layered on the physics arms, amplitude from ctl.runAmp
    if (ctl.runAmp > 0.05 && R.kind === 'none' && S.phase === 'stance') {
      ctl.runPhase = (ctl.runPhase || 0) + dt * (7 + ctl.runAmp * 5);
      for (const side of [1, -1]) {
        const key = side > 0 ? 'L' : 'R';
        const sw = Math.sin(ctl.runPhase + (side > 0 ? 0 : Math.PI)) * 0.30 * ctl.runAmp;
        poseBodyTo('hand' + key, 0.20 * side, -0.18 + Math.abs(sw) * 0.25, -0.10 - sw, Math.min(1, dt * 16));
        poseBodyTo('farm' + key, 0.22 * side, -0.34, -0.04 - sw * 0.6, Math.min(1, dt * 14));
      }
      return;
    }
    // natural walking arm swing (Boneworks/BONELAB procedural gait): arms
    // counter-swing against the legs. A relaxed arm hangs ~0.42 m below the
    // chest centre; add a small fore/aft arc and keep it off for guard
    // (fight) and reactions.
    const we = brain && brain.E;
    if (we && (we.walkAmt || 0) > 0.05 && (ctl.guard || 0) < 0.4 && R.kind === 'none' &&
        S.phase === 'stance' && !S.held && !S.grabbed && !S.lifted && !S.yanked &&
        !ctl.clutch) {
      const s0 = Math.sin(we.gaitPhase || 0);
      const amp = Math.min(1, we.walkAmt) * (0.55 + 0.30 * Math.min(1, (we.poseSpeed || 0) / 1.2));
      for (const side of [1, -1]) {
        const key = side > 0 ? 'L' : 'R';
        const sw = (side > 0 ? -s0 : s0) * amp;   // opposite arm to the leading leg
        const k = Math.min(1, dt * 11);
        // elbows stay a little bent (-0.36) so the hand arc fits the arm
        // length; a full straight arm could not move fore/aft at all.
        poseBodyTo('hand' + key, 0.20 * side, -0.325 + 0.035 * Math.abs(sw), -0.01 - sw * 0.185, k);
        poseBodyTo('farm' + key, 0.195 * side, -0.235, -0.01 - sw * 0.09, k * 0.9);
        poseBodyTo('uarm' + key, 0.195 * side, -0.01, -sw * 0.045, k * 0.8);
      }
      return;
    }
    if (R.kind === 'cover' || R.kind === 'brace') poseArms('cover', 1, dt);
    else if (R.kind === 'eyeguard') poseArm(R.side || 1, 'eye', 1, dt);
    else if (R.kind !== 'none') poseHitArms(dt);
  }
  // The stance: the core chain (pelvis, spine, head, legs, feet) is servoed toward the
  // standing pose in velocity space. This is the active-ragdoll layer: the pose gives
  // intent and the physics answers a punch. A hit drops the servo strength for a
  // moment and lets the impulse through, then it takes him back.
  const STANCE = ['pelvis', 'chest', 'head', 'thighL', 'shinL', 'footL', 'thighR', 'shinR', 'footR'];
  // FAILURE 4 (upd2 handoff): the legs are no longer pulled to world points one body at
  // a time. The hip and knee are moved through their joints by the leg IK below, so only
  // the trunk and the feet keep position help.
  const STANCE_POS = ['pelvis', 'chest', 'head', 'footL', 'footR'];
  // Get-up stage for pose drives. dopamine.js owns the stage when a brain is
  // attached; a brainless doll (app/fp, headless tests) derives it from hip
  // height so he still goes hands-and-knees -> plant -> rise instead of
  // levitating to guard with no hands down.
  function getupStageId() {
    if (S.phase !== 'recover') return null;
    const st = brain && brain.E && brain.E.getupStage ? brain.E.getupStage.id : null;
    if (st) return st;
    const pelY = bodies.get('pelvis').rb.translation().y - pose.y;
    return pelY < 0.42 * ST ? 'all4' : pelY < 0.50 * ST ? 'plant' : 'rise';   // below stage targets/equilibrium, else it never advances
  }
  // forward offset (m, + = his front) a foot target takes in each stage:
  // all4/roll both feet trail behind the hips so the shins kneel on the
  // floor; plant puts the right foot flat in front (right hand on that
  // knee, left hand down) and trails the left knee; rise feet under hips.
  function getupFootFwd(stage, side) {
    if (stage === 'roll' || stage === 'all4') return -0.25;
    if (stage === 'plant') return side === 'R' ? 0.32 : -0.18;
    return 0;
  }

  // FAILURE 1 (upd2 handoff): pose is the AI's wish for where he stands, so a shove used
  // to be dragged back by the root servo. When an outside force (a hit, your hands, or a
  // capture point outside his feet) has moved the body, the spot he defends follows the
  // body instead. The feet then re-plant under him.
  function reanchorPose(dt) {
    const pel = bodies.get('pelvis').rb.translation();
    const dx = pel.x - pose.x, dz = pel.z - pose.z;
    const off = Math.hypot(dx, dz);
    if (off < (S.grabbed ? 0.004 : 0.03)) return;
    const e = brain && brain.E;
    const cpErr = e && e.cpErr ? e.cpErr : 0;
    // HANDOFF F: follow the body continuously whenever anything disturbs him or holds
    // him, so a slow drag or a release never springs back to the old spot.
    const external = S.hitT > 0 || S.held || S.lifted || S.grabbed || S.yanked || cpErr > 0.04 || (e && e.disturbedT > 0);
    if (!external) return;
    // RUNOUT: while the capture point is far outside his feet, balance
    // stepping owns recovery. Chasing the pelvis with the pose here
    // reads to the brain as commanded travel (poseSpeed), so the second
    // recovery step was classified 'walk' and the run-out stopped.
    // Pose re-anchors once he is back over his feet.
    if (cpErr > 0.10 && S.balance > 0.9 && !(e && e.walking) && S.hitT <= 0 && !(e && e.disturbedT > 0) && !S.held && !S.grabbed && !S.yanked) return;
    if (S.phase === 'limp' || S.phase === 'falling' || S.phase === 'recover') return;
    const k = Math.min(1, dt * ((S.held || S.grabbed) ? 10 : (S.hitT > 0 && (S.lastLoad || 0) > 0.20) ? 12 : off > 0.25 ? 6 : (e && e.disturbedT > 0) ? 5 : 3));
    // yaw stays as it is while dragged standing; a carried/thrown body turns the root
    // with it (HANDOFF G pivot), so the torso drives do not fight the throw's yaw.
    let pyaw = pose.yaw;
    if (S.pivotYaw) {
      const pelB = bodies.get('pelvis'), q = pelB && pelB.rb.rotation();
      if (q) {
        const yaw = Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.y * q.y + q.x * q.x));
        if (isFinite(yaw)) pyaw = yaw;
      }
    }
    setPose(pose.x + dx * k, pose.z + dz * k, pyaw, undefined, true);
  }

  // FAILURE 4 (upd2 handoff): rotate (0,-1,0) onto a unit direction. The thigh and shin
  // hang down at rest, so a direction is all their target needs.
  const _qa = { x: 0, y: 0, z: 0, w: 1 };
  function quatDownTo(dx, dy, dz) {
    const l = Math.hypot(dx, dy, dz) || 1;
    const nx = dx / l, ny = dy / l, nz = dz / l;
    if (1 - ny < 1e-6) { _qa.x = 1; _qa.y = 0; _qa.z = 0; _qa.w = 0; return _qa; }
    const cx = -nz, cy = 0, cz = nx, w = 1 - ny;
    const n = Math.hypot(cx, cy, cz, w) || 1;
    _qa.x = cx / n; _qa.y = cy / n; _qa.z = cz / n; _qa.w = w / n;
    return _qa;
  }

  // FAILURE 4: two bones, one knee. From the hip joint and the foot he is standing on,
  // the law of cosines gives the knee, and the knee is always bent toward his front (the
  // pole that is left of the leg axis is removed). The thigh and shin are driven to those
  // directions, so the joint — not three separate servos — decides where the leg goes.
  function legIK(side) {
    const th = bodies.get('thigh' + side), sh = bodies.get('shin' + side);
    const foot = bodies.get('foot' + side), pel = bodies.get('pelvis');
    if (!th || !sh || !foot || !pel) return null;
    const link = linkOf.get('thigh' + side);
    const pp = pel.rb.translation(), pq = pel.rb.rotation();
    const ho = link ? rotVec(pq, link.par) : rotVec(pq, { x: 0, y: -0.03 * ST, z: 0 });
    const hip = { x: pp.x + ho.x, y: pp.y + ho.y, z: pp.z + ho.z };
    // a foot the balance layer has placed goes there; otherwise the foot is where it is
    const f = gaitFootTarget(side);   // swing target leads the torso (see gaitFootTarget)
    // FAILURE 3: a falling man keeps stepping, so the placed foot counts in the fall too
    const grounded = S.phase === 'stance' || S.phase === 'falling';
    const carriedNow = S.held || S.lifted;
    let fp;
    if (carriedNow) {
      // HANDOFF E: a lifted/carried man's legs bend and trail below/behind his hips;
      // they are not pinned to the floor (that held him down while you pulled up).
      const c0 = Math.cos(pose.yaw), s0 = Math.sin(pose.yaw);
      const lx = (side === 'L' ? 0.12 : -0.12) * ST;
      const p0 = foot.rb.translation();
      fp = { x: hip.x + lx * c0 - 0.08 * ST * s0, y: Math.min(p0.y, hip.y - 0.55 * ST), z: hip.z - lx * s0 - 0.08 * ST * c0 };
    }
    else if (f && grounded) fp = { x: f.x, y: pose.y + 0.044 * ST + (f.lift || 0), z: f.z };
    else if (S.phase === 'recover') {
      // FAILURE 7 fix (owner: "he flies around and does weird tricks"): during the get-up the
      // legs used to aim at wherever the foot happened to be, and with the hips climbing
      // the foot was dragged up to 1.32 m above the floor while his hips were at 0.6 m: the
      // leg flew over his body on every get-up. A get-up is the hips rising over feet that
      // are ON THE FLOOR, so the target is the floor under his hips, not the free foot.
      const c = Math.cos(pose.yaw), sn = Math.sin(pose.yaw);
      const lx = (side === 'L' ? 0.14 : -0.14) * ST;
      const pc0 = pel.rb.translation();
      // stage foot placement (kneeling shins in all4, front foot in plant),
      // not both feet flat under the hips in a squat
      const fwd = getupFootFwd(getupStageId(), side) * ST;
      fp = { x: pc0.x + lx * c - fwd * sn, y: pose.y + 0.045, z: pc0.z - lx * sn - fwd * c };
    } else fp = { ...foot.rb.translation() };
    // OWNER: the leg IK was aiming the thigh and shin at the foot BODY CENTRE, but the
    // bone chain ends at the ANKLE, which sits 2.6 cm higher and 5 cm behind that centre.
    // So the target was always ~3 cm further away than the leg can reach: the joint had to
    // stretch, and the only way it could was to walk the foot forward (feet 35 cm in front
    // of the hips, "legs snap forward"). Aim at the ankle joint itself.
    const footLink = linkOf.get('foot' + side);
    if (footLink) {
      // GAIT: the ankle offset must follow the foot pitch the brain asked
      // for (toe-off / heel strike roll). Aiming the shin at the FLAT-foot
      // ankle while the foot body is pitched put the two servos ~5 cm apart
      // and the solver resolved it by flipping the foot toe-down.
      const fq = (f && f.roll && f.walk)
        ? qMul(foot.baseQ || foot.rb.rotation(), quatFromAxisAngle({ x: 1, y: 0, z: 0 }, f.roll))
        : (foot.baseQ || foot.rb.rotation());
      const fa = rotVec(fq, footLink.self);
      fp = { x: fp.x + fa.x, y: fp.y + fa.y, z: fp.z + fa.z };
    }
    // a leg is never aimed at a point above its own hip: that aim is what whips a foot up
    // over his head. 10 cm of clearance is all a bent leg ever needs.
    if (fp.y > hip.y - 0.10) fp.y = hip.y - 0.10;
    // FAILURE 4: a foot target far out to the side makes the knee fold sideways (valgus),
    // which is the one thing a knee must not do. Pull an extreme lateral target back in
    // toward the hip; a normal step (under 0.35 m out) is untouched.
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
    // HANDOFF C: during recover keep a small knee bend (never lock/hyperextend);
    // legIK alone owns the thigh and shin throughout the get-up.
    if (S.phase === 'recover') dc = Math.min(dc, L1 + L2 - 0.02 * ST);
    if (carriedNow) dc = Math.min(dc, L1 + L2 - 0.22 * ST);   // knees fold while carried
    // SOFT KNEE: a standing leg is never locked straight. 5 mm of shortening is about 11
    // deg of knee flex, and it keeps the fold direction well defined. At full extension the
    // knee pole flips in one frame and the knee reads as bent BACKWARDS (trace_knee: 30 deg
    // for a single frame, three times in one reaction). That twitch is the wonk.
    if (S.phase === 'stance') {
      // EXTENSOR: aiming the IK at exactly the current hip-ankle distance
      // (dc = d) gives the leg no reason to straighten, so the pelvis sagged
      // 3 cm into a crouch at rest (pelvis 0.914, shin centre ahead of the
      // foot centre: toes read as pointing backwards, mechanics_test).
      // A planted stance leg aims a little LONGER than the gap it spans:
      // the knee-extensor drive that holds a standing man up and puts the
      // shin back over the ankle, with 13 mm of soft-knee shortening kept
      // so the knee can still buckle instead of bracing straight. Swing
      // leg folds freely; extension eases off into a kneel/sit (the
      // body-shot hunker still dips) and a carried man gets none.
      const planted = !(f && f.swing) && !S.held;
      const ext = planted
        ? 0.02 * ST * Math.max(0, 1 - 0.5 * (S.kneel || 0)) * Math.max(0, 1 - S.sit)
        : 0;
      dc = Math.min(Math.max(dc, d + ext), L1 + L2 - 0.013 * ST);
    }
    // FAILURE 3: in the fall the knees fold under him (about 40-70 degrees) instead of
    // hanging straight. Shortening the target leg is what bends them, and the pole keeps
    // the fold forward.
    if (S.phase === 'falling') {
      // the fold grows with height off the floor: in the air the knees are cocked under
      // him, and at touchdown the legs are straighter again, so he lands instead of
      // spiking a folded leg into the deck (that cost 4 cm of ankle gap)
      const height = Math.max(0, Math.min(1, (pel.rb.translation().y - pose.y - 0.35) / 0.45));
      // modest fold, asymmetric: one knee takes the fall, the other braces.
      // The old symmetric 20-37 cm shortening hinged both hips butt-up
      // (downward-dog) while the root held the torso up.
      let fold = 0.06 + 0.07 * height;
      if (S.balance < 0.3 && S.downT <= 0) fold += side === 'L' ? 0.09 : 0.02;
      dc = Math.min(dc, L1 + L2 - fold);
    }
    const ux = dx / d, uy = dy / d, uz = dz / d;
    // angle at the hip between hip->foot and the thigh
    const ca = (L1 * L1 + dc * dc - L2 * L2) / (2 * L1 * dc);
    const a = Math.acos(Math.max(-1, Math.min(1, ca)));
    // the knee bends toward his front: the way his PELVIS faces, minus the part of it along
    // the leg. The pelvis, not the world yaw: in a fall the pelvis tips, and a world-forward
    // pole left the folded knee 16 deg off its plane for the whole fall (trace_kneefall).
    // Standing, the two are the same vector, so this changes nothing on his feet.
    // On his feet the knee fold must stay in his body's forward plane. A small
    // pelvis roll (uneven rest pose, asymmetric muscle pull) tilted the pelvis
    // forward vector and bent a swinging knee 11 deg sideways, kicking the foot
    // 20 cm out and pulling the hips the other way. Use the upright yaw only in
    // stance; falls and get-up still follow the real pelvis.
    const swingStep = !!(ctl.foot && ((ctl.foot.L && ctl.foot.L.swing) || (ctl.foot.R && ctl.foot.R.swing)));
    const stumblePole = S.phase === 'stance' && swingStep;
    // get-up: a stable forward pole in the get-up facing, never the tumbling pelvis:
    // a pelvis pole that points up swings the folded leg up over his head.
    const fv = (stumblePole || S.phase === 'recover')
      ? rotVec(yawQ, { x: 0, y: 0, z: -1 })
      : rotVec(pq, { x: 0, y: 0, z: -1 });
    const fx = fv.x, fy = fv.y, fz = fv.z;
    const pd = fx * ux + fy * uy + fz * uz;
    let px = fx - ux * pd, py = fy - uy * pd, pz = fz - uz * pd;
    let pl = Math.hypot(px, py, pz);
    // FAILURE 4: when the leg lies along his facing the pole collapses, and the old
    // fallback (straight to +Z) aimed the knee the wrong way. Reuse the last good pole
    // for that leg instead, and only start from a legal one.
    const pole = S.pole[side] || { x: 0, y: 0, z: -1 };
    if (pl < 0.12) { px = pole.x; py = pole.y; pz = pole.z; pl = Math.hypot(px, py, pz) || 1; }
    px /= pl; py /= pl; pz /= pl;
    let cx = Math.cos(a);
    const sx2 = Math.sin(a);
    // get-up: the knee never rises above the hip. If the pole's lift would put the
    // knee joint higher than the hip, turn the pole about the hip-foot line to the
    // nearest direction that keeps the knee down.
    if (S.phase === 'recover' && sx2 > 1e-4) {
      const kyNow = uy * cx + py * sx2;
      const maxKy = 0.02;
      if (kyNow > maxKy) {
        const ex0 = uy * pz - uz * py, ey0 = uz * px - ux * pz, ez0 = ux * py - uy * px;
        const el = Math.hypot(ex0, ey0, ez0) || 1;
        const qx = ex0 / el, qy = ey0 / el, qz = ez0 / el;
        const del = Math.atan2(qy, py), R = Math.hypot(py, qy);
        const m = (maxKy - uy * cx) / sx2;
        let phi = 0;
        if (R > 1e-6) {
          const ratio = m / R;
          if (ratio <= -1) phi = -Math.PI / 2 - del;
          else if (ratio < 1 && Math.sin(del) > ratio) {
            const thc = Math.asin(ratio);
            let p1 = thc - del, p2 = Math.PI - thc - del;
            while (p1 > Math.PI) p1 -= 2 * Math.PI; while (p1 < -Math.PI) p1 += 2 * Math.PI;
            while (p2 > Math.PI) p2 -= 2 * Math.PI; while (p2 < -Math.PI) p2 += 2 * Math.PI;
            phi = Math.abs(p1) <= Math.abs(p2) ? p1 : p2;
          }
          const cp = Math.cos(phi), sp = Math.sin(phi);
          px = px * cp + qx * sp; py = py * cp + qy * sp; pz = pz * cp + qz * sp;
          cx = Math.cos(a);
        }
      }
    }
    S.pole[side] = { x: px, y: py, z: pz };
    const kx = ux * cx + px * sx2, ky = uy * cx + py * sx2, kz = uz * cx + pz * sx2;
    const knee = { x: hip.x + kx * L1, y: hip.y + ky * L1, z: hip.z + kz * L1 };
    let sx = fp.x - knee.x, sy = fp.y - knee.y, sz = fp.z - knee.z;
    const sl = Math.hypot(sx, sy, sz) || 1;
    sx /= sl; sy /= sl; sz /= sl;
    return { thighDir: { x: kx, y: ky, z: kz }, shinDir: { x: sx, y: sy, z: sz }, d, reach: d - dc };
  }

  function applyRoot(dt) {
    if (S.phase === 'limp') { S.hitT = 0; return; }
    // BONELAB: while the AI walks him to a spot the root LEADS and the feet catch up under
    // him (the nav target follows the body, not the other way round). Re-anchoring the root
    // to the hips during a walk held him at 0.1 m/s: the walk asked for 0.7 and the
    // capture point behind him pulled him back every step (test/trace_walk.mjs).
    // A held man only goes limp when he is truly carried (lifted or off his feet).
    // If both feet still carry his weight, his stance must keep working or a
    // one-hand pull tips and spins him over.
    const feetGrounded = (() => {
      const fl = bodies.get('footL').rb.translation(), fr = bodies.get('footR').rb.translation();
      return (fl.y - pose.y) < 0.12 * ST && (fr.y - pose.y) < 0.12 * ST;
    })();
    const pv0 = bodies.get('pelvis').rb.linvel();
    const heldLimp = !!S.held;   // engine grip hysteresis already sets S.held only when feet are off the floor
    const walking = !!(ctl.walkTo && !heldLimp && !S.yanked && S.phase === 'stance');
    if (!walking && S.sit < 0.5 && (S.phase === 'stance' || S.phase === 'falling')) reanchorPose(dt);
    const fallingNow = S.phase === 'falling';
    // FAILURE 2: a STANDING man you drag is yanked, not carried. His legs keep their
    // muscle (applyDrives), but his spot must not hold him: the root servo and the
    // planted feet both ease off, or the pull is cancelled and he cannot be moved at all.
    const yankedNow = !!S.yanked && !heldLimp && (S.phase === 'stance' || fallingNow);
    const hit = S.hitT > 0;
    const pc = Math.cos(pose.yaw), ps = Math.sin(pose.yaw);
    const spot = (lx, lz) => ({
      x: pose.x + lx * pc + lz * ps,
      z: pose.z - lx * ps + lz * pc
    });
    // a tired, hurt man cannot hold the stance his muscles ask for, and once he is
    // past the point of no return the support drops away instead of catching him
    const hurt = Math.min(0.88, R.fatigue * 0.75 + R.dmg.head * 0.45 + R.dmg.chest * 0.35 + R.dmg.legs * 0.3);
    // FIX walk self-collapse: the tilt point-of-no-return below is for a man
    // knocked past saving. A healthy commanded walker (balance intact, no
    // hit, no disturbance) routinely tilts 0.3+ turning at stature extremes;
    // weakening his stance for that tilt fed itself (tilt up -> strength
    // down -> tilt up) until he fell mid-walk (physics_bugs stature walks).
    const gaitWalk = isGaitWalking();
    // RUNOUT: capture point outside his feet = stepping owns balance.
    // The trunk position servo was eating a 120 N*s side shove in 0.1 s
    // (pelvis vx 1.05 -> -0.07, travel 2 cm), so the brain only ever
    // needed one balance step. Horizontally the servo yields while the
    // capture point is out; vertical leg support stays.
    const cpOff = !gaitWalk && brain && brain.E && !brain.E.walking && brain.E.cpErr > 0.04 && S.balance > 0.9 && S.hitT <= 0 && !(brain.E.disturbedT > 0);
    const past = gaitWalk ? 0 : Math.max(0, S.tilt - 0.30) * 2.4;
    // A hit lets the stance go, but a jab must not drop him. The release is scaled by the
    // size of the last hit: a 60 N*s shove used to hold the stance at 18% for 2 s and he
    // sank to his knees and fell (test/trace_arms.mjs). Only a near-maximum hit gets 18%
    // now, and a light one keeps most of its stance.
    // a hit releases the stance by its physical load and by how much balance he
    // has left; no body-part floor: angled and worn-down hits yield more
    const balNow = Math.max(0, Math.min(1, S.balance == null ? 1 : S.balance));
    const loadNow = S.lastLoad == null ? Math.min(1, (S.lastImpulse || 0) / 95) : S.lastLoad;
    const off = S.offT > 0
      ? Math.max(OFF_MIN, (1 - 0.7 * Math.min(1, loadNow / 0.62)) * (0.78 + 0.22 * balNow))
      : 1;
    // FAILURE 1/F5: the stance support follows the balance he has left, without the 1.35
    // boost that used to hold him up through a spent balance. A man whose balance is gone
    // sags into his knees (that is the kneel) and then goes over.
    const bal = Math.max(0.06, Math.min(1, S.balance));
    // a hit releases the stance in proportion to its load; only a near-maximum
    // blow drops it to the floor (14%), a moderate one keeps most of its legs
    const hitK = hit ? Math.max(0.16, 0.85 - 2.2 * loadNow) : 1;
    let strength = Math.max(0, (S.phase === 'stance' ? 1 : 0.55) * hitK * off * bal *
      (1 - hurt) * (1 - Math.min(1, past)) * cfg.driveScale);
    // torso goes OUT with the hips in a real fall: once tilted/spent, the
    // root stops holding chest/head up over folded hips
    if (fallingNow || S.balance < 0.3)
      strength *= Math.max(0.18, Math.min(1, 1 - Math.max(0, S.tilt - 0.32) * 1.25));
    if (fallingNow) {
      // a man already down at knee height is not servoed back up to standing
      // height mid-fall (that launched him feet-off-floor, then limp dropped him)
      const pelY = bodies.get('pelvis').rb.translation().y - pose.y;
      strength *= Math.max(0.10, Math.min(1, (pelY - 0.32 * ST) / (0.42 * ST)));
    }
    // FIX getup: the old support was multiplied by (1 - past), and past is about 3
    // when he lies flat, so a man on the floor got zero help and stayed in 'recover'
    // forever with limp legs. While he gets up the support ramps in over ~1.2 s and
    // ignores how far he is tilted; that is the whole point of getting up.
    const rising = S.phase === 'recover';
    // FAILURE 7: the staged get-up. dopamine.js times the stages; the doll drives the
    // body to each stage's height so the physics climbs him up instead of skipping
    // straight to standing. No stage read means the old single ramp.
    let risePelY = null, riseStage = null;
    if (rising) {
      riseStage = getupStageId();
      if (riseStage === 'roll') risePelY = 0.34;
      else if (riseStage === 'all4') risePelY = 0.48;
      else if (riseStage === 'plant') risePelY = 0.62;
      else if (riseStage === 'rise') risePelY = 0.90;
      const r = Math.min(1, S.riseT / 0.7);
      strength = r * r * (3 - 2 * r) * (1 - hurt * 0.4) * cfg.driveScale;
    }
    strength *= ctl.stance;
    // a held man is not held up by his own legs: your hands carry him. This has to be
    // almost nothing, or the standing servo wins and he cannot be lifted or slammed.
    if (S.held) strength *= 0.08;
    // HANDOFF E: a limb-grabbed standing man gives at the torso (curls/rotates toward
    // the hand) while his legs still step. A torso/collar grab keeps his trunk tone.
    else if (S.grabbed && S.grabLimb) strength *= 0.75;
    // HANDOFF F: after landing from a carry/lift, stance ramps back over ~0.25 s.
    if (S.landT > 0) strength *= 0.25 + 0.75 * (1 - S.landT / 0.25);
    // Measured before this: a 0.35 s drag built his pelvis velocity to 1.85 m/s and the
    // pelvis moved 0.000 m, because the root servo and the planted feet put him back every
    // step. A dragged man's own stance is not what holds him up while you pull him.
    // (The rest of the resistance is the rigid joint chain: a bare world.step() with no
    // muscles at all still takes a 0.57 m/s pelvis to 0.00, so the pull in the probe has
    // to beat the whole stance, not only the servo.)
    // Measured again after the first attempt: at 0.35 the servo still damped the drag
    // about 9% a step, so a 3 m/s pull died in 0.2 m and he ended where he started. A man
    // you are dragging is moved by you, not by his stance, so the servo is almost off
    // (0.08) while the drag lasts; his legs still keep their muscle and step to catch up.
    // HANDOFF E/F: a grabbed standing man keeps enough stance to stagger upright while
    // stepping; an ungrabbed/other yank keeps the old soft servo so he can be dragged.
    // a doll-owned torso grip: the harness must yield to the hand's force
    // budget (body weight is the resistance, not the stance servo, or two
    // hands summing past body weight still could not lift him)
    const torsoGrip = grips.size && [...grips.keys()].some((p) => !GRIP_LIMB.test(p));
    if (yankedNow) strength *= torsoGrip ? 0.4 : S.grabbed ? 0.4 : 0.08;
    // FAILURE 9: the fight-style layer (style.js) moves the hips and shoulders a little.
    // It is an offset on the stance, so it can never take him out of it.
    const styleHip = ctl.styleHipY ? ctl.styleHipY * ST : 0;
    const lean = ctl.styleLean || null;
    const walk = walking && !yankedNow ? ctl.walkTo : null;
    if (walk) {
      // the AI asks him to step somewhere: the spot walks there slowly and the balance
      // layer's own steps follow it, so this is footwork and not a teleport
      const wx = walk.x - pose.x, wz = walk.z - pose.z;
      const wd = Math.hypot(wx, wz);
      if (wd > 0.04) {
        const sp = Math.min(wd, (walk.speed || 0.35) * dt);
        // pivot footwork: yaw turns with the arc (shortest way, rate-limited,
        // feet step round via the balance layer — never a snap turn)
        let nyaw = pose.yaw;
        if (walk.yaw != null) {
          let dy = walk.yaw - pose.yaw;
          while (dy > Math.PI) dy -= 2 * Math.PI;
          while (dy < -Math.PI) dy += 2 * Math.PI;
          const maxTurn = (walk.yawRate || 2.5) * dt;
          nyaw = pose.yaw + Math.max(-maxTurn, Math.min(maxTurn, dy));
        }
        setPose(pose.x + (wx / wd) * sp, pose.z + (wz / wd) * sp, nyaw, undefined, true);
      }
    }
    // DOPAMINE: a placed foot is a voluntary step; it keeps its muscle through a hit
    // FAILURE 5: on a hit the planted feet let go to 0.35, so he can shuffle at once.
    // FAILURE 2: a dragged man's feet are almost free (0.25) so his body can travel.
    const footBase = yankedNow ? 0.25 : (hit ? 0.35 : 0.8);
    const footStr = !S.held && (ctl.foot.L || ctl.foot.R) && (S.phase === 'stance' || fallingNow)
      ? Math.max(strength, footBase * Math.min(1, ctl.stance * 1.6) * cfg.driveScale) : strength;
    // Pelvis height from planted-leg reach (Quest gait): holding the pelvis
    // at standing height while the feet are split asks the planted leg for
    // more than its length, so the foot hovered 11-15 cm and never planted.
    // A walking man's hips dip as the split widens; cap the root target at
    // what the planted leg can actually reach, trunk riding the same dip.
    let reachCapY = Infinity, reachDip = 0;
    if (S.phase === 'stance' && !heldLimp && !S.yanked && S.sit < 0.5 && !(ctl.kneel > 0)) {
      const legLen = LEG.thigh + LEG.shin - 0.012 * ST;
      for (const side of ['L', 'R']) {
        const fo = ctl.foot && ctl.foot[side];
        if (fo && fo.swing) continue;
        const fp = (S.plant && S.plant[side]) || fo;
        if (!fp) continue;
        const lx = (side === 'L' ? 0.11 : -0.11) * ST;
        // While he is actually walking the root leads the body, so measure leg
        // reach from the REAL pelvis (otherwise the hips sank 2-3 cm extra
        // every double support). Staggering/being dragged keeps the old
        // pose-relative measurement, which the drag-release probe depends on.
        // During commanded walking use the real pelvis (the root leads it, so
        // measuring from the root sank the hips 2-3 cm extra each double
        // support). Staggering, grabbing and falling keep the original
        // pose-relative measurement so their tuned recovery stays intact.
        const pelNow = gaitWalk ? bodies.get('pelvis').rb.translation() : null;
        const bx = pelNow ? pelNow.x : pose.x, bz = pelNow ? pelNow.z : pose.z;
        const hx = bx + lx * pc, hz = bz - lx * ps;
        const horiz = Math.hypot(fp.x - hx, fp.z - hz);
        const vert = Math.sqrt(Math.max(0.20, legLen * legLen - horiz * horiz));
        reachCapY = Math.min(reachCapY, pose.y + 0.07 * ST + vert + 0.03 * ST);
      }
      if (Number.isFinite(reachCapY)) {
        reachCapY = Math.max(reachCapY, pose.y + 0.845 * ST);   // natural dip only, never crouch-walk
        reachDip = Math.max(0, Math.min(0.11, (pose.y + 0.946 * ST) - reachCapY));
      }
    }
    if (strength > 0.01 || footStr > 0.01) {
      // a running trunk must be allowed to travel at run speed: the flat
      // 2.4 m/s want cap left the pelvis behind the pose at >=2 m/s and
      // the feet landed behind the torso no matter where they were aimed
      const gain = rising ? 6 : 9;
      const maxV = rising ? 1.7 : gaitWalk && (brain.E.poseSpeed || 0) > 1.5 ? Math.max(2.4, (brain.E.poseSpeed || 0) * 1.2) : 2.4;
      for (const id of STANCE_POS) {
        const b = bodies.get(id);
        if (!b) continue;
        if (ctl.free[id]) continue;          // DOPAMINE: a broken leg is not held up
        // Maya fix 2: while he gets up only the hips, trunk and feet are pulled to standing;
        // the thigh and shin follow through the hip and knee joints instead of being
        // dragged one by one (that dragged the shin through the knee the wrong way)
        if (rising && GETUP_LEGS && (id[0] === 't' || id[0] === 's')) continue;
        const c = b.spec.center;
        // the feet also take the step that a hit asks for
        const lx = id === 'footL' ? 0.10 * ST + S.stepX : id === 'footR' ? -0.10 * ST + S.stepX : c[0];
        // seated: feet plant in front of the chair (front is local -Z)
        const lz = c[2] + (id === 'footL' || id === 'footR' ? S.stepZ - 0.40 * ST * S.sit : 0); // foot centre ahead of shin, toes forward
        let tx = pose.x + lx * pc + lz * ps;
        let tz = pose.z - lx * ps + lz * pc;
        let ty = (id === 'footL' || id === 'footR' ? 0.045 + (c[1] - 0.044) : c[1]) + pose.y;
        // FAILURE 1/F5: once his balance is spent his hips give, so he sinks into his
        // knees instead of being held upright by the root servo. Above half balance the
        // stance is untouched, so this cannot make a standing man lean.
        if (id === "pelvis") ty -= Math.max(0, 0.5 - S.balance) * 0.4;
        // OWNER: his legs snapped forward and he stood with his feet 35 cm ahead of him.
        // The rig at rest has a STRAIGHT leg from the hip joint to the ankle (0.85 m), and
        // the stance held the pelvis where the straight leg exactly fits, so the leg IK
        // could never bend a knee: it asked for a leg 3 cm shorter than the gap and the
        // joint had to give, which walked both feet forward. Lower the hips 3 cm, as a
        // standing man with soft knees does, and the leg always has slack.
        if (id === 'pelvis' && !rising) ty -= 0.004 * ST; // straighter shin at rest, toes ahead of shin
        // seated: trunk drops to chair height, legs fold via leg IK to the feet
        if (S.sit > 0 && (id === 'pelvis' || id === 'chest' || id === 'head'))
          ty -= 0.42 * ST * S.sit;
        if (S.kneel > 0 && (id === 'pelvis' || id === 'chest' || id === 'head'))
          ty -= 0.38 * ST * S.kneel;
        // FAILURE 9: the style layer bounces the hips and shifts the weight
        if (id === 'pelvis') ty += styleHip;
        // BONELAB solves the pelvis FROM the step group: the body rises over the planted
        // leg and settles when the swing foot lands. That bob is what makes a step read
        // as weight, and it is tied to the real foot lift here, not to a sine.
        if (id === 'pelvis' && ctl.foot) {
          const lf = Math.max(ctl.foot.L ? (ctl.foot.L.lift || 0) : 0, ctl.foot.R ? (ctl.foot.R.lift || 0) : 0);
          ty += 0.008 * Math.min(1, lf / 0.07);
        }
        if (id === 'pelvis' && Number.isFinite(reachCapY)) ty = Math.min(ty, reachCapY);
        if ((id === 'chest' || id === 'head') && reachDip > 0) ty -= reachDip;
        if (id === 'chest' && lean) {
          tx += lean.side * ST;
          tz += -lean.fwd * ST;
        }
        if (id === 'pelvis' && risePelY !== null) {
          // the stage height is a FLOOR, never a pull downwards: a target below where his
          // hips already are would drag the pelvis through his folded legs (16 cm of
          // joint stretch in the get-up). In roll/all4/plant it is also capped
          // near the stage height so the hips cannot run ahead of the chest
          // into a downward dog (butt highest, hands/knees trailing).
          const cur = b.rb.translation().y - pose.y;
          const cap = riseStage === 'rise' ? 0.95 : risePelY + 0.10;
          ty = pose.y + Math.max(risePelY * ST, Math.min(cur, cap * ST));
        }
        // FIX head caves into torso getting up: chest/head were servoed to full
        // standing height while the pelvis was still at stage height, compressing
        // the spine. Their targets now ride the stage pelvis height (spine length
        // preserved), rising together as the stage advances.
        if (rising && risePelY !== null && (id === 'chest' || id === 'head')) {
          const spine = id === 'chest' ? 0.34 : 0.62;
          ty = Math.min(ty, pose.y + (risePelY + spine) * ST);
          // Hands do the get-up: in roll/all4/plant the trunk pitches FORWARD
          // and the shoulders drop over the planted hands. Upright trunk at
          // stage pelvis height put the shoulders ~0.9 m up, an arm's length
          // short of the floor, so hands hovered and never planted. Chest
          // stays at/above pelvis height (no downward dog: hips never the
          // highest point while hands are down).
          const pose2 = riseStage === 'roll' ? { chest: [0.52, 0.22], head: [0.62, 0.30] }
            : riseStage === 'all4' ? { chest: [0.60, 0.28], head: [0.70, 0.36] }
            : riseStage === 'plant' ? { chest: [0.76, 0.20], head: [0.90, 0.26] } : null;
          if (pose2) {
            const [capY, fwd] = pose2[id];
            ty = Math.min(ty, pose.y + capY * ST);
            tx += -fwd * ST * ps; tz += -fwd * ST * pc;   // his front is local -Z
          }
        }
        // HANDOFF C: in recover the feet use legIK's staged floor targets, measured
        // from the CURRENT pelvis and the get-up stage. Never use stale S.plant or
        // pose-relative ctl.foot targets while he climbs up.
        const side = id.endsWith('L') ? 'L' : id.endsWith('R') ? 'R' : null;
        // carried feet follow legIK's trailing targets, not the floor plant
        if (heldLimp && side && /^foot/.test(id)) continue;
        if (rising && side && /^foot/.test(id)) {
          const pelNow = bodies.get('pelvis').rb.translation();
          const lx = (side === 'L' ? 0.14 : -0.14) * ST;
          const fwd = getupFootFwd(riseStage, side) * ST;
          tx = pelNow.x + lx * pc - fwd * ps;
          tz = pelNow.z - lx * ps - fwd * pc;
          ty = pose.y + 0.045;
        }
        // DOPAMINE: a foot the balance layer has placed goes there, lifted while it swings
        const fo = side && /^foot/.test(id) && !rising ? gaitFootTarget(side) : null;
        if (fo) {
          // a stepping foot lifts 6-9 cm. Anything above 30 cm means a target or a joint
          // has flung it, so the height is capped: a foot never rises past the knee.
          tx = fo.x; tz = fo.z;
          ty = pose.y + 0.045 + Math.min(0.30, Math.max(0, fo.lift || 0));
        }
        // FAILURE 4: no thigh or shin branch here any more. The leg IK in applyDrives
        // owns those two bodies; pulling them to points as well folded the knee back.
        const pos = b.rb.translation(), v = b.rb.linvel();
        // WEIGHT: a foot that is down stays where it landed in the world. The target
        // used to be body space, so every shove dragged both feet along the floor.
        if (yankedNow && side && /^foot/.test(id)) {
          // FAILURE 2: a dragged man's feet are not servoed at all. Holding them at their
          // own spot (the first attempt) was a brake: the drag has to beat the ground and
          // that servo is static friction, so a 0.9-weight pull could not slide him. Left
          // to the joints, his feet slide and stumble along, which is what a dragged man
          // does; the balance layer steps them back under him when you let go.
          S.plant[side] = null;
          continue;
        } else if (side && /^foot/.test(id) && S.phase === 'stance') {
          const swinging = !!(ctl.foot[side] && ctl.foot[side].swing);
          const near = Math.abs(pos.y - (pose.y + 0.045)) < 0.16;
          // FAILURE 1: a foot the body has been pulled more than 0.42 m away from cannot
          // stay pinned to its old spot. The plant lets go and the foot trails the body,
          // so a yanked man ends up where you dragged him instead of being pulled home.
          const pp2 = bodies.get('pelvis').rb.translation();
          const far = Math.hypot(pp2.x - pos.x, pp2.z - pos.z) > 0.42;
          // FAILURE 5: while a hit is landing, a foot whose capture point has left it
          // gives up its spot at once, so the first step starts with the punch
          const cpOut = !!(brain && brain.E && brain.E.cpErr > 0.04);
          // FAILURE 2: a man you are dragging is not nailed to his footprints. Once the
          // pull has taken him 12 cm off his planted foot, the foot lets go and steps.
          const yankOff = S.yanked && Math.hypot(pp2.x - pose.x, pp2.z - pose.z) > 0.12 &&
            Math.hypot(pos.x - pose.x, pos.z - pose.z) > 0.12;
          // HANDOFF F: store the REAL foot body XZ and yaw at plant/re-capture, not the target.
          if (swinging || !near || far || yankOff || (hit && cpOut)) S.plant[side] = null;
          else if (!S.plant[side]) S.plant[side] = { x: pos.x, z: pos.z, yaw: pose.yaw };
          else if (Math.hypot(S.plant[side].x - tx, S.plant[side].z - tz) > 0.22) S.plant[side] = { x: pos.x, z: pos.z, yaw: pose.yaw };
          else {
            // a plant captured during spawn settle can sit centimetres ahead of the
            // stance spot forever; while standing unhit, ease it home so feet end
            // under the hips with toes forward, not planted in a crouch
            // ...but never while walking: easing the plant toward a moving
            // target IS the planted-foot drag (1.65 m slide over a 6.9 m walk)
            if (!hit && strength > 0.5 && !(brain && brain.E && brain.E.walking)) {
              S.plant[side].x += (tx - S.plant[side].x) * 0.03;
              S.plant[side].z += (tz - S.plant[side].z) * 0.03;
            }
            tx = S.plant[side].x; tz = S.plant[side].z;
          }
        }
        // GAIT: a swing foot at a 1.15 m/s walk peaks ~4 m/s in the world
        // (it travels a step length plus the pelvis travel during swing);
        // the old 3.4 cap made it lag its target all swing and land late.
        const mv = (fo && fo.swing && fo.walk)
          ? Math.max(6.2, gaitWalk && (brain.E.poseSpeed || 0) > 1.5 ? (brain.E.poseSpeed || 0) * 3.6 : 0)
          : (fo && fo.swing) ? 3.4 : maxV;
        const want = (a) => Math.max(-mv, Math.min(mv, a * gain));
        // FAILURE 9: more of his weight on one foot makes that leg the one that holds him
        let blend = (fo && fo.swing) ? 0.85 : Math.min(0.6, 0.34 * (fo ? footStr : strength));  // swing foot tracks its target, no lag-drag
        if (rising && id === 'pelvis') blend = Math.min(0.85, blend * 1.9);   // hips must climb over the knees, not equilibrate under stage height
        if ((id === 'pelvis' || /^foot/.test(id)) && S.phase === 'stance' && !hit && !(fo && fo.swing)) blend = Math.min(0.9, blend * 2.4);   // planted foot/pelvis firm; swing foot keeps its own blend
        if (side && /^foot/.test(id) && ctl.weightL != null) {
          const wl = side === 'L' ? ctl.weightL : 1 - ctl.weightL;
          blend *= 0.8 + 0.4 * Math.max(0, Math.min(1, wl));
        }
        if (blend <= 0.003) continue;
        // swing-foot feedforward (dopamine.js): servo to target VELOCITY plus
        // position error, so the foot arrives at touchdown already stopped
        // relative to the ground instead of skidding in at 1.4 m/s
        const ffx = (fo && fo.swing) ? (fo.vx || 0) : 0;
        const ffz = (fo && fo.swing) ? (fo.vz || 0) : 0;
        const ffy = (fo && fo.swing && fo.walk) ? (fo.vy || 0) : 0;
        // torso grip: leg support is one-sided - it pushes him up to
        // standing height when the hand cannot lift him, but never pulls
        // him back down against a lift that can (that was the harness
        // eating two hands' summed force)
        // FLOAT FIX: while falling or a hit is landing, the trunk harness
        // must not pull him UP toward standing height - gravity owns the
        // fall. It may still damp upward velocity. Healthy stance keeps
        // full leg support; torso grip support is one-sided (above).
        let wantY = ffy + want(ty - pos.y);
        const trunkId = id === 'pelvis' || id === 'chest' || id === 'head';
        if (trunkId && fallingNow && !rising) wantY = Math.min(wantY, 0);
        // HEIGHT SUPPORT (game): while a hit or its after-shock has the stance weakened,
        // the legs must still carry his weight (a 110 N*s chest shove folded the pelvis to
        // 0.46 m with 3 deg tilt). Only the pelvis height is held, fading out when his
        // balance is spent, so a man truly out of balance still collapses.
        let by = blend;
        if (S.phase === 'stance' && !rising && id === 'pelvis' && (S.hitT > 0 || S.offT > 0)) {
          const help = Math.max(0, Math.min(1, ((S.balance == null ? 1 : S.balance) - 0.30) / 0.40));
          const stand = Math.min(0.60, 0.45 * (1 - Math.min(1, past)) * (1 - hurt) * cfg.driveScale);
          by = Math.max(blend, stand * help);
        }
        const supportY = torsoGrip && trunkId && ty <= pos.y
          ? v.y : v.y + (wantY - v.y) * by;
        const blendH = cpOff && (id === 'pelvis' || id === 'chest' || id === 'head')
          ? blend * 0.10 : blend;
        b.rb.setLinvel({
          x: v.x + (ffx + want(tx - pos.x) - v.x) * blendH,
          y: supportY,
          z: v.z + (ffz + want(tz - pos.z) - v.z) * blendH
        }, true);
      }
    }
    const p = bodies.get('pelvis');
    // weak upright assist on the pelvis: the ankle muscles, easy to overpower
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

  // FIX getup: turn the trunk back to standing while the root lifts him. HANDOFF C:
  // during recover only pelvis/chest/head are orientation-assisted; legIK owns the
  // thigh and shin and the foot servo owns the feet. The old last-resort pose blend
  // was a hard setRotation/setTranslation on every body (including legs) and ran even
  // when he was in your hands. It is now gated and uses a bounded velocity servo.
  function riseAssist(dt, strength) {
    const blend = Math.min(0.5, 0.4 * strength);
    const stage = getupStageId();
    for (const id of ['pelvis', 'chest', 'head']) {
      const b = bodies.get(id);
      if (!b || !b.baseQ) continue;
      // in roll/all4/plant the trunk is pitched over planted hands on purpose;
      // rotating chest/head back to standing there lifts the shoulders off the hands.
      if (stage && stage !== 'rise' && (id === 'chest' || id === 'head')) continue;
      const d = qDelta(b.rb.rotation(), b.baseQ);
      const w = b.rb.angvel();
      const k = Math.min(8, d.ang * 6);
      b.rb.setAngvel({
        x: w.x + (d.x * k - w.x) * blend,
        y: w.y + (d.y * k - w.y) * blend,
        z: w.z + (d.z * k - w.z) * blend
      }, true);
    }
    // Last resort only: he is not held, yanked or lifted, and the staged get-up ran
    // past its hold window plus a margin. Never touch thigh/shin/foot here.
    if (!S.held && !S.yanked && !S.lifted && S.riseT > Math.max(ctl.riseHold, 3)) {
      S.blendRuns = (S.blendRuns || 0) + 1;
      if (!(S.blendEmitT >= 0) || S.riseT - S.blendEmitT > 0.25) {
        S.blendEmitT = S.riseT;
        emit('getup-blend', { riseT: +S.riseT.toFixed(2), stage,
          pelvisY: +bodies.get('pelvis').rb.translation().y.toFixed(2) });
      }
      const kk = Math.min(1, dt * 8);
      const pc = Math.cos(pose.yaw), ps = Math.sin(pose.yaw);
      for (const id of ['pelvis', 'chest', 'head', 'uarmL', 'uarmR', 'farmL', 'farmR', 'handL', 'handR']) {
        const b = bodies.get(id);
        if (!b) continue;
        const c = b.spec.center;
        const t = { x: pose.x + c[0] * pc + c[2] * ps, y: c[1] + pose.y, z: pose.z - c[0] * ps + c[2] * pc };
        const p = b.rb.translation(), v = b.rb.linvel();
        let vx = (t.x - p.x) * 6, vy = (t.y - p.y) * 6, vz = (t.z - p.z) * 6;
        const vs = Math.hypot(vx, vy, vz);
        if (vs > 2) { const s = 2 / vs; vx *= s; vy *= s; vz *= s; }   // cap ~2 m/s
        b.rb.setLinvel({ x: v.x + (vx - v.x) * kk, y: v.y + (vy - v.y) * kk, z: v.z + (vz - v.z) * kk }, true);
        const d = qDelta(b.rb.rotation(), b.baseQ || yawQ);
        const ws = Math.min(6, d.ang * 8);                            // cap ~6 rad/s
        const wx = d.x * ws, wy = d.y * ws, wz = d.z * ws;
        const w = b.rb.angvel();
        b.rb.setAngvel({ x: w.x + (wx - w.x) * kk, y: w.y + (wy - w.y) * kk, z: w.z + (wz - w.z) * kk }, true);
      }
    }
  }

  // joint range: the rigid joints keep every bone attached, this keeps the fold angle
  // inside what a human body does. A joint that reaches its limit loses the angular
  // velocity that would take it further, so it stops hard instead of rubber-banding.
  const _axis = { x: 0, y: 0, z: 0 };
  function kick(a, b, ax, k) {
    const wb = b.rb.angvel(), wa = a.rb.angvel();
    b.rb.setAngvel({ x: wb.x + ax.x * k, y: wb.y + ax.y * k, z: wb.z + ax.z * k }, true);
    a.rb.setAngvel({ x: wa.x - ax.x * k * 0.4, y: wa.y - ax.y * k * 0.4, z: wa.z - ax.z * k * 0.4 }, true);
  }
  // turn a body by ang about the world axis ax, around its joint point (local offset off).
  // It is never moved down by this, so a limb cannot be pushed through the floor.
  function turnAbout(body, off, ax, ang, free) {
    const sh = Math.sin(ang / 2);
    const qc = { x: ax.x * sh, y: ax.y * sh, z: ax.z * sh, w: Math.cos(ang / 2) };
    const qb = body.rb.rotation(), pb = body.rb.translation();
    const anc = rotVec(qb, off);
    const qn = qMul(qc, qb);
    const nn = Math.hypot(qn.x, qn.y, qn.z, qn.w);
    qn.x /= nn; qn.y /= nn; qn.z /= nn; qn.w /= nn;
    const an2 = rotVec(qn, off);
    body.rb.setRotation(qn, true);
    const ny = pb.y + (free ? anc.y - an2.y : Math.max(0, anc.y - an2.y));
    body.rb.setTranslation({ x: pb.x + anc.x - an2.x, y: Math.max(ny, Math.min(pb.y, floorTop(body))), z: pb.z + anc.z - an2.z }, true);
  }
  // lowest legal centre height for a segment lying on the deck
  function floorTop(bd) {
    const sp = bd.spec;
    return pose.y + (sp.box ? Math.min(sp.box[0], sp.box[1], sp.box[2]) : (sp.r ?? 0.05));
  }
  // rotate a body AND its whole subtree about the body's joint anchor.
  // Projecting a proximal joint (hip/shoulder/spine) by rotating only that
  // segment re-angles every distal joint: measured knee sideways 28 deg and
  // elbow sideways 33 deg in mechanics_test, from hip/shoulder projections
  // the shin/forearm never followed. The subtree keeps distal relative
  // angles exactly; only the projected joint changes.
  function turnSubtree(body, off, ax, ang, free) {
    const sh = Math.sin(ang / 2);
    const qc = { x: ax.x * sh, y: ax.y * sh, z: ax.z * sh, w: Math.cos(ang / 2) };
    const pb = body.rb.translation(), qb = body.rb.rotation();
    const anc = rotVec(qb, off);
    const anchor = { x: pb.x + anc.x, y: pb.y + anc.y, z: pb.z + anc.z };
    for (const bd of [body, ...(subtreeOf.get(body.spec.id) || [])]) {
      const p = bd.rb.translation(), q = bd.rb.rotation();
      const r = rotVec(qc, { x: p.x - anchor.x, y: p.y - anchor.y, z: p.z - anchor.z });
      const qn = qMul(qc, q);
      const nn = Math.hypot(qn.x, qn.y, qn.z, qn.w) || 1;
      bd.rb.setRotation({ x: qn.x / nn, y: qn.y / nn, z: qn.z / nn, w: qn.w / nn }, true);
      let ny = free ? anchor.y + r.y : Math.max(p.y, anchor.y + r.y);
      // FLOOR FIX: a 'free' projection may move a segment down, but never into the deck
      // (measured: hand parked 41 cm under the floor by elbow/shoulder projections while limp)
      ny = Math.max(ny, Math.min(p.y, floorTop(bd)));
      bd.rb.setTranslation({ x: anchor.x + r.x, y: ny, z: anchor.z + r.z }, true);
    }
  }
  // the elbow clamp, called once before the step and again after it: the drives run after
  // applyBones and would undo a pre-step only correction, which is why kneeStop() runs in
  // finish() as well.
  function elbowStop(bone) {
    const a = bone.a, b = bone.b, h = HINGE[bone.name];
    if (!h || !bone.rigid) return;
    const qa0 = a.rb.rotation();
    const qb0 = b.rb.rotation();
    const qr = qMul(qConj(qa0), qb0);
    let rx = qr.x, ry = qr.y, rz = qr.z, rw = qr.w;
    if (rw < 0) { rx = -rx; ry = -ry; rz = -rz; rw = -rw; }
    // fold/side as true axis angles, not axis-angle vector components: the old
    // decomposition under-corrected at large fold, which is how a knee stayed
    // 18 deg sideways through every projection
    // anatomical decomposition from the child's long axis in the parent frame:
    // fold = atan2(v.z, v.y), sideways = asin(v.x). The quaternion-component
    // version (2*atan2(rz, rw)) is singular at fold ~ pi, where a fully folded
    // elbow read 2 rad sideways and broke itself.
    const vAxis = rotVec(qr, { x: 0, y: 1, z: 0 });
    const foldA = Math.atan2(vAxis.z, vAxis.y);
    const sideA = -Math.asin(Math.max(-1, Math.min(1, vAxis.x)));
    const eF = foldA < bone.lim[0] ? foldA - bone.lim[0] : foldA > bone.lim[1] ? foldA - bone.lim[1] : 0;
    // tunnelled through the stop: a sharp fulcrum blow spins the child more than
    // ~50 deg in one step and the fold angle wraps past +-pi, so the clamped
    // angle above reads legal. The jump itself is the snap load.
    if (bone.prevFold !== undefined) {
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
    const sideLim = bone.name[0] === 'k' ? 0.02 : bone.name[0] === 'a' ? 0.40 : 0.07;   // elbow valgus give ~4 deg, not 10: at 0.18 a sideways lever spent its travel in the give and never loaded the joint
    const eS = Math.abs(sideA) > sideLim ? Math.sign(sideA) * (Math.abs(sideA) - sideLim) : 0;
    bone.over = Math.max(Math.abs(eF), Math.abs(eS), bone.overTunnel || 0); bone.overTunnel = 0;
    bone.overSide = Math.abs(eS); bone.overFold = Math.abs(eF);
    // jolt: how fast the joint was driven into its fold stop (fulcrum snap load).
    // Rigid hinge bones never recorded this, so a snapped-back elbow never broke.
    const wb = b.rb.angvel(), wa = a.rb.angvel();
    const axw = rotVec(qa0, { x: 1, y: 0, z: 0 });
    const dFold = (wb.x - wa.x) * axw.x + (wb.y - wa.y) * axw.y + (wb.z - wa.z) * axw.z;
    // fulcrum load is hyperextension only: elbow past straight (lim[0]), knee past
    // straight (lim[1]). Spin into full fold is just a bent joint, not a snap.
    const hyperDir = bone.name[0] === 'e' ? -1 : 1;
    if (eF && Math.sign(eF) === hyperDir && Math.sign(dFold) === Math.sign(eF)) bone.jolt = Math.max(bone.jolt || 0, Math.abs(dFold));
    if (Math.abs(dFold) > 80 && Math.sign(dFold) === hyperDir) {
      const dist = hyperDir > 0 ? bone.lim[1] - foldA : foldA - bone.lim[0];
      if (dist > 0 && dist / Math.abs(dFold) < 3 * FIXED) bone.jolt = Math.max(bone.jolt || 0, Math.abs(dFold));
    }
    const azw0 = rotVec(qa0, { x: 0, y: 0, z: 1 });
    const dSide0 = (wb.x - wa.x) * azw0.x + (wb.y - wa.y) * azw0.y + (wb.z - wa.z) * azw0.z;
    bone.sideSpin = eS && Math.sign(dSide0) === Math.sign(eS) ? Math.abs(dSide0) : 0;
    if (!eF && !eS) return;
    // exact hinge projection: relative rotation becomes fold-about-X (clamped)
    // plus the small sideways give, nothing else. Rotate the child about the
    // joint anchor onto that orientation in one step.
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
    // kill the relative spin that carries it further past the stop. A limp body
    // lying there has no muscle to hold the joint: for the KNEES the kick only pumped
    // the legs up over the body while he lay on the floor (7 rad/s shins), so a limp
    // knee is left to the settle damping (a carried/held body keeps its kicks: a hip
    // slam still drives the head down fast).
    const limpOnFloor = S.phase === 'limp' && !S.held && !S.yanked;
    if (!limpOnFloor || bone.name[0] !== 'k') {
      if (eF && Math.sign(dFold) === Math.sign(eF)) kick(a, b, axw, Math.abs(dFold) * 0.85);
      if (eS) {
        const azw = rotVec(qa0, { x: 0, y: 0, z: 1 });
        const dSide = (wb.x - wa.x) * azw.x + (wb.y - wa.y) * azw.y + (wb.z - wa.z) * azw.z;
        if (Math.sign(dSide) === Math.sign(eS)) kick(a, b, azw, Math.abs(dSide) * 0.85);
      }
    }
  }

  // ANKLE STOP (Quest: foot rolled skyward). The cone limit (0.9 rad on the long
  // axis) let the toes point at the sky and the sole face sideways. A real ankle:
  // dorsiflexion (toes up) ~20 deg, plantarflexion (toes down) ~40 deg, roll
  // (inversion/eversion) ~23 deg. Past that the foot is turned back by velocity,
  // like kneeStop - no teleport. A broken ankle (ctl.limit) is exempt.
  const ANKLE = { dorsi: 0.36, plantar: -0.70, roll: 0.40 };
  function ankleAngles(side) {
    const shin = bodies.get('shin' + side), foot = bodies.get('foot' + side);
    if (!shin || !foot) return null;
    const qr = qMul(qConj(shin.rb.rotation()), foot.rb.rotation());
    const up = rotVec(qr, { x: 0, y: 1, z: 0 });
    const toe = rotVec(qr, { x: 0, y: 0, z: -1 });
    return {
      pitch: Math.atan2(toe.y, Math.hypot(toe.x, toe.z)),   // + toes up
      roll: Math.atan2(-up.x, up.y),
      yaw: Math.atan2(toe.x, -toe.z)                        // toes twisted sideways
    };
  }
  function ankleStop() {
    // a KO/dead body on the floor: the settle owns it. Kicking the foot back
    // into range re-spun it to 14 rad/s forever (ko_spin_test).
    if (S.phase === 'limp' && (S.downT > 0 || S.dead)) return;
    if (S.phase === 'stance' || S.phase === 'falling') return;   // drives own the feet; kicking them broke walking/lever/post tests
    for (const side of ['L', 'R']) {
      const extra = ctl.limit && ctl.limit['an' + side] ? ctl.limit['an' + side] : 0;
      if (extra >= 0.5) continue;                       // broken ankle goes where it goes
      const shin = bodies.get('shin' + side), foot = bodies.get('foot' + side);
      if (!shin || !foot) continue;
      if (ctl.foot && ctl.foot[side] && ctl.foot[side].swing) continue;  // stepping foot rolls through
      const a = ankleAngles(side);
      if (!a) continue;
      const qa = shin.rb.rotation();
      const overP = a.pitch > ANKLE.dorsi ? a.pitch - ANKLE.dorsi
        : a.pitch < ANKLE.plantar ? a.pitch - ANKLE.plantar : 0;
      const overR = Math.abs(a.roll) > ANKLE.roll ? Math.sign(a.roll) * (Math.abs(a.roll) - ANKLE.roll) : 0;
      if (!overP && !overR) continue;
      const wb = foot.rb.angvel(), wa = shin.rb.angvel();
      if (overP) {
        const ax = rotVec(qa, { x: 1, y: 0, z: 0 });
        const rel = (wb.x - wa.x) * ax.x + (wb.y - wa.y) * ax.y + (wb.z - wa.z) * ax.z;
        // turn back toward range and kill spin carrying it further out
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

  // NECK/SPINE CONE PROJECTION (Quest: head caves into torso getting up).
  // The velocity kick in applyBones cannot hold the cone against the get-up
  // servos + floor: measured head-centre 7 cm from chest centre. Rotate the
  // child back onto its cone about the joint, bounded per step (no teleport).
  function coneStop() {
    if (S.sit > 0.5) return;   // seated slouch is legal
    for (const bone of bones) {
      if (bone.name !== 'neck' && bone.name !== 'spine') continue;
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
      // kill spin carrying it further into the fold
      const wb = bone.b.rb.angvel(), wa = bone.a.rb.angvel();
      const rel = (wb.x - wa.x) * c.x / l + (wb.y - wa.y) * c.y / l + (wb.z - wa.z) * c.z / l;
      if (rel < 0) kick(bone.a, bone.b, { x: c.x / l, y: c.y / l, z: c.z / l }, -rel * 0.7);
    }
  }
  // ANKLE PROJECTION: same story - the velocity kick let the foot roll 87 deg
  // during get-up. Bounded rotation back into pitch/roll range, recover/limp
  // only (stance/falling drives own the feet; KO settle owns the floor body).
  function ankleProject() {
    if (S.phase === 'falling') return;
    for (const side of ['L', 'R']) {
      const extra = ctl.limit && ctl.limit['an' + side] ? ctl.limit['an' + side] : 0;
      if (extra >= 0.5) continue;                       // broken ankle goes where it goes
      const shin = bodies.get('shin' + side), foot = bodies.get('foot' + side);
      if (!shin || !foot) continue;
      if (ctl.foot && ctl.foot[side] && ctl.foot[side].swing) continue;
      const bone = linkOf.get('foot' + side);
      const a = ankleAngles(side);
      if (!a || !bone) continue;
      const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
      const m = S.phase === 'stance' ? 0.30 : 0;   // walking feet roll through; only gross twists project
      const pitch = clamp(a.pitch, ANKLE.plantar - m, ANKLE.dorsi + m);
      const roll = clamp(a.roll, -ANKLE.roll - m, ANKLE.roll + m);
      const yaw = clamp(a.yaw, -0.45 - m, 0.45 + m);
      if (pitch === a.pitch && roll === a.roll && yaw === a.yaw) continue;
      // relative orientation rebuilt from clamped pitch/roll/yaw
      // (qr = Ry(-yaw) * Rx(pitch) * Rz(roll), signs measured)
      const qx = { x: Math.sin(pitch/2), y: 0, z: 0, w: Math.cos(pitch/2) };
      const qz = { x: 0, y: 0, z: Math.sin(roll/2), w: Math.cos(roll/2) };
      const qy = { x: 0, y: Math.sin(-yaw/2), z: 0, w: Math.cos(yaw/2) };
      const qrT = qMul(qy, qMul(qx, qz));
      const qTarget = qMul(shin.rb.rotation(), qrT);
      const qc = qMul(qTarget, qConj(foot.rb.rotation()));
      let ang = 2 * Math.acos(Math.max(-1, Math.min(1, Math.abs(qc.w))));
      if (ang < 1e-4) continue;
      const sgn = qc.w < 0 ? -1 : 1;
      const sl = Math.hypot(qc.x, qc.y, qc.z) || 1;
      const ax = { x: sgn * qc.x / sl, y: sgn * qc.y / sl, z: sgn * qc.z / sl };
      turnAbout(foot, bone.self, ax, Math.min(ang, S.phase === 'limp' ? 0.035 : 0.18), true); // KO: ease ankle into range, no spin kick
    }
  }

  // ---- swing-twist limits + anti-stretch projection -------------------------
  // Approximate segment inertia (capsule about its centre). Limit corrections
  // are split between parent and child by inverse inertia, like a real joint
  // impulse: the light segment moves, the trunk barely does. The old kick()
  // moved the child by k and the parent by a flat 0.4k whatever the masses,
  // so a wrist correction shoved the forearm and a spine correction barely
  // touched the pelvis it needed to move.
  const inertiaOf = (b) => b.spec.mass *
    ((b.spec.hh || 0.05) * (b.spec.hh || 0.05) + 0.5 * (b.spec.r || 0.05) * (b.spec.r || 0.05) + 0.01);
  // PD limit kick: drive the RELATIVE angular rate along `axis` (the direction
  // that reduces the violation) toward kp*over rad/s. Proportional on the
  // angle past the limit, derivative on the relative rate already there, so
  // it is critically damped by construction and cannot rubber-band: a joint
  // arriving fast is braked, a joint held past range is walked back at a
  // bounded rate, and neither gains energy.
  function pdKick(a, b, axis, over, kp, cap, minShareB) {
    const wb = b.rb.angvel(), wa = a.rb.angvel();
    const rel = (wb.x - wa.x) * axis.x + (wb.y - wa.y) * axis.y + (wb.z - wa.z) * axis.z;
    let d = kp * over - rel;
    d = Math.max(-cap * 0.6, Math.min(cap, d));
    if (Math.abs(d) < 1e-4) return;
    const ia = 1 / inertiaOf(a), ib = 1 / inertiaOf(b);
    let shareB = ib / (ia + ib);
    shareB = Math.max(minShareB || 0.55, Math.min(0.96, shareB));   // parent share capped: the root stays put
    const shareA = 1 - shareB;
    b.rb.setAngvel({ x: wb.x + axis.x * d * shareB, y: wb.y + axis.y * d * shareB, z: wb.z + axis.z * d * shareB }, true);
    a.rb.setAngvel({ x: wa.x - axis.x * d * shareA, y: wa.y - axis.y * d * shareA, z: wa.z - axis.z * d * shareA }, true);
  }
  // swing/twist decomposition of a spherical bone: swing = cone angle of the
  // child's long axis in the parent frame vs its directional limit; twist =
  // rotation about that axis (2*atan2(qr.y, qr.w) is the swing-twist split
  // for a Y long axis). Rest pose is identity-relative for every spherical
  // joint here (guard arms are pure X rotations), so no rest offset is needed.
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
    return { qa, qb, v, swing, twist, lim, tlim, extra,
      over: swing - lim, overTwist: Math.abs(twist) - tlim };
  }
  // pre-step: soft band + hard PD on swing and twist, so the solver never
  // receives a joint already travelling through its limit (tunnelling is how
  // a 120 Hz step turns a limit into a suggestion).
  function swingTwistPD(bone) {
    const st = swingTwistOf(bone);
    bone.overSwing = Math.max(0, st.over);
    bone.overTwist = Math.max(0, st.overTwist);
    // v17: a dislocated joint (extra 0.30) keeps its limits; only a fully broken joint
    // (extra >= 0.95) is exempt. A dislocated shoulder used to skip swingTwistPD and
    // windmill forever; now it has a tighter spin rail and still hits the limit cone.
    const db = axisOf(bone.b.rb.rotation(), { x: 0, y: 0, z: 0 });
    // relative rate cap: a held body exempted every limb from the spin rails,
    // so a free wrist could spin 18 rad/s against its forearm and tunnel
    // through any limit in one step. What a joint cannot do is spin FAST
    // RELATIVE to its parent; whole-body rotation is untouched.
    {
      const wb0 = bone.b.rb.angvel(), wa0 = bone.a.rb.angvel();
      const rx = wb0.x - wa0.x, ry = wb0.y - wa0.y, rz = wb0.z - wa0.z;
      const rl = Math.hypot(rx, ry, rz);
      const hurt = st.extra > 0.2;
      const relCap = hurt ? (bone.name === 'sh' ? 5.0 : 7.0)
        : bone.name === 'neck' ? 30 : bone.name[0] === 's' || bone.name[0] === 'h' ? 20 : 15;
      if (rl > relCap) pdKick(bone.a, bone.b,
        { x: -rx / rl, y: -ry / rl, z: -rz / rl }, 0, 0, (rl - relCap) * (hurt ? 0.9 : 0.7), 0.85);
    }
    if (st.extra >= 0.95) return;                   // fully broken joint: position limits exempt
    if (bone.name === 'spine' && S.sit > 0.5) return;   // seated slouch is legal
    const limp = S.phase === 'limp';
    const kpK = (limp ? 0.4 : 1) * (S.held || S.yanked ? 1.3 : 1);
    if (true) {
      const soft = 0.25;
      if (st.over > -soft) {
        // correction axis: rotate db back toward the limit cone surface
        const h = Math.hypot(st.v.x, st.v.z);
        const sl = Math.sin(st.lim), cl = Math.cos(st.lim);
        const t = h > 1e-4
          ? { x: sl * st.v.x / h, y: cl, z: sl * st.v.z / h }
          : { x: sl, y: cl, z: 0 };
        const tw = rotVec(st.qa, t);
        const c = V.cross(db, tw), l = Math.hypot(c.x, c.y, c.z);
        if (l > 1e-6) {
          const axis = { x: c.x / l, y: c.y / l, z: c.z / l };
          if (st.over > 0) pdKick(bone.a, bone.b, axis, st.over, 26 * kpK, 14);
          else if (!limp && bone.name[0] !== 'a' && bone.name[0] !== 'h' && bone.name !== 'spine')
            pdKick(bone.a, bone.b, axis, st.over + soft, 7, 5);   // ligament band (not hip/spine: it braked the step swing)
        }
      }
    }
    // twist: soft band, hard PD, and a relative twist-rate cap so one step
    // cannot tunnel through the whole twist range
    const wb = bone.b.rb.angvel(), wa = bone.a.rb.angvel();
    const relTwist = (wb.x - wa.x) * db.x + (wb.y - wa.y) * db.y + (wb.z - wa.z) * db.z;
    const rateCap = bone.name === 'neck' ? 30 : 22;
    if (Math.abs(relTwist) > rateCap) {
      const sgn = Math.sign(relTwist);
      pdKick(bone.a, bone.b, { x: -sgn * db.x, y: -sgn * db.y, z: -sgn * db.z },
        0, 0, (Math.abs(relTwist) - rateCap) * 0.6, 0.85);
    }
    if (st.overTwist > -0.2) {
      const sgn = Math.sign(st.twist) || 1;
      const axis = { x: -sgn * db.x, y: -sgn * db.y, z: -sgn * db.z };
      if (st.overTwist > 0) pdKick(bone.a, bone.b, axis, st.overTwist, 26 * kpK, 14);
      else if (!limp) pdKick(bone.a, bone.b, axis, st.overTwist + 0.2, 7, 5);
    }
  }
  // post-step: bounded positional projection back onto the limit surface,
  // rotating the child about its joint anchor. This is the guarantee the
  // renderer sees; the bound (<=0.18 rad/step) is what keeps it from reading
  // as a teleport, and a limp KO body gets the smallest bound so the flop
  // still flops - it just stops where a real neck/shoulder/hip stops.
  function swingTwistProject() {
    // a KO body already down: projection must not ratchet him around the
    // floor (rotating a limb into the boards pops the pelvis round through
    // the joint chain - measured 28 rad of pelvis yaw in ko_spin_test).
    // Gentle bound, no half-excess bonus; the settle damping owns him.
    const settled = S.phase === 'limp' && (S.downT > 0 || S.dead) && !S.held && !S.yanked && isDown();
    for (let pass = 0; pass < 2; pass++) for (const bone of (pass ? [...bones].reverse() : bones)) {
      if (!bone.st) continue;
      // light distal joints still unfold fully when settled (a wrist folded
      // under the body at 130 deg past range is the bug, not the flop);
      // trunk/proximal joints get the gentle bound that stops the ratchet
      const distal = /^(wr|an)/.test(bone.name) || bone.name === 'neck';
      const maxProj = settled && !distal ? 0.04
        : S.held || S.yanked ? 0.18 : S.phase === 'limp' ? 0.09 : 0.14;
      const bonus = settled && !distal ? 0.08 : 0.5;
      // settled: rotation may not move the segment centre down into the
      // floor (that penetration pop is the ratchet); it can still unfold
      const free = !settled;
      const st = swingTwistOf(bone);
      if (st.extra >= 0.95) continue;               // only a fully broken joint ignores the limit cone
      if (bone.name === 'spine' && S.sit > 0.5) continue;
      const db = axisOf(bone.b.rb.rotation(), { x: 0, y: 0, z: 0 });
      if (st.overTwist > 0.002) {
        const sgn = Math.sign(st.twist) || 1;
        turnSubtree(bone.b, bone.self, db, -sgn * Math.min(st.overTwist, maxProj + st.overTwist * bonus), free);
      }
      if (st.over > 0.002) {
        const st2 = swingTwistOf(bone);
        const db2 = axisOf(bone.b.rb.rotation(), { x: 0, y: 0, z: 0 });
        const h = Math.hypot(st2.v.x, st2.v.z);
        const sl = Math.sin(st2.lim), cl = Math.cos(st2.lim);
        const t = h > 1e-4
          ? { x: sl * st2.v.x / h, y: cl, z: sl * st2.v.z / h }
          : { x: sl, y: cl, z: 0 };
        const tw = rotVec(st2.qa, t);
        const c = V.cross(db2, tw), l = Math.hypot(c.x, c.y, c.z);
        if (l > 1e-6) turnSubtree(bone.b, bone.self,
          { x: c.x / l, y: c.y / l, z: c.z / l }, Math.min(st2.over, maxProj + st2.over * bonus), free);
      }
    }
  }
  // ANCHOR PROJECTION (anti-stretch): close any joint-anchor gap over 4 mm,
  // split by inverse mass (parent share capped so the root is not dragged by
  // its own chest), Gauss-Seidel root-to-leaf, and remove the separating
  // anchor velocity so the gap does not simply reopen next step. Runs for
  // EVERY bone including a held/yanked arm - that grab is exactly when the
  // old code skipped arms and measured a 12 cm wrist gap. The parent moving
  // toward the child is what drags the body after a grabbed limb.
  function projectAnchors(iters) {
    const settled = S.phase === 'limp' && (S.downT > 0 || S.dead) && !S.held && !S.yanked && isDown();
    for (let iter = 0; iter < iters; iter++)
    for (const bone of (iter % 2 ? [...bones].reverse() : bones)) {
      const pa = bone.a.rb.translation(), qa = bone.a.rb.rotation();
      const pb = bone.b.rb.translation(), qb = bone.b.rb.rotation();
      const ra = rotVec(qa, bone.par), rb = rotVec(qb, bone.self);
      const gx = (pa.x + ra.x) - (pb.x + rb.x);
      const gy = (pa.y + ra.y) - (pb.y + rb.y);
      const gz = (pa.z + ra.z) - (pb.z + rb.z);
      const g = Math.hypot(gx, gy, gz);
      const tol = 0.004;
      if (g <= tol) continue;
      const corr = (g - tol) * (settled ? 0.45 : 0.85) / g;   // settled KO: no floor ratchet (see swingTwistProject)
      // Group closure (see ANCHOR GROUPS), split by group mass so the COM
      // does not move. A planted foot is the ground anchor, not the thing
      // that moves: closing an ankle gap by lifting the foot kept both
      // feet hovering ~12 cm through a walk, so whichever group holds the
      // only planted foot stays and the other group comes to it. Both
      // feet down is over-constrained for rigid groups (either closure
      // slips a planted foot), so double support keeps the old endpoint
      // closure, which never moves a foot directly except the ankle's own
      // protected share.
      const plantedFoot = (side) => {
        if (S.phase !== 'stance' || S.held || S.yanked || S.hitT > 0) return null;
        const f = ctl.foot && ctl.foot[side];
        if (f && f.swing) return null;
        const fb = bodies.get('foot' + side);
        return fb.rb.translation().y - pose.y < 0.17 ? fb : null;
      };
      const pL = plantedFoot('L'), pR = plantedFoot('R');
      const subPlant = bone.sub.some((x) => x === pL || x === pR);
      const restPlant = bone.rest.some((x) => x === pL || x === pR);
      let shareB, groupMove = !(subPlant && restPlant);
      if (groupMove) {
        shareB = bone.mRest / (bone.mSub + bone.mRest);
        if (subPlant) shareB = 0.05;
        else if (restPlant) shareB = 0.95;
      } else {
        const ma = bone.a.spec.mass, mb = bone.b.spec.mass;
        shareB = Math.max(0.80, Math.min(0.95, ma / (ma + mb)));
        if (bone.name[0] === 'a' && bone.name[1] === 'n') shareB = 0.05;
      }
      const shareA = 1 - shareB;
      // No floor guard: when both segments lie on the floor a vertical gap
      // is only closable by translation through the floor plane (the real
      // fix, rotation, is the solver's next step). Guarding it left the gap
      // unsatisfiable and the joint impulse flung the limb next step -
      // measured 8.7 cm residual in one fall impact. A capsule a centimetre
      // into the floor for one step is invisible; a detached shin is not.
      const dxB = gx * corr * shareB, dyB = gy * corr * shareB, dzB = gz * corr * shareB;
      const dxA = -gx * corr * shareA, dyA = -gy * corr * shareA, dzA = -gz * corr * shareA;
      if (groupMove) {
        for (const x of bone.sub) { const p = x.rb.translation(); x.rb.setTranslation({ x: p.x + dxB, y: p.y + dyB, z: p.z + dzB }, true); }
        for (const x of bone.rest) { const p = x.rb.translation(); x.rb.setTranslation({ x: p.x + dxA, y: p.y + dyA, z: p.z + dzA }, true); }
      } else {
        bone.b.rb.setTranslation({ x: pb.x + dxB, y: pb.y + dyB, z: pb.z + dzB }, true);
        bone.a.rb.setTranslation({ x: pa.x + dxA, y: pa.y + dyA, z: pa.z + dzA }, true);
      }
      if (iter === 0 && !settled) {
        // separating anchor velocity along the gap: remove most of it, split
        // by the same shares, or the solver re-stretches what we just closed
        const nx = gx / g, ny = gy / g, nz = gz / g;
        const va = bone.a.rb.linvel(), wa = bone.a.rb.angvel();
        const vb = bone.b.rb.linvel(), wb = bone.b.rb.angvel();
        const vax = va.x + wa.y * ra.z - wa.z * ra.y, vay = va.y + wa.z * ra.x - wa.x * ra.z, vaz = va.z + wa.x * ra.y - wa.y * ra.x;
        const vbx = vb.x + wb.y * rb.z - wb.z * rb.y, vby = vb.y + wb.z * rb.x - wb.x * rb.z, vbz = vb.z + wb.x * rb.y - wb.y * rb.x;
        const sep = -((vbx - vax) * nx + (vby - vay) * ny + (vbz - vaz) * nz);   // >0 = pulling apart
        if (sep > 0) {
          const k = sep * 0.8;
          bone.b.rb.setLinvel({ x: vb.x + nx * k * shareB, y: vb.y + ny * k * shareB, z: vb.z + nz * k * shareB }, true);
          bone.a.rb.setLinvel({ x: va.x - nx * k * shareA, y: va.y - ny * k * shareA, z: va.z - nz * k * shareA }, true);
        }
      }
    }
  }

  // PLANTED-FOOT PIN (static friction the solver cannot give him): the root
  // harness carries most of his weight, so a planted foot is lightly loaded
  // and floor friction cannot hold it against the leg chain as the pelvis
  // travels over it. The velocity servo in applyRoot cannot fix that - the
  // joint solver drags the foot ~17 mm a step in POSITION whatever velocity
  // it was given (measured: foot vz +2.65 toward its plant while its z
  // moved -2 m/s, sole through the floor; gait drag 5.26 m over a 6.9 m
  // walk, raising servo gain/friction made it worse). So, like the anchor
  // and swing-twist projections, the planted foot is projected back onto
  // its plant spot in finish(), bounded per step: horizontal spot, sole
  // height, and flat orientation about the ankle (a dragged foot otherwise
  // toe-stands at -58 deg pitch, centre 12 cm up, and never plants).
  // Horizontal velocity is killed: that is what static friction does.
  // Locomotion only (walking/walkTo): stance, never the swing foot, never
  // while held/yanked, and a hit, disturbance or body-shot hunker lets
  // the feet shuffle/step back instead of nailing him down (FAILURE 5).
  function plantProject(dt) {
    if (S.phase !== 'stance' || S.held || S.yanked || S.hitT > 0) return;
    const e = brain && brain.E;
    const locomoting = ctl.walkTo || (e && e.walking);
    if (!locomoting || (S.kneel || 0) > 0.02 || (ctl.kneel || 0) > 0.02) return;
    if (e && (e.disturbedT > 0 || e.bodyShot)) return;
    const cap = 0.025 * Math.max(0.5, Math.min(2, dt / FIXED));
    for (const side of ['L', 'R']) {
      const fo = ctl.foot && ctl.foot[side];
      if (fo && fo.swing) continue;                 // stepping foot travels
      if (ctl.free['foot' + side]) continue;        // broken leg hangs free
      const tgt = S.plant[side] || fo;
      if (!tgt) continue;
      const foot = bodies.get('foot' + side);
      const fp = foot.rb.translation();
      if (fp.y - pose.y > 0.17) continue;           // airborne: no friction
      const dx = tgt.x - fp.x, dz = tgt.z - fp.z;
      const d = Math.hypot(dx, dz);
      // GAIT: a heel-strike / toe-off foot is pitched, so its centre rides
      // higher than flat (heel contact centre ~7 cm). Pinning it to the
      // flat 4.5 cm and rotating it flat in one step was a pitch snap and
      // a centre drag; pin to the pitched centre height instead.
      const roll = (fo && fo.roll) || 0;
      const dy = (pose.y + 0.045 * ST + 0.10 * ST * Math.abs(Math.sin(roll))) - fp.y;
      if (d < 1e-4 && Math.abs(dy) < 1e-4) continue;
const k = Math.min(0.7, cap / Math.max(d, 1e-4));   // 1 cm deadband measured worse (drag 1.12->1.32): foot wandered then snapped back
      const ky = Math.min(0.7, cap / Math.max(1e-4, Math.abs(dy)));
      foot.rb.setTranslation({ x: fp.x + dx * k, y: fp.y + dy * ky, z: fp.z + dz * k }, true);
      const v = foot.rb.linvel();
      foot.rb.setLinvel({ x: v.x * 0.2, y: v.y, z: v.z * 0.2 }, true);
      // planted foot: rotate toward pose-yaw + asked pitch about the ankle
      // (flat when roll is 0; heel-strike toe-up / toe-off heel-up kept)
      const bone = linkOf.get('foot' + side);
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
      // DOPAMINE: a broken or dislocated joint goes past where a sound one stops
      const extra = ctl.limit && ctl.limit[bone.name] ? ctl.limit[bone.name] : 0;
      const lim = bone.limit + extra;
      bone.over = 0;
      if (bone.st) {
        // spherical joint: directional swing cone + twist limit, PD-held
        // (soft ligament band inside the limit, hard PD past it). A shoulder
        // forced past its cone still builds strain (dislocation, Maya fix 2).
        swingTwistPD(bone);
        // twist past range is a load too (kimura): without this the twist
        // limit absorbed the crank silently and the shoulder never reported
        if (bone.name[0] === 's' && bone.name[1] === 'h')
          bone.over = Math.max(bone.overSwing || 0, bone.overTwist || 0);
      }
      // hinge: no folding the wrong way or sideways, unless the joint is already gone
      const h = HINGE[bone.name];
      // (not while the get-up is being eased through: that blend moves every bone itself)
      if (h && bone.rigid) {
        // fold and sideways, split out of the relative rotation about the parent's X and Z.
        // Both are clamped here because the generic joint has no per-axis range. The angle
        // past the clamp is what a lever spends, and that is the number the break code reads
        // (before this, a hard hinge reported 0.00 rad and the lever could not break).
        elbowStop(bone);
      } else if (h && extra < 0.5 && HINGE_GAIN > 0 && !(S.phase === 'recover' && S.riseT > ctl.riseHold && !HINGE_BLEND)) {
        const qa = a.rb.rotation();
        const v = rotVec(qConj(qa), db);              // child's long axis, parent frame
        // bend angle and the direction it bends in, measured round the parent bone.
        // The upper bone may twist (an upper arm turns in its socket, a thigh in the
        // hip), so any bend within 'phi' of the true fold reads as a fold; a bend outside
        // that wedge is the joint going the wrong way and may only reach 'hyp'.
        const th = Math.acos(Math.max(-1, Math.min(1, v.y)));
        const ph = Math.atan2(v.x, h.fold * v.z);
        const oh = th - h.hyp, ol = Math.abs(ph) - h.phi;
        const blendUp0 = S.phase === 'recover' && S.riseT > ctl.riseHold;
        if (oh > 0 && ol > 0) {
          const dTh = oh, dPh = Math.sin(th) * ol;
          const t = { x: v.x, y: v.y, z: v.z };
          let over;
          if (dPh <= dTh) {
            const p2 = Math.sign(ph) * h.phi, st = Math.sin(th);
            t.x = st * Math.sin(p2); t.z = h.fold * st * Math.cos(p2); t.y = Math.cos(th);
            over = dPh;
          } else {
            const st = Math.sin(h.hyp);
            t.x = st * Math.sin(ph); t.z = h.fold * st * Math.cos(ph); t.y = Math.cos(h.hyp);
            over = dTh;
          }
          // (during the eased get-up only a backwards bend is corrected: a sideways
          // correction there fights the blend, which also twists the thigh, and stalls him)
          const skipSide = blendUp0 && dPh <= dTh;
          const tw = rotVec(qa, t);
          const c = V.cross(db, tw);
          const l = Math.hypot(c.x, c.y, c.z);
          if (l > 1e-6 && !skipSide) {
            _axis.x = c.x / l; _axis.y = c.y / l; _axis.z = c.z / l;
            // take away the spin that carries it further
            const wb = b.rb.angvel(), wa = a.rb.angvel();
            const d = (wb.x - wa.x) * _axis.x + (wb.y - wa.y) * _axis.y + (wb.z - wa.z) * _axis.z;
            const blendUp = S.phase === 'recover' && S.riseT > ctl.riseHold;
            if (!blendUp) kick(a, b, _axis, d < 0 ? -d * 0.85 : 0);
            // Maya fix 3: how fast the bone was spinning on past its range when the joint
            // had to stop it (bent backwards only, not sideways). A sharp blow over a fulcrum loads the joint all at once, and
            // that stop (not the angle reached, which the hinge holds down) is the load.
            if (d < 0 && !blendUp && dPh > dTh) bone.jolt = Math.max(bone.jolt || 0, -d);
            // and turn the bone back onto the edge of its range about the joint, so the
            // muscles that aim it cannot hold it the wrong way round. The bone is never
            // moved down by this, so a shin cannot be pushed through the floor.
            // Maya fix 2: while the get-up is eased through, the bone is put straight back
            // on the edge of its range (the blend is taking it to a legal pose anyway)
            // (a faster sideways correction was tried here: it did not lower the sideways
            // knee reading and it deepened the fall's knee fold to 153 deg, so the sideways
            // component keeps the same budget as the backwards one)
            const fix = blendUp && HINGE_BLEND > 1 ? over : Math.min(over, HINGE_GAIN * (h.gain || 1) * FIXED);
            if (fix > 1e-4) turnAbout(b, bone.self, _axis, fix, blendUp && HINGE_BLEND > 2);
            bone.over = over;
          }
        }
      }
      // strain: how hard and how long the joint has been forced past its range
      const o = bone.over;
      // Maya fix 2: his own get-up is not a load. DOPAMINE update 2, FAILURE 3: neither is
      // his own catch in a fall. The falling phase puts both arms out to brace, and the
      // floor stop was breaking an elbow on an ordinary fall (break_test: "an ordinary fall
      // onto his hands breaks nothing"). A joint broken by something else still breaks.
      if (!bone.rigid) {
        // FIX random breaks: a shoulder forced past its cone by his own swing/fall
        // built strain with nobody holding the arm, and that leftover strain could
        // then pop it the moment the arm was grabbed. Strain is a held-lever load
        // only, same gate the rigid hinges use in finish().
        const gripHeld = ctl.gripPart && ctl.gripPart.slice(-1) === bone.name.slice(-1) &&
          /^(uarm|farm|hand)/.test(ctl.gripPart);
        if (gripHeld && o > 0.1 && S.phase !== 'recover' && S.phase !== 'falling') bone.strain = (bone.strain || 0) + (o - 0.1) * FIXED;
        else bone.strain = (bone.strain || 0) * (1 - FIXED * 3);
        bone.peak = Math.max((bone.peak || 0) * (1 - FIXED * 2), o);
      }
      bone.joltNow = bone.jolt || 0; bone.jolt = 0;
    }
  }
  function jointStrain() {
    const out = {};
    for (const bone of bones) if (HINGE[bone.name] || /^sh/.test(bone.name)) out[bone.name] = { over: bone.over || 0, strain: bone.strain || 0, peak: bone.peak || 0, jolt: bone.joltNow || 0, sideSpin: bone.sideSpin || 0 };
    return out;
  }


  // DOPAMINE's aimQ (one direction for both leg bones) is gone: FAILURE 4 replaced it
  // with legIK(), which gives a hip and a knee angle. Only the quaternion product is left.
  const qm = (a, b) => ({
    x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
    w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z
  });
  function applyDrives(dt) {
    // RESIDUAL POLICY: the optional small-correction function runs here, after the
    // behaviour/style brain wrote its targets and before they are driven, and only while
    // he stands. It may only write ctl.residual and small ctl drive offsets.
    if (S.phase === 'stance' && residualFn) residualFn(dt);
    // PART 2 (upd2 handoff): a man in tonic posturing is not limp. While the seizure is
    // on (dopamine.js sets ctl.seizure) it owns the limbs, so the limp muscle table and
    // the limp leg skip must not flatten him.
    const seiz = ctl.seizure && ctl.seizure.t > 0 ? ctl.seizure : null;
    const limp = S.phase === 'limp' && !seiz;
    // FAILURE 3: leg muscle fades through the fall instead of dropping to zero, so the
    // knees fold under him. A limp body (knockout, death) still has no muscle, by design.
    const falling = S.phase === 'falling';
    const fallK = falling ? Math.max(0.12, 1 - (S.fallT || 0) / 0.45) : 1;
    // FAILURE 4: the leg targets are an IK solution from the hip to the foot, not a
    // world point per body. One knee, always bent forward.
    // HANDOFF E: carried legs use legIK's folded trailing targets above.
    const legT = { L: limp ? null : legIK('L'), R: limp ? null : legIK('R') };
    // FAILURE 7 (upd2 handoff): the get-up stages. The pelvis heights alone made the
    // get-up read as a rise; these are the limb targets for each stage, so he rolls, comes
    // up on his hands, plants a foot and then stands. dopamine.js times the stages.
    const stage = getupStageId();
    // how high the head really is, in his own frame: the get-up stages need it
    const headRel = (bodies.get('head').rb.translation().y - pose.y) / ST;
    for (const b of list) {
      const spec = b.spec;
      const isLeg = /^(thigh|shin|foot)/.test(spec.id);
      const isArm = /^(uarm|farm|hand)/.test(spec.id);
      // DOPAMINE: limp is no longer all-or-nothing; the arms can still brace or crawl
      let muscle = limp ? (ctl.limpMotor ? (ctl.limpMotor[spec.id] || 0) : 0)
        : (ctl.motor[spec.id] !== undefined ? ctl.motor[spec.id] : 1);
      if (falling && isLeg) muscle = Math.max(muscle, fallK);
      // KO fall: muscle fades with the collapse and does not come back
      // mid-tumble (weaken recovery below is stance/recover only)
      if (falling && (S.downT > 0 || S.dead))
        muscle *= Math.max(0.10, 0.55 - (S.fallT || 0) * 0.55);
      // FIX knees buckle / head caves getting up: leg and neck muscle had no floor
      // during recover, so knees folded sideways under the rising pelvis and the
      // head sank into the chest. Stage muscle floors keep the chain honest.
      if (stage && isLeg) muscle = Math.max(muscle, stage === 'roll' ? 0.5 : stage === 'all4' ? 0.8 : 0.9);
      if (stage && (spec.id === 'head' || spec.id === 'chest')) muscle = Math.max(muscle, 0.75);
      if (stage && stage !== 'rise' && isArm) muscle = Math.max(muscle, 0.85);   // arms plant and push, not guard
      // FAILURE 2: a standing man you drag keeps his legs; his upper body softens a bit
      if (S.yanked && !S.held && !isLeg) muscle *= 0.6;
      // PASSIVE COMPLIANCE: a limp body keeps 3% of its PD stiffness, not zero.
      if (limp && !seiz && !S.held && !S.yanked)
        muscle = cfg.passiveCompliance != null ? cfg.passiveCompliance : PASSIVE_COMPLIANCE;
      // FRACTURE DANGLE: a fractured limb runs at 0.04x compliance.
      const dangle = ctl.dangle && ctl.dangle[spec.id] !== undefined ? ctl.dangle[spec.id] : null;
      if (seiz) {
        // rigid: arms lock out, legs stiffen and lift, the trunk and neck go firm
        const want = isArm ? 1 : isLeg ? 0.8 : spec.id === 'chest' ? 0.7 : spec.id === 'head' ? 0.6 : muscle;
        muscle = Math.max(muscle, want);
      }
      // A fractured limb is disabled: its cap is the 0.04x dangle compliance, applied
      // after every other muscle override (get-up floors, seizure, grabbed torso).
      if (dangle !== null) muscle = Math.min(muscle, dangle);
      const legSide = /^(thigh|shin)/.test(spec.id) ? spec.id.slice(-1) : null;
      const lt = legSide ? legT[legSide] : null;
      // BONELAB/LiteLoco StepAnkleBend: the ankle rolls through a step. dopamine.js
      // writes the roll (toe down at push-off, toe up to clear, heel first on landing)
      // and it becomes an offset on the foot's own target.
      const footSide = spec.id === 'footL' ? 'L' : spec.id === 'footR' ? 'R' : null;
      const fo = footSide && ctl.foot ? ctl.foot[footSide] : null;
      let target = b.qT;
      if (fo && fo.roll) target = qMul(b.qT, quatFromAxisAngle({ x: 1, y: 0, z: 0 }, fo.roll));
      // GAIT ankle: while a foot swings (or holds a heel-strike pitch) the
      // ankle drive stays strong. A soft ankle let the leg chain flip the
      // foot toe-down ~65 deg mid-swing: centre 20 cm up, toe landing.
      // Broken/free ankles and a landing hit are exempt.
      if (footSide && fo && fo.walk && (fo.swing || fo.roll) && S.phase === 'stance' && S.hitT <= 0 &&
          !(ctl.free && ctl.free[spec.id]) &&
          !((ctl.limit && ctl.limit['an' + footSide] || 0) >= 0.5))
        muscle = Math.max(muscle, 0.9);
      if (lt) {
        const dir = spec.id[0] === 't' ? lt.thighDir : lt.shinDir;
        if (S.phase === 'recover') {
          // get-up roll: keep the leg twist with its parent (pelvis for the thigh, thigh
          // for the shin). A world-yaw twist fought the hip twist limit while he rolled
          // over and flipped the leg around its own axis.
          const parB = spec.id[0] === 't' ? bodies.get('pelvis') : bodies.get('thigh' + legSide);
          const pQ = parB ? parB.rb.rotation() : yawQ;
          const lv = rotVec(qConj(pQ), dir);
          target = qm(qMul(pQ, quatDownTo(lv.x, lv.y, lv.z)), b.qT0);
        } else {
          // YAW FIX: quatDownTo() alone gives the bone the TWIST of a man facing yaw 0. At any
          // other heading the knee hinge was twisted off his facing, the knee stops fought it
          // and both legs lifted and splayed 40 cm off his hips (he stood fine only at yaw 0,
          // which is why he worked in the test scene and fell apart in a real game where
          // characters turn). Solve the direction in his own frame, then turn it by his yaw.
          const cy = Math.cos(pose.yaw), sy = Math.sin(pose.yaw);
          const lxd = dir.x * cy - dir.z * sy, lzd = dir.x * sy + dir.z * cy;
          target = cfg.legYawFix === false ? qm(quatDownTo(dir.x, dir.y, dir.z), b.qT0) : qm(qMul(yawQ, quatDownTo(lxd, dir.y, lzd)), b.qT0);
        }
      } else if (limp && legSide) {
        // limp legs follow the body, not the world-upright pose: the writhe/crawl
        // motor used to straighten both thighs toward standing while he lay on the
        // floor, lifting the legs up over his head before the get-up began.
        const parB = spec.id[0] === 't' ? bodies.get('pelvis') : bodies.get('thigh' + legSide);
        const pQ = parB ? parB.rb.rotation() : yawQ;
        target = qMul(pQ, b.qT0);
      }
      // PART 2: the fencing pose. One arm extends (straight elbow, wrist flexed), the
      // other flexes across the face. Which arm is extended is random per KO, because the
      // published videos show both ipsilateral and contralateral posturing.
      if (seiz && isArm) {
        const sgn = spec.id.endsWith('L') ? 1 : -1;
        const ext = (seiz.asym > 0) === (sgn > 0);
        const dir = spec.id[0] === 'u'
          ? (ext ? { x: 0.34 * sgn, y: 0.62, z: -0.70 } : { x: 0.62 * sgn, y: 0.22, z: -0.75 })
          : spec.id[0] === 'f'
            ? (ext ? { x: 0.10 * sgn, y: 0.95, z: -0.28 } : { x: -0.62 * sgn, y: 0.42, z: 0.66 })
            : { x: 0.05 * sgn, y: 0.55, z: -0.83 };      // wrist flexed (a curled fist)
        // FIX get-up hands: qT0 for an arm is the GUARD orientation (farm
        // rotX 2.65), so composing the direction with it drove the hand back
        // to guard height - hands never planted in any get-up stage. A
        // direction target is yaw only; the leg IK is unaffected (identity qT0).
        target = qMul(yawQ, quatDownTo(dir.x, dir.y, dir.z));
      }
      // FAILURE 7: the arm part of each get-up pose. The arms hang down at rest, so a
      // direction is all the target needs (the same idea as the leg IK).
      if (stage && isArm) {
        const sgn = spec.id.endsWith('L') ? 1 : -1;
        const u = spec.id[0] === 'u', f = spec.id[0] === 'f';
        let dir = null;
        if (stage === 'roll') {
          dir = u ? { x: 0.30 * sgn, y: -0.70, z: -0.60 }
            : f ? { x: 0.40 * sgn, y: -0.55, z: -0.70 } : { x: 0.20 * sgn, y: -0.60, z: -0.75 };
        } else if (stage === 'all4') {
          // near-vertical: a forward-angled arm is too short to reach the
          // floor from the shoulder, hands hovered 20-30 cm up
          dir = u ? { x: 0.10 * sgn, y: -0.95, z: -0.30 }
            : f ? { x: 0.04 * sgn, y: -0.99, z: -0.12 } : { x: 0.03 * sgn, y: -0.95, z: -0.30 };
        } else if (stage === 'plant') {
          // left hand stays on the floor, right hand presses DOWN on the
          // raised right knee (was farm/hand up = guard, hand at 1.0 m)
          const down = sgn > 0;
          dir = u ? (down ? { x: 0.14 * sgn, y: -0.92, z: -0.35 } : { x: 0.25 * sgn, y: -0.45, z: -0.85 })
            : f ? (down ? { x: 0.05 * sgn, y: -0.98, z: -0.18 } : { x: 0.15 * sgn, y: -0.15, z: -0.97 })
              : (down ? { x: 0.04 * sgn, y: -0.92, z: -0.38 } : { x: 0.08 * sgn, y: -0.55, z: -0.82 });
        } else if (stage === 'rise') {
          // ARMS OVER THE HEAD: this stage brings the guard up, but his head is still bowed
          // at that point, so the hands rose past it (probe_arms: 1.3 s per knockdown).
          // The guard comes up only when the head is up; before that the hands stay low.
          const up = headRel > 1.45;
          dir = u ? { x: 0.40 * sgn, y: -0.55, z: -0.73 }
            : f ? (up ? { x: 0.30 * sgn, y: 0.62, z: -0.72 } : { x: 0.30 * sgn, y: 0.30, z: -0.90 })
              : (up ? { x: 0.10 * sgn, y: 0.80, z: -0.59 } : { x: 0.10 * sgn, y: 0.45, z: -0.88 });
        }
        if (dir) target = qMul(yawQ, quatDownTo(dir.x, dir.y, dir.z));   // no guard qT0: see seizure note
      }
      // RESIDUAL POLICY: small correction rotation on top of the game's own target.
      // Stance only, and clamped so a trained policy can never ask for a big pose change.
      if (S.phase === 'stance' && ctl.residual) {
        const ra = +ctl.residual[spec.id] || 0;
        if (ra) target = qMul(target, quatFromAxisAngle({ x: 1, y: 0, z: 0 }, Math.max(-0.3, Math.min(0.3, ra))));
      }
      const d = qDelta(b.rb.rotation(), target);
      const w = b.rb.angvel();
      // BTN POST: an arm that is posting on the floor needs full strength and speed, not
      // the hit's weaken/tone dip, or the hand arrives after the butt and torso have landed.
      const postArm = !!isArm && !!ctl.handTarget &&
        (S.phase === 'stance' || S.phase === 'falling' || S.phase === 'limp');
      // IMPACT: a heavy hit drops the whole body's tone for a moment, then it comes
      // back. This is the sag that makes a punch read as weight, not just a push.
      let mTone = muscle;
      // HANDOFF E: limb-grabbed torso yields to the pull at pelvis/chest/head.
      if (S.grabbed && S.grabLimb && !S.held && (spec.id === 'pelvis' || spec.id === 'chest' || spec.id === 'head')) mTone *= 0.30;
      let s = mTone * b.weaken * (1 - 0.35 * R.fatigue) * S.tone * (S.held ? 0.25 : 1);
      if (postArm) s = Math.max(s, 0.8);
      const k = Math.min(isLeg ? 60 : 30, spec.kp * 0.2 * cfg.driveScale);        // 1/s, PD slope
      // a muscle has to beat gravity every step, so the drive takes most of the
      // angular velocity, not a little of it. A hit drops `s` and the limb goes
      // loose for that moment, which is what makes the impact read.
      // arms get the softer blend: a stiff arm servo brakes a held crank
      // (kimura) before the shoulder can report it; legs/trunk keep the
      // stiffer blend stance and gait are tuned on
      const blend = Math.min(isArm ? 0.5 : 0.9, k * dt * 8) * s;
      if (blend > 0) {
        const tx = d.x * d.ang * k, ty = d.y * d.ang * k, tz = d.z * d.ang * k;
        const l = Math.hypot(tx, ty, tz);
        const cap = postArm ? 24 : Math.min(spec.tmax * 0.4,
          spec.id === 'head' ? 20 : spec.id === 'chest' || spec.id === 'pelvis' ? 8
          : isLeg ? 24 : 16);   // fastest target spin a muscle may demand, rad/s
        const f = l > cap ? cap / l : 1;
        let nx = w.x + (tx * f - w.x) * blend;
        let ny = w.y + (ty * f - w.y) * blend;
        let nz = w.z + (tz * f - w.z) * blend;
        // PART 2: the tremor. Small, fast, and irregular: 9-12 tonic bursts a second
        // (the seizure's clonic phase), never enough to move a joint past its range.
        if (seiz) {
          const tr = 2.6 * (seiz.gain || 1);
          nx += (RAND() - 0.5) * tr;
          ny += (RAND() - 0.5) * tr * 0.4;
          nz += (RAND() - 0.5) * tr;
        }
        // A rigid joint only lets a segment turn about the joint it hangs from, so
        // the muscle has to turn it there: add the linear velocity that a rotation
        // about that anchor needs, or the joint simply cancels the spin.
        const link = linkOf.get(spec.id);
        if (link) {
          const pa = link.a.rb.translation(), qa = link.a.rb.rotation();
          const ra = rotVec(qa, link.par);
          const p = b.rb.translation();
          const rx = p.x - (pa.x + ra.x), ry = p.y - (pa.y + ra.y), rz = p.z - (pa.z + ra.z);
          const dwx = nx - w.x, dwy = ny - w.y, dwz = nz - w.z;
          const v = b.rb.linvel();
          // the linear speed a turn about the joint needs. It used to be added without a
          // limit: a big angular target (a hard brace, a leg IK snap) turned into metres per
          // second of hand or foot speed and the limb flew. A muscle can only move a segment
          // so fast in one step, so the added speed is capped.
          let ax = dwy * rz - dwz * ry, ay = dwz * rx - dwx * rz, az = dwx * ry - dwy * rx;
          const al = Math.hypot(ax, ay, az), LINK_MAX = 1.8;
          if (al > LINK_MAX) { const s = LINK_MAX / al; ax *= s; ay *= s; az *= s; }
          b.rb.setLinvel({ x: v.x + ax, y: v.y + ay, z: v.z + az }, true);
        }
        b.rb.setAngvel({ x: nx, y: ny, z: nz }, true);
      }
      if (b.weaken < 1 && (S.phase === 'stance' || S.phase === 'recover' ||
          (falling && S.downT <= 0 && !S.dead)))
        b.weaken = Math.min(1, b.weaken + dt * 2.6);
    }
  }

  // BTN POST: drive a posting arm as ONE chain about the shoulder. The per-bone drives
  // gave the upper arm, forearm and hand different world spins; the shoulder/elbow solver
  // cancelled most of it (measured: ~80% lost, the hand was still 20 cm up when the torso
  // landed). Here the whole arm turns rigidly toward the floor point, the elbow unfolds
  // about its hinge, and each bone gets the matching linear velocity, so the solver keeps
  // the motion. The floor stop is still physics: the hand lands on the ground and stops.
  const POST_SPIN = 18, POST_GAIN = 16;
  function postArmDrive() {
    const ht = ctl.handTarget;
    if (!ht) return;
    if (!(S.phase === 'stance' || S.phase === 'falling' || S.phase === 'limp')) return;
    if (S.held || S.yanked || S.grabbed || S.lifted) return;
    if (ctl.seizure && ctl.seizure.t > 0) return;
    const ch = bodies.get('chest');
    if (!ch) return;
    const cp = ch.rb.translation(), cq = ch.rb.rotation(), cv = ch.rb.linvel(), cw = ch.rb.angvel();
    for (const side of [1, -1]) {
      const key = side > 0 ? 'L' : 'R';
      const t = ht[key];
      if (!t) continue;
      const ua = bodies.get('uarm' + key), fa = bodies.get('farm' + key), hd = bodies.get('hand' + key);
      const lf = linkOf.get('farm' + key), lh = linkOf.get('hand' + key);
      if (!ua || !fa || !hd || !lf || !lh) continue;
      // shoulder joint anchor on the chest and its velocity
      const so = rotVec(cq, { x: (side > 0 ? 0.19 : -0.19) * ST, y: 0.17 * ST, z: 0 });
      const sp = { x: cp.x + so.x, y: cp.y + so.y, z: cp.z + so.z };
      const av = { x: cv.x + cw.y * so.z - cw.z * so.y,
                   y: cv.y + cw.z * so.x - cw.x * so.z,
                   z: cv.z + cw.x * so.y - cw.y * so.x };
      // point the whole arm from the shoulder at the floor point
      let dx = t.x - sp.x, dy = t.y - sp.y, dz = t.z - sp.z;
      const dl = Math.hypot(dx, dy, dz) || 1e-4;
      dx /= dl; dy /= dl; dz /= dl;
      const hp = hd.rb.translation();
      let ax = hp.x - sp.x, ay = hp.y - sp.y, az = hp.z - sp.z;
      const al = Math.hypot(ax, ay, az) || 1e-4;
      ax /= al; ay /= al; az /= al;
      const cx = ay * dz - az * dy, cy = az * dx - ax * dz, cz = ax * dy - ay * dx;
      const cl = Math.hypot(cx, cy, cz);
      const ang = Math.acos(Math.max(-1, Math.min(1, ax * dx + ay * dy + az * dz)));
      let Wx = 0, Wy = 0, Wz = 0;
      if (cl > 1e-4 && ang > 0.015) {
        const rate = Math.min(POST_SPIN, ang * POST_GAIN);
        Wx = cx / cl * rate; Wy = cy / cl * rate; Wz = cz / cl * rate;
      }
      // elbow: unfold toward a straight arm about the upper arm's hinge axis (local +X)
      const uq = ua.rb.rotation();
      const hx = rotVec(uq, { x: 1, y: 0, z: 0 });
      const vY = rotVec(qMul(qConj(uq), fa.rb.rotation()), { x: 0, y: 1, z: 0 });
      const fold = Math.atan2(vY.z, vY.y);
      const unfold = fold > 0.02 ? Math.min(POST_SPIN, fold * POST_GAIN) : 0;
      const pu = ua.rb.translation();
      const ep = { x: pu.x + rotVec(uq, lf.par).x, y: pu.y + rotVec(uq, lf.par).y, z: pu.z + rotVec(uq, lf.par).z };
      ua.rb.setAngvel({ x: Wx, y: Wy, z: Wz }, true);
      ua.rb.setLinvel({ x: av.x + Wy * (pu.y - sp.y) - Wz * (pu.z - sp.z),
                        y: av.y + Wz * (pu.x - sp.x) - Wx * (pu.z - sp.z),
                        z: av.z + Wx * (pu.y - sp.y) - Wy * (pu.x - sp.x) }, true);
      const ew = { x: Wx - hx.x * unfold, y: Wy - hx.y * unfold, z: Wz - hx.z * unfold };
      const vE = { x: av.x + Wy * (ep.y - sp.y) - Wz * (ep.z - sp.z),
                   y: av.y + Wz * (ep.x - sp.x) - Wx * (ep.z - sp.z),
                   z: av.z + Wx * (ep.y - sp.y) - Wy * (ep.x - sp.x) };
      const pf = fa.rb.translation();
      fa.rb.setAngvel(ew, true);
      fa.rb.setLinvel({ x: vE.x + ew.y * (pf.z - ep.z) - ew.z * (pf.y - ep.y),
                        y: vE.y + ew.z * (pf.x - ep.x) - ew.x * (pf.z - ep.z),
                        z: vE.z + ew.x * (pf.y - ep.y) - ew.y * (pf.x - ep.x) }, true);
      const woff = rotVec(fa.rb.rotation(), lh.par);
      const wp = { x: pf.x + woff.x, y: pf.y + woff.y, z: pf.z + woff.z };
      const vW = { x: vE.x + ew.y * (wp.z - ep.z) - ew.z * (wp.y - ep.y),
                   y: vE.y + ew.z * (wp.x - ep.x) - ew.x * (wp.z - ep.z),
                   z: vE.z + ew.x * (wp.y - ep.y) - ew.y * (wp.x - ep.x) };
      const ph = hd.rb.translation();
      hd.rb.setAngvel(ew, true);
      hd.rb.setLinvel({ x: vW.x + ew.y * (ph.z - wp.z) - ew.z * (ph.y - wp.y),
                        y: vW.y + ew.z * (ph.x - wp.x) - ew.x * (ph.z - wp.z),
                        z: vW.z + ew.x * (ph.y - wp.y) - ew.y * (ph.x - wp.x) }, true);
    }
  }

  // FAILURE 4: the knee only folds one way, and this runs AFTER the muscles. applyBones()
  // corrects a hinge before the drives are written, so a leg IK target that points the
  // shin across the knee could push it back out for the rest of the step. This puts the
  // shin back on the edge of its range at once and kills the spin that took it there.
  const _kneeAxis = { x: 0, y: 0, z: 0 };
  // the fastest the knee guard may spin the shin back onto its range, rad/s
  // 10 was too slow to hold a knee under a real shove: measured 31 deg backwards with the
  // stance held through a 60 N*s hit. 24 holds it without a teleport (velocity only).
  const KEEN = +(globalThis.process?.env?.KEEN ?? 24);
  // turn a body about a world point by ang; the point stays where it is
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
      if (!h || (bone.name !== 'knL' && bone.name !== 'knR')) continue;
      // HANDOFF C: recover is now guarded like stance (forward fold allowed, backward
      // fold rejected); only a limp man has no muscle to fold wrong.
      if (S.phase === 'limp') continue;
      const extra = ctl.limit && ctl.limit[bone.name] ? ctl.limit[bone.name] : 0;
      if (extra >= 0.5) continue;                   // a broken knee goes where it goes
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
        t.x = st * Math.sin(p2); t.z = h.fold * st * Math.cos(p2); t.y = Math.cos(th);
        over = dPh;
      } else {
        const st = Math.sin(h.hyp);
        t.x = st * Math.sin(ph); t.z = h.fold * st * Math.cos(ph); t.y = Math.cos(h.hyp);
        over = dTh;
      }
      const db = rotVec(qb, { x: 0, y: 1, z: 0 });
      const tw = rotVec(qa, t);
      const c = V.cross(db, tw);
      const l = Math.hypot(c.x, c.y, c.z);
      if (l < 1e-6) continue;
      _kneeAxis.x = c.x / l; _kneeAxis.y = c.y / l; _kneeAxis.z = c.z / l;
      const wb = bone.b.rb.angvel(), wa = bone.a.rb.angvel();
      const along = (wb.x - wa.x) * _kneeAxis.x + (wb.y - wa.y) * _kneeAxis.y + (wb.z - wa.z) * _kneeAxis.z;
      if (along < 0) kick(bone.a, bone.b, _kneeAxis, -along);
      // FAILURE 4: turn the shin back onto its range. This used to be an instant turn of
      // the shin AND the foot about the knee point (spinAbout, up to 0.6 rad in one step).
      // That moved the foot up to 25 cm between two frames and threw it at 12 m/s with a
      // 95 rad/s spin: the owner saw the man "fly around and do weird tricks". A hard limit
      // is not worth teleporting a body for, so the correction is now a bounded angular
      // speed that the joints and the solver resolve over the next few frames.
      if (S.phase !== 'stance' && S.phase !== 'falling' && S.phase !== 'recover') continue;
      const wb2 = bone.b.rb.angvel();
      const back = Math.min(KEEN, (over + 0.05) / Math.max(FIXED, 1e-3) * 0.35);
      bone.b.rb.setAngvel({
        x: wb2.x + _kneeAxis.x * back, y: wb2.y + _kneeAxis.y * back, z: wb2.z + _kneeAxis.z * back
      }, true);
      // the foot turns with the shin, or the ankle opens by the same angle (4.4 cm of gap
      // was measured when only the shin was corrected). Velocity, not a teleport.
      const footB = bodies.get('foot' + bone.name.slice(-1));
      if (footB) {
        const wf = footB.rb.angvel(), fb = Math.min(back, KEEN * 0.7);
        footB.rb.setAngvel({ x: wf.x + _kneeAxis.x * fb, y: wf.y + _kneeAxis.y * fb, z: wf.z + _kneeAxis.z * fb }, true);
      }
      S.plant[bone.name.slice(-1)] = null;
    }
  }

  // One gait predicate gates all walking-only balance and posture controllers.
  // Keeping this in the physics owner prevents fight-footwork and ordinary walking
  // from receiving contradictory support rules.
  function isGaitWalking() {
    const e = brain && brain.E;
    return !!(e && e.walking && S.phase === 'stance' && !S.held && !S.grabbed &&
      !S.yanked && !S.lifted && S.hitT <= 0 && (S.balance == null || S.balance > 0.9) &&
      (e.poseSpeed || 0) >= 0.08 && !(e.disturbedT > 0));
  }

  // GAIT LEAD: the brain places a swing foot at the pose spot, and the pose
  // leads the pelvis, so at walk speed the foot landed only ~15 cm ahead of
  // the torso and lifted off ~45 cm behind it - feet perpetually behind
  // him, stride asymmetric, leg stretched at toe-off. At flee/run speed
  // the pelvis lag grew, the target fell behind the torso entirely, and
  // the planted leg held the pelvis back in a crouch (drag, sinking).
  // A running foot lands AHEAD of the torso by an amount that grows with
  // speed, so the swing target (servo and leg IK read the same shifted
  // target) leads the brain's spot along his facing. The planted foot is
  // never shifted: it stays where it landed.
  function gaitFootTarget(side) {
    const fo = ctl.foot && ctl.foot[side];
    if (!fo || !fo.swing || !fo.walk || !isGaitWalking()) return fo;
    // walk speed already lands ahead via the brain's target; the shortfall
    // grows past it, so the lead only pays for speed above a walk
    const lead = Math.min(0.38, 0.95 * Math.max(0, (brain.E.poseSpeed || 0) - 1.15)) * ST;
    return Object.assign({}, fo, {
      x: fo.x - Math.sin(pose.yaw) * lead,
      z: fo.z - Math.cos(pose.yaw) * lead
    });
  }

  function applyBalance() {
    const pelvis = bodies.get('pelvis');
    const up = upOf(pelvis);
    const err = angleTo(up, _up);
    S.tilt = err;
    // BONEWORKS/BONELAB active-ragdoll upright PD: a walking body keeps its
    // pelvis upright over the feet (only a few degrees of forward lean), not
    // pitched 15-20 deg at every heel strike. The old k=7 was too soft for the
    // swing/landing hip torques and the trunk folded at the waist while the
    // chest stayed upright (the "leaning and bending weirdly" look).
    const walkNow = isGaitWalking();
    // Knockdown upright recovery gain is 0.0: while not standing, no upright torque
    // straightens him. Only the stance phase owns balance.
    const uprightGain = S.phase === 'stance' ? 1 : (cfg.knockdownUprightRecoverGain ?? KNOCKDOWN_UPRIGHT_RECOVER_GAIN);
    if (S.phase === 'stance' && err > 1e-4 && S.hitT <= 0) {
      const axis = V.norm(V.cross(up, _up));
      const w = pelvis.rb.angvel();
      const k = (walkNow ? 15 : 7) * cfg.balanceScale * uprightGain;  // 1/s
      const blend = Math.min(0.5, k * FIXED) * (S.phase === 'stance' ? 1 : 0.5);
      pelvis.rb.setAngvel({
        x: w.x + (axis.x * err * k - w.x) * blend,
        // The balance servo owns roll/pitch only; yaw remains a free physical DOF.
        y: w.y,
        z: w.z + (axis.z * err * k - w.z) * blend
      }, true);
    }
    // HANDOFF F: chest/head upright assist over stepping feet (not pelvis-only).
    // Scaled by balance and stance tone; off while carried or limb-grabbed (so the
    // grabbed torso can still rotate toward the hand).
    if (S.phase === 'stance' && !S.held && !S.lifted && !(S.grabbed && S.grabLimb) && S.hitT <= 0) {
      const bal = Math.max(0, Math.min(1, S.balance == null ? 1 : S.balance));
      const bScale = bal * (ctl.stance == null ? 1 : ctl.stance) * (S.grabbed ? 0.5 : 1);
      for (const [id, sideK, half] of [['chest', 1, false], ['head', 0.5, true]]) {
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
      cx += p.x * b.spec.mass; cy += p.y * b.spec.mass; cz += p.z * b.spec.mass;
      m += b.spec.mass;
    }
    cx /= m; cy /= m; cz /= m;
    const fl = bodies.get('footL').rb.translation();
    const fr = bodies.get('footR').rb.translation();
    const sx = (fl.x + fr.x) / 2, sz = (fl.z + fr.z) / 2;
    S.comOffset = Math.hypot(sx - cx, sz - cz);
    S.comY = cy;

    // Weight over the feet: a velocity servo, not a force. A force added every step
    // against the joint springs pumped energy into the body (it walked itself one
    // metre in two seconds with nothing touching it). A bounded velocity target can
    // only ever take energy out, so an untouched man settles.
    if (err < 0.55 && cfg.support !== false && S.hitT <= 0 && S.sit < 0.5) {
      const p = pelvis.rb.translation();
      const v = pelvis.rb.linvel();
      const s = cfg.balanceScale;
      const gain = 2.6 * s, maxV = 1.4 * s;
      const want = (a) => Math.max(-maxV, Math.min(maxV, a * gain));
      // FAILURE 1 (upd2 handoff): the hip servo is not how balance comes back. When the
      // capture point is outside his feet, or your hands are on him, stepping and the
      // root re-anchor do the work. This servo only settles him once they are under him.
      const be = brain && brain.E;
      const cpErr = be && be.cpErr ? be.cpErr : 0;
      // his weight is outside his feet (S.comOffset) as well as outside the capture point:
      // a hip servo cannot fix that, only a step can. Leave him where the drag put him.
      const offFeet = cpErr > 0.04 || S.comOffset > 0.12;
      // HANDOFF F: stepping owns balance while grabbed/yanked/lifted; the hip-over-feet
      // servo must not pin a dragged man or fight the pull.
      const blend = Math.min(0.3, 5 * FIXED) * (offFeet ? 0.15 : 1) * (S.held || S.lifted ? 0 : 1) *
        (S.grabbed ? 0.1 : 1) * (S.yanked ? 0.05 : 1);
      pelvis.rb.setLinvel({
        x: v.x + (want(sx - p.x) - v.x) * blend,
        y: v.y,
        z: v.z + (want(sz - p.z) - v.z) * blend
      }, true);
    }
  }

  // velocity rails: no solver energy explosions. Run before the solver and again after
  // it (see finish()): the solver itself can hand a body 12 m/s and 95 rad/s in one step
  // when a joint is forced, and that is the frame the owner sees as flying.
  // Per-body rails, because a real hit IS fast: a fist travels 8-12 m/s and a knocked head
  // turns at 40+ rad/s for a frame (headsnap_test measures it). What must never happen is a
  // shin, a foot or a hand arriving at those speeds from a servo or a joint: that is the
  // flying the owner sees. So the fast parts keep their speed and the limbs get a low rail.
  const MAX_SPEED = 8, MAX_SPEED_HAND = 12, MAX_SPIN = 18, MAX_SPIN_HEAD = 48, MAX_UP = 3.0;
  // POLISH calm rails: those numbers are for the moment a punch lands, and they were held
  // for the whole fight, so nothing stopped a servo or a joint from whipping a hand at
  // 12 m/s while he was just standing there. That whip is the "weird tricks". A man who
  // has not been hit in the last third of a second, is not held and is not dragged moves
  // like a man: limbs 3.5 m/s, hands 5.5, spin 11, head 18.
  const CALM_SPEED = 3.5, CALM_HAND = 5.5, CALM_SPIN = 11, CALM_SPIN_HEAD = 18;
  // is he actually on the floor yet? KO settle damping must wait for this: applied
  // while he was still falling it capped spin at 0.25 rad/s and braked the fall,
  // so a KO sometimes floated down in slow motion (uppercut read perfect because
  // the launch, not the fall, carried it)
  function isDown() {
    const pelY = bodies.get('pelvis').rb.translation().y - pose.y;
    const headY = bodies.get('head').rb.translation().y - pose.y;
    // or the fall has had its time: a KO propped on furniture still settles
    return pelY < 0.45 * ST || headY < 0.55 * ST || (S.koT || 0) > 1.2;
  }
  function clampVelocities() {
    const calm = S.hitT <= 0 && !S.held && !S.yanked && (ctl.sit || 0) <= 0 && S.sit <= 0.5 && (S.phase === 'stance' || S.phase === 'recover');
    const rising = S.phase === 'recover' && !S.held && !S.yanked;
    const koSettle = S.phase === 'limp' && (S.downT > 0 || S.dead) && !S.held && !S.yanked && isDown();
    // C3a: a held body does not spin like a top (10 rad/s, the limp rail) unless the
    // whole body is actually being swung fast (pelvis speed over 4 m/s or yanked).
    const _hpv = S.held && !S.yanked ? bodies.get('pelvis').rb.linvel() : null;
    const heldSpinCap = _hpv && Math.hypot(_hpv.x, _hpv.y, _hpv.z) < 4 ? 10 : null;
    // YAW CLAMP: a shove or a knockdown may not spin the pelvis about the vertical
    // axis faster than its yaw limit (rad/s).
    {
      const pelYawRb = bodies.get('pelvis');
      let wyMax = 0;
      if (S.phase === 'falling' || (S.phase === 'limp' && !S.held && !S.yanked)) wyMax = cfg.knockdownYawRate;
      else if (S.phase === 'stance' && (S.offT > 0 || S.hitT > 0 || (S.lastImpulse || 0) > 0)) wyMax = cfg.shoveYawRate;
      if (wyMax > 0) {
        const pw = pelYawRb.rb.angvel();
        if (Math.abs(pw.y) > wyMax) pelYawRb.rb.setAngvel({ x: pw.x, y: Math.sign(pw.y) * wyMax, z: pw.z }, true);
      }
    }
    for (const b of list) {
      const id = b.spec.id;
      const fast = /^hand|^farm/.test(id);
      let spinMax = koSettle ? 0.25
        : S.phase === 'limp' && !S.held && !S.yanked ? 10
        : S.phase === 'falling' && !S.held && !S.yanked && id !== 'head' ? 14
        : id === 'head' ? (rising ? 6 : calm ? CALM_SPIN_HEAD : MAX_SPIN_HEAD)
        : id === 'chest' ? (rising ? 3 : calm || S.phase === 'limp' ? 8 : 30)
        : rising ? 3.2 : (calm ? CALM_SPIN : MAX_SPIN);
      if (heldSpinCap && spinMax > heldSpinCap) spinMax = heldSpinCap;
      const v = b.rb.linvel();
      // FIX a NaN velocity (e.g. an impulse missing a component) freezes a body
      // forever and no servo can move it; zero it so the body can recover
      if (!Number.isFinite(v.x + v.y + v.z)) { b.rb.setLinvel({ x: 0, y: 0, z: 0 }, true); b.rb.setAngvel({ x: 0, y: 0, z: 0 }, true); continue; }
      const sp = Math.hypot(v.x, v.y, v.z);
      // a limp, unheld body is never legitimately at fist speed: tighter rail stops
      // solver flings without touching throws (held/yanked keep the full cap)
      const limpCap = S.phase === 'limp' && !S.held && !S.yanked ? 6.5 : Infinity;
      let cap = Math.min(limpCap, fast ? (calm ? CALM_HAND : MAX_SPEED_HAND) : (calm ? CALM_SPEED : MAX_SPEED));
      // a running swing foot legitimately peaks at ~3.5x travel speed; the
      // calm rail capped it at 3.5 m/s, so at run speed it could never get
      // ahead of the torso and landed behind him every step
      if (calm && /^foot/.test(id) && isGaitWalking() && (brain.E.poseSpeed || 0) > 1.5) {
        const fo = ctl.foot && ctl.foot[id.slice(-1)];
        if (fo && fo.swing && fo.walk) cap = Math.max(cap, (brain.E.poseSpeed || 0) * 3.6);
      }
      if (sp > cap) { const s = cap / sp; b.rb.setLinvel({ x: v.x * s, y: v.y * s, z: v.z * s }, true); }
      // nothing in this game sends a body upward off its own feet: a man who is not carried
      // may rise at most MAX_UP, so a servo or a joint cannot launch him. His hands are
      // swung up by throws, so the rail lets them move faster.
      else if (!S.held && !fast && v.y > MAX_UP) b.rb.setLinvel({ x: v.x, y: MAX_UP, z: v.z }, true);
      // v17 windmill rail: a limb on a dislocated / broken joint never spins like a propeller
      {
        const jn = /^uarm/.test(id) ? 'sh' + id.slice(-1) : /^farm/.test(id) ? 'el' + id.slice(-1) : /^hand/.test(id) ? 'wr' + id.slice(-1)
          : /^thigh/.test(id) ? 'hip' + id.slice(-1) : /^shin/.test(id) ? 'kn' + id.slice(-1) : /^foot/.test(id) ? 'an' + id.slice(-1) : null;
        const ex = jn && ctl.limit ? (ctl.limit[jn] || 0) : 0;
        if (ex > 0.2) spinMax = Math.min(spinMax, ex >= 0.95 ? 8 : (jn[0] === 's' ? 4.5 : 6));
      }
      const w = b.rb.angvel();
      const ws = Math.hypot(w.x, w.y, w.z);
      if (ws > spinMax) { const s = spinMax / ws; b.rb.setAngvel({ x: w.x * s, y: w.y * s, z: w.z * s }, true); }
    }
    // POLISH ground rail: a standing man's hips stay at his own hip height. A rigid-joint
    // hit could throw his whole centre of mass up (the probe measured his head at 2.03 m),
    // which is the flying. Only a fall, a carry, a drag or a throw may lift him; the
    // falling phase is how a real knockdown gets off the floor.
    // It holds in every phase but a carry or a drag: a man who is going down has his hips
    // BELOW hip height, so this rail never blocks a fall, and a throw is held or yanked.
    // v18 pickup guard: a grabbed or lifted man is being carried - the standing hip rail
    // must not slam his pelvis back down to hip height (it read as a teleport to the floor)
    if (!S.held && !S.yanked && !S.grabbed && !S.lifted) {
      const pel = bodies.get('pelvis');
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

  // prepare() writes the muscle targets for this tick, finish() reads the result. The
  // caller owns world.step(), so two fighters share one physics step instead of two.
  let brain = null;             // DOPAMINE: the behaviour layer, see dopamine.js
  function setBrain(b) { brain = b; }
  // MOMENTUM FIX (owner: "he falls and slides somewhere / flies away"): every muscle in
  // this rig is a direct velocity write (applyDrives adds up to 1.8 m/s of linear speed to
  // a segment so it turns about its joint, poses steer hands at 1.3-2.6 m/s, the brain adds
  // its own pushes). None of those writes put the equal-and-opposite push on the parent, so
  // each tick they handed the WHOLE body free momentum. On his feet the root servo and the
  // stance soak it up; on the floor it has nowhere to go and he skated 3-5 m across the deck
  // after a single hit (test/lab_fall_probe.mjs). Real muscles are internal forces: they can
  // move limbs relative to each other but cannot move the centre of mass. So while he is
  // going down or lying there, whatever net momentum the controller wrote this tick is taken
  // back out, mass-weighted over every segment. Limb motion, bracing and the fall itself are
  // untouched (gravity, contacts and real hits are not controller writes).
  // on the floor (sitting, kneeling, crawling); a standing 'recover' (hunker-recover,
  // stagger) is locomotion and keeps its own momentum, or he could not step back.
  function lowPelvis() { return (bodies.get('pelvis').rb.translation().y - pose.y) / ST < 0.55; }
  function bodyMomentum() {
    let px = 0, py = 0, pz = 0;
    for (const b of list) { const v = b.rb.linvel(), m = b.mass || (b.mass = b.rb.mass()); px += v.x * m; py += v.y * m; pz += v.z * m; }
    return { x: px, y: py, z: pz };
  }
  function prepare(dt) {
    const conserve = cfg.conserveMomentum !== false && !S.held && !S.lifted && !S.yanked && !S.grabbed &&
      (S.phase === 'falling' || S.phase === 'limp' || (S.phase === 'recover' && lowPelvis()));
    const P0 = conserve ? bodyMomentum() : null;
    S._extJ = null;
    S._tickP = P0;
    prepareInner(dt);
    if (!conserve || S.freeze > 0) return;
    const P1 = bodyMomentum(), ext = S._extJ || { x: 0, y: 0, z: 0 };
    let M = 0; for (const b of list) M += b.mass;
    // recover: he has to push himself up off the floor, so vertical stays his; the sideways
    // skate is still removed. Down/falling: neither sideways nor upward free momentum.
    const ex = (P1.x - P0.x - ext.x) / M, ez = (P1.z - P0.z - ext.z) / M;
    let ey = (P1.y - P0.y - ext.y) / M;
    if (S.phase === 'recover' || ey < 0) ey = 0;
    if (Math.abs(ex) + Math.abs(ey) + Math.abs(ez) < 1e-6) return;
    for (const b of list) { const v = b.rb.linvel(); b.rb.setLinvel({ x: v.x - ex, y: v.y - ey, z: v.z - ez }, true); }
    S.momentumFix = (S.momentumFix || 0) + Math.hypot(ex, ez) * M;
  }
  function prepareInner(dt) {
    // HANDOFF F: detect landing from a carry/lift, set a short stance ramp and a
    // balance cap when dragged hard.
    const liftNow = !!(S.lifted || S.held);
    if (liftNow) S._wasLifted = true;
    else if (S._wasLifted) {
      S._wasLifted = false;
      S.landT = 0.25;
      const pv = bodies.get('pelvis').rb.linvel();
      if (Math.hypot(pv.x, pv.z) > 0.8) S.balance = Math.min(S.balance == null ? 1 : S.balance, 0.6);
    }
    if (S.landT > 0) S.landT = Math.max(0, S.landT - dt);
    // FIX vr parity: freeze/lag/collapse lived only in step(), but vr.js drives
    // many dolls with prepare/world.step/finish, so hit-stop never expired,
    // delayed impulses never landed and collapse never ran in the headset.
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
        S.frozenV = null; S.frozenHeavy = false; S.frozenId = null;
      }
    } else lagStep(dt);
    if (S.collapseT >= 0) collapseStep(dt);
    if (brain) brain.step(dt);
    // KNOCKDOWN PROFILE: while falling from a KO or lying down every body gets
    // DOWNED_ANGULAR_DRAG (4.5); standing, recovering and normal falls keep the base drag.
    {
      const wantDrag = (S.phase === 'limp' || (S.phase === 'falling' && S.downT > 0) || S.dead)
        ? DOWNED_ANGULAR_DRAG : cfg.angularDrag;
      if (S._dragNow !== wantDrag) {
        S._dragNow = wantDrag;
        for (const b of list) if (b.rb.setAngularDamping) b.rb.setAngularDamping(wantDrag);
      }
    }
    // OWNER: on spawn his legs snapped forward and folded under him. The muscles and the
    // foot IK were engaging before the skeleton had settled, on bodies that had just been
    // teleported into place. For the first 0.28 s he is held exactly where he was placed
    // (every velocity zeroed) and only then do the drives take over, in their normal rate.
    if (S.settle > 0 && !grips.size) {
      S.settle = Math.max(0, S.settle - dt);
      for (const b of list) {
        b.rb.setLinvel({ x: 0, y: 0, z: 0 }, true);
        b.rb.setAngvel({ x: 0, y: 0, z: 0 }, true);
      }
      return;
    }
    // seated routines: ease into/out of the chair pose over ~0.8 s
    const sitWant = S.phase === 'stance' ? Math.max(0, Math.min(1, ctl.sit || 0)) : 0;
    S.sit += Math.max(-dt * 1.4, Math.min(dt * 1.4, sitWant - S.sit));
    // kneel (shirt-grabbed / body-shot knee): hips sink toward the heels
    const kneelWant = S.phase === 'stance' ? Math.max(0, Math.min(1, ctl.kneel || 0)) : 0;
    S.kneel = (S.kneel || 0) + Math.max(-dt * 2.2, Math.min(dt * 2.2, kneelWant - (S.kneel || 0)));
    applyRoot(dt);
    reactionStep(dt);
    projectAnchors(2);
    applyBones();
    applyDrives(dt);
    postArmDrive();   // BTN POST: coherent straight-arm drive to the floor point
    applyBalance();
    kneeStop();
    ankleStop();
    clampVelocities();
    applyGrips(dt);   // last: no velocity write after this may eat the hold
    if (S.phase === 'recover' && !S.held && !S.yanked) S._preQY = bodies.get('pelvis').rb.rotation();
    else S._preQY = null;
  }

  // ---- GRIP HOLD (doll-owned) -------------------------------------------------
  // The grip used to live entirely in the caller (gesture.js force + vr.js
  // flags): the doll's own stance/balance/plant servos fought it, the force
  // budget capped a one-hand lift below body weight, and any phase change
  // or flag recomputation dropped the hold - pickup/slam auto-let-go and
  // arm grips slid off the hand. The doll now owns the hold: grip() starts
  // or updates it, releaseGrip() is the ONLY way it ends (reset/teleport
  // aside). Hits, knockouts, phase changes, distance and time never
  // release it. The servo velocity-matches the grab point to the hand
  // (position error + hand velocity), distributed coherently: a lead share
  // at the grab point for torque, the rest mass-proportional so the whole
  // body carries the momentum (slam/lift from any part, no arm launch).
  const grips = new Map();   // partId -> { local, target, vel, strength, both }
  const GRIP_LIMB = /^(uarm|farm|hand|thigh|shin|foot)/;
  function grip(partId, target, opts) {
    const b = bodies.get(partId);
    if (!b || !target) return false;
    opts = opts || {};
    let g = grips.get(partId);
    if (!g) {
      // capture where on the body the hand closed, in body-local space, so
      // the point stays glued to that spot as the body turns
      let local = opts.local;
      if (!local) {
        const p = b.rb.translation();
        local = rotVec(qConj(b.rb.rotation()),
          { x: target.x - p.x, y: target.y - p.y, z: target.z - p.z });
        const ll = Math.hypot(local.x, local.y, local.z), maxL = 0.22 * ST;
        if (ll > maxL) { const k = maxL / ll; local = { x: local.x * k, y: local.y * k, z: local.z * k }; }
      }
      const str0 = opts.strengthUpper ?? opts.strength;
      g = { local, target: { ...target }, vel: { x: 0, y: 0, z: 0 },
        // BONELAB: strength is the PLAYER's upper-body strength multiplier.
        // It sets the hand's force cap and throw momentum; body mass
        // decides whether that force lifts him. It never sets persistence.
        strength: str0 == null ? 1 : Math.max(0.1, Math.min(3, str0)),
        both: !!opts.both, t: 0, forceN: 0, capN: 0, peakHandSpeed: 0 };
      grips.set(partId, g);
      emit('grip', { part: partId });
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
    // BONELAB: a grip on a standing man yanks him (legs step, feet are
    // not pinned, stance partly yields); he is only CARRIED (held/lifted,
    // limp in the hand) once the summed hand force actually gets his
    // feet off the floor. One hand under a heavy body never reaches
    // that: he stays grounded, the hand lags/stretches, and the grip
    // still does not detach. Hysteresis so the latch cannot chatter.
    S.yanked = true;
    const feetY = Math.min(bodies.get('footL').rb.translation().y,
      bodies.get('footR').rb.translation().y) - pose.y;
    if (!S._gripHeld && feetY > 0.16 &&
      bodies.get('pelvis').rb.translation().y - pose.y > 1.08) S._gripHeld = true;
    else if (S._gripHeld && feetY < 0.07 &&
      bodies.get('pelvis').rb.translation().y - pose.y < 1.02) S._gripHeld = false;
    S.held = !!S._gripHeld; S.lifted = !!S._gripHeld;
  }
  function releaseGrip(partId, vel) {
    const parts = partId ? [partId] : [...grips.keys()];
    let released = 0, threw = false;
    for (const p of parts) {
      if (!grips.has(p)) continue;
      const gRel = grips.get(p);
      grips.delete(p); released++;
      emit('grip-release', { part: p });
      // explicit release only. Throw momentum: hand velocity at release
      // (given, or the tracked hand velocity) becomes coherent body
      // momentum, scaled by upper-body strength, by how hard/fast the
      // pull was, and against body mass - a heavy body throws shorter
      // for the same hand speed. A still hand simply lets go.
      const rv = vel || (gRel && gRel.vel);
      // throw momentum is applied ONCE per release event: two hands
      // releasing together throw harder, not twice
      if (!threw && rv && Math.hypot(rv.x || 0, rv.y || 0, rv.z || 0) > 0.35) {
        threw = true;
        let M = 0; for (const b of list) M += b.rb.mass();
        const b = bodies.get(p);
        const lead = GRIP_LIMB.test(p) ? 0.15 : 0.4;
        const str = gRel ? gRel.strength : 1;
        const pull = gRel ? Math.min(0.3, (gRel.peakHandSpeed || 0) * 0.045) : 0;
        let factor = (0.5 + 0.38 * str + pull) * (parts.length > 1 ? 1.15 : 1) * Math.max(0.5, Math.min(1.2, 72 / M));
        factor = Math.min(1.35, factor);
        let dv = { x: (rv.x || 0) * factor, y: (rv.y || 0) * factor, z: (rv.z || 0) * factor };
        const dvCap = 4 + 3.5 * str, dvS = Math.hypot(dv.x, dv.y, dv.z);
        if (dvS > dvCap) { const k = dvCap / dvS; dv = { x: dv.x * k, y: dv.y * k, z: dv.z * k }; }
        for (const x of list) {
          const v = x.rb.linvel();
          x.rb.setLinvel({ x: v.x + dv.x, y: v.y + dv.y, z: v.z + dv.z }, true);
        }
        if (b) { const v = b.rb.linvel();
          b.rb.setLinvel({ x: v.x + dv.x * lead, y: v.y + dv.y * lead, z: v.z + dv.z * lead }, true); }
      }
    }
    if (released && !grips.size) {
      S.grabbed = false; S.grabLimb = false; ctl.gripPart = null;
      S.held = false; S.lifted = false; S.yanked = false; S._gripHeld = false;
      S.landT = Math.max(S.landT || 0, 0.25);   // stance ramps back, no snap
    } else if (released) syncGripFlags();
    return released;
  }
  function gripState() {
    return [...grips.entries()].map(([part, g]) => {
      const b = bodies.get(part), p = b.rb.translation();
      const o = rotVec(b.rb.rotation(), g.local);
      const point = { x: p.x + o.x, y: p.y + o.y, z: p.z + o.z };
      return { part, target: { ...g.target }, point,
        err: Math.hypot(g.target.x - point.x, g.target.y - point.y, g.target.z - point.z),
        strength: g.strength, both: g.both, t: g.t, forceN: Math.round(g.forceN || 0), capN: Math.round(g.capN || 0) };
    });
  }
  function applyGrips(dt) {
    if (!grips.size) return;
    syncGripFlags();   // flags are re-asserted every tick: nothing drops the hold
    let M = 0; for (const b of list) M += b.rb.mass();   // actual mass: build/massScale matters
    for (const [part, g] of grips) {
      g.t += dt;
      g.peakHandSpeed = Math.max(g.peakHandSpeed || 0,
        Math.hypot(g.vel.x, g.vel.y, g.vel.z));
      const b = bodies.get(part);
      if (!b) continue;
      const p = b.rb.translation(), q = b.rb.rotation();
      const r = rotVec(q, g.local);
      const point = { x: p.x + r.x, y: p.y + r.y, z: p.z + r.z };
      const v = b.rb.linvel(), w = b.rb.angvel();
      const pv = { x: v.x + w.y * r.z - w.z * r.y,
                   y: v.y + w.z * r.x - w.x * r.z,
                   z: v.z + w.x * r.y - w.y * r.x };
      const limb = GRIP_LIMB.test(part);
      const distal = /^(hand|foot|farm|shin)/.test(part);
      // velocity-match the grab point to the hand: stiff position gain so
      // the point stays in the hand (steady-state sag under gravity ~2 cm),
      // capped so a teleporting hand target cannot launch him
      const kp = 24;
      let wx = g.vel.x + (g.target.x - point.x) * kp;
      let wy = g.vel.y + (g.target.y - point.y) * kp;
      let wz = g.vel.z + (g.target.z - point.z) * kp;
      const ws = Math.hypot(wx, wy, wz), wCap = 7;
      if (ws > wCap) { const k = wCap / ws; wx *= k; wy *= k; wz *= k; }
      const blend = limb ? 0.70 : 0.55;
      const mEff = limb ? (distal ? 16 : 24) : M;
      let jx = (wx - pv.x) * mEff * blend;
      let jy = (wy - pv.y) * mEff * blend;
      let jz = (wz - pv.z) * mEff * blend;
      // BONELAB force budget: ONE hand has an absolute force cap set by
      // upper-body strength (~700 N at strength 1, just under an average
      // body's ~710 N weight), NOT a multiple of body weight. One hand
      // cannot lift a heavy body - he stays grounded and the hand
      // lags/stretches behind its target. Two hands are two grips and
      // their forces SUM past body weight, so together they lift.
      // both:true on one entry means two hands on that part (cap x2).
      // Strength scales force/throw, never persistence: no cap, error,
      // distance or duration ever auto-detaches the hand.
      const fCap = 700 * g.strength * (g.both ? 2 : 1);
      g.capN = fCap;
      const jCap = fCap * dt, jl = Math.hypot(jx, jy, jz);
      if (jl > jCap) { const k = jCap / jl; jx *= k; jy *= k; jz *= k; }
      g.forceN = Math.hypot(jx, jy, jz) / dt;
      const lead = limb ? (distal ? 0.55 : 0.4) : 0.22;   // torso lead torque flipped him around a front-of-chest grab
      for (const x of list) {
        const k = (1 - lead) * x.rb.mass() / M;
        x.rb.applyImpulse({ x: jx * k, y: jy * k, z: jz * k }, true);
      }
      b.rb.applyImpulseAtPoint({ x: jx * lead, y: jy * lead, z: jz * lead }, point, true);
      const ext = S._extJ || (S._extJ = { x: 0, y: 0, z: 0 });
      ext.x += jx; ext.y += jy; ext.z += jz;
      // a held body hangs from the hand, it does not flip around the grab
      // point: lead torque at a front-of-chest point swung the pelvis up
      // over the hand during a slow lift (feet 2.3 m up). Upright PD on
      // the trunk while the hand is slow; a fast slam/throw hand keeps
      // its rotation. Yaw stays free (only roll/pitch are corrected).
      const handSpeed = Math.hypot(g.vel.x, g.vel.y, g.vel.z);
      if (!limb && handSpeed < 1.5) {
        for (const id of ['pelvis', 'chest', 'head']) {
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

  // GRIP ATTACHMENT projection: the hand is ATTACHED to the grab point
  // (Bonelab joint), separate from the lift force budget. A torso grip
  // translates the whole body toward the hand horizontally and downward
  // always (drag/slam: the point stays in the hand), and upward only
  // when the summed hand force cap beats body weight - one hand under a
  // heavy body lags vertically instead of detaching or hoisting him.
  // Whole-body translation preserves every joint anchor exactly.
  function gripProject(dt) {
    if (!grips.size) return;
    let M = 0; for (const b of list) M += b.rb.mass();
    let totalCap = 0;
    for (const g of grips.values()) totalCap += 700 * g.strength * (g.both ? 2 : 1);
    const canLift = totalCap > M * 9.81 * 1.02;
    const cap = 0.025 * Math.max(0.5, Math.min(2, dt / FIXED));
    for (const [part, g] of grips) {
      if (GRIP_LIMB.test(part)) continue;   // limb point is held by its servo + joints
      const b = bodies.get(part);
      const p = b.rb.translation();
      const o = rotVec(b.rb.rotation(), g.local);
      let dx = (g.target.x - (p.x + o.x)) * 0.35 / grips.size;
      let dy = (g.target.y - (p.y + o.y)) * 0.35 / grips.size;
      let dz = (g.target.z - (p.z + o.z)) * 0.35 / grips.size;
      if (!canLift && dy > 0) dy = 0;
      const d = Math.hypot(dx, dy, dz);
      if (d < 1e-5) continue;
      if (d > cap) { const k = cap / d; dx *= k; dy *= k; dz *= k; }
      for (const x of list) {
        const xp = x.rb.translation();
        x.rb.setTranslation({ x: xp.x + dx, y: xp.y + dy, z: xp.z + dz }, true);
      }
    }
  }

  // ANTI-TELEPORT RAIL (owner report: "he flies around and does weird tricks"). A body
  // can be thrown 25-50 cm between two frames when a joint is forced or the solver pushes
  // an interpenetration apart. The fastest real motion in the game is a fist at about
  // 12 m/s, which is 10 cm in one 120 Hz step, so anything past 13 cm is a pop: it is
  // pulled back to that line and slowed. resetAt() clears the history.
  const STEP_MAX = 0.13;
  function antiTeleport() {
    if (!S.prevPos) S.prevPos = new Map();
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

  // anti-tunnel floor guard: a fast fall can put a foot centre 35-50 cm
  // UNDER the floor in one solver step; the contact then propels the limp
  // body like a sled for metres (measured 4.8 m) with legs scissoring
  // through the deck. No body centre legitimately goes below the floor.
  function floorGuard() {
    // HANDOFF E: only a truly carried/lifted body skips the floor guard. A dragged
    // standing man keeps it, so his feet cannot tunnel while still standing on the floor.
    if (S.lifted || S.held) return;
    // falling/limp: any centre under the floor propels the sled (fall-back
    // glitched forward into the player on some seeds); stance: deep only,
    // shallow toe contact is the solver's and guarding it spun the foot
    const down = S.phase === 'falling' || S.phase === 'limp';
    // falling/limp: a shin/foot centre below the floor plane is never a
    // legal pose (sole/radius put it above), and letting it sink to the old
    // -0.08 line before lifting ONE segment tore the ankle anchor open
    // (KO gap 7.03 cm: foot centre -0.15, shin -0.09 at impact, then the
    // single-segment lift separated them further). Lift the whole leg
    // chain by the same amount, earlier: anchors are preserved exactly,
    // so the projection passes have nothing to tear back together.
    // Stance keeps the deep-only line: shallow toe contact is the
    // solver's, and guarding it spun the foot.
    const minY = down ? pose.y - 0.02 : pose.y - 0.08;
    for (const side of ['L', 'R']) {
      let lift = 0;
      for (const id of ['shin' + side, 'foot' + side]) {
        const p = bodies.get(id).rb.translation();
        lift = Math.max(lift, minY - p.y);
      }
      if (lift <= 0) continue;
      for (const id of ['thigh' + side, 'shin' + side, 'foot' + side]) {
        const b = bodies.get(id), p = b.rb.translation();
        b.rb.setTranslation({ x: p.x, y: p.y + lift, z: p.z }, true);
        const v = b.rb.linvel();
        const damp = down ? 0.5 : 0.7;
        b.rb.setLinvel({ x: v.x * damp, y: Math.max(0, v.y), z: v.z * damp }, true);
      }
    }
  }

  // Whole-body push-apart between different dolls in the same world. Each skeleton
  // moves as one piece, so no joint is stretched and a doll never hits itself.
  function dollContactPush() {
    const reg = DOLL_WORLDS.get(world);
    if (!reg || reg.length < 2) return;
    const me = reg.indexOf(api);
    if (me < 0) return;
    const pA = bodies.get('pelvis'), cA = bodies.get('chest');
    const pa = pA.rb.translation(), ca = cA.rb.translation();
    for (let j = 0; j < reg.length; j++) {
      if (j === me) continue;
      const other = reg[j];
      if (!other || other._world !== world || !other.bodies) continue;
      if (me > j) continue;   // each pair is resolved once, by the lower slot
      const pB = other.bodies.get('pelvis'), cB = other.bodies.get('chest');
      if (!pB || !cB) continue;
      const pb = pB.rb.translation(), cb = cB.rb.translation();
      const sumR = 0.18 * ST + 0.18 * (other.stature || 1);
      if (Math.abs(pa.x - pb.x) > sumR + 0.6 || Math.abs(pa.z - pb.z) > sumR + 0.6) continue;
      // closest points between the two spine segments (pelvis -> chest)
      const seg = (p, q, r, sPt) => {
        const d1x = q.x - p.x, d1y = q.y - p.y, d1z = q.z - p.z;
        const d2x = sPt.x - r.x, d2y = sPt.y - r.y, d2z = sPt.z - r.z;
        const rx = p.x - r.x, ry = p.y - r.y, rz = p.z - r.z;
        const a = d1x * d1x + d1y * d1y + d1z * d1z, e = d2x * d2x + d2y * d2y + d2z * d2z;
        const f = d2x * rx + d2y * ry + d2z * rz;
        const cl = (v) => Math.max(0, Math.min(1, v));
        let u = 0, v = 0;
        if (a <= 1e-9 && e <= 1e-9) { u = v = 0; }
        else if (a <= 1e-9) { v = cl(f / e); }
        else {
          const c = d1x * rx + d1y * ry + d1z * rz;
          if (e <= 1e-9) { v = 0; u = cl(-c / a); }
          else {
            const b = d1x * d2x + d1y * d2y + d1z * d2z;
            const den = a * e - b * b;
            u = den > 1e-9 ? cl((b * f - c * e) / den) : 0;
            v = (b * u + f) / e;
            if (v < 0) { v = 0; u = cl(-c / a); }
            else if (v > 1) { v = 1; u = cl((b - c) / a); }
          }
        }
        return {
          ax: p.x + d1x * u, ay: p.y + d1y * u, az: p.z + d1z * u,
          bx: r.x + d2x * v, by: r.y + d2y * v, bz: r.z + d2z * v
        };
      };
      const q = seg(pa, ca, pb, cb);
      let nx = q.bx - q.ax, nz = q.bz - q.az;
      const dist = Math.hypot(nx, q.by - q.ay, nz);
      if (dist >= sumR) continue;
      let nh = Math.hypot(nx, nz);
      if (nh < 1e-5) {
        nx = other.pose.x - pose.x; nz = other.pose.z - pose.z; nh = Math.hypot(nx, nz);
        if (nh < 1e-5) { nx = 1; nz = 0; nh = 1; }
      }
      nx /= nh; nz /= nh;
      const pen = Math.min(0.08, sumR - dist);
      // separate whole bodies by half the overlap each
      const shift = pen * 0.5 + 0.002;
      for (const b of list) {
        const p = b.rb.translation();
        b.rb.setTranslation({ x: p.x - nx * shift, y: p.y, z: p.z - nz * shift }, true);
      }
      for (const b of other.list) {
        const p = b.rb.translation();
        b.rb.setTranslation({ x: p.x + nx * shift, y: p.y, z: p.z + nz * shift }, true);
      }
      // damp closing speed on pelvis/chest (capped so a push cannot fling them)
      const closing = (pB.rb.linvel().x - pA.rb.linvel().x) * nx + (pB.rb.linvel().z - pA.rb.linvel().z) * nz;
      if (closing < 0) {
        const dv = Math.min(1.2, -closing * 0.5);
        const mA = pA.rb.mass() + cA.rb.mass(), mB = pB.rb.mass() + cB.rb.mass();
        const tot = mA + mB || 1;
        const kA = dv * mB / tot, kB = dv * mA / tot;
        for (const rb of [pA.rb, cA.rb]) {
          const v = rb.linvel(); rb.setLinvel({ x: v.x - nx * kA, y: v.y, z: v.z - nz * kA }, true);
        }
        for (const rb of [pB.rb, cB.rb]) {
          const v = rb.linvel(); rb.setLinvel({ x: v.x + nx * kB, y: v.y, z: v.z + nz * kB }, true);
        }
      }
    }
  }

  function finish(dt) {
    const conserve = cfg.conserveMomentum !== false && !S.held && !S.lifted && !S.yanked && !S.grabbed &&
      (S.phase === 'falling' || S.phase === 'limp' || (S.phase === 'recover' && lowPelvis()));
    // Reference = momentum right after the world step, so everything the SOLVER did (gravity,
    // floor, walls, another fighter, a VR hand collider shoving him) is kept. Only what the
    // controller's own post-step projections add is taken back out.
    const P0 = conserve ? bodyMomentum() : null;
    const r = finishInner(dt);
    if (conserve && S.phase !== 'recover') {
      // MOMENTUM FIX, post-solve half: the projections and stops below (anchor repair,
      // floor guard, knee/ankle stops) rewrite velocities on one body of a pair at a time.
      // They may only TAKE momentum away (that is what a stop or a clamp is); any sideways
      // momentum they add, or turn to a new heading, is taken back out over the whole body.
      const P1 = bodyMomentum();
      const b0 = Math.hypot(P0.x, P0.z);
      let tx = 0, tz = 0;
      if (b0 > 1e-6) { const k = Math.max(0, Math.min(1, (P1.x * P0.x + P1.z * P0.z) / (b0 * b0))); tx = P0.x * k; tz = P0.z * k; }
      let M = 0; for (const b of list) M += b.mass;
      const ex = (P1.x - tx) / M, ez = (P1.z - tz) / M;
      const ey = (S.phase === 'recover' ? 0 : Math.max(0, (P1.y - Math.max(P0.y, 0)) / M) * (P1.y > 0 ? 1 : 0));
      if (Math.abs(ex) + Math.abs(ez) + ey > 1e-6)
        for (const b of list) { const v = b.rb.linvel(); b.rb.setLinvel({ x: v.x - ex, y: v.y - ey, z: v.z - ez }, true); }
    }
    // FLOOR FIX (owner: "you'll drop somebody down under the ground, then they start flying"):
    // anchor repair and pose projections teleport segments with setTranslation, which the solver
    // never sees, so a head or hand could be parked 30-40 cm under the deck; the next contact
    // then spat it out sideways. Hard rule: no segment's lowest point is ever below the floor,
    // and a segment on the floor cannot be moving into it.
    if (cfg.floorClamp !== false && !S.held && !S.lifted) {
      // Lift a whole limb chain together (like floorGuard does for legs) so the joints
      // between them are never torn open by the fix (a one-segment lift failed
      // swingtwist_stress / physics_stress with 9-12 cm anchor gaps).
      const fy = pose.y;
      // Down (falling/limp/recover): lift the WHOLE body by the deepest sink, which keeps
      // every joint exactly as it is (a per-limb lift tore anchors open 6-12 cm in
      // swingtwist_stress / physics_stress). Standing is left to floorGuard and the solver.
      const rec = S.phase === 'recover';
      if (S.phase === 'falling' || S.phase === 'limp' || rec) {
        S._liftId = '';
        // not in 'recover': lifting him there stopped the knee and palms planting (getup_test)
        const tol = 0.015;
        // per-segment velocity push-out (no teleport: teleports tear joints open and a whole-
        // body lift disturbed the get-up). A sunk segment rises at up to UPV m/s; the joint
        // solver carries its neighbours with it.
        const UPV = rec ? 2.0 : 0.6, GAIN = 15;   // FLOAT FIX: 2 m/s push-out launched sunk segments (and via joints the COM) back into the air
        for (const b of list) {
          // get-up: only a segment that is really through the deck (> 6 cm), so planted
          // knees and palms keep their solver contact
          const sp = b.spec, p = b.rb.translation();
          const rad = sp.box ? Math.min(sp.box[0], sp.box[1], sp.box[2]) : (sp.r ?? 0.05);
          const pen = fy - (p.y - rad) - (rec ? 0.06 : tol);
          if (pen <= 0) continue;
          const v = b.rb.linvel(), up = Math.min(UPV, pen * GAIN);
          if (v.y < up) b.rb.setLinvel({ x: v.x, y: up, z: v.z }, true);
        }
      }
    }
    // NO SKATING WHILE DOWN: once the pelvis is on the deck, horizontal centre-of-mass speed is
    // bled off like real cloth-on-concrete friction (limbs still move relative to each other).
    if (conserve && list.length) {
      const pel = bodies.get('pelvis').rb.translation();
      const pelH = (pel.y - pose.y) / ST;
      const nearFloor = pelH < 0.55 || (S.headY - pose.y) < 0.60 * ST;
      if (S.phase === 'limp' || (S.phase === 'falling' && nearFloor) || (S.phase === 'recover' && pelH < 0.55)) {
        let px = 0, pz = 0, M = 0;
        for (const b of list) { const v = b.rb.linvel(); px += v.x * b.mass; pz += v.z * b.mass; M += b.mass; }
        const vx = px / M, vz = pz / M, k = Math.min(1, dt * (S.phase === 'recover' ? 14 : 35));
        for (const b of list) { const v = b.rb.linvel(); b.rb.setLinvel({ x: v.x - vx * k, y: v.y, z: v.z - vz * k }, true); }
      }
    }
    return r;
  }
  function finishInner(dt) {
    // GET-UP YAW RAIL: while he gets up, the asymmetric legs/arms (a foot swung from
    // behind to the front in plant, hands pushing on one side) wrench the pelvis about
    // the vertical axis in the solver: measured 500-900 deg/s, which spun him one to two
    // full turns on the floor. A real core limits that turn. The whole body may turn at
    // most YAW_STEP per step about the vertical axis through the pelvis (roll and pitch
    // are untouched), so he can still turn to face the pose, but never spin.
    if (S.phase === 'recover' && !S.held && !S.yanked && S._preQY) {
      const pel = bodies.get('pelvis');
      const dq = qMul(pel.rb.rotation(), qConj(S._preQY));
      S._preQY = null;
      const sg = dq.w < 0 ? -1 : 1;
      const dyaw = 2 * Math.atan2(sg * dq.y, Math.hypot(dq.x, dq.z, dq.w));
      const YAW_STEP = 0.012;   // rad per step: ~1.1 rad/s (62 deg/s) at 90 Hz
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
    // FIX vr parity (see prepare): clamp solver-handed velocities and settle a
    // KO body here too, not only in step() — vr.js never calls step().
    floorGuard();
    clampVelocities();
    S.koT = (S.phase === 'limp' && (S.downT > 0 || S.dead)) ? (S.koT || 0) + dt : 0;
    // settle a KO body only once it is down (see isDown): damping the fall itself
    // made knockouts float. Gravity owns the fall; this owns the flop after it.
    if (S.phase === 'limp' && !S.held && !S.yanked) {
      // ramp the settle in: instant exp(-9dt) + 1.8 cap at first floor
      // contact read as the tumble glitching into a different fall
      const settleK = Math.max(0, Math.min(1, ((S.koT || 0) - 0.10) / 0.55));
      const ka = Math.exp(-(4 + 6 * settleK) * dt), kl = Math.exp(-(3 + 3 * settleK) * dt);
      const kb = Math.exp(-(10 + 8 * settleK) * dt);
      const spinCap = 3.2 - 1.8 * settleK;
      const down = isDown();
      for (const b of list) {
        const v = b.rb.linvel();
        // a body on concrete does not bounce: kill upward velocity fast
        const vy = v.y > 0 ? v.y * kb : v.y;
        if (!down) { if (vy !== v.y) b.rb.setLinvel({ x: v.x, y: vy, z: v.z }, true); continue; }
        const w = b.rb.angvel();
        let wx = w.x * ka, wy = w.y * ka, wz = w.z * ka;
        const ws = Math.hypot(wx, wy, wz);
        if (ws > spinCap) { const s = spinCap / ws; wx *= s; wy *= s; wz *= s; }
        b.rb.setAngvel({ x: wx, y: wy, z: wz }, true);
        b.rb.setLinvel({ x: v.x * kl, y: vy, z: v.z * kl }, true);
      }
    }
    // FAILURE 4: the solver runs after the muscles, and a planted foot under a shove can
    // fold the knee sideways for a frame. Put the shin back on the edge of its range on
    // the result of the step as well, so the angle the renderer sees is a legal one.
    kneeStop();
    ankleStop();
    coneStop();
    ankleProject();
    for (const bone of bones) if (bone.rigid) {
      elbowStop(bone);
      // strain is read here, on the solver's result: in applyBones the hard stop has
      // already projected the joint back, so the load never registered and a lever
      // could hold an elbow past range forever without breaking it
      const o = bone.over || 0;
        // strain is the sideways lever load only: fold hyperextension breaks by the
        // jolt/fulcrum path, and counting fold over here made a fold-direction lever
        // (which must not break) build the same strain as a sideways one
        const os = bone.overSide || 0;
        // FIX spawn settle is not a load: elbows forced past range while the skeleton
        // settles built strain and broke by "luck" before any fight (lever_test root)
        // leaky side-load: a held lever drives spin into the side stop sustained
        // (2.9-3.8 rad/s avg vs fold-direction 0.03-1.1); a punch spike decays away
        bone.sideLoad = (bone.sideLoad || 0) + ((bone.sideSpin || 0) - (bone.sideLoad || 0)) * Math.min(1, FIXED * 2.5);
        const gripHeld = ctl.gripPart && ctl.gripPart.slice(-1) === bone.name.slice(-1) &&
          (bone.name[0] === 'k' ? /^(thigh|shin|foot)/ : /^(uarm|farm|hand)/).test(ctl.gripPart);
        if (gripHeld && S.settle <= 0 && S.phase !== 'recover' && S.phase !== 'falling' && (os > 0.03 || bone.sideLoad > 1.0))
          // the projection corrects the angle every step, so over-range alone reads
          // near zero under a held lever; the load is the sustained side-stop spin
          bone.strain = (bone.strain || 0) + Math.max(0, os - 0.03) * FIXED + Math.max(0, bone.sideLoad - 1.0) * 0.15 * FIXED;
        else bone.strain = (bone.strain || 0) * (1 - FIXED * 0.5);
        bone.peak = Math.max((bone.peak || 0) * (1 - FIXED * 2), o);
    }
    plantProject(dt);
    gripProject(dt);
    swingTwistProject();
    antiTeleport();
    // skeleton projection: mass-weighted anchor closure for every bone,
    // held arms included (see projectAnchors). Alternating Gauss-Seidel
    // passes so a correction at the wrist does not reopen the neck.
    projectAnchors(6);
    floorGuard();   // before final projection, or the lift itself opens a gap
    clampVelocities();
    // floorGuard lifts a leg chain as one piece, which tears the hip anchor
    // by the full lift (measured 17 cm); one 85% pass left a 3 cm hip gap
    // (reanchor_test). Group closure preserves every other anchor, so a
    // few passes converge geometrically instead of chasing neighbours.
    projectAnchors(4);
    dollContactPush();   // game: dolls in one world push apart as whole bodies (no stretched joints)
    // projection moves are legitimate: refresh anti-teleport history so the
    // next step does not read them as a solver pop and undo them
    if (S.prevPos) for (const b of list) { const p = b.rb.translation(); S.prevPos.set(b.spec.id, { x: p.x, y: p.y, z: p.z }); }
    S.t += dt;
    if (S.hitT > 0) S.hitT = Math.max(0, S.hitT - dt);
    if (S.lockT > 0) S.lockT = Math.max(0, S.lockT - dt);
    if (S.offT > 0) S.offT = Math.max(0, S.offT - dt);
    if (S.shoveJ) S.shoveJ = S.shoveJ > 0.5 ? S.shoveJ * Math.max(0, 1 - dt * 2.5) : 0;
    // balance comes back while his feet are under him and nothing is landing
    if (S.phase !== 'limp' && S.hitT <= 0 && S.tilt < 0.35) {
      S.balance = Math.min(1, S.balance + dt * 0.22);
    }
    // the step eases out, and the feet come back over about a second
    S.stepX += (S.stepTX - S.stepX) * Math.min(1, dt * 9);
    S.stepZ += (S.stepTZ - S.stepZ) * Math.min(1, dt * 9);
    S.stepTX *= Math.max(0, 1 - dt * 1.1);
    S.stepTZ *= Math.max(0, 1 - dt * 1.1);
    // safety: if the solver ever blows up, put him back on his feet
    const pp = bodies.get('pelvis').rb.translation();
    // FIX disappear: this used to test |x|,|z| > 6 from the WORLD origin and reset()
    // put him back at 0,0. In an 8.5 m yard any fighter placed or walked more than 6 m
    // out vanished and popped up at the centre. Now the bound is around his own spot
    // and he is put back on his feet where he was.
    const carriedNow = !!(S.held || S.grabbed || S.lifted || S.yanked);
    if (!isFinite(pp.x) || !isFinite(pp.y) || !isFinite(pp.z) || pp.y < pose.y - 1 || pp.y > pose.y + 4) {
      if (carriedNow && isFinite(pp.x) && isFinite(pp.y) && isFinite(pp.z)) {
        // v18 pickup guard: never teleport him to his standing spot while the player holds
        // him - stop the blown-up velocity where he is and let the grip carry on
        for (const b of list) { b.rb.setLinvel({ x: 0, y: 0, z: 0 }, true); b.rb.setAngvel({ x: 0, y: 0, z: 0 }, true); }
        S.guardStops = (S.guardStops || 0) + 1;
      } else {
        resetAt(pose.x, pose.z, pose.yaw, pose.y);
        S.phase = 'stance';
        return S;
      }
    }
    // FIX fling/teleport across the map: a body solver-flung metres from its pose
    // used to hit the far bound above and resetAt() teleported him back across the
    // arena standing. Now: kill the excess velocity where he is and reanchor the
    // pose to him - he stays where physics put him, he just stops flying.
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
    const pelvis = bodies.get('pelvis');
    S.headY = bodies.get('head').rb.translation().y;

    const pelY = pelvis.rb.translation().y - pose.y;
    if (S.phase === 'stance') {
      // FAILURE 1: he can be all the way down on his knees with his head still above the
      // old line. Hips at 0.30 m off the floor is not a stand, it is a knockdown.
      // FAILURE 3: and going over is a PHASE of its own (staggerFall -> catchFall), not a
      // switch from standing straight to a dead ragdoll.
      const seatedLow = S.sit > 0.5;   // chair height is not a knockdown
      // FIX seated collapse: sitting down / waking seated tilts him ~45 deg for
      // a beat; entering 'falling' then eased sit out and dumped him on the
      // floor. Seated (or still settling after a teleport) with no hit landing
      // is not a fall; the seated servo rights him. A hit (hitT) still drops him.
      const seatedSafe = (seatedLow || S.settle > 0) && S.hitT <= 0;
      // HANDOFF F: while the player holds him standing (grabbed, not carried), he
      // staggers and steps instead of falling over from a tilt; runout (balance 0)
      // still drops him.
      const grabbedSafe = S.grabbed && !S.held && S.balance > 0.04;
      if (!seatedSafe && !grabbedSafe && (S.tilt > 0.9 || S.balance <= 0.001 ||
          (!seatedLow && (S.headY - pose.y < 0.8 * ST || pelY < 0.50 * ST)))) {
        S.phase = 'falling'; S.fallT = 0; S.fallN++; S.falls++;
        S.blendRuns = 0;
      }
    } else if (S.phase === 'falling') {
      S.fallT += dt;
      // he is down when the head or the hips are near the floor, or the fall has run its
      // course, or the count has started / he is dead (bodyRelax is its own choice)
      const onFloor = S.headY - pose.y < 0.55 * ST || pelY < 0.30 * ST;
      // KO/dead do not shortcut the fall: limp only on the floor or after
      // the fall has run its course, so the tumble stays one physical fall
      if (onFloor || S.fallT > 0.75) {
        S.phase = 'limp'; S.limp = 1.3;
      }
    } else if (S.phase === 'limp') {
      if (S.dead) { S.limp = 1; S.downT = 1; return S; }
      if (S.downT > 0) {
        // knocked out: no muscle, no getting up until the count is over
        S.downT -= dt;
        S.limp = Math.max(S.limp, 0.5);
        return S;
      }
      if (carriedNow) { S.limp = Math.max(S.limp, 0.6); return S; }   // v18: no get-up clock while carried
      S.limp -= dt;
      if (S.limp <= 0) {
        S.phase = 'recover'; S.limp = 0;
        // FIX getup: stand up where he fell, not back at the old spot across the floor,
        // with his muscles back and enough balance that the first wobble does not
        // drop him again
        S.riseT = 0;
        // get-up facing: along pelvis -> head, so the feet stay on their own side of the
        // hips (trailing behind in roll/all4) and the legs do not fold over his head.
        {
          const hd0 = bodies.get('head').rb.translation();
          const hx = hd0.x - pp.x, hz = hd0.z - pp.z, hl = Math.hypot(hx, hz);
          setPose(pp.x, pp.z, hl > 0.25 * ST ? Math.atan2(-hx, -hz) : pose.yaw);
        }
        S.balance = Math.max(S.balance, 0.7);
        for (const b of list) b.weaken = Math.max(b.weaken, 0.85);
        S.stepX = S.stepZ = S.stepTX = S.stepTZ = 0;
      }
    } else if (S.phase === 'recover') {
      S.riseT = carriedNow ? 0 : S.riseT + dt;   // v18: hold the get-up clock while the player carries him
      // FIX getup guarantee: staged get-up + blend can loop for a minute when
      // he is folded over furniture (owner: most students wriggling helpless).
      // Past the blend window, stand him at his own spot for real.
      if (S.riseT > Math.max(ctl.riseHold || 1.8, 3) + 5.0 && !S.held && !S.yanked && !S.lifted) {
        const resetN = (S.getupResets || 0) + 1;
        const ev = { riseT: +S.riseT.toFixed(2), stage: getupStageId(), pelvisY: +pp.y.toFixed(2) };
        resetAt(pp.x, pp.z, pose.yaw, pose.y);   // stand where he actually is now
        S.getupResets = resetN;                  // resetAt() calls reset(), keep the count
        S.phase = 'stance'; S.riseT = 0; S.balance = Math.max(S.balance, 0.7);
        emit('getup-reset', ev);                  // after reset() so the event is not cleared
        return S;
      }
      // FIX: head height is measured above the floor he stands on (the ring is raised)
      // head alone can spike up while hips are still folded at 0.6 m; calling
      // that stance dropped him straight back down. Hips must be up too.
      // In the final 'rise' stage he can reach full height still leaning 20-45 deg:
      // the leg chain holds the pelvis there, tilt never drops under 0.3 rad, and he
      // hangs in recover forever. Once the rise stage is at standing height, let
      // stance take over; standPosture then rights him over his feet.
      const riseDone = getupStageId() === 'rise' && S.tilt < 0.8 && S.headY - pose.y > 1.4 * ST && pelY > 0.78 * ST;
      if ((S.tilt < 0.3 || riseDone) && S.headY - pose.y > 1.4 * ST && pelY > 0.78 * ST) {
        S.phase = 'stance'; S.riseT = 0; S.balance = Math.max(S.balance, 0.85);
        S.plant.L = null; S.plant.R = null;   // HANDOFF F: replant from actual feet
        // get-up heading: he stands up facing the way he came up. Stance then keeps
        // that heading instead of spinning him on his feet to face the old pose yaw
        // (a get-up often ends tens of degrees off it; the stance muscle turned him
        // round at up to 475 deg/s right after he stood).
        const qS = bodies.get('pelvis').rb.rotation();
        const fS = rotVec(qS, { x: 0, y: 0, z: -1 });
        if (Math.hypot(fS.x, fS.z) > 0.35) {
          const fyaw = Math.atan2(-fS.x, -fS.z);
          let dy = fyaw - pose.yaw;
          while (dy > Math.PI) dy -= 2 * Math.PI;
          while (dy < -Math.PI) dy += 2 * Math.PI;
          if (Math.abs(dy) > 0.02) setPose(pose.x, pose.z, fyaw, undefined, true);
        }
      }
    }
    return S;
  }

  // IMPACT: the struck body holds still for a few frames while the world runs on. A
  // punch that moves him at once reads as a push; a punch that stops him reads as a hit.
  // DOPAMINE crisp hits: the hold used to multiply every velocity by 0.02 each step,
  // which threw away the punch's impulse before he ever moved, so hits read as weightless
  // taps. Now the velocities the punch gave him are stored when the hold starts, he is
  // held still, and the stored motion is handed back the moment the hold ends: the
  // stop-then-snap that makes a hit crack and then carry weight.
  function freeze(t) {
    const was = S.freeze > 0;
    // DOPAMINE G2: vr.js asks for 0.035 + heavy*0.055 s, so any hold over 0.068 s is a
    // heavy hit. The hold never passes 0.09 s: longer reads as lag in VR.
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

  // DOPAMINE head snap: the head is light and sits on a neck, so a clean shot turns it
  // fast about the neck before the trunk has moved at all; the chest follows a beat
  // later and smaller. Rotation axis = (neck -> contact) x blow direction, so a hook
  // turns the face, an uppercut tips the chin up and back, a straight drives it back.
  function headSnap(head, dir, jj, point, conc) {
    const hp = head.rb.translation();
    const hq = head.rb.rotation();
    const up = rotVec(hq, { x: 0, y: 1, z: 0 });
    const neck = { x: hp.x - up.x * 0.1 * ST, y: hp.y - up.y * 0.1 * ST, z: hp.z - up.z * 0.1 * ST };
    const r = V.norm({ x: point.x - neck.x, y: point.y - neck.y, z: point.z - neck.z });
    const ax = V.cross(r, dir);
    const al = Math.hypot(ax.x, ax.y, ax.z);
    if (al < 0.05) return;                       // straight through the neck: no turn
    // body.js owns B.conc. A caller may pass it in; without it the blow strength stands
    // in for how rattled he is. Tone dip follows the rotational load and rattle,
    // not which patch of the face was touched.
    const rattle = Math.max(0, Math.min(1, conc == null ? jj / 90 : conc));
    const wMag = Math.min(24, jj * 0.42) * Math.min(1, al * 1.4);
    const hld = hitLoad({
      j: jj, fatigue: R.fatigue, pain: R.pain, conc: rattle, dmg: R.dmg.head,
      balance: S.balance, lateral: Math.min(1, al * 2), vertical: dir.y,
      lever: Math.max(0.5, Math.min(1.5, (point.y - pose.y) / (1.25 * ST)))
    });
    S.toneDip = Math.max(S.toneDip, hld.toneDip * 0.8);
    // the snap is spread over ~33 ms, not injected in one step: an instant
    // 24 rad/s head velocity made the neck solver drag the chest to its
    // angular peak in the SAME step, so the trunk never followed a beat
    // later (headsnap). Neck compliance turns the head up over a few steps.
    S.snapQ = { x: ax.x / al * wMag, y: ax.y / al * wMag, z: ax.z / al * wMag, n: 4 };
    head.weaken = Math.min(head.weaken, 0.06);
    S.snapT = Math.max(S.snapT, 0.1 + Math.min(0.12, jj / 400));
    // the trunk follow-through is torque about the snap axis a beat later:
    // a linear impulse at the chest centre has no torque at all, and at the
    // neck base the chest PD/joint chain ate it (measured +0.4 rad/s), so
    // the chest's only angular peak was the instant neck reaction (headsnap)
    const tq = jj * 0.035;
    S.lag.push({ t: 0.05, id: 'chest', torque: { x: ax.x / al * tq, y: ax.y / al * tq, z: ax.z / al * tq },
      imp: { x: dir.x * jj * 0.10, y: dir.y * jj * 0.10, z: dir.z * jj * 0.10 } });
  }
  function lagStep(dt) {
    if (S.snapQ && S.snapQ.n > 0) {
      const h = bodies.get('head'), w = h.rb.angvel(), q = S.snapQ;
      h.rb.setAngvel({ x: w.x + q.x / 4, y: w.y + q.y / 4, z: w.z + q.z / 4 }, true);
      if (--q.n <= 0) S.snapQ = null;
    }
    if (S.snapT > 0) {
      S.snapT -= dt;
      const h = bodies.get('head');
      if (h) h.weaken = Math.min(h.weaken, 0.1);
    }
    for (let i = S.lag.length - 1; i >= 0; i--) {
      const l = S.lag[i];
      l.t -= dt;
      if (l.t <= 0) {
        const b = bodies.get(l.id);
        if (b) {
          if (l.torque) b.rb.applyTorqueImpulse(l.torque, true);
          if (l.imp) { b.rb.applyImpulse(l.imp, true);
            const e = S._extJ || (S._extJ = { x: 0, y: 0, z: 0 }); e.x += l.imp.x; e.y += l.imp.y; e.z += l.imp.z; }
        }
        S.lag.splice(i, 1);
      }
    }
  }

  // COLLAPSE: the knees give out first, then the hips, the trunk and last the head.
  // Setting every muscle to zero in one step made him fold like a deck chair.
  const COLLAPSE_DELAY = { thigh: 0, shin: 0, foot: 0, pelvis: 0.07, chest: 0.14, head: 0.22 };
  function collapseStep(dt) {
    S.collapseT += dt;
    const t = S.collapseT;
    for (const b of list) {
      const key = Object.keys(COLLAPSE_DELAY).find((k) => b.spec.id.startsWith(k)) || 'chest';
      const k = Math.max(0, Math.min(1, (t - COLLAPSE_DELAY[key]) / 0.25));
      b.weaken = Math.min(b.weaken, 1 + (S.collapseTo - 1) * k);
    }
    if (t > 0.7) S.collapseT = -1;
  }

  function step(dt) {
    // substeps: a caller at 60 Hz (or a hitching frame at 30) must not hand
    // the solver one giant step - joint limits tunnel and chains stretch in
    // proportion to dt. Split into <=FIXED substeps, restoring the caller's
    // world timestep after. (The prepare/world.step/finish path shares the
    // world between dolls, so it cannot substep from inside one doll; it
    // already runs at FIXED.)
    const n = dt > FIXED * 1.05 ? Math.min(4, Math.ceil(dt / FIXED)) : 1;
    if (n === 1) { prepare(dt); world.step(); return finish(dt); }
    const h = dt / n, old = world.timestep;
    world.timestep = h;
    let r;
    for (let i = 0; i < n; i++) { prepare(h); world.step(); r = finish(h); }
    world.timestep = old;
    return r;
  }
  // the body model owns this: he is out for `sec` seconds
  function knockout(sec) {
    // a KO while upright/airborne is a falling man first, not an instant
    // limp ragdoll: muscle fades through the tumble, limp on the floor
    S.phase = isDown() ? 'limp' : 'falling';
    S.fallT = 0;
    S.limp = 0.8;                 // downT holds him there; this only times the get-up
    S.downT = Math.max(0.6, sec);
    S.balance = 0;
    S.dead = false;
    R.kind = 'none';
    S.collapseT = 0; S.collapseTo = 0.15;
  }

  function kill() {
    S.phase = 'limp';
    S.dead = true;
    S.limp = 1;
    S.downT = 1;
    R.kind = 'none';
    S.collapseT = 0; S.collapseTo = 0.1;
  }

  function guardEye(side) {
    if (S.phase !== 'stance') return;
    R.kind = 'eyeguard';
    R.side = side > 0 ? 1 : -1;
    R.t = 0;
    R.dur = 2.2;
  }

  // NEUTRAL POSTURE: forward kinematics from NEUTRAL_POSTURE_RAD. Places all 15
  // bodies, zeroes all linear/angular velocities and resets the PD targets to neutral.
  function neutralPose(x, z, yaw, floorY) {
    x = x || 0; z = z || 0; yaw = yaw || 0;
    const fy = floorY == null ? pose.y : floorY;
    const half = yaw / 2;
    const yawQuat = { x: 0, y: Math.sin(half), z: 0, w: Math.cos(half) };
    const c = Math.cos(yaw), sn = Math.sin(yaw);
    const qs = new Map(), ps = new Map();
    for (const spec of SP) {
      const ang = spec.joint ? (NEUTRAL_POSTURE_RAD[spec.joint] || 0) : 0;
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
    S.tilt = 0; S.headY = bodies.get('head').rb.translation().y;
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
    ctl.dangle = null; ctl.handTarget = null;
    S.t = 0; S.phase = 'stance'; S.hits = 0; S.falls = 0; S.tilt = 0; S.limp = 0;
    S.downT = 0; S.dead = false; S.riseT = 0;
    S.stepX = 0; S.stepZ = 0; S.stepTX = 0; S.stepTZ = 0;
    S.offT = 0;
    S.balance = 1;
    S.freeze = 0; S.tone = 1; S.toneDip = 0; S.collapseT = -1; S.lockT = 0;
    S.foldT = 0; S.foldAxis = null; S.lastLoad = 0;
    S.frozenV = null; S.frozenHeavy = false; S.frozenId = null; S.lastHitId = null;
    S.snapT = 0; S.lag.length = 0;
    S.fallT = 0; S.fallN = 0; S.blendRuns = 0; S.blendEmitT = 0; S.getupResets = 0;
    S.lifted = false; S.grabbed = false; grips.clear(); S._gripHeld = false; S.grabLimb = false; ctl.gripPart = null; S.grabLimb = false; ctl.gripPart = null;
    grips.clear();   // a teleport/reset is the one non-release that ends a hold
    events.length = 0;
    S.settle = 0.28;
    S.pole.L = null; S.pole.R = null;
    S.yanked = false; S.yankDir = null; S.sit = 0; ctl.sit = 0;
    S.plant.L = null; S.plant.R = null;
    // FIX teleport: place/teleport callers reset() then translate the bodies.
    // Stale anti-teleport history yanked him back toward his old spot (13 cm
    // from it) and stale ctl.foot targets dragged his feet across the map:
    // crossed/stretched feet, backflip, vanish. A reset is a real teleport.
    S.prevPos = null;
    ctl.foot.L = null; ctl.foot.R = null; ctl.walkTo = null; ctl.residual = {};
    R.kind = 'none'; R.t = 0; R.dur = 0; R.pain = 0; R.fatigue = 0;
    R.local = { x: 0, z: 0 }; R.load = 0; R.lever = 1; R.sev = 0;
    R.dmg = { head: 0, chest: 0, arms: 0, legs: 0 };
    setPose(0, 0, 0);
    pelvisOk();
  }
  // FIX: reset and stand him at a spot, facing yaw (reset() alone puts him at 0,0)
  function resetAt(x, z, yaw, floorY) {
    reset();
    S.prevPos = null;            // a scene reset is a real teleport: do not fight it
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
  function pelvisOk() { S.headY = bodies.get('head').rb.translation().y; }

  const STRIKE = {
  straight: { impulse: 30, dir: [0, 0.05, 1] },
  hook: { impulse: 90, dir: [-0.45, 0.05, 0.89] },
  uppercut: { impulse: 55, dir: [-0.1, 0.5, 0.86] }
};

  function strike(kind, side) {
    const s = STRIKE[kind]; if (!s) return null;
    const b = bodies.get('head'); if (!b) return null;
    const sgn = side || 1;
    const dir = V.norm({ x: s.dir[0] * (kind === 'hook' ? sgn : 1), y: s.dir[1], z: s.dir[2] });
    const p = b.rb.translation();
    const q = b.rb.rotation();
    // contact point: front of the face, a little to the side of the punch
    const point = { x: p.x + 0.06 * sgn, y: p.y + 0.02, z: p.z + 0.09 };
    b.rb.applyImpulseAtPoint({ x: dir.x * s.impulse, y: dir.y * s.impulse, z: dir.z * s.impulse }, point, true);
    b.weaken = 0.1;
    const pel = bodies.get('pelvis');
    const share = 0.55;
    pel.rb.applyImpulse({ x: dir.x * s.impulse * share, y: dir.y * s.impulse * share, z: dir.z * s.impulse * share }, true);
    pel.weaken = 0.55;
    // the punch's moment about the feet: the whole body starts to rotate about the
    // support, not just the pelvis (I_body ~ 70 kg.m^2 for a standing man)
    const lever = p.y;
    const axis0 = V.norm(V.cross({ x: 0, y: 1, z: 0 }, dir));
    const wBody = Math.min(3.2, (s.impulse * lever) / 26);
    const pv = pel.rb.angvel();
    pel.rb.setAngvel({ x: pv.x + axis0.x * wBody, y: pv.y + axis0.y * wBody, z: pv.z + axis0.z * wBody }, true);
    S.hitT = 0.34;
    S.offT = Math.max(S.offT, Math.min(1.6, 0.25 + s.impulse / 45));
    S.balance = Math.max(0, S.balance - s.impulse / 150);
    const chest = bodies.get('chest');
    if (chest) chest.weaken = Math.min(chest.weaken, 0.5);
    // the guard breaks: the arms go soft for a moment and fly with the hit
    for (const id of ['uarmL', 'uarmR', 'farmL', 'farmR', 'handL', 'handR']) {
      const arm = bodies.get(id);
      if (arm) arm.weaken = Math.min(arm.weaken, 0.25);
    }
    S.stepTX = Math.max(-0.26, Math.min(0.26, dir.x * s.impulse * 0.004));
    S.stepTZ = Math.max(-0.26, Math.min(0.26, Math.abs(dir.z) * s.impulse * 0.0045));
    S.hits++; S.lastImpulse = s.impulse;
    return s.impulse;
  }

  function worldDirToLocal(d) {
    const c = Math.cos(pose.yaw), sn = Math.sin(pose.yaw);
    return { x: d.x * c - d.z * sn, z: d.x * sn + d.z * c };
  }

  // SHOVE (sustained push): call EVERY fixed step while a hand/body/prop is pushing on him,
  // with the push FORCE in newtons (not an impulse) and the world direction of the push.
  // Works the same for a tracked VR palm, an animated NPC shove, a door, a car bumper or a
  // dog jumping on him. A real shove is a force held over time; the stance servo used to eat
  // it (he stood still). Now the force goes into the body at the contact point, the stance
  // root yields while it lasts, and the feet are sent stepping WITH the push in proportion to
  // the momentum taken in, so he stumbles back over as many steps as it takes, or goes over.
  //   doll.shove('chest', {x,y,z}, 300, FIXED, contactPoint?)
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
    // most of the push goes where the hand is (a high push tips him, a hip push moves him);
    // a share is carried to the pelvis through the trunk so the whole man is moved
    const toPart = legPart ? 0.35 : 0.6;
    b.rb.applyImpulseAtPoint({ x: d.x * J * toPart, y: d.y * J * toPart, z: d.z * J * toPart }, point, true);
    const pel = bodies.get('pelvis');
    pel.rb.applyImpulse({ x: d.x * J * (1 - toPart), y: 0, z: d.z * J * (1 - toPart) }, true);
    const ext = S._extJ || (S._extJ = { x: 0, y: 0, z: 0 });
    ext.x += d.x * J; ext.y += d.y * J * toPart; ext.z += d.z * J;
    if (S.phase === 'limp' || S.phase === 'falling') return J;
    // accumulated shove momentum (leaks away when the push stops)
    S.shoveJ = (S.shoveJ || 0) + J;
    S.shoveDir = d;
    S.offT = Math.max(S.offT, 0.12 + Math.min(0.5, S.shoveJ / 120));
    S.lastImpulse = Math.max(S.lastImpulse || 0, Math.min(95, S.shoveJ));
    S.hitT = Math.max(S.hitT, 0.12);
    S.balance = Math.max(0, S.balance - J / 260);
    if (pel) pel.weaken = Math.min(pel.weaken, 0.6);
    const chest = bodies.get('chest');
    if (chest) chest.weaken = Math.min(chest.weaken, 0.55);
    const L = worldDirToLocal(d);
    const reach = Math.min(0.34, S.shoveJ * 0.0055);
    if (Math.abs(L.x * reach) > Math.abs(S.stepTX)) S.stepTX = Math.max(-0.34, Math.min(0.34, L.x * reach));
    if (Math.abs(L.z * reach) > Math.abs(S.stepTZ)) S.stepTZ = Math.max(-0.34, Math.min(0.34, L.z * reach));
    if (R.kind !== 'stagger' && S.shoveJ > 25) { R.kind = 'stagger'; R.t = 0; R.dur = 0.6 + Math.min(0.6, S.shoveJ / 150); R.dir = d; }
    events.push({ type: 'shove', part: partId, j: J, total: S.shoveJ });
    return J;
  }

  // an outside body (a first person fist) landed: the muscles go slack there for a
  // moment and the stance root lets go, so the contact impulse can move the body.
  function impact(id, strength) {
    const b = bodies.get(id);
    if (b) b.weaken = Math.min(b.weaken, 0.12);
    const chest = bodies.get('chest');
    if (chest && id !== 'chest') chest.weaken = Math.min(chest.weaken, 0.45);
    const pel = bodies.get('pelvis');
    if (pel) pel.weaken = Math.min(pel.weaken, 0.8);
    for (const a of ['uarmL', 'uarmR', 'farmL', 'farmR', 'handL', 'handR']) {
      const arm = bodies.get(a);
      if (arm) arm.weaken = Math.min(arm.weaken, 0.4);
    }
    S.hitT = Math.max(S.hitT, 0.3);
    S.hits++;
    return S.hits;
  }

  // a first person fist landed: the momentum of the fist goes into the struck body and
  // a share of it into the pelvis, so the punch turns the whole man, not one joint.
  // The same physical rule runs for every part: contact point gives the torque,
  // force + angle + current body state give the balance cost and trunk yield.
  function hitAt(id, dirIn, j, pointIn, info) {
    const b = bodies.get(id);
    if (!b) return 0;
    S.lastHitId = id;                            // DOPAMINE G2: the part this hit struck
    const dir = V.norm(dirIn);
    // FAILURE 6: a hard clamp made 110 and 200 N*s play exactly the same. A soft curve
    // keeps every hit distinct with diminishing returns, and the hard cap stays for
    // safety. The 1.58 factor keeps the old 110 N*s feel (it was 110 before) while a
    // bigger blow now lands harder.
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
      j: jj, fatigue: R.fatigue, pain: R.pain, conc, dmg: dmgMax,
      balance: S.balance, feet, lateral, vertical: dir.y, lever, horizontal: hl
    });
    // trunk flex: a blow on the torso below the shoulder line bends the trunk in
    // proportion to load and core state. Contact height is continuous geometry,
    // not a part table, so the same rule covers chest, belly and back. A torso
    // blow that folds him also carries less whole-body translation (the trunk
    // absorbs it), which keeps a body punch from launching him across the yard.
    const chestB = bodies.get('chest'), headB = bodies.get('head');
    const torsoH = (point.y - pose.y) / ST;
    const torsoHit = Math.max(0, Math.min(1, 1 - Math.abs(torsoH - 1.05) / 0.55));
    const foldK = torsoHit * Math.min(1, ld.load * 3.0);
    const linearK = 1 - 0.64 * foldK;
    const axis0 = V.norm(V.cross({ x: 0, y: 1, z: 0 }, dir));
    // momentum split: struck part takes most at the contact point, pelvis carries the rest
    const partK = 0.55 * linearK * Math.min(1, 105 / Math.max(105, jj));
    b.rb.applyImpulseAtPoint({ x: dir.x * jj * partK, y: dir.y * jj * partK, z: dir.z * jj * partK }, point, true);
    b.weaken = Math.min(b.weaken, Math.max(0.10, 0.55 - 0.28 * Math.min(1.6, ld.load)));
    if (id === 'head') headSnap(b, dir, jj, point, info && info.conc);
    if (chestB) {
      // the trunk bends along the actual push direction (axis0 = up x dir), so
      // a front hit folds him back, a side hit folds him sideways and a diagonal
      // hit folds him diagonally. No fixed forward fold for every torso blow.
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
    const pel = bodies.get('pelvis');
    const share = 0.32 * linearK * Math.min(1, 105 / Math.max(105, jj));
    pel.rb.applyImpulse({ x: dir.x * jj * share, y: dir.y * jj * Math.abs(share), z: dir.z * jj * share }, true);
    pel.weaken = Math.min(pel.weaken, Math.max(0.25, 0.55 - 0.2 * ld.load));
    // body tipping about the feet from the blow's moment: high and off-axis hits tip more
    const leverM = Math.max(0.7, point.y - pose.y);
    const wBody = Math.min(2.4, (jj * leverM) / 40) * (0.55 + 0.45 * ld.yieldK) *
      (1 - 0.25 * Math.max(0, dir.y));
    const pv = pel.rb.angvel();
    pel.rb.setAngvel({ x: pv.x + axis0.x * wBody, y: pv.y + axis0.y * wBody, z: pv.z + axis0.z * wBody }, true);
    if (chestB) {
      // the trunk tips with the push too, so a blow from the front carries him
      // away from it instead of folding him forward into the attacker
      const cw = chestB.rb.angvel(), tip = wBody * 0.28;
      chestB.rb.setAngvel({ x: cw.x + axis0.x * tip, y: cw.y + axis0.y * tip, z: cw.z + axis0.z * tip }, true);
      chestB.weaken = Math.min(chestB.weaken, Math.max(0.25, 0.55 - 0.2 * ld.load));
    }
    for (const a of ['uarmL', 'uarmR', 'farmL', 'farmR', 'handL', 'handR']) {
      const arm = bodies.get(a);
      if (arm) arm.weaken = Math.min(arm.weaken, Math.max(0.18, 0.55 - 0.22 * ld.load));
    }
    S.hitT = Math.max(S.hitT, 0.22 + 0.18 * Math.min(1, ld.load));
    S.lockT = Math.max(S.lockT, 0.16 + Math.min(0.10, ld.load * 0.08));
    S.offT = Math.max(S.offT, Math.min(1.8, 0.18 + 0.9 * Math.min(1, ld.load)));
    // balance is spent by the physical load: force, angle, contact height and state
    S.balance = Math.max(0, S.balance - ld.balanceCost);
    S.lastLoad = ld.load;
    S.hits++;
    S.lastImpulse = jj;
    return jj;
  }

  const _stateExtra = { blendRuns: 0, fallN: 0 };
  function state() {
    const pelvis = bodies.get('pelvis').rb.translation();
    _stateExtra.blendRuns = S.blendRuns || 0;
    _stateExtra.fallN = S.fallN || 0;
    const head = bodies.get('head');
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
      hits: S.hits, falls: S.falls, blendRuns: _stateExtra.blendRuns, fallN: _stateExtra.fallN,
      riseT: +(S.riseT || 0).toFixed(2), getupStage: getupStageId(),
      getupResets: S.getupResets || 0,
      lifted: !!S.lifted, grabbed: !!S.grabbed,
      maxAngvel: +maxAngvel.toFixed(2), maxLinvel: +maxLinvel.toFixed(2),
      hitT: +S.hitT.toFixed(2), lockT: +S.lockT.toFixed(2),
      // the root the mesh and the leg IK stand on, and how high each foot is over the floor:
      // a man who floats has both feet over it, a man who teleports has the root jump
      pose: { x: +pose.x.toFixed(3), z: +pose.z.toFixed(3) },
      feetY: [+(bodies.get('footL').rb.translation().y - pose.y).toFixed(2),
        +(bodies.get('footR').rb.translation().y - pose.y).toFixed(2)],
      reaction: R.kind, down: +Math.max(0, S.downT).toFixed(1), dead: S.dead,
      fatigue: +R.fatigue.toFixed(2),
      balance: +S.balance.toFixed(2),
      pain: +R.pain.toFixed(2),
      dmg: { head: +R.dmg.head.toFixed(2), chest: +R.dmg.chest.toFixed(2), arms: +R.dmg.arms.toFixed(2), legs: +R.dmg.legs.toFixed(2) },
      bodies: list.length
    };
  }

  // how far the anchors of the worst joint have come apart: 0 means the skeleton is
  // whole. This is the number that tells a stretched limb from a solid one.
  function stretch() {
    let max = 0, at = null;
    for (const bone of bones) {
      const pa = bone.a.rb.translation(), qa = bone.a.rb.rotation();
      const pb = bone.b.rb.translation(), qb = bone.b.rb.rotation();
      const ra = rotVec(qa, bone.par), rb = rotVec(qb, bone.self);
      const d = Math.hypot(pa.x + ra.x - (pb.x + rb.x), pa.y + ra.y - (pb.y + rb.y),
        pa.z + ra.z - (pb.z + rb.z));
      if (d > max) { max = d; at = bone.b.spec.id; }
    }
    return { max: +max.toFixed(3), at };
  }

  // HANDOFF G: momentum summary for release/throw conservation. Linear COM momentum and an
  // approximate angular momentum (0.4 m r^2 inertia per body; Rapier inertia is not
  // exposed by the compat build).
  function momentum() {
    let m = 0, cx = 0, cy = 0, cz = 0, vx = 0, vy = 0, vz = 0;
    for (const b of list) {
      const mm = b.spec.mass || 0, p = b.rb.translation(), v = b.rb.linvel();
      m += mm; cx += p.x * mm; cy += p.y * mm; cz += p.z * mm;
      vx += v.x * mm; vy += v.y * mm; vz += v.z * mm;
    }
    if (m <= 0) return { mass: 0, com: { x: 0, y: 0, z: 0 }, vcom: { x: 0, y: 0, z: 0 }, angular: { x: 0, y: 0, z: 0 } };
    cx /= m; cy /= m; cz /= m; vx /= m; vy /= m; vz /= m;
    let lx = 0, ly = 0, lz = 0;
    for (const b of list) {
      const mm = b.spec.mass || 0, p = b.rb.translation(), v = b.rb.linvel(), w = b.rb.angvel();
      const rx = p.x - cx, ry = p.y - cy, rz = p.z - cz;
      const ux = v.x - vx, uy = v.y - vy, uz = v.z - vz;
      lx += mm * (ry * uz - rz * uy); ly += mm * (rz * ux - rx * uz); lz += mm * (rx * uy - ry * ux);
      const rad = b.spec.r || 0.12 * ST;
      const I = 0.4 * mm * rad * rad;
      lx += I * w.x; ly += I * w.y; lz += I * w.z;
    }
    return { mass: m, com: { x: cx, y: cy, z: cz }, vcom: { x: vx, y: vy, z: vz }, angular: { x: lx, y: ly, z: lz } };
  }

  const api = { ctl, setBrain, setResidual, jointStrain, bodies, list, step, prepare, finish, reset, resetAt, neutralPose, strike, impact, hitAt, state, stretch, S, V, pose, setPose, ankleAngles, grip, releaseGrip, gripState,
    react, shove, brace, cover, knockout, kill, guardEye, freeze, R, stature: ST, momentum,
    getupStageId, drainEvents: () => events.splice(0, events.length),
    _world: world, _dollId: ++DOLL_SEQ,
    _dbg: { applyDrives, applyBalance, clampVelocities, legIK, world, bones, projectAnchors, swingTwistProject } };
  let reg = DOLL_WORLDS.get(world);
  if (!reg) DOLL_WORLDS.set(world, reg = []);
  reg.push(api);
  return api;
}

// Public rig metadata for RigMapping / integrators.
export const RIG = {
  SPEC, JOINT, JOINT_ANCHORS: JOINT, JOINT_LIMITS, SWING_TWIST, HINGE_JOINT,
  NEUTRAL_POSTURE_RAD, PD_GAINS, PD_TORQUE_RATIOS, JOINT_HIERARCHY
};
export const createActiveRagdoll = createDoll;
