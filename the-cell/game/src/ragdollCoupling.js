// ragdollCoupling.js — Bone Mapping & Ragdoll Coupling for THE CELL.
//
// Wires the humanoid rig's 15 bones (torso: pelvis + chest; upper body: head + arms;
// limbs: legs) into the combat core's active physics drives and keeps the visual pose
// clean across the animated <-> ragdoll transition:
//
//   ANIMATED  (weight 0)  : bones = rest pose + procedural idle (head look, arm sway). The torso
//                            stays in the clean rest stance so surface labels and hit points
//                            match the anatomy map used by the trauma rules.
//   BLEND     (0..1)      : after an impact the rig reacts; the visual pose eases from the
//                           animated pose to the physics pose over BLEND_IN_S (hit) or
//                           BLEND_KNOCK_S (knock-down), never jumping in one frame
//   RAGDOLL   (weight 1)  : bones = physics (binding.sync), the ragdoll owns the body
//   RECOVER               : physics recovery is velocity-clamped: every body's linear
//                           speed <= RECOVER_LIN_MAX and spin <= RECOVER_ANG_MAX, so the
//                           get-up cannot snap or fling; when the rig is back in stance the
//                           visual blends back to the animated pose over BLEND_OUT_S with
//                           per-bone angular speed <= BONE_ANG_MAX and pelvis speed
//                           <= RECOVER_LIN_MAX (velocity-clamped recovery, visual + physics)
//
// Joint limits: every articulated joint exposes the core JOINT_LIMITS entry (swing cone /
// twist for spherical joints, fold range for elbows and knees); a live check counts any
// joint whose swing angle is over its limit (soft tolerance 0.25 rad).
//
// Sources:
//  - Vulkan Documentation Project, "The Ragdoll Handoff": ANIMATED -> BLENDED -> RAGDOLL
//    states, capture the character velocity at the handoff, blend over a few frames.
//    https://docs.vulkan.org/tutorial/latest/Advanced_glTF/Physics_Integration/04_ragdoll_handoff.html
//  - Player Motion, "Animation to Ragdoll Blending Steps": copy the animated velocities
//    at the switch, blend physics weight up over 0.1-0.3 s, snapshot the ragdoll pose and
//    blend back into the get-up.
//    https://playermotion.games/answers/ragdoll-blend-after-animation
//  - Terry L, "Ragdoll Physics in Three.js with Rapier: Joints and Impulses" (kinematic
//    lower body, dynamic upper body, hold 0.12 s after the hit then ramp the correction up
//    over 0.45 s).
//    https://terryl.in/en/blog/three-js-ragdoll
//  - MasterAllArts, "Physics-Driven Animation — Active Ragdolls" (ANIM / RAGDOLL / BLENDING
//    states, lerp from ragdoll pose to target anim pose).
//    https://masterallarts.com/learn/threejs-from-zero/s3-06-physics-driven-animation
//  - hashhackers, "Ragdoll Physics in Games: Constraints, Joints, and Blending" (~0.3 s
//    blend, joint limits).
//    https://blog.hashhackers.com/blog/ragdoll-physics-games
//  - Godot Engine docs, "Ragdoll system" (ConeJoint / HingeJoint / 6DOFJoint limits).
//    https://docs.godotengine.org/en/stable/tutorials/physics/ragdoll_system.html
//  - rmguney, "active-ragdolls": per-body-group stiffness, acceleration-based drives.
//    https://github.com/rmguney/active-ragdolls

import * as THREE from 'three';
import * as core from '../vendor/freebuff-combat-core/index.js';

export const BLEND_IN_S = 0.24;          // animated -> ragdoll after a hit / stagger
export const BLEND_KNOCK_S = 0.10;       // animated -> ragdoll on a knock-down
export const BLEND_OUT_S = 0.40;         // ragdoll -> animated once the rig is back in stance
export const RECOVER_LIN_MAX = 1.6;      // m/s   physics + visual speed clamp while recovering
export const RECOVER_ANG_MAX = 5.0;      // rad/s physics spin clamp while recovering
export const BONE_ANG_MAX = 6.0;         // rad/s visual bone clamp while blending
export const HIT_IMPULSE_MIN = 2.0;      // N*s: hits below this stay in the animated pose
export const LIMIT_TOLERANCE_RAD = 0.25; // soft tolerance for the live joint-limit check

