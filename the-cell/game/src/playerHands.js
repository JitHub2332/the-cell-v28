// playerHands.js - v18b: the wobble campus SCHOOL hand.glb as THE PLAYER's hands.
//
// The player used to wear the procedural 26-bone HandModel hands. They are replaced by
// the school player hand model (game/sandbox/phys/hands.js + player.js from the wobble
// campus project):
//   * same asset: hand.glb (anatomical hand, wrist included, 16 finger / hand bones);
//   * same rigHand(): wrist at the root origin, fingers -Z, palm -Y, thumb at +X on the
//     left hand, the right hand mirrored about its width axis (flip.scale.x = -1);
//   * same CURL / THUMB_FOLD / THUMB_AIM / applyCurlTo(): curl 0 = flat open hand,
//     curl 1 = closed fist, blended toward the pose the held item needs
//     ('fist' bare hand, 'knife' / 'grip' closed around the weapon handle);
//   * HAND_SCALE 0.9 as in the school game (the asset is one left hand).
// It is mounted inside each controller grip group (slot.grip): the grip's -Z is the
// controller forward (the knife / hammer point along it) and the palm sits at y 0.028,
// where the weapons are attached. Nothing about HandCombat, the fists' hit physics or the
// HandTrauma telemetry changes: the class keeps the HandModel surface HandTrauma uses
// (side, paintTrauma, clearTrauma, clearTrauma, summary, bruiseColor, integrity).
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';

const FINGERS = ['index', 'middle', 'ring', 'pinky'];
// school hands.js: how far each joint bends when the hand is fully closed (radians)
const CURL = {
  index: [1.15, 1.35, 0.75],
  middle: [1.2, 1.4, 0.8],
  ring: [1.15, 1.3, 0.75],
  pinky: [1.05, 1.2, 0.7]
};
const THUMB_FOLD = [0, 0.7, 0.7];
const THUMB_AIM = 0.85;
const HAND_SCALE = 0.9;            // school hands.js trim (asset is 17 cm wrist -> fingertip)
const MOUNT_SCALE = 1.0;           // v21: same as the school game: HAND_SCALE only (no extra trim)
const MOUNT_POS = [0, 0, 0];       // v21: wrist sits exactly at the WebXR grip pose origin (school mapping)
// pose -> closed amount (school: 0 open flat hand .. 1 fist)
export const PLAYER_HAND_CURL = { open: 0.05, relaxed: 0.3, grip: 0.93, knife: 0.95, fist: 1.0 };
const BLOOD_COLOR = [0.30, 0.012, 0.012];
const RED_COLOR = [0.84, 0.13, 0.11];

const V = (THREE, x, y, z) => new THREE.Vector3(x, y, z);

function ownAxis(THREE, bone, axisWorld) {
  bone.updateWorldMatrix(true, false);
  const m = new THREE.Matrix3().setFromMatrix4(bone.matrixWorld);
  const det = m.determinant();
  const axis = axisWorld.clone().applyMatrix3(m.invert()).normalize();
  if (det < 0) axis.negate();
  return axis;
}

