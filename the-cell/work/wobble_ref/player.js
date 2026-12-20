// =====================================================================================
// player.js - first person arms, hands, and the player's own body.
//
// Each arm is driven by the same three points as the opponent's rig (shoulder, elbow,
// fist), and the fist is the real physics ball, so the arm you see is the arm that hits
// him. The hand itself is a proper hand model (hands.js): it closes into a fist when you
// hold the trigger and opens flat for a slap when you let go.
//
// The wrist sits 9.5 cm behind the fist centre, which is where the hand model's origin
// is (the wrist joint), so the knuckles land on the physics ball.
//
// BONELAB-STYLE CALIBRATION (pure logic below, tested headless in
// test/player_calib_test.mjs): height + t-shirt size S-XL + fine chest/waist/hips and
// wingspan/inseam adjustments, persisted in localStorage. Proportions remap from those
// numbers: shoulder width and elbow IK lengths follow wingspan, chest/waist/hip widths
// follow size + fine steps, leg/torso split follows inseam. Calibration only drives
// shoulder/elbow placement now (see below).
//
// NO PLAYER TORSO MESH (owner orders, Dec 15): the stiff hollow hoodie-teen/
// backpack body that hung under the headset is REMOVED - not hidden, not
// proxied, never loaded. First person is arms + hands + NPC-style IK legs
// (two-bone thigh/shin, planted feet, real stepping, shoes) with NO torso,
// no hollow shell, no backpack. Do not re-add a torso mesh here.
//
// PLAYER HIT FEEDBACK (pure logic below): a dark spot/vignette toward the hit
// direction plus a head pop back (camera offset impulse on a spring, decaying).
// Settings toggle can turn it fully OFF. NOT headset-verified.
// =====================================================================================
import { loadHandModel } from './hands.js';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const num = (v, d) => (typeof v === 'number' && isFinite(v) ? v : d);

// ---- calibration: sizes, defaults, normalization -------------------------------
export const PLAYER_SIZES = ['S', 'M', 'L', 'XL'];
export const PLAYER_CALIB_KEY = 'wobble.playerCalib.v1';
export const PLAYER_MODEL_HEIGHT = 1.70;   // reference height proportions scale from (no body mesh)
const SIZE_BASE = { // t-shirt size -> width factors vs the M model
  S: { chest: 0.88, waist: 0.86, hips: 0.90, shoulder: 0.92 },
  M: { chest: 1.00, waist: 1.00, hips: 1.00, shoulder: 1.00 },
  L: { chest: 1.13, waist: 1.14, hips: 1.10, shoulder: 1.07 },
  XL: { chest: 1.27, waist: 1.30, hips: 1.20, shoulder: 1.14 },
};
const FINE_STEP = 0.04;                    // one fine chest/waist/hips step = 4% width

export function defaultPlayerCalib(eyeHeight) {
  const height = eyeHeight > 1.2 && eyeHeight < 2.1
    ? clamp(eyeHeight + 0.11, 1.40, 2.05) : 1.72;
  return {
    height, size: 'M', chest: 0, waist: 0, hips: 0,   // fine steps, -5..+5
    wingspan: height, inseam: +(height * 0.47).toFixed(3),
    hitFeedback: true, heightManual: false,
  };
}
export function normalizePlayerCalib(raw, eyeHeight) {
  const d = defaultPlayerCalib(eyeHeight);
  if (!raw || typeof raw !== 'object') return d;
  const height = clamp(num(raw.height, d.height), 1.40, 2.05);
  return {
    height,
    size: PLAYER_SIZES.includes(raw.size) ? raw.size : 'M',
    chest: clamp(Math.round(num(raw.chest, 0)), -5, 5),
    waist: clamp(Math.round(num(raw.waist, 0)), -5, 5),
    hips: clamp(Math.round(num(raw.hips, 0)), -5, 5),
    wingspan: clamp(num(raw.wingspan, height), 1.20, 2.30),
    inseam: clamp(num(raw.inseam, height * 0.47), 0.55, 1.15),
    hitFeedback: raw.hitFeedback !== false,
    heightManual: !!raw.heightManual,
  };
}

