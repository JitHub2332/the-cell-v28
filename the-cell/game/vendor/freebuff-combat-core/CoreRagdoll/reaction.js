// =====================================================================================
// CoreRagdoll/reaction.js - the active-ragdoll orchestrator.
//
// Owns one 15-body ragdoll (ragdoll.js), one trauma model (HitDetection/body.js) and a
// 120 Hz fixed physics clock with a decoupled 30 Hz control loop. It is the clean
// external interface for hit, shove, knockdown and reset calls:
//
//   const rig = createHitReactionSystem(RAPIER, world, { floorY: () => 0 });
//   rig.applyHandHit({ handPose, handVel, handOmega, part: 'head', point, dir });
//   rig.applyHit({ part: 'chest', point, dir, impulse: 60, surface: 'knuckle' });
//   rig.applySurfaceImpact({ part: 'head', speedDrop: 4.2, surface: 'concrete' });
//   rig.update(frameDt);               // clamps dt, runs fixed steps + 30 Hz control
//   rig.reset({ x: 0, z: 0, yaw: 0 }); // deterministic neutral reset
//
// No renderer, no environment, no character mesh, no UI.
// =====================================================================================

import { createActiveRagdoll } from './ragdoll.js';
import {
  FIXED_DT, CONTROL_DT, CONTROL_HZ, MAX_DELTA_TIME, MAX_SUBSTEPS, FRACTURE,
  NEUTRAL_POSTURE_RAD
} from './constants.js';
import { createBodyModel, headZone } from '../HitDetection/body.js';
import {
  HARDNESS, headTraumaClass, surfaceImpact, limbKind, massHardnessG, rotationalLoad
} from '../HitDetection/trauma.js';
import { contactVelocity, punchImpulse, classifyFistContact, heldWeaponContact, FIST_MASS } from '../HitDetection/fist.js';

const V3 = (x = 0, y = 0, z = 0) => ({ x, y, z });
const norm = (v) => { const l = Math.hypot(v.x, v.y, v.z) || 1; return { x: v.x / l, y: v.y / l, z: v.z / l }; };
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

// quaternion helpers (plain {x,y,z,w}, no library dependency)
function qConj(q) { return { x: -q.x, y: -q.y, z: -q.z, w: q.w }; }
function rotVec(q, v) {
  const { x, y, z, w } = q;
  const tx = 2 * (y * v.z - z * v.y), ty = 2 * (z * v.x - x * v.z), tz = 2 * (x * v.y - y * v.x);
  return { x: v.x + w * tx + (y * tz - z * ty), y: v.y + w * ty + (z * tx - x * tz), z: v.z + w * tz + (x * ty - y * tx) };
}

