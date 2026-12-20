// =====================================================================================
// HitDetection/trauma.js - mass / hardness trauma scaling and concussive KO thresholds.
//
// Pure arithmetic: no Rapier, no THREE. The stateful body model lives in body.js and
// uses the same constants; this file exposes the pure decisions for callers that
// need to classify an impact before or instead of applying it to a body model.
// =====================================================================================

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

// Surface hardness: a stiffer, thinner contact makes a shorter pulse and a higher
// peak for the same impulse. 1.0 = bare knuckle.
export const HARDNESS = {
  glove: 0.45, knuckle: 1.0, palm: 0.5, elbow: 1.15, ball: 0.3, foot: 1.6,
  canvas: 0.35, asphalt: 2.4, concrete: 2.6, wood: 1.8, metal: 3.0, steel: 3.2,
  brick: 2.6, bat: 2.8, pipe: 3.0, weapon: 2.8, edge: 3.4, curb: 3.2, glass: 3.0
};

// Contact pulse length in ms. A shorter pulse = higher peak acceleration on the head.
export const CONTACT_MS = {
  glove: 22, knuckle: 12, palm: 18, elbow: 9, ball: 30, foot: 10,
  hard: 4, bat: 5, pipe: 4, weapon: 5, edge: 3
};

export const HEAD_MASS = 5.0;          // kg
export const HEAD_INERTIA = 0.045;     // kg*m^2 about the neck
export const CONCUSSION_G = 45;        // g below which the head takes the hit

// Concussive KO thresholds.
//   recoverableKO: knocked out, wakes up and recovers (seconds to ~1 minute).
//   criticalHeadTrauma: skull/brain trauma that is life-threatening (hard surface
//   above 220 g, or concussion index >= 1.9). With lethal:false (default for games)
//   this becomes a long recoverable KO instead of death.
export const KO = {
  brainKO: 0.9,               // concussion index that loses consciousness
  brainDeath: 1.9,            // concussion index of critical brain trauma
  bareKnuckleOneShotG: 158,
  glovedOneShotG: 200,
  universalOneShotG: 290,
  oneShotOmega: 85,           // rad/s rotational speed of the head
  skullHardSurfaceG: 220,     // hard surface (hardness >= 2.0) and g >= 220
  hardSurfaceMin: 2.0,
  recoverable: { minKoSeconds: 3.5, maxKoSeconds: 58.5, minGloved: 4.5, maxGloved: 30.5 },
  criticalKoSeconds: 35,
  seizureFloorG: 255          // fencing response / convulsion only for very hard hits
};

// Effective head acceleration (g) from impulse and hardness.
//   targetMass: mass of the struck part (head 5 kg, torso 22 kg, limb 6 kg)
export function massHardnessG({ j, targetMass = 6, surface = 'knuckle', hardness = null, contactMs = null }) {
  const hard = hardness != null ? hardness : (HARDNESS[surface] ?? 1);
  const ms = contactMs != null ? contactMs : (CONTACT_MS[surface] ?? (hard > 1.5 ? 4 : 12));
  const dv = Math.max(0, j || 0) / Math.max(0.1, targetMass);
  return { g: (dv / (ms / 1000)) / 9.81 * hard, hardness: hard, contactMs: ms };
}

// Rotational load on the head about the neck, rad/s.
export function rotationalLoad(j, isHead = true) {
  return ((Math.max(0, j || 0)) * (isHead ? 0.075 : 0.02)) / HEAD_INERTIA;
}

// Concussion index added by one head impact (0..1.1 scale).
export function concussionAdd({ g, omega, zone = 'face', hardness = 1, boxing = false }) {
  if (boxing) {
    const add = clamp((g - 30) / 250, 0, 1) * 0.35 + clamp((omega - 25) / 80, 0, 1) * 0.45 +
      (zone === 'jaw' || zone === 'temple' ? 0.04 : 0);
    return add * 0.72;
  }
  let add = clamp((g - CONCUSSION_G) / 260, 0, 1.1) * 0.55 + clamp((omega - 35) / 70, 0, 1) * 0.45 +
    (zone === 'jaw' || zone === 'temple' ? 0.05 : 0);
  if (hardness >= 2) add *= 1.8;
  return add;
}

// Pure KO decision for a head impact.
export function concussiveKO({ g = 0, omega = 0, hardness = 1, boxing = false, conc = 0, wear = 0 }) {
  const oneShot = boxing
    ? (g >= KO.glovedOneShotG || omega >= KO.oneShotOmega)
    : ((g >= KO.bareKnuckleOneShotG && hardness >= 1) || g >= KO.universalOneShotG);
  const threshold = KO.brainKO * (boxing ? 1 - 0.55 * wear : 1);
  return conc >= threshold || oneShot;
}