// ---- proportional remap: calibration -> body measurements (metres) -------------
export function playerProportions(calib) {
  const c = normalizePlayerCalib(calib);
  const base = SIZE_BASE[c.size];
  const chestF = base.chest * (1 + c.chest * FINE_STEP);
  const waistF = base.waist * (1 + c.waist * FINE_STEP);
  const hipsF = base.hips * (1 + c.hips * FINE_STEP);
  const heightScale = c.height / PLAYER_MODEL_HEIGHT;
  const wingRatio = clamp(c.wingspan / c.height, 0.80, 1.25);
  // shoulders widen a little with wingspan + size; the rest of the wingspan
  // goes into arm length, so elbows sit where this player's elbows sit
  const shoulderHalf = 0.19 * heightScale * base.shoulder * (0.75 + 0.25 * wingRatio);
  const armTotal = Math.max(0.35, c.wingspan / 2 - shoulderHalf);
  const torsoLen = Math.max(0.45, c.height - c.inseam);       // inseam..crown
  const torsoScale = torsoLen / (PLAYER_MODEL_HEIGHT - 0.80); // vs model split
  const legScale = c.inseam / 0.80;
  return {
    height: c.height, size: c.size, eyeHeight: c.height - 0.11,
    heightScale, wingRatio, torsoScale, legScale,
    chestF, waistF, hipsF,
    shoulderHalf,
    shoulderDrop: 0.20 * torsoScale,          // eye -> shoulder joint
    chestDrop: 0.35 * torsoScale,             // eye -> chest centre
    chestHalf: 0.20 * heightScale * chestF,
    waistHalf: 0.17 * heightScale * waistF,
    hipHalf: 0.19 * heightScale * hipsF,
    hipHeight: c.inseam + 0.06,               // floor -> hip joint
    inseam: c.inseam, wingspan: c.wingspan,
    upperArm: armTotal * 0.45, forearm: armTotal * 0.55, armReach: armTotal,
    sleeveScale: clamp(0.75 + 0.25 * chestF, 0.8, 1.45),
    // bone-space relative scales for the rig (group already scales heightScale)
    bone: {
      hipsXZ: hipsF, waistXZ: waistF / hipsF,
      midXZ: Math.sqrt(chestF * waistF) / waistF,
      chestXZ: chestF / Math.sqrt(chestF * waistF),
      legY: legScale / heightScale, torsoY: torsoScale / heightScale,
      legXZ: 1 / hipsF,
    },
  };
}

// one menu step. field: height|size|chest|waist|hips|wingspan|inseam, dir -1|+1.
// Height steps rescale wingspan/inseam proportionally (a taller player is
// proportionally longer everywhere until he fine-tunes them himself).
export function adjustPlayerCalib(calib, field, dir = 1) {
  const c = normalizePlayerCalib(calib);
  const d = dir < 0 ? -1 : 1;
  if (field === 'size') {
    const i = PLAYER_SIZES.indexOf(c.size);
    c.size = PLAYER_SIZES[clamp(i + d, 0, PLAYER_SIZES.length - 1)];
  } else if (field === 'height') {
    const old = c.height;
    c.height = clamp(+(c.height + d * 0.01).toFixed(3), 1.40, 2.05);
    const r = c.height / old;
    c.wingspan = clamp(+(c.wingspan * r).toFixed(3), 1.20, 2.30);
    c.inseam = clamp(+(c.inseam * r).toFixed(3), 0.55, 1.15);
    c.heightManual = true;   // measured calibration stops overwriting it
  } else if (field === 'wingspan') {
    c.wingspan = clamp(+(c.wingspan + d * 0.01).toFixed(3), 1.20, 2.30);
  } else if (field === 'inseam') {
    c.inseam = clamp(+(c.inseam + d * 0.01).toFixed(3), 0.55, 1.15);
  } else if (field === 'chest' || field === 'waist' || field === 'hips') {
    c[field] = clamp(c[field] + d, -5, 5);
  } else return c;
  return normalizePlayerCalib(c);
}

