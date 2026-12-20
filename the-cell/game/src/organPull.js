// src/organPull.js — v21: reach into an open deep wound and pull the organs out.
//
//  * openings: a deep knife stab (blade >= 11 cm or one that touched an organ) or a knife slash
//    across the head / chest / belly (a sliced stomach line; a big gaping cut counts as a torn-open
//    lower half) opens a wound cavity at that spot. The cavity follows the body through the ragdoll.
//  * reach in: put a bare hand (grip / squeeze) at the opening and the hand goes inside.
//  * pull: move the hand away from the wound. Every pull lets one random organ come out; the organ
//    picked is weighted by how close it sits to that opening, so a cut low on the stomach gives a
//    much higher chance of the intestines first.
//  * intestines: a magician's snake rope. Every pull lets out more rope (5.5 m in total) until the
//    end comes free. Let go and the rope hangs out of the wound; grab again to keep pulling.
//  * sounds: wet squelches, suction pops and synthesized pain voices (groans, whimpers, screams).
//  * expression: terror / pain values that the face overlay (npcFace.js) and the wide eyes
//    (npcGaze.js) read while the organ comes out.

import * as THREE from 'three';

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

const ORGAN_COL = {
  heart: 0x7e1c22, lung: 0xd98d95, liver: 0x6b2a24, stomach: 0xc98a7e, spleen: 0x5c2440,
  kidney: 0x8a3b2c, urinary_bladder: 0xc7a078, brain: 0xd8a8a4, tongue: 0xb5525b, small_intestine: 0xd0837c
};
const ROPE_TOTAL_M = 5.5;          // how much intestine keeps coming before the end frees
const ROPE_R0 = 0.30;              // rope length that is out as soon as the hand is inside
const ROPE_GAIN = 1.35;            // rope metres out per metre the hand is pulled away
const REACH_EXTRA = 0.085;         // hand knuckle may be this far outside the wound rim