// 15 physics bodies -> bone slots, joint, region group. Order is parent-first.
export const COUPLING_BODIES = [
  { id: 'pelvis', parent: null, joint: null, group: 'torso' },
  { id: 'chest', parent: 'pelvis', joint: 'spine', group: 'torso' },
  { id: 'head', parent: 'chest', joint: 'neck', group: 'upper-body' },
  { id: 'uarmL', parent: 'chest', joint: 'shL', group: 'upper-body' },
  { id: 'farmL', parent: 'uarmL', joint: 'elL', group: 'upper-body' },
  { id: 'handL', parent: 'farmL', joint: 'wrL', group: 'upper-body' },
  { id: 'uarmR', parent: 'chest', joint: 'shR', group: 'upper-body' },
  { id: 'farmR', parent: 'uarmR', joint: 'elR', group: 'upper-body' },
  { id: 'handR', parent: 'farmR', joint: 'wrR', group: 'upper-body' },
  { id: 'thighL', parent: 'pelvis', joint: 'hipL', group: 'limb' },
  { id: 'shinL', parent: 'thighL', joint: 'knL', group: 'limb' },
  { id: 'footL', parent: 'shinL', joint: 'anL', group: 'limb' },
  { id: 'thighR', parent: 'pelvis', joint: 'hipR', group: 'limb' },
  { id: 'shinR', parent: 'thighR', joint: 'knR', group: 'limb' },
  { id: 'footR', parent: 'shinR', joint: 'anR', group: 'limb' }
];

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const round = (v, d = 3) => +(Math.round(v * 10 ** d) / 10 ** d);
const smooth = (t) => { const x = clamp(t, 0, 1); return x * x * (3 - 2 * x); };
const TMP_E = new THREE.Euler();
const TMP_Q = new THREE.Quaternion();

// max allowed swing angle of a joint limit, radians
export function limitAngleRad(lim) {
  if (!lim) return Infinity;
  if (lim.type === 'hinge') return Math.max(Math.abs(lim.min), Math.abs(lim.max));
  if (lim.swing) return Math.max(lim.swing[0], lim.swing[1], lim.swing[2]);
  return Infinity;
}

export function limitLabel(lim) {
  if (!lim) return 'root (no joint)';
  if (lim.type === 'hinge') return `hinge [${lim.min}, ${lim.max}] rad`;
  if (lim.type === 'ankle') return `ankle pitch [${lim.pitch[0]}, ${lim.pitch[1]}] roll ${lim.roll} yaw ${lim.yaw}`;
  if (lim.type === 'swing-twist') return `swing [${lim.swing.join(', ')}] twist ${lim.twist}`;
  return lim.type;
}

export class RagdollCoupling {
  constructor(actor) {
    this.actor = actor;
    this.rig = actor.rig;
    this.doll = actor.rig.doll;
    this.binding = actor.binding;
    this.root = actor.root;
    this.brainDriven = false;         // true when a DOPAMINE brain drives the body: physics pose only
    this.missing = [];
    this.bones = {};
    this.order = COUPLING_BODIES.map((s) => s.id);
    for (const spec of COUPLING_BODIES) {
      const bone = this.binding.bones[spec.id];
      if (!bone) this.missing.push(spec.id);
      const lim = spec.joint ? core.JOINT_LIMITS[spec.joint] : null;
      const gain = core.PD_GAINS[spec.id] || null;
      this.bones[spec.id] = {
        id: spec.id, parent: spec.parent, joint: spec.joint, group: spec.group,
        bone: bone || null, boneName: bone ? bone.name : null,
        limit: lim, limitLabel: limitLabel(lim), limitRad: limitAngleRad(lim),
        gain: gain ? { kp: gain.kp, kd: gain.kd, tmax: gain.tmax } : null,
        torqueRatio: spec.joint ? (core.PD_TORQUE_RATIOS[spec.joint] ?? null) : null
      };
    }
    // rest (animated) local pose, captured after the neutral reset + binding.sync
    this.rest = {};
    this.animW = {};
    this.prev = {};
    for (const id of this.order) {
      const b = this.bones[id];
      if (!b.bone) continue;
      this.rest[id] = { p: b.bone.position.clone(), q: b.bone.quaternion.clone() };
      this.animW[id] = { p: new THREE.Vector3(), q: new THREE.Quaternion() };
    }
    // rest joint relation (parent -> child world rotation delta) for the limit check
    this.restRel = {};
    for (const id of this.order) {
      const spec = this.bones[id];
      if (!spec.joint) continue;
      const c = this.binding.bodyWorld(id), p = spec.parent ? this.binding.bodyWorld(spec.parent) : null;
      const qc = new THREE.Quaternion(c.quaternion.x, c.quaternion.y, c.quaternion.z, c.quaternion.w);
      if (p) { const qp = new THREE.Quaternion(p.quaternion.x, p.quaternion.y, p.quaternion.z, p.quaternion.w).invert(); qc.premultiply(qp); }
      this.restRel[spec.joint] = qc.clone();
    }
    this._bindEvents();
    this._resetState();
  }