export function createHitReactionSystem(RAPIER, world, opts = {}) {
  const floorY = typeof opts.floorY === 'function' ? opts.floorY : () => (opts.floorY || 0);
  const doll = createActiveRagdoll(RAPIER, world, Object.assign({
    ground: opts.ground === true,       // package creates NO floor unless explicitly asked
    rand: opts.rand, stature: opts.stature, massScale: opts.massScale
  }, opts.doll || {}));
  const body = createBodyModel(Object.assign({
    surface: opts.surface || 'concrete',
    boxing: false,
    lethal: opts.lethal === true,       // default: critical head trauma = long recoverable KO
    rand: opts.rand,
    mass: opts.mass || 76
  }, opts.body || {}));

  const gore = opts.gore || null;
  const audio = opts.audio || null;
  const listeners = new Map();
  const eventQueue = [];
  const fractures = new Map();          // joint -> fracture record
  const clock = {
    time: 0, frame: 0, acc: 0, ctrlAcc: 0, physicsSteps: 0, controlSteps: 0,
    FIXED_DT, CONTROL_DT, CONTROL_HZ
  };
  let state = 'idle';                   // idle | stagger | knocked_down | down | recovering
  let dead = false;

  function emit(type, data) {
    const ev = Object.assign({ type, t: +clock.time.toFixed(4) }, data || {});
    eventQueue.push(ev);
    if (eventQueue.length > 256) eventQueue.shift();
    const set = listeners.get(type);
    if (set) for (const fn of set) { try { fn(ev); } catch (e) { /* listeners must not break physics */ } }
    const all = listeners.get('*');
    if (all) for (const fn of all) { try { fn(ev); } catch (e) { /* ignore */ } }
    return ev;
  }

  function on(type, fn) {
    if (!listeners.has(type)) listeners.set(type, new Set());
    listeners.get(type).add(fn);
    return () => listeners.get(type).delete(fn);
  }
  function drainEvents() { return eventQueue.splice(0, eventQueue.length); }

  function partFrame(partId) {
    const b = doll.bodies.get(partId);
    if (!b) return null;
    return { p: b.rb.translation(), q: b.rb.rotation() };
  }
  function toLocal(partId, point) {
    const f = partFrame(partId);
    if (!f) return { x: 0, y: 0, z: 0 };
    return rotVec(qConj(f.q), { x: point.x - f.p.x, y: point.y - f.p.y, z: point.z - f.p.z });
  }

  // ------------------------------------------------------------------ fracture logic
  function fractureJoint(joint, { dir = null, sev = 1, impulse = 0, velocity = 0 } = {}) {
    if (!joint || fractures.has(joint)) return fractures.get(joint) || null;
    const limb = /^(el|wr|sh)/.test(joint) ? 'arm' : /^(kn|an|hip)/.test(joint) ? 'leg' : 'other';
    const rec = {
      joint, limb, sev: clamp(sev, 0.4, 1), dir: dir ? { ...dir } : null,
      impulse: +impulse.toFixed(1), velocity: +velocity.toFixed(2),
      // the broken joint keeps a permanent fracture angulation and its limb dangles
      angulationRad: FRACTURE.fractureAngulationRad,
      dangleCompliance: FRACTURE.dangleCompliance,
      bodies: (FRACTURE.jointToBodies[joint] || []).slice(),
      t: +clock.time.toFixed(3)
    };
    fractures.set(joint, rec);
    // free the joint's range and disable its limb drive (0.04x compliance dangle)
    doll.ctl.limit[joint] = Math.max(doll.ctl.limit[joint] || 0, FRACTURE.breakLimitGive);
    if (!doll.ctl.dangle) doll.ctl.dangle = {};
    for (const id of rec.bodies) {
      doll.ctl.free[id] = true;
      doll.ctl.dangle[id] = FRACTURE.dangleCompliance;
    }
    // body model records the broken joint (sprain < dislocated < broken)
    if (body && body.hurtJoint) {
      try { body.hurtJoint(joint, 'broken', rec.sev, dir, null); } catch (e) { /* best effort */ }
    }
    emit('fracture', rec);
    return rec;
  }

  function checkFracture(part, { impulse = 0, velocity = 0, torque = 0, dir = null } = {}) {
    const joint = FRACTURE.partToJoint[part];
    if (!joint || fractures.has(joint)) return null;
    const kind = limbKind(part);
    if (!kind) return null;
    const impT = kind === 'arm' ? FRACTURE.armImpulse : FRACTURE.legImpulse;
    const velT = kind === 'arm' ? FRACTURE.armVelocity : FRACTURE.legVelocity;
    const tqT = kind === 'arm' ? FRACTURE.armTorque : FRACTURE.legTorque;
    const byImpulse = impulse >= impT;
    const byVelocity = velocity >= velT;
    const byTorque = torque >= tqT;
    if (!byImpulse && !byVelocity && !byTorque) return null;
    const sev = clamp(Math.max(impulse / impT, velocity / velT, torque / tqT) - 0.6, 0.5, 1);
    return fractureJoint(joint, { dir, sev, impulse, velocity });
  }

  // ------------------------------------------------------------------ knockdown / stagger
  function knockdown(seconds, info = {}) {
    const sec = Math.max(0.6, seconds || 3.5);
    body.B.state = 'ko';
    body.B.koT = sec;
    body.B.downT = Math.max(body.B.downT || 0, sec + 2);
    doll.knockout(sec);
    state = 'knocked_down';
    emit('knockdown', { seconds: sec, cause: info.cause || 'ko', dir: info.dir || null });
    return sec;
  }

  function stagger(strength = 0.5, dir = null, info = {}) {
    if (doll.S.phase !== 'stance' || dead) return false;
    const s = clamp(strength, 0, 1.5);
    const d = dir ? norm(dir) : { x: 0, y: 0, z: -1 };
    doll.S.hitT = Math.max(doll.S.hitT, 0.18 + 0.22 * Math.min(1, s));
    doll.S.balance = Math.max(0, (doll.S.balance == null ? 1 : doll.S.balance) - 0.28 * s);
    const lx = Math.sin(doll.pose.yaw), lz = -Math.cos(doll.pose.yaw); // local backward is +Z
    const along = d.x * lx + d.z * lz;
    doll.S.stepTX = clamp(along * 0.22 * s, -0.3, 0.3);
    state = 'stagger';
    emit('stagger', { strength: +s.toFixed(2), dir: d, cause: info.cause || 'hit' });
    return true;
  }

  // ------------------------------------------------------------------ external grab / release
  // Hold a body part at a world-space target (hand / weapon / grab point). Pass a
  // throw velocity on release to turn the tracked hand speed into body momentum.
  function grab(part, target, info = {}) {
    if (!part || !target) return false;
    const ok = doll.grip(part, target, info);
    if (ok) emit('grab', { part, target: { x: target.x, y: target.y, z: target.z }, strength: info.strength != null ? info.strength : null });
    return ok;
  }
  function release(part, vel) {
    const sp = vel ? Math.hypot(vel.x || 0, vel.y || 0, vel.z || 0) : 0;
    const dir = sp > 1e-4 ? { x: vel.x / sp, y: vel.y / sp, z: vel.z / sp } : null;
    const n = doll.releaseGrip(part, vel);
    // TOSS REACTION (DOPAMINE throw): the release velocity is real throw momentum.
    // A hard throw turns him limp so he flies and tumbles with the throw, hits the
    // cushions and gets up from the floor. A medium throw only staggers him.
    if (n > 0 && !dead && sp >= 2.2) {
      if (sp >= 4.0) {
        if (doll.S.phase === 'stance' || doll.S.phase === 'falling') {
          const sec = clamp(0.9 + (sp - 4.0) * 0.32, 0.9, 2.6);
          knockdown(sec, { cause: 'throw', dir });
        }
      } else if (doll.S.phase === 'stance') {
        stagger(clamp((sp - 1.4) / 3.2, 0.2, 1.2), dir, { cause: 'throw' });
      }
    }
    if (n > 0) emit('release', { part: part || 'all', count: n, threw: sp > 0.35, speed: +sp.toFixed(2) });
    return n;
  }

  // ------------------------------------------------------------------ hit application
  function applyHit(hit = {}) {
    const part = hit.part || 'chest';
    const b = doll.bodies.get(part);
    if (!b) return null;
    const dir = norm(hit.dir || { x: 0, y: 0, z: 1 });
    const j = Math.max(0, hit.impulse || 0);
    if (j < 0.5 && !(hit.contactVelocity || hit.velocity)) return null;
    const p = b.rb.translation();
    const point = hit.point ? { x: hit.point.x, y: hit.point.y, z: hit.point.z }
      : { x: p.x, y: p.y, z: p.z };
    const surface = hit.surface || 'knuckle';
    const headFrame = partFrame('head');
    const headLocal = headFrame ? rotVec(qConj(headFrame.q), {
      x: point.x - headFrame.p.x, y: point.y - headFrame.p.y, z: point.z - headFrame.p.z
    }) : { x: 0, y: 0, z: -0.08 };
    const partLocal = toLocal(part, point);
    const chestFrame = partFrame('chest');
    const side = chestFrame ? (rotVec(qConj(chestFrame.q), {
      x: point.x - chestFrame.p.x, y: 0, z: point.z - chestFrame.p.z
    }).x > 0 ? 1 : -1) : 1;

    const preConc = body.B.conc;
    const e = body.hit(part, j, point, headLocal, surface, { dir, local: partLocal, side });
    if (!e) return null;

    // velocity for fracture logic: contactVelocity (m/s) or speed at the contact (N*s -> m/s)
    let cvel = 0;
    if (typeof hit.contactVelocity === 'number') cvel = hit.contactVelocity;
    else if (hit.velocity != null) cvel = typeof hit.velocity === 'number' ? hit.velocity : Math.hypot(hit.velocity.x, hit.velocity.y, hit.velocity.z);
    else if (hit.handVel) {
      const rOff = hit.handOrigin ? { x: point.x - hit.handOrigin.x, y: point.y - hit.handOrigin.y, z: point.z - hit.handOrigin.z } : { x: 0, y: 0, z: 0 };
      const cv = contactVelocity(hit.handVel, hit.handOmega || V3(), rOff);
      cvel = Math.hypot(cv.x, cv.y, cv.z);
    } else if (hit.speed != null) cvel = hit.speed;
    else if (j > 0) cvel = j / FIST_MASS;        // equivalent bare-fist speed

    // extra trauma classification (recoverable KO vs critical head trauma)
    let traumaClass = null;
    if (part === 'head') {
      const hard = hit.hardness != null ? hit.hardness : (HARDNESS[surface] ?? 1);
      const zone = headZone(headLocal);
      const g = e.g != null ? e.g : massHardnessG({ j, targetMass: 5, surface, hardness: hard }).g;
      // classify against the pre-hit concussion so the recoverable/critical split is
      // about this impact, not the state it just produced
      traumaClass = headTraumaClass({
        g, omega: e.omega != null ? e.omega : rotationalLoad(j, true), hardness: hard,
        boxing: !!body.B.boxing, conc: preConc, wear: body.B.wear, lethal: opts.lethal === true
      });
      e.traumaClass = traumaClass;
    }

    const jj = doll.hitAt(part, dir, j, point, { conc: body.B.conc });
    // DOPAMINE crisp hit: a short hit-stop holds the struck body for a few frames and
    // gives the stored motion back when the hold ends (0.035 s light, 0.09 s heavy).
    if (typeof doll.freeze === 'function' && jj >= 6) {
      try { doll.freeze(0.035 + (j >= 42 ? 0.055 : 0)); } catch (e) { /* hit-stop is optional */ }
    }

    let fracture = null;
    if (part !== 'head') {
      fracture = checkFracture(part, { impulse: j, velocity: cvel, torque: hit.torque || 0, dir });
    }

    if (e.death) {
      dead = true;
      doll.kill();
      state = 'knocked_down';
      emit('death', { cause: e.cause || ('head on ' + surface), part, g: e.g || 0 });
    } else if (e.ko) {
      if (doll.S.phase === 'stance' || doll.S.phase === 'falling') {
        doll.knockout(body.B.koT);
        state = 'knocked_down';
      }
    } else if (!fracture && doll.S.phase === 'stance' && (doll.S.hitT > 0.2 || doll.S.balance < 0.65)) {
      state = 'stagger';
    }

    const out = {
      part, impulse: j, appliedImpulse: +jj.toFixed(1), dir, point, surface,
      contactVelocity: +cvel.toFixed(2), zone: e.zone || null,
      handSide: hit.handSide || null,
      ko: !!e.ko, death: !!e.death, fracture,
      traumaClass, g: e.g || 0, omega: e.omega || 0,
      coords: { partLocal, headLocal }
    };
    emit('hit', Object.assign({ bodyEvent: e }, out));
    if (gore && gore.onHit) { try { gore.onHit(out, e, body.B); } catch (err) { /* gore never breaks physics */ } }
    if (audio && audio.playImpact) { try { audio.playImpact(out, e); } catch (err) { /* ignore */ } }
    return out;
  }

  // Fist / held-weapon entry point: computes contact velocity from the hand pose
  // and builds the impulse with the compound fist envelope rules.
  function applyHandHit(hit = {}) {
    const hand = hit.handPose || hit.hand;
    if (!hand || !hand.p) return null;
    const origin = hand.p, quat = hand.q || { x: 0, y: 0, z: 0, w: 1 };
    const part = hit.part || 'head';
    const b = doll.bodies.get(part);
    if (!b) return null;
    const bp = b.rb.translation();
    const point = hit.point ? { x: hit.point.x, y: hit.point.y, z: hit.point.z }
      : { x: bp.x, y: bp.y, z: bp.z };
    const rOffset = { x: point.x - origin.x, y: point.y - origin.y, z: point.z - origin.z };
    const vc = contactVelocity(hit.handVel || V3(), hit.handOmega || V3(), rOffset);
    const speed = Math.hypot(vc.x, vc.y, vc.z);
    const dir = hit.dir ? norm(hit.dir) : (speed > 1e-4 ? { x: vc.x / speed, y: vc.y / speed, z: vc.z / speed } : { x: 0, y: 0, z: 1 });
    // palm normal: the hand's local -Y axis rotated to world space
    const palmNormal = rotVec(quat, { x: 0, y: -1, z: 0 });
    const closed = hit.closed !== false;
    const surface = hit.surface || classifyFistContact({ closed, dir, palmNormal });
    let impulse = hit.impulse;
    if (impulse == null) {
      if (hit.weapon) {
        const wv = heldWeaponContact({ handVel: hit.handVel, handOmega: hit.handOmega, rOffset,
          weaponLinVel: hit.weapon.linVel || null, weaponAngVel: hit.weapon.angVel || null, rWeapon: hit.weapon.r || null });
        const wsp = Math.hypot(wv.x, wv.y, wv.z);
        impulse = punchImpulse({ speed: wsp, scale: hit.scale || 1, weapon: hit.weapon });
      } else {
        impulse = punchImpulse({ speed, gloved: !!hit.gloved, open: !closed, scale: hit.scale || 1, cap: hit.cap || 95 });
      }
    }
    // hand rebound (caller can read this to kick the tracked hand back)
    const rebound = speed > 0.9 ? { x: -dir.x * speed * 0.12, y: -dir.y * speed * 0.12 + 0.12, z: -dir.z * speed * 0.12 } : V3();
    const out = applyHit(Object.assign({}, hit, {
      part, point, dir, surface, impulse,
      handVel: hit.handVel, handOmega: hit.handOmega, handOrigin: origin,
      contactVelocity: speed
    }));
    return out ? Object.assign(out, { rebound, speed: +speed.toFixed(2) }) : null;
  }

  // Hard scenery / floor impact on the head or body.
  function applySurfaceImpact(info = {}) {
    const part = info.part || 'chest';
    const b = doll.bodies.get(part);
    if (!b) return null;
    const p = b.rb.translation();
    const point = info.point ? { ...info.point } : { x: p.x, y: p.y, z: p.z };
    const dir = norm(info.dir || { x: 0, y: 1, z: 0 });
    const surf = surfaceImpact({
      part, speedDrop: info.speedDrop || 0, surface: info.surface || 'concrete',
      edge: !!info.edge, hardness: info.hardness, boxing: !!body.B.boxing,
      conc: body.B.conc, wear: body.B.wear, lethal: opts.lethal === true
    });
    if (!surf) return null;
    const out = applyHit({
      part, point, dir, impulse: surf.j, surface: info.edge ? 'edge' : (info.surface || 'concrete'),
      hardness: info.hardness, contactVelocity: info.contactVelocity
    });
    if (out) {
      out.surfaceClass = surf;
      emit('surface-impact', { part, surface: surf.surface, edge: !!info.edge, g: surf.g, class: surf });
    }
    return out;
  }

  // Sustained push. Call each fixed step or let reaction.js repeat it for `duration`.
  function shove(info = {}) {
    const part = info.part || 'chest';
    const dir = norm(info.dir || { x: 0, y: 0, z: 1 });
    const forceN = info.forceN != null ? info.forceN : 300;
    const dt = info.dt || FIXED_DT;
    const J = doll.shove(part, dir, forceN, dt, info.point || undefined);
    if (J > 0 && state === 'idle' && doll.S.phase === 'stance' && (doll.S.shoveJ || 0) > 25) {
      state = 'stagger';
      emit('stagger', { strength: +clamp((doll.S.shoveJ || 0) / 90, 0, 1.5).toFixed(2), dir, cause: 'shove' });
    }
    return J;
  }

  // ------------------------------------------------------------------ control tick (30 Hz)
  function emitBodyEvent(e) {
    if (!e || e.t === 'hit') return;
    emit(e.t, e);
    if (e.t === 'death' && !dead) { dead = true; doll.kill(); state = 'knocked_down'; }
  }

  function controlTick(dt) {
    const pev = body.update(dt);
    if (pev) for (const e of pev) emitBodyEvent(e);
    const ph = doll.S.phase;
    if (state === 'stagger' && ph === 'stance' && doll.S.hitT <= 0) {
      state = 'idle';
      emit('ready', { reason: 'stagger-end' });
    }
    if (state === 'knocked_down' && ph === 'limp' && (doll.S.downT || 0) > 0) {
      state = 'down';
      emit('down', { seconds: +(doll.S.downT || 0).toFixed(2) });
    }
    if ((state === 'knocked_down' || state === 'down') && ph === 'recover') {
      state = 'recovering';
      emit('recover-start', {});
    }
    if ((state === 'recovering' || state === 'knocked_down' || state === 'down') && ph === 'stance') {
      if (dead) { emit('ready', { reason: 'dead' }); return; }
      state = 'idle';
      emit('ready', { reason: 'recovered' });
    }
    // the host's gore/audio hooks read the bleed sites from the body model
  }

  // ------------------------------------------------------------------ fixed-step update
  function update(dtRaw) {
    const dt = clamp(typeof dtRaw === 'number' && isFinite(dtRaw) ? dtRaw : 0, 0, MAX_DELTA_TIME);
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
        try { controlTick(CONTROL_DT); } catch (e) { /* keep the physics clock alive */ }
      }
      doll.step(FIXED_DT);
    }
    if (clock.acc > FIXED_DT * MAX_SUBSTEPS) clock.acc = 0;   // a huge dt never builds a debt
    if (gore && gore.update) { try { gore.update(dt); } catch (e) { /* ignore */ } }
    if (audio && audio.update) { try { audio.update(dt); } catch (e) { /* ignore */ } }
    return { steps, control: ctrl, time: +clock.time.toFixed(4), phase: doll.S.phase, state };
  }

  // ------------------------------------------------------------------ deterministic reset
  // 1. zero linear + angular velocity on all 15 bodies
  // 2. reset the skeleton to NEUTRAL_POSTURE_RAD (before the PD drives re-enable; the
  //    short settle window keeps the muscles quiet until the pose is in place)
  // 3. clear trauma, fractures, blood/gore and audio state
  function reset(info = {}) {
    const x = info.x || 0, z = info.z || 0, yaw = info.yaw || 0;
    const fy = info.floorY != null ? info.floorY : floorY();
    for (const b of doll.list) {
      b.rb.setLinvel(V3(), true);
      b.rb.setAngvel(V3(), true);
    }
    doll.reset();
    // deterministic neutral posture, zero velocities again after setPose
    doll.ctl.guard = info.guard != null ? info.guard : (opts.startGuard != null ? opts.startGuard : 0);
    doll.neutralPose(x, z, yaw, fy);
    doll.S.settle = info.settle != null ? info.settle : (opts.settle != null ? opts.settle : 0.28);
    // re-enable PD drives after reset: no broken limits, no disabled limbs, no hand targets
    for (const k in doll.ctl.motor) delete doll.ctl.motor[k];
    for (const k in doll.ctl.limit) delete doll.ctl.limit[k];
    for (const k in doll.ctl.free) delete doll.ctl.free[k];
    doll.ctl.dangle = null;
    body.reset();
    fractures.clear();
    dead = false;
    state = 'idle';
    clock.time = 0; clock.frame = 0; clock.acc = 0; clock.ctrlAcc = 0;
    clock.physicsSteps = 0; clock.controlSteps = 0;
    eventQueue.length = 0;
    if (gore && gore.reset) { try { gore.reset(); } catch (e) { /* ignore */ } }
    if (audio && audio.reset) { try { audio.reset(); } catch (e) { /* ignore */ } }
    return snapshot();
  }

  function snapshot() {
    return {
      state, dead, phase: doll.S.phase,
      body: body.state(),
      fractures: Array.from(fractures.values()).map((f) => ({ joint: f.joint, limb: f.limb, angulationRad: f.angulationRad })),
      clock: { time: +clock.time.toFixed(3), physicsSteps: clock.physicsSteps, controlSteps: clock.controlSteps },
      neutralPosture: NEUTRAL_POSTURE_RAD,
      grips: doll.gripState(),
      doll: doll.state()
    };
  }

  return {
    doll, body, clock, world,
    get state() { return state; },
    get dead() { return dead; },
    get fractures() { return fractures; },
    applyHit, applyHandHit, applySurfaceImpact, shove, stagger, knockdown,
    grab, release, fractureJoint, checkFracture, update, reset, snapshot, on, drainEvents
  };
}