// ------------------------------------------------------------------ pain / gore sounds (WebAudio, synthesized)
class PainAudio {
  constructor() {
    this.ctx = null; this.master = null; this.noise = null;
    this.hook = null;     // v25: { squelch, pop, voice } -> real recordings; each returns true when handled
    this.log = [];
    this.stats = { squelch: 0, pop: 0, groan: 0, whimper: 0, scream: 0 };
  }
  setCtx(ctx) { this.ctx = ctx || null; if (!ctx) { this.master = null; return; } this._ensure(); }
  _ensure() {
    const ctx = this.ctx; if (!ctx) return false;
    try {
      if (!this.master) { this.master = ctx.createGain(); this.master.gain.value = 0.85; this.master.connect(ctx.destination); }
      if (!this.noise) {
        const len = Math.floor(ctx.sampleRate * 1.0); const b = ctx.createBuffer(1, len, ctx.sampleRate); const d = b.getChannelData(0);
        for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
        this.noise = b;
      }
      return true;
    } catch (e) { return false; }
  }
  _note(name) { this.stats[name] = (this.stats[name] || 0) + 1; if (this.log.length > 80) this.log.shift(); this.log.push(name); }
  // wet tissue squelch: band-passed noise sweeping up then down + a low gurgle
  squelch(scale = 1) {
    this._note('squelch');
    if (this.hook && this.hook.squelch && this.hook.squelch(scale)) return;
    const ctx = this.ctx; if (!ctx || !this._ensure()) return;
    try {
      const t0 = ctx.currentTime + 0.005, dur = 0.20 + Math.random() * 0.16;
      const src = ctx.createBufferSource(); src.buffer = this.noise; src.loop = true; src.playbackRate.value = 0.8 + Math.random() * 0.5;
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 2.6 + Math.random() * 2.2;
      const f0 = 320 + Math.random() * 180, f1 = 950 + Math.random() * 650, f2 = 300 + Math.random() * 150;
      bp.frequency.setValueAtTime(f0, t0); bp.frequency.exponentialRampToValueAtTime(f1, t0 + dur * 0.42); bp.frequency.exponentialRampToValueAtTime(f2, t0 + dur);
      const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t0); g.gain.linearRampToValueAtTime(0.5 * scale, t0 + 0.03); g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      src.connect(bp); bp.connect(g); g.connect(this.master); src.start(t0); src.stop(t0 + dur + 0.02);
      // low gurgle bubble
      const o = ctx.createOscillator(); o.type = 'sine'; const og = ctx.createGain(); const og2 = ctx.createGain();
      const b0 = 62 + Math.random() * 30;
      o.frequency.setValueAtTime(b0, t0); o.frequency.linearRampToValueAtTime(b0 * (1.5 + Math.random() * 0.8), t0 + dur * 0.5); o.frequency.linearRampToValueAtTime(b0 * 0.85, t0 + dur);
      og.gain.setValueAtTime(0.0001, t0); og.gain.linearRampToValueAtTime(0.3 * scale, t0 + 0.04); og.gain.exponentialRampToValueAtTime(0.0001, t0 + dur * 0.9);
      o.connect(og); og.connect(this.master); o.start(t0); o.stop(t0 + dur);
      // second, smaller suck layer
      const n2 = ctx.createBufferSource(); n2.buffer = this.noise; n2.loop = true; n2.playbackRate.value = 1.3;
      const f2b = ctx.createBiquadFilter(); f2b.type = 'lowpass'; f2b.frequency.value = 420;
      const g2 = ctx.createGain(); g2.gain.setValueAtTime(0.0001, t0); g2.gain.linearRampToValueAtTime(0.22 * scale, t0 + dur * 0.5); g2.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      n2.connect(f2b); f2b.connect(g2); g2.connect(this.master); n2.start(t0); n2.stop(t0 + dur + 0.02);
    } catch (e) { /* sound never breaks the game */ }
  }
  // wet suction pop when something tears free
  pop() {
    this._note('pop');
    if (this.hook && this.hook.pop && this.hook.pop()) return;
    const ctx = this.ctx; if (!ctx || !this._ensure()) return;
    try {
      const t0 = ctx.currentTime + 0.005;
      const n = ctx.createBufferSource(); n.buffer = this.noise; n.playbackRate.value = 1.1;
      const hp = ctx.createBiquadFilter(); hp.type = 'bandpass'; hp.frequency.setValueAtTime(1500, t0); hp.frequency.exponentialRampToValueAtTime(420, t0 + 0.12); hp.Q.value = 1.6;
      const ng = ctx.createGain(); ng.gain.setValueAtTime(0.55, t0); ng.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.16);
      n.connect(hp); hp.connect(ng); ng.connect(this.master); n.start(t0); n.stop(t0 + 0.18);
      const o = ctx.createOscillator(); o.type = 'sine'; const og = ctx.createGain();
      o.frequency.setValueAtTime(190, t0); o.frequency.exponentialRampToValueAtTime(52, t0 + 0.13);
      og.gain.setValueAtTime(0.4, t0); og.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.15);
      o.connect(og); og.connect(this.master); o.start(t0); o.stop(t0 + 0.16);
    } catch (e) { /* ignore */ }
  }
  // strained voice: sawtooth + tremolo through vowel formants + breath noise
  // kind: 'groan' | 'whimper' | 'scream'
  voice(kind = 'groan', level = 1) {
    const nm = kind === 'scream' ? 'scream' : kind === 'whimper' ? 'whimper' : 'groan';
    this._note(nm);
    if (this.hook && this.hook.voice && this.hook.voice(kind, level)) return;
    const ctx = this.ctx; if (!ctx || !this._ensure()) return;
    try {
      const t0 = ctx.currentTime + 0.01;
      const dur = kind === 'scream' ? 0.62 + Math.random() * 0.25 : kind === 'whimper' ? 0.32 + Math.random() * 0.16 : 0.85 + Math.random() * 0.45;
      const base = kind === 'scream' ? 225 + Math.random() * 35 : kind === 'whimper' ? 175 + Math.random() * 25 : 102 + Math.random() * 26;
      const out = ctx.createGain(); out.gain.value = clamp(level, 0.3, 1.2) * (kind === 'scream' ? 0.62 : kind === 'whimper' ? 0.4 : 0.48); out.connect(this.master);
      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, t0); env.gain.linearRampToValueAtTime(1, t0 + (kind === 'scream' ? 0.035 : 0.09));
      env.gain.setValueAtTime(1, t0 + dur * 0.45); env.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      env.connect(out);
      // strained source with pitch fall and shiver
      const src = ctx.createOscillator(); src.type = 'sawtooth';
      src.frequency.setValueAtTime(base * (kind === 'groan' ? 1.22 : 1.1), t0);
      src.frequency.linearRampToValueAtTime(base * (kind === 'whimper' ? 1.12 : 0.86), t0 + dur * 0.55);
      src.frequency.linearRampToValueAtTime(base * (kind === 'scream' ? 0.82 : 0.62), t0 + dur);
      const lfo = ctx.createOscillator(); lfo.type = 'sine'; lfo.frequency.value = 5.2 + Math.random() * 3.2;
      const lg = ctx.createGain(); lg.gain.value = base * (kind === 'scream' ? 0.05 : 0.03);
      lfo.connect(lg); lg.connect(src.frequency);
      const trem = ctx.createOscillator(); trem.type = 'sine'; trem.frequency.value = 7.5 + Math.random() * 3.5;
      const tg = ctx.createGain(); tg.gain.value = 0.16; const vca = ctx.createGain(); vca.gain.value = 0.86;
      trem.connect(tg); tg.connect(vca.gain);
      const F = kind === 'scream'
        ? [[830, 6, 1.0], [1380, 7, 0.72], [2900, 9, 0.5]]
        : kind === 'whimper' ? [[430, 5, 1.0], [1150, 7, 0.5], [2600, 9, 0.2]]
          : [[520, 5, 1.0], [980, 6, 0.55], [2400, 9, 0.22]];
      for (const [f, q, g] of F) {
        const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = q; bp.frequency.value = f * (0.93 + Math.random() * 0.12);
        const gg = ctx.createGain(); gg.gain.value = g * 1.3;
        src.connect(bp); bp.connect(gg); gg.connect(vca);
      }
      vca.connect(env);
      // breath / rasp
      const nz = ctx.createBufferSource(); nz.buffer = this.noise; nz.loop = true; nz.playbackRate.value = 0.9 + Math.random() * 0.2;
      const nf = ctx.createBiquadFilter(); nf.type = 'bandpass'; nf.frequency.value = kind === 'scream' ? 1950 : 880; nf.Q.value = 0.9;
      const ng = ctx.createGain(); ng.gain.value = kind === 'scream' ? 0.5 : 0.24;
      nz.connect(nf); nf.connect(ng); ng.connect(env);
      src.start(t0); lfo.start(t0); trem.start(t0); nz.start(t0);
      src.stop(t0 + dur + 0.03); lfo.stop(t0 + dur + 0.03); trem.stop(t0 + dur + 0.03); nz.stop(t0 + dur + 0.03);
    } catch (e) { /* ignore */ }
  }
}

