// =====================================================================================
// HitDetection/fist.js - closed-fist compound collider envelope and contact velocity.
//
// Hand frame (same convention as the reference hand model):
//   origin = wrist, fingers point -Z, palm faces -Y, back of hand +Y,
//   +X = thumb side on a LEFT hand (mirror with side = -1 for the right hand).
//
// The closed fist is a compound of three regions:
//   - knuckles: four metacarpal-head spheres + a ridge capsule across them
//   - thumb ridge: capsule lying across the curled index/middle phalanges
//   - palm / underside: box for the palm mass plus a flatter box for the heel/underside
// =====================================================================================

export const FIST_MASS = 2.2;           // kg, effective fist mass incl. the arm (gloved: 3.0)
export const WEAPON_HARDNESS = 2.8;     // default hardness of a held blunt weapon

// Local-space shapes. Unlisted fields are 0 / unused.
export const FIST_ENVELOPE = {
  knuckles: {
    // four knuckle heads spread along X; middle/ring sit ~3 mm higher (dorsal)
    spheres: [
      { name: 'knuckle_index',  center: [ 0.030, 0.014, -0.108], radius: 0.0155 },
      { name: 'knuckle_middle', center: [ 0.010, 0.017, -0.117], radius: 0.0165 },
      { name: 'knuckle_ring',   center: [-0.010, 0.016, -0.114], radius: 0.0160 },
      { name: 'knuckle_pinky',  center: [-0.030, 0.012, -0.104], radius: 0.0145 }
    ],
    // ridge capsule across the knuckle row (proximal phalanx heads)
    ridge: { name: 'knuckle_ridge', a: [-0.044, 0.004, -0.098], b: [ 0.040, 0.006, -0.100], radius: 0.0145 }
  },
  thumbRidge: {
    name: 'thumb_ridge', a: [ 0.028, -0.006, -0.052], b: [ 0.043, -0.020, -0.094], radius: 0.0135
  },
  palm: {
    name: 'palm', shape: 'box', center: [0, -0.010, -0.052], halfExtents: [0.040, 0.018, 0.045],
    radius: 0.018
  },
  underside: {
    name: 'palm_underside', shape: 'box', center: [0, -0.030, -0.050], halfExtents: [0.034, 0.011, 0.038],
    radius: 0.011
  },
  heel: { name: 'heel_of_hand', center: [0, -0.012, -0.014], radius: 0.019 }
};

// Flattened list of compound collider parts, used for both physics colliders and
// swept overlap tests.
export function fistParts(opts = {}) {
  const s = opts.scale || 1;
  const mirror = opts.side === -1 ? -1 : 1;
  const out = [];
  const mx = (a) => [a[0] * mirror * s, a[1] * s, a[2] * s];
  const K = FIST_ENVELOPE.knuckles;
  for (const sp of K.spheres)
    out.push({ name: sp.name, role: 'knuckles', shape: 'ball', center: mx(sp.center), radius: sp.radius * s });
  out.push({ name: K.ridge.name, role: 'knuckles', shape: 'capsule',
    a: mx(K.ridge.a), b: mx(K.ridge.b), radius: K.ridge.radius * s });
  const T = FIST_ENVELOPE.thumbRidge;
  out.push({ name: T.name, role: 'thumb', shape: 'capsule', a: mx(T.a), b: mx(T.b), radius: T.radius * s });
  const P = FIST_ENVELOPE.palm, U = FIST_ENVELOPE.underside, H = FIST_ENVELOPE.heel;
  out.push({ name: P.name, role: 'palm', shape: 'box', center: mx(P.center),
    halfExtents: [P.halfExtents[0] * s, P.halfExtents[1] * s, P.halfExtents[2] * s] });
  out.push({ name: U.name, role: 'underside', shape: 'box', center: mx(U.center),
    halfExtents: [U.halfExtents[0] * s, U.halfExtents[1] * s, U.halfExtents[2] * s] });
  out.push({ name: H.name, role: 'palm', shape: 'ball', center: mx(H.center), radius: H.radius * s });
  return out;
}