// measured eye height (vr.js calibStep) -> body height, unless set by hand
export function setCalibHeightFromEye(calib, eyeHeight) {
  const c = normalizePlayerCalib(calib);
  if (c.heightManual || !(eyeHeight > 1.2 && eyeHeight < 2.1)) return c;
  const old = c.height;
  c.height = clamp(eyeHeight + 0.11, 1.40, 2.05);
  const r = c.height / old;
  c.wingspan = clamp(+(c.wingspan * r).toFixed(3), 1.20, 2.30);
  c.inseam = clamp(+(c.inseam * r).toFixed(3), 0.55, 1.15);
  return normalizePlayerCalib(c);
}

export function formatHeight(m) {
  const inches = m / 0.0254;
  const ft = Math.floor(inches / 12), inch = Math.round(inches - ft * 12);
  return `${ft}'${inch}" (${Math.round(m * 100)}cm)`;
}

// persisted controller: storage is injectable so tests use a fake, the game
// passes nothing and gets localStorage. Every change saves immediately.
export function createPlayerCalibController(opts = {}) {
  let storage = opts.storage || null;
  if (!storage) { try { storage = localStorage; } catch (e) { /* no storage */ } }
  let calib = defaultPlayerCalib(opts.eyeHeight);
  try {
    const raw = storage && storage.getItem(PLAYER_CALIB_KEY);
    if (raw) calib = normalizePlayerCalib(JSON.parse(raw), opts.eyeHeight);
  } catch (e) { /* corrupt save: defaults */ }
  const ctl = {
    get calib() { return calib; },
    proportions() { return playerProportions(calib); },
    save() {
      try { if (storage) storage.setItem(PLAYER_CALIB_KEY, JSON.stringify(calib)); }
      catch (e) { /* no storage */ }
      return calib;
    },
    adjust(field, dir = 1) {
      if (field === 'hitFeedback') return ctl.toggleHitFeedback();
      calib = adjustPlayerCalib(calib, field, dir);
      ctl.save();
      return calib;
    },
    setFromEye(eyeHeight) {
      const before = calib.height;
      calib = setCalibHeightFromEye(calib, eyeHeight);
      if (calib.height !== before) ctl.save();
      return calib;
    },
    toggleHitFeedback() {
      calib = { ...calib, hitFeedback: !calib.hitFeedback };
      ctl.save();
      return calib.hitFeedback;
    },
    // settings/body menu rows (classes.js createMenu renders these)
    rows() {
      const fine = (v) => (v > 0 ? '+' + v : String(v));
      return [
        { id: 'height', label: 'Height', value: formatHeight(calib.height) },
        { id: 'size', label: 'T-shirt size', value: calib.size },
        { id: 'chest', label: 'Chest', value: fine(calib.chest) },
        { id: 'waist', label: 'Waist', value: fine(calib.waist) },
        { id: 'hips', label: 'Hips', value: fine(calib.hips) },
        { id: 'wingspan', label: 'Wingspan', value: formatHeight(calib.wingspan) },
        { id: 'inseam', label: 'Inseam', value: Math.round(calib.inseam * 100) + 'cm' },
      ];
    },
  };
  return ctl;
}

