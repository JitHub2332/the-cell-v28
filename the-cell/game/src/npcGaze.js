// v16: tracking eyes for the NPC. Two iris discs (texture painted on a canvas) that ride on the
// rigid Head bone: every frame the rest-space eye centre + gaze offset goes through the head
// bone's skinning matrix, so the irises stay on the face in every pose.
//   - default: look at the viewer (VR headset camera / desktop camera)
//   - glanceAt(point, dur): look at a weapon that was just picked up, then return to the viewer
import * as THREE from 'three';

// v26 dummy NPC: the new face has open eye sockets, separate eyelids and a real sclera sphere
// (baked as NPC_Eyes; the dummy iris/pupil meshes are not baked). The iris discs hug that sclera
// surface and tilt with the gaze. v20 scaled the old eyeballs 1.30 x / 1.12 y and pushed them
// 19.5 mm forward in front of closed lids; that hack is gone.
const EYE_X = 0.0366;
const EYE_Y = 1.5984;
const EYE_CZ = -0.07955;       // eyeball centre z (baked, v26)
const EYE_RX = 0.0178;         // eyeball half-axes (v26 sclera sphere, radius 0.0178 m)
const EYE_RY = 0.0178;
const EYE_RZ = 0.0178;
const EYE_LIFT = 0.0018;       // disc sits this far above the sclera surface
const IRIS_R = 0.0098;
const GAZE_X = 0.0065;         // max iris slide on the eyeball surface (m)
const GAZE_Y = 0.0040;

function irisTexture() {
  const cv = document.createElement('canvas'); cv.width = cv.height = 128;
  const c = cv.getContext('2d');
  const g = c.createRadialGradient(64, 64, 8, 64, 64, 64);
  g.addColorStop(0.00, '#0a0706');
  g.addColorStop(0.40, '#0c0806');
  g.addColorStop(0.48, '#553820');
  g.addColorStop(0.72, '#7c5432');
  g.addColorStop(0.88, '#4a2f1a');
  g.addColorStop(1.00, '#120b08');
  c.fillStyle = g; c.beginPath(); c.arc(64, 64, 64, 0, Math.PI * 2); c.fill();
  c.strokeStyle = 'rgba(165,115,64,0.35)'; c.lineWidth = 2;
  for (let i = 0; i < 30; i++) {
    const a = i / 30 * Math.PI * 2;
    c.beginPath(); c.moveTo(64 + Math.cos(a) * 30, 64 + Math.sin(a) * 30);
    c.lineTo(64 + Math.cos(a + 0.05) * 57, 64 + Math.sin(a + 0.05) * 57); c.stroke();
  }
  c.fillStyle = '#050404'; c.beginPath(); c.arc(64, 64, 24, 0, Math.PI * 2); c.fill();
  c.fillStyle = 'rgba(250,248,240,0.92)'; c.beginPath(); c.arc(50, 46, 9, 0, Math.PI * 2); c.fill();
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
  return tex;
}

export class NpcGaze {
  constructor(actor) {
    this.actor = actor;
    this.group = new THREE.Group(); this.group.name = 'NpcIrises';
    this.eyes = [];
    const geo = new THREE.CircleGeometry(IRIS_R, 28);
    geo.rotateY(Math.PI);                                   // disc normal = -z (face forward at rest)
    const mat = new THREE.MeshStandardMaterial({ map: irisTexture(), roughness: 0.30, metalness: 0.0 });
    for (const sx of [-1, 1]) {
      const m = new THREE.Mesh(geo, mat);
      m.matrixAutoUpdate = false; m.frustumCulled = false; m.renderOrder = 2;
      this.group.add(m);
      this.eyes.push({ mesh: m, rest: new THREE.Vector3(sx * EYE_X, EYE_Y, EYE_CZ) });
    }
    this.yaw = 0; this.pitch = 0; this.aimYaw = 0; this.aimPitch = 0;
    this.glanceT = 0; this.glanceDur = 0; this.glancePos = new THREE.Vector3();
    this._M = new THREE.Matrix4(); this._Bi = new THREE.Matrix4(); this._B = new THREE.Matrix4();
    this._S = new THREE.Matrix4(); this._R = new THREE.Matrix4();
    this._p = new THREE.Vector3(); this._d = new THREE.Vector3();
    this._bone = null; this._idx = -1; this._sk = null;
    this._q = new THREE.Quaternion(); this._n = new THREE.Vector3(); this._Z = new THREE.Vector3(0, 0, 1);
    this._R4 = new THREE.Matrix4(); this._T4 = new THREE.Matrix4(); this._S4 = new THREE.Matrix4();
    this.wide = 0; this.t = 0;
  }

