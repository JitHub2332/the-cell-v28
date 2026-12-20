// =====================================================================================
// impact.js - the small pure decisions behind a hit.
//
// vr.js owns the physics; these functions only do arithmetic, so a headless test can
// check them without a browser. Nothing here touches Rapier or three.
// =====================================================================================

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

// ---------------------------------------------------------------- static scenery
// DOPAMINE G6: a head that hits a post, a rope, a backboard or a wall must hurt like that
// surface, not like the floor. Every fixed collider is named once, by its shape and size.
//   shape: 'cuboid' | 'cylinder' | 'ball' | 'capsule' | 'other'
//   half:  { x, y, z } half-extents of a cuboid
//   y:     world height of the collider
//   floorY: the fighters' floor
// Returns a surface name from body.js's SURFACE table, or null for the deck, which
// checkFloor() already owns.
export function classifyStaticSurface(o = {}) {
  const floorY = o.floorY == null ? 0 : o.floorY;
  const y = o.y == null ? floorY : o.y;
  if (y <= floorY + 0.25) return null;                 // the deck: the floor pass owns it
  const shape = o.shape || 'other';
  if (shape === 'cylinder' || shape === 'ball' || shape === 'capsule') return 'metal';
  if (shape === 'cuboid') {
    const h = o.half;
    if (!h) return 'concrete';
    const thin = Math.min(h.x, h.y, h.z);
    const big = Math.max(h.x, h.y, h.z);
    if (thin <= 0.06) return o.arena === 'ring' ? 'metal' : 'wood';   // rope, board, fence
    if (big >= 1.5) return 'concrete';                                 // wall, big plinth
    return 'wood';                                                    // bench, crate
  }
  return 'concrete';
}

// ---------------------------------------------------------------- head impact
// A speed drop of 3 m/s or more inside one step, with no fist involved and away from the
// floor, is his head hitting something hard. The scale is the one checkFloor() uses:
// damage gets 5 x the impact speed x 0.9, which body.js turns into coup / concussion.
export const HEAD_DROP = 3.0;
export function headImpact(o = {}) {
  if (o.fistHit) return null;                    // a fist is the damage() path, not this
  if (o.nearFloor) return null;                  // the floor pass already sent it
  const prev = o.prevSpeed == null ? 0 : o.prevSpeed;
  const now = o.speed == null ? 0 : o.speed;
  const drop = prev - now;
  if (!(drop > HEAD_DROP)) return null;
  return { drop: +drop.toFixed(2), j: 5 * drop * 0.9 };
}

// ---------------------------------------------------------------- head on scenery
// vr.js's checkHeadImpacts() and the headless test both come through here: name the
// thing the head hit, then decide if the stop was hard enough. The two decisions stay
// in one place, so the test measures the same path the game runs and not a copy of it.
//   collider: { arena, shape, half, y, floorY } for the fixed thing the head touched
// Returns { surf, j, drop }, or null for the deck, a soft bump or a fist hit.
export function headOnScenery(o = {}) {
  const surf = classifyStaticSurface(o.collider || {});
  if (!surf) return null;                        // the deck: checkFloor() owns it
  const hit = headImpact({
    prevSpeed: o.prevSpeed, speed: o.speed, fistHit: o.fistHit, nearFloor: o.nearFloor
  });
  if (!hit) return null;
  return { surf, j: hit.j, drop: hit.drop };
}

// ---------------------------------------------------------------- core twist
// Your whole body turning into the punch. The fist's tangent about your head is the way
// it travels when you turn; the more that lines up with the blow, the more of your turn
// is in the hit. 0 = arm only, 1 = all of it.
export function coreTwist(o = {}) {
  const yr = o.yawRate || 0;
  if (Math.abs(yr) < 1e-3) return 0;
  const hx = (o.head && o.head.x) || 0, hz = (o.head && o.head.z) || 0;
  const fx = (o.fist && o.fist.x) || 0, fz = (o.fist && o.fist.z) || 0;
  const rx = fx - hx, rz = fz - hz;
  const r = Math.hypot(rx, rz);
  if (r < 0.05) return 0;                        // the fist is at your own head: no lever
  const d = o.dir || { x: 0, y: 0, z: 0 };
  const dl = Math.hypot(d.x, d.z);
  if (dl < 1e-4) return 0;
  // a turn about +Y moves a point r by (rz, 0, -rx) / |r|
  const s = yr > 0 ? 1 : -1;
  const tx = s * (rz / r), tz = s * (-rx / r);
  const along = (tx * d.x + tz * d.z) / dl;
  return clamp(along, 0, 1) * Math.min(1, Math.abs(yr) / 4);
}

