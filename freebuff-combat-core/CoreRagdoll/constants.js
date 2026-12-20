// =====================================================================================
// CoreRagdoll/constants.js - every tunable of the active-ragdoll core.
//
// Reference skeleton: 15 rigid bodies, 14 articulated joints, 1.78 m human.
// Angles are radians. Impulses are N*s. Lengths are metres.
// =====================================================================================

export const REFERENCE_HEIGHT_M = 1.78;

// ---------------------------------------------------------------- time base
// Fixed physics cadence is locked to 120 Hz. The control / decision layer runs at
// 30 Hz (every 4th physics step) and reads the latest physics state.
export const FIXED_DT = 1 / 120;
export const CONTROL_HZ = 30;
export const CONTROL_DT = 1 / CONTROL_HZ;
export const MAX_DELTA_TIME = 0.1;     // a frame longer than this is clamped
export const MAX_SUBSTEPS = 12;        // at most 12 fixed steps per host frame
export const PHYSICS_SUBSTEPS_PER_CONTROL = 4;

// ---------------------------------------------------------------- knockdown / down state
// Knockdown is a pure ragdoll: no upright torque pulls the pelvis back over the feet.
export const KNOCKDOWN_UPRIGHT_RECOVER_GAIN = 0.0;
// While passive (knocked out / down) the joint PD drives still run at 3% of their
// normal stiffness, so a body settles instead of turning into a loose bag of links.
export const PASSIVE_COMPLIANCE = 0.03;
// Angular drag applied to every body while falling from a knockdown or lying down.
export const DOWNED_ANGULAR_DRAG = 4.5;
export const BASE_LINEAR_DRAG = 0.2;
export const BASE_ANGULAR_DRAG = 1.2;
// High ground friction while down. Feet sit at the top of the band, the rest of the
// body at the bottom.
export const GROUND_FRICTION = 0.92;
export const FOOT_FRICTION = 0.95;

// Shove / knockdown yaw clamping (rad/s, about the pelvis vertical axis).
export const SHOVE_YAW_RATE_MAX = 2.5;
export const KNOCKDOWN_YAW_RATE_MAX = 1.5;

// ---------------------------------------------------------------- joint hierarchy
// 15 rigid bodies. parent = null for the root (pelvis). joint = the 14 articulated
// joints. Positions are the body centres at rest for the 1.78 m reference skeleton.
export const JOINT_HIERARCHY = [
  { id: 'pelvis', parent: null, joint: null },
  { id: 'chest', parent: 'pelvis', joint: 'spine' },
  { id: 'head', parent: 'chest', joint: 'neck' },
  { id: 'uarmL', parent: 'chest', joint: 'shL' },
  { id: 'farmL', parent: 'uarmL', joint: 'elL' },
  { id: 'handL', parent: 'farmL', joint: 'wrL' },
  { id: 'uarmR', parent: 'chest', joint: 'shR' },
  { id: 'farmR', parent: 'uarmR', joint: 'elR' },
  { id: 'handR', parent: 'farmR', joint: 'wrR' },
  { id: 'thighL', parent: 'pelvis', joint: 'hipL' },
  { id: 'shinL', parent: 'thighL', joint: 'knL' },
  { id: 'footL', parent: 'shinL', joint: 'anL' },
  { id: 'thighR', parent: 'pelvis', joint: 'hipR' },
  { id: 'shinR', parent: 'thighR', joint: 'knR' },
  { id: 'footR', parent: 'shinR', joint: 'anR' }
];

// Joint anchors in world space at rest (1.78 m skeleton). Shared by the physics
// sockets and the rig mapping. [x, y, z], facing -Z, +X is the character's LEFT.
export const JOINT_ANCHORS = {
  spine: [0, 1.10, 0],
  neck: [0, 1.47, 0],
  shL: [0.19, 1.44, 0], shR: [-0.19, 1.44, 0],
  elL: [0.195, 1.16, 0], elR: [-0.195, 1.16, 0],
  wrL: [0.195, 0.89, 0], wrR: [-0.195, 0.89, 0],
  hipL: [0.10, 0.92, 0], hipR: [-0.10, 0.92, 0],
  knL: [0.10, 0.48, 0], knR: [-0.10, 0.48, 0],
  anL: [0.10, 0.07, 0], anR: [-0.10, 0.07, 0]
};

// ---------------------------------------------------------------- joint angular limits
// Spherical joints (spine, neck, shoulders, wrists, hips): directional swing cone
// [side, +Z, -Z] and twist about the bone long axis, radians.
// Hinge joints (elbows, knees): fold range about the local X hinge, sideways give.
// Posterior knee bound is [-2.05, -0.04] rad: the knee folds back (negative) and can
// never hyper-extend past a hair of flexion (-0.04).
export const JOINT_LIMITS = {
  spine: { type: 'swing-twist', swing: [0.50, 0.55, 0.80], twist: 0.65 },
  neck:  { type: 'swing-twist', swing: [0.70, 0.75, 0.90], twist: 1.25 },
  shL:   { type: 'swing-twist', swing: [2.75, 2.85, 1.05], twist: 1.65, clamp: 2.85 },
  shR:   { type: 'swing-twist', swing: [2.75, 2.85, 1.05], twist: 1.65, clamp: 2.85 },
  wrL:   { type: 'swing-twist', swing: [0.60, 1.25, 1.25], twist: 0.95 },
  wrR:   { type: 'swing-twist', swing: [0.60, 1.25, 1.25], twist: 0.95 },
  hipL:  { type: 'swing-twist', swing: [0.85, 2.05, 0.55], twist: 0.85 },
  hipR:  { type: 'swing-twist', swing: [0.85, 2.05, 0.55], twist: 0.85 },
  elL:   { type: 'hinge', min: -0.05, max: 2.90, side: 0.07, valgus: 0.25, clamp: [-0.05, 2.90] },
  elR:   { type: 'hinge', min: -0.05, max: 2.90, side: 0.07, valgus: 0.25, clamp: [-0.05, 2.90] },
  knL:   { type: 'hinge', min: -2.05, max: -0.04, side: 0.02, posterior: [-2.05, -0.04] },
  knR:   { type: 'hinge', min: -2.05, max: -0.04, side: 0.02, posterior: [-2.05, -0.04] },
  anL:   { type: 'ankle', pitch: [-0.70, 0.36], roll: 0.40, yaw: 0.45,
           swing: [0.45, 0.45, 0.80], twist: 0.65 },
  anR:   { type: 'ankle', pitch: [-0.70, 0.36], roll: 0.40, yaw: 0.45,
           swing: [0.45, 0.45, 0.80], twist: 0.65 }
};

