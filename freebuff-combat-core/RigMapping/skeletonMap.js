// =====================================================================================
// RigMapping/skeletonMap.js - map the 15-body physics skeleton onto any humanoid rig.
//
// No character mesh is hardcoded. A map is plain data:
//   bones:   body id -> bone slot (one or more candidate names, resolved in the rig,
//            or an explicit Object3D passed in opts.bones)
//   sockets: named attachment points on a body (eye, mouth, grip, weapon, foot, ...)
//   align:   optional rest-orientation fix quaternion per body (default identity)
//
// normalizeArmature() scales a skinned rig to the 1.78 m reference armature.
// createRigBinding().sync() writes every physics body transform to its mapped bone
// each frame (world -> parent-local), or returns raw transforms for a custom skinner.
// =====================================================================================

import * as THREE from 'three';
import { JOINT_LIMITS, NEUTRAL_POSTURE_RAD, JOINT_ANCHORS, PD_TORQUE_RATIOS, REFERENCE_HEIGHT_M } from '../CoreRagdoll/constants.js';
import { RIG } from '../CoreRagdoll/ragdoll.js';

// Default bone-name candidates, common across Mixamo / Blender / VRM style rigs.
export const DEFAULT_BONE_MAP = {
  pelvis: ['Hips', 'pelvis', 'Root', 'mixamorig:Hips'],
  chest:  ['Spine2', 'Chest', 'chest', 'Spine1', 'mixamorig:Spine2'],
  head:   ['Head', 'head', 'mixamorig:Head'],
  uarmL:  ['LeftUpperArm', 'LeftArm', 'upper_arm.L', 'UpperArm_L', 'mixamorig:LeftArm'],
  farmL:  ['LeftLowerArm', 'LeftForeArm', 'lower_arm.L', 'LowerArm_L', 'mixamorig:LeftForeArm'],
  handL:  ['LeftHand', 'hand.L', 'Hand_L', 'mixamorig:LeftHand'],
  uarmR:  ['RightUpperArm', 'RightArm', 'upper_arm.R', 'UpperArm_R', 'mixamorig:RightArm'],
  farmR:  ['RightLowerArm', 'RightForeArm', 'lower_arm.R', 'LowerArm_R', 'mixamorig:RightForeArm'],
  handR:  ['RightHand', 'hand.R', 'Hand_R', 'mixamorig:RightHand'],
  thighL: ['LeftUpperLeg', 'LeftUpLeg', 'thigh.L', 'UpperLeg_L', 'mixamorig:LeftUpLeg'],
  shinL:  ['LeftLowerLeg', 'LeftLeg', 'shin.L', 'LowerLeg_L', 'mixamorig:LeftLeg'],
  footL:  ['LeftFoot', 'foot.L', 'Foot_L', 'mixamorig:LeftFoot'],
  thighR: ['RightUpperLeg', 'RightUpLeg', 'thigh.R', 'UpperLeg_R', 'mixamorig:RightUpLeg'],
  shinR:  ['RightLowerLeg', 'RightLeg', 'shin.R', 'LowerLeg_R', 'mixamorig:RightLeg'],
  footR:  ['RightFoot', 'foot.R', 'Foot_R', 'mixamorig:RightFoot']
};

export const BODY_IDS = Object.keys(DEFAULT_BONE_MAP);

// Attachment sockets, in each body's local frame (body +Y = up the bone, front = -Z
// when standing at yaw 0). Offsets are for the 1.78 m rig and are scaled by stature.
export const DEFAULT_SOCKETS = {
  eyeL:       { body: 'head', offset: [ 0.032, 0.060, -0.078] },
  eyeR:       { body: 'head', offset: [-0.032, 0.060, -0.078] },
  nose:       { body: 'head', offset: [ 0, -0.005, -0.105] },
  mouth:      { body: 'head', offset: [ 0, -0.052, -0.088] },
  throat:     { body: 'head', offset: [ 0, -0.110, -0.030] },
  chestFront: { body: 'chest', offset: [ 0, 0.00, -0.150] },
  sternum:    { body: 'chest', offset: [ 0, 0.03, -0.145] },
  belly:      { body: 'pelvis', offset: [ 0, 0.04, -0.115] },
  gripL:      { body: 'handL', offset: [ 0, -0.050, 0] },
  gripR:      { body: 'handR', offset: [ 0, -0.050, 0] },
  fistL:      { body: 'handL', offset: [ 0, -0.070, 0] },
  fistR:      { body: 'handR', offset: [ 0, -0.070, 0] },
  weaponL:    { body: 'handL', offset: [ 0.010, -0.090, 0] },
  weaponR:    { body: 'handR', offset: [-0.010, -0.090, 0] },
  footL:      { body: 'footL', offset: [ 0, -0.035, -0.050] },
  footR:      { body: 'footR', offset: [ 0, -0.035, -0.050] },
  crown:      { body: 'head', offset: [ 0, 0.110, 0] }
};

