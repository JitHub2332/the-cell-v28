// src/npcFace.js — v21: pain / terror face overlay for the NPC (horrified, petrified looks
// while organs are pulled out and he groans).
//
// Two raised, tilted eyebrows and a wide-open screaming mouth drawn on the face in front of the
// dummy skin, riding the Head bone with the same skinning matrix as the tracking irises
// (npcGaze.js). terror 0..1: brows shoot up and tilt (inner ends up), eyes go wide (npcGaze
// shrinks the iris discs), mouth opens and trembles. pain 0..1: smaller permanent grimace.

import * as THREE from 'three';

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

function browTexture() {
  const cv = document.createElement('canvas'); cv.width = 128; cv.height = 32;
  const c = cv.getContext('2d'); c.clearRect(0, 0, 128, 32);
  // symmetric tapered eyebrow (thicker in the middle, pointed ends)
  c.fillStyle = '#241610';
  c.beginPath();
  c.moveTo(4, 20);
  c.quadraticCurveTo(64, 2, 124, 20);       // top edge (arched)
  c.quadraticCurveTo(64, 15, 4, 20);        // bottom edge (slighter arch)
  c.closePath(); c.fill();
  // a few hair strokes
  c.strokeStyle = 'rgba(60, 38, 28, 0.55)'; c.lineWidth = 1;
  for (let i = 0; i < 16; i++) { const x = 14 + i * 6.4; c.beginPath(); c.moveTo(x, 18 - Math.sin((x - 4) / 120 * Math.PI) * 9); c.lineTo(x + 3, 12 - Math.sin((x - 4) / 120 * Math.PI) * 7); c.stroke(); }
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; return t;
}

function mouthTexture() {
  const cv = document.createElement('canvas'); cv.width = cv.height = 256;
  const c = cv.getContext('2d'); c.clearRect(0, 0, 256, 256);
  const cx = 128, cy = 132;
  // lips ring
  c.fillStyle = '#5d1a1d';
  c.beginPath(); c.ellipse(cx, cy, 118, 104, 0, 0, Math.PI * 2); c.fill();
  c.fillStyle = '#7a2a2a';
  c.beginPath(); c.ellipse(cx, cy - 6, 100, 82, 0, 0, Math.PI * 2); c.fill();
  // mouth cavity
  const cav = c.createRadialGradient(cx, cy + 6, 10, cx, cy, 92);
  cav.addColorStop(0.0, '#040000'); cav.addColorStop(0.62, '#0c0102'); cav.addColorStop(0.9, '#3a0709'); cav.addColorStop(1.0, '#54121a');
  c.fillStyle = cav;
  c.beginPath(); c.ellipse(cx, cy, 90, 74, 0, 0, Math.PI * 2); c.fill();
  // upper teeth row
  c.fillStyle = '#e8e0cc';
  c.beginPath(); c.ellipse(cx, cy - 52, 66, 22, 0, 0, Math.PI * 2); c.fill();
  c.strokeStyle = 'rgba(60, 40, 30, 0.55)'; c.lineWidth = 2;
  for (let i = -3; i <= 3; i++) { c.beginPath(); c.moveTo(cx + i * 18, cy - 72); c.lineTo(cx + i * 17, cy - 36); c.stroke(); }
  // lower teeth
  c.fillStyle = '#d6cbb4';
  c.beginPath(); c.ellipse(cx, cy + 54, 46, 15, 0, 0, Math.PI * 2); c.fill();
  // tongue
  c.fillStyle = '#b24a54';
  c.beginPath(); c.ellipse(cx, cy + 34, 52, 26, 0, 0, Math.PI * 2); c.fill();
  c.fillStyle = 'rgba(120, 30, 40, 0.5)';
  c.beginPath(); c.ellipse(cx, cy + 38, 30, 12, 0, 0, Math.PI * 2); c.fill();
  // wet highlights
  c.fillStyle = 'rgba(255, 235, 225, 0.22)';
  c.beginPath(); c.ellipse(cx - 26, cy + 22, 14, 6, -0.4, 0, Math.PI * 2); c.fill();
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; return t;
}

// v26 dummy NPC: the new face's own eyebrow meshes are not baked (the brow decals draw the brows);
// the brow decals cover the new brow ridge (v26 real brows: x +-0.0126..0.0586, y 1.6277..1.6361,
// front z -0.1056). The new mouth sits at the same place as before (teeth y 1.484..1.547, front z -0.087).
const BROW = { x: 0.0366, y: 1.6320, z: -0.1064, w: 0.050, h: 0.014, yaw: 0.30 };
const MOUTH = { x: 0, y: 1.5125, z: -0.1038, w: 0.060, h: 0.054 };