// school hands.js rigHand(): identical maths (see that file for the measured axes).
function rigHand(THREE, model, side) {
  const root = new THREE.Group();
  const flip = new THREE.Group();
  const pivot = new THREE.Group();
  pivot.add(model);
  flip.add(pivot);
  root.add(flip);
  model.updateMatrixWorld(true);
  const bone = (n) => model.getObjectByName(n);
  const at = (n) => { const b = bone(n); return b ? b.getWorldPosition(new THREE.Vector3()) : null; };
  const wrist = at('hand_r');
  const fwd = at('middle_01_r').sub(wrist).normalize();
  const wide = at('index_01_r').sub(at('pinky_01_r')).normalize();
  const palm = new THREE.Vector3().crossVectors(fwd, wide).normalize();
  const edge = new THREE.Vector3().crossVectors(fwd, palm).normalize();
  const E = new THREE.Matrix4().makeBasis(fwd, palm, edge);
  const T = new THREE.Matrix4().makeBasis(V(THREE, 0, 0, -1), V(THREE, 0, -1, 0), V(THREE, -1, 0, 0));
  const pivotQ = new THREE.Quaternion().setFromRotationMatrix(
    new THREE.Matrix4().multiplyMatrices(T, E.transpose()));

  function chain(names) {
    const out = [];
    for (let i = 0; i < names.length; i++) {
      const b = bone(names[i]);
      if (!b) continue;
      const p0 = b.getWorldPosition(new THREE.Vector3());
      const next = names[i + 1] && bone(names[i + 1]);
      let p1;
      if (next) p1 = next.getWorldPosition(new THREE.Vector3());
      else if (i > 0) p1 = p0.clone().multiplyScalar(2).sub(bone(names[i - 1]).getWorldPosition(new THREE.Vector3()));
      else continue;
      const d = p1.sub(p0).normalize();
      const axisWorld = new THREE.Vector3().crossVectors(d, palm).normalize();
      out.push({ bone: b, rest: b.quaternion.clone(), axis: ownAxis(THREE, b, axisWorld) });
    }
    return out;
  }
  const chains = { thumb: chain(['thumb_01_r', 'thumb_02_r', 'thumb_03_r']) };
  for (const f of FINGERS) chains[f] = chain([f + '_01_r', f + '_02_r', f + '_03_r']);

  if (chains.thumb[0]) {
    const t0 = chains.thumb[0];
    const p0 = t0.bone.getWorldPosition(new THREE.Vector3());
    const t1 = bone('thumb_02_r').getWorldPosition(new THREE.Vector3());
    const index2 = at('index_02_r');
    const indexDir = at('index_03_r').sub(index2).normalize();
    const target = index2.clone().addScaledVector(palm, 0.012).addScaledVector(indexDir, -0.004);
    const want = target.sub(p0).normalize();
    const d0 = t1.sub(p0).normalize();
    const axisWorld = new THREE.Vector3().crossVectors(d0, want).normalize();
    const angle = Math.acos(Math.max(-1, Math.min(1, d0.dot(want)))) * THUMB_AIM;
    t0.aim = { axis: ownAxis(THREE, t0.bone, axisWorld), angle };
  }

  pivot.quaternion.copy(pivotQ);
  pivot.scale.setScalar(HAND_SCALE);
  pivot.position.copy(wrist).applyMatrix4(
    new THREE.Matrix4().compose(new THREE.Vector3(), pivot.quaternion, pivot.scale)).negate();
  if (side === 'R') flip.scale.x = -1;
  root.updateMatrixWorld(true);
  return { root, flip, pivot, chains };
}

// school hands.js applyCurlTo(): curl 0 = flat hand, 1 = fist
function applyCurlTo(THREE, chains, curl) {
  const q = new THREE.Quaternion();
  for (const f of FINGERS) {
    const c = chains[f], a = CURL[f];
    for (let i = 0; i < c.length; i++) {
      c[i].bone.quaternion.copy(c[i].rest).multiply(q.setFromAxisAngle(c[i].axis, a[i] * curl));
    }
  }
  const t = chains.thumb;
  for (let i = 0; i < t.length; i++) {
    t[i].bone.quaternion.copy(t[i].rest);
    if (t[i].aim) t[i].bone.quaternion.multiply(q.setFromAxisAngle(t[i].aim.axis, t[i].aim.angle * curl));
    if (THUMB_FOLD[i]) t[i].bone.quaternion.multiply(q.setFromAxisAngle(t[i].axis, THUMB_FOLD[i] * curl));
  }
}

