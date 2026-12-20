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