// ------------------------------------------------------------------ organ pulling
export class OrganPull {
  constructor(actor) {
    this.actor = actor;
    this.scene = actor.scene;
    this.time = 0;
    this.openings = [];
    this.nextId = 1;
    this.removed = {};              // organ part id -> { organ, name, t, opening }
    this.active = null;             // { hand, opening, type: 'rope' | 'organ', item, ... }
    this.getHand = () => null;      // main sets this: (k) => { pos: {x,y,z}, weapon } | null
    this.sound = new PainAudio();
    this.log = [];
    this.stats = { openings: 0, grabs: 0, organsOut: 0, ropesDone: 0 };
    this.terror = 0;                // 0..1 (horrified / petrified, read by the face overlay)
    this.terrorHold = 0;
    this.pain = 0;                  // 0..1 (sustained grimace after organs have been taken)
    this.onEvent = null;
    this.templates = {};            // organ part id -> { geo, radius }
    this.ropes = {};                // opening id -> rope state
    this.dropped = [];              // loose organ meshes / finished ropes on the floor
    this.soundT = 0.5;
    this._v = new THREE.Vector3(); this._v2 = new THREE.Vector3(); this._v3 = new THREE.Vector3();
    this._q = new THREE.Quaternion(); this._zAxis = new THREE.Vector3(0, 0, 1);
    this._cavityTex = null; this._cavityGeo = null; this._ropeMat = null; this._organMats = {};
    const org = actor.anatomy && actor.anatomy.organs ? actor.anatomy.organs : [];
    const ip = org.findIndex((p) => p.organ === 'small_intestine');
    this.intestinePid = ip >= 0 ? ip : 11;
  }

  // ---------------------------------------------------------------- setup helpers
  setCtx(ctx) { this.sound.setCtx(ctx); }
  say(type, data = {}) {
    if (this.log.length > 120) this.log.shift();
    this.log.push({ t: +this.time.toFixed(2), type, ...data });
    if (this.onEvent) { try { this.onEvent({ type, ...data }); } catch (e) { /* UI never breaks a pull */ } }
  }
  isRemoved(partId) { return !!this.removed[partId]; }
  _floor() { try { return typeof this.actor.floorY === 'function' ? (this.actor.floorY(0, 0) || 0) : 0; } catch (e) { return 0; } }

  // ---------------------------------------------------------------- openings (open deep wounds)
  _cavityTexture() {
    if (this._cavityTex) return this._cavityTex;
    const cv = document.createElement('canvas'); cv.width = cv.height = 128; const c = cv.getContext('2d');
    c.clearRect(0, 0, 128, 128);
    // torn skin rim
    const rim = c.createRadialGradient(64, 64, 22, 64, 64, 62);
    rim.addColorStop(0.0, 'rgba(70, 6, 8, 0.98)'); rim.addColorStop(0.55, 'rgba(120, 14, 14, 0.95)');
    rim.addColorStop(0.82, 'rgba(150, 30, 26, 0.8)'); rim.addColorStop(1.0, 'rgba(150, 40, 34, 0)');
    c.fillStyle = rim; c.beginPath();
    for (let i = 0; i <= 40; i++) { const a = i / 40 * Math.PI * 2; const r = 50 + Math.sin(a * 5 + 1) * 8 + Math.sin(a * 9) * 4; const x = 64 + Math.cos(a) * r, y = 64 + Math.sin(a) * r * 0.82; if (i === 0) c.moveTo(x, y); else c.lineTo(x, y); }
    c.closePath(); c.fill();
    // dark cavity
    const cav = c.createRadialGradient(64, 60, 4, 64, 64, 40);
    cav.addColorStop(0.0, 'rgba(6, 0, 0, 1)'); cav.addColorStop(0.6, 'rgba(22, 2, 3, 0.98)'); cav.addColorStop(0.9, 'rgba(56, 8, 10, 0.9)'); cav.addColorStop(1.0, 'rgba(70, 10, 12, 0)');
    c.fillStyle = cav; c.beginPath(); c.ellipse(64, 64, 38, 30, 0.2, 0, Math.PI * 2); c.fill();
    // wet inner glints
    c.fillStyle = 'rgba(180, 70, 60, 0.35)'; c.beginPath(); c.ellipse(52, 54, 9, 5, -0.4, 0, Math.PI * 2); c.fill();
    const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
    this._cavityTex = tex; return tex;
  }
  _makeCavity(o) {
    if (!this._cavityGeo) this._cavityGeo = new THREE.PlaneGeometry(1, 1);
    const mat = new THREE.MeshBasicMaterial({ map: this._cavityTexture(), transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 });
    const m = new THREE.Mesh(this._cavityGeo, mat); m.name = 'wound_cavity'; m.renderOrder = 3; m.frustumCulled = false;
    m.visible = false; this.scene.add(m); o.cavity = m;
  }
  _addOpening({ part, kind, restLocal, uv, mPerUv, pointW, outwardW, depthM, cutLenM = 0 }) {
    const fx = this.actor.skinFx; const bm = fx && fx._boneMatrix ? fx._boneMatrix(part) : null; if (!bm) return null;
    const rest = new THREE.Vector3(restLocal.x, restLocal.y, restLocal.z);
    const rad = kind === 'slash' ? clamp(0.055 + 0.42 * cutLenM, 0.06, 0.18) : clamp(0.042 + 0.13 * depthM, 0.042, 0.085);
    const torn = kind === 'slash' && cutLenM >= 0.20;
    for (const o of this.openings) {
      if (o.part !== part || o.rest.distanceTo(rest) > 0.075) continue;
      // same wound: deepen / widen it
      o.depthM = Math.max(o.depthM, depthM); o.radius = Math.max(o.radius, rad); o.torn = o.torn || torn;
      o.cutLenM = Math.max(o.cutLenM, cutLenM); o.lastT = this.time;
      return o;
    }
    const restOut = new THREE.Vector3(outwardW.x, outwardW.y, outwardW.z).transformDirection(bm.inv).normalize();
    const o = {
      id: this.nextId++, part, kind, rest, restArr: [rest.x, rest.y, rest.z], restOut,
      world: new THREE.Vector3().copy(pointW), normal: new THREE.Vector3(outwardW.x, outwardW.y, outwardW.z).normalize(),
      radius: rad, depthM, cutLenM, torn, uv: uv ? { u: uv.u, v: uv.v } : null, mPerUv: mPerUv || 0.01,
      lowBias: part === 'pelvis' && rest.y <= 1.015, reach: rad + REACH_EXTRA,
      born: this.time, lastT: this.time, bm, cavity: null, rope: null
    };
    if (uv && uv.u != null) o.uv = { u: uv.u, v: uv.v };
    this._makeCavity(o); this._updateOpening(o);
    this.openings.push(o); this.stats.openings++;
    this.say('opening', { part, kind, radiusM: +rad.toFixed(3), torn, lowBias: o.lowBias, openingId: o.id });
    return o;
  }
  // knife stab: blade >= 11 cm, or any stab whose blade touched an organ
  fromStab({ part, point, dir, bladeLength = 0, organHits = [], frame }) {
    if (!(part === 'head' || part === 'chest' || part === 'pelvis')) return null;
    if (!frame || !frame.restLocal) return null;
    if (!(bladeLength >= 0.11 || (organHits && organHits.length))) return null;
    return this._addOpening({ part, kind: 'stab', restLocal: frame.restLocal, uv: frame.uv, mPerUv: frame.mPerUv, pointW: point, outwardW: frame.normalWorld || dir.clone().negate(), depthM: bladeLength, cutLenM: 0 });
  }
  // knife slash across the head / chest / belly (cut length >= 9 cm); a line across the stomach counts
  fromSlash({ part, point, cutLengthM = 0, frame }) {
    if (!(part === 'head' || part === 'chest' || part === 'pelvis')) return null;
    if (!frame || !frame.restLocal || cutLengthM < 0.09) return null;
    return this._addOpening({ part, kind: 'slash', restLocal: frame.restLocal, uv: frame.uv, mPerUv: frame.mPerUv, pointW: point, outwardW: frame.normalWorld, depthM: 0.05 + 0.3 * cutLengthM, cutLenM: cutLengthM });
  }
  _updateOpening(o) {
    const fx = this.actor.skinFx; const bm = fx && fx._boneMatrix ? fx._boneMatrix(o.part) : null; if (!bm) return;
    o.bm = bm;
    o.world.copy(o.rest).applyMatrix4(bm.M);
    o.normal.copy(o.restOut).transformDirection(bm.M).normalize();
    if (o.cavity) {
      o.cavity.visible = true;
      o.cavity.position.copy(o.world).addScaledVector(o.normal, 0.0045);
      this._q.setFromUnitVectors(this._zAxis, o.normal); o.cavity.quaternion.copy(this._q);
      const s = o.radius * 2.6;
      o.cavity.scale.set(s * (o.torn ? 1.35 : 1.0), s * (o.torn ? 1.05 : 0.84), 1);
    }
  }