export class PlayerHand {
  constructor(THREE, gltf, side = 'R') {
    this.side = side === 'L' ? 'L' : 'R';
    this.group = new THREE.Group();
    this.group.name = 'player_hand_' + this.side;
    this.group.position.set(MOUNT_POS[0], MOUNT_POS[1], MOUNT_POS[2]);
    this.group.scale.setScalar(MOUNT_SCALE);

    const model = cloneSkinned(gltf.scene);
    this.materials = [];
    let tris = 0;
    model.traverse((o) => {
      if (!o.isMesh) return;
      o.frustumCulled = false; o.castShadow = false; o.receiveShadow = false;
      const one = (m) => {
        const c = m.clone();
        c.roughness = 0.52; c.metalness = 0.0; c.side = THREE.DoubleSide;
        c.userData.baseColor = c.color.clone();
        this.materials.push(c);
        return c;
      };
      o.material = Array.isArray(o.material) ? o.material.map(one) : one(o.material);
      tris += o.geometry.index ? o.geometry.index.count / 3 : o.geometry.attributes.position.count / 3;
    });
    this.tris = Math.round(tris);
    this._THREE = THREE;
    this.model = model;
    this.rig = rigHand(THREE, model, this.side);
    this.group.add(this.rig.root);
    this.root = this.rig.root;
    this.chains = this.rig.chains;
    // the school hand mesh is an open wrist tube (wrist rim at z -0.007, 4.2 x 3.35 cm in
    // group space, centre +-0.0084 x, -0.0023 y). A short dark sleeve cuff closes it, wraps
    // over the cut edge and runs back behind the controller grip (7 cm) with a rounded end,
    // like the school player's sleeve cuff. No open wrist, no hard edge.
    this.cuff = this._buildCuff(THREE);
    this.cuff.scale.setScalar(0.9);   // v21: matches the 0.9 hand scale (group scale is 1.0 now)
    this.group.add(this.cuff);

    this.pose = 'relaxed';
    this.curl = PLAYER_HAND_CURL.relaxed;
    this.targetCurl = this.curl;
    this.blood = 0; this.redness = 0; this.bruise = 0;
    this.bruiseColor = new THREE.Color(0.42, 0.10, 0.24);
    this.integrity = 1; this.destroyed = false;
    this.maskUploads = 0; this.swellMM = 0;
    this._tintDirty = true;
    applyCurlTo(THREE, this.chains, this.curl);
    this._applyTint();
  }

  // short dark sleeve cuff closing the open wrist of the school hand mesh (group space)
  _buildCuff(THREE) {
    const sx = this.side === 'L' ? 1 : -1;
    const cx0 = sx * 0.0084, cy0 = -0.0023;
    // z, rx, ry, centre x, centre y
    const RINGS = [
      [-0.0050, 0.0228, 0.0186, cx0, cy0],      // front lip: just over the hand wrist rim
      [0.0040, 0.0240, 0.0200, cx0 * 0.6, cy0 * 0.6],
      [0.0180, 0.0260, 0.0225, cx0 * 0.25, cy0 * 0.25],
      [0.0340, 0.0270, 0.0235, 0, 0],
      [0.0430, 0.0245, 0.0210, 0, 0]
    ];
    const BACK_Z = 0.0470;
    const N = 20;
    const pos = [], idx = [];
    for (const [z, rx, ry, cx, cy] of RINGS) {
      for (let k = 0; k < N; k++) {
        const th = (k / N) * Math.PI * 2;
        pos.push(cx + rx * Math.cos(th), cy + ry * Math.sin(th), z);
      }
    }
    for (let r = 0; r < RINGS.length - 1; r++) {
      const a0 = r * N, b0 = (r + 1) * N;
      for (let k = 0; k < N; k++) {
        const k2 = (k + 1) % N;
        idx.push(a0 + k, a0 + k2, b0 + k2, a0 + k, b0 + k2, b0 + k);
      }
    }
    const pole = pos.length / 3;
    pos.push(0, 0, BACK_Z);
    const last = (RINGS.length - 1) * N;
    for (let k = 0; k < N; k++) idx.push(last + k, last + ((k + 1) % N), pole);
    // outward winding: signed volume about the cuff centre
    let vol = 0;
    for (let i = 0; i < idx.length; i += 3) {
      const a = idx[i] * 3, b = idx[i + 1] * 3, c = idx[i + 2] * 3;
      const ax = pos[a], ay = pos[a + 1], az = pos[a + 2] - 0.03;
      const bx = pos[b], by = pos[b + 1], bz = pos[b + 2] - 0.03;
      const cx2 = pos[c], cy2 = pos[c + 1], cz2 = pos[c + 2] - 0.03;
      vol += ax * (by * cz2 - bz * cy2) + ay * (bz * cx2 - bx * cz2) + az * (bx * cy2 - by * cx2);
    }
    if (vol < 0) for (let i = 0; i < idx.length; i += 3) { const t = idx[i + 1]; idx[i + 1] = idx[i + 2]; idx[i + 2] = t; }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    const mat = new THREE.MeshStandardMaterial({ color: 0x1f2126, roughness: 0.9, metalness: 0.0, side: THREE.DoubleSide });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = 'player_hand_cuff_' + this.side;
    mesh.frustumCulled = false; mesh.castShadow = false; mesh.receiveShadow = false;
    return mesh;
  }