// ------------------------------------------------------------------ vector helpers
const v3 = (x, y, z) => ({ x, y, z });
const add = (a, b) => v3(a.x + b.x, a.y + b.y, a.z + b.z);
const sub = (a, b) => v3(a.x - b.x, a.y - b.y, a.z - b.z);
const scale = (a, s) => v3(a.x * s, a.y * s, a.z * s);
const cross = (a, b) => v3(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x);
const quatRot = (q, v) => {
  const { x, y, z, w } = q;
  const tx = 2 * (y * v.z - z * v.y), ty = 2 * (z * v.x - x * v.z), tz = 2 * (x * v.y - y * v.x);
  return v3(v.x + w * tx + (y * tz - z * ty), v.y + w * ty + (z * tx - x * tz), v.z + w * tz + (x * ty - y * tx));
};

// v_contact = v_hand + cross(omega_hand, r_offset)
// handVel / handOmega: world linear velocity and angular velocity of the hand.
// rOffset: world vector from the hand's origin (tracked wrist) to the contact point.
export function contactVelocity(handVel, handOmega, rOffset) {
  const o = rOffset || v3(0, 0, 0);
  const w = handOmega || v3(0, 0, 0);
  const v = handVel || v3(0, 0, 0);
  const wxo = cross(w, o);
  return { x: v.x + wxo.x, y: v.y + wxo.y, z: v.z + wxo.z };
}

// Held-weapon contact: the weapon rides a socket offset from the hand. Its point of
// contact may add the weapon's own rigid motion (if the weapon is also simulated).
export function heldWeaponContact({ handVel, handOmega, rOffset, weaponLinVel = null, weaponAngVel = null, rWeapon = null }) {
  const handPart = contactVelocity(handVel, handOmega, rOffset);
  if (!weaponLinVel && !weaponAngVel) return handPart;
  const extra = contactVelocity(weaponLinVel || v3(0, 0, 0), weaponAngVel || v3(0, 0, 0), rWeapon || v3(0, 0, 0));
  return add(handPart, extra);
}

// World-space representation of the closed-fist envelope for a hand pose.
export function fistEnvelopeWorld(pose, opts = {}) {
  const p = pose.p || pose.position || v3(0, 0, 0);
  const q = pose.q || pose.quaternion || { x: 0, y: 0, z: 0, w: 1 };
  const parts = fistParts(opts);
  const arr = (a) => v3(a[0], a[1], a[2]);
  return parts.map((part) => {
    if (part.shape === 'ball') return { ...part, center: add(p, quatRot(q, arr(part.center))) };
    if (part.shape === 'capsule') return { ...part, a: add(p, quatRot(q, arr(part.a))), b: add(p, quatRot(q, arr(part.b))) };
    const c = add(p, quatRot(q, arr(part.center)));
    return { ...part, center: c, halfExtents: part.halfExtents };
  });
}

// Signed gap from a world point to the nearest fist-envelope part. Negative = inside.
export function fistGapAt(point, pose, opts = {}) {
  const parts = fistEnvelopeWorld(pose, opts);
  let best = Infinity, bestPart = null;
  for (const part of parts) {
    let d;
    if (part.shape === 'ball') {
      d = Math.hypot(point.x - part.center.x, point.y - part.center.y, point.z - part.center.z) - part.radius;
    } else if (part.shape === 'capsule') {
      const ab = sub(part.b, part.a);
      const ap = sub(point, part.a);
      const l2 = ab.x * ab.x + ab.y * ab.y + ab.z * ab.z || 1e-9;
      const t = Math.max(0, Math.min(1, (ap.x * ab.x + ap.y * ab.y + ap.z * ab.z) / l2));
      const c = add(part.a, scale(ab, t));
      d = Math.hypot(point.x - c.x, point.y - c.y, point.z - c.z) - part.radius;
    } else {
      // oriented box: transform the point into the hand's local frame
      const l = quatRot(invQ(pose.q || pose.quaternion || { x: 0, y: 0, z: 0, w: 1 }),
        sub(point, pose.p || pose.position || v3(0, 0, 0)));
      const c = part.center;
      const h = part.halfExtents;
      const dx = Math.abs(l.x - c.x) - h[0], dy = Math.abs(l.y - c.y) - h[1], dz = Math.abs(l.z - c.z) - h[2];
      const ox = Math.max(dx, 0), oy = Math.max(dy, 0), oz = Math.max(dz, 0);
      d = Math.hypot(ox, oy, oz) + Math.min(Math.max(dx, dy, dz), 0);
    }
    if (d < best) { best = d; bestPart = part; }
  }
  return { gap: best, part: bestPart ? bestPart.name : null, role: bestPart ? bestPart.role : null };
}