  // ---------------------------------------------------------------- organ picking (random, weighted by location)
  _pickOrgan(o) {
    const a = this.actor, organs = a.anatomy.organs;
    let pool;
    if (o.part === 'head') pool = ['brain', 'tongue'];
    else if (o.part === 'chest') pool = ['heart', 'lung'];
    else pool = ['liver', 'stomach', 'spleen', 'kidney', 'urinary_bladder', 'small_intestine'];
    const cands = [];
    for (let pid = 0; pid < organs.length; pid++) {
      const p = organs[pid];
      if (pool.indexOf(p.organ) < 0) continue;
      if (this.removed[pid]) continue;
      const kind = p.organ === 'small_intestine' ? 'rope' : 'organ';
      const bb = p.bbox; let d2 = 0;
      for (let i = 0; i < 3; i++) { const v = o.restArr[i], lo = bb[0][i], hi = bb[1][i]; const dd = v < lo ? lo - v : (v > hi ? v - hi : 0); d2 += dd * dd; }
      const d = Math.sqrt(d2);
      let w = 1 / (0.05 + 35 * d * d);                        // nearer organs come out first much more often
      if (p.side === 'left' || p.side === 'right') {          // an opening on one side favours that side's organ
        const left = o.restArr[0] < 0;
        if (Math.abs(o.restArr[0]) > 0.02) w *= ((p.side === 'left') === left) ? 2.1 : 0.55;
      }
      if (kind === 'rope') w *= o.lowBias ? 6.5 : 0.5;        // cut low on the stomach -> intestines first
      cands.push({ pid, p, kind, w });
    }
    if (!cands.length) return null;
    let tot = 0; for (const c of cands) tot += c.w;
    let r = Math.random() * tot, pick = cands[cands.length - 1];
    for (const c of cands) { r -= c.w; if (r <= 0) { pick = c; break; } }
    const p = pick.p;
    const nm = (p.side === 'left' ? 'Left ' : p.side === 'right' ? 'Right ' : '') + (p.organName || p.name || p.organ);
    return { partId: pick.pid, organ: p.organ, name: nm, kind: pick.kind, prob: +(pick.w / tot).toFixed(3) };
  }
  // probabilities for a test / HUD: weight of each organ for this opening
  odds(o) {
    const a = this.actor, organs = a.anatomy.organs;
    let pool;
    if (o.part === 'head') pool = ['brain', 'tongue'];
    else if (o.part === 'chest') pool = ['heart', 'lung'];
    else pool = ['liver', 'stomach', 'spleen', 'kidney', 'urinary_bladder', 'small_intestine'];
    const out = {}; let tot = 0;
    for (let pid = 0; pid < organs.length; pid++) {
      const p = organs[pid]; if (pool.indexOf(p.organ) < 0 || this.removed[pid]) continue;
      const bb = p.bbox; let d2 = 0;
      for (let i = 0; i < 3; i++) { const v = o.restArr[i], lo = bb[0][i], hi = bb[1][i]; const dd = v < lo ? lo - v : (v > hi ? v - hi : 0); d2 += dd * dd; }
      let w = 1 / (0.05 + 35 * d2);
      if (p.side === 'left' || p.side === 'right') { const left = o.restArr[0] < 0; if (Math.abs(o.restArr[0]) > 0.02) w *= ((p.side === 'left') === left) ? 2.1 : 0.55; }
      if (p.organ === 'small_intestine') w *= o.lowBias ? 6.5 : 0.5;
      const key = p.organ + (p.side === 'left' ? '_L' : p.side === 'right' ? '_R' : '');
      out[key] = (out[key] || 0) + w; tot += w;
    }
    for (const k in out) out[k] = +(out[k] / tot).toFixed(3);
    return out;
  }