  _bindEvents() {
    // an impact on the rig starts the animated -> ragdoll blend
    this.rig.on('hit', (e) => {
      const imp = +(e && e.impulse) || 0;
      const cv = +(e && e.contactVelocity) || 0;
      if (imp < HIT_IMPULSE_MIN && cv < 1.5) return;
      this.stats.hits++;
      this.lastImpact = { t: round(this.t, 2), part: e.part || null, impulseNs: round(imp, 1), contactVelocity: cv, ko: !!e.ko };
      this._pulse = 1;
    });
    this.rig.on('knockdown', (e) => { this.stats.knockdowns++; this._pulse = 1; this.lastKnockdownT = this.t; });
    this.rig.on('recover-start', () => { this.stats.recoveries++; });
  }

  _resetState() {
    this.t = 0;
    this.w = 0;
    this.mode = 'animated';
    this.prev = {};
    this._pulse = 0;
    this.lastImpact = null;
    this.lastKnockdownT = -9;
    this.stats = { hits: 0, knockdowns: 0, recoveries: 0, transitions: [], clampedBodies: 0, clampedFrames: 0, maxClampLinSeen: 0, maxClampAngSeen: 0, limitViolationsSeen: 0 };
    this.overLimit = [];
  }

  reset() {
    // actor.reset() has already synced the neutral pose into the bones
    for (const id of this.order) {
      const b = this.bones[id];
      if (!b.bone) continue;
      this.rest[id] = { p: b.bone.position.clone(), q: b.bone.quaternion.clone() };
    }
    this._resetState();
    this._writeAnimated(0);
  }

  // ---------------------------------------------------------------- animated pose (idle)
  // Small procedural motion around the rest pose: slow head look, arm sway, tiny leg weight
  // shift. Torso (pelvis, chest) stays at rest: a moving chest surface changes which skin
  // triangle a ray hits (e.g. pectoral fascia vs pectoralis major), and the trauma labels
  // must stay stable. Local-space Euler offsets in radians.
  _animatedDelta(id, t) {
    const s = (hz, ph = 0) => Math.sin(2 * Math.PI * hz * t + ph);
    let rx = 0, ry = 0, rz = 0;
    switch (id) {
      case 'head': ry = 0.045 * s(0.13, 0.6); rx = 0.018 * s(0.19, 0.2); break;
      case 'uarmL': rx = 0.030 * s(0.15); rz = 0.022 * s(0.15, 1.4); break;
      case 'uarmR': rx = 0.030 * s(0.15, 0.3); rz = -0.022 * s(0.15, 1.7); break;
      case 'farmL': rx = 0.022 * s(0.15, 0.5); break;
      case 'farmR': rx = 0.022 * s(0.15, 0.8); break;
      case 'thighL': rx = 0.006 * s(0.11, 0.2); break;
      case 'thighR': rx = 0.006 * s(0.11, Math.PI + 0.2); break;
      default: break;
    }
    return TMP_E.set(rx, ry, rz);
  }

  _writeAnimated(t) {
    for (const id of this.order) {
      const b = this.bones[id];
      if (!b.bone) continue;
      const r = this.rest[id];
      b.bone.position.copy(r.p);
      TMP_Q.setFromEuler(this._animatedDelta(id, t));
      b.bone.quaternion.copy(r.q).multiply(TMP_Q);
    }
    if (this.root) this.root.updateMatrixWorld(true);
  }

  // ---------------------------------------------------------------- joint limit check
  checkJointLimits() {
    const over = [];
    for (const id of this.order) {
      const spec = this.bones[id];
      if (!spec.joint) continue;
      const c = this.binding.bodyWorld(id), p = spec.parent ? this.binding.bodyWorld(spec.parent) : null;
      const qc = new THREE.Quaternion(c.quaternion.x, c.quaternion.y, c.quaternion.z, c.quaternion.w);
      if (p) { const qp = new THREE.Quaternion(p.quaternion.x, p.quaternion.y, p.quaternion.z, p.quaternion.w).invert(); qc.premultiply(qp); }
      const dq = this.restRel[spec.joint].clone().invert().multiply(qc);
      const ang = 2 * Math.acos(clamp(Math.abs(dq.w), 0, 1));
      const lim = spec.limitRad;
      if (ang > lim + LIMIT_TOLERANCE_RAD) over.push({ joint: spec.joint, bone: id, angle: round(ang, 2), limit: round(lim, 2) });
    }
    this.overLimit = over;
    if (over.length) this.stats.limitViolationsSeen++;
    return over;
  }