// Full head trauma classification: recoverable KO vs critical head trauma.
export function headTraumaClass({
  g = 0, omega = 0, surface = 'knuckle', hardness = null, boxing = false,
  conc = 0, wear = 0, lethal = false, contactMs = null
}) {
  const hard = hardness != null ? hardness : (HARDNESS[surface] ?? 1);
  const ms = contactMs != null ? contactMs : (CONTACT_MS[surface] ?? (hard > 1.5 ? 4 : 12));
  const skullOnHard = hard >= KO.hardSurfaceMin && g >= KO.skullHardSurfaceG;
  const brainTooFar = conc >= KO.brainDeath;
  const criticalHeadTrauma = skullOnHard || brainTooFar;
  const koNow = concussiveKO({ g, omega, hardness: hard, boxing, conc, wear });
  const recoverableKO = koNow && !criticalHeadTrauma;
  const sev = clamp((conc - KO.brainKO) / 1.0, 0, 1);
  let koSeconds = 0;
  if (koNow) {
    koSeconds = (boxing ? KO.recoverable.minGloved : KO.recoverable.minKoSeconds) +
      sev * (boxing ? 26 : 55) + (g > 180 ? 30 : 0);
  }
  let fatal = false;
  if (criticalHeadTrauma) {
    if (lethal) fatal = true;
    else koSeconds = Math.max(koSeconds, KO.criticalKoSeconds);
  }
  return {
    hardness: hard, contactMs: ms,
    koNow, recoverableKO, criticalHeadTrauma, fatal,
    koSeconds: +koSeconds.toFixed(2),
    severe: criticalHeadTrauma || g > 180
  };
}

// Impact of a fixed collider / scenery on the head. `shape` is 'cuboid' | 'cylinder'
// | 'ball' | 'capsule' | 'edge' | 'other'. `half` are cuboid half extents.
// Returns the surface name and whether the collider is an edge/thin hard feature.
export function surfaceFromCollider({ shape = 'other', half = null, arena = null } = {}) {
  if (shape === 'cylinder' || shape === 'ball' || shape === 'capsule') return { surface: 'metal', edge: false, hardness: HARDNESS.metal };
  if (shape === 'edge') return { surface: 'edge', edge: true, hardness: HARDNESS.edge };
  if (shape === 'cuboid') {
    if (!half) return { surface: 'concrete', edge: false, hardness: HARDNESS.concrete };
    const thin = Math.min(half.x, half.y, half.z);
    const big = Math.max(half.x, half.y, half.z);
    if (thin <= 0.06) {
      const edge = thin <= 0.025;                     // rail, curb, thin metal edge
      return { surface: edge ? 'edge' : (arena === 'ring' ? 'metal' : 'wood'), edge, hardness: edge ? HARDNESS.edge : (arena === 'ring' ? HARDNESS.metal : HARDNESS.wood) };
    }
    if (thin >= 0.4) return { surface: 'concrete', edge: false, hardness: HARDNESS.concrete };
    if (big >= 1.5) return { surface: 'concrete', edge: false, hardness: HARDNESS.concrete };
    return { surface: 'wood', edge: false, hardness: HARDNESS.wood };
  }
  return { surface: 'concrete', edge: false, hardness: HARDNESS.concrete };
}

// Hard-surface vs recoverable head impact for the floor / wall / edge case.
// `speedDrop` is the head speed lost in one step (m/s). `j = 5 * drop * 0.9` is the
// game-scale impulse the floor pass gives the body model.
export function surfaceImpact({ part = 'head', speedDrop = 0, surface = 'concrete', edge = false,
  hardness = null, boxing = false, conc = 0, wear = 0, lethal = false }) {
  if (!(speedDrop > 0)) return null;
  const hard = hardness != null ? hardness : (edge ? HARDNESS.edge : (HARDNESS[surface] ?? 2.6));
  const j = 5 * speedDrop * 0.9;
  const { g } = massHardnessG({ j, targetMass: part === 'head' ? HEAD_MASS : 22, hardness: hard, surface: edge ? 'edge' : surface });
  const omega = part === 'head' ? rotationalLoad(j, true) : 0;
  const cls = headTraumaClass({ g, omega, hardness: hard, boxing, conc, wear, lethal });
  return { j: +j.toFixed(2), g: Math.round(g), omega: Math.round(omega), surface: edge ? 'edge' : surface, ...cls };
}

// Quick check whether a part id is an arm or a leg (used for fracture thresholds).
export function limbKind(part) {
  if (/^(uarm|farm|hand)/.test(part || '')) return 'arm';
  if (/^(thigh|shin|foot)/.test(part || '')) return 'leg';
  return null;
}