const IDENTITY_Q = { x: 0, y: 0, z: 0, w: 1 };

// Build / validate a body map. Overrides merge shallowly onto the defaults:
//   createBodyMap({ bones: { chest: ['Spine_02'] }, sockets: { weaponR: { body:'handR', offset:[0,-0.12,0] } } })
export function createBodyMap(overrides = {}) {
  const bones = {};
  for (const id of BODY_IDS) bones[id] = DEFAULT_BONE_MAP[id].slice();
  if (overrides.bones) {
    for (const id of Object.keys(overrides.bones)) {
      if (!bones[id]) throw new Error(`createBodyMap: unknown body id "${id}"`);
      const v = overrides.bones[id];
      bones[id] = Array.isArray(v) ? v.slice() : [v];
    }
  }
  const sockets = {};
  for (const k of Object.keys(DEFAULT_SOCKETS)) sockets[k] = { ...DEFAULT_SOCKETS[k], offset: DEFAULT_SOCKETS[k].offset.slice() };
  if (overrides.sockets) {
    for (const k of Object.keys(overrides.sockets)) {
      const s = overrides.sockets[k];
      if (!s || !bones[s.body]) throw new Error(`createBodyMap: socket "${k}" must name a valid body id`);
      sockets[k] = { body: s.body, offset: (s.offset || [0, 0, 0]).slice(), rotation: s.rotation || null };
    }
  }
  const align = {};
  for (const id of BODY_IDS) align[id] = (overrides.align && overrides.align[id]) || { ...IDENTITY_Q };
  const map = {
    height: REFERENCE_HEIGHT_M,
    bodyIds: BODY_IDS.slice(),
    jointIds: Object.keys(JOINT_LIMITS),
    bones, sockets, align,
    jointLimits: JOINT_LIMITS,
    jointAnchors: JOINT_ANCHORS,
    neutralPostureRad: NEUTRAL_POSTURE_RAD,
    pdTorqueRatios: PD_TORQUE_RATIOS,
    rig: overrides.rig || RIG,
    validate() {
      const problems = [];
      for (const id of BODY_IDS) if (!bones[id] || !bones[id].length) problems.push(`missing bone slot for ${id}`);
      for (const k of Object.keys(sockets)) if (!sockets[k] || !bones[sockets[k].body]) problems.push(`socket ${k} has no valid body`);
      for (const j of map.jointIds) if (!map.jointLimits[j]) problems.push(`missing joint limit for ${j}`);
      return { ok: problems.length === 0, problems };
    }
  };
  return map;
}

// Scale a loaded humanoid so its height is the 1.78 m reference armature. Measures the
// object's world bounding box, sets root.scale uniformly, and returns the factor.
export function normalizeArmature(root, opts = {}) {
  const target = opts.height || REFERENCE_HEIGHT_M;
  const box = new THREE.Box3().setFromObject(root);
  const size = new THREE.Vector3(); box.getSize(size);
  const measured = size.y;
  if (!(measured > 1e-4)) return { scale: 1, measuredHeight: 0, targetHeight: target, normalized: false };
  const scale = target / measured;
  root.scale.multiplyScalar(scale);
  root.updateMatrixWorld(true);
  const box2 = new THREE.Box3().setFromObject(root);
  const footY = box2.min.y;
  root.userData = root.userData || {};
  root.userData.rigNormalization = { scale, measuredHeight: measured, targetHeight: target, footY };
  if (opts.groundFeet) root.position.y -= footY;
  return { scale, measuredHeight: measured, targetHeight: target, footY, normalized: true };
}

// Resolve a candidate bone name overrides the explicit bone table first, then traverses
// the rig root by exact name (with or without a namespace prefix).
export function resolveBones(root, explicit = {}, map = createBodyMap()) {
  const found = {};
  const byName = new Map();
  if (root) root.traverse((o) => { if (o && o.name) byName.set(o.name, o); });
  for (const id of BODY_IDS) {
    let b = explicit && explicit[id] ? explicit[id] : null;
    if (!b && root) {
      for (const name of map.bones[id]) {
        if (byName.has(name)) { b = byName.get(name); break; }
        // strip namespace prefix (mixamorig:Hips -> Hips)
        const bare = name.includes(':') ? name.split(':').pop() : name;
        if (byName.has(bare)) { b = byName.get(bare); break; }
      }
      if (!b) {
        // suffix/contains fallback for common suffixes like "_Rig" or ".L"
        for (const name of map.bones[id]) {
          for (const [n, o] of byName) {
            if (n === name || n.endsWith('|' + name) || n.endsWith('_' + name) || n.toLowerCase() === name.toLowerCase()) { b = o; break; }
          }
          if (b) break;
        }
      }
    }
    if (b) found[id] = b;
  }
  return found;
}