export class NpcFace {
  constructor(actor) {
    this.actor = actor;
    this.group = new THREE.Group(); this.group.name = 'NpcFace';
    const mk = (w, h, map) => {
      const mat = new THREE.MeshBasicMaterial({ map, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
      const geo = new THREE.PlaneGeometry(w, h); geo.rotateY(Math.PI);           // face forward (-z at rest)
      const m = new THREE.Mesh(geo, mat); m.matrixAutoUpdate = false; m.frustumCulled = false; m.renderOrder = 4;
      this.group.add(m); return m;
    };
    const bt = browTexture();
    this.browL = mk(BROW.w, BROW.h, bt);   // world x > 0 (character's left brow)
    this.browR = mk(BROW.w, BROW.h, bt);   // world x < 0
    this.mouth = mk(MOUTH.w, MOUTH.h, mouthTexture());
    this.mouth.visible = false;
    this.terror = 0; this.pain = 0; this.open = 0; this.t = 0;
    this._bone = null; this._idx = -1; this._sk = null;
    this._M = new THREE.Matrix4(); this._Bi = new THREE.Matrix4(); this._B = new THREE.Matrix4();
    this._T = new THREE.Matrix4(); this._Ry = new THREE.Matrix4(); this._Rz = new THREE.Matrix4(); this._S = new THREE.Matrix4(); this._Out = new THREE.Matrix4(); this._Out2 = new THREE.Matrix4();
  }
  _bind() {
    const a = this.actor;
    const sk = a && a.skinMesh && a.skinMesh.skeleton;
    const hb = a && a.binding && a.binding.bones && a.binding.bones.head;
    if (!sk || !hb || !sk.boneInverses) return false;
    const i = sk.bones.indexOf(hb); if (i < 0) return false;
    this._bone = hb; this._idx = i; this._sk = sk;
    this._Bi.copy(a.skinMesh.bindMatrixInverse); this._B.copy(a.skinMesh.bindMatrix);
    return true;
  }
  _headMatrix(out) {
    this._bone.updateWorldMatrix(true, false);
    return out.copy(this._Bi).multiply(this._bone.matrixWorld).multiply(this._sk.boneInverses[this._idx]).multiply(this._B);
  }
  update(dt, gaze = null) {
    dt = clamp(+dt || 0, 0, 0.05); this.t += dt;
    if (!this._bone && !this._bind()) return;
    this.terror = clamp(this.terror, 0, 1); this.pain = clamp(this.pain, 0, 1);
    const T = this.terror, P = this.pain, dead = !!this.actor.dead;
    const M = this._headMatrix(this._M);
    // mouth opens with terror (screaming), a little with pain
    const openT = dead ? 0 : clamp(T * 0.95 + P * 0.30, 0, 1);
    this.open += (openT - this.open) * (1 - Math.exp(-dt * (openT > this.open ? 16 : 5)));
    const showMouth = this.open > 0.07;
    this.mouth.visible = showMouth;
    if (showMouth) {
      const sy = 0.26 + 0.74 * this.open, sx = 0.84 + 0.16 * this.open;
      const jit = (Math.sin(this.t * 37) * 0.5 + Math.sin(this.t * 51.3) * 0.5) * 0.035 * T;
      this._T.makeTranslation(MOUTH.x + jit * 0.004, MOUTH.y - 0.004 * (this.open - 0.5), MOUTH.z - 0.001);
      this._Rz.makeRotationZ(jit);
      this._S.makeScale(sx, sy, 1);
      this._Out.multiplyMatrices(M, this._T).multiply(this._Rz).multiply(this._S);
      this.mouth.matrix.copy(this._Out); this.mouth.matrixWorldNeedsUpdate = true;
    }
    // brows: raised + inner ends up, trembling at high terror
    for (const sign of [1, -1]) {
      const m = sign > 0 ? this.browL : this.browR;
      const trem = Math.sin(this.t * 43 + sign) * 0.35 * T;
      const lift = 0.002 + 0.0115 * T + 0.003 * P + trem * 0.0016;
      const tilt = sign * (0.07 + 0.38 * T + 0.10 * P + trem * 0.05);     // inner end up
      m.visible = !dead;
      this._T.makeTranslation(sign * BROW.x, BROW.y + lift, BROW.z - 0.0015 * T);
      this._Ry.makeRotationY(-sign * BROW.yaw);
      this._Rz.makeRotationZ(tilt);
      this._Out.multiplyMatrices(M, this._T).multiply(this._Ry).multiply(this._Rz);
      m.matrix.copy(this._Out); m.matrixWorldNeedsUpdate = true;
    }
    if (gaze && gaze.setWide) gaze.setWide(dead ? 0 : T);
  }
  summary() {
    return { terror: +this.terror.toFixed(2), pain: +this.pain.toFixed(2), mouthOpen: +this.open.toFixed(2), mouthVisible: !!this.mouth.visible,
      browLiftM: +(0.002 + 0.0115 * this.terror + 0.003 * this.pain).toFixed(4), bound: !!this._bone };
  }
}
