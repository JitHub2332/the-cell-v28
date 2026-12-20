// handCombat.js - the player's hands in VR, ported from the old DOPAMINE game's vr.js:
//   * any-angle fist strikes (tracked hand velocity, swept contact over the step,
//     twist / follow-through / combo scaling) -> actor._punch (the cell's own fist,
//     bruise, skin, blood and teeth pipeline stays the one that resolves them),
//   * slow-hand pushes (a held palm that drives into him),
//   * the grab / pick-up / lift / slam / takedown / judo / two-hand pivot / hip toss
//     physics (grip servo forces, coherent momentum, standing yank),
//   * the player's torso capsule (kinematic, so he cannot walk through you),
//   * the player's own hit feedback (head pop spring + haptics).
// The hands are sampled from the tracked controllers each frame (getHand), so a swing
// from ANY direction counts: straight, hook, uppercut, backhand, sideways.
import * as THREE from 'three';
import { bodyGapAt, handHitSpeed, punchScale, punchCommit, coreTwist, PUNCH_MAX } from './behaviour/impact.js';
import { gripServoForce, gripMomentum, shirtGrabSpot, twoHandsHold } from './behaviour/gesture.js';
import { standingYank, carried } from './behaviour/yank.js';
import { PLAYER_TORSO, playerTorso, judoCheck, dampSpin, hairCapFor } from './behaviour/combat.js';
import { weaponPoints, KNIFE_BLADE, HAMMER_HEAD } from './weaponModels.js';

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const FIST_R = 0.052;            // knuckle sphere radius
const FIST_MASS = 2.2;           // effective driving mass of a punch
const PUSH_DWELL = 0.08, SLAP_SPEED = 1.8, PUSH_N_MAX = 340;
const GRIP_SLACK = 0.08;
const GRAB_IDS = ['chest', 'pelvis', 'uarmL', 'uarmR', 'farmL', 'farmR', 'thighL', 'thighR',
  'head', 'handL', 'handR', 'shinL', 'shinR'];
const RELEASE_PART_W_CAP = 6, RELEASE_HIP_W_CAP = 3;
const HIT_FX_K = 170, HIT_FX_C = 18, HIT_FX_MAX = 0.085;
// desktop test mode: the player is a virtual body standing where the VR player spawns
const DESK_PLAYER = { x: 0, y: 1.58, z: 1.24 };

function rotV(q, v) {
  const tx = 2 * (q.y * v.z - q.z * v.y);
  const ty = 2 * (q.z * v.x - q.x * v.z);
  const tz = 2 * (q.x * v.y - q.y * v.x);
  return {
    x: v.x + q.w * tx + (q.y * tz - q.z * ty),
    y: v.y + q.w * ty + (q.z * tx - q.x * tz),
    z: v.z + q.w * tz + (q.x * ty - q.y * tx)
  };
}
const qConj = (q) => ({ x: -q.x, y: -q.y, z: -q.z, w: q.w });
function segDist(a, b, p) {
  const abx = b.x - a.x, aby = b.y - a.y, abz = b.z - a.z;
  const l2 = abx * abx + aby * aby + abz * abz || 1e-9;
  const t = clamp(((p.x - a.x) * abx + (p.y - a.y) * aby + (p.z - a.z) * abz) / l2, 0, 1);
  return Math.hypot(p.x - (a.x + abx * t), p.y - (a.y + aby * t), p.z - (a.z + abz * t));
}
function makeHand() {
  return {
    active: false, weapon: 'fist', pos: { x: 0, y: 0, z: 0 }, prev: { x: 0, y: 0, z: 0 },
    quat: { x: 0, y: 0, z: 0, w: 1 }, vel: { x: 0, y: 0, z: 0 }, havePose: false,
    hist: [], cool: 0, hold: 0, touch: 0, pushOn: 0, load: 0, wasP: null, wpn: null, grabRetry: 0
  };
}

export class HandCombat {
  constructor(opts = {}) {
    this.actor = opts.actor;
    this.rig = this.actor.rig;
    this.doll = this.rig.doll;
    this.body = this.rig.body;
    this.B = this.body.B;
    this.S = this.doll.S;
    this.world = opts.world;
    this.RAPIER = opts.RAPIER;
    this.camera = opts.camera;
    this.getHand = typeof opts.getHand === 'function' ? opts.getHand : () => null;
    this.getPlayerYaw = typeof opts.getPlayerYaw === 'function' ? opts.getPlayerYaw : null;
    this.isXR = typeof opts.isXR === 'function' ? opts.isXR : null;
    this.onHaptic = typeof opts.onHaptic === 'function' ? opts.onHaptic : () => {};
    this.onFlash = typeof opts.onFlash === 'function' ? opts.onFlash : () => {};
    this.onStrike = typeof opts.onStrike === 'function' ? opts.onStrike : () => {};
    this.applyOffset = typeof opts.applyOffset === 'function' ? opts.applyOffset : () => {};

    this.clock = 0;
    this.head = { x: 0, y: 1.5, z: 0 };
    this.fwd = { x: 0, z: -1 };
    this.headQuat = { x: 0, y: 0, z: 0, w: 1 };
    this.torso = playerTorso(this.head, this.fwd);
    this.yawPrev = null; this.yawRate = 0;
    this.pYawPrev = null; this.playerYawRate = 0;

    this.h = { L: makeHand(), R: makeHand() };
    this.trackBuf = { L: [], R: [] };
    this.quatBuf = { L: [], R: [] };
    this.hapticQ = [];
    this.comboN = 0; this.comboT = 0;

    this.grip = null;
    this.lastGripPart = null;
    this.strengthModifier = 1;     // v18: settings.strengthModifier scales grip / lift / slam / throw strength
    this.wasLifted = 0; this.lowFeetT = 0;
    this.slamCool = 0; this.tdCool = 0; this.judoCool = 0; this.tossCool = 0;
    this.downCalled = false;

    this.lastEvent = ''; this.lastEventT = 0;
    this.stats = { hits: 0, pushes: 0, grabs: 0, slams: 0, takedowns: 0, throws: 0,
      pivots: 0, judo: 0, playerHits: 0, blocks: 0, strikes: 0 };
    this.fx = { off: { x: 0, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 }, prev: { x: 0, y: 0, z: 0 } };
    this.record = null;   // last strike record (for the test API)
    this.weaponStats = { knifeHits: 0, hammerHits: 0, sweeps: 0, seamFollows: 0 };   // v24 model-mapped weapon hit test

    // player torso: kinematic capsule from hips to shoulders
    try {
      const R = this.RAPIER;
      this.torsoRb = this.world.createRigidBody(
        R.RigidBodyDesc.kinematicPositionBased().setTranslation(0, 1.0, 0));
      this.torsoCol = this.world.createCollider(
        R.ColliderDesc.capsule(PLAYER_TORSO.halfHeight, PLAYER_TORSO.radius).setFriction(0.9).setRestitution(0.0),
        this.torsoRb);
    } catch (err) { this.torsoRb = null; this.torsoCol = null; }
  }

  // ---------------------------------------------------------------- helpers
  // v18: strength modifier (settings.strengthModifier / __game.setStrength) - scales the
  // grip servo budgets, slam / takedown / judo / pivot momentum and release throw. The
  // pickup / slam logic itself (thresholds, timing, states) is untouched.
  setStrength(x) { this.strengthModifier = clamp(+x || 1, 0.25, 5); return this.strengthModifier; }
  say(msg) { this.lastEvent = msg; this.lastEventT = this.clock; }
  _haptic(k, a, ms) { try { this.onHaptic(k, a, ms); } catch (e) { /* ignore */ } }
  handTrack(k) {
    const h = this.h[k];
    return h && h.active ? { x: h.pos.x, y: h.pos.y, z: h.pos.z } : null;
  }
  holdingHand(k) {
    return !!this.grip && (this.grip.hand === k || !!(this.grip.second && this.grip.second.hand === k));
  }