  _bind() {
    const a = this.actor;
    const sk = a && a.skinMesh && a.skinMesh.skeleton;
    const hb = a && a.binding && a.binding.bones && a.binding.bones.head;
    if (!sk || !hb || !sk.boneInverses) return false;
    const i = sk.bones.indexOf(hb);
    if (i < 0) return false;
    this._bone = hb; this._idx = i; this._sk = sk;
    this._Bi.copy(a.skinMesh.bindMatrixInverse); this._B.copy(a.skinMesh.bindMatrix);
    return true;
  }

  // skinning matrix of the head: bindMatrixInverse * headBone.matrixWorld * boneInverse * bindMatrix
  _headMatrix(out) {
    this._bone.updateWorldMatrix(true, false);
    return out.copy(this._Bi).multiply(this._bone.matrixWorld).multiply(this._sk.boneInverses[this._idx]).multiply(this._B);
  }

  glanceAt(p, dur = 1.7) { this.glancePos.copy(p); this.glanceT = dur; this.glanceDur = dur; }
  // v21: wide, terrified eyes (iris discs shrink and shiver; more white shows)
  setWide(v) { this.wide = Math.max(0, Math.min(1, +v || 0)); }
  reset() { this.yaw = 0; this.pitch = 0; this.aimYaw = 0; this.aimPitch = 0; this.glanceT = 0; }

  update(dt, viewer) {
    if (!this._bone && !this._bind()) return;
    if (!(dt > 0)) dt = 0;
    const M = this._headMatrix(this._M);
    this._p.copy(this.eyes[0].rest).add(this.eyes[1].rest).multiplyScalar(0.5).applyMatrix4(M);
    const target = this.glanceT > 0 ? this.glancePos : viewer;
    this._d.copy(target).sub(this._p);
    this._R.extractRotation(M).invert();
    this._d.applyMatrix4(this._R);                          // look direction in head rest space
    const yaw = Math.atan2(this._d.x, -this._d.z);
    const pitch = Math.atan2(this._d.y, Math.hypot(this._d.x, this._d.z));
    this.aimYaw = Math.max(-0.6, Math.min(0.6, yaw));
    this.aimPitch = Math.max(-0.5, Math.min(0.5, pitch));
    if (this.glanceT > 0) this.glanceT = Math.max(0, this.glanceT - dt);
    const k = 1 - Math.exp(-dt * (this.glanceT > 0 ? 14 : 9));
    this.yaw += (this.aimYaw - this.yaw) * k; this.pitch += (this.aimPitch - this.pitch) * k;
    const fx = Math.max(-1, Math.min(1, this.yaw / 0.55)), fy = Math.max(-1, Math.min(1, this.pitch / 0.42));
    const dx = GAZE_X * fx, dy = GAZE_Y * fy;
    // point on the front of the eyeball ellipsoid + its outward normal for the current gaze
    const u = dx / EYE_RX, v = dy / EYE_RY, w = Math.sqrt(Math.max(0.05, 1 - u * u - v * v));
    const nx = u * EYE_RX, ny = v * EYE_RY, nz = -w * EYE_RZ;
    this._n.set(u / EYE_RX, v / EYE_RY, -w / EYE_RZ).normalize();
    this._q.setFromUnitVectors(this._Z, this._n.clone().multiplyScalar(-1));   // disc faces along +normal
    this._R4.makeRotationFromQuaternion(this._q);
    this.t += dt;
    const wide = this.wide || 0, ds = 1 - 0.32 * wide;
    const jx = (Math.sin(this.t * 46.0) * 0.0007 + Math.sin(this.t * 71.0) * 0.0004) * wide;
    const jy = Math.cos(this.t * 53.0) * 0.0007 * wide;
    this._S4.makeScale(ds, ds, 1);
    for (const e of this.eyes) {
      this._T4.makeTranslation(e.rest.x + nx + this._n.x * EYE_LIFT + jx, e.rest.y + ny + this._n.y * EYE_LIFT + jy, e.rest.z + nz + this._n.z * EYE_LIFT);
      e.mesh.matrix.multiplyMatrices(M, this._T4).multiply(this._R4).multiply(this._S4);
      e.mesh.matrixWorldNeedsUpdate = true;
    }
  }

  summary() {
    const v = new THREE.Vector3();
    return {
      bound: !!this._bone, wide: +(this.wide || 0).toFixed(2), yaw: +this.yaw.toFixed(3), pitch: +this.pitch.toFixed(3),
      glanceT: +this.glanceT.toFixed(2), glancing: this.glanceT > 0,
      eyes: this.eyes.map((e) => { v.setFromMatrixPosition(e.mesh.matrixWorld); return { x: +v.x.toFixed(4), y: +v.y.toFixed(4), z: +v.z.toFixed(4) }; })
    };
  }
}