// Neutral posture, radians, per articulated joint, about the joint's local X axis
// (hinges) or the closest anatomical neutral for spherical joints. A deterministic
// reset places every body at this pose before the PD drives are re-enabled.
export const NEUTRAL_POSTURE_RAD = {
  spine: 0, neck: 0,
  shL: 0, shR: 0,
  elL: 0, elR: 0,
  wrL: 0, wrR: 0,
  hipL: 0, hipR: 0,
  knL: -0.04, knR: -0.04,
  anL: 0, anR: 0
};

// ---------------------------------------------------------------- PD torque drives
// kp, kd, tmax per body (the drive hangs from that body's joint). The ratios are
// tmax normalised to the chest (spine) drive = 1.0. A new rig can keep the ratios
// and scale by one master torque.
export const PD_GAINS = {
  pelvis: { kp: 80,  kd: 3.0,  tmax: 40 },
  chest:  { kp: 110, kd: 22.0, tmax: 80 },
  head:   { kp: 70,  kd: 4.0,  tmax: 16 },
  uarmL:  { kp: 120, kd: 4.0,  tmax: 34 }, uarmR: { kp: 120, kd: 4.0, tmax: 34 },
  farmL:  { kp: 130, kd: 3.0,  tmax: 30 }, farmR: { kp: 130, kd: 3.0, tmax: 30 },
  handL:  { kp: 90,  kd: 2.0,  tmax: 14 }, handR: { kp: 90,  kd: 2.0, tmax: 14 },
  thighL: { kp: 300, kd: 15.0, tmax: 140 }, thighR: { kp: 300, kd: 15.0, tmax: 140 },
  shinL:  { kp: 200, kd: 7.5,  tmax: 90 }, shinR:  { kp: 200, kd: 7.5,  tmax: 90 },
  footL:  { kp: 60,  kd: 2.0,  tmax: 60 }, footR:  { kp: 60,  kd: 2.0,  tmax: 60 }
};

// Per-joint torque ratio (tmax / 80) for each of the 14 articulated joints.
export const PD_TORQUE_RATIOS = {
  spine: 1.0, neck: 0.2,
  shL: 0.425, shR: 0.425,
  elL: 0.375, elR: 0.375,
  wrL: 0.175, wrR: 0.175,
  hipL: 1.75, hipR: 1.75,
  knL: 1.125, knR: 1.125,
  anL: 0.75, anR: 0.75
};

// ---------------------------------------------------------------- fracture logic
// Procedural bone-snap / limb fracture thresholds. Contact velocity is the fist or
// held-weapon contact speed (v_contact, m/s); impulse in N*s.
export const FRACTURE = {
  armImpulse: 40,             // N*s through an arm joint
  legImpulse: 70,             // N*s through a leg joint
  armVelocity: 7.0,           // m/s contact velocity at an arm
  legVelocity: 9.5,           // m/s contact velocity at a leg
  armTorque: 140,             // N*m lever load at elbow/wrist
  legTorque: 180,             // N*m lever load at hip/knee
  dangleCompliance: 0.04,     // 0.04x passive compliance for a fractured limb
  fractureAngulationRad: 0.55,// permitted permanent angulation of the broken limb
  breakLimitGive: 0.8,        // extra hinge/cone range (rad) freed at the break
  partToJoint: {
    uarmL: 'shL', uarmR: 'shR', farmL: 'elL', farmR: 'elR', handL: 'wrL', handR: 'wrR',
    thighL: 'hipL', thighR: 'hipR', shinL: 'knL', shinR: 'knR', footL: 'anL', footR: 'anR'
  },
  // bodies driven by each joint (the joint's child and everything under it)
  jointToBodies: {
    shL: ['uarmL', 'farmL', 'handL'], shR: ['uarmR', 'farmR', 'handR'],
    elL: ['farmL', 'handL'], elR: ['farmR', 'handR'],
    wrL: ['handL'], wrR: ['handR'],
    hipL: ['thighL', 'shinL', 'footL'], hipR: ['thighR', 'shinR', 'footR'],
    knL: ['shinL', 'footL'], knR: ['shinR', 'footR'],
    anL: ['footL'], anR: ['footR']
  }
};

// Default world-space skeletons are sized to a 1.78 m human. Stature scaling is
// clamped so a bad headset/calibration reading cannot make a giant or a child.
export const STATURE_MIN = 0.85;
export const STATURE_MAX = 1.12;
export const RIG_EYE_HEIGHT = 1.66;