  // ---------------------------------------------------------------- per-frame update
  // Call right after actor.update(dt) (binding.sync has written the physics pose).
  update(dt) {
    const d = Math.max(0, +dt || 0);
    this.t += d;
    const S = this.doll.S || {};
    const rigState = this.rig.state;
    // Velocity clamp belongs to the get-up phase ONLY. A knocked-down, falling or limp
    // body keeps its own momentum, so a hard throw or a slam carries him across the
    // cell until a cushion or the floor stops him. Clamping these phases killed every
    // throw in one frame (a 6.8 m/s toss became 1.2 m/s at the first step).
    const recovering = S.phase === 'recover' || rigState === 'recovering';
    const ragdollNow = recovering || S.phase === 'falling' || S.phase === 'limp' ||
      rigState === 'knocked_down' || rigState === 'down';

    // 1) velocity-clamped recovery: cap every physics body while the rig gets up
    if (recovering) this._clampBodies(d);

    // 1b) brain-driven body (DOPAMINE): the physics pose is ALWAYS the visible pose, so
    // the animated rest pose never overrides walking, bracing, flinching or punching.
    if (this.brainDriven) {
      this.w = 1;
      if (this.mode !== 'ragdoll') {
        if (this.stats.transitions.length < 64) this.stats.transitions.push({ t: round(this.t, 2), from: this.mode, to: 'ragdoll', weight: 1 });
        this.mode = 'ragdoll';
      }
      this.prev = {};
      this.checkJointLimits();
      return;
    }

    // 2) target weight: 1 = physics pose, 0 = animated pose
    let target = 0, rate = 1 / BLEND_OUT_S;
    if (ragdollNow) {
      target = 1;
      rate = (S.phase === 'falling' || S.phase === 'limp' || this.t - this.lastKnockdownT < BLEND_KNOCK_S) ? 1 / BLEND_KNOCK_S : 1 / BLEND_IN_S;
    } else if (rigState === 'stagger' || (S.hitT || 0) > 0 || this._pulse > 0.05) {
      target = 1; rate = 1 / BLEND_IN_S;
    }
    if (this._pulse > 0) this._pulse = Math.max(0, this._pulse - d / BLEND_IN_S);
    const step = rate * d;
    if (this.w < target) this.w = Math.min(target, this.w + step);
    else if (this.w > target) this.w = Math.max(target, this.w - step);

    // 3) limits are read from the physics bodies (what the drives actually did)
    this.checkJointLimits();

    // 4) visual pose
    let mode;
    if (this.w <= 1e-4) {
      mode = 'animated';
      this._writeAnimated(this.t);
      this.prev = {};
    } else if (this.w >= 1 - 1e-4) {
      mode = 'ragdoll';
      this.prev = {};
      // binding.sync already wrote the physics pose into the bones
    } else {
      mode = ragdollNow ? 'ragdoll-blend' : 'blend';
      this._blendVisual(d, smooth(this.w));
    }
    if (mode !== this.mode) {
      const tr = { t: round(this.t, 2), from: this.mode, to: mode, weight: round(this.w, 2) };
      this.mode = mode;
      this.stats.transitions.push(tr);
      if (this.stats.transitions.length > 40) this.stats.transitions.shift();
    }
  }

  _clampBodies(dt) {
    let clamped = 0;
    for (const id of this.order) {
      const b = this.doll.bodies.get(id);
      if (!b || !b.rb) continue;
      const lv = b.rb.linvel();
      const ls = Math.hypot(lv.x, lv.y, lv.z);
      if (ls > RECOVER_LIN_MAX) {
        const k = RECOVER_LIN_MAX / ls;
        b.rb.setLinvel({ x: lv.x * k, y: lv.y * k, z: lv.z * k }, true);
        clamped++;
        if (ls > this.stats.maxClampLinSeen) this.stats.maxClampLinSeen = round(ls, 2);
      }
      const av = b.rb.angvel();
      const as = Math.hypot(av.x, av.y, av.z);
      if (as > RECOVER_ANG_MAX) {
        const k = RECOVER_ANG_MAX / as;
        b.rb.setAngvel({ x: av.x * k, y: av.y * k, z: av.z * k }, true);
        clamped++;
        if (as > this.stats.maxClampAngSeen) this.stats.maxClampAngSeen = round(as, 2);
      }
    }
    if (clamped) { this.stats.clampedBodies += clamped; this.stats.clampedFrames++; }
  }