// ---------------------------------------------------------------- follow-through
// commit = the fist's speed now, over its fastest of the last six frames. Over 0.9 means
// you drove through the blow; under 0.6 means you pulled it.
export function punchCommit(hist) {
  const a = hist && hist.length ? hist : [0];
  let mx = 0;
  for (const v of a) mx = Math.max(mx, v || 0);
  const now = a[a.length - 1] || 0;
  return mx > 1e-4 ? clamp(now / mx, 0, 1) : 0;
}

export const PUNCH_MAX = 1.47;

// The two factors together, under the cap the readme asks for. An arm-only punch at its
// peak is about 1.1x; a pulled one is below 1; a twisting, committed one reaches the cap.
export function punchScale(o = {}) {
  const twist = clamp(o.twist || 0, 0, 1);
  const commit = clamp(o.commit == null ? 1 : o.commit, 0, 1);
  return Math.min(PUNCH_MAX, (1 + 0.35 * twist) * (0.75 + 0.35 * commit));
}

// ---------------------------------------------------------------- hit load
// One physical scale for every hit reaction, whatever body part was touched.
// Force, angle (off-axis), contact height and the man's current state decide how
// much balance, tone and step the blow buys. No body-part outcome tables.
//   j: impulse N*s            lateral: 0 = straight through, 1 = pure side
//   vertical: dir.y (-0.4..0.6), lever: contact height / standing torso height
//   balance, fatigue, pain, conc, dmg, feet: current 0..1 body state
//   horizontal: 0..1 share of the blow that is horizontal
// Returns force/load/toneDip/stepReach/balanceCost.
export function hitLoad(o = {}) {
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
  const yieldK = clamp(0.55 + 0.35 * fatigue + 0.25 * pain + 0.24 * conc + 0.26 * dmg +
    0.30 * (1 - balance) + 0.18 * (1 - feet), 0.32, 1.8);
  const angleK = 0.72 + 0.38 * lateral;          // an off-axis hit spends more balance
  const heightK = 0.86 + 0.24 * Math.max(0, lever - 0.55);
  const load = force * yieldK * angleK * heightK *
    (1 - 0.18 * Math.max(0, vertical)) * (0.55 + 0.45 * horizontal);
  return {
    force, yieldK, lateral, lever, load,
    stagger: clamp(load / 0.9, 0, 1.8),
    toneDip: clamp(0.9 * Math.max(0, load - 0.18), 0, 0.85),
    // moderate blows cost a little balance; only a real load spends most of it
    balanceCost: clamp((0.10 + 0.95 * Math.max(0, load - 0.15) * (1 + 0.35 * lateral) +
      3.0 * Math.max(0, load - 0.38)), 0, 1.25),
    stepReach: clamp(0.30 * force * (0.65 + 0.55 * yieldK) * (0.4 + 0.6 * horizontal), 0, 0.34)
  };
}