  // ---------------------------------------------------------------- camera / head
  _readCamera() {
    const xr = this.isXR ? !!this.isXR() : true;
    if (!xr) {
      // desktop: the player is a virtual body at the VR spawn facing the NPC; the orbit
      // camera is only the observer of the fight.
      const pel = this.doll.bodies.get('pelvis').rb.translation();
      this.head = { x: DESK_PLAYER.x, y: DESK_PLAYER.y, z: DESK_PLAYER.z };
      const fx = pel.x - this.head.x, fz = pel.z - this.head.z;
      const fl = Math.hypot(fx, fz);
      if (fl > 1e-3) this.fwd = { x: fx / fl, z: fz / fl };
      return;
    }
    try {
      const v = new THREE.Vector3(), q = new THREE.Quaternion();
      this.camera.getWorldPosition(v);
      this.camera.getWorldQuaternion(q);
      this.head = { x: v.x, y: v.y, z: v.z };
      this.headQuat = { x: q.x, y: q.y, z: q.z, w: q.w };
      const f = new THREE.Vector3(0, 0, -1).applyQuaternion(q);
      f.y = 0;
      if (f.lengthSq() < 1e-6) f.set(0, 0, -1);
      f.normalize();
      this.fwd = { x: f.x, z: f.z };
    } catch (err) { /* keep last */ }
  }
  _trackYaw(dt) {
    if (!(dt > 0)) return;
    const y = Math.atan2(this.fwd.x, this.fwd.z);
    if (this.yawPrev === null) this.yawPrev = y;
    else {
      let d = y - this.yawPrev;
      while (d > Math.PI) d -= Math.PI * 2;
      while (d < -Math.PI) d += Math.PI * 2;
      this.yawPrev = y;
      this.yawRate += (d / dt - this.yawRate) * 0.5;
    }
    if (this.getPlayerYaw) {
      const py = +this.getPlayerYaw() || 0;
      if (this.pYawPrev === null) this.pYawPrev = py;
      else {
        let d = py - this.pYawPrev;
        while (d > Math.PI) d -= Math.PI * 2;
        while (d < -Math.PI) d += Math.PI * 2;
        this.pYawPrev = py;
        this.playerYawRate += (d / dt - this.playerYawRate) * 0.5;
      }
    }
  }
  _updateTorso() {
    const t = playerTorso(this.head, this.fwd);
    this.torso = t;
    if (!this.torsoRb) return;
    try {
      this.torsoRb.setNextKinematicTranslation(t.center);
      const yaw = t.yaw;
      this.torsoRb.setNextKinematicRotation({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) });
    } catch (err) { /* ignore */ }
  }

  // ---------------------------------------------------------------- hand sampling
  _readHands(dt) {
    for (const k of ['L', 'R']) {
      const h = this.h[k];
      let inp = null;
      try { inp = this.getHand(k); } catch (err) { inp = null; }
      if (!inp || !inp.active) {
        h.active = false; h.havePose = false; h.wpn = null;
        h.vel = { x: 0, y: 0, z: 0 }; h.wasP = null;
        h.touch = 0; h.pushOn = 0;
        continue;
      }
      const p = inp.pos || inp;
      const nx = +p.x || 0, ny = +p.y || 0, nz = +p.z || 0;
      h.active = true;
      h.weapon = inp.weapon || 'fist';
      if (h.havePose && dt > 0) {
        let vx = (nx - h.prev.x) / dt, vy = (ny - h.prev.y) / dt, vz = (nz - h.prev.z) / dt;
        const sp = Math.hypot(vx, vy, vz);
        if (sp > 25) { const s = 25 / sp; vx *= s; vy *= s; vz *= s; }
        h.vel.x += (vx - h.vel.x) * 0.55;
        h.vel.y += (vy - h.vel.y) * 0.55;
        h.vel.z += (vz - h.vel.z) * 0.55;
      } else {
        h.vel = { x: 0, y: 0, z: 0 };
      }
      if (!h.havePose) { h.prev.x = nx; h.prev.y = ny; h.prev.z = nz; h.havePose = true; }
      else { h.prev.x = nx; h.prev.y = ny; h.prev.z = nz; }
      h.pos.x = nx; h.pos.y = ny; h.pos.z = nz;
      if (inp.quat) h.quat = { x: +inp.quat.x || 0, y: +inp.quat.y || 0, z: +inp.quat.z || 0, w: inp.quat.w == null ? 1 : +inp.quat.w };
      h.hist.push(Math.hypot(h.vel.x, h.vel.y, h.vel.z));
      if (h.hist.length > 6) h.hist.shift();
      if (h.cool > 0) h.cool = Math.max(0, h.cool - dt);
      if (h.hold > 0) h.hold = Math.max(0, h.hold - dt);
    }
  }
  _sampleTracked() {
    for (const k of ['L', 'R']) {
      const h = this.h[k], buf = this.trackBuf[k], qb = this.quatBuf[k];
      if (!h.active) { buf.length = 0; qb.length = 0; continue; }
      buf.push({ t: this.clock, x: h.pos.x, y: h.pos.y, z: h.pos.z });
      while (buf.length && buf[0].t < this.clock - 0.25) buf.shift();
      qb.push({ t: this.clock, x: h.quat.x, y: h.quat.y, z: h.quat.z, w: h.quat.w });
      while (qb.length && qb[0].t < this.clock - 0.25) qb.shift();
    }
  }
  _trackedHandVel(k, window = 0.09) {
    const buf = this.trackBuf[k];
    if (!buf || buf.length < 2) return { x: 0, y: 0, z: 0 };
    const newest = buf[buf.length - 1];
    let oldest = buf[0];
    for (let i = buf.length - 1; i >= 0; i--) if (buf[i].t <= newest.t - window) { oldest = buf[i]; break; }
    const dt = newest.t - oldest.t;
    if (dt < 1e-4) return { x: 0, y: 0, z: 0 };
    const v = { x: (newest.x - oldest.x) / dt, y: (newest.y - oldest.y) / dt, z: (newest.z - oldest.z) / dt };
    const sp = Math.hypot(v.x, v.y, v.z);
    if (sp > 25) { const s = 25 / sp; v.x *= s; v.y *= s; v.z *= s; }
    return v;
  }
  _trackedHandAngVel(k, window = 0.09) {
    const buf = this.quatBuf[k];
    if (!buf || buf.length < 2) return { x: 0, y: 0, z: 0 };
    const newest = buf[buf.length - 1];
    let oldest = buf[0];
    for (let i = buf.length - 1; i >= 0; i--) if (buf[i].t <= newest.t - window) { oldest = buf[i]; break; }
    const dt = newest.t - oldest.t;
    if (dt < 1e-4) return { x: 0, y: 0, z: 0 };
    const ax = newest.x, ay = newest.y, az = newest.z, aw = newest.w;
    const bx = -oldest.x, by = -oldest.y, bz = -oldest.z, bw = oldest.w;
    let rx = aw * bx + ax * bw + ay * bz - az * by;
    let ry = aw * by - ax * bz + ay * bw + az * bx;
    let rz = aw * bz + ax * by - ay * bx + az * bw;
    let rw = aw * bw - ax * bx - ay * by - az * bz;
    if (rw < 0) { rx = -rx; ry = -ry; rz = -rz; rw = -rw; }
    const wcl = clamp(rw, -1, 1);
    const ang = 2 * Math.acos(wcl);
    const s = Math.sqrt(Math.max(0, 1 - wcl * wcl));
    if (ang < 1e-4 || s < 1e-5) return { x: 0, y: 0, z: 0 };
    const f = ang / (s * dt), cap = 25;
    let wx = rx * f, wy = ry * f, wz = rz * f;
    const mag = Math.hypot(wx, wy, wz);
    if (mag > cap) { const sc = cap / mag; wx *= sc; wy *= sc; wz *= sc; }
    return { x: wx, y: wy, z: wz };
  }

  // ---------------------------------------------------------------- what the NPC's brain sees
  playerInfo() {
    const head = { x: this.head.x, y: this.head.y, z: this.head.z };
    const gripped = !!this.grip;
    const hp = (k) => {
      const h = this.h[k];
      if (h && h.active) return { x: h.pos.x, y: h.pos.y, z: h.pos.z };
      return { x: head.x + (k === 'L' ? 0.28 : -0.28), y: head.y - 0.42, z: head.z };
    };
    return {
      head,
      chest: { x: head.x, y: head.y - 0.35, z: head.z },
      hands: { L: hp('L'), R: hp('R') },
      grip: gripped ? this.grip.part : null,
      gripHand: gripped ? this.grip.hand : null,
      gripPoint: gripped ? this.gripPointOf(this.grip) : null,
      feetSupport: this.feetSupportFor(),
      give: gripped ? 0.35 : null
    };
  }
  headPos() { return { x: this.head.x, y: this.head.y, z: this.head.z }; }

  // ---------------------------------------------------------------- hit-stop-free haptics / feedback
  _stepHaptics(dt) {
    if (this.comboT > 0) {
      this.comboT -= dt;
      if (this.comboT <= 0) { this.comboT = 0; this.comboN = 0; }
    }
    for (let i = this.hapticQ.length - 1; i >= 0; i--) {
      const q = this.hapticQ[i];
      q.t -= dt;
      if (q.t <= 0) { this._haptic(q.key, q.a, q.ms); this.hapticQ.splice(i, 1); }
    }
  }
  _impactFeel(k, jj, dir, speed, guarded, twist, commit, kind) {
    // v28: impact feel tuned per weapon - fists 16-30 ms, knife 22-32 ms sharp, hammer 55-80 ms heavy.
    // A short hit-stop on the NPC (40-90 ms at 0.15x, never on the player's hands / camera)
    // gives the blow weight; the second delayed pulse reads as follow-through.
    const body = 0.9 + 0.1 * Math.min(1, twist * Math.max(0.4, commit));
    const heavy = Math.min(1, (jj / 95) * body);
    this.h[k].hold = Math.max(this.h[k].hold, 0.05 + heavy * 0.05);
    const a = Math.min(1, 0.3 + heavy * 0.7) * (guarded ? 0.7 : 1);
    const ms = kind === 'hammer' ? 55 + Math.round(25 * heavy) : (kind === 'knife' ? 22 + Math.round(10 * heavy) : 16 + Math.round(14 * heavy));
    this._haptic(k, a, ms);
    this.hapticQ.push({ key: k, a: a * (kind === 'hammer' ? 0.6 : 0.45), ms: kind === 'hammer' ? 34 : 24, t: 0.022 });
    if (this.actor && this.actor.hitStop) this.actor.hitStop(kind === 'hammer' ? 0.05 + 0.04 * heavy : 0.035 + 0.045 * heavy);
  }
  playerHit(source, power = 1) {
    if (!source) return;
    const head = this.head;
    let dx = head.x - source.x, dy = head.y - source.y, dz = head.z - source.z;
    const d = Math.hypot(dx, dy, dz) || 1; dx /= d; dy /= d; dz /= d;
    const pw = clamp(+power || 1, 0.4, 1.5);
    const kk = 1.7 * pw;
    this.fx.vel.x += dx * kk; this.fx.vel.y += dy * kk * 0.4 + 0.25 * pw; this.fx.vel.z += dz * kk;
    this.stats.playerHits++;
    this._haptic('L', Math.min(1, 0.85 * pw), 85);
    this._haptic('R', Math.min(1, 0.85 * pw), 85);
    this.say('HIT BY NPC');
  }
  playerBlocked(power = 1) {
    this.stats.blocks++;
    this._haptic('L', 0.55, 35); this._haptic('R', 0.55, 35);
    this.say('BLOCKED');
  }
  _stepFx(dt) {
    const f = this.fx;
    if (!(dt > 0)) return;
    f.vel.x += (-HIT_FX_K * f.off.x - HIT_FX_C * f.vel.x) * dt;
    f.vel.y += (-HIT_FX_K * f.off.y - HIT_FX_C * f.vel.y) * dt;
    f.vel.z += (-HIT_FX_K * f.off.z - HIT_FX_C * f.vel.z) * dt;
    f.off.x += f.vel.x * dt; f.off.y += f.vel.y * dt; f.off.z += f.vel.z * dt;
    if (!Number.isFinite(f.off.x + f.off.y + f.off.z)) { f.off = { x: 0, y: 0, z: 0 }; f.vel = { x: 0, y: 0, z: 0 }; }
    const m = Math.hypot(f.off.x, f.off.y, f.off.z);
    if (m > HIT_FX_MAX) { const s = HIT_FX_MAX / m; f.off.x *= s; f.off.y *= s; f.off.z *= s; }
    if (m < 1e-4 && Math.hypot(f.vel.x, f.vel.y, f.vel.z) < 1e-3) {
      f.off.x = 0; f.off.y = 0; f.off.z = 0; f.vel.x = 0; f.vel.y = 0; f.vel.z = 0;
    }
    const dx = f.off.x - f.prev.x, dy = f.off.y - f.prev.y, dz = f.off.z - f.prev.z;
    if (dx || dy || dz) { try { this.applyOffset(dx, dy, dz); } catch (e) { /* ignore */ } }
    f.prev.x = f.off.x; f.prev.y = f.off.y; f.prev.z = f.off.z;
  }

  // ---------------------------------------------------------------- grip constants / physics helpers
  feetSupportFor() {
    const doll = this.doll, S = this.S;
    const gy = doll.pose.y;
    let s = 0;
    for (const side of ['L', 'R']) {
      const b = doll.bodies.get('foot' + side);
      if (!b) { s += 1; continue; }
      const y = b.rb.translation().y;
      s += Math.max(0, Math.min(1, 1 - Math.max(0, y - gy - 0.05) / 0.10));
    }
    s = s / 2;
    const bal = S.balance == null ? 1 : S.balance;
    const off = Math.max(0, 1 - bal);
    s *= Math.max(0.15, 1 - off * 0.75);
    if (S.lifted) s = Math.min(s, 0.1);
    return Math.max(0, Math.min(1, s));
  }
  gripBodyMass() {
    return this.doll.list.reduce((a, x) => a + (x.spec.mass || 0), 0) || 70;
  }
  gripComVel() {
    let m = 0, x = 0, y = 0, z = 0;
    for (const b of this.doll.list) {
      const mm = b.spec.mass || 0, v = b.rb.linvel();
      m += mm; x += v.x * mm; y += v.y * mm; z += v.z * mm;
    }
    return m ? { x: x / m, y: y / m, z: z / m } : { x: 0, y: 0, z: 0 };
  }
  applyGripForce(grips, dt) {
    if (!grips || !grips.length) return;
    const doll = this.doll;
    let Fx = 0, Fy = 0, Fz = 0;
    let m = 0, cx = 0, cy = 0, cz = 0;
    for (const b of doll.list) { const mm = b.spec.mass || 0, p = b.rb.translation(); m += mm; cx += p.x * mm; cy += p.y * mm; cz += p.z * mm; }
    if (m <= 0) return;
    cx /= m; cy /= m; cz /= m;
    const chestB = doll.bodies.get('chest');
    const pelB = doll.bodies.get('pelvis');
    let tx = 0, ty = 0, tz = 0, limb = false;
    for (const g of grips) {
      if (!g || !g.force) continue;
      const b = doll.bodies.get(g.part) || chestB;
      if (!b) continue;
      const pt = g.point || b.rb.translation();
      const isLimb = /^(uarm|farm|hand|shin|thigh|foot)/.test(g.part || '');
      if (isLimb && chestB && b !== chestB) {
        // 55% of the impulse lands at the sleeve/limb point, 45% enters the chest
        b.rb.applyImpulseAtPoint({ x: g.force.x * dt * 0.55, y: g.force.y * dt * 0.55, z: g.force.z * dt * 0.55 }, pt, true);
        chestB.rb.applyImpulse({ x: g.force.x * dt * 0.45, y: g.force.y * dt * 0.45, z: g.force.z * dt * 0.45 }, true);
        limb = true;
      } else {
        b.rb.applyImpulseAtPoint({ x: g.force.x * dt, y: g.force.y * dt, z: g.force.z * dt }, pt, true);
      }
      Fx += g.force.x; Fy += g.force.y; Fz += g.force.z;
      const rx = pt.x - cx, ry = pt.y - cy, rz = pt.z - cz;
      tx += ry * g.force.z - rz * g.force.y;
      ty += rz * g.force.x - rx * g.force.z;
      tz += rx * g.force.y - ry * g.force.x;
    }
    // a sleeve/limb grab rotates the torso toward the hand (bounded corrective torque)
    if (limb) {
      const k = 1.4 * dt;
      let ax = tx * k, ay = ty * k, az = tz * k;
      const mag = Math.hypot(ax, ay, az);
      const cap = 1.5 * dt * 120;
      if (mag > cap) { const s = cap / mag; ax *= s; ay *= s; az *= s; }
      if (chestB) chestB.rb.applyTorqueImpulse({ x: ax * 0.5, y: ay * 0.5, z: az * 0.5 }, true);
      if (pelB) pelB.rb.applyTorqueImpulse({ x: ax * 0.5, y: ay * 0.5, z: az * 0.5 }, true);
    }
    return { F: { x: Fx, y: Fy, z: Fz }, com: { x: cx, y: cy, z: cz }, limb };
  }
  applyGripMomentum(part, point, mom, scale = 1) {
    const doll = this.doll;
    for (const b of doll.list) {
      const mm = b.spec.mass || 0;
      b.rb.applyImpulse({ x: mom.baseDv.x * mm * scale, y: mom.baseDv.y * mm * scale, z: mom.baseDv.z * mm * scale }, true);
    }
    const held = doll.bodies.get(part);
    if (held) held.rb.applyImpulseAtPoint(
      { x: mom.leadDv.x * (held.spec.mass || 0) * scale,
        y: mom.leadDv.y * (held.spec.mass || 0) * scale,
        z: mom.leadDv.z * (held.spec.mass || 0) * scale }, point, true);
    if (mom.angularLead && (mom.angularLead.x || mom.angularLead.z)) {
      for (const id of ['pelvis', 'chest', 'head']) {
        const b = doll.bodies.get(id); if (!b) continue;
        const w = b.rb.angvel();
        b.rb.setAngvel({ x: w.x + mom.angularLead.x * scale, y: w.y, z: w.z + mom.angularLead.z * scale }, true);
      }
    }
  }
  grabLabel(id, local) {
    if (id === 'chest' && local) return shirtGrabSpot(local) || 'shirt';
    if (id === 'head') return 'hair';
    if (id === 'pelvis' || id === 'thighL' || id === 'thighR') return 'jeans';
    if (id === 'shinL' || id === 'shinR') return 'trouser leg';
    if (id === 'handL' || id === 'handR') return 'hand';
    return id;
  }
  partShapeGap(id, hand) {
    const doll = this.doll;
    const b = doll.bodies.get(id);
    if (!b) return null;
    const c = b.rb.translation();
    const B = (n) => { const x = doll.bodies.get(n); return x ? x.rb.translation() : c; };
    let radius, maxGap, d;
    if (id === 'chest') { radius = 0.20; maxGap = 0.12; d = Math.hypot(hand.x - c.x, hand.y - c.y, hand.z - c.z); }
    else if (id === 'pelvis') { radius = 0.18; maxGap = 0.12; d = Math.hypot(hand.x - c.x, hand.y - c.y, hand.z - c.z); }
    else if (id === 'head') {
      const up = rotV(b.rb.rotation(), { x: 0, y: 0.06, z: 0 });
      const hc = { x: c.x + up.x, y: c.y + up.y, z: c.z + up.z };
      radius = 0.22; maxGap = 0.12; d = Math.hypot(hand.x - hc.x, hand.y - hc.y, hand.z - hc.z);
    }
    else if (/^uarm[LR]$/.test(id)) { radius = 0.085; maxGap = 0.09; d = segDist(c, B('farm' + id.slice(-1)), hand); }
    else if (/^farm[LR]$/.test(id)) { radius = 0.085; maxGap = 0.09; d = segDist(c, B('hand' + id.slice(-1)), hand); }
    else if (/^hand[LR]$/.test(id)) { radius = 0.075; maxGap = 0.09; d = segDist(B('farm' + id.slice(-1)), c, hand); }
    else if (/^thigh[LR]$/.test(id)) { radius = 0.11; maxGap = 0.10; d = segDist(c, B('shin' + id.slice(-1)), hand); }
    else if (/^shin[LR]$/.test(id)) { radius = 0.10; maxGap = 0.10; d = segDist(c, B('foot' + id.slice(-1)), hand); }
    else return null;
    return { gap: d - radius, maxGap, dist: d, radius };
  }
  grabLocal(id, hand) {
    const b = this.doll.bodies.get(id); if (!b) return { x: 0, y: 0, z: 0 };
    const p = b.rb.translation(), q = b.rb.rotation();
    return rotV(qConj(q), { x: hand.x - p.x, y: hand.y - p.y, z: hand.z - p.z });
  }
  gripPointOf(g) {
    if (!g || !this.grip) return null;
    const b = this.doll.bodies.get(g.part);
    if (!b) return null;
    const bt = b.rb.translation(), off = rotV(b.rb.rotation(), g.local || { x: 0, y: 0, z: 0 });
    return { x: bt.x + off.x, y: bt.y + off.y, z: bt.z + off.z };
  }
  releaseMomentum(grips, windowVel, give = 0.72) {
    if (!grips || !grips.length) return null;
    const doll = this.doll;
    const before = doll.momentum ? doll.momentum() : null;
    const bm = this.gripBodyMass();
    const n = grips.length;
    const list = doll.list;
    let cx = 0, cy = 0, cz = 0;
    for (const b of list) {
      const mm = b.spec.mass || 0, t = b.rb.translation();
      cx += t.x * mm; cy += t.y * mm; cz += t.z * mm;
    }
    cx /= bm; cy /= bm; cz /= bm;
    const out = [];
    let linX = 0, linY = 0, linZ = 0, Lx = 0, Ly = 0, Lz = 0;
    for (const g of grips) {
      if (!g) continue;
      const b = doll.bodies.get(g.part);
      if (!b) continue;
      const p = g.point || b.rb.translation();
      let hv = windowVel ? windowVel(g.k) : (g.vel || { x: 0, y: 0, z: 0 });
      if (!hv) hv = { x: 0, y: 0, z: 0 };
      let hs = Math.hypot(hv.x, hv.y, hv.z);
      if (!Number.isFinite(hs)) { hv = { x: 0, y: 0, z: 0 }; hs = 0; }
      if (hs > 9) { const s = 9 / hs; hv = { x: hv.x * s, y: hv.y * s, z: hv.z * s }; }
      const bt = b.rb.translation(), bv = b.rb.linvel(), bw = b.rb.angvel();
      const rx = p.x - bt.x, ry = p.y - bt.y, rz = p.z - bt.z;
      const vpx = bv.x + bw.y * rz - bw.z * ry;
      const vpy = bv.y + bw.z * rx - bw.x * rz;
      const vpz = bv.z + bw.x * ry - bw.y * rx;
      let dvx = hv.x - vpx, dvy = hv.y - vpy, dvz = hv.z - vpz;
      const dvs = Math.hypot(dvx, dvy, dvz);
      if (dvs > 5.5) { const s = 5.5 / dvs; dvx *= s; dvy *= s; dvz *= s; }
      if (dvs < 0.05) continue;
      const k = (bm / n) * give;
      const J = { x: dvx * k, y: dvy * k, z: dvz * k };
      const linGain = 1.30;
      linX += J.x * linGain; linY += J.y * linGain; linZ += J.z * linGain;
      const ex = p.x - cx, ey = p.y - cy, ez = p.z - cz;
      Lx += 0.35 * (ey * J.z - ez * J.y);
      Ly += 0.35 * (ez * J.x - ex * J.z);
      Lz += 0.35 * (ex * J.y - ey * J.x);
      out.push(J);
    }
    if (!out.length) return { before, impulses: out };
    // linear impulse mass-proportional so every body shares the same dv
    for (const b of list) {
      const mm = b.spec.mass || 0;
      if (mm <= 0) continue;
      b.rb.applyImpulse({ x: linX * mm / bm, y: linY * mm / bm, z: linZ * mm / bm }, true);
    }
    let Ixx = 0, Iyy = 0, Izz = 0;
    for (const b of list) {
      const mm = b.spec.mass || 0, t = b.rb.translation();
      const rx = t.x - cx, ry = t.y - cy, rz = t.z - cz;
      const sb = 0.4 * mm * Math.pow(b.spec.r || 0.12 * (doll.stature || 1), 2);
      Ixx += sb + mm * (ry * ry + rz * rz);
      Iyy += sb + mm * (rx * rx + rz * rz);
      Izz += sb + mm * (rx * rx + ry * ry);
    }
    let wx = Lx / Math.max(0.2, Ixx), wy = Ly / Math.max(0.2, Iyy), wz = Lz / Math.max(0.2, Izz);
    const wsp = Math.hypot(wx, wy, wz);
    if (wsp > 5.5) { const s = 5.5 / wsp; wx *= s; wy *= s; wz *= s; }
    for (const b of list) {
      const t = b.rb.translation(), rx = t.x - cx, ry = t.y - cy, rz = t.z - cz;
      const v = b.rb.linvel(), w = b.rb.angvel();
      b.rb.setLinvel({ x: v.x + wy * rz - wz * ry, y: v.y + wz * rx - wx * rz, z: v.z + wx * ry - wy * rx }, true);
      let ax = w.x + wx, ay = w.y + wy, az = w.z + wz;
      const cap = b.spec.id === 'pelvis' ? RELEASE_HIP_W_CAP : RELEASE_PART_W_CAP;
      const sp = Math.hypot(ax, ay, az);
      if (sp > cap) { const k = cap / sp; ax *= k; ay *= k; az *= k; }
      b.rb.setAngvel({ x: ax, y: ay, z: az }, true);
    }
    return { before, impulses: out, domega: { x: wx, y: wy, z: wz } };
  }

  // ---------------------------------------------------------------- two-hand / hip pivot
  startPivot(name, opt = {}) {
    if (!this.grip || !this.grip.second) return false;
    const torso = playerTorso(this.head, this.fwd);
    const yRate = Math.abs(this.playerYawRate || 0) > Math.abs(this.yawRate || 0) ? this.playerYawRate : this.yawRate;
    const side = Math.sign(opt.side || yRate || 1) || 1;
    const rate = Math.max(1.8, Math.min(4.5, opt.rate || Math.abs(yRate || 0) || 2.2));
    const gpA = this.gripPointOf(this.grip), gpB = this.gripPointOf(this.grip.second);
    const hY = ((gpA ? gpA.y : 0) + (gpB ? gpB.y : 0)) * 0.5;
    const high = /over/i.test(name || '') || hY > this.head.y - 0.22;
    this.grip.pivot = { t: 0, side, omega: Math.max(2.2, Math.min(6.0, rate * 1.1)),
      name: name || 'PIVOT', high, arc: high ? 1.28 : 1.0,
      center: { x: torso.center.x, y: torso.center.y - 0.18, z: torso.center.z } };
    this.S.pivotYaw = true;
    this.wasLifted = Math.max(this.wasLifted || 0, 0.8);
    this.say(this.grip.pivot.name);
    this._haptic(this.grip.hand, 0.7, 50);
    if (this.grip.second) this._haptic(this.grip.second.hand, 0.7, 50);
    this.stats.pivots++;
    return true;
  }
  pivotStep(dt) {
    if (!this.grip || !this.grip.second) return false;
    const doll = this.doll, S = this.S;
    const p1 = this.gripPointOf(this.grip), p2 = this.gripPointOf(this.grip.second);
    if (!p1 || !p2) return false;
    if (!this.grip.pivot) {
      // track the pair's rotation around the player vertical over 0.2 s
      if (!this.grip.rotHist) this.grip.rotHist = [];
      const mx = (p1.x + p2.x) / 2, mz = (p1.z + p2.z) / 2;
      const ang = Math.atan2(mx - this.head.x, mz - this.head.z);
      this.grip.rotHist.push({ t: this.grip.t, a: ang });
      while (this.grip.rotHist.length > 2 && this.grip.rotHist[1].t <= this.grip.t - 0.2) this.grip.rotHist.shift();
      let rotRate = 0;
      const h0 = this.grip.rotHist[0];
      if (h0 && this.grip.t - h0.t >= 0.12) {
        let da = ang - h0.a;
        while (da > Math.PI) da -= Math.PI * 2;
        while (da < -Math.PI) da += Math.PI * 2;
        rotRate = da / Math.max(0.05, this.grip.t - h0.t);
      }
      const fs = this.feetSupportFor(), bal = S.balance == null ? 1 : S.balance;
      const partsOk = /^(chest|pelvis|uarm)/.test(this.grip.part || '') || /^(chest|pelvis|uarm)/.test(this.grip.second.part || '');
      const yRate = Math.abs(this.playerYawRate || 0) > Math.abs(this.yawRate || 0) ? this.playerYawRate : this.yawRate;
      const rate = Math.max(Math.abs(yRate || 0), Math.abs(rotRate));
      if (partsOk && (fs < 0.6 || bal < 0.6) && rate > 1.6) {
        this.startPivot('PIVOT', { rate, side: (yRate || rotRate || 1) });
      } else return false;
    }
    const pv = this.grip.pivot;
    if (!pv) return false;
    pv.t += dt;
    const torso = playerTorso(this.head, this.fwd);
    pv.center = { x: torso.center.x, y: torso.center.y - 0.18, z: torso.center.z };
    const bodyMass = this.gripBodyMass(), W = bodyMass * 9.81;
    const stp = this.strengthModifier || 1;
    const fs = this.feetSupportFor();
    const omega = pv.omega * pv.side;
    // modest net lift: feet clear the floor during the turn; high hands arc higher
    const liftTotal = W * (1.10 + 0.12 * (1 - fs)) * (pv.arc || 1) * stp;
    const list = [{ g: this.grip, p: p1, k: this.grip.hand }, { g: this.grip.second, p: p2, k: this.grip.second.hand }];
    for (const it of list) {
      const b = doll.bodies.get(it.g.part);
      if (!b) continue;
      const rx = it.p.x - pv.center.x, rz = it.p.z - pv.center.z;
      const rl = Math.hypot(rx, rz) || 0.1;
      const tx = rz / rl, tz = -rx / rl;          // tangent around +Y
      const vdx = tx * omega * rl, vdz = tz * omega * rl;
      const bt = b.rb.translation(), bv = b.rb.linvel(), bw = b.rb.angvel();
      const ex = it.p.x - bt.x, ey = it.p.y - bt.y, ez = it.p.z - bt.z;
      const vpx = bv.x + bw.y * ez - bw.z * ey, vpz = bv.z + bw.x * ey - bw.y * ex;
      let dvT = (vdx - vpx) * tx + (vdz - vpz) * tz;
      dvT = Math.max(-4, Math.min(4, dvT));
      const jT = (bodyMass / 2) * dvT * Math.min(1, dt * 5) * stp;
      b.rb.applyImpulseAtPoint({ x: tx * jT, y: 0, z: tz * jT }, it.p, true);
    }
    // whole victim turns about the player vertical
    const blRigid = Math.min(1, dt * 12);
    for (const b of doll.list) {
      const m = b.spec.mass || 0;
      if (m <= 0) continue;
      const t = b.rb.translation(), v = b.rb.linvel();
      const vx = (t.z - pv.center.z) * omega;
      const vz = -(t.x - pv.center.x) * omega;
      b.rb.applyImpulse({ x: m * (vx - v.x) * blRigid * stp, y: 0, z: m * (vz - v.z) * blRigid * stp }, true);
    }
    const jUp = liftTotal * dt;
    for (const [id, sh] of [['pelvis', 0.5], ['chest', 0.5]]) {
      const b = doll.bodies.get(id);
      if (b) b.rb.applyImpulse({ x: 0, y: jUp * sh, z: 0 }, true);
    }
    const blA = Math.min(0.5, dt * 100), blLim = Math.min(0.35, dt * 20);
    const dampTilt = Math.min(0.8, dt * 24);
    for (const b of doll.list) {
      const w = b.rb.angvel();
      const lead = b.spec.id === 'pelvis' || b.spec.id === 'chest';
      const nx = w.x * (1 - dampTilt), nz = w.z * (1 - dampTilt);
      let ny = lead ? w.y + (omega - w.y) * blA : w.y + (omega - w.y) * blLim;
      ny = Math.max(-6, Math.min(6, ny));
      b.rb.setAngvel({ x: nx, y: ny, z: nz }, true);
    }
    if (pv.t >= 0.8 || (pv.t > 0.25 && !this.grip.second)) {
      if (pv.high) {
        for (const b of doll.list) {
          const m = b.spec.mass || 0;
          if (m > 0) b.rb.applyImpulse({ x: 0, y: m * 1.8, z: 0 }, true);
        }
      }
      const release = list.map(it => ({ part: it.g.part, point: this.gripPointOf(it.g) || it.p, k: it.k }));
      this.grip = null;
      this.h.L.load = 0; this.h.R.load = 0;
      this.S.pivotYaw = false;
      this.releaseMomentum(release, (key) => this._trackedHandVel(key, 0.09), 0.9 * stp);
      this.wasLifted = Math.max(this.wasLifted || 0, 1.0);
      this.stats.throws++;
      this.stats.slams++;
      this.say((pv.name || 'THROW') + ' RELEASED');
      return true;
    }
    return false;
  }

  // ---------------------------------------------------------------- grabbing
  grabBodyBest(k) {
    const h = this.handTrack(k);
    if (!h) return null;                                   // v21: dead / unconscious bodies can still be grabbed
    let best = null;
    for (const id of GRAB_IDS) {
      const s = this.partShapeGap(id, h);
      if (!s || s.gap > s.maxGap) continue;
      if (!best || s.gap < best.gap) best = { id, gap: s.gap };
    }
    return best;
  }
  nearGrabCandidate(k, r = 0.22) {
    const h = this.handTrack(k);
    if (!h) return null;
    let best = null;
    for (const id of GRAB_IDS) {
      const s = this.partShapeGap(id, h);
      if (!s) continue;
      if (s.gap > Math.max(s.maxGap, r)) continue;
      if (!best || s.gap < best.gap) best = { id, gap: +s.gap.toFixed(3), label: this.grabLabel(id, null) };
    }
    return best;
  }
  // v25: vocal / sfx shortcuts (the actor owns the real-recording sound director)
  _vocal(cat, opts = {}) { const s = this.actor && this.actor.sound; return s ? s.vocal(cat, opts) : null; }
  // true when this body part carries a broken / dislocated joint, an open wound or a cut
  _injuredPart(part) {
    try {
      if (!part) return false;
      const JT = { uarmL: 'shL', uarmR: 'shR', farmL: 'elL', farmR: 'elR', handL: 'wrL', handR: 'wrR', thighL: 'hipL', thighR: 'hipR', shinL: 'knL', shinR: 'knR', footL: 'anL', footR: 'anR', chest: 'ribs' };
      const j = JT[part];
      if (j && this.rig && this.rig.fractures && this.rig.fractures.has(j)) return true;
      const B = this.B;
      if (B && B.joints && j) { const st = B.joints[j] && B.joints[j].state; if (st === 'broken' || st === 'dislocated') return true; }
      const wf = this.actor && this.actor.bloodFlow;
      if (wf && Array.isArray(wf.wounds)) { for (const w of wf.wounds) if (w && w.active && w.part === part) return true; }
      if (B && Array.isArray(B.sites)) { for (const s of B.sites) if (s && s.part === part && (s.rateNow == null || s.rateNow > 0)) return true; }
    } catch (e) { /* never breaks a grab */ }
    return false;
  }
  grabBody(k) {
    const h = this.handTrack(k);
    if (!h) return false;
    // DOPAMINE G9: a second hand on the same man (different shirt spot for chest)
    if (this.grip && this.grip.hand !== k) {
      if (this.grip.second) return false;
      const cands = [];
      for (const id of GRAB_IDS) {
        const s = this.partShapeGap(id, h);
        if (!s) continue;
        const lim = Math.max(s.maxGap, 0.22);
        if (s.gap > lim) continue;
        if (this.grip.part === 'chest' && id === 'chest') {
          const loc2 = this.grabLocal(id, h);
          if (!twoHandsHold(shirtGrabSpot(this.grip.local), shirtGrabSpot(loc2))) continue;
        }
        cands.push({ id, gap: s.gap });
      }
      if (!cands.length) {
        const sc = this.partShapeGap('chest', h);
        if (this.grip.part === 'chest' && sc && sc.gap <= 0.22) this.say('SAME SHIRT SPOT - GRAB ELSEWHERE');
        return false;
      }
      cands.sort((a, b) => a.gap - b.gap);
      const best2 = cands[0];
      const b2 = this.doll.bodies.get(best2.id);
      const p2 = b2.rb.translation();
      const local2 = this.grabLocal(best2.id, h);
      this.grip.second = { hand: k, part: best2.id, label: this.grabLabel(best2.id, local2), local: local2, t: 0,
        start: { x: h.x, y: h.y, z: h.z }, y0: p2.y, prevY: h.y, slamY: h.y, armed: false };
      this.lastGripPart = best2.id;
      this.say('TWO HANDS ' + this.grip.second.label.toUpperCase());
      this._haptic(k, 0.8, 70);
      if (this._injuredPart(best2.id)) this._vocal('grabbed_injured', { priority: 2, gain: 0.95 });
      return true;
    }
    if (this.grip) return false;
    let best = null;
    for (const id of GRAB_IDS) {
      const s = this.partShapeGap(id, h);
      if (!s || s.gap > s.maxGap) continue;
      if (!best || s.gap < best.gap) best = { id, gap: s.gap };
    }
    if (!best) return false;
    const b = this.doll.bodies.get(best.id);
    const p = b.rb.translation();
    const local = this.grabLocal(best.id, h);
    this.grip = { hand: k, part: best.id, label: this.grabLabel(best.id, local), t: 0, local,
      start: { x: h.x, y: h.y, z: h.z }, y0: p.y, prevY: h.y,
      slamY: h.y, armed: false, second: null };
    this.lastGripPart = best.id;
    this.stats.grabs++;
    this.downCalled = false;
    this.say('GRIP ' + this.grip.label.toUpperCase());
    this._haptic(k, 0.5, 40);
    if (this._injuredPart(best.id)) this._vocal('grabbed_injured', { priority: 2, gain: 0.95 });
    return true;
  }
  tryGrab(k) {
    if (k !== 'L' && k !== 'R') return false;
    if (!this.h[k].active) return false;
    if (this.grip && this.grip.hand === k) return false;
    if (!this.grip && !this.grabBodyBest(k)) return false;
    return this.grabBody(k);
  }
  // v28: squeeze-grab with forgiveness. If the squeeze lands just outside the grab volume the
  // hand keeps "closing" for 0.18 s: a body part that comes into reach during that window is
  // still grabbed (Owlchemy-style retry, no need to squeeze twice).
  requestGrab(k) {
    if (k !== 'L' && k !== 'R') return false;
    if (this.tryGrab(k)) return true;
    const h = this.h[k];
    if (!this.grip && h && h.active && h.grabRetry <= 0) { h.grabRetry = 0.18; return false; }
    return false;
  }
  // let go of him while your hand is moving: he goes where you slung him
  slingGrip(k) {
    if (!this.grip) return false;
    if (this.grip.second && this.grip.second.hand === k) {
      this.grip.second = null;
      this.h[k].load = 0;
      this.say('ONE HAND LET GO');
      return true;
    }
    if (this.grip.hand !== k) return false;
    if (this.grip.second) {
      const g2 = this.grip.second, old = this.grip;
      this.grip = { hand: g2.hand, part: g2.part, label: g2.label, t: old.t, local: g2.local,
        start: g2.start, y0: g2.y0, prevY: g2.prevY, slamY: g2.slamY, armed: old.armed, second: null };
      this.h[k].load = 0;
      this.say('ONE HAND HOLDS');
      return true;
    }
    const part = this.grip.part;
    const gp = this.gripPointOf(this.grip);
    this.grip = null;
    const tv = this._trackedHandVel(k, 0.09);
    const sp = Math.hypot(tv.x, tv.y, tv.z);
    const b = this.doll.bodies.get(part);
    const pel = this.doll.bodies.get('pelvis');
    if (!b) return false;
    const kk = Math.min(1.4, sp / 5);
    if (sp > 0.35) {
      const nx = tv.x / sp, nz = tv.z / sp;
      const give = (this.S.lifted ? 0.85 : 0.72) * (this.strengthModifier || 1);
      this.releaseMomentum([{ part, point: gp || b.rb.translation(), k }], (key) => this._trackedHandVel(key, 0.09), give);
      b.weaken = Math.min(b.weaken, 0.25);
      if (pel) pel.weaken = Math.min(pel.weaken, 0.6);
      this.doll.react(part, { x: nx, y: 0, z: nz }, 8 + 10 * kk);
      this.stats.throws++;
    }
    this.say(sp > 2.2 ? 'SLING ' + Math.round(sp) + ' m/s' : 'LET GO');
    this._haptic(k, 0.35, 30);
    return true;
  }
  releaseGrab(k) { return this.slingGrip(k); }
  releaseAll() {
    if (!this.grip) return false;
    this.grip.second = null;
    return this.slingGrip(this.grip.hand);
  }

  // the second hand pulls at its own grab point; the lift budget is shared
  pullSecond(dt) {
    const g2 = this.grip.second;
    if (!g2) return;
    const h = this.handTrack(g2.hand);
    if (!h) { this.grip.second = null; return; }
    g2.prevY = h.y;
    const b = this.doll.bodies.get(g2.part);
    if (!b) { this.grip.second = null; return; }
    const bq = b.rb.rotation(), bt = b.rb.translation();
    const off = rotV(bq, g2.local || { x: 0, y: 0, z: 0 });
    const p = { x: bt.x + off.x, y: bt.y + off.y, z: bt.z + off.z };
    const dx = h.x - p.x, dy = h.y - p.y, dz = h.z - p.z;
    const d = Math.hypot(dx, dy, dz) || 1;
    const sg2 = this.partShapeGap(g2.part, h);
    if (d > 1.55 || (sg2 && sg2.gap > 0.32)) {
      this.grip.second = null;
      this.h[g2.hand].load = 0;
      this.say('SECOND HAND LOST');
      return;
    }
    const pull = Math.max(0, d - GRIP_SLACK);
    if (pull <= 0) { this.h[g2.hand].load = 0; return; }
    const bodyMass = this.gripBodyMass();
    const fs2 = this.feetSupportFor();
    const st2 = this.strengthModifier || 1;
    const hipCap2 = (this.grip.part === 'pelvis' || g2.part === 'pelvis')
      ? bodyMass * 9.81 * (1.25 + 0.45 * (1 - fs2)) * 0.5 * st2 : null;
    const servo = gripServoForce({ handPos: h, grabPos: p, comVel: this.gripComVel(),
      bodyMass, part: g2.part, both: true, share: 0.5,
      feetSupport: fs2, liftCapN: hipCap2, partMass: b.spec.mass || 15,
      limp: !!this.S.lifted, give: 0.8, strength: st2 });
    this.applyGripForce([{ part: g2.part, point: p, force: servo.force }], dt);
    b.weaken = Math.min(b.weaken, 0.5);
    this.h[g2.hand].load = Math.min(0.75, (bodyMass / 70) * 0.3);
  }

  // the hip toss: both hands pull, core whips round / hands go over and down
  hipToss(dt) {
    if (this.tossCool > 0) this.tossCool = Math.max(0, this.tossCool - dt);
    if (this.tossCool > 0 || !this.grip || !this.grip.second) return false;
    if (this.B.dead || this.S.phase !== 'stance') return false;
    const hl = this.h[this.grip.hand], hr = this.h[this.grip.second.hand];
    if (!hl.active || !hr.active) return false;
    const pl = hl.pos, pr = hr.pos, vl = hl.vel, vr = hr.vel;
    const hvx = (vl.x + vr.x) / 2, hvz = (vl.z + vr.z) / 2;
    const handSp = Math.hypot(hvx, hvz);
    const meanY = (pl.y + pr.y) / 2;
    const twist = Math.abs(this.yawRate) > 2.5 && handSp > 1.5;
    const over = meanY > this.head.y - 0.2 && (vl.y + vr.y) / 2 < -2.5;
    if (!twist && !over) return false;
    if (!this.grip.pivot) {
      this.startPivot(over ? 'OVER THE SHOULDER' : 'HIP TOSS', {
        side: Math.sign(this.yawRate || hvx || 1) || 1,
        rate: Math.max(Math.abs(this.yawRate || 0), Math.abs(over ? -1 : handSp))
      });
    }
    this.tossCool = 1.2;
    return true;
  }

  // ---------------------------------------------------------------- per-frame grip step
  _gripStep(dt) {
    const hL = this.h.L, hR = this.h.R;
    if (!this.grip) { hL.load = 0; hR.load = 0; return; }
    const S = this.S, B = this.B;
    if (!this.grip) return;
    const dead = !!B.dead;                                  // v21: keep holding a dead / limp body
    const grip = this.grip;
    grip.t += dt;
    const h = this.handTrack(grip.hand);
    if (!h) { this.grip = null; this.say('GRIP LOST'); return; }
    const tv = this._trackedHandVel(grip.hand, 0.09);
    const hv = tv;
    const handVy = tv.y;
    grip.prevY = h.y;
    const handVel = { x: tv.x, y: Math.min(tv.y, handVy), z: tv.z };
    const b = this.doll.bodies.get(grip.part);
    if (!b) { this.grip = null; return; }
    const limp = S.phase !== 'stance';
    const bq = b.rb.rotation(), bt = b.rb.translation();
    const off = rotV(bq, grip.local || { x: 0, y: 0, z: 0 });
    const p = { x: bt.x + off.x, y: bt.y + off.y, z: bt.z + off.z };
    // v21: shirt fabric pull (school cloth): only hoodie chest / upper-arm sleeves stretch
    if (this.actor && this.actor.clothPullHold) this.actor.clothPullHold(grip.start, h, grip.part);
    // a fresh man with his feet under him is hard to move; a tired, rocked man is easy
    const steady = dead ? 0 : Math.max(0, 1 - S.tilt * 1.4) * (1 - 0.5 * B.fatigue) * (1 - 0.6 * B.pain);
    const resist = 0.18 + 0.72 * steady;
    const give = 1 - resist;
    const dx = h.x - p.x, dy = h.y - p.y, dz = h.z - p.z;
    const d = Math.hypot(dx, dy, dz) || 1;
    const sg = this.partShapeGap(grip.part, h);
    const keepGap = (grip.part === 'chest' || grip.part === 'pelvis') ? 0.38 : 0.25;
    if (d > 1.55 || (sg && sg.gap > keepGap)) {
      this.grip = null;
      this.say('GRIP LOST');
      return;
    }
    const pull = Math.max(0, d - GRIP_SLACK);
    const ux = dx / d, uz = dz / d;
    const bv = b.rb.linvel();
    const bodyMass = this.gripBodyMass();
    const pel = this.doll.bodies.get('pelvis');
    const both = !!(grip.second && grip.second.hand !== grip.hand);
    const feetSupport = this.feetSupportFor();
    const st = this.strengthModifier || 1;
    const hipCap = (grip.part === 'pelvis' && both)
      ? bodyMass * 9.81 * (1.25 + 0.45 * (1 - feetSupport)) * 0.5 * st : null;
    const servo = gripServoForce({ handPos: h, grabPos: p, comVel: this.gripComVel(),
      bodyMass, part: grip.part, both, share: both ? 0.5 : 1,
      feetSupport, liftCapN: hipCap, partMass: b.spec.mass || 15,
      limp: dead || !!S.lifted, give, strength: st });
    if (pull > 0) this.applyGripForce([{ part: grip.part, point: p, force: servo.force }], dt);
    const px = servo.force.x, pz = servo.force.z;
    // a standing man you drag is YANKED, not carried
    if (S.phase === 'stance' && !S.lifted && !(this.wasLifted > 0)) {
      standingYank({
        S, impulse: { x: px * dt, z: pz * dt }, bodyMass, give, ux, uz
      });
      // the spot he defends comes with the body you are dragging
      const pp2 = pel.rb.translation(), po = this.doll.pose;
      const gx = pp2.x - po.x, gz = pp2.z - po.z;
      if (Math.hypot(gx, gz) > 0.03) {
        const k = Math.min(1, dt * 4);
        po.x += gx * k;
        po.z += gz * k;
      }
    }
    // you feel his weight on the holding hand
    const lifted = !!S.lifted || this.wasLifted > 0;
    // v25: real vocal reaction the moment his feet leave the floor (once per grip)
    if (lifted) {
      if (!grip.liftSaid) { grip.liftSaid = true; this._vocal('picked_up', { priority: 2, gain: 0.95 }); }
    } else if (grip.liftSaid && !S.lifted) grip.liftSaid = false;
    const hh = this.h[grip.hand];
    const liftFrac = 1 - feetSupport;
    hh.load = Math.min(0.75, (bodyMass / 70) * (0.25 + 0.35 * liftFrac) * (pull > 0 ? 1 : 0.4) * (lifted ? 1.5 : 1));
    if (lifted && Math.random() < dt * 20) this._haptic(grip.hand, 0.12 + hh.load * 0.3, 12);
    // a body that is already flying is not pulled harder
    const bs = Math.hypot(bv.x, bv.y, bv.z);
    if (bs > 12) b.rb.setLinvel({ x: bv.x * 0.5, y: bv.y * 0.5, z: bv.z * 0.5 }, true);
    if (this.slamCool > 0) this.slamCool = Math.max(0, this.slamCool - dt);
    this.tdCool = Math.max(0, (this.tdCool || 0) - dt);
    // the muscles of the held part give way
    b.weaken = Math.min(b.weaken, 0.35 + 0.5 * give);
    // he defends: a fresh, balanced, standing fighter breaks the grip
    if (steady > 0.85 && !(this.wasLifted > 0) && S.phase === 'stance' &&
        grip.t > 1.8 && Math.random() < dt * 0.16) {
      this.grip = null;
      this.say('HE BREAKS THE GRIP');
      this.doll.cover();
      return;
    }
    // takedown: the hold is dragged down and he has no balance to stop it
    if (this.tdCool <= 0 && handVy < -1.2 && h.y < p.y - 0.05) {
      const mom = gripMomentum({ handVel, bodyMass, part: grip.part,
        partMass: b.spec.mass || 15, mode: 'takedown' });
      this.applyGripMomentum(grip.part, p, mom, give * st);
      for (const id of ['shinL', 'shinR', 'thighL', 'thighR']) {
        const leg = this.doll.bodies.get(id);
        if (leg) leg.weaken = Math.min(leg.weaken, 0.3);
      }
      this.tdCool = 0.45;
      if (!this.downCalled && give > 0.35) {
        this.downCalled = true;
        this.stats.takedowns++;
        this.say('TAKEDOWN');
      }
    }
    // wasLifted only for a real lift: feet off the floor for 0.08 s, or pelvis raised
    const pelYnow = pel.rb.translation().y;
    const pelStand = this.doll.pose.y + 1.02 * (this.doll.stature || 1);
    if ((this.lowFeetT || 0) >= 0.08 || pelYnow > pelStand + 0.12) this.wasLifted = Math.max(this.wasLifted, 1.2);
    // slam: ONE down swing of a lifted man (hand must come back up 12 cm first)
    if (h.y > grip.slamY + 0.12) grip.armed = true;
    if (this.slamCool <= 0 && grip.armed && this.wasLifted > 0 && handVy < -2.0 && h.y < p.y - 0.10) {
      const mom = gripMomentum({ handVel, bodyMass, part: grip.part,
        partMass: b.spec.mass || 15, mode: 'slam' });
      this.applyGripMomentum(grip.part, p, mom, st);
      this.wasLifted = 0;
      this.slamCool = 0.9;
      grip.armed = false;
      grip.slamY = h.y;
      this.stats.slams++;
      this.say('SLAM ' + (grip.part || ''));
      this._haptic(grip.hand, 0.8, 60);
    }
    // v25: choking — a sustained head / neck hold gets real gagging takes, one after another
    if (!dead && (grip.part === 'head' || (grip.second && grip.second.part === 'head'))) {
      grip.chokeT = (grip.chokeT || 0) + dt;
      if (grip.chokeT >= (grip.chokeNext || 0.75)) {
        const v = this._vocal('choked', { priority: 3, gain: 0.95, maxDur: 2.6 });
        const dur = v && v.dur ? v.dur : 2.2;
        grip.chokeNext = grip.chokeT + Math.max(1.7, Math.min(2.9, dur * 0.9));
      }
    }
    // hair grab: angular damping so legs cannot windmill while held by the head
    if (grip.part === 'head' || (grip.second && grip.second.part === 'head')) {
      for (const bb of this.doll.list) {
        const w = bb.rb.angvel();
        const dmp = dampSpin(w, dt, hairCapFor(bb.spec.id));
        bb.rb.setAngvel({ x: dmp.x, y: dmp.y, z: dmp.z }, true);
      }
    }
    // JUDO SLAM: hoodie dragged over the shoulder + drive down/forward or core turn
    this.judoCool = Math.max(0, (this.judoCool || 0) - dt);
    if (grip.part === 'chest' && this.judoCool <= 0) {
      const torso = playerTorso(this.head, this.fwd);
      const chestB = this.doll.bodies.get('chest');
      const judo = judoCheck({
        torso,
        chest: chestB.rb.translation(),
        pelvis: pel.rb.translation(),
        gripPart: grip.part,
        handVel: { x: hv.x, y: handVy, z: hv.z },
        yawRate: this.playerYawRate,
        cool: this.judoCool
      });
      if (judo) {
        const pw = judo.power * (0.5 + 0.5 * (1 - feetSupport)) * st;
        pel.rb.applyImpulse({ x: judo.dir.x * bodyMass * 1.3 * pw, y: bodyMass * 0.45 * pw, z: judo.dir.z * bodyMass * 1.3 * pw }, true);
        chestB.rb.applyImpulseAtPoint({ x: judo.dir.x * bodyMass * 1.2 * pw, y: -bodyMass * 1.3 * pw, z: judo.dir.z * bodyMass * 1.2 * pw }, p, true);
        const spin = Math.sign(this.playerYawRate || this.yawRate || 1) * bodyMass * 0.35 * pw;
        pel.rb.applyTorqueImpulse({ x: 0, y: spin, z: 0 }, true);
        const headB = this.doll.bodies.get('head');
        if (headB) {
          const hp3 = headB.rb.translation();
          headB.rb.applyImpulseAtPoint({ x: judo.dir.x * 12 * pw, y: -20 * pw, z: judo.dir.z * 12 * pw }, hp3, true);
        }
        this.doll.react('pelvis', { x: judo.dir.x, y: 0, z: judo.dir.z }, 24);
        this.judoCool = 1.4;
        this.stats.judo++;
        this.stats.slams++;
        this._haptic(grip.hand, 0.9, 70);
        this.say('JUDO SLAM');
      }
    }
    // the second hand pulls at its own point; both hands can throw him
    if (grip.second) this.pullSecond(dt);
    if (this.grip && !this.pivotStep(dt)) this.hipToss(dt);
  }

  // ---------------------------------------------------------------- flags the brain reads
  _physicsFlags(dt) {
    const S = this.S;
    const g = !!this.grip;
    const internal = !g && this.doll.gripState && this.doll.gripState().length > 0;
    if (!internal) {
      S.grabbed = g;
      S.grabLimb = g && (/^(uarm|farm|hand|shin|thigh|foot)/.test(this.grip.part || '')
        || !!(this.grip.second && /^(uarm|farm|hand|shin|thigh|foot)/.test(this.grip.second.part || '')));
      if (g) {
        const fs = this.feetSupportFor();
        if (fs < 0.35) this.lowFeetT = (this.lowFeetT || 0) + dt; else this.lowFeetT = 0;
        if ((this.wasLifted || 0) > 0 || this.lowFeetT >= 0.08) S.lifted = true;
        else if (fs > 0.75) S.lifted = false;
      } else {
        this.lowFeetT = 0;
        S.lifted = false;
        S.pivotYaw = false;
      }
      S.held = g && carried(S, this.wasLifted);
      if (!g && S.yanked) { S.yanked = false; S.yankDir = null; }
    }
    if (this.wasLifted > 0) this.wasLifted = Math.max(0, this.wasLifted - dt);
  }

  // ---------------------------------------------------------------- strikes ("any angle")
  nearestBody(px, py, pz, extra) {
    // v21: dead / unconscious bodies still take pushes, fists, knives and hammers
    let best = null, bestD = 9;
    for (const b of this.doll.list) {
      const bp = b.rb.translation();
      const d = bodyGapAt(px - bp.x, py - bp.y, pz - bp.z, b.rb.rotation(), b.spec, extra);
      if (d < 0.04 && d < bestD) { bestD = d; best = b; }
    }
    return best ? { body: best, d: bestD } : null;
  }
  sweptBody(from, to, extra) {
    const dx = to.x - from.x, dy = to.y - from.y, dz = to.z - from.z;
    const len = Math.hypot(dx, dy, dz);
    if (len < 0.005) return null;
    const n = Math.min(40, Math.max(1, Math.ceil(len / 0.02)));
    for (let i = 1; i <= n; i++) {
      const t = i / n;
      const qx = from.x + dx * t, qy = from.y + dy * t, qz = from.z + dz * t;
      const q = this.nearestBody(qx, qy, qz, extra);
      if (q) { q.at = { x: qx, y: qy, z: qz }; return q; }
    }
    return null;
  }
  // mesh raycast for the cell's fist pipeline: find the surface under the knuckles
  _meshHit(contact, dir, bp) {
    const mesh = this.actor.mesh;
    if (!mesh) return null;
    const p = contact;
    // from outside the body, along the line body-centre -> contact, through the contact
    let ax = p.x - bp.x, ay = p.y - bp.y, az = p.z - bp.z;
    const al = Math.hypot(ax, ay, az) || 1e-4;
    ax /= al; ay /= al; az /= al;
    let origin = new THREE.Vector3(p.x + ax * 0.30, p.y + ay * 0.30, p.z + az * 0.30);
    let d = new THREE.Vector3(-ax, -ay, -az);
    let rc = new THREE.Raycaster(origin, d, 0, 0.30 + Math.min(0.8, al) + 0.35);
    let hits = rc.intersectObject(mesh, false);
    if (!hits.length) {
      // fallback: along the swing from just behind the hand
      origin = new THREE.Vector3(p.x - dir.x * 0.30, p.y - dir.y * 0.30, p.z - dir.z * 0.30);
      d = new THREE.Vector3(dir.x, dir.y, dir.z).normalize();
      rc = new THREE.Raycaster(origin, d, 0, 0.62);
      hits = rc.intersectObject(mesh, false);
    }
    if (!hits.length) {
      // v21: grazing / off-line contacts: shoot rays from around the body centre and keep the
      // surface point closest to the contact, so a hand that clips the body anywhere counts
      const dirs = [[ax, ay, az], [-ax, -ay, -az], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
      let best = null, bestD = 1e9;
      for (const k of dirs) {
        const o = new THREE.Vector3(bp.x + k[0] * 0.45, bp.y + k[1] * 0.45, bp.z + k[2] * 0.45);
        const dh = new THREE.Vector3(-k[0], -k[1], -k[2]);
        const hh = new THREE.Raycaster(o, dh, 0, 0.9).intersectObject(mesh, false);
        if (!hh.length) continue;
        const q = hh[0].point, dd = Math.hypot(q.x - p.x, q.y - p.y, q.z - p.z);
        if (dd < bestD) { bestD = dd; best = hh[0]; }
      }
      if (best) return best;
    }
    if (!hits.length) return null;
    // first hit from outside is the surface on the hand side
    return hits[0];
  }
  _pushStep(k, h, b, dt) {
    const p = h.pos, bp = b.rb.translation();
    let tx = bp.x - p.x, ty = (bp.y - p.y) * 0.5, tz = bp.z - p.z;
    const tl = Math.hypot(tx, ty, tz) || 1;
    tx /= tl; ty /= tl; tz /= tl;
    const hv = h.vel;
    const into = hv.x * tx + hv.y * ty + hv.z * tz;
    if (into < 0.12) { h.pushOn = Math.max(0, h.pushOn - dt * 3); return; }
    const F = Math.min(PUSH_N_MAX, 60 + 300 * into);
    const legPart = /^(thigh|shin|foot)/.test(b.spec.id);
    const imp = F * dt * (legPart ? 0.6 : 1);
    const hl = Math.hypot(hv.x, hv.z) || 1;
    const dx = (hv.x / hl) * 0.7 + tx * 0.3, dz = (hv.z / hl) * 0.7 + tz * 0.3;
    const dl = Math.hypot(dx, dz) || 1;
    const dir = { x: dx / dl, y: Math.max(-0.2, Math.min(0.2, hv.y / (Math.hypot(hv.x, hv.y, hv.z) || 1))), z: dz / dl };
    b.rb.applyImpulseAtPoint({ x: dir.x * imp, y: dir.y * imp, z: dir.z * imp }, { x: p.x, y: p.y, z: p.z }, true);
    if (h.pushOn <= 0) {
      // the first instant of a push: tell his body it is being shoved so he steps
      this.doll.react(b.spec.id, dir, Math.min(12, 4 + into * 6));
      this.stats.pushes++;
      this.say('PUSH ' + b.spec.id);
    }
    h.pushOn = 0.25;
    this._haptic(k, Math.min(0.5, 0.12 + into * 0.15), 18);
  }
  // v21: sample points over the whole hand (wrist, palm, knuckles, finger tips, thumb, both
  // edges) so that hitting with ANY part of the hand counts, not only the tracked centre
  _handSamples(h) {
    const p = h.pos, q = h.quat || { x: 0, y: 0, z: 0, w: 1 };
    const qx = q.x, qy = q.y, qz = q.z, qw = q.w;
    const rot = (x, y, z) => {
      const ix = qw * x + qy * z - qz * y, iy = qw * y + qz * x - qx * z, iz = qw * z + qx * y - qy * x, iw = -qx * x - qy * y - qz * z;
      return { x: p.x + ix * qw + iw * -qx + iy * -qz - iz * -qy, y: p.y + iy * qw + iw * -qy + iz * -qx - ix * -qz, z: p.z + iz * qw + iw * -qz + ix * -qy - iy * -qx };
    };
    // hand model: fingers -Z, palm -Y, wrist at origin, back of hand +Y (hand space)
    return [
      rot(0, 0, 0), rot(0, 0, -0.055), rot(0, 0, -0.10), rot(0, -0.03, -0.075), rot(0, -0.03, -0.025),
      rot(0.055, 0, -0.05), rot(-0.055, 0, -0.05), rot(0, 0.045, -0.045), rot(0.045, -0.035, -0.075), rot(-0.045, -0.035, -0.075),
      rot(0, 0, 0.045)
    ];
  }
  // ---------------------------------------------------------------- v24 weapon hit test
  // The blade segment (base -> tip) and the hammer head are computed from the tracked hand pose
  // with weaponPoints() - the same grip pose that places the drawn model in the hand. Every frame
  // samples along the blade are swept from their last position to the new one and ray-tested
  // against the body mesh (actor.bladeSweep):
  //   * thrust along the blade axis with the tip  -> stab (a slit; the blade stays embedded as a seam)
  //   * drawing the edge across the body           -> slash (a seam along the swing)
  //   * hammer head crossing the body              -> hammer blow
  // While a stab is embedded the blade tip is fed to actor.knifeEmbedFollow(): drag it along the
  // seam to open the cut wider.
  _weaponStrike(k, h, dt) {
    const kind = h.weapon === 'knife' || h.weapon === 'hammer' ? h.weapon : null;
    if (!kind || !this.actor) { h.wpn = null; return false; }
    const side = k === 'L' ? 'L' : 'R';
    const cur = weaponPoints(kind, side, h.pos, h.quat);
    if (!cur) return false;
    const W = h.wpn;
    if (!W || W.kind !== kind) { h.wpn = { kind, prev: cur }; return false; }
    const prev = W.prev; h.wpn = { kind, prev: cur };
    const d = Math.max(dt, 1e-3);
    if (kind === 'knife') {
      // embedded seam: the tip follows the hand every frame (slow drag, deep push, pull out)
      if (this.actor.knifeEmbedActive && this.actor.knifeEmbedActive()) {
        this.actor.knifeEmbedFollow({ x: cur.tip.x, y: cur.tip.y, z: cur.tip.z }, dt);
        this.weaponStats.seamFollows++;
      }
      if (h.cool > 0) return false;
      const NS = 7, samples = [];
      for (let i = 0; i < NS; i++) {
        const t = i / (NS - 1);
        samples.push({
          t,
          p1: { x: prev.base.x + (prev.tip.x - prev.base.x) * t, y: prev.base.y + (prev.tip.y - prev.base.y) * t, z: prev.base.z + (prev.tip.z - prev.base.z) * t },
          p2: { x: cur.base.x + (cur.tip.x - cur.base.x) * t, y: cur.base.y + (cur.tip.y - cur.base.y) * t, z: cur.base.z + (cur.tip.z - cur.base.z) * t }
        });
      }
      let anyNear = false;
      for (const s of samples) { if (this.nearestBody(s.p2.x, s.p2.y, s.p2.z, 0.30)) { anyNear = true; break; } }
      if (!anyNear) return false;
      // contact: from the tip back to the heel, first sample whose sweep crosses the body surface
      let best = null;
      for (let i = NS - 1; i >= 0; i--) {
        const s = samples[i];
        const vel = { x: (s.p2.x - s.p1.x) / d, y: (s.p2.y - s.p1.y) / d, z: (s.p2.z - s.p1.z) / d };
        const sp = Math.hypot(vel.x, vel.y, vel.z);
        if (sp < 0.05) continue;
        const hit = this.actor.bladeSweep(s.p1, s.p2, 0.014);
        this.weaponStats.sweeps++;
        if (hit) { best = { s, vel, sp, hit }; break; }
      }
      if (!best) return false;
      const { s, vel, sp, hit } = best;
      const ax = cur.dir;
      const along = vel.x * ax.x + vel.y * ax.y + vel.z * ax.z;
      const latSp = Math.hypot(vel.x - ax.x * along, vel.y - ax.y * along, vel.z - ax.z * along);
      const speed = Math.min(9, Math.max(0.4, sp));
      const isStab = s.t >= 0.5 && along > 0.6 && along >= latSp * 1.1;
      const stabNow = () => {
        const o = { x: hit.point.x - ax.x * 0.05, y: hit.point.y - ax.y * 0.05, z: hit.point.z - ax.z * 0.05 };
        const pen = Math.max(0.02, Math.min(0.22, (cur.tip.x - hit.point.x) * ax.x + (cur.tip.y - hit.point.y) * ax.y + (cur.tip.z - hit.point.z) * ax.z));
        return this.actor.stabRay(o, ax, { reach: 0.12, bladeLength: KNIFE_BLADE.length, speed, handSide: k, penetration: pen });
      };
      let rec = null;
      if (isStab) rec = stabNow();
      if (!rec && sp >= 0.7) {
        const dv = new THREE.Vector3(vel.x / sp, vel.y / sp, vel.z / sp);
        rec = this.actor.slashRay(hit.point, dv, { reach: 0.5, speed, handSide: k });
      }
      if (!rec && along > 0.8) rec = stabNow();
      if (!rec) return false;
      this._weaponRecord(k, h, rec, speed, 'knife');
      return true;
    }
    // hammer: the head sphere swept along its path
    if (h.cool > 0) return false;
    const hp = cur.head, hq = prev.head;
    const vel = { x: (hp.x - hq.x) / d, y: (hp.y - hq.y) / d, z: (hp.z - hq.z) / d };
    const sp = Math.hypot(vel.x, vel.y, vel.z);
    if (sp < 1.2) return false;
    const nearH = this.nearestBody(hp.x, hp.y, hp.z, HAMMER_HEAD.radius + 0.16);
    if (!nearH) return false;
    const dir = { x: vel.x / sp, y: vel.y / sp, z: vel.z / sp };
    const speed = Math.min(9, sp);
    let hit = h ? this.actor.bladeSweep(hq, hp, HAMMER_HEAD.radius) : null;
    this.weaponStats.sweeps++;
    if (!hit) {
      const bp = nearH.body.rb.translation();
      const mh = this._meshHit(hp, dir, bp);
      if (mh) hit = { point: mh.point };
    }
    if (!hit) return false;
    const o = { x: hit.point.x - dir.x * 0.06, y: hit.point.y - dir.y * 0.06, z: hit.point.z - dir.z * 0.06 };
    let rec = this.actor.hammerRay(o, dir, { reach: 0.14, speed, handSide: k, handOrigin: hp });
    if (!rec) rec = this.actor.hammerRay({ x: hp.x - dir.x * 0.20, y: hp.y - dir.y * 0.20, z: hp.z - dir.z * 0.20 }, dir, { reach: 0.40, speed, handSide: k, handOrigin: hp });
    if (!rec) return false;
    this._weaponRecord(k, h, rec, speed, 'hammer');
    return true;
  }
  _weaponRecord(k, h, rec, speed, kind) {
    const jjW = rec.out && rec.out.appliedImpulse != null ? rec.out.appliedImpulse : (rec.out && rec.out.impulse) || 0;
    h.cool = kind === 'knife' ? 0.22 : 0.26;
    h.hold = 0.08;
    this.stats.hits++;
    this.weaponStats[kind === 'knife' ? 'knifeHits' : 'hammerHits']++;
    this.record = rec;
    const dir = rec.dir ? { x: rec.dir[0], y: rec.dir[1], z: rec.dir[2] } : { x: 0, y: 0, z: 0 };
    this._impactFeel(k, jjW, dir, speed, false, 0.5, 0.5, kind);
    this.say((rec.type === 'slash' ? 'SLASH ' : 'HIT ') + (rec.part || '') + ' (' + kind + ')');
    try { this.onStrike(rec, k); } catch (e) { /* UI must not break a hit */ }
  }

  _strikesAndPush(dt) {
    if (dt <= 0) return;
    for (const k of ['L', 'R']) {
      const h = this.h[k];
      if (!h.active) { h.wasP = null; continue; }
      // v24: a held weapon uses the model hitbox (blade segment / hammer head) in _weaponStrike;
      // bare fists use the hand-sample pipeline below.
      const wKind = h.weapon === 'knife' || h.weapon === 'hammer' ? h.weapon : null;
      if (wKind) { this._weaponStrike(k, h, dt); h.wasP = { x: h.pos.x, y: h.pos.y, z: h.pos.z }; continue; }
      if (h.weapon !== 'fist') { h.wasP = { x: h.pos.x, y: h.pos.y, z: h.pos.z }; continue; }
      const p = h.pos;
      const wasP = h.wasP ? { x: h.wasP.x, y: h.wasP.y, z: h.wasP.z } : null;
      const gripping = this.holdingHand(k);
      // the tool reaches past the knuckles: a wider contact sphere for a held weapon
      const touchR = wKind === 'hammer' ? FIST_R + 0.11 : (wKind === 'knife' ? FIST_R + 0.07 : FIST_R);
      // slow-hand push: a hand resting on him that keeps driving into him (bare hands only)
      const touching = (!gripping && !wKind) ? this.nearestBody(p.x, p.y, p.z, FIST_R + 0.03) : null;
      if (touching) h.touch += dt; else { h.touch = 0; h.pushOn = 0; }
      const handSpeed0 = Math.hypot(h.vel.x, h.vel.y, h.vel.z);
      if (touching && h.touch >= PUSH_DWELL && handSpeed0 < SLAP_SPEED) {
        this._pushStep(k, h, touching.body, dt);
        h.wasP = { x: p.x, y: p.y, z: p.z };
        continue;
      }
      if (h.cool > 0 || h.hold > 0 || gripping) {
        h.wasP = { x: p.x, y: p.y, z: p.z };
        continue;
      }
      // v21 hitboxes: bare hands test every hand sample point (palm, knuckles, fingers, thumb,
      // edges, wrist) with a forgiving radius; weapons do NOT need the hand centre near the
      // body at all (the blade / hammer rays decide) but also test the hand samples.
      const handPts = this._handSamples(h);
      const probeR = wKind ? touchR : FIST_R + 0.065;
      let found = this.nearestBody(p.x, p.y, p.z, touchR);
      let at = null;
      if (!found) {
        for (const smp of handPts) {
          const q = this.nearestBody(smp.x, smp.y, smp.z, probeR);
          if (q) { found = q; at = smp; break; }
        }
      }
      // swept knuckle / tool sphere: a fast hand covers 25 cm in a frame at any angle
      if (!found && wasP) {
        const s = this.sweptBody(wasP, p, touchR);
        if (s) { found = s; at = s.at; }
        if (!found) {
          for (const smp of handPts) {
            const from = { x: wasP.x + smp.x - p.x, y: wasP.y + smp.y - p.y, z: wasP.z + smp.z - p.z };
            const q = this.sweptBody(from, smp, probeR);
            if (q) { found = q; at = q.at; break; }
          }
        }
      }
      h.wasP = { x: p.x, y: p.y, z: p.z };
      const hv = h.vel;
      const handSpeed = Math.hypot(hv.x, hv.y, hv.z);
      const fistStep = wasP ? Math.hypot(p.x - wasP.x, p.y - wasP.y, p.z - wasP.z) : 0;
      if (!found && !wKind) continue;
      let tx, ty, tz, bp = null, b = null;
      if (found) {
        b = found.body;
        bp = b.rb.translation();
        tx = bp.x - p.x; ty = bp.y - p.y; tz = bp.z - p.z;
      } else {
        // weapon swing with no body contact at the hand: aim along the swing itself
        tx = hv.x; ty = hv.y; tz = hv.z;
        if (Math.hypot(tx, ty, tz) < 1e-3 && wasP && fistStep > 1e-6) { tx = p.x - wasP.x; ty = p.y - wasP.y; tz = p.z - wasP.z; }
      }
      const tl = Math.hypot(tx, ty, tz) || 1;
      tx /= tl; ty /= tl; tz /= tl;
      const closing = Math.max(0, hv.x * tx + hv.y * ty + hv.z * tz);
      const speed = handHitSpeed({ hv, closing, sweepSpeed: fistStep / Math.max(dt, 1e-3) });
      if (speed < 0.9) continue;
      let dir;
      if (handSpeed > 1e-3) dir = { x: hv.x / handSpeed, y: hv.y / handSpeed, z: hv.z / handSpeed };
      else if (fistStep > 1e-6 && wasP) {
        dir = { x: (p.x - wasP.x) / fistStep, y: (p.y - wasP.y) / fistStep, z: (p.z - wasP.z) / fistStep };
      } else continue;
      if (wKind) {
        // held weapon: the cell's own knife / hammer strike along the path the tool travels.
        // v21: try several origins on the hand / swing (knuckle point, contact point, hand
        // samples, a step ahead) with a longer reach so a blade or hammer head that crosses
        // the body ANYWHERE connects, even when the tracked wrist centre is far from the skin.
        if (speed < (wKind === 'knife' ? 1.6 : 1.9)) continue;
        const dv = new THREE.Vector3(dir.x, dir.y, dir.z);
        const cands = [];
        if (at) cands.push(at);
        cands.push(p);
        cands.push({ x: p.x + dv.x * 0.10, y: p.y + dv.y * 0.10, z: p.z + dv.z * 0.10 });
        if (wasP) cands.push({ x: (p.x + wasP.x) * 0.5, y: (p.y + wasP.y) * 0.5, z: (p.z + wasP.z) * 0.5 });
        for (const smp of handPts) cands.push(smp);
        let rec = null;
        const spd = Math.min(9, speed);
        for (const c of cands) {
          if (wKind === 'knife') {
            // a swing that crosses the skin at an angle is a SLASH; head-on stays a thrust stab
            rec = this.actor.slashRay(c, dv, { reach: 0.62, speed: spd, handSide: k });
            if (!rec) rec = this.actor.stabRay(new THREE.Vector3(c.x - dv.x * 0.28, c.y - dv.y * 0.28, c.z - dv.z * 0.28), dv, { reach: 1.0, bladeLength: 0.25, speed: spd, handSide: k });
          } else {
            rec = this.actor.hammerRay(new THREE.Vector3(c.x - dv.x * 0.26, c.y - dv.y * 0.26, c.z - dv.z * 0.26), dv, { reach: 0.82, speed: spd, handSide: k });
          }
          if (rec) break;
        }
        if (!rec) continue;
        const jjW = rec.out && rec.out.appliedImpulse != null ? rec.out.appliedImpulse : (rec.out && rec.out.impulse) || 0;
        h.cool = wKind === 'knife' ? 0.22 : 0.26;
        h.hold = 0.08;
        this.stats.hits++;
        this.record = rec;
        this._impactFeel(k, jjW, dir, speed, false, 0.5, 0.5);
        this.say((rec.type === 'slash' ? 'SLASH ' : 'HIT ') + (rec.part || '') + ' (' + wKind + ')');
        try { this.onStrike(rec, k); } catch (e) { /* UI must not break a hit */ }
        continue;
      }
      if (!found) continue;
      const guarded = /^(uarm|farm|hand)/.test(b.spec.id);
      // core twist and follow-through go into the blow; a fast hand adds a little
      const commit = punchCommit(h.hist);
      const twist = coreTwist({ head: this.head, fist: p, dir, yawRate: this.yawRate });
      let scale = Math.min(PUNCH_MAX, punchScale({ twist, commit })) *
        (1 + clamp((speed - 4.5) * 0.05, 0, 0.2));
      if (this.comboT > 0) scale *= 1 + Math.min(0.15, this.comboN * 0.05);
      const vEff = Math.min(12, speed * scale);
      const contact = at || p;
      const hit = this._meshHit(contact, dir, bp);
      if (!hit) continue;
      const rec = this.actor._punch(hit, { dir: { x: dir.x, y: dir.y, z: dir.z }, speed: vEff, side: k, gloved: false, quiet: false });
      if (!rec) continue;
      const jj = rec.out && rec.out.appliedImpulse != null ? rec.out.appliedImpulse : (rec.out && rec.out.impulse) || 0;
      h.cool = 0.13;
      h.hold = 0.07;
      this.comboN = this.comboT > 0 ? this.comboN + 1 : 1;
      this.comboT = 0.7;
      this.stats.hits++;
      this.record = rec;
      this._impactFeel(k, jj, dir, speed, !!guarded, twist, commit);
      this.say((guarded ? 'BLOCK ' : 'HIT ') + (rec.part || '') + '  ' + Math.round(jj) + ' N\u00b7s');
      try { this.onStrike(rec, k); } catch (e) { /* UI must not break a hit */ }
    }
  }

  // ---------------------------------------------------------------- frame hooks
  preUpdate(dt) {
    const d = clamp(+dt || 0, 0, 0.05);
    this.clock += d;
    this._readCamera();
    this._trackYaw(d);
    this._updateTorso();
    this._readHands(d);
    this._sampleTracked();
    this._stepHaptics(d);
    // v28: late grab - the closing hand still catches a part that comes into reach
    for (const k of ['L', 'R']) {
      const h = this.h[k];
      if (h.grabRetry > 0) {
        h.grabRetry = Math.max(0, h.grabRetry - d);
        if (!this.grip && h.active && Math.hypot(h.vel.x, h.vel.y, h.vel.z) < 1.6 && this.grabBodyBest(k)) this.grabBody(k);
      }
    }
    this._physicsFlags(d);
    if (this.grip) this._gripStep(d);
    else if (this.actor && this.actor.clothPullRelease) this.actor.clothPullRelease();
    this._stepFx(d);
  }
  postUpdate(dt) {
    const d = clamp(+dt || 0, 0, 0.05);
    this._strikesAndPush(d);
  }
  reset() {
    this.grip = null; this.lastGripPart = null;
    this.wasLifted = 0; this.lowFeetT = 0; this.slamCool = 0; this.tdCool = 0; this.judoCool = 0; this.tossCool = 0;
    this.downCalled = false;
    this.h = { L: makeHand(), R: makeHand() };
    this.trackBuf = { L: [], R: [] }; this.quatBuf = { L: [], R: [] };
    this.hapticQ.length = 0; this.comboN = 0; this.comboT = 0;
    this.fx = { off: { x: 0, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 }, prev: { x: 0, y: 0, z: 0 } };
    this.record = null; this.lastEvent = ''; this.lastEventT = 0;
    this.weaponStats = { knifeHits: 0, hammerHits: 0, sweeps: 0, seamFollows: 0 };
    this.stats = { hits: 0, pushes: 0, grabs: 0, slams: 0, takedowns: 0, throws: 0,
      pivots: 0, judo: 0, playerHits: 0, blocks: 0, strikes: 0 };
    const S = this.S;
    S.grabbed = false; S.grabLimb = false; S.held = false; S.lifted = false; S.pivotYaw = false;
    if (S.yanked) { S.yanked = false; S.yankDir = null; }
  }
  summary() {
    const g = this.grip;
    return {
      clock: +this.clock.toFixed(2),
      lastEvent: this.lastEvent,
      strength: this.strengthModifier,                   // v18: grip / slam / throw strength multiplier
      hitStop: +(this.actor && this.actor._hitStopT || 0).toFixed(3),
      grabRetry: { L: +(this.h.L.grabRetry || 0).toFixed(2), R: +(this.h.R.grabRetry || 0).toFixed(2) },
      stats: { ...this.stats },
      weaponStats: { ...this.weaponStats },
      grip: g ? { hand: g.hand, part: g.part, label: g.label, t: +g.t.toFixed(2),
        second: g.second ? { hand: g.second.hand, part: g.second.part, label: g.second.label } : null,
        pivot: g.pivot ? { name: g.pivot.name, t: +g.pivot.t.toFixed(2) } : null } : null,
      hands: {
        L: { active: this.h.L.active, weapon: this.h.L.weapon, pos: { ...this.h.L.pos }, speed: +Math.hypot(this.h.L.vel.x, this.h.L.vel.y, this.h.L.vel.z).toFixed(2), cool: +this.h.L.cool.toFixed(2), load: +this.h.L.load.toFixed(2) },
        R: { active: this.h.R.active, weapon: this.h.R.weapon, pos: { ...this.h.R.pos }, speed: +Math.hypot(this.h.R.vel.x, this.h.R.vel.y, this.h.R.vel.z).toFixed(2), cool: +this.h.R.cool.toFixed(2), load: +this.h.R.load.toFixed(2) }
      },
      flags: { grabbed: !!this.S.grabbed, held: !!this.S.held, lifted: !!this.S.lifted, yanked: !!this.S.yanked, pivotYaw: !!this.S.pivotYaw },
      feetSupport: +this.feetSupportFor().toFixed(2),
      fx: { off: { ...this.fx.off } },
      head: { ...this.head },
      torso: { y: +this.torso.center.y.toFixed(3), radius: this.torso.radius },
      lastRecord: this.record ? { type: this.record.type, part: this.record.part, regionName: this.record.regionName,
        speed: this.record.speed, impulse: this.record.out ? this.record.out.appliedImpulse : null } : null
    };
  }
}