  // ---------------------------------------------------------------- organ templates (blob geometry from NPC_Organs)
  _template(partId) {
    if (this.templates[partId]) return this.templates[partId];
    const a = this.actor, om = a.organMesh, organTri = a.anatomy && a.anatomy.organTri;
    if (!om || !organTri) return null;
    const g = om.geometry, pos = g.attributes.position, idx = g.index;
    const map = new Map(), P = [], I = [];
    for (let t = 0; t < organTri.length; t++) {
      if (organTri[t] !== partId) continue;
      for (let k = 0; k < 3; k++) {
        const i = idx ? idx.getX(t * 3 + k) : t * 3 + k;
        let n = map.get(i);
        if (n === undefined) {
          n = P.length / 3; map.set(i, n);
          P.push(pos.getX(i), pos.getY(i), pos.getZ(i));
        }
        I.push(n);
      }
    }
    if (I.length < 12) return null;
    let cx = 0, cy = 0, cz = 0; const nv = P.length / 3;
    for (let i = 0; i < P.length; i += 3) { cx += P[i]; cy += P[i + 1]; cz += P[i + 2]; }
    cx /= nv; cy /= nv; cz /= nv;
    let rad = 0.02;
    for (let i = 0; i < P.length; i += 3) { P[i] -= cx; P[i + 1] -= cy; P[i + 2] -= cz; const r = Math.hypot(P[i], P[i + 1], P[i + 2]); if (r > rad) rad = r; }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
    geo.setIndex(I); geo.computeVertexNormals();
    const tpl = { geo, radius: rad };
    this.templates[partId] = tpl; return tpl;
  }
  _organMaterial(organ) {
    if (this._organMats[organ]) return this._organMats[organ];
    const m = new THREE.MeshStandardMaterial({ color: ORGAN_COL[organ] || 0xb05555, roughness: 0.3, metalness: 0.0, emissive: new THREE.Color(ORGAN_COL[organ] || 0xb05555).multiplyScalar(0.10) });
    this._organMats[organ] = m; return m;
  }
  _makeOrganMesh(item) {
    const tpl = this._template(item.partId); if (!tpl) return null;
    const mesh = new THREE.Mesh(tpl.geo, this._organMaterial(item.organ));
    mesh.name = 'pulled_' + item.organ; mesh.frustumCulled = false; mesh.castShadow = false; mesh.receiveShadow = false;
    mesh.scale.setScalar(1.12);
    this.scene.add(mesh);
    return mesh;
  }
  _ropeMaterial() {
    if (this._ropeMat) return this._ropeMat;
    this._ropeMat = new THREE.MeshStandardMaterial({ color: 0xd0837c, roughness: 0.3, metalness: 0.0, emissive: 0x2a0808, emissiveIntensity: 0.35 });
    return this._ropeMat;
  }
  _dropOrgan(mesh, x, z, radius) {
    if (!mesh) return;
    const fy = this._floor() + (radius || 0.04) * 0.55;
    // keep it inside the cell and above the floor
    mesh.position.set(clamp(x, -2.3, 2.3), fy, clamp(z, -2.5, 2.5));
    mesh.rotation.set(Math.random() * 0.6, Math.random() * 6.28, Math.random() * 0.6);
    this.dropped.push(mesh);
  }

