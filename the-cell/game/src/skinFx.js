// skinFx.js — dynamic real-skin response layer for the NPC body (Z-Anatomy écorché atlas).
//
// Two UV-space overlay layers on the real NPC base-colour atlas (2048² UV0):
//   uBruiseMap : evolving contusions / haematomas / hilt rings (colour goes through the real
//                haemoglobin breakdown: red -> dark red -> purple/blue -> green -> yellow -> fade;
//                the rim ages faster than the core; deeper bruises appear later and last longer)
//   uBloodMap  : blood ON the skin — stab slits, split lacerations, trickle trails, spatter;
//                wet and glossy at first, drying darker (tint pass) over the next minutes
// plus vertex swelling / depression in the bind pose (uSwell[6]) so blows deform the body:
//   fist = soft oedema bump peaking at ~24 h; hammer = stronger haematoma or a depressed centre
//   on bone. The overlay textures follow every bone, so they stay on the skin in any pose.
//
// Real biological time for bruises: 1 real second = 2 biological hours (BIO_SCALE 7200), so the
// whole 2-week colour sequence plays out in about 3 minutes. Blood flow, clotting and drying run
// in real seconds (see bloodFlow.js).
import * as THREE from 'three';
import { EYE_REST, EYE_ZONE_RADIUS_M, isEyeZone } from './damage.js';

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const smooth = (t) => { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); };

export const BIO_SECONDS_PER_REAL_SECOND = 7200;   // 1 s = 2 h biological
const SWELL_SLOTS = 10;          // bruise + bone-break swellings drawn at once
const FACE_SLOTS = 9;            // one per face zone below
const FACE_BRUISE_DELAY_H = 3;   // face: swelling first, the dark colour shows up hours later

// Face zones in NPC rest-local space (front of the face is -Z). Eyes come from damage.js EYE_REST;
// nose / lip / cheek points were read off the one-piece skin's midline profile.
//   maxM   : swelling ceiling (m) once repeated hits saturate the zone
//   k      : how fast the load saturates (bigger = fewer hits to max)
//   lift   : extra outward offset of the swelling centre (lids sit above the eyeball)
export const FACE_ZONES = [
  { id: 'eyeL_upper', at: [EYE_REST[0][0], EYE_REST[0][1] + 0.011, EYE_REST[0][2] - 0.010], r: 0.030, sigma: 0.014, maxM: 0.0085, k: 0.75 },
  { id: 'eyeL_lower', at: [EYE_REST[0][0], EYE_REST[0][1] - 0.012, EYE_REST[0][2] - 0.008], r: 0.030, sigma: 0.013, maxM: 0.0075, k: 0.75 },
  { id: 'eyeR_upper', at: [EYE_REST[1][0], EYE_REST[1][1] + 0.011, EYE_REST[1][2] - 0.010], r: 0.030, sigma: 0.014, maxM: 0.0085, k: 0.75 },
  { id: 'eyeR_lower', at: [EYE_REST[1][0], EYE_REST[1][1] - 0.012, EYE_REST[1][2] - 0.008], r: 0.030, sigma: 0.013, maxM: 0.0075, k: 0.75 },
  { id: 'nose',       at: [0, 1.5520, -0.118], r: 0.026, sigma: 0.012, maxM: 0.0060, k: 0.65, nose: true },
  { id: 'lip_upper',  at: [0, 1.5185, -0.094], r: 0.024, sigma: 0.011, maxM: 0.0070, k: 0.80 },
  { id: 'lip_lower',  at: [0, 1.5060, -0.093], r: 0.024, sigma: 0.012, maxM: 0.0080, k: 0.80 },
  { id: 'cheekL',     at: [-0.052, 1.545, -0.076], r: 0.034, sigma: 0.020, maxM: 0.0070, k: 0.55 },
  { id: 'cheekR',     at: [0.052, 1.545, -0.076], r: 0.034, sigma: 0.020, maxM: 0.0070, k: 0.55 }
];
const NOSE_SHIFT_MAX_M = 0.0065;     // lateral bend of the nose after hard hits (does not heal)
const NOSE_FLAT_MAX_M = 0.0035;      // flattening of the bridge / tip
const NOSE_BREAK_INTENSITY = 0.75;   // single-blow intensity on the nose that starts deforming it

// Colour of a medium contusion at a given biological age (hours). sRGB 0..255.
// Anchors: oxyHb red <24 h; deoxyHb blue-purple 1-3 d; haemosiderin brown ~4 d;
// biliverdin green 5-7 d; bilirubin yellow 7-12 d; disappears ~2 weeks.
const STAGES = [
  [0,    [170, 34, 44]],
  [6,    [150, 30, 52]],
  [18,   [124, 38, 64]],
  [36,   [84, 44, 98]],
  [72,   [72, 46, 104]],
  [108,  [90, 62, 88]],
  [132,  [100, 104, 66]],
  [156,  [112, 122, 68]],
  [192,  [152, 148, 76]],
  [228,  [186, 168, 88]],
  [264,  [180, 152, 94]],
  [336,  [172, 148, 108]],
  [480,  [166, 146, 116]]
];
const DEEP_TINT = [58, 42, 104];

export function stageColour(hours) {
  const h = Math.max(0, hours);
  for (let i = 0; i < STAGES.length - 1; i++) {
    const a = STAGES[i], b = STAGES[i + 1];
    if (h <= b[0]) {
      const t = (h - a[0]) / Math.max(1e-6, b[0] - a[0]);
      return [Math.round(a[1][0] + (b[1][0] - a[1][0]) * t), Math.round(a[1][1] + (b[1][1] - a[1][1]) * t), Math.round(a[1][2] + (b[1][2] - a[1][2]) * t)];
    }
  }
  return STAGES[STAGES.length - 1][1].slice();
}

export function stageName(hours) {
  if (hours < 12) return 'fresh red';
  if (hours < 24) return 'red-purple';
  if (hours < 72) return 'blue-purple';
  if (hours < 132) return 'purple → green rim';
  if (hours < 180) return 'green';
  if (hours < 264) return 'yellow';
  if (hours < 336) return 'yellow-brown fading';
  return 'fading';
}

// Full look of a bruise at biological age hours: core colour, rim colour (faster ageing),
// alpha (0..1) and the stage name.
export function bruiseLook(ageH, b = {}) {
  const deep = b.deep != null ? b.deep : 0.6;
  const intensity = b.intensity != null ? b.intensity : 0.8;
  const delayH = b.delayH != null ? b.delayH : 4;
  const leadH = 10 + 20 * deep;                     // rim runs ahead of the core
  const deepA = smooth((ageH - delayH) / 14);
  const deepWin = deepA * smooth(ageH / 30) * (1 - smooth((ageH - 96) / 130));
  const core = stageColour(ageH);
  for (let k = 0; k < 3; k++) core[k] = Math.round(core[k] + (DEEP_TINT[k] - core[k]) * 0.55 * deep * deepWin);
  const rim = stageColour(ageH + leadH);
  const resolveH = 336 + 300 * clamp(intensity, 0.15, 1.4) * (0.35 + 0.65 * deep);
  if (ageH >= resolveH) return null;
  const onset = 0.72 + 0.28 * smooth(ageH / 0.6);   // fresh redness is visible at once
  let alpha;
  if (ageH < 2) alpha = 0.80;
  else if (ageH < 12) alpha = 0.80 + 0.14 * smooth((ageH - 2) / 10);
  else alpha = 0.94;
  let fade = 1;
  if (ageH > 200) fade = 1 - smooth((ageH - 200) / (resolveH - 200));
  alpha *= onset * fade * clamp(intensity, 0.05, 1.25);
  // face: the swelling shows first; the colour only comes through over the first hours
  if (b.face) alpha *= 0.15 + 0.85 * smooth(ageH / FACE_BRUISE_DELAY_H);
  return { core, rim, alpha, deepA, resolveH, stage: stageName(ageH), leadH };
}