function invQ(q) { return { x: -q.x, y: -q.y, z: -q.z, w: q.w }; }

// Build the compound Rapier colliders for a closed fist attached to a rigid body
// (the tracked hand's physics body). Total mass is split across the parts so the
// knuckles carry the contact mass while the palm fills the envelope.
export function createFistColliders(RAPIER, rb, opts = {}) {
  const parts = fistParts(opts);
  const mass = (opts.mass || FIST_MASS) / parts.length;
  const colliders = [];
  for (const part of parts) {
    let cd;
    if (part.shape === 'ball') {
      cd = RAPIER.ColliderDesc.ball(part.radius).setTranslation(part.center[0], part.center[1], part.center[2]);
    } else if (part.shape === 'capsule') {
      // Rapier capsules are Y-axis aligned; orient along the a->b segment.
      const a = v3(...part.a), b = v3(...part.b);
      const mid = scale(add(a, b), 0.5);
      const dir = sub(b, a);
      const len = Math.hypot(dir.x, dir.y, dir.z);
      const halfH = Math.max(0.001, len * 0.5 - part.radius);
      cd = RAPIER.ColliderDesc.capsule(halfH, part.radius).setTranslation(mid.x, mid.y, mid.z);
      if (len > 1e-6) {
        const axis = scale(dir, 1 / len);
        const q = quatFromUnitVectors(v3(0, 1, 0), axis);
        cd.setRotation(q);
      }
    } else {
      cd = RAPIER.ColliderDesc.cuboid(part.halfExtents[0], part.halfExtents[1], part.halfExtents[2])
        .setTranslation(part.center[0], part.center[1], part.center[2]);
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

// Which part of the closed fist leads into a contact along `dir` (world). `palmDir`
// is the hand's palm normal in world space. Returns the surface name used by the
// trauma model: 'knuckle' | 'thumb' | 'palm' | 'backhand' | 'underside'.
export function classifyFistContact({ closed = true, dir, palmNormal }) {
  if (!closed) {
    const facing = palmNormal ? palmNormal.x * dir.x + palmNormal.y * dir.y + palmNormal.z * dir.z : 1;
    return facing > 0.15 ? 'palm' : 'backhand';
  }
  if (palmNormal && palmNormal.y > 0.6 && dir.y < -0.3) return 'underside';
  return 'knuckle';
}

// Punch impulse from contact speed and the hand's state (same scale as the game).
// gloved / open hands are softer & bigger; a held weapon uses weaponMass + hardness.
export function punchImpulse({ speed, gloved = false, open = false, scale = 1, weapon = null, cap = 95 }) {
  const speedK = Math.max(0, speed || 0);
  if (weapon) {
    const mass = weapon.mass != null ? weapon.mass : 1.2;
    const hard = weapon.hardness != null ? weapon.hardness : WEAPON_HARDNESS;
    return Math.min(weapon.maxImpulse != null ? weapon.maxImpulse : 160, mass * speedK * 1.35 * hard * scale);
  }
  const mass = gloved ? 3.0 : FIST_MASS;
  return Math.min(gloved ? Math.max(cap, 110) : cap,
    mass * speedK * (gloved ? 1.45 : open ? 1.45 : 1.7) * scale);
}