  // pose target: 'fist' | 'knife' | 'grip' | 'open' | 'relaxed'
  setPose(mode) {
    if (PLAYER_HAND_CURL[mode] == null) return;
    this.pose = mode;
    this.targetCurl = PLAYER_HAND_CURL[mode];
  }
  setCurl(c) { this.curl = this.targetCurl = Math.max(0, Math.min(1, +c || 0)); applyCurlTo(this._THREE, this.chains, this.curl); }

  update(dt) {
    const d = Math.max(0, Math.min(0.1, +dt || 0));
    const k = 1 - Math.exp(-d * 20);
    if (Math.abs(this.targetCurl - this.curl) > 1e-4) {
      this.curl += (this.targetCurl - this.curl) * k;
      if (Math.abs(this.targetCurl - this.curl) < 0.003) this.curl = this.targetCurl;
      this._applyCurl();
    }
    if (this._tintDirty) this._applyTint();
  }
  _applyCurl() { applyCurlTo(this._THREE, this.chains, this.curl); }

  // HandTrauma paint: amounts 0..1 (r = micro-abrasions, g = bruise, b = swelling, a = blood)
  paintTrauma({ r = 0, g = 0, b = 0, a = 0 } = {}) {
    if (r) this.redness = Math.min(1, this.redness + r * 0.55);
    if (g) this.bruise = Math.min(1, this.bruise + g * 0.6);
    if (b) this.swellMM = Math.max(this.swellMM, b * 6);
    if (a) this.blood = Math.min(1, this.blood + a * 0.6);
    this._tintDirty = true;
    this.maskUploads++;
  }
  _applyTint() {
    const THREEColor = this.materials.length ? this.materials[0].color.constructor : null;
    if (!THREEColor) return;
    const bloodC = new THREEColor(BLOOD_COLOR[0], BLOOD_COLOR[1], BLOOD_COLOR[2]);
    const redC = new THREEColor(RED_COLOR[0], RED_COLOR[1], RED_COLOR[2]);
    for (const m of this.materials) {
      const c = m.color.copy(m.userData.baseColor);
      if (this.redness > 0) c.lerp(redC, Math.min(0.85, this.redness * 0.7));
      if (this.bruise > 0) c.lerp(this.bruiseColor, Math.min(0.85, this.bruise * 0.8));
      if (this.blood > 0) c.lerp(bloodC, Math.min(0.95, this.blood * 0.9));
    }
    this._tintDirty = false;
  }
  clearTrauma() {
    this.blood = 0; this.redness = 0; this.bruise = 0; this.swellMM = 0;
    this._tintDirty = true; this._applyTint();
  }
  flushMask() { this._applyTint(); }
  maxChannel() { return 0; }

  summary() {
    return {
      side: this.side, model: 'school hand.glb (wobble campus player hand)',
      bones: 16, joints: ['hand_r', 'thumb x3', 'index x3', 'middle x3', 'ring x3', 'pinky x3'],
      tris: this.tris, meshes: 1, materials: this.materials.length,
      pose: this.pose, curl: +this.curl.toFixed(3), targetCurl: this.targetCurl,
      scale: +(MOUNT_SCALE * HAND_SCALE).toFixed(3),
      mount: { pos: MOUNT_POS.slice(), palm: 'school GRIP_FIX: fingers -Z, palm -Y at the grip pose origin' },
      blood: +this.blood.toFixed(3), redness: +this.redness.toFixed(3), bruise: +this.bruise.toFixed(3),
      swellMM: +this.swellMM.toFixed(2), maskUploads: this.maskUploads,
      integrity: +(this.integrity == null ? 1 : this.integrity).toFixed(3), destroyed: !!this.destroyed
    };
  }
}