  // ---------------------------------------------------------------- grabbing / pulling
  tryGrab(k) {
    if (this.active) return false;
    const h = this.getHand(k); if (!h || h.weapon !== 'fist') return false;
    const hp = h.pos; let best = null, bestScore = 0.0001;
    for (const o of this.openings) {
      const d = Math.hypot(hp.x - o.world.x, hp.y - o.world.y, hp.z - o.world.z);
      let score = o.reach - d;                                // positive = hand is at the wound mouth
      let atRope = false;
      const r = this.ropes[o.id];
      if (r && r.state === 'hanging') {
        const dr = Math.hypot(hp.x - r.floor.x, hp.y - (this._floor() + 0.05), hp.z - r.floor.z);
        if (0.20 - dr > score) { score = 0.20 - dr; atRope = true; }
      }
      if (score > bestScore) { bestScore = score; best = { o, atRope }; }
    }
    if (!best) return false;
    return this._begin(k, best.o, best.atRope);
  }
  _ensureRope(o) {
    let r = this.ropes[o.id];
    if (r) return r;
    const mesh = new THREE.Mesh(new THREE.BufferGeometry(), this._ropeMaterial());
    mesh.name = 'pulled_intestine'; mesh.frustumCulled = false; this.scene.add(mesh);
    r = this.ropes[o.id] = {
      mesh, extracted: ROPE_R0, total: ROPE_TOTAL_M, state: 'pulling',
      floor: { x: o.world.x, z: o.world.z + 0.1 }, phase: Math.random() * 6.28,
      item: { partId: this.intestinePid, organ: 'small_intestine', name: 'Small intestine', kind: 'rope' }
    };
    return r;
  }
  _begin(k, o, atRope) {
    const r = this.ropes[o.id];
    if (r && (r.state === 'pulling' || r.state === 'hanging')) {
      // keep pulling the same intestine
      r.state = 'pulling';
      const hp = this.getHand(k).pos;
      this.active = { hand: k, opening: o, type: 'rope', item: r.item, prevD: Math.hypot(hp.x - o.world.x, hp.y - o.world.y, hp.z - o.world.z), pullAccum: Math.max(0, (r.extracted - ROPE_R0) / ROPE_GAIN), startT: this.time };
      this.sound.squelch(1.1); this.terrorHold = 1.2; this.stats.grabs++;
      this.say('reach', { openingId: o.id, hand: k, organ: 'small_intestine', resume: true, extractedM: +r.extracted.toFixed(2) });
      return true;
    }
    const item = this._pickOrgan(o);
    if (!item) { this.say('empty', { openingId: o.id }); return false; }
    if (item.kind === 'rope') {
      const rr = this._ensureRope(o);
      const hp = this.getHand(k).pos;
      rr.extracted = ROPE_R0; rr.state = 'pulling'; rr.floor = { x: hp.x, z: hp.z };
      this.active = { hand: k, opening: o, type: 'rope', item: rr.item, prevD: Math.hypot(hp.x - o.world.x, hp.y - o.world.y, hp.z - o.world.z), pullAccum: 0, startT: this.time, prob: item.prob };
      this._rebuildRope(rr, o, this._v2.set(hp.x, hp.y, hp.z), true);
    } else {
      const mesh = this._makeOrganMesh(item);
      if (!mesh) return false;
      mesh.position.copy(o.world).addScaledVector(o.normal, 0.01);
      this.active = { hand: k, opening: o, type: 'organ', item, mesh, out: false, removed: false, radius: this._template(item.partId).radius * 1.12, prevD: null, pullAccum: 0, startT: this.time, slide: 0, prob: item.prob };
    }
    this.stats.grabs++; this.terrorHold = 1.2;
    this.sound.squelch(1.15); this.sound.voice('groan', 0.9);
    this.say('reach', { openingId: o.id, hand: k, organ: item.organ, name: item.name, prob: item.prob, lowBias: o.lowBias });
    return true;
  }
  release(k) {
    const a = this.active; if (!a || (k && a.hand !== k)) return false;
    const o = a.opening;
    if (a.type === 'rope') {
      const r = this.ropes[o.id];
      if (r) {
        const done = r.extracted >= r.total - 1e-3;
        r.state = done ? 'hanging' : 'hanging';
        const hp = this.getHand(a.hand);
        if (hp) r.floor = { x: clamp(hp.pos.x, -2.3, 2.3), z: clamp(hp.pos.z, -2.5, 2.5) };
        this._rebuildRope(r, o, null, false);
        if (done) this.dropped.push(r.mesh);
      }
      this.sound.squelch(0.9); this.terrorHold = Math.max(this.terrorHold, 1.8);
      this.say('release', { hand: a.hand, organ: 'small_intestine', extractedM: r ? +r.extracted.toFixed(2) : null });
    } else {
      if (!a.out) { a.out = true; if (!a.removed) { a.removed = true; this._finishOrgan(a); } }
      this._dropOrgan(a.mesh, a.mesh.position.x, a.mesh.position.z, a.radius);
      this.sound.pop();
      this.say('release', { hand: a.hand, organ: a.item.organ, name: a.item.name });
    }
    this.active = null;
    return true;
  }
  _finishOrgan(a) {
    const item = a.item, o = a.opening;
    this.removed[item.partId] = { organ: item.organ, name: item.name, t: +this.time.toFixed(2), opening: o.id };
    this.stats.organsOut++;
    this._applyBodyEffect(item, o);
    this.sound.pop(); this.sound.squelch(1.2); this.sound.voice('scream', 1.1);
    this.terrorHold = Math.max(this.terrorHold, 2.8);
    this.say('organ-out', { organ: item.organ, name: item.name, partId: item.partId, openingId: o.id });
  }
  _finishRope(o, r, a) {
    r.state = 'hanging';
    const item = r.item;
    this.removed[item.partId] = { organ: 'small_intestine', name: item.name, t: +this.time.toFixed(2), opening: o.id };
    this.stats.organsOut++; this.stats.ropesDone++;
    this._applyBodyEffect(item, o);
    this.sound.pop(); this.sound.squelch(1.0); this.sound.voice('scream', 1.2);
    this.terrorHold = Math.max(this.terrorHold, 2.6);
    const hp = this.getHand(a.hand);
    if (hp) r.floor = { x: clamp(hp.pos.x, -2.3, 2.3), z: clamp(hp.pos.z, -2.5, 2.5) };
    this._rebuildRope(r, o, null, false);
    this.say('organ-out', { organ: 'small_intestine', name: 'Small intestine (full length)', partId: item.partId, openingId: o.id, lengthM: r.total });
    this.active = null;
  }
  _applyBodyEffect(item, o) {
    const actor = this.actor, rule = (actor.anatomy.groups && actor.anatomy.groups[item.organ]) || {};
    const B = actor.rig && actor.rig.body ? actor.rig.body.B : null;
    if (B) { B.pain = 1; B.internal = Math.min(0.14, (B.internal || 0) + Math.max(0.012, (rule.internal || 0) * 1.3)); }
    // the organ stump bleeds hard: add a real bleeding wound at the opening
    try {
      if (actor.bloodFlow && o.uv) {
        actor.bloodFlow.addWound({
          kind: 'avulsion', part: o.part, restLocal: { x: o.rest.x, y: o.rest.y, z: o.rest.z }, uv: o.uv, mPerUv: o.mPerUv,
          entryWorld: o.world, outwardWorld: o.normal, weaponDirWorld: o.normal, surfaceName: item.name || '',
          bleeding: { rateMLs: item.organ === 'heart' ? 2.2 : item.organ === 'liver' ? 0.9 : 0.45, kind: item.organ === 'heart' ? 'cardiac' : 'venous', vessel: (item.name || item.organ) + ' torn out', clotsAtS: 45 }
        });
      }
    } catch (e) { /* ignore */ }
    if (!actor.dead) {
      let fatalS = null;
      if (item.organ === 'heart') fatalS = 6.0; else if (item.organ === 'brain') fatalS = 2.5;
      else if (item.organ === 'lung') fatalS = 30.0; else if (rule.fatal != null) fatalS = Math.min(60, Math.max(8, rule.fatal * 1.5));
      if (fatalS != null && (!actor.fatal || fatalS < actor.fatal.remaining)) {
        actor.fatal = { organ: item.organ, name: rule.name || item.organ, structure: item.name || item.organ, cause: (rule.cause || 'organ removed') + ' (pulled out)', total: fatalS, remaining: fatalS };
      }
    }
  }

