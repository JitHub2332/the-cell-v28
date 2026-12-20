// =====================================================================================
// GoreSystem/facial.js - localized face / body hit-zone trauma.
//
// - zones come from the shared head map (forehead, temple, eyeL/R, nose, cheek, jaw,
//   lip/mouth, back, neck) and from part-local points on the body
// - procedural bruise mask (R = bruise, G = swelling, B = blood/cut) and a derived
//   normal mask for skin shading; applied localized in face UV space
// - blendshape / morph-target driver for eye squint, cheek/nose swelling, mouth
// - nosebleed and eye-impact reactions (event hooks for blood + droplets)
// - persistent knuckle blood: accumulates on each hand and is cleared only by reset()
//
// No character mesh is required: pass `opts.head` (a THREE mesh with morph targets)
// to drive morphs, or leave it out and read the masks/weights for your own rig.
// =====================================================================================

import * as THREE from 'three';
import { headZone } from '../HitDetection/body.js';

export const FACIAL_MASK_SIZE = 512;

// Face UV projection from head-local coordinates (head frame: face looks down -Z,
// +X is the character's LEFT). Covers a 0.24 m wide x 0.30 m tall face patch.
export const FACE_UV = { cx: 0.5, cy: 0.5, width: 0.24, height: 0.30 };
export function faceUV(local) {
  const x = local && local.x != null ? local.x : 0;
  const y = local && local.y != null ? local.y : 0;
  return {
    u: Math.max(0, Math.min(1, FACE_UV.cx + x / FACE_UV.width)),
    v: Math.max(0, Math.min(1, FACE_UV.cy + y / FACE_UV.height))
  };
}

// Head local space bleed points (nostrils, lips, eye corners) in metres.
export const FACE_POINTS = {
  nostrilL: { x: 0.013, y: -0.021, z: -0.090 },
  nostrilR: { x: -0.013, y: -0.021, z: -0.090 },
  mouth: { x: 0, y: -0.052, z: -0.088 },
  eyeL: { x: -0.045, y: 0.015, z: -0.095 },
  eyeR: { x: 0.045, y: 0.015, z: -0.095 },
  noseTip: { x: 0, y: 0.0, z: -0.105 },
  forehead: { x: 0.02, y: 0.075, z: -0.075 },
  cheekL: { x: 0.07, y: -0.01, z: -0.08 },
  cheekR: { x: -0.07, y: -0.01, z: -0.08 }
};

// Semantic blendshape slots -> default morph target names. A new rig can override any
// entry via opts.morphTargets (name or numeric influence index) or opts.applyMorph.
export const DEFAULT_MORPH_SLOTS = {
  eyeL: 'eyeBlink_L', eyeR: 'eyeBlink_R',
  cheekL: 'cheekSwell_L', cheekR: 'cheekSwell_R',
  nose: 'noseSwell', mouth: 'mouthFrown', browL: 'browDown_L', browR: 'browDown_R'
};

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const smooth = (t) => { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); };

