// =====================================================================================
// RigMapping/twistWeights.js - 3-ring forearm twist / wrist weight blending.
//
// A forearms twists along its length (pronation / supination). Skin or a sleeve that
// follows only the forearm or only the hand shears at the wrist. This splits the twist
// across three rings and blends the wrist between forearm and hand weights.
//
// Pure math + an optional helper that writes the rotations onto three ring objects.
// =====================================================================================

export const TWIST_RING_COUNT = 3;
// Fraction of the forearm twist carried by ring 0 (near elbow), ring 1, ring 2 (near wrist).
export const DEFAULT_RING_FRACTIONS = [0.25, 0.35, 0.40];
// Fraction of the total forearm roll carried by the hand bone itself.
export const DEFAULT_WRIST_TWIST_SHARE = 0.15;

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

// Quadratic-bezier partition across the 3 rings for a normalized twist progress t
// (0 = twist held at the elbow, 1 = twist arrived at the wrist). Weights sum to 1.
export function ringWeights(t) {
  const x = clamp(t, 0, 1);
  const a = (1 - x) * (1 - x);
  const b = 2 * x * (1 - x);
  const c = x * x;
  return [a, b, c];
}

// Distribute an axial twist angle (radians) across 3 forearm rings + hand.
// Returns ring rotations (radians about the forearm long axis), the hand rotation,
// per-ring [forearm, hand] skin blend weights and the total.
export function distributeTwist(angleRad, opts = {}) {
  const fractions = opts.ringFractions || DEFAULT_RING_FRACTIONS;
  const wristShare = opts.wristShare != null ? opts.wristShare : DEFAULT_WRIST_TWIST_SHARE;
  const handAngle = angleRad * wristShare;
  const forearmAngle = angleRad * (1 - wristShare);
  const rings = fractions.map((f) => forearmAngle * f);
  // weights: ring 0 mostly forearm, ring 2 mostly hand; quadratic curve
  const weights = [0, 1, 2].map((i) => {
    const t = i / (TWIST_RING_COUNT - 1);
    const hand = clamp(Math.pow(t, 1.6), 0, 1);
    return { forearm: +(1 - hand).toFixed(4), hand: +hand.toFixed(4) };
  });
  return { rings, hand: handAngle, weights, total: angleRad };
}

// Wrist bend weight blending: hand bone and forearm bone share the wrist band as a
// smooth function of bend angle (radians) and a normalized ring position t (0 = forearm
// side, 1 = hand side). Returns weights that sum to 1 for the wrist band.
export function wristBlendWeights(bendRad = 0, t = 0.5, opts = {}) {
  const maxBend = opts.maxBend || 1.25;
  const bendK = clamp(Math.abs(bendRad) / maxBend, 0, 1);
  // the more the wrist bends, the more the hand bone takes the wrist band
  const x = clamp(t + bendK * 0.15, 0, 1);
  const hand = x * x * (3 - 2 * x);              // smoothstep ring blend
  return {
    forearm: +(1 - hand).toFixed(4),
    hand: +hand.toFixed(4),
    bendK: +bendK.toFixed(4),
    t: x
  };
}

// Convenience: apply a twist + wrist bend to ring objects (each only needs a
// quaternion with setFromAxisAngle(x, y, z, angle) like THREE.Quaternion).
//   rings: [ring0, ring1, ring2] forearm twist rings (optional)
//   hand:  hand/forearm end object (optional)
export function applyTwistRings(bones = {}, angleRad = 0, opts = {}) {
  const dist = distributeTwist(angleRad, opts);
  const axis = opts.axis || { x: 0, y: 1, z: 0 };   // long axis of the forearm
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