// ---- two-bone elbow: shoulder S, fist/wrist W, segment lengths, pole dir ------
// Plain {x,y,z} in/out so it tests headless. Pole points where the elbow
// wants to go (down/back/out); the elbow lands on the pole side of S-W.
export function solveElbow(S, W, upper, fore, pole) {
  let dx = W.x - S.x, dy = W.y - S.y, dz = W.z - S.z;
  let d = Math.hypot(dx, dy, dz);
  const maxD = (upper + fore) * 0.999, minD = Math.abs(upper - fore) * 1.001 + 1e-4;
  if (d < 1e-6) { dx = 0; dy = -1; dz = 0; d = 1; }
  const dc = clamp(d, minD, maxD);
  const ux = dx / d, uy = dy / d, uz = dz / d;
  const a = (upper * upper - fore * fore + dc * dc) / (2 * dc);
  const h = Math.sqrt(Math.max(0, upper * upper - a * a));
  // pole component perpendicular to S-W
  let px = pole.x - ux * (pole.x * ux + pole.y * uy + pole.z * uz);
  let py = pole.y - uy * (pole.x * ux + pole.y * uy + pole.z * uz);
  let pz = pole.z - uz * (pole.x * ux + pole.y * uy + pole.z * uz);
  let pl = Math.hypot(px, py, pz);
  if (pl < 1e-6) { px = 0; py = -1; pz = 0; pl = 1; }
  return {
    x: S.x + ux * a + (px / pl) * h,
    y: S.y + uy * a + (py / pl) * h,
    z: S.z + uz * a + (pz / pl) * h,
  };
}

// ---- hit feedback: directional dark spot + head pop, spring-decaying ----------
// hit(localDirToSource, power): localDir x=right, y=up, z=forward (source in
// front of you has z>0). step(dt) -> {alpha, spotX, spotY, offset} where
// offset is the head pop in the same local frame (away from the source).
export function createHitFeedback(opts = {}) {
  const F = {
    enabled: opts.enabled !== false,
    alpha: 0, spotX: 0, spotY: 0,
    offset: { x: 0, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 },
    hit(dir, power = 1) {
      if (!F.enabled || !dir) return null;
      const l = Math.hypot(dir.x || 0, dir.y || 0, dir.z || 0) || 1;
      const x = (dir.x || 0) / l, y = (dir.y || 0) / l, z = (dir.z || 0) / l;
      const p = clamp(num(power, 1), 0.2, 2);
      // spot toward the source; a hit from behind pins to the near edge
      F.spotX = clamp(x / (0.45 + Math.max(0, z)), -1, 1);
      F.spotY = clamp(y / (0.45 + Math.max(0, z)), -1, 1);
      if (z < -0.35 && Math.abs(F.spotX) < 0.35 && Math.abs(F.spotY) < 0.35)
        F.spotY = -1;   // dead behind: darkens the bottom edge
      F.alpha = Math.max(F.alpha, clamp(0.35 + 0.4 * p, 0, 0.9));
      // head pops away from the blow, a little up; spring brings it back
      const mag = 0.55 + 0.75 * p;   // impulse velocity, m/s
      F.vel.x += -x * mag; F.vel.z += -z * mag; F.vel.y += 0.18 * p;
      return F.state();
    },
    step(dt) {
      const h = clamp(num(dt, 0.016), 0, 0.05);
      F.alpha *= Math.exp(-h * 4.2);
      if (F.alpha < 0.01) F.alpha = 0;
      const k = 110, c = 15;         // stiff spring, near-critical damping
      for (const ax of ['x', 'y', 'z']) {
        F.vel[ax] += (-k * F.offset[ax] - c * F.vel[ax]) * h;
        F.offset[ax] += F.vel[ax] * h;
        if (Math.abs(F.offset[ax]) < 1e-4 && Math.abs(F.vel[ax]) < 1e-3) {
          F.offset[ax] = 0; F.vel[ax] = 0;
        }
      }
      return F.state();
    },
    clear() {
      F.alpha = 0; F.offset = { x: 0, y: 0, z: 0 }; F.vel = { x: 0, y: 0, z: 0 };
    },
    setEnabled(on) { F.enabled = !!on; if (!F.enabled) F.clear(); return F.enabled; },
    state() {
      return { enabled: F.enabled, alpha: F.alpha, spotX: F.spotX, spotY: F.spotY,
        offset: { ...F.offset } };
    },
  };
  return F;
}