// ------------------------------------------------------------------ rig binding
// createRigBinding({ doll, root, bones, map }).sync() copies each physics body pose
// to its mapped bone. Works with any Object3D-like target (position + quaternion).
export function createRigBinding(opts = {}) {
  const doll = opts.doll;
  if (!doll) throw new Error('createRigBinding: opts.doll is required');
  const map = opts.map || createBodyMap(opts.mapOverrides || {});
  const explicit = opts.bones || {};
  const root = opts.root || null;
  const resolved = resolveBones(root, explicit, map);
  const writable = {};
  for (const id of BODY_IDS) {
    if (explicit[id]) writable[id] = explicit[id];
    else if (resolved[id]) writable[id] = resolved[id];
  }
  const scale = doll.stature || 1;
  const _m = new THREE.Matrix4(), _p = new THREE.Vector3(), _q = new THREE.Quaternion();
  const _pq = new THREE.Quaternion(), _invQ = new THREE.Quaternion(), _invM = new THREE.Matrix4();
  const _parentPos = new THREE.Vector3(), _parentQ = new THREE.Quaternion(), _parentScale = new THREE.Vector3();

  function bodyWorld(id, out) {
    const b = doll.bodies.get(id);
    if (!b) return null;
    const p = b.rb.translation(), q = b.rb.rotation();
    out = out || { position: { x: p.x, y: p.y, z: p.z }, quaternion: { x: q.x, y: q.y, z: q.z, w: q.w } };
    out.position.x = p.x; out.position.y = p.y; out.position.z = p.z;
    const a = map.align[id] || IDENTITY_Q;
    out.quaternion.x = q.x; out.quaternion.y = q.y; out.quaternion.z = q.z; out.quaternion.w = q.w;
    if (a && !(a.w === 1 && a.x === 0 && a.y === 0 && a.z === 0)) {
      _q.set(out.quaternion.x, out.quaternion.y, out.quaternion.z, out.quaternion.w);
      _pq.set(a.x, a.y, a.z, a.w);
      _q.multiply(_pq);
      out.quaternion.x = _q.x; out.quaternion.y = _q.y; out.quaternion.z = _q.z; out.quaternion.w = _q.w;
    }
    return out;
  }

  // raw physics transforms (world space) for custom skinners
  function syncRaw() {
    const out = {};
    for (const id of BODY_IDS) out[id] = bodyWorld(id);
    return out;
  }

  // write transforms into the mapped bones. Bones with a parent are converted to the
  // parent's local space; bones without a parent are written in world space (the
  // caller's rig root must then be identity, e.g. a group holding the ragdoll).
  function sync() {
    const written = [];
    for (const id of BODY_IDS) {
      const bone = writable[id];
      if (!bone) continue;
      const w = bodyWorld(id);
      const parent = bone.parent;
      if (parent && parent.matrixWorld) {
        parent.updateWorldMatrix(true, false);
        _invM.copy(parent.matrixWorld).invert();
        _p.set(w.position.x, w.position.y, w.position.z).applyMatrix4(_invM);
        _pq.set(w.quaternion.x, w.quaternion.y, w.quaternion.z, w.quaternion.w);
        parent.matrixWorld.decompose(_parentPos, _parentQ, _parentScale);
        _invQ.copy(_parentQ).invert();
        _pq.premultiply(_invQ);
        bone.position.set(_p.x, _p.y, _p.z);
        bone.quaternion.set(_pq.x, _pq.y, _pq.z, _pq.w);
      } else {
        bone.position.set(w.position.x, w.position.y, w.position.z);
        bone.quaternion.set(w.quaternion.x, w.quaternion.y, w.quaternion.z, w.quaternion.w);
      }
      written.push(id);
    }
    return written;
  }

  // socket world transform: body transform * local offset
  function getSocket(name, out) {
    const sock = map.sockets[name];
    if (!sock) return null;
    const b = doll.bodies.get(sock.body);
    if (!b) return null;
    const p = b.rb.translation(), q = b.rb.rotation();
    _q.set(q.x, q.y, q.z, q.w);
    const off = sock.offset;
    _p.set(off[0] * scale, off[1] * scale, off[2] * scale).applyQuaternion(_q);
    out = out || { position: { x: 0, y: 0, z: 0 }, quaternion: { x: 0, y: 0, z: 0, w: 1 } };
    out.position.x = p.x + _p.x; out.position.y = p.y + _p.y; out.position.z = p.z + _p.z;
    out.quaternion.x = _q.x; out.quaternion.y = _q.y; out.quaternion.z = _q.z; out.quaternion.w = _q.w;
    return out;
  }

  function listSockets() { return Object.keys(map.sockets); }

  // deterministic reset to the neutral posture (then re-sync the visual rig)
  function applyNeutralPosture(info = {}) {
    if (typeof doll.neutralPose === 'function') {
      doll.neutralPose(info.x, info.z, info.yaw, info.floorY);
      syncRaw();
    }
    return syncRaw();
  }

  return {
    map, bones: writable, missing: BODY_IDS.filter((id) => !writable[id]),
    sync, syncRaw, getSocket, listSockets,     applyNeutralPosture, bodyWorld
  };
}