// ---------------------------------------------------------------- hand contact shape
// Signed gap from a point to a doll body collider (matches Rapier's shape exactly):
//   capsule: segment along the body's LOCAL Y from -hh to +hh, radius r
//   cuboid:  half extents box (used by feet)
// The point offset and body rotation are in world space. A hand can connect from any
// angle and while the student is rotated (arms raised, bent over, lying on the floor),
// so the test must follow the body's own orientation instead of a fixed upright cylinder.
// Returns gap minus `extra`; negative = inside the expanded shape.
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
export function bodyGapAt(dx, dy, dz, q, spec, extra = 0) {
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

// Hand approach speed, independent of which way the swing comes from (straight, hook,
// uppercut, backhand, sideways slap). closing = speed along the line to the body
// centre; hv = tracked hand velocity; sweepSpeed = fist travel over the last step.
// A fast angled swing still counts; a resting hand (all near zero) does not.
export function handHitSpeed(o = {}) {
  const hv = o.hv || { x: 0, y: 0, z: 0 };
  const handSpeed = Math.hypot(hv.x, hv.y, hv.z);
  const closing = Math.max(0, o.closing || 0);
  const sweepSpeed = Math.max(0, o.sweepSpeed || 0);
  return Math.max(closing * 1.5, handSpeed * 1.25, sweepSpeed * 1.25);
}

// =====================================================================================
// Shared bruise / body-zone math used by the trauma model and the gore system.
// (Extracted from the combat rules; pure arithmetic, no renderer or physics import.)
// =====================================================================================
const _clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const _lerp = (a, b, t) => a + (b - a) * t;
const _smooth = (t) => { t = _clamp(t, 0, 1); return t * t * (3 - 2 * t); };

// colour MULTIPLIER (1,1,1 = untouched skin) for a bruise of amount 0..1 at age seconds,
// at falloff f (1 = centre of the mark). Fresh red -> purple peak -> yellow-green.
export function bruiseTint(age = 0, amount = 0, f = 1) {
  const a = _clamp(amount, 0, 1), ff = _clamp(f, 0, 1);
  if (a <= 0.01 || ff <= 0) return { r: 1, g: 1, b: 1, t: 0 };
  const stops = [
    [0,   0.62, 0.16, 0.14],
    [18,  0.50, 0.13, 0.26],
    [60,  0.36, 0.12, 0.34],
    [150, 0.42, 0.24, 0.30],
    [300, 0.58, 0.52, 0.28]
  ];
  let cr = stops[stops.length - 1][1], cg = stops[stops.length - 1][2], cb = stops[stops.length - 1][3];
  for (let i = 0; i < stops.length - 1; i++) {
    const [t0, r0, g0, b0] = stops[i], [t1, r1, g1, b1] = stops[i + 1];
    if (age >= t0 && age <= t1) {
      const k = _smooth((age - t0) / Math.max(1, t1 - t0));
      cr = _lerp(r0, r1, k); cg = _lerp(g0, g1, k); cb = _lerp(b0, b1, k);
      break;
    }
  }
  const core = ff * (0.45 + 0.55 * ff);
  const t = _clamp(Math.pow(a, 0.72) * core * 1.05, 0, 0.96);
  return { r: 1 - (1 - cr) * t, g: 1 - (1 - cg) * t, b: 1 - (1 - cb) * t, t };
}

// how much one hit adds to a mark (severity in, amount out)
export function bruiseGain(sev, hits = 1, current = 0) {
  const s = _clamp(sev, 0, 1);
  const repeat = 1 + Math.min(1.2, Math.max(0, hits - 1) * 0.25);
  return _clamp((0.16 + 0.55 * s) * repeat * (1 - 0.45 * _clamp(current, 0, 1)), 0, 1);
}

// fade: amount left after dt seconds
export function bruiseFade(amount, age, dt) {
  const rate = age < 45 ? 0.0006 : age < 150 ? 0.0022 : 0.0045;
  return Math.max(0, amount - rate * dt);
}

// body-shot zones in chest-local space (+x his left, -z front, y relative to centre)
export function bodyZone(part, local) {
  if (part === 'pelvis') return 'gut';
  if (part !== 'chest') return null;
  const l = local || { x: 0, y: -0.05, z: -0.12 };
  if (l.x < -0.055 && l.y < 0.02) return 'liver';
  if (Math.abs(l.x) < 0.075 && l.y > -0.16 && l.y < 0.10) return 'solar';
  if (Math.abs(l.x) >= 0.075) return l.x > 0 ? 'ribsL' : 'ribsR';
  return 'solar';
}
export const BODY_ZONE_K = { liver: 1.7, solar: 1.35, ribsL: 1.1, ribsR: 1.1, gut: 1.0 };

// delayed liver shutdown: 2-4 s after a solid liver shot; returns delay s or 0
export function liverDelay(imp, wear) {
  if (imp < 26 && !(wear > 0.4 && imp > 16)) return 0;
  return Math.max(2, Math.min(4, 4.2 - imp / 45 - wear * 1.2));
}