// swelling fraction over time: starts within minutes, peaks ~24 h, resolves over days,
// leaves a firmer residue for deep haematomas.
export function swellingCurve(hours, intensity = 0.8) {
  const sev = clamp(intensity / 0.8, 0.2, 1.5);
  let f;
  if (hours <= 24) f = 0.22 + 0.78 * (1 - Math.exp(-hours / 2.2));
  else f = 0.28 + 0.72 * Math.exp(-(hours - 24) / (58 + 90 * sev));
  const late = 1 - smooth((hours - 240) / (200 + 240 * sev));
  return f * (0.35 + 0.65 * late);
}

const TONES = {
  arterial: [176, 26, 24],
  venous: [122, 16, 18],
  dark: [88, 12, 14],
  capillary: [150, 22, 22],
  dry: [74, 24, 18]
};
const toneRgb = (tone) => (Array.isArray(tone) ? tone : (TONES[tone] || TONES.venous));
const rgbStr = (c, a) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${clamp(a, 0, 1).toFixed(3)})`;

// closest point on triangle (Ericson, Real-Time Collision Detection)
function closestOnTri(px, py, pz, ax, ay, az, bx, by, bz, cx, cy, cz, out) {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  let v, w, u;
  if (d1 <= 0 && d2 <= 0) { u = 1; v = 0; w = 0; }
  else {
    const bpx = px - bx, bpy = py - by, bpz = pz - bz;
    const d3 = abx * bpx + aby * bpy + abz * bpz;
    const d4 = acx * bpx + acy * bpy + acz * bpz;
    if (d3 >= 0 && d4 <= d3) { u = 0; v = 1; w = 0; }
    else {
      const vc = d1 * d4 - d3 * d2;
      if (vc <= 0 && d1 >= 0 && d3 <= 0) {
        const t = d1 / (d1 - d3); u = 1 - t; v = t; w = 0;
      } else {
        const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
        const d5 = abx * cpx + aby * cpy + abz * cpz;
        const d6 = acx * cpx + acy * cpy + acz * cpz;
        if (d6 >= 0 && d5 <= d6) { u = 0; v = 0; w = 1; }
        else {
          const vb = d5 * d2 - d1 * d6;
          if (vb <= 0 && d2 >= 0 && d6 <= 0) {
            const t = d2 / (d2 - d6); u = 1 - t; v = 0; w = t;
          } else {
            const va = d3 * d6 - d5 * d4;
            if (va <= 0 && (d4 - d3) >= 0 && (d5 - d6) >= 0) {
              const t = (d4 - d3) / ((d4 - d3) + (d5 - d6)); u = 0; v = 1 - t; w = t;
            } else {
              const den = 1 / (va + vb + vc); v = vb * den; w = vc * den; u = 1 - v - w;
            }
          }
        }
      }
    }
  }
  const qx = ax * u + bx * v + cx * w, qy = ay * u + by * v + cy * w, qz = az * u + bz * v + cz * w;
  let nx = abx, ny = aby, nz = abz;
  const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
  // n = ab x ac
  const nnx = aby * e2z - abz * e2y, nny = abz * e2x - abx * e2z, nnz = abx * e2y - aby * e2x;
  void nx; void ny; void nz;
  out.px = qx; out.py = qy; out.pz = qz; out.u = u; out.v = v; out.w = w;
  out.nx = nnx; out.ny = nny; out.nz = nnz;
  return out;
}

export class SkinFx {
  constructor({ actor, size = 2048, bioScale = BIO_SECONDS_PER_REAL_SECOND } = {}) {
    this.actor = actor;
    const skm = actor.skinMesh;
    // one-piece solid skin (v4, has UV atlas) takes the skin textures; v3 region skin has no UV,
    // so falls back to NPC_Body (the body carries the UV-mapped atlas)
    this.mesh = (skm && skm.geometry && skm.geometry.attributes.uv) ? skm : actor.mesh;
    this.size = size;
    this.bioScale = bioScale;
    this.bioTime = 0;                 // biological seconds since reset
    this.bruises = [];
    this.cuts = [];
    this._nextId = 1;
    this.eyeSkipped = 0;
    this._bruiseAcc = 1; this._bruiseForce = true;
    this._bloodAcc = 1; this._bloodForce = true;
    this._dryAcc = 0; this._swellAcc = 1;
    this._bloodPixels = 0; this._bloodT = 0;
    this._uploadCount = 0;

    // ---- canvases + textures
    const mk = () => {
      const cv = document.createElement('canvas'); cv.width = cv.height = size;
      const tex = new THREE.CanvasTexture(cv);
      tex.colorSpace = THREE.SRGBColorSpace; tex.flipY = false;   // same top-origin V as the NPC base atlas
      tex.generateMipmaps = false; tex.minFilter = THREE.LinearFilter; tex.magFilter = THREE.LinearFilter;
      return { cv, c: cv.getContext('2d'), tex };
    };
    const B = mk(), L = mk();
    this.bruise = B; this.blood = L;
    this.bruise.tex.needsUpdate = true; this.blood.tex.needsUpdate = true;

    // ---- shader uniforms
    this.u = {
      uBruiseMap: { value: B.tex },
      uBloodMap: { value: L.tex },
      uSwell: { value: Array.from({ length: SWELL_SLOTS }, () => new THREE.Vector4(0, 0, 0, 1)) },
      uSwellAmp: { value: new Array(SWELL_SLOTS).fill(0) },
      // face-only swelling + nose deformation: centre/sigma, amplitude along the normal, shift vector
      uFace: { value: Array.from({ length: FACE_SLOTS }, () => new THREE.Vector4(0, 0, 0, 1)) },
      uFaceAmp: { value: new Array(FACE_SLOTS).fill(0) },
      uFaceShift: { value: Array.from({ length: FACE_SLOTS }, () => new THREE.Vector3()) },
      uSweat: { value: 0 }        // v16: 0..1 sweat (beads + wet sheen), driven by main.js
    };
    this._hookMaterial();

    // ---- bind-pose UV lookup grid (for trickles, splashes and cuts anywhere on the body)
    this._buildLookup();
    this._swellNow = [];
    this._initFace();
    this.breaks = [];
    this._boneCenters = null;
  }

  // ---------------------------------------------------------------- material hook
  _hookMaterial() {
    const mat = this.mesh.material;
    const prev = mat.onBeforeCompile;
    mat.onBeforeCompile = (shader, renderer) => {
      if (prev) prev.call(mat, shader, renderer);
      Object.assign(shader.uniforms, this.u);
      shader.vertexShader = `uniform vec4 uSwell[${SWELL_SLOTS}];\nuniform float uSwellAmp[${SWELL_SLOTS}];\nuniform vec4 uFace[${FACE_SLOTS}];\nuniform float uFaceAmp[${FACE_SLOTS}];\nuniform vec3 uFaceShift[${FACE_SLOTS}];\nvarying vec2 vFxUv;\nvarying vec3 vFxRest;\n` + shader.vertexShader;
      shader.vertexShader = shader.vertexShader
        .replace('#include <uv_vertex>', '#include <uv_vertex>\n  vFxUv = uv;')
        .replace('#include <begin_vertex>', `#include <begin_vertex>
  vec3 fxRest = transformed;\n  vFxRest = fxRest;
  for (int i = 0; i < ${SWELL_SLOTS}; i++) {
    float amp = uSwellAmp[i];
    if (abs(amp) > 0.00001) {
      float d = distance(fxRest, uSwell[i].xyz);
      float s = uSwell[i].w;
      transformed += objectNormal * (amp * exp(-(d * d) / (2.0 * s * s)));
    }
  }
  for (int i = 0; i < ${FACE_SLOTS}; i++) {
    float famp = uFaceAmp[i];
    float fsh = dot(uFaceShift[i], uFaceShift[i]);
    if (abs(famp) > 0.00001 || fsh > 1e-10) {
      float d = distance(fxRest, uFace[i].xyz);
      float s = uFace[i].w;
      float g = exp(-(d * d) / (2.0 * s * s));
      transformed += objectNormal * (famp * g) + uFaceShift[i] * g;
    }
  }`);
      shader.fragmentShader = 'uniform sampler2D uBruiseMap;\nuniform sampler2D uBloodMap;\nuniform float uSweat;\nvarying vec2 vFxUv;\nvarying vec3 vFxRest;\n' + shader.fragmentShader;
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <map_fragment>', `#include <map_fragment>
  {
    vec4 fxB = texture2D(uBruiseMap, vFxUv);
    diffuseColor.rgb = mix(diffuseColor.rgb, fxB.rgb, fxB.a);
    vec4 fxL = texture2D(uBloodMap, vFxUv);
    diffuseColor.rgb = mix(diffuseColor.rgb, fxL.rgb, fxL.a * 0.94);
  }`)
        .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
  {
    float fxWet = texture2D(uBloodMap, vFxUv).a;
    roughnessFactor = mix(roughnessFactor, 0.16, fxWet * 0.92);
    float fxSw = uSweat;
    if (fxSw > 0.001) {
      // v16 sweat: beads + damp sheen on forehead / face, neck, upper chest and upper back
      float fxAx = abs(vFxRest.x);
      float frontM = smoothstep(0.02, -0.05, vFxRest.z);
      float headM = smoothstep(1.50, 1.55, vFxRest.y) * (1.0 - smoothstep(1.71, 1.75, vFxRest.y)) * smoothstep(0.14, 0.07, fxAx);
      float neckM = smoothstep(1.40, 1.45, vFxRest.y) * (1.0 - smoothstep(1.50, 1.54, vFxRest.y)) * smoothstep(0.10, 0.05, fxAx);
      float chestM = smoothstep(1.18, 1.30, vFxRest.y) * (1.0 - smoothstep(1.40, 1.46, vFxRest.y)) * smoothstep(0.17, 0.11, fxAx) * frontM;
      float backM = smoothstep(1.20, 1.32, vFxRest.y) * (1.0 - smoothstep(1.42, 1.48, vFxRest.y)) * smoothstep(0.17, 0.11, fxAx) * (1.0 - frontM);
      float zone = clamp(headM * (0.35 + 0.65 * frontM) + neckM * 0.85 + chestM * 0.55 + backM * 0.5, 0.0, 1.0) * fxSw;
      vec3 gc = vFxRest / 0.011;
      vec3 cell = floor(gc);
      vec3 f = fract(gc) - 0.5;
      float h1 = fract(sin(dot(cell, vec3(12.9898, 78.233, 37.719))) * 43758.5453);
      float h2 = fract(sin(dot(cell, vec3(39.346, 11.135, 83.155))) * 24634.6345);
      float h3 = fract(sin(dot(cell, vec3(73.156, 52.235, 9.151))) * 15478.267);
      vec3 off = vec3(h1, h2, h3) - 0.5;
      float r = 0.10 + 0.16 * h1;
      float d = length(f - off * 0.55);
      float on = step(0.42, h2) * zone;
      float bead = smoothstep(r, r * 0.55, d) * on;
      float trail = smoothstep(r * 1.20, r, d) * on;
      diffuseColor.rgb *= mix(1.0, 0.80, trail * 0.55);
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.86, 0.90, 0.92), bead * 0.22);
      roughnessFactor = mix(roughnessFactor, 0.26, zone * 0.62);
      roughnessFactor = mix(roughnessFactor, 0.06, bead);
    }
  }`);
    };
    mat.customProgramCacheKey = () => 'cell-skinfx-v16-sweat';
    mat.needsUpdate = true;
  }

  // ---------------------------------------------------------------- rest-pose lookup grid
  _buildLookup() {
    const geo = this.mesh.geometry;
    const pos = geo.attributes.position, uv = geo.attributes.uv;
    const idx = geo.index ? geo.index.array : null;
    const nTri = idx ? (idx.length / 3) | 0 : (pos.count / 3) | 0;
    const i0 = idx || null;
    const P = new Float32Array(pos.array);           // rest/bind local positions
    const U = new Float32Array(uv.array);
    const tri = new Uint32Array(nTri * 3);
    for (let t = 0; t < nTri; t++) { tri[t * 3] = i0 ? i0[t * 3] : t * 3; tri[t * 3 + 1] = i0 ? i0[t * 3 + 1] : t * 3 + 1; tri[t * 3 + 2] = i0 ? i0[t * 3 + 2] : t * 3 + 2; }
    // bounds
    let minx = 1e9, miny = 1e9, minz = 1e9, maxx = -1e9, maxy = -1e9, maxz = -1e9;
    for (let i = 0; i < pos.count; i++) {
      const x = P[i * 3], y = P[i * 3 + 1], z = P[i * 3 + 2];
      if (x < minx) minx = x; if (x > maxx) maxx = x;
      if (y < miny) miny = y; if (y > maxy) maxy = y;
      if (z < minz) minz = z; if (z > maxz) maxz = z;
    }
    const CS = 0.06;
    const nx = Math.ceil((maxx - minx) / CS) + 1, ny = Math.ceil((maxy - miny) / CS) + 1, nz = Math.ceil((maxz - minz) / CS) + 1;
    const cells = new Array(nx * ny * nz);
    const pad = 0.012;
    for (let t = 0; t < nTri; t++) {
      const a = tri[t * 3] * 3, b = tri[t * 3 + 1] * 3, c = tri[t * 3 + 2] * 3;
      const x0 = Math.floor((Math.min(P[a], P[b], P[c]) - pad - minx) / CS), x1 = Math.floor((Math.max(P[a], P[b], P[c]) + pad - minx) / CS);
      const y0 = Math.floor((Math.min(P[a + 1], P[b + 1], P[c + 1]) - pad - miny) / CS), y1 = Math.floor((Math.max(P[a + 1], P[b + 1], P[c + 1]) + pad - miny) / CS);
      const z0 = Math.floor((Math.min(P[a + 2], P[b + 2], P[c + 2]) - pad - minz) / CS), z1 = Math.floor((Math.max(P[a + 2], P[b + 2], P[c + 2]) + pad - minz) / CS);
      for (let zz = Math.max(0, z0); zz <= Math.min(nz - 1, z1); zz++)
        for (let yy = Math.max(0, y0); yy <= Math.min(ny - 1, y1); yy++)
          for (let xx = Math.max(0, x0); xx <= Math.min(nx - 1, x1); xx++) {
            const k = (zz * ny + yy) * nx + xx;
            (cells[k] || (cells[k] = [])).push(t);
          }
    }
    this._lk = { P, U, tri, nTri, CS, nx, ny, nz, minx, miny, minz, cells };
    this._out = { px: 0, py: 0, pz: 0, u: 0, v: 0, w: 0, nx: 0, ny: 0, nz: 0 };
  }

  // nearest bind-pose surface point + UV for a rest-local point
  uvLookup(x, y, z) {
    const L = this._lk;
    const ix = Math.floor((x - L.minx) / L.CS), iy = Math.floor((y - L.miny) / L.CS), iz = Math.floor((z - L.minz) / L.CS);
    let best = 1e18, bt = -1, bo = null;
    const o = this._out;
    const scan = (xx, yy, zz) => {
      if (xx < 0 || yy < 0 || zz < 0 || xx >= L.nx || yy >= L.ny || zz >= L.nz) return;
      const cell = L.cells[(zz * L.ny + yy) * L.nx + xx];
      if (!cell) return;
      const P = L.P, T = L.tri;
      for (let n = 0; n < cell.length; n++) {
        const t = cell[n];
        const a = T[t * 3] * 3, b = T[t * 3 + 1] * 3, c = T[t * 3 + 2] * 3;
        closestOnTri(x, y, z, P[a], P[a + 1], P[a + 2], P[b], P[b + 1], P[b + 2], P[c], P[c + 1], P[c + 2], o);
        const dx = x - o.px, dy = y - o.py, dz = z - o.pz;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 < best) {
          best = d2; bt = t;
          const ia = T[t * 3], ib = T[t * 3 + 1], ic = T[t * 3 + 2];
          const u = L.U[ia * 2] * o.u + L.U[ib * 2] * o.v + L.U[ic * 2] * o.w;
          const v = L.U[ia * 2 + 1] * o.u + L.U[ib * 2 + 1] * o.v + L.U[ic * 2 + 1] * o.w;
          bo = { px: o.px, py: o.py, pz: o.pz, u, v, nx: o.nx, ny: o.ny, nz: o.nz };
        }
      }
    };
    const R = 2;   // 5x5x5 cell window
    for (let dz = -R; dz <= R; dz++) for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) scan(ix + dx, iy + dy, iz + dz);
    if (!bo) return null;
    // triangle frame for m/uv scale + tangent directions
    const P = L.P, U = L.U, T = L.tri, t = bt;
    const ia = T[t * 3], ib = T[t * 3 + 1], ic = T[t * 3 + 2];
    const e1x = P[ib * 3] - P[ia * 3], e1y = P[ib * 3 + 1] - P[ia * 3 + 1], e1z = P[ib * 3 + 2] - P[ia * 3 + 2];
    const e2x = P[ic * 3] - P[ia * 3], e2y = P[ic * 3 + 1] - P[ia * 3 + 1], e2z = P[ic * 3 + 2] - P[ia * 3 + 2];
    const du1 = U[ib * 2] - U[ia * 2], dv1 = U[ib * 2 + 1] - U[ia * 2 + 1];
    const du2 = U[ic * 2] - U[ia * 2], dv2 = U[ic * 2 + 1] - U[ia * 2 + 1];
    const det = du1 * dv2 - dv1 * du2;
    let Tu = null, Tv = null, mPerUv = 0.01;
    if (Math.abs(det) > 1e-12) {
      const tux = (e1x * dv2 - e2x * dv1) / det, tuy = (e1y * dv2 - e2y * dv1) / det, tuz = (e1z * dv2 - e2z * dv1) / det;
      const tvx = (-e1x * du2 + e2x * du1) / det, tvy = (-e1y * du2 + e2y * du1) / det, tvz = (-e1z * du2 + e2z * du1) / det;
      Tu = [tux, tuy, tuz]; Tv = [tvx, tvy, tvz];
      // 3D area / UV area = metres per UV unit
      const a3 = Math.hypot(e1y * e2z - e1z * e2y, e1z * e2x - e1x * e2z, e1x * e2y - e1y * e2x) * 0.5;
      const aUV = Math.abs(det) * 0.5;
      mPerUv = aUV > 1e-14 ? Math.sqrt(a3 / aUV) : 0.01;
    }
    return { ...bo, dist: Math.sqrt(best), mPerUv, Tu, Tv, tri: t };
  }

  // rest-space unit direction -> angle in canvas pixels (atan2(dyUp, dx) with canvas y down)
  restDirToUvAngle(dir, Tu, Tv) {
    if (!Tu || !Tv || !dir) return 0;
    const d = [dir.x != null ? dir.x : dir[0], dir.y != null ? dir.y : dir[1], dir.z != null ? dir.z : dir[2]];
    const guu = Tu[0] * Tu[0] + Tu[1] * Tu[1] + Tu[2] * Tu[2], guv = Tu[0] * Tv[0] + Tu[1] * Tv[1] + Tu[2] * Tv[2], gvv = Tv[0] * Tv[0] + Tv[1] * Tv[1] + Tv[2] * Tv[2];
    const du = d[0] * Tu[0] + d[1] * Tu[1] + d[2] * Tu[2], dv = d[0] * Tv[0] + d[1] * Tv[1] + d[2] * Tv[2];
    const det = guu * gvv - guv * guv;
    if (Math.abs(det) < 1e-14) return 0;
    const a = (du * gvv - dv * guv) / det, b = (dv * guu - du * guv) / det;
    return Math.atan2(-b, a);
  }

  // ---------------------------------------------------------------- skinning transforms (bone bind-pose space)
  _boneMatrix(part) {
    const bone = this.actor.binding.bones[part];
    const sk = this.mesh.skeleton;
    if (!bone || !sk) return null;
    this.actor.root.updateMatrixWorld(true);
    let i = sk.bones.indexOf(bone);
    if (i < 0) i = sk.bones.findIndex((b) => b.name === bone.name);
    if (i < 0) return null;
    const M = new THREE.Matrix4().multiplyMatrices(bone.matrixWorld, sk.boneInverses[i]);
    return { M, inv: new THREE.Matrix4().copy(M).invert(), bone };
  }

  // world point -> rest-local point (bone bind space)
  worldToRest(worldPoint, part) {
    const bm = this._boneMatrix(part);
    if (!bm) return null;
    return new THREE.Vector3(worldPoint.x, worldPoint.y, worldPoint.z).applyMatrix4(bm.inv);
  }

  // rest-local point -> world
  restToWorld(restPoint, part) {
    const bm = this._boneMatrix(part);
    if (!bm) return null;
    return new THREE.Vector3(restPoint.x, restPoint.y, restPoint.z).applyMatrix4(bm.M);
  }

  // World point on a body part -> exact skin point + UV + outward normal (hugs the real mesh)
  surfaceSnap(worldPoint, part) {
    const bm = this._boneMatrix(part);
    if (!bm) return null;
    const rest = new THREE.Vector3(worldPoint.x, worldPoint.y, worldPoint.z).applyMatrix4(bm.inv);
    const lk = this.uvLookup(rest.x, rest.y, rest.z);
    if (!lk) return null;
    const restSurf = new THREE.Vector3(lk.px, lk.py, lk.pz);
    const world = restSurf.clone().applyMatrix4(bm.M);
    const nRest = new THREE.Vector3(lk.nx, lk.ny, lk.nz);
    if (nRest.lengthSq() < 1e-12) nRest.set(0, 0, -1);
    nRest.normalize();
    const nWorld = nRest.clone().transformDirection(bm.M).normalize();
    return { world, rest: restSurf, u: lk.u, v: lk.v, dist: lk.dist, mPerUv: lk.mPerUv, restNormal: nRest, normalWorld: nWorld };
  }

  // Raycast hit (mesh, skinned) -> rest-local position, UV frame, outward normal, rest direction
  hitFrame(hit, part, weaponDir = null) {
    const bm = this._boneMatrix(part);
    const restLocal = bm ? hit.point.clone().applyMatrix4(bm.inv) : hit.point.clone();
    let uv = hit.uv && hit.object === this.mesh ? { u: hit.uv.x, v: hit.uv.y } : null;
    const lk = this.uvLookup(restLocal.x, restLocal.y, restLocal.z);
    if (!uv && lk) uv = { u: lk.u, v: lk.v };
    const restNormal = hit.face && hit.face.normal ? hit.face.normal.clone() : new THREE.Vector3(0, 0, -1);
    const normalWorld = bm ? restNormal.clone().transformDirection(bm.M).normalize() : restNormal.clone();
    let dirRest = null, dirWorld = null;
    if (weaponDir) {
      dirWorld = weaponDir.clone().normalize();
      dirRest = bm ? dirWorld.clone().transformDirection(bm.inv).normalize() : dirWorld.clone();
      // outward normal must face the incoming weapon
      if (normalWorld.dot(dirWorld) > 0.1) { normalWorld.negate(); restNormal.negate(); }
    }
    return {
      restLocal, uv, mPerUv: lk ? lk.mPerUv : 0.01, Tu: lk ? lk.Tu : null, Tv: lk ? lk.Tv : null,
      restNormal, normalWorld, dirRest, dirWorld, part
    };
  }

  // ---------------------------------------------------------------- bruises
  // Adds a contusion. The eye / eyelid rule is enforced here: returns null and counts eyeSkipped.
  addBruise(opts) {
    const rest = opts.restLocal;
    const rx = Array.isArray(rest) ? rest[0] : rest.x, ry = Array.isArray(rest) ? rest[1] : rest.y, rz = Array.isArray(rest) ? rest[2] : rest.z;
    // face: swelling registers on every blow (eyes too); the bruise colour arrives later
    const onFace = opts.faceDone || (opts.faceDone === undefined && this.faceHit([rx, ry, rz], opts));
    if (onFace) opts = { ...opts, face: true, delayH: Math.max(opts.delayH != null ? opts.delayH : 4, FACE_BRUISE_DELAY_H) };
    if (isEyeZone([rx, ry, rz], opts.surface)) { this.eyeSkipped++; return null; }
    const uv = opts.uv;
    if (!uv || !(opts.radiusM > 0) || !(opts.intensity > 0)) return null;
    const mPerUv = opts.mPerUv || 0.01;
    const now = this.bioTime;
    // repeat blows on nearly the same spot worsen the same contusion
    const existing = this.bruises.find((b) => b.weapon === opts.weapon && Math.hypot(b.rest[0] - rx, b.rest[1] - ry, b.rest[2] - rz) < Math.max(0.018, b.radiusM * 0.55) && (now - b.born) < this.bioScale * 1800);
    if (existing) {
      existing.hits++;
      existing.intensity = Math.min(1.6, existing.intensity + opts.intensity * 0.45);
      existing.radiusM = Math.min(0.065, existing.radiusM * 1.08);
      existing.swellingM = Math.min(0.016, existing.swellingM + (opts.swellingM || 0) * 0.5);
      existing.depressionM = Math.max(existing.depressionM || 0, opts.depressionM || 0);
      existing.born = now;                       // re-injury restarts the clock (fresh blood)
      existing.deep = Math.max(existing.deep, opts.deep || 0);
      this._bruiseForce = true; this._swellAcc = 1;
      return existing;
    }
    if (this.bruises.length >= 28) this.bruises.shift();
    const b = {
      id: this._nextId++, u: uv.u, v: uv.v, mPerUv, radiusM: opts.radiusM, aspect: opts.aspect || 1, angle: opts.angle != null ? opts.angle : (Math.random() - 0.5) * 0.8,
      intensity: opts.intensity, swellingM: opts.swellingM || 0, depressionM: opts.depressionM || 0,
      shape: opts.shape || 'oval', deep: opts.deep != null ? opts.deep : 0.6, delayH: opts.delayH != null ? opts.delayH : 4, face: !!opts.face,
      weapon: opts.weapon || 'fist', site: opts.site || '', part: opts.part || '', surfaceName: opts.surfaceName || '',
      rest: [rx, ry, rz], born: now, hits: 1, seed: this._nextId * 9301 + 49297
    };
    this.bruises.push(b);
    this._bruiseForce = true; this._swellAcc = 1;
    return b;
  }

  _rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }

  _drawBruise(ctx, b, ageH) {
    const look = bruiseLook(ageH, b);
    if (!look || look.alpha <= 0.004) return;
    const S = this.size;
    const pxPerM = S / Math.max(1e-5, b.mPerUv);
    let rPx = b.radiusM * pxPerM;
    if (!isFinite(rPx) || rPx < 2) rPx = 2;
    if (rPx > S * 0.28) rPx = S * 0.28;
    const cx = b.u * S, cy = b.v * S;
    const rnd = this._rng(b.seed);
    const isRing = b.shape === 'doughnut' || b.shape === 'ring';
    const spare = isRing ? clamp(1 - (ageH - 16) / 36, 0.12, 1) : 0;
    const s = b.seed % 1000;
    const jx = (rnd() - 0.5) * 0.25 * rPx, jy = (rnd() - 0.5) * 0.25 * rPx;

    const layer = (col, alpha, rad, ring, mid, core) => {
      ctx.save();
      ctx.translate(cx + jx, cy + jy);
      ctx.rotate(b.angle);
      ctx.scale(1, 1 / Math.max(1, b.aspect));
      const g = ctx.createRadialGradient(0, 0, 0, 0, 0, rad);
      if (ring) {
        // annular contusion with central sparing (hammer face) + core
        g.addColorStop(0, rgbStr(col, alpha * (core != null ? core : 0.72)));
        g.addColorStop(0.22, rgbStr(col, alpha * (core != null ? core * 0.55 : 0.35)));
        g.addColorStop(0.36 + 0.10 * (1 - spare), rgbStr(col, alpha * (mid != null ? mid * 0.55 + 0.30 * (1 - spare) : 0.30)));
        g.addColorStop(0.62, rgbStr(col, alpha * (mid != null ? mid : 0.9)));
        g.addColorStop(0.84, rgbStr(col, alpha * 0.72));
        g.addColorStop(1, rgbStr(col, 0));
      } else {
        g.addColorStop(0, rgbStr(col, alpha));
        g.addColorStop(0.62, rgbStr(col, alpha * (mid != null ? mid : 0.92)));
        g.addColorStop(0.86, rgbStr(col, alpha * 0.66));
        g.addColorStop(1, rgbStr(col, 0));
      }
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(0, 0, rad, 0, 6.2832); ctx.fill();
      ctx.restore();
    };
    // periphery ages faster than the core (3 concentric passes)
    const rimCol = look.rim, coreCol = look.core;
    const midCol = stageColour(ageH + look.leadH * 0.45);
    if (b.shape === 'ring') {
      // hilt mark: thin ring only
      ctx.save(); ctx.translate(cx, cy); ctx.rotate(b.angle);
      const g = ctx.createRadialGradient(0, 0, 0, 0, 0, rPx);
      g.addColorStop(0, rgbStr(coreCol, 0)); g.addColorStop(0.52, rgbStr(coreCol, 0));
      g.addColorStop(0.72, rgbStr(coreCol, look.alpha * 0.95)); g.addColorStop(0.9, rgbStr(rimCol, look.alpha * 0.55)); g.addColorStop(1, rgbStr(rimCol, 0));
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(0, 0, rPx, 0, 6.2832); ctx.fill(); ctx.restore();
      return;
    }
    // outer (rim colour, ahead in time)
    layer(rimCol, look.alpha * 0.72, rPx, isRing, 0.9, 0.25 + 0.45 * (1 - spare));
    // irregular lobes for fist-shaped / oval bruises
    if (!isRing) {
      for (let k = 0; k < 2; k++) {
        const a = b.angle + (k === 0 ? 0.6 : -0.55) + (rnd() - 0.5) * 0.3;
        const off = rPx * (0.30 + 0.12 * rnd());
        const lr = rPx * (0.55 + 0.15 * rnd());
        ctx.save(); ctx.translate(cx + jx + Math.cos(a) * off, cy + jy + Math.sin(a) * off); ctx.rotate(b.angle); ctx.scale(1, 1 / Math.max(1, b.aspect));
        const g = ctx.createRadialGradient(0, 0, 0, 0, 0, lr);
        g.addColorStop(0, rgbStr(rimCol, look.alpha * 0.42)); g.addColorStop(0.6, rgbStr(rimCol, look.alpha * 0.22)); g.addColorStop(1, rgbStr(rimCol, 0));
        ctx.fillStyle = g; ctx.beginPath(); ctx.arc(0, 0, lr, 0, 6.2832); ctx.fill(); ctx.restore();
      }
    }
    // mid ring
    layer(midCol, look.alpha * 0.75, rPx * 0.80, isRing, 0.95, 0.25 + 0.5 * (1 - spare));
    // core
    layer(coreCol, look.alpha * 0.92, rPx * 0.56, isRing, 0.95, 0.25 + 0.55 * (1 - spare));
    void s;
  }

  redrawBruiseCanvas() {
    const c = this.bruise.c, S = this.size;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.globalAlpha = 1; c.globalCompositeOperation = 'source-over';
    c.clearRect(0, 0, S, S);
    let alive = 0;
    for (const b of this.bruises) {
      const ageH = (this.bioTime - b.born) / 3600;
      const look = bruiseLook(ageH, b);
      if (!look) continue;
      alive++;
      this._drawBruise(c, b, ageH);
    }
    this.bruise.tex.needsUpdate = true; this._uploadCount++;
    this._bruiseForce = false; this._bruiseAcc = 0;
    return alive;
  }

  // ---------------------------------------------------------------- blood on skin
  _uvScale(mPerUv) { return this.size / Math.max(1e-5, mPerUv); }

  paintBloodStroke(u0, v0, u1, v1, widthM, mPerUv, alpha = 0.85, tone = 'venous') {
    const S = this.size;
    // do not connect across UV islands
    if (Math.abs(u1 - u0) > 0.12 || Math.abs(v1 - v0) > 0.12) return 0;
    const c = this.blood.c;
    const pxPerM = this._uvScale(mPerUv);
    const w = Math.max(1.1, Math.min(S * 0.05, widthM * pxPerM));
    c.save();
    c.globalCompositeOperation = 'source-over';
    c.lineCap = 'round'; c.lineJoin = 'round';
    // wet film around the trickle
    c.strokeStyle = rgbStr(toneRgb(tone), alpha * 0.38);
    c.lineWidth = Math.max(2.0, w * 2.4);
    c.beginPath();
    c.moveTo(u0 * S, v0 * S);
    c.lineTo(u1 * S, v1 * S);
    c.stroke();
    c.strokeStyle = rgbStr(toneRgb(tone), alpha);
    c.lineWidth = w;
    c.beginPath();
    c.moveTo(u0 * S, v0 * S);
    c.lineTo(u1 * S, v1 * S);
    c.stroke();
    // darker wet rim core
    c.strokeStyle = rgbStr(toneRgb('dark'), alpha * 0.45);
    c.lineWidth = Math.max(0.8, w * 0.4);
    c.stroke();
    c.restore();
    this._bloodPixels++; this._bloodForce = true;
    return 1;
  }

  paintBloodDab(u, v, radiusM, mPerUv, alpha = 0.85, tone = 'venous') {
    const S = this.size;
    const pxPerM = this._uvScale(mPerUv);
    let r = radiusM * pxPerM;
    if (!isFinite(r) || r < 1.2) r = 1.2;
    if (r > S * 0.16) r = S * 0.16;
    const c = this.blood.c;
    const x = u * S, y = v * S;
    const col = toneRgb(tone);
    c.save(); c.globalCompositeOperation = 'source-over';
    const g = c.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, rgbStr(col, alpha));
    g.addColorStop(0.62, rgbStr(col, alpha * 0.85));
    g.addColorStop(1, rgbStr(toneRgb('dark'), 0));
    c.fillStyle = g;
    c.beginPath(); c.arc(x, y, r, 0, 6.2832); c.fill();
    c.restore();
    this._bloodPixels++; this._bloodForce = true;
    return 1;
  }

  // cut / laceration / stab slit on the skin: stored and drawn once (plus fresh bleeding rim)
  addCut({ uv, mPerUv, lengthM, widthM = 0.002, angle = 0, shape = 'slit', born = null, tone = 'dark' }) {
    if (!uv) return null;
    const cut = { u: uv.u, v: uv.v, mPerUv: mPerUv || 0.01, lengthM, widthM, angle, shape, born: born != null ? born : this.bioTime };
    this.cuts.push(cut);
    if (this.cuts.length > 24) this.cuts.shift();
    this._drawCut(cut);
    return cut;
  }

  _drawCut(cut) {
    const S = this.size, c = this.blood.c;
    const pxPerM = this._uvScale(cut.mPerUv);
    const len = Math.max(2.5, Math.min(S * 0.2, cut.lengthM * pxPerM));
    const w = Math.max(1.8, Math.min(S * 0.04, cut.widthM * pxPerM));
    const x = cut.u * S, y = cut.v * S;
    c.save();
    c.translate(x, y); c.rotate(cut.angle);
    c.globalCompositeOperation = 'source-over';
    const dark = [62, 8, 12], bright = toneRgb('venous');
    const lines = cut.shape === 'stellate' ? [[0, 0, 0, 1], [0, 0, 1.1, 0.9], [0, 0, -0.8, 1.0], [0, 0, 0.5, -0.9]]
      : cut.shape === 'split' ? [[0, 0, 1, 0.35], [0, 0, -0.6, 0.5]] : [[0, 0, 1, 0]];
    for (const [x0, y0, x1, y1] of lines) {
      const k = Math.hypot(x1, y1) || 1;
      const L = len * (0.5 + 0.45 * (k > 0.6 ? 1 : 0.6));
      const dx = (x1 / k) * L * 0.5, dy = (y1 / k) * L * 0.5;
      // raw red edge
      c.strokeStyle = rgbStr(bright, 0.85); c.lineCap = 'round'; c.lineWidth = w * 2.4;
      c.beginPath(); c.moveTo(-dx, -dy); c.lineTo(dx, dy); c.stroke();
      // dark open wound
      c.strokeStyle = rgbStr(dark, 0.96); c.lineWidth = w * 1.25;
      c.beginPath(); c.moveTo(-dx, -dy); c.lineTo(dx, dy); c.stroke();
    }
    c.restore();
    this._bloodPixels++; this._bloodForce = true;
  }

  // splash / spatter drops landing on the body
  splatOnSkin(worldPoint, part, radiusM = 0.004, n = 3, tone = 'venous') {
    const snap = this.surfaceSnap(worldPoint, part);
    if (!snap) return 0;
    let k = 0;
    const lk = this.uvLookup(snap.rest.x, snap.rest.y, snap.rest.z);
    if (!lk) return 0;
    for (let i = 0; i < n; i++) {
      if (i === 0) this.paintBloodDab(lk.u, lk.v, radiusM, lk.mPerUv, 0.88, tone);
      else {
        // nearby drops via tiny UV offsets measured in metres
        const a = Math.random() * 6.283, r = radiusM * (1.5 + Math.random() * 3.5);
        const du = Math.cos(a) * r / lk.mPerUv, dv = Math.sin(a) * r / lk.mPerUv;
        if (lk.u + du < 0.002 || lk.u + du > 0.998 || lk.v + dv < 0.002 || lk.v + dv > 0.998) continue;
        this.paintBloodDab(lk.u + du, lk.v + dv, radiusM * (0.4 + Math.random() * 0.5), lk.mPerUv, 0.8, tone);
      }
      k++;
    }
    return k;
  }

  // ---------------------------------------------------------------- per-frame update
  update(dt) {
    const h = Math.max(0, Math.min(0.1, dt));
    this.bioTime += h * this.bioScale;
    // bruise layer: redraw ~4 Hz while contusions are still evolving
    this._bruiseAcc += h;
    const hasBruises = this.bruises.length > 0;
    if (hasBruises && (this._bruiseForce || this._bruiseAcc >= 0.25)) {
      // drop fully resolved contusions
      let any = false;
      for (const b of this.bruises) if (bruiseLook((this.bioTime - b.born) / 3600, b)) { any = true; break; }
      this.redrawBruiseCanvas();
      if (!any) { this.bruises = []; }
    }
    // blood layer upload throttle (CanvasTexture upload is the costly part)
    this._bloodAcc += h;
    if (this._bloodForce && this._bloodAcc >= 0.12) {
      this.blood.tex.needsUpdate = true; this._bloodForce = false; this._bloodAcc = 0; this._uploadCount++;
    }
    // drying pass: existing blood darkens/browns slowly (wet -> dry in a few minutes of sim time)
    this._dryAcc += h;
    if (this._dryAcc >= 4 && this._bloodPixels > 0) {
      this._dryAcc = 0;
      const c = this.blood.c, S = this.size;
      c.save();
      c.globalCompositeOperation = 'source-atop';
      c.fillStyle = 'rgba(44,15,11,0.045)';
      c.fillRect(0, 0, S, S);
      c.restore();
      this._bloodForce = true; this._bloodAcc = 1;
    }
    // swelling uniforms (~4 Hz is plenty)
    this._swellAcc += h;
    if (this._swellAcc >= 0.22) { this._swellAcc = 0; this._updateSwell(); }
  }

  _updateSwell() {
    const entries = [];
    for (const b of this.bruises) {
      const ageH = (this.bioTime - b.born) / 3600;
      if (ageH < 0) continue;
      const look = bruiseLook(ageH, b);
      if (!look) continue;
      const f = swellingCurve(ageH, b.intensity);
      const sw = (b.swellingM || 0) * f;
      if (b.depressionM > 0) {
        entries.push({ rest: b.rest, sigma: Math.max(0.008, b.radiusM * 0.40), amp: -b.depressionM * f });
        entries.push({ rest: b.rest, sigma: Math.max(0.012, b.radiusM * 0.95), amp: Math.max(0.0004, sw * 0.9) });
      } else if (sw > 0.00003) {
        entries.push({ rest: b.rest, sigma: Math.max(0.010, b.radiusM * 0.62), amp: sw });
      }
    }
    for (const br of this.breaks) {
      const ageH = (this.bioTime - br.born) / 3600;
      if (ageH < 0) continue;
      const f = swellingCurve(ageH, 0.8 + br.severity * 0.6);
      entries.push({ rest: br.rest, sigma: br.sigma, amp: br.ampM * f, kind: 'break', part: br.part });
    }
    entries.sort((a, b) => Math.abs(b.amp) - Math.abs(a.amp));
    for (let i = 0; i < SWELL_SLOTS; i++) {
      const e = entries[i];
      if (e) { this.u.uSwell.value[i].set(e.rest[0], e.rest[1], e.rest[2], e.sigma); this.u.uSwellAmp.value[i] = e.amp; }
      else { this.u.uSwell.value[i].set(0, 0, 0, 1); this.u.uSwellAmp.value[i] = 0; }
    }
    this._swellNow = entries.slice(0, SWELL_SLOTS);
    this._updateFace();
  }

  // ---------------------------------------------------------------- tests / debug
  advanceBio(seconds) { this.bioTime += Math.max(0, seconds); this._bruiseForce = true; this._swellAcc = 1; this.redrawBruiseCanvas(); this._updateSwell(); return this.bioTime; }


  // ---------------------------------------------------------------- face: swelling that builds with repeat hits
  _initFace() {
    this.face = FACE_ZONES.map((z) => ({ id: z.id, load: 0, hits: 0, born: -1, last: -1, ampM: 0,
      shift: [0, 0, 0], flatM: 0 }));
  }

  // Register a blow at a rest-local point. Returns true when it landed on the face.
  // Each zone near the impact gains load; swelling = maxM * (1 - e^(-k*load)), so the 2nd, 3rd,
  // 4th hit on the same spot each make it bigger, with diminishing returns.
  faceHit(rest, opts = {}) {
    const [x, y, z] = rest;
    // NPC_Body's face is loose patches with gaps: a hit can land a few cm deep (pharynx, eyeball),
    // so zones are matched on the face plane (x, y) and only the back of the head is excluded
    if (y < 1.455 || y > 1.67 || z > 0.03) return false;   // v19 dummy head rest bounds
    const inten = Math.max(0, +opts.intensity || 0.5) * (opts.weapon === 'knife' ? 0.35 : 1);
    const now = this.bioTime;
    let any = false;
    FACE_ZONES.forEach((Z, i) => {
      const d = Math.hypot(x - Z.at[0], y - Z.at[1]);
      if (d > Z.r * 1.6) return;
      const w = Math.exp(-(d * d) / (2 * Z.r * Z.r * 0.5));
      if (w < 0.08) return;
      const s = this.face[i];
      s.load += inten * w;
      s.hits += 1;
      if (s.born < 0 || (now - s.last) > 14 * 86400) s.born = now;   // a fresh episode after two weeks
      s.last = now;
      any = true;
      if (Z.nose && inten * w >= NOSE_BREAK_INTENSITY * 0.6) {
        // nose deformation: bend away from the blow, flatten under hard straight-on hits
        const dir = opts.dirRest || null;
        let side = dir ? dir.x : 0;                              // blow travelling sideways
        if (Math.abs(side) < 0.15) side = Math.abs(x - Z.at[0]) > 0.004 ? -(x - Z.at[0]) : 0;  // off-centre hit
        if (Math.abs(side) < 1e-6) side = 0;
        const hard = Math.min(1.5, (inten * w) / NOSE_BREAK_INTENSITY);
        s.shift[0] = clamp(s.shift[0] + Math.sign(side) * 0.0022 * hard, -NOSE_SHIFT_MAX_M, NOSE_SHIFT_MAX_M);
        s.flatM = Math.min(NOSE_FLAT_MAX_M, s.flatM + 0.0009 * hard * (1 - Math.abs(side) * 0.6));
      }
    });
    if (any) { this._swellAcc = 1; this._updateFace(); }
    return any;
  }

  _updateFace() {
    if (!this.face || !this.u.uFace) return;
    FACE_ZONES.forEach((Z, i) => {
      const s = this.face[i];
      let amp = 0;
      if (s.hits > 0) {
        const ageH = (this.bioTime - s.last) / 3600;            // re-injury keeps it up
        const sat = 1 - Math.exp(-Z.k * s.load);
        amp = Z.maxM * sat * swellingCurve(Math.max(0, ageH), Math.min(1.6, 0.5 + s.load * 0.4));
      }
      s.ampM = amp;
      this.u.uFace.value[i].set(Z.at[0], Z.at[1], Z.at[2], Z.sigma * (1 + Math.min(0.6, s.load * 0.12)));
      this.u.uFaceAmp.value[i] = amp - (Z.nose ? s.flatM : 0);
      this.u.uFaceShift.value[i].set(s.shift[0], s.shift[1], s.shift[2]);
    });
  }

  faceSummary() {
    if (!this.face) return [];
    return this.face.filter((s) => s.hits > 0).map((s) => ({ zone: s.id, hits: s.hits, load: +s.load.toFixed(2),
      swellingMM: +(s.ampM * 1000).toFixed(2), noseShiftMM: +(s.shift[0] * 1000).toFixed(2), noseFlatMM: +(s.flatM * 1000).toFixed(2) }));
  }

  // ---------------------------------------------------------------- bone-break swelling hook
  // Bone breaks are not built yet. When they are, call onBoneBreak(part, severity) (part = body id
  // such as 'forearmL', 'shinR', 'head'; severity 0..1) and the skin swells around the bone with the
  // same time curve as bruises: starts within minutes, peaks ~24 h, resolves over days.
  _computeBoneCenters() {
    const geo = this.mesh.geometry, sk = this.mesh.skeleton;
    const P = geo.attributes.position, J = geo.attributes.skinIndex, W = geo.attributes.skinWeight;
    const out = {};
    if (!sk || !J || !W) return out;
    const sum = sk.bones.map(() => [0, 0, 0, 0]);
    for (let i = 0; i < P.count; i++) {
      let bj = J.getX(i), bw = W.getX(i);
      for (const [jj, ww] of [[J.getY(i), W.getY(i)], [J.getZ(i), W.getZ(i)], [J.getW(i), W.getW(i)]]) if (ww > bw) { bw = ww; bj = jj; }
      if (bw < 0.6) continue;
      const a = sum[bj]; a[0] += P.getX(i); a[1] += P.getY(i); a[2] += P.getZ(i); a[3]++;
    }
    sk.bones.forEach((b, i) => { const a = sum[i]; if (a[3] > 20) out[b.name] = [a[0] / a[3], a[1] / a[3], a[2] / a[3], a[3]]; });
    return out;
  }

  onBoneBreak(part, severity = 0.6, { restPoint = null } = {}) {
    severity = clamp(+severity || 0, 0, 1);
    let rest = restPoint ? (Array.isArray(restPoint) ? restPoint.slice(0, 3) : [restPoint.x, restPoint.y, restPoint.z]) : null;
    if (!rest) {
      if (!this._boneCenters) this._boneCenters = this._computeBoneCenters();
      const bone = this.actor.binding && this.actor.binding.bones ? this.actor.binding.bones[part] : null;
      const c = bone ? this._boneCenters[bone.name] : this._boneCenters[part];
      if (!c) return null;
      rest = [c[0], c[1], c[2]];
    }
    const big = /thigh|upperleg|femur|pelvis|hip|chest|torso|spine/i.test(part);
    const br = { part, severity, rest, born: this.bioTime, sigma: (big ? 0.045 : 0.028) * (0.8 + severity * 0.5),
                 ampM: (big ? 0.010 : 0.007) * (0.4 + severity * 0.8) };
    const prev = this.breaks.find((b) => b.part === part);
    if (prev) { prev.severity = Math.max(prev.severity, severity); prev.ampM = Math.max(prev.ampM, br.ampM); prev.sigma = Math.max(prev.sigma, br.sigma); prev.born = this.bioTime; }
    else this.breaks.push(br);
    this._swellAcc = 1; this._updateSwell();
    return prev || br;
  }

  bruiseList() {
    return this.bruises.map((b) => {
      const ageH = (this.bioTime - b.born) / 3600;
      const look = bruiseLook(ageH, b);
      return {
        id: b.id, weapon: b.weapon, site: b.site, shape: b.shape, part: b.part, hits: b.hits, face: !!b.face, delayH: b.delayH,
        ageH: +ageH.toFixed(2), stage: look ? look.stage : 'resolved', resolved: !look,
        rgb: look ? look.core : null, rimRgb: look ? look.rim : null, alpha: look ? +look.alpha.toFixed(3) : 0,
        radiusCm: +(b.radiusM * 200).toFixed(2), intensity: +b.intensity.toFixed(3),
        swellingMM: +((b.swellingM || 0) * 1000).toFixed(2), depressionMM: +((b.depressionM || 0) * 1000).toFixed(2),
        rest: b.rest.map((v) => +v.toFixed(3)), uv: [+b.u.toFixed(4), +b.v.toFixed(4)], resolveH: look ? Math.round(look.resolveH) : 0
      };
    });
  }

  sampleBruiseRgb(id) {
    const b = this.bruises.find((x) => x.id === id);
    if (!b) return null;
    const look = bruiseLook((this.bioTime - b.born) / 3600, b);
    return look ? { core: look.core, rim: look.rim, alpha: +look.alpha.toFixed(3), stage: look.stage } : null;
  }

  sizes() { return { bruise: this.size, blood: this.size }; }

  summary() {
    const l = this.bruiseList();
    return {
      count: this.bruises.length, eyeSkipped: this.eyeSkipped, cuts: this.cuts.length, bloodPainted: this._bloodPixels,
      bioHours: +(this.bioTime / 3600).toFixed(2), bioScale: this.bioScale, uploads: this._uploadCount, sweat: +(this.u.uSweat.value || 0).toFixed(3),
      bruises: l,
      face: this.faceSummary(),
      breaks: this.breaks.map((b) => ({ part: b.part, severity: b.severity, ageH: +((this.bioTime - b.born) / 3600).toFixed(2), sigmaMM: +(b.sigma * 1000).toFixed(1) })),
      swellActive: this._swellNow.map((e) => ({ ampMM: +(e.amp * 1000).toFixed(2), sigmaMM: +(e.sigma * 1000).toFixed(1), rest: e.rest.map((v) => +v.toFixed(3)) }))
    };
  }

  reset() {
    this.bruises.length = 0; this.cuts.length = 0; this._nextId = 1; this.eyeSkipped = 0;
    this.bioTime = 0; this._bruiseAcc = 1; this._bruiseForce = false; this._bloodAcc = 1; this._bloodForce = false; this._dryAcc = 0; this._swellAcc = 0;
    this._bloodPixels = 0;
    const S = this.size;
    for (const cv of [this.bruise, this.blood]) {
      cv.c.setTransform(1, 0, 0, 1, 0, 0); cv.c.globalCompositeOperation = 'source-over'; cv.c.globalAlpha = 1;
      cv.c.clearRect(0, 0, S, S); cv.tex.needsUpdate = true;
    }
    for (let i = 0; i < SWELL_SLOTS; i++) { this.u.uSwell.value[i].set(0, 0, 0, 1); this.u.uSwellAmp.value[i] = 0; }
    this._swellNow = [];
    this.breaks.length = 0;
    this._initFace(); this._updateFace();
  }
}