export function createFacialTrauma(opts = {}) {
  const size = opts.size || FACIAL_MASK_SIZE;
  const head = opts.head || null;
  const random = typeof opts.rand === 'function' ? opts.rand : Math.random;
  const onEvent = typeof opts.onEvent === 'function' ? opts.onEvent : () => {};
  const morphSlots = Object.assign({}, DEFAULT_MORPH_SLOTS, opts.morphTargets || {});

  // masks: one RGBA byte per texel
  const bruiseData = new Uint8Array(size * size * 4);   // R bruise, G swell, B blood, A = max
  const normalData = new Uint8Array(size * size * 4);   // RGB normal (0.5 = flat), A = swell
  for (let i = 0; i < size * size; i++) {
    normalData[i * 4] = 128; normalData[i * 4 + 1] = 128; normalData[i * 4 + 2] = 255; normalData[i * 4 + 3] = 0;
  }
  const dataTex = (data) => {
    const t = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
    t.colorSpace = THREE.NoColorSpace;
    t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearFilter;
    t.needsUpdate = true;
    return t;
  };
  const bruiseTexture = dataTex(bruiseData);
  const normalTexture = dataTex(normalData);

  const state = {
    marks: [],            // face bruises {zone, u, v, r, amount, deform, hits, age}
    bodyMarks: [],        // body bruises {part, local, amount, age, r}
    cuts: [],             // face cuts {zone, u, v, kind, amount}
    eye: { L: 0, R: 0 },
    noseBleed: 0,
    noseBend: 0,
    faceBlood: 0,
    morphWeights: {},
    knuckleBlood: { L: 0, R: 0 },
    knucklePatches: { L: [], R: [] }
  };

  // ------------------------------------------------------------------ mask painting
  function paintMask(u, v, radius, amount, swell, blood) {
    if (radius <= 0 || amount <= 0) return;
    const cx = Math.round(clamp(u, 0, 1) * (size - 1));
    const cy = Math.round(clamp(v, 0, 1) * (size - 1));
    const radPx = Math.max(1, Math.round(radius * size));
    const x0 = Math.max(0, cx - radPx), x1 = Math.min(size - 1, cx + radPx);
    const y0 = Math.max(0, cy - radPx), y1 = Math.min(size - 1, cy + radPx);
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const d = Math.hypot(x - cx, y - cy) / radPx;
        if (d >= 1) continue;
        const f = (1 - d) * (1 - d * 0.4);
        const i = (y * size + x) * 4;
        const r = clamp(bruiseData[i] / 255 + amount * f, 0, 1);
        const g = clamp(bruiseData[i + 1] / 255 + swell * f, 0, 1);
        const b = clamp(bruiseData[i + 2] / 255 + blood * f, 0, 1);
        bruiseData[i] = Math.round(r * 255);
        bruiseData[i + 1] = Math.round(g * 255);
        bruiseData[i + 2] = Math.round(b * 255);
        bruiseData[i + 3] = Math.round(Math.max(r, g, b) * 255);
        // normal from swelling height (central difference over the mask height field)
        const ix = Math.min(size - 1, x + 1), iy = Math.min(size - 1, y + 1);
        const hC = bruiseData[i + 1] / 255;
        const hX = bruiseData[(y * size + ix) * 4 + 1] / 255;
        const hY = bruiseData[(iy * size + x) * 4 + 1] / 255;
        const nx = clamp((hC - hX) * 3.0, -1, 1), ny = clamp((hC - hY) * 3.0, -1, 1), nz = Math.sqrt(Math.max(0.05, 1 - nx * nx - ny * ny));
        normalData[i] = Math.round((nx * 0.5 + 0.5) * 255);
        normalData[i + 1] = Math.round((ny * 0.5 + 0.5) * 255);
        normalData[i + 2] = Math.round((nz * 0.5 + 0.5) * 255);
        normalData[i + 3] = Math.round(clamp(hC, 0, 1) * 255);
      }
    }
    bruiseTexture.needsUpdate = true;
    normalTexture.needsUpdate = true;
  }

  function sampleMask(u, v) {
    const x = Math.round(clamp(u, 0, 1) * (size - 1));
    const y = Math.round(clamp(v, 0, 1) * (size - 1));
    const i = (y * size + x) * 4;
    return {
      bruise: bruiseData[i] / 255, swell: bruiseData[i + 1] / 255, blood: bruiseData[i + 2] / 255,
      normal: [
        (normalData[i] / 255) * 2 - 1, (normalData[i + 1] / 255) * 2 - 1, (normalData[i + 2] / 255) * 2 - 1
      ]
    };
  }

  // ------------------------------------------------------------------ morph targets
  function morphObject(name) {
    if (!head) return null;
    const dict = head.morphTargetDictionary || (head.mesh && head.mesh.morphTargetDictionary);
    const inf = head.morphTargetInfluences || (head.mesh && head.mesh.morphTargetInfluences);
    if (!inf) return null;
    if (typeof name === 'number') return { inf, index: name };
    if (dict && dict[name] != null) return { inf, index: dict[name] };
    return null;
  }
  function setMorph(key, weight) {
    const w = clamp(weight, 0, 1);
    state.morphWeights[key] = w;
    if (typeof opts.applyMorph === 'function') { opts.applyMorph(key, w, head); return; }
    const slot = morphSlots[key];
    if (slot == null) return;
    const targets = Array.isArray(slot) ? slot : [slot];
    for (const t of targets) {
      const m = morphObject(t);
      if (m) m.inf[m.index] = w;
    }
  }

  // ------------------------------------------------------------------ zone reactions
  function faceBruise(zone, local, amount, deform) {
    const uv = faceUV(local);
    const r = 0.022 / FACE_UV.width * (0.9 + 0.8 * clamp(amount, 0, 1));
    let m = state.marks.find((x) => x.zone === zone);
    if (!m) { m = { zone, u: 0, v: 0, r: 0.04, amount: 0, deform: 0, hits: 0, age: 0 }; state.marks.push(m); }
    m.u = uv.u; m.v = uv.v; m.hits++;
    m.amount = clamp(m.amount + amount * (1 - 0.35 * m.amount), 0, 1);
    m.deform = clamp(Math.max(0, (m.amount - 0.30) / 0.55), 0, 1);
    m.r = r; m.age = Math.min(m.age, 2);
    paintMask(m.u, m.v, m.r, m.amount * 0.75, m.deform * 0.9, 0);
    return m;
  }

  // Main entry: apply one localized hit to the face/head or body.
  //   { part='head', headLocal, local, g=0, omega=0, surface='knuckle', boxing=false }
  function hit(info = {}) {
    const part = info.part || 'head';
    const g = Math.max(0, info.g || 0);
    const omega = Math.max(0, info.omega || 0);
    const boxing = !!info.boxing;
    const out = { part, zone: null, bruise: null, cut: false, nosebleed: false, eye: null, marks: [], points: [] };

    if (part !== 'head') {
      // body bruise: kept as a part-local mark for the skin/cloth mask pass
      const force = g * 0.8 + omega * 0.5;
      if (force > 8) {
        const local = info.local || { x: 0, y: 0, z: -0.08 };
        const amount = clamp((force - 8) / 70, 0, 1) * (boxing ? 1.3 : 1);
        let m = state.bodyMarks.find((x) => x.part === part && Math.hypot(x.local.x - local.x, x.local.y - local.y, x.local.z - local.z) < 0.07);
        if (!m) { m = { part, local: { ...local }, amount: 0, age: 0, r: 0.05, hits: 0 }; state.bodyMarks.push(m); }
        m.hits++; m.amount = clamp(m.amount + amount, 0, 1); m.r = 0.04 + 0.055 * m.amount; m.age = 0;
        out.bruise = m; out.marks.push(m);
        if (state.bodyMarks.length > 24) state.bodyMarks.shift();
      }
      return out;
    }

    const local = info.headLocal || { x: 0, y: 0, z: -0.09 };
    const zone = info.zone || headZone(local);
    out.zone = zone;
    const face = zone !== 'back' && zone !== 'neck';
    const sharp = (info.surface || 'knuckle') !== 'glove' && (info.surface || 'knuckle') !== 'ball';
    const gain = boxing ? 1.45 : 1.0;

    // --- bruise + swelling mask
    if (g > 18 || omega > 20) {
      const amount = clamp((clamp((g - 18) / 90, 0, 1) * 0.55 + clamp((omega - 20) / 60, 0, 1) * 0.75) * gain, 0, 1);
      if (amount > 0.02) {
        const m = faceBruise(zone, local, amount * 0.9, 0);
        out.bruise = m; out.marks.push(m);
        if (zone === 'eyeL' || zone === 'eyeR') setMorph(zone === 'eyeL' ? 'eyeL' : 'eyeR', Math.max(state.eye[zone === 'eyeR' ? 'R' : 'L'], m.deform));
        else if (zone === 'cheek') { setMorph(local.x >= 0 ? 'cheekL' : 'cheekR', m.deform); if (local.x < 0) setMorph('cheekR', m.deform); }
        else if (zone === 'nose') setMorph('nose', m.deform);
      }
    }

    // --- cuts and nosebleed
    const cutChance = (sharp ? 0.55 : 0.08) * clamp((g - 55) / 140, 0, 1) * (boxing ? 0.35 : 1);
    if (face && g > 55 && (info.forceCut || random() < cutChance)) {
      const kind = zone === 'nose' ? 'nose' : zone === 'jaw' || zone === 'lip' ? 'lip' : 'gash';
      const uv = faceUV(local);
      state.cuts.push({ zone, u: uv.u, v: uv.v, kind, amount: 1 });
      paintMask(uv.u, uv.v, 0.022 / FACE_UV.width, 0.15, 0.1, 0.85);
      state.faceBlood = clamp(state.faceBlood + 0.35, 0, 1);
      out.cut = true;
      out.cutKind = kind;
      out.points.push({ kind: 'cut', zone, local: { ...local } });
      onEvent('facial-cut', { part, zone, kind, local: { ...local }, uv });
    }
    // a nose can bleed with or without a split
    if (face && zone === 'nose' && g > 38) {
      // nosebleed: from the nostril on the hit side; both nostrils for a hard hit
      const side = local.x >= 0 ? 1 : -1;
      state.noseBleed = clamp(state.noseBleed + (g > 110 ? 1 : 0.5), 0, 2);
      out.nosebleed = true;
      out.points.push({ kind: 'nosebleed', side, local: { ...(side > 0 ? FACE_POINTS.nostrilL : FACE_POINTS.nostrilR) } });
      if (g > 110) out.points.push({ kind: 'nosebleed', side: -side, local: { ...(side > 0 ? FACE_POINTS.nostrilR : FACE_POINTS.nostrilL) } });
      const uv = faceUV(local);
      paintMask(uv.u, uv.v, 0.02 / FACE_UV.width, 0.2, 0.25, 0.5);
      setMorph('nose', Math.max(state.morphWeights.nose || 0, 0.35));
      onEvent('nosebleed', { part, zone, side, g, points: out.points });
    }
    // mouth blood on a hard lip / jaw hit
    if (face && (zone === 'lip' || zone === 'jaw' || zone === 'mouth') && g > 48) {
      out.points.push({ kind: 'mouth', local: { ...FACE_POINTS.mouth } });
      state.faceBlood = clamp(state.faceBlood + 0.25, 0, 1);
      paintMask(0.5, faceUV(FACE_POINTS.mouth).v, 0.02 / FACE_UV.width, 0.1, 0.1, 0.7);
      out.mouth = true;
    }
    // hard nose hit can bend the nose mesh (morph) and adds a visible cut
    if (zone === 'nose' && g > 150) {
      state.noseBend = Math.min(1, state.noseBend + 0.5);
      setMorph('nose', 1);
    }

    // --- eye impact
    if (zone === 'eyeL' || zone === 'eyeR' || ((zone === 'cheek' || zone === 'temple') && Math.abs(local.x) > 0.04 && g > 45)) {
      const side = zone === 'eyeR' ? 'R' : zone === 'eyeL' ? 'L' : (local.x >= 0 ? 'R' : 'L');
      state.eye[side] = clamp(state.eye[side] + (sharp ? 0.55 : 0.3) * clamp((g - 30) / 120, 0.2, 1), 0, 1);
      out.eye = { side, squint: +state.eye[side].toFixed(2) };
      setMorph(side === 'L' ? 'eyeL' : 'eyeR', state.eye[side]);
      setMorph(side === 'L' ? 'browL' : 'browR', Math.min(1, state.eye[side] * 0.8));
      const uv = faceUV(side === 'L' ? FACE_POINTS.eyeL : FACE_POINTS.eyeR);
      paintMask(uv.u, uv.v, 0.03 / FACE_UV.width, 0.35, state.eye[side] * 0.7, 0.15);
      onEvent('eye-impact', { part, side, g, squint: state.eye[side] });
      out.points.push({ kind: 'eye', side, local: { ...(side === 'L' ? FACE_POINTS.eyeL : FACE_POINTS.eyeR) } });
    }
    if (out.marks.length) onEvent('facial-bruise', { part, zone, marks: out.marks, g, omega });
    return out;
  }

  // Persistent knuckle blood: accumulates per hand, cleared only by reset().
  function paintKnuckle(side, point, dir, amount = 0.3) {
    const k = side === 'R' ? 'R' : 'L';
    state.knuckleBlood[k] = clamp(state.knuckleBlood[k] + amount, 0, 1);
    if (state.knucklePatches[k].length < 8) state.knucklePatches[k].push({ p: { ...point }, dir: dir ? { ...dir } : null, amount });
    if (typeof opts.onKnucklePaint === 'function') {
      try { opts.onKnucklePaint(k, point, dir, amount); } catch (e) { /* ignore */ }
    }
    return state.knuckleBlood[k];
  }

  // ------------------------------------------------------------------ time
  function update(dt = 0) {
    const h = Math.max(0, Math.min(0.1, dt));
    for (const m of state.marks) m.age += h;
    for (const m of state.bodyMarks) m.age += h;
    // slow recovery of eye squint / morph weights while nothing new lands
    for (const k of ['L', 'R']) state.eye[k] = Math.max(0, state.eye[k] - h * 0.012);
    if (state.eye.L < 1) setMorph('eyeL', state.eye.L);
    if (state.eye.R < 1) setMorph('eyeR', state.eye.R);
    state.noseBleed = Math.max(0, state.noseBleed - h * 0.02);
  }

  function reset() {
    bruiseData.fill(0);
    for (let i = 0; i < size * size; i++) {
      normalData[i * 4] = 128; normalData[i * 4 + 1] = 128; normalData[i * 4 + 2] = 255; normalData[i * 4 + 3] = 0;
    }
    bruiseTexture.needsUpdate = true; normalTexture.needsUpdate = true;
    state.marks.length = 0; state.bodyMarks.length = 0; state.cuts.length = 0;
    state.eye.L = 0; state.eye.R = 0; state.noseBleed = 0; state.noseBend = 0; state.faceBlood = 0;
    state.knuckleBlood.L = 0; state.knuckleBlood.R = 0;
    state.knucklePatches.L.length = 0; state.knucklePatches.R.length = 0;
    for (const k of Object.keys(state.morphWeights)) setMorph(k, 0);
    state.morphWeights = {};
  }

  return {
    size, state, textures: { bruise: bruiseTexture, normal: normalTexture },
    maskData: bruiseData, normalData,
    hit, paintKnuckle, faceUV, sampleMask, setMorph, paintMask, update, reset,
    knuckles: () => ({ L: state.knuckleBlood.L, R: state.knuckleBlood.R }),
    knucklePatches: (side) => state.knucklePatches[side === 'R' ? 'R' : 'L'].slice()
  };
}