  // ---------------------------------------------------------------- intestine rope mesh
  _ropePath(o, H, extracted, held) {
    const floor = this._floor() + 0.024;
    const O = o.world;
    const d = O.distanceTo(H);
    const slack = Math.max(0, extracted - d);
    const dir = this._v.copy(O).sub(H); if (dir.lengthSq() < 1e-6) dir.set(0, 0, 1); dir.normalize();
    const side = this._v3.set(-dir.z, 0, dir.x); if (side.lengthSq() < 1e-6) side.set(1, 0, 0); side.normalize();
    const pts = [O.clone().addScaledVector(o.normal, 0.022)];
    const N = 9, ph = o._ropePhase || (o._ropePhase = Math.random() * 6.28);
    const waves = 2 + Math.min(4, Math.round(slack * 1.4));
    for (let i = 1; i <= N; i++) {
      const t = i / N, s = Math.sin(Math.PI * t);
      const p = O.clone().lerp(H, t);
      const sag = (0.025 + 0.26 * Math.min(1, slack / 1.6)) * s;
      p.y -= sag;
      const amp = (0.02 + 0.15 * Math.min(1, slack / 1.3)) * s;
      p.addScaledVector(side, Math.sin(t * Math.PI * waves + ph) * amp);
      p.y += Math.cos(t * Math.PI * (waves + 1) + ph * 1.7) * amp * 0.4;
      if (p.y < floor) p.y = floor + Math.abs(Math.sin(t * 11 + ph)) * 0.012;
      pts.push(p);
    }
    return new THREE.CatmullRomCurve3(pts);
  }
  _rebuildRope(r, o, H, held) {
    if (!H) { const fy = this._floor() + 0.024; H = new THREE.Vector3(r.floor.x, fy, r.floor.z); }
    const curve = this._ropePath(o, H, r.extracted, held);
    const seg = Math.max(18, Math.min(64, Math.round(r.extracted * 9)));
    const geo = new THREE.TubeGeometry(curve, seg, 0.021, 8, false);
    if (r.mesh.geometry) r.mesh.geometry.dispose();
    r.mesh.geometry = geo; r.mesh.visible = true;
  }