  // Visual blend: slerp(animated pose, physics pose, w) per bone, with a speed clamp so
  // the visual pose can never jump (bone spin <= BONE_ANG_MAX, bone travel <= RECOVER_LIN_MAX).
  _blendVisual(dt, w) {
    // a) animated target world pose
    this._writeAnimated(this.t);
    for (const id of this.order) {
      const b = this.bones[id];
      if (!b.bone) continue;
      b.bone.getWorldPosition(this.animW[id].p);
      b.bone.getWorldQuaternion(this.animW[id].q);
    }
    // b) physics pose
    const phys = this.binding.syncRaw();
    // c) desired world = lerp(anim, phys, w), clamped against the previous visual pose
    const vis = {};
    const maxAng = BONE_ANG_MAX * dt, maxLin = RECOVER_LIN_MAX * dt;
    for (const id of this.order) {
      const b = this.bones[id];
      if (!b.bone) continue;
      const a = this.animW[id], p = phys[id];
      const q = a.q.clone().slerp(new THREE.Quaternion(p.quaternion.x, p.quaternion.y, p.quaternion.z, p.quaternion.w), w);
      const pos = a.p.clone().lerp(new THREE.Vector3(p.position.x, p.position.y, p.position.z), w);
      const prev = this.prev[id];
      if (prev && dt > 0) {
        const dAng = prev.q.angleTo(q);
        if (dAng > maxAng) q.copy(prev.q).slerp(q, maxAng / dAng);
        const dLin = prev.p.distanceTo(pos);
        if (dLin > maxLin) pos.copy(prev.p).lerp(pos, maxLin / dLin);
      }
      vis[id] = { p: pos, q };
    }
    // d) write world -> local (parent already converted to its visual world pose)
    const rootQ = new THREE.Quaternion(), rootP = new THREE.Vector3(), sc = new THREE.Vector3();
    if (this.root) this.root.matrixWorld.decompose(rootP, rootQ, sc);
    for (const id of this.order) {
      const b = this.bones[id];
      if (!b.bone || !vis[id]) continue;
      const spec = this.bones[id];
      const pw = spec.parent && vis[spec.parent] ? vis[spec.parent] : { p: rootP, q: rootQ };
      const invQ = pw.q.clone().invert();
      const localP = vis[id].p.clone().sub(pw.p).applyQuaternion(invQ);
      const localQ = invQ.clone().multiply(vis[id].q);
      b.bone.position.copy(localP);
      b.bone.quaternion.copy(localQ);
    }
    if (this.root) this.root.updateMatrixWorld(true);
    for (const id of this.order) if (vis[id]) this.prev[id] = { p: vis[id].p.clone(), q: vis[id].q.clone() };
  }

  // ---------------------------------------------------------------- report for tests / HUD
  summary() {
    const bones = this.order.map((id) => {
      const b = this.bones[id];
      return { id: b.id, bone: b.boneName, group: b.group, parent: b.parent, joint: b.joint, limit: b.limitLabel, limitRad: isFinite(b.limitRad) ? round(b.limitRad, 2) : null, gain: b.gain, torqueRatio: b.torqueRatio };
    });
    const groups = { torso: 0, 'upper-body': 0, limb: 0 };
    for (const b of bones) groups[b.group]++;
    const S = this.doll.S || {};
    return {
      mode: this.mode, weight: round(this.w), phase: S.phase || null, rigState: this.rig.state,
      bones, boneCount: bones.length, jointCount: bones.filter((b) => b.joint).length, groups, missing: this.missing.slice(),
      limits: Object.fromEntries(Object.keys(core.JOINT_LIMITS).map((j) => [j, limitLabel(core.JOINT_LIMITS[j])])),
      blend: { inS: BLEND_IN_S, knockS: BLEND_KNOCK_S, outS: BLEND_OUT_S, smoothstep: true },
      velocityClamp: { recoverLinMps: RECOVER_LIN_MAX, recoverAngRadS: RECOVER_ANG_MAX, boneAngRadS: BONE_ANG_MAX },
      stats: {
        hits: this.stats.hits, knockdowns: this.stats.knockdowns, recoveries: this.stats.recoveries,
        transitions: this.stats.transitions.slice(-10), clampedBodies: this.stats.clampedBodies, clampedFrames: this.stats.clampedFrames,
        maxClampLinSeen: this.stats.maxClampLinSeen, maxClampAngSeen: this.stats.maxClampAngSeen,
        limitViolationsSeen: this.stats.limitViolationsSeen
      },
      overLimit: this.overLimit.slice(), lastImpact: this.lastImpact,
      idleAmplitudeRad: { pelvis: 0, chest: 0, head: 0.045, upperArm: 0.03, forearm: 0.022, thigh: 0.006 }
    };
  }
}
