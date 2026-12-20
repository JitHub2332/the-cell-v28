// =====================================================================================
// GoreSystem/wicking.js - skin / clothing blood wicking with 1024x1024 soak masks.
//
// Each attached surface gets a 1024x1024 soak mask (R = soak density, G = active
// wicking/fresh, B = downward run). Paint a world point: the point is mapped to the
// surface UV through the rig mapping hook (or a planar projection fallback), then the
// wet spot keeps spreading down and outward for a few seconds. Materials receive a
// shader hook that darkens albedo toward wet blood and lowers roughness where soaked.
// =====================================================================================

import * as THREE from 'three';

export const SOAK_MASK_SIZE = 1024;
export const WET_DEFAULTS = {
  wetAlbedo: [0.16, 0.012, 0.015],   // linear-ish dark maroon multiplier target
  dryRoughness: null,                // null = keep the material's roughness
  wetRoughness: 0.22,                // rough -> smooth where blood is wet
  soakDarken: 0.82,                  // blend amount toward wetAlbedo
  wickTime: 8,                       // seconds a wet spot keeps wicking
  wickSpread: 0.45,                  // rate of secondary spread per second
  maxWetSpots: 32
};

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

export function createBloodWicking(opts = {}) {
  const size = SOAK_MASK_SIZE;                 // fixed 1024 x 1024
  const options = Object.assign({}, WET_DEFAULTS, opts);
  const surfaces = [];

  function makeSurface(desc) {
    const mask = new Uint8Array(size * size);          // single channel soak 0..255
    const fresh = new Uint8Array(size * size);         // wicking activity 0..255
    const data = new Uint8Array(size * size * 4);      // R soak, G fresh, B run, A 255
    for (let i = 0; i < size * size; i++) data[i * 4 + 3] = 255;
    const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
    texture.magFilter = THREE.LinearFilter; texture.minFilter = THREE.LinearFilter;
    texture.colorSpace = THREE.NoColorSpace;
    texture.needsUpdate = true;
    const s = {
      mesh: desc.mesh || null, material: desc.material || (desc.mesh && desc.mesh.material) || null,
      bounds: desc.bounds || null, mask, fresh, data, texture,
      wet: [], soakTotal: 0, uniforms: null, _dirty: false, _boundsFromMesh: null
    };
    if (s.mesh && !s.bounds) s._boundsFromMesh = boundsOfMesh(s.mesh);
    surfaces.push(s);
    if (s.material) attachShader(s);
    return surfaces.length - 1;
  }

  function boundsOfMesh(mesh) {
    try {
      if (!mesh.geometry) return null;
      if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
      const bb = mesh.geometry.boundingBox;
      if (!bb) return null;
      return { min: { x: bb.min.x, y: bb.min.y, z: bb.min.z }, max: { x: bb.max.x, y: bb.max.y, z: bb.max.z } };
    } catch (e) { return null; }
  }

  // Attach the wet-soak shader hook to a MeshStandardMaterial (or any lit material with
  // map_fragment / roughnessmap_fragment chunks). Safe to call multiple times.
  function attachShader(s) {
    const mat = s.material;
    if (!mat || mat.userData.__soakHooked) return;
    mat.userData.__soakHooked = true;
    const prev = mat.onBeforeCompile;
    mat.onBeforeCompile = (shader, renderer) => {
      if (prev) prev(shader, renderer);
      const wetColor = new THREE.Color().fromArray(options.wetAlbedo);
      shader.uniforms.uSoakMap = { value: s.texture };
      shader.uniforms.uWetColor = { value: wetColor };
      shader.uniforms.uWetRoughness = { value: options.wetRoughness };
      shader.uniforms.uSoakDarken = { value: options.soakDarken };
      s.uniforms = shader.uniforms;
      shader.vertexShader = shader.vertexShader
        .replace('void main() {', 'varying vec2 vSoakUv;\nvoid main() {')
        .replace('#include <uv_vertex>', '#include <uv_vertex>\n  vSoakUv = uv;');
      shader.fragmentShader = shader.fragmentShader
        .replace('void main() {', 'uniform sampler2D uSoakMap;\nuniform vec3 uWetColor;\nuniform float uWetRoughness;\nuniform float uSoakDarken;\nvarying vec2 vSoakUv;\nvoid main() {')
        .replace('#include <map_fragment>', `#include <map_fragment>
  float soakK = texture2D(uSoakMap, vSoakUv).r;
  diffuseColor.rgb = mix(diffuseColor.rgb, uWetColor, soakK * uSoakDarken);`)
        .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
  float soakR = texture2D(uSoakMap, vSoakUv).r;
  roughnessFactor = mix(roughnessFactor, uWetRoughness, soakR * 0.9);`);
    };
    mat.customProgramCacheKey = () => 'fb-soak-v1';
    mat.needsUpdate = true;
  }

  // World point -> UV on a surface. Mapping hook first, planar local fallback.
  function projectToUV(si, worldPoint) {
    const s = surfaces[si];
    if (!s) return null;
    if (typeof opts.mapPoint === 'function') {
      const r = opts.mapPoint({ index: si, mesh: s.mesh, material: s.material, point: worldPoint });
      if (r && r.u != null) return { u: clamp(r.u, 0, 1), v: clamp(r.v, 0, 1) };
    }
    if (s.mesh) {
      try {
        const inv = new THREE.Matrix4();
        const p = new THREE.Vector3(worldPoint.x, worldPoint.y, worldPoint.z);
        if (s.mesh.parent) s.mesh.updateWorldMatrix(true, false);
        inv.copy(s.mesh.matrixWorld).invert();
        p.applyMatrix4(inv);
        const b = s.bounds || s._boundsFromMesh;
        if (b) {
          const u = (p.x - b.min.x) / Math.max(1e-4, b.max.x - b.min.x);
          const v = 1 - (p.y - b.min.y) / Math.max(1e-4, b.max.y - b.min.y);   // v up -> uv v down
          return { u: clamp(u, 0, 1), v: clamp(v, 0, 1) };
        }
      } catch (e) { /* fall through */ }
    }
    return null;
  }

  // Paint a soak blot at UV. Grows outward with downward bias (gravity runs toward
  // lower v = down on the cloth) so blood runs down the fabric.
  function paintUV(s, u, v, radius, amount) {
    if (!(amount > 0) || !(radius > 0)) return 0;
    const cx = Math.round(u * (size - 1)), cy = Math.round(v * (size - 1));
    const rad = Math.max(1, Math.round(radius * size));
    const x0 = Math.max(0, cx - rad), x1 = Math.min(size - 1, cx + rad);
    // wick bias: allow a downward run up to 2.2x radius
    const down = Math.round(rad * 2.2);
    const y0 = Math.max(0, cy - rad), y1 = Math.min(size - 1, cy + down);
    let touched = 0;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const dx = (x - cx) / rad;
        const dy = (y - cy) / (y > cy ? down : rad);
        const d = Math.hypot(dx, dy);
        if (d >= 1) continue;
        const f = (1 - d) * (1 - d * 0.35);
        const i = y * size + x;
        const before = s.mask[i];
        const next = Math.min(255, before + Math.round(amount * f * 255));
        if (next !== before) {
          s.mask[i] = next;
          s.data[i * 4] = next;
          s.data[i * 4 + 1] = Math.min(255, s.fresh[i] + Math.round(amount * f * 180));
          s.fresh[i] = s.data[i * 4 + 1];
          s.data[i * 4 + 2] = Math.min(255, s.data[i * 4 + 2] + Math.round(amount * f * 60));
          touched++;
          s.soakTotal++;
        }
      }
    }
    if (touched) s._dirty = true;
    return touched;
  }

  // Paint a world-space blot on a surface.
  function paint(surfaceIndex, worldPoint, amount = 0.2, info = {}) {
    const s = surfaces[surfaceIndex];
    if (!s) return 0;
    const uv = projectToUV(surfaceIndex, worldPoint);
    if (!uv) return 0;
    const radius = info.radius != null ? info.radius : (0.075 + 0.045 * clamp(amount, 0, 1)) / 0.60;
    const touched = paintUV(s, uv.u, uv.v, clamp(radius, 0.01, 0.5), amount);
    if (touched) {
      // a wet spot keeps wicking downward/outward for wickTime seconds
      if (s.wet.length >= options.maxWetSpots) s.wet.shift();
      s.wet.push({ u: uv.u, v: uv.v, t: 0, amt: amount, aspect: 1 });
    }
    return touched;
  }

  function update(dt = 0) {
    const h = Math.max(0, Math.min(0.1, dt));
    for (const s of surfaces) {
      for (let i = s.wet.length - 1; i >= 0; i--) {
        const w = s.wet[i];
        w.t += h;
        if (w.t > options.wickTime) { s.wet.splice(i, 1); continue; }
        // spread downward (v +) and outward, dimming fresh activity
        const spreadAmt = w.amt * h * options.wickSpread;
        const n = paintUV(s, w.u, Math.min(1, w.v + 0.004 + h * 0.02), 0.075, spreadAmt * 0.5);
        if (n) s._dirty = true;
        w.amt *= Math.max(0, 1 - h * 0.35);
      }
      if (s._dirty) {
        // fade "fresh" channel over time
        for (let i = 0; i < size * size; i++) {
          if (s.data[i * 4 + 1] > 0) s.data[i * 4 + 1] = Math.max(0, s.data[i * 4 + 1] - Math.round(h * 60));
        }
        s.texture.needsUpdate = true;
        s._dirty = false;
      }
    }
  }

  function sampleMask(surfaceIndex, u, v) {
    const s = surfaces[surfaceIndex];
    if (!s) return 0;
    const x = Math.round(clamp(u, 0, 1) * (size - 1)), y = Math.round(clamp(v, 0, 1) * (size - 1));
    return s.mask[y * size + x] / 255;
  }

  // CPU shading fallback: wet albedo and roughness at a UV.
  function wetAlbedo(surfaceIndex, u, v, baseColor = [1, 1, 1]) {
    const k = sampleMask(surfaceIndex, u, v) * options.soakDarken;
    const w = options.wetAlbedo;
    return [baseColor[0] * (1 - k) + w[0] * k, baseColor[1] * (1 - k) + w[1] * k, baseColor[2] * (1 - k) + w[2] * k];
  }
  function wetRoughness(surfaceIndex, u, v, dryRoughness = 0.85) {
    const k = sampleMask(surfaceIndex, u, v);
    const dry = options.dryRoughness != null ? options.dryRoughness : dryRoughness;
    return dry * (1 - k * 0.9) + options.wetRoughness * (k * 0.9);
  }

  function addSurface(desc) { return makeSurface(desc || {}); }

  function reset() {
    for (const s of surfaces) {
      s.mask.fill(0); s.fresh.fill(0);
      for (let i = 0; i < size * size; i++) {
        s.data[i * 4] = 0; s.data[i * 4 + 1] = 0; s.data[i * 4 + 2] = 0; s.data[i * 4 + 3] = 255;
      }
      s.wet.length = 0; s.soakTotal = 0; s.texture.needsUpdate = true;
    }
  }

  // create surfaces from opts.surfaces ({mesh, material} list) or an initial surface
  if (Array.isArray(opts.surfaces)) for (const d of opts.surfaces) makeSurface(d);
  else if (opts.mesh || opts.material) makeSurface({ mesh: opts.mesh, material: opts.material });

  return {
    size, maskSize: size, surfaces, options,
    addSurface, paint, update, reset, attachShader, projectToUV, sampleMask, wetAlbedo, wetRoughness,
    maskOf: (i) => surfaces[i] && surfaces[i].mask,
    textureOf: (i) => surfaces[i] && surfaces[i].texture,
    stats: () => ({
      surfaceCount: surfaces.length,
      maskSize: size,
      totalSoak: surfaces.reduce((a, s) => a + s.soakTotal, 0),
      activeWet: surfaces.reduce((a, s) => a + s.wet.length, 0)
    })
  };
}