// ---- player legs: NPC-style stepping rig (pure logic, tested headless) -------
// Planted feet are WORLD-fixed (zero drag by construction); the trailing foot
// swings to a target ahead of the travelling hips, lift/cadence/step length
// all scale with real locomotion speed (stick + arm-swing run). Idle/turn:
// a foot steps only when the hips have moved/turned away from it. Segment
// lengths are fixed (thigh/shin from inseam) and the ankle target is clamped
// inside leg reach, so no segment ever stretches.
export function createPlayerLegs(opts = {}) {
  const inseam = opts.inseam || 0.81;
  const L = {
    thigh: inseam * 0.54, shin: inseam * 0.50 + 0.02,  // NPC proportions (doll.js .44/.41)
    feet: { L: null, R: null }, swing: null, cool: 0, steps: 0, lastSide: 'R',
  };
  const ideal = (hip, fwd, right, side) => ({
    x: hip.x + right.x * 0.11 * (side === 'L' ? -1 : 1) + fwd.x * 0.02,
    z: hip.z + right.z * 0.11 * (side === 'L' ? -1 : 1) + fwd.z * 0.02,
  });
  function update(o) {
    const dt = Math.max(1e-4, Math.min(0.05, o.dt || 0.016));
    const hip = o.hip, fwd = o.forward, right = o.right;
    const vel = o.vel || { x: 0, z: 0 };
    const speed = Math.hypot(vel.x, vel.z);
    if (!L.feet.L) for (const sd of ['L', 'R'])
      L.feet[sd] = { ...ideal(hip, fwd, right, sd), lift: 0, planted: true };
    L.cool = Math.max(0, L.cool - dt);
    if (o.airborne) {           // jump: feet tuck under hips, no planting
      L.swing = null;
      for (const sd of ['L', 'R']) {
        const id = ideal(hip, fwd, right, sd), f = L.feet[sd];
        f.x += (id.x - fwd.x * 0.08 - f.x) * Math.min(1, dt * 7);
        f.z += (id.z - fwd.z * 0.08 - f.z) * Math.min(1, dt * 7);
        f.lift = 0.30; f.planted = false;
      }
      return L.feet;
    }
    if (L.swing) {
      const sw = L.swing; sw.t += dt;
      const p01 = Math.min(1, sw.t / sw.T);
      const k = p01 * p01 * (3 - 2 * p01);
      const f = L.feet[sw.side];
      f.x = sw.from.x + (sw.to.x - sw.from.x) * k;
      f.z = sw.from.z + (sw.to.z - sw.from.z) * k;
      f.lift = Math.pow(Math.sin(Math.PI * p01), 0.7) * sw.peak;
      f.planted = false;
      if (p01 >= 1) {
        f.x = sw.to.x; f.z = sw.to.z; f.lift = 0; f.planted = true;
        L.swing = null; L.steps++;
        L.cool = speed > 2.2 ? 0.02 : speed > 0.8 ? 0.055 : 0.10;  // double support
      }
      return L.feet;
    }
    // choose a step: trailing foot while travelling, or the foot the hips
    // have wandered/turned away from at idle. Never both, never in place.
    let side = null, why = null;
    if (speed > 0.22) {
      const ux = vel.x / speed, uz = vel.z / speed;
      const behind = (sd) => -((L.feet[sd].x - hip.x) * ux + (L.feet[sd].z - hip.z) * uz);
      const trig = Math.max(0.16, Math.min(0.42, 0.13 + speed * 0.055));
      const bL = behind('L'), bR = behind('R');
      if (Math.max(bL, bR) > trig && L.cool <= 0) {
        side = bL > bR ? 'L' : 'R'; why = 'walk';
      }
    } else if (L.cool <= 0) {
      for (const sd of ['L', 'R']) {
        const id = ideal(hip, fwd, right, sd);
        if (Math.hypot(L.feet[sd].x - id.x, L.feet[sd].z - id.z) > 0.30) {
          side = sd; why = 'shuffle'; break;
        }
      }
    }
    if (side) {
      const stepLen = Math.max(0.34, Math.min(1.15, 0.30 + speed * 0.24));
      const T = why === 'shuffle' ? 0.34
        : Math.max(0.22, Math.min(0.46, stepLen / Math.max(speed, 0.7) * 0.82));
      let to;
      if (why === 'walk') {
        const ux = vel.x / speed, uz = vel.z / speed;
        // land ahead of where the hips WILL be at touchdown, on its own side
        const ahead = Math.min(0.58, speed * T * 0.72 + stepLen * 0.22);  // inside leg reach
        to = { x: hip.x + ux * ahead + right.x * 0.11 * (side === 'L' ? -1 : 1),
               z: hip.z + uz * ahead + right.z * 0.11 * (side === 'L' ? -1 : 1) };
      } else to = ideal(hip, fwd, right, side);
      L.swing = { side, from: { x: L.feet[side].x, z: L.feet[side].z }, to, t: 0, T,
        peak: Math.min(0.14, 0.045 + speed * 0.016), why };
      L.lastSide = side;
    }
    return L.feet;
  }
  return { L, update, reset() { L.feet.L = L.feet.R = null; L.swing = null; } };
}