  // ---------------------------------------------------------------- per-frame update
  update(dt) {
    dt = clamp(+dt || 0, 0, 0.05);
    this.time += dt;
    for (const o of this.openings) this._updateOpening(o);
    const a = this.active;
    if (a) {
      const h = this.getHand(a.hand);
      if (!h) this.release(a.hand);
      else if (a.type === 'rope') this._updateRopePull(a, h, dt);
      else this._updateOrganPull(a, h, dt);
    }
    // expression values: terror while pulling and for a short hold after, pain grimace afterwards
    if (this.terrorHold > 0) this.terrorHold = Math.max(0, this.terrorHold - dt);
    const wantT = (this.active || this.terrorHold > 0) ? 1 : 0;
    const kT = 1 - Math.exp(-dt * (wantT > this.terror ? 9 : 1.6));
    this.terror += (wantT - this.terror) * kT;
    const nRem = Object.keys(this.removed).length;
    this.pain = clamp(0.12 + 0.26 * nRem + (this.active ? 0.25 : 0), 0, 1);
  }
  _updateRopePull(a, h, dt) {
    const o = a.opening, r = this.ropes[o.id]; if (!r) { this.active = null; return; }
    const H = this._v2.set(h.pos.x, h.pos.y, h.pos.z);
    const d = H.distanceTo(o.world);
    if (a.prevD == null) a.prevD = d;
    if (d > a.prevD) a.pullAccum += (d - a.prevD);          // pulling the hand away feeds more rope
    a.prevD = d;
    const ext = Math.min(r.total, ROPE_R0 + a.pullAccum * ROPE_GAIN);
    if (ext > r.extracted + 1e-4) { a.dExt = (a.dExt || 0) + (ext - r.extracted); r.extracted = ext; }
    r.floor.x = clamp(h.pos.x, -2.3, 2.3); r.floor.z = clamp(h.pos.z, -2.5, 2.5);
    this._rebuildRope(r, o, H, true);
    this.soundT -= dt;
    if (a.dExt > 0.04) {
      a.squelchT = (a.squelchT == null ? 0 : a.squelchT) - dt;
      if (a.squelchT <= 0) { this.sound.squelch(1.0 + Math.min(0.5, a.dExt)); a.squelchT = 0.17 + Math.random() * 0.13; a.dExt = 0; }
    }
    if (this.soundT <= 0) { this._painVoice(); this.soundT = 0.55 + Math.random() * 0.5; }
    if (r.extracted >= r.total - 1e-3) this._finishRope(o, r, a);
  }
  _updateOrganPull(a, h, dt) {
    const o = a.opening, mesh = a.mesh;
    const H = this._v2.set(h.pos.x, h.pos.y, h.pos.z);
    const d = H.distanceTo(o.world);
    if (a.prevD == null) a.prevD = d;
    if (d > a.prevD) a.pullAccum += (d - a.prevD);
    a.prevD = d;
    this.soundT -= dt;
    if (!a.out) {
      // slides out of the wound mouth as the hand pulls
      // only a real pull (hand moving away from the wound) draws it out; holding still just tugs
      const slide = clamp(0.12 + a.pullAccum * 5.0, 0, 1);
      a.slide = slide;
      mesh.position.copy(o.world).lerp(H, slide).addScaledVector(o.normal, 0.02 * (1 - slide));
      if (a.pullAccum > 0.10 || d > 0.24) {
        a.out = true;
        if (!a.removed) { a.removed = true; this._finishOrgan(a); this.soundT = 0.7; }
      } else {
        // tugging while it is still half inside: wet sounds
        a.squelchT = (a.squelchT == null ? 0.2 : a.squelchT) - dt;
        if (a.squelchT <= 0) { this.sound.squelch(0.9); a.squelchT = 0.3 + Math.random() * 0.2; }
      }
    } else {
      mesh.position.copy(H);
      a.tumble = (a.tumble || 0) + dt * 2.0;
      mesh.rotation.set(a.tumble * 0.6, a.tumble, a.tumble * 0.35);
    }
    if (this.soundT <= 0) { this._painVoice(); this.soundT = 0.5 + Math.random() * 0.45; }
  }
  _painVoice() {
    const r = Math.random();
    if (r < 0.22) this.sound.voice('scream', 0.9 + Math.random() * 0.2);
    else if (r < 0.48) this.sound.voice('whimper', 0.8 + Math.random() * 0.2);
    else this.sound.voice('groan', 0.85 + Math.random() * 0.2);
  }

  // ---------------------------------------------------------------- reset / summaries
  reset() {
    for (const o of this.openings) { if (o.cavity) { this.scene.remove(o.cavity); o.cavity.material.dispose(); } }
    for (const id in this.ropes) { const r = this.ropes[id]; if (r.mesh) { this.scene.remove(r.mesh); if (r.mesh.geometry) r.mesh.geometry.dispose(); } }
    for (const m of this.dropped) if (m && m.parent) this.scene.remove(m);
    // active organ mesh
    if (this.active && this.active.mesh && this.active.mesh.parent) this.scene.remove(this.active.mesh);
    this.openings = []; this.ropes = {}; this.dropped = []; this.removed = {}; this.active = null;
    this.terror = 0; this.terrorHold = 0; this.pain = 0; this.stats = { openings: 0, grabs: 0, organsOut: 0, ropesDone: 0 };
    this.log.length = 0;
  }
  openingsSummary() {
    return this.openings.map((o) => ({
      id: o.id, part: o.part, kind: o.kind, radiusM: +o.radius.toFixed(3), depthM: +o.depthM.toFixed(3), torn: o.torn, lowBias: o.lowBias,
      world: [+o.world.x.toFixed(3), +o.world.y.toFixed(3), +o.world.z.toFixed(3)], normal: [+o.normal.x.toFixed(2), +o.normal.y.toFixed(2), +o.normal.z.toFixed(2)],
      remaining: (() => { let n = 0; const pool = o.part === 'head' ? ['brain', 'tongue'] : o.part === 'chest' ? ['heart', 'lung'] : ['liver', 'stomach', 'spleen', 'kidney', 'urinary_bladder', 'small_intestine'];
        const organs = this.actor.anatomy.organs; for (let pid = 0; pid < organs.length; pid++) if (pool.indexOf(organs[pid].organ) >= 0 && !this.removed[pid]) n++; return n; })(),
      odds: this.odds(o),
      rope: this.ropes[o.id] ? { state: this.ropes[o.id].state, extractedM: +this.ropes[o.id].extracted.toFixed(2), totalM: this.ropes[o.id].total } : null,
      cavity: !!(o.cavity && o.cavity.visible)
    }));
  }
  summary() {
    const a = this.active;
    return {
      openings: this.openingsSummary(),
      active: a ? { hand: a.hand, type: a.type, organ: a.item.organ, name: a.item.name, out: !!a.out, pullM: +(a.pullAccum || 0).toFixed(2),
        extractedM: a.type === 'rope' && this.ropes[a.opening.id] ? +this.ropes[a.opening.id].extracted.toFixed(2) : null } : null,
      removed: Object.keys(this.removed).map((pid) => ({ partId: +pid, ...this.removed[pid] })),
      terror: +this.terror.toFixed(2), pain: +this.pain.toFixed(2), stats: { ...this.stats },
      sounds: { ...this.sound.stats, last: this.sound.log.slice(-6) },
      log: this.log.slice(-12)
    };
  }
}