// ---- the visible player: arms/hands + IK legs (no torso mesh) -----------------
const COL = {
  sleeve: 0x1c1e22, cuff: 0x27292e, skin: 0xc89f82,
  jeans: 0x3a4c68, shorts: 0x2c3648, shoe: 0xe8e8ec, sole: 0x2a2a2e, accent: 0xb81f26,
};

const WRIST_BACK = 0.095;      // fist centre to wrist, along the fingers

export async function loadPlayer(THREE, GLTFLoader, opts = {}) {
  const group = new THREE.Group();
  const hands = await loadHandModel(THREE, GLTFLoader, opts.handUrl || 'assets/hand.glb');
  group.add(hands.group);

  const calibCtl = opts.calibController || null;
  let props = calibCtl ? calibCtl.proportions()
    : playerProportions(opts.calib || defaultPlayerCalib());

  const mat = {};
  for (const [k, c] of Object.entries(COL))
    mat[k] = new THREE.MeshStandardMaterial({ color: c, roughness: k === 'skin' ? 0.6 : 0.9 });

  const arms = {}, legs = {};
  const cyl = (r0, r1) => new THREE.CylinderGeometry(r0, r1, 1, 12, 1, false);
  const ball = (r) => new THREE.SphereGeometry(r, 12, 10);
  const add = (root, mesh) => {
    mesh.castShadow = false; mesh.receiveShadow = false; mesh.frustumCulled = false;
    root.add(mesh); return mesh;
  };

  for (const side of [1, -1]) {
    const key = side > 0 ? 'L' : 'R';
    const root = new THREE.Group();
    // WRIST FIX (owner: "wrists invisible test tubes"): the sleeve used to run
    // as a bare capped tube straight to the hand origin - no skin, no joint
    // rounding, a hollow tube read. Now: rounded shoulder/elbow balls, sleeve
    // stops short, cuff ring, then a visible SKIN wrist segment overlapping
    // into the palm. No open tube end is ever visible.
    arms[key] = {
      upper: add(root, new THREE.Mesh(cyl(0.054, 0.046), mat.sleeve)),
      fore: add(root, new THREE.Mesh(cyl(0.046, 0.038), mat.sleeve)),
      cuff: add(root, new THREE.Mesh(new THREE.CylinderGeometry(0.041, 0.040, 0.035, 12), mat.cuff)),
      wrist: add(root, new THREE.Mesh(cyl(0.027, 0.030), mat.skin)),
      shoulder: add(root, new THREE.Mesh(ball(0.058), mat.sleeve)),
      elbow: add(root, new THREE.Mesh(ball(0.044), mat.sleeve)),
    };
    group.add(root);
    // NPC-style leg: shorts cuff + jeans thigh/shin + knee ball + shoe.
    const lroot = new THREE.Group();
    const shoe = new THREE.Group();
    const sole = add(shoe, new THREE.Mesh(new THREE.BoxGeometry(0.095, 0.028, 0.27), mat.sole));
    sole.position.set(0, 0.014, -0.035);
    const upperShoe = add(shoe, new THREE.Mesh(new THREE.BoxGeometry(0.088, 0.055, 0.24), mat.shoe));
    upperShoe.position.set(0, 0.052, -0.03);
    const toe = add(shoe, new THREE.Mesh(ball(0.044), mat.shoe));
    toe.scale.set(1, 0.62, 1.15); toe.position.set(0, 0.042, -0.155);
    const stripe = add(shoe, new THREE.Mesh(new THREE.BoxGeometry(0.092, 0.018, 0.05), mat.accent));
    stripe.position.set(0, 0.045, 0.045);
    lroot.add(shoe);
    legs[key] = {
      thigh: add(lroot, new THREE.Mesh(cyl(0.078, 0.058), mat.jeans)),
      shin: add(lroot, new THREE.Mesh(cyl(0.054, 0.040), mat.jeans)),
      shorts: add(lroot, new THREE.Mesh(cyl(0.088, 0.082), mat.shorts)),
      knee: add(lroot, new THREE.Mesh(ball(0.056), mat.jeans)),
      ankle: add(lroot, new THREE.Mesh(cyl(0.032, 0.034), mat.skin)),
      shoe,
    };
    group.add(lroot);
  }
  const legRig = createPlayerLegs({ inseam: props.inseam });

  // ---- NO torso mesh (see header). bodyReady/bodyState report that honestly;
  // legs are a stepping IK rig, not a body shell.
  const body = { loaded: false, proxy: false, removed: true, torso: false,
    legs: true, tris: 0, error: null };
  const bodyReady = Promise.resolve(body);

  const _dir = new THREE.Vector3(), _mid = new THREE.Vector3();
  const _wrist = new THREE.Vector3(), _fwd = new THREE.Vector3();
  const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3();
  const _up = new THREE.Vector3(0, 1, 0), _zero = new THREE.Vector3(0, 0, -1);

  // place a unit cylinder between a and b. Callers guarantee |b-a| is the
  // segment's fixed IK length, so scale.y never stretches the rig.
  function place(mesh, a, b, rScale = 1) {
    _dir.subVectors(b, a);
    const len = _dir.length() || 0.001;
    _dir.divideScalar(len);
    _mid.addVectors(a, b).multiplyScalar(0.5);
    mesh.position.copy(_mid);
    mesh.quaternion.setFromUnitVectors(_up, _dir);
    mesh.scale.set(rScale, len, rScale);
    return len;
  }
  const lerpV = (out, a, b, t) => out.copy(a).lerp(b, t);

  // A shoulder, B elbow (IK to the WRIST, see vr.js), C fist centre.
  function setArm(key, A, B, C, q, closed, dt) {
    const arm = arms[key];
    if (!arm) return;
    if (q) _fwd.copy(_zero).applyQuaternion(q);
    else _fwd.subVectors(C, B).normalize();
    _wrist.copy(C).addScaledVector(_fwd, -WRIST_BACK);
    place(arm.upper, A, B, props.sleeveScale);
    arm.shoulder.position.copy(A); arm.elbow.position.copy(B);
    // sleeve stops at 80% of the forearm; skin wrist carries the rest into
    // the palm (overlap +4.5 cm past the wrist origin, inside the hand)
    lerpV(_a, B, _wrist, 0.80);
    place(arm.fore, B, _a, props.sleeveScale);
    lerpV(_b, B, _wrist, 0.74);
    _c.copy(_wrist).addScaledVector(_fwd, 0.045);
    place(arm.wrist, _b, _c, 1);
    _dir.subVectors(_wrist, B).normalize();
    arm.cuff.position.copy(_a).addScaledVector(_dir, -0.012);
    arm.cuff.quaternion.setFromUnitVectors(_up, _dir);
    arm.cuff.scale.set(props.sleeveScale, 1, props.sleeveScale);
    const hq = q || new THREE.Quaternion().setFromUnitVectors(_zero, _fwd);
    hands.setHand(key, _wrist, hq, closed || 0, dt || 0.016);
  }

  // pose: {head, forward, groundY, walkSpeed, vel, dt, airborne}
  // Drives the leg rig from the hips implied by head height + calibration.
  // No torso is drawn; hips exist only as leg roots.
  function setBody(pose) {
    if (calibCtl) props = calibCtl.proportions();
    if (!pose || !pose.head || !pose.forward) return props;
    const head = pose.head, fwd = pose.forward;
    const groundY = pose.groundY || 0;
    const right = { x: -fwd.z, z: fwd.x };
    const spd = pose.vel ? Math.hypot(pose.vel.x, pose.vel.z) : (pose.walkSpeed || 0);
    const hipY = Math.max(groundY + 0.42,
      Math.min(groundY + props.hipHeight, head.y - (props.height - 0.11 - props.hipHeight)))
      - Math.min(0.10, spd * 0.018);   // hips dip into the run, split widens
    const hip = { x: head.x - fwd.x * 0.03, z: head.z - fwd.z * 0.03 };
    const feet = legRig.update({
      hip, forward: fwd, right, vel: pose.vel || { x: 0, z: 0 },
      dt: pose.dt || 0.016, airborne: !!pose.airborne,
    });
    const yaw = Math.atan2(-fwd.x, -fwd.z);
    for (const key of ['L', 'R']) {
      const leg = legs[key], f = feet[key], sgn = key === 'L' ? -1 : 1;
      _a.set(hip.x + right.x * 0.105 * sgn, hipY, hip.z + right.z * 0.105 * sgn); // hip joint
      _c.set(f.x, groundY + 0.09 + (f.lift || 0), f.z);                            // ankle
      // clamp ankle inside leg reach: the shin can never stretch
      const reach = (legRig.L.thigh + legRig.L.shin) * 0.985;
      const d = _a.distanceTo(_c);
      if (d > reach) _c.lerp(_a, 1 - reach / d);
      const knee = solveElbow(_a, _c, legRig.L.thigh, legRig.L.shin,
        { x: fwd.x, y: 0.15, z: fwd.z });                                          // pole: knees forward
      _b.set(knee.x, knee.y, knee.z);
      place(leg.thigh, _a, _b, 1);
      place(leg.shin, _b, _c, 1);
      leg.knee.position.copy(_b);
      lerpV(_mid, _a, _b, 0.30);                                                    // shorts cuff, top of thigh
      place(leg.shorts, _a, _mid, 1);
      _mid.copy(_c); _mid.y -= 0.055;                                               // skin ankle into shoe
      place(leg.ankle, _c, _mid, 1);
      leg.shoe.position.set(_c.x, _c.y - 0.09, _c.z);   // shoe hangs from ankle, never detaches
      // toe pitch: heel-strike toe-up, toe-off toe-down, from lift phase
      const pitch = f.planted ? 0 : Math.max(-0.35, Math.min(0.22, (f.lift || 0) * 1.6 - 0.12));
      leg.shoe.rotation.set(pitch, yaw, 0, 'YXZ');
    }
    return props;
  }

  return {
    group,
    arms: { setArm },
    setArm,
    setBody,
    legRig,
    bodyReady,
    bodyState: () => ({ loaded: false, proxy: false, removed: true, torso: false,
      legs: true, tris: 0, error: null, bones: 0 }),
    setBodyVisible: () => false,   // no torso to show, ever, from this module
    proportions: () => props,
    calibController: calibCtl,
    setHand: hands.setHand,
    setHandCurl: hands.setCurlNow,
    setGlove: hands.setGlove,
    setGloves: (on) => { hands.setGlove('L', on); hands.setGlove('R', on); },
    boneInfo: hands.boneInfo
  };
}

// the phone page still loads the arms with the old name (arms/hands only)
export async function loadPlayerArms(THREE, GLTFLoader, url, opts = {}) {
  return loadPlayer(THREE, GLTFLoader, {
    handUrl: opts.handUrl || 'assets/hand.glb',
    calibController: opts.calibController, calib: opts.calib,
  });
}
