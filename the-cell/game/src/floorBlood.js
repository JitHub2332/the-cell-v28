// floorBlood.js — blood painted onto EVERY real surface of the padded cell.
//
// The cell is not a flat box: the floor, walls, ceiling and door are bumpy padded
// cushions (y = 0 .. 0.055 m, wall bumps up to ~7 cm). Flat planes at y = 0.005 sit
// under the bumps, float in mid-air on walls, or clip through the cushions.
//
// This layer clones the real cell triangles (Cell mesh + door) per surface plane and
// overlays them 1.8 mm above the actual mesh, UV-mapped in world space. Blood is
// painted into six transparent canvases (floor, ceiling, 4 walls + door) so every
// drop follows each bump, seam and the door handle.
//
// Liquid behaviour:
//  - floor pools: soft-edged blood stamps grow from the deposit point and merge
//  - wall / door hits: a directional splat plus a gravity run (rivulet) that creeps
//    down the cushion, leaves a wet bead at the tip and pools on the floor at the base
//  - ceiling hits: splat only (no run against gravity)
//
// Old name kept (CellFloorBlood) because the rest of the game imports it; it now
// covers all surfaces. The hook API is paintSurface({ x, y, z, normal, area, shape,
// rot, sx, alpha, kind, dir, speed, volML }) and paint(info) for floor-only callers.

import * as THREE from 'three';

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const TAU = Math.PI * 2;
const LIFT_M = 0.0020;              // overlay height above the real cushion mesh (smooth shared-vertex copy, v21)
const MAX_RUNS = 64;
const FLOOR_BOUNDS = { minX: -2.45, maxX: 2.45, minZ: -2.70, maxZ: 2.70 };
const CELL_MESH_EDGE_MAX = 1.6;     // skip outer-box backdrop faces

// Plane definitions. a/b are the two world axes mapped onto the canvas:
//  - horizontal planes: a = x, b = z
//  - x walls: a = z, b = y (v up)
//  - z walls + door: a = x, b = y (v up)
const PLANES = {
  floor:   { label: 'floor cushion',  axis: 'y', sign:  1, a: [-2.45, 2.45], b: [-2.70, 2.70], w: 1024, h: 1024 },
  ceiling: { label: 'ceiling cushion', axis: 'y', sign: -1, a: [-2.45, 2.45], b: [-2.70, 2.70], w: 512,  h: 512 },
  xNeg:    { label: 'west wall cushion',  axis: 'x', sign: -1, a: [-2.70, 2.70], b: [-0.02, 3.06], w: 1024, h: 640 },
  xPos:    { label: 'east wall cushion',  axis: 'x', sign:  1, a: [-2.70, 2.70], b: [-0.02, 3.06], w: 1024, h: 640 },
  zNeg:    { label: 'back wall cushion',  axis: 'z', sign: -1, a: [-2.45, 2.45], b: [-0.02, 3.06], w: 1024, h: 640 },
  zPos:    { label: 'door wall cushion',  axis: 'z', sign:  1, a: [-2.45, 2.45], b: [-0.02, 3.06], w: 1024, h: 640 },
  door:    { label: 'padded door',        axis: 'z', sign:  1, a: [-2.45, 2.45], b: [-0.02, 3.06], w: 1024, h: 640, doorFace: true }
};
const PLANE_KEYS = Object.keys(PLANES);
// inner wall surfaces measured on the real Cell / Door_1 meshes (world x/z): the floor
// overlay ends at x -2.264..2.273, z -2.522..2.398, so floor pools must stay inside these
const WALL_BASE = {
  xNeg: { x: -2.246, axis: 'z' }, xPos: { x: 2.258, axis: 'z' },
  zNeg: { z: -2.478, axis: 'x' }, zPos: { z: 1.97, axis: 'x' }, door: { z: 2.44, axis: 'x' }
};
const FLOOR_EDGE = { minX: -2.264, maxX: 2.273, minZ: -2.522, maxZ: 2.398 };

function mulberry32(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function planeFromNormal(nx, ny, nz, z) {
  const ax = Math.abs(nx), ay = Math.abs(ny), az = Math.abs(nz);
  if (ay >= ax && ay >= az) return ny > 0 ? 'floor' : 'ceiling';
  if (ax >= az) return nx > 0 ? 'xNeg' : 'xPos';
  if (nz < 0 && z > 2.2) return 'door';
  return nz > 0 ? 'zNeg' : 'zPos';
}

// ------------------------------------------------------------------ blood stamps
function makeStamp(size, draw) {
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  const c = cv.getContext('2d');
  draw(c, size);
  return cv;
}

function softBlob(c, x, y, r, stops) {
  const g = c.createRadialGradient(x, y, 0, x, y, r);
  for (const [t, col] of stops) g.addColorStop(t, col);
  c.fillStyle = g;
  c.beginPath();
  c.arc(x, y, r, 0, TAU);
  c.fill();
}

// pool stamp: a lumpy, smooth-edged pool with a darker coagulated rim and a wet body
function drawPoolStamp(c, S) {
  const cx = S / 2, cy = S / 2;
  const rnd = mulberry32(0x51A7);
  const lobes = [];
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * TAU + rnd() * 0.55;
    const d = S * (0.05 + 0.13 * rnd());
    lobes.push([cx + Math.cos(a) * d, cy + Math.sin(a) * d, S * (0.14 + 0.075 * rnd())]);
  }
  lobes.push([cx, cy, S * 0.25]);
  // rim
  for (const [x, y, r] of lobes) {
    softBlob(c, x, y, r * 1.14, [
      [0, 'rgba(84,5,9,0.95)'], [0.7, 'rgba(76,4,8,0.9)'], [0.88, 'rgba(62,4,7,0.5)'], [1, 'rgba(62,4,7,0)']
    ]);
  }
  // wet body
  for (const [x, y, r] of lobes) {
    softBlob(c, x, y, r, [
      [0, 'rgba(140,11,14,0.92)'], [0.62, 'rgba(116,8,11,0.86)'], [0.86, 'rgba(94,6,9,0.46)'], [1, 'rgba(80,5,8,0)']
    ]);
  }
  // deeper, darker centre (thicker film reads darker)
  softBlob(c, cx, cy, S * 0.27, [
    [0, 'rgba(58,3,6,0.5)'], [0.62, 'rgba(70,4,7,0.24)'], [1, 'rgba(72,4,7,0)']
  ]);
}

// directional splat: central blob, radiating spikes and satellite droplets (+X = travel)
function drawSplatStamp(c, S) {
  const cx = S / 2, cy = S / 2;
  const rnd = mulberry32(0x5A17);
  softBlob(c, cx, cy, S * 0.24, [
    [0, 'rgba(84,5,9,0.95)'], [0.72, 'rgba(78,4,8,0.9)'], [0.9, 'rgba(62,4,7,0.45)'], [1, 'rgba(62,4,7,0)']
  ]);
  softBlob(c, cx, cy, S * 0.2, [
    [0, 'rgba(132,10,13,0.92)'], [0.66, 'rgba(112,8,11,0.86)'], [0.9, 'rgba(92,6,9,0.4)'], [1, 'rgba(80,5,8,0)']
  ]);
  for (let i = 0; i < 13; i++) {
    const a = (i / 13) * TAU + (rnd() - 0.5) * 0.35;
    const len = S * (0.14 + 0.25 * rnd());
    for (let k = 1; k <= 5; k++) {
      const t = k / 5;
      const x = cx + Math.cos(a) * len * t, y = cy + Math.sin(a) * len * t;
      const r = S * 0.062 * (1 - t * 0.82);
      softBlob(c, x, y, r, [
        [0, 'rgba(126,9,12,0.9)'], [0.7, 'rgba(100,7,10,0.78)'], [1, 'rgba(80,5,8,0)']
      ]);
    }
  }
  for (let i = 0; i < 9; i++) {
    const a = rnd() * TAU, d = S * (0.3 + 0.18 * rnd());
    softBlob(c, cx + Math.cos(a) * d, cy + Math.sin(a) * d, S * (0.018 + 0.022 * rnd()), [
      [0, 'rgba(132,10,13,0.9)'], [0.7, 'rgba(100,7,10,0.75)'], [1, 'rgba(80,5,8,0)']
    ]);
  }
}

// single drop: soft round bead
function drawDropStamp(c, S) {
  const cx = S / 2, cy = S / 2;
  softBlob(c, cx, cy, S * 0.36, [
    [0, 'rgba(86,5,9,0.92)'], [0.7, 'rgba(78,4,8,0.86)'], [0.9, 'rgba(62,4,7,0.4)'], [1, 'rgba(62,4,7,0)']
  ]);
  softBlob(c, cx, cy, S * 0.28, [
    [0, 'rgba(138,11,14,0.92)'], [0.66, 'rgba(114,8,11,0.84)'], [0.9, 'rgba(92,6,9,0.34)'], [1, 'rgba(80,5,8,0)']
  ]);
}

// smear: stretched streak along +X
function drawSmearStamp(c, S) {
  const cy = S / 2;
  const rnd = mulberry32(0x5E4A);
  for (let i = 0; i < 6; i++) {
    const y = cy + (i - 2.5) * S * 0.055;
    const len = S * (0.26 + 0.2 * rnd());
    const g = c.createLinearGradient(S * 0.12, 0, S * 0.12 + len * 2, 0);
    g.addColorStop(0, 'rgba(104,7,10,0.85)');
    g.addColorStop(0.55, 'rgba(112,8,11,0.7)');
    g.addColorStop(1, 'rgba(90,6,9,0)');
    c.strokeStyle = g;
    c.lineWidth = S * (0.045 + 0.03 * rnd());
    c.lineCap = 'round';
    c.beginPath();
    c.moveTo(S * 0.14, y);
    c.lineTo(S * 0.14 + len, y);
    c.stroke();
  }
}

export class CellFloorBlood {
  constructor({ cellRoot, size = 1024, bounds = FLOOR_BOUNDS } = {}) {
    this.cellRoot = cellRoot;
    this.bounds = { ...FLOOR_BOUNDS, ...bounds };
    this.paintOps = 0;
    this.poolOps = 0;
    this.decalOps = 0;
    this.wallOps = 0;
    this.ceilingOps = 0;
    this.doorOps = 0;
    this.runOps = 0;
    this.runsDone = 0;
    this.runPools = 0;
    this.runPoolList = [];
    this.last = null;
    this._rnd = mulberry32(0xC311);
    this._triCount = 0;
    this._runs = [];
    this._flushT = 0;

    this.stamps = {
      pool: makeStamp(128, drawPoolStamp),
      splat: makeStamp(128, drawSplatStamp),
      drop: makeStamp(64, drawDropStamp),
      smear: makeStamp(128, drawSmearStamp)
    };

    this.planes = {};
    for (const key of PLANE_KEYS) {
      const def = PLANES[key];
      if (key === 'floor' && size !== 1024) { def.w = size; def.h = size; }
      const canvas = document.createElement('canvas');
      canvas.width = def.w; canvas.height = def.h;
      const ctx = canvas.getContext('2d');
      ctx.clearRect(0, 0, def.w, def.h);
      const texture = new THREE.CanvasTexture(canvas);
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.flipY = true;
      texture.anisotropy = 4;
      texture.generateMipmaps = false;     // v20: no mip blur at the transparent canvas edges
      texture.minFilter = THREE.LinearFilter;
      texture.needsUpdate = true;
      // wet glossy film (v4.1 blood realism): lit clearcoat layer over the painted shapes
      const material = new THREE.MeshPhysicalMaterial({
        map: texture, transparent: true, depthWrite: false,
        roughness: 0.16, metalness: 0.0, clearcoat: 0.9, clearcoatRoughness: 0.06, ior: 1.36,
        polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4, alphaTest: 0.003
      });
      const spanA = def.a[1] - def.a[0], spanB = def.b[1] - def.b[0];
      this.planes[key] = {
        key, def, canvas, ctx, texture, material,
        pxPerM: (def.w / spanA + def.h / spanB) / 2,
        pxPerMA: def.w / spanA, pxPerMB: def.h / spanB,
        tris: 0, ops: 0, dirty: false, _pixelCache: null, mesh: null
      };
    }

    this.group = new THREE.Group();
    this.group.name = 'blood-cell-paint';
    this._buildSurfaces();
  }

  // ------------------------------------------------------------------ canvas mapping
  _toCanvas(key, x, y, z) {
    const d = PLANES[key];
    const spanA = d.a[1] - d.a[0], spanB = d.b[1] - d.b[0];
    if (d.axis === 'y') {
      return {
        px: ((d.sign > 0 ? x : x) - d.a[0]) / spanA * d.w,
        py: (z - d.b[0]) / spanB * d.h
      };
    }
    if (d.axis === 'x') {
      return {
        px: (z - d.a[0]) / spanA * d.w,
        py: (1 - (y - d.b[0]) / spanB) * d.h
      };
    }
    return {
      px: (x - d.a[0]) / spanA * d.w,
      py: (1 - (y - d.b[0]) / spanB) * d.h
    };
  }

  _uv(key, x, y, z) {
    const p = this.planes[key];
    const c = this._toCanvas(key, x, y, z);
    return [c.px / p.def.w, 1 - c.py / p.def.h];
  }

  _worldYFromCanvas(key, py) {
    const d = PLANES[key];
    const spanB = d.b[1] - d.b[0];
    return d.b[0] + (1 - py / d.h) * spanB;
  }

  _worldAFromCanvas(key, px) {
    const d = PLANES[key];
    return d.a[0] + (px / d.w) * (d.a[1] - d.a[0]);
  }

  // ------------------------------------------------------------------ overlay meshes
  _buildSurfaces() {
    this.cellRoot.updateMatrixWorld(true);
    const sources = [];
    this.cellRoot.traverse((o) => {
      if (!o.isMesh) return;
      if (o.name === 'Cell') { sources.push({ mesh: o, kind: 'cell' }); return; }
      // door + handle + hinges (Cell_Atlas primitive); skip the glass pane
      const matName = Array.isArray(o.material) ? o.material.map((m) => m && m.name).join(',') : (o.material ? o.material.name : '');
      if (/^Door(_\d+)?$/.test(o.name || '') && !/Glass/i.test(matName)) sources.push({ mesh: o, kind: 'door' });
      else if (o.parent && o.parent.name === 'Door' && !/Glass/i.test(matName)) sources.push({ mesh: o, kind: 'door' });
    });

    const buckets = {};
    for (const k of PLANE_KEYS) buckets[k] = { P: [], N: [], UV: [], I: [] };
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
    const ab = new THREE.Vector3(), ac = new THREE.Vector3(), fn = new THREE.Vector3();

    for (const src of sources) {
      const mesh = src.mesh, geo = mesh.geometry, pos = geo.attributes.position, idx = geo.index;
      if (!pos) continue;
      const triN = idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);
      const getV = (i, out) => out.set(pos.getX(i), pos.getY(i), pos.getZ(i)).applyMatrix4(mesh.matrixWorld);

      // pass 1: keep the real interior triangles, classify each to its surface plane, and
      // accumulate an area-weighted vertex normal per original vertex (per plane bucket).
      const recs = [];
      const acc = {};                                   // key -> Map(vertexIndex -> [nx,ny,nz])
      for (let t = 0; t < triN; t++) {
        const i0 = idx ? idx.getX(t * 3) : t * 3;
        const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
        const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
        getV(i0, a); getV(i1, b); getV(i2, c);
        ab.subVectors(b, a); ac.subVectors(c, a); fn.crossVectors(ab, ac);
        const fl = fn.length();
        if (fl < 1e-10) continue;
        fn.multiplyScalar(1 / fl);
        if (src.kind === 'cell') {
          // skip the outer backdrop / big sealing faces; keep the interior cushions
          const edge = Math.max(ab.length(), ac.length(), c.distanceTo(b));
          if (edge > CELL_MESH_EDGE_MAX) continue;
        }
        let key;
        if (src.kind === 'door') {
          if (fn.y < -0.7) continue;                    // underside of the slab: never visible
          key = 'door';
        } else {
          const ax = Math.abs(fn.x), ay = Math.abs(fn.y), az = Math.abs(fn.z);
          if (ay >= ax && ay >= az) key = fn.y > 0 ? 'floor' : 'ceiling';
          else if (ax >= az) key = fn.x > 0 ? 'xNeg' : 'xPos';
          else key = fn.z > 0 ? 'zNeg' : 'zPos';
        }
        recs.push({ key, i0, i1, i2, fx: fn.x, fy: fn.y, fz: fn.z });
        let am = acc[key]; if (!am) am = acc[key] = new Map();
        for (const vi of [i0, i1, i2]) {
          let n = am.get(vi);
          if (!n) { n = [0, 0, 0]; am.set(vi, n); }
          n[0] += fn.x * fl; n[1] += fn.y * fl; n[2] += fn.z * fl;
        }
        this.planes[key].tris++;
        this._triCount++;
      }

      // pass 2: emit a continuous overlay copy. Every vertex is displaced once, along its
      // averaged normal, and shared by all triangles around it. v21: the old per-triangle
      // copy (each triangle lifted along its own face normal and grown in-plane) opened
      // wedges at concave cushion seams: the pale cushion showed through as white lines
      // across the blood. A shared, smoothly inflated copy has no cracks at all, and every
      // displaced corner still sits above the plane of its own real triangle, so it never
      // sinks under the cushion.
      const vmap = {};
      for (const r of recs) {
        const bk = buckets[r.key], am = acc[r.key];
        let vm = vmap[r.key]; if (!vm) vm = vmap[r.key] = new Map();
        for (const vi of [r.i0, r.i1, r.i2]) {
          let ni = vm.get(vi);
          if (ni === undefined) {
            getV(vi, a);
            const n = am.get(vi);
            const nl = Math.hypot(n[0], n[1], n[2]);
            let nx = nl > 1e-9 ? n[0] / nl : r.fx, ny = nl > 1e-9 ? n[1] / nl : r.fy, nz = nl > 1e-9 ? n[2] / nl : r.fz;
            ni = bk.P.length / 3;
            bk.P.push(a.x + nx * LIFT_M, a.y + ny * LIFT_M, a.z + nz * LIFT_M);
            bk.N.push(nx, ny, nz);
            const uv = this._uv(r.key, a.x, a.y, a.z);
            bk.UV.push(uv[0], uv[1]);
            vm.set(vi, ni);
          }
          bk.I.push(ni);
        }
      }
    }

    for (const key of PLANE_KEYS) {
      const bkt = buckets[key];
      const plane = this.planes[key];
      if (!bkt.P.length) continue;
      const out = new THREE.BufferGeometry();
      out.setAttribute('position', new THREE.Float32BufferAttribute(bkt.P, 3));
      out.setAttribute('normal', new THREE.Float32BufferAttribute(bkt.N, 3));
      out.setAttribute('uv', new THREE.Float32BufferAttribute(bkt.UV, 2));
      out.setIndex(bkt.I);
      out.computeBoundingSphere();
      const mesh = new THREE.Mesh(out, plane.material);
      mesh.name = 'blood-paint-' + key;
      mesh.renderOrder = 2;
      mesh.frustumCulled = false;
      mesh.visible = true;
      plane.mesh = mesh;
      this.group.add(mesh);
    }
  }

  _mark(key) {
    const p = this.planes[key];
    p.dirty = true;
    p._pixelCache = null;
  }

  // draw a stamp centred at (px, py) with pixel half-sizes (rx, ry)
  _drawStamp(key, stampName, px, py, rx, ry, { angle = 0, sx = 1, sy = 1, alpha = 1 } = {}) {
    const p = this.planes[key];
    const stamp = this.stamps[stampName] || this.stamps.pool;
    const c = p.ctx;
    c.save();
    c.translate(px, py);
    if (angle) c.rotate(angle);
    c.globalAlpha = clamp(alpha, 0, 1);
    const w = Math.max(1.6, rx * 2 * sx), h = Math.max(1.6, ry * 2 * sy);
    c.drawImage(stamp, -w / 2, -h / 2, w, h);
    c.restore();
    this._mark(key);
  }

  // ------------------------------------------------------------------ floor paint
  _paintFloor({ x, z, area = 0.0004, shape = 'pool', rot = null, sx = 1, alpha = 0.92, kind = '' } = {}) {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return false;
    const B = this.bounds;
    if (x < B.minX || x > B.maxX || z < B.minZ || z > B.maxZ) return false;
    const p = this.planes.floor;
    const { px, py } = this._toCanvas('floor', x, 0, z);
    const areaM = Math.max(1e-5, +area || 0.0004);
    const r = Math.sqrt(areaM / Math.PI);
    // visual radius is a little larger than the equivalent-area circle
    const rx = Math.max(1.8, r * p.pxPerMA * 1.45) * (sx || 1);
    const ry = Math.max(1.8, r * p.pxPerMB * 1.45);
    const angle = rot == null ? this._rnd() * TAU : rot;
    const isPool = shape === 'pool' || kind === 'pool' || kind === 'pool-growth' || kind === 'splash-feed' || kind === 'run-pool';
    const isStreak = shape === 'smear' || shape === 'splat' || shape === 'spatter' || sx > 1.2;
    const isDrop = shape === 'drop' && !isPool && !isStreak;
    const stamp = isDrop ? 'drop' : shape === 'smear' ? 'smear' : (isPool ? 'pool' : 'splat');
    if (isPool) {
      this._drawStamp('floor', 'pool', px, py, rx, ry, { angle, alpha: 0.9 * (alpha || 0.92) });
      // a couple of tiny satellite specks around a fresh pool (kept subtle)
      if (kind === 'pool') {
        const n = 2;
        for (let i = 0; i < n; i++) {
          const a = this._rnd() * TAU, d = rx * (0.85 + 0.45 * this._rnd());
          const rr = Math.max(1.1, rx * (0.045 + 0.05 * this._rnd()));
          this._drawStamp('floor', 'drop', px + Math.cos(a) * d, py + Math.sin(a) * d, rr, rr, { alpha: 0.7 });
        }
      }
    } else {
      const rt = isDrop ? rx * 0.6 : rx;
      this._drawStamp('floor', stamp, px, py, rt, ry * (isDrop ? 0.6 : 1), { angle, sx: isStreak ? Math.max(1, sx || 1) * 1.25 : 1, alpha: 0.92 * (alpha || 0.92) });
    }
    this.paintOps++;
    if (isPool) this.poolOps++; else this.decalOps++;
    this.last = { surface: 'floor', x: +x.toFixed(3), z: +z.toFixed(3), radiusM: +r.toFixed(4), shape, kind: kind || shape, ops: this.paintOps };
    return true;
  }

  // ------------------------------------------------------------------ wall / ceiling / door paint
  _paintWallOrCeiling(key, info) {
    const { x, y, z } = info;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return false;
    if (y < -0.02 || y > 3.06) return false;
    const p = this.planes[key];
    const { px, py } = this._toCanvas(key, x, y, z);
    if (px < -4 || px > p.def.w + 4 || py < -4 || py > p.def.h + 4) return false;
    const areaM = Math.max(1e-5, +info.area || 0.0004);
    const r = Math.sqrt(areaM / Math.PI);
    const rad = Math.max(3.4, r * p.pxPerM * 1.45);
    const shape = info.shape || 'drop';
    let angle = info.rot;
    let sx = info.sx || 1;
    if (info.dir) {
      // travel direction in canvas space: horizontal tangent, -dir.y is canvas down
      const dx = key[0] === 'x' ? (info.dir.z || 0) : (info.dir.x || 0);
      const dy = -(info.dir.y || 0);
      if (Math.hypot(dx, dy) > 1e-4) angle = Math.atan2(dy, dx);
    }
    if (angle == null) angle = this._rnd() * TAU;
    const stamp = shape === 'drop' && areaM < 0.0011 ? 'drop' : (shape === 'smear' ? 'smear' : 'splat');
    const stretch = Math.max(1, sx || 1) * (stamp === 'drop' ? 1 : 1.18);
    const baseAlpha = clamp(info.alpha == null ? 0.92 : info.alpha, 0, 1);
    this._drawStamp(key, stamp, px, py, rad, rad, { angle, sx: stretch, alpha: baseAlpha });
    // satellite spatter around the impact: makes a drop hit read as wet blood, not a scratch mark
    if (shape !== 'smear') {
      const nSp = areaM > 0.006 ? 5 : 3;
      for (let i = 0; i < nSp; i++) {
        const sa = this._rnd() * TAU, sd = rad * (1.15 + 0.95 * this._rnd());
        const sr = Math.max(1.1, rad * (0.12 + 0.16 * this._rnd()));
        this._drawStamp(key, 'drop', px + Math.cos(sa) * sd, py + Math.sin(sa) * sd, sr, sr, { angle: sa, alpha: 0.72 * baseAlpha });
      }
    }

    p.ops++;
    this.paintOps++;
    this.decalOps++;
    if (key === 'ceiling') this.ceilingOps++;
    else { this.wallOps++; if (key === 'door') this.doorOps++; }
    this.last = { surface: key, x: +x.toFixed(3), y: +y.toFixed(3), z: +z.toFixed(3), radiusM: +r.toFixed(4), shape, kind: info.kind || shape, ops: this.paintOps };

    // gravity: only walls get a run (ceiling blood cannot run up)
    if (key !== 'ceiling' && y > 0.07 && !info.noRun) {
      const lenM0 = info.runLength != null ? +info.runLength : 0.09 + areaM * 24 + (info.volML || 0) * 5.2;
      const vary = 0.8 + 0.45 * this._rnd();
      const lenM = clamp(lenM0 * vary, 0.045, 1.15);
      this._startRun(key, px, py, { x, y, z }, rad, lenM, info);
    }
    return true;
  }

  _startRun(key, px, py, hit, radPx, lenM, info) {
    const p = this.planes[key];
    const availM = Math.max(0, (hit.y - 0.015));
    const total = Math.min(lenM, availM);
    if (total < 0.03) return null;
    if (this._runs.length >= MAX_RUNS) this._runs.shift();
    const volML = info.volML || Math.min(0.16, 0.02 + (info.area || 0.0004) * 4.5);
    const speed = (0.1 + Math.min(0.22, total * 0.22)) * (0.82 + 0.36 * this._rnd());
    // rivulets are slim: 0.6 - 1.8 cm wide, never a paint pillar, whatever the splat size
    const wBase = clamp(radPx * (info.volML ? 0.19 : 0.17), 1.8, 4.4) * (0.86 + 0.3 * this._rnd());
    const run = {
      plane: key, px0: px, px: px, py0: py, pxTip: px, pyTip: py,
      lenM: total, remM: total, travelled: 0,
      speedMps: speed,
      width: wBase, amp: Math.min(2.6, wBase * 0.5),
      wobblePhase: this._rnd() * TAU,
      volML, hit: { x: hit.x, y: hit.y, z: hit.z }, hx: hit.x, hz: hit.z
    };
    this._runs.push(run);
    return run;
  }

  // Where a run that reaches the floor leaves its puddle: on the floor overlay, next to the
  // wall base but fully clear of the wall cushion mesh and of the floor overlay edges.
  _baseFloorPoint(run, tipPx, halfShort, halfLong) {
    const b = WALL_BASE[run.plane];
    if (!b) return null;
    const a = this._worldAFromCanvas(run.plane, tipPx);
    const gap = 0.035;                       // clear space between wall surface and puddle edge
    if (b.axis === 'z') {                    // x wall: puddle runs along z
      const x = b.x + (b.x < 0 ? 1 : -1) * (halfShort + gap);
      const z = clamp(a, WALL_BASE.zNeg.z + 0.06 + halfLong, WALL_BASE.zPos.z - 0.06 - halfLong);
      return { x, z };
    }
    // z wall / door: puddle runs along x
    const z = run.plane === 'door'
      ? FLOOR_EDGE.maxZ - 0.035 - halfShort   // in front of the door slot, inside the floor overlay
      : b.z + (b.z < 0 ? 1 : -1) * (halfShort + gap);
    const x = clamp(a, WALL_BASE.xNeg.x + 0.06 + halfLong, WALL_BASE.xPos.x - 0.06 - halfLong);
    return { x, z };
  }

  // ------------------------------------------------------------------ public paint entry points
  // Floor-only legacy entry: paint({ x, z, area, shape, rot, sx, alpha, kind })
  paint(info = {}) {
    return this.paintSurface({ ...info, normal: info.normal || { x: 0, y: 1, z: 0 } });
  }

  // Unified entry for floor pools, gore decals, wall splats and falling blood drops.
  paintSurface(info = {}) {
    if (!info) return false;
    const n = info.normal || { x: 0, y: 1, z: 0 };
    const key = planeFromNormal(n.x || 0, n.y || 0, n.z || 0, info.z || 0);
    if (key === 'floor') {
      return this._paintFloor({
        x: info.x, z: info.z, area: info.area, shape: info.shape || 'pool',
        rot: info.rot, sx: info.sx, alpha: info.alpha, kind: info.kind || ''
      });
    }
    return this._paintWallOrCeiling(key, info);
  }

  // A blood drop splashes onto a wall / door / ceiling: splat + gravity run.
  surfaceImpact(info = {}) {
    const shape = info.shape || ((info.speed || 0) > 1.1 ? 'splat' : 'drop');
    return this.paintSurface({ ...info, shape, kind: info.kind || 'wall-drop' });
  }

  // ------------------------------------------------------------------ per-frame liquid updates
  update(dt = 1 / 60) {
    const h = clamp(+dt || 0, 0, 0.1);
    if (h > 0 && this._runs.length) {
      for (let i = this._runs.length - 1; i >= 0; i--) {
        const r = this._runs[i], p = this.planes[r.plane], c = p.ctx;
        const stepM = Math.min(r.remM, r.speedMps * h);
        if (stepM <= 1e-6) { this._finishRun(i, false); continue; }
        const stepPx = stepM * p.pxPerMB;
        const y0 = r.pyTip, y1 = y0 + stepPx;
        const m1 = r.travelled + stepM;
        const prog1 = clamp(m1 / Math.max(1e-4, r.lenM), 0, 1);
        // gravity rivulet: starts under the splat, meanders a little, narrows as it dries
        const xAt = (m) => clamp(r.px0 + Math.sin(r.wobblePhase + m * 8.6) * r.amp * (0.2 + 0.8 * Math.min(1, m / 0.1)), 1, p.def.w - 1);
        const x1 = xAt(m1);
        const wMid = r.width * (1.02 - 0.3 * prog1);
        c.save();
        c.lineCap = 'round';
        c.lineJoin = 'round';
        // dark rim, then the wet core
        c.strokeStyle = `rgba(66,4,7,${(0.5 - 0.16 * prog1).toFixed(3)})`;
        c.lineWidth = Math.max(1.6, wMid * 1.55);
        c.beginPath(); c.moveTo(r.pxTip, y0); c.quadraticCurveTo((r.pxTip + x1) / 2, (y0 + y1) / 2, x1, y1); c.stroke();
        c.strokeStyle = `rgba(116,8,11,${(0.88 - 0.26 * prog1).toFixed(3)})`;
        c.lineWidth = Math.max(1.1, wMid);
        c.beginPath(); c.moveTo(r.pxTip, y0); c.quadraticCurveTo((r.pxTip + x1) / 2, (y0 + y1) / 2, x1, y1); c.stroke();
        // wet highlight down the middle of the fresh streak
        if (wMid > 2.6) {
          c.strokeStyle = `rgba(176,34,34,${(0.32 - 0.18 * prog1).toFixed(3)})`;
          c.lineWidth = Math.max(0.6, wMid * 0.26);
          c.beginPath(); c.moveTo(r.pxTip, y0); c.lineTo(x1 - wMid * 0.18, y1); c.stroke();
        }
        // hanging bead at the tip: grows as it collects blood
        const bead = Math.max(1.5, r.width * (0.72 + 0.62 * prog1));
        const by = y1 + bead * 0.18;
        const gr = c.createRadialGradient(x1 - bead * 0.25, by - bead * 0.25, 0, x1, by, bead * 1.55);
        gr.addColorStop(0, 'rgba(170,26,26,0.95)');
        gr.addColorStop(0.5, 'rgba(112,8,11,0.92)');
        gr.addColorStop(0.86, 'rgba(84,5,9,0.55)');
        gr.addColorStop(1, 'rgba(70,4,7,0)');
        c.fillStyle = gr;
        c.beginPath(); c.arc(x1, by, bead * 1.55, 0, TAU); c.fill();
        c.restore();
        p.ops++; p.dirty = true; p._pixelCache = null;
        this.paintOps++; this.runOps++;
        r.pxTip = x1; r.pyTip = y1; r.remM -= stepM; r.travelled = m1; r.px = x1;
        const worldY = this._worldYFromCanvas(r.plane, r.pyTip);
        const hitBottom = worldY <= 0.035;
        if (hitBottom || r.remM <= 1e-4) this._finishRun(i, hitBottom);
      }
    }
    // flush changed canvases to the GPU
    for (const key of PLANE_KEYS) {
      const p = this.planes[key];
      if (p.dirty) { p.texture.needsUpdate = true; p.dirty = false; }
    }
  }

  _finishRun(index, hitBottom) {
    const r = this._runs[index];
    if (!r) return;
    this._runs.splice(index, 1);
    this.runsDone++;
    if (!hitBottom) {
      // stopped on the wall: a fat wet bead hangs at the tip of the rivulet
      const p = this.planes[r.plane], c = p.ctx;
      const x = r.pxTip, y = r.pyTip, br = Math.max(1.9, r.width * 1.12);
      c.save();
      const gr = c.createRadialGradient(x - br * 0.22, y - br * 0.25, 0, x, y, br * 1.8);
      gr.addColorStop(0, 'rgba(180,32,32,0.96)');
      gr.addColorStop(0.45, 'rgba(122,9,12,0.95)');
      gr.addColorStop(0.8, 'rgba(88,5,9,0.7)');
      gr.addColorStop(1, 'rgba(70,4,7,0)');
      c.fillStyle = gr;
      c.beginPath(); c.ellipse(x, y, br * 1.0, br * 1.28, 0, 0, TAU); c.fill();
      c.restore();
      p.ops++; p.dirty = true; p._pixelCache = null;
      this.paintOps++; this.runOps++;
      return;
    }
    // run reached the floor: the blood pools on the floor at the base of the wall
    const areaM = Math.max(0.0032, (r.volML || 0.05) * 0.05);
    const rEq = Math.sqrt(areaM / Math.PI);
    const stretch = 1.35;
    // visible stamp radius is ~0.75 of the drawn half-size
    const halfShort = rEq * 1.45 * 0.75;
    const halfLong = halfShort * stretch;
    const pos = this._baseFloorPoint(r, r.pxTip, halfShort, halfLong);
    if (pos) {
      const wb = WALL_BASE[r.plane];
      this._paintFloor({
        x: pos.x, z: pos.z, area: areaM, shape: 'pool', kind: 'run-pool', alpha: 0.94,
        rot: wb && wb.axis === 'z' ? Math.PI / 2 : 0, sx: stretch
      });
      this.runPools++;
      this.runPoolList.push({ plane: r.plane, x: +pos.x.toFixed(3), z: +pos.z.toFixed(3) });
      if (this.runPoolList.length > 64) this.runPoolList.shift();
    }
  }

  reset() {
    for (const key of PLANE_KEYS) {
      const p = this.planes[key];
      p.ctx.clearRect(0, 0, p.def.w, p.def.h);
      p.ops = 0; p.dirty = true; p._pixelCache = null;
    }
    this._runs.length = 0;
    this.paintOps = 0; this.poolOps = 0; this.decalOps = 0;
    this.wallOps = 0; this.ceilingOps = 0; this.doorOps = 0;
    this.runOps = 0; this.runsDone = 0; this.runPools = 0;
    this.runPoolList.length = 0;
    this.last = null;
    this._rnd = mulberry32(0xC311);
  }

  _pixelCount(key) {
    const p = this.planes[key];
    if (p._pixelCache != null) return p._pixelCache;
    const data = p.ctx.getImageData(0, 0, p.def.w, p.def.h).data;
    let n = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i] > 10) n++;
    p._pixelCache = n;
    return n;
  }

  summary() {
    const planes = {};
    for (const key of PLANE_KEYS) {
      const p = this.planes[key];
      planes[key] = { label: p.def.label, triangles: p.tris, canvas: [p.def.w, p.def.h], ops: p.ops, pixels: this._pixelCount(key) };
    }
    return {
      triangles: this._triCount, size: this.planes.floor.def.w, paintOps: this.paintOps,
      poolOps: this.poolOps, decalOps: this.decalOps, wallOps: this.wallOps,
      ceilingOps: this.ceilingOps, doorOps: this.doorOps,
      runOps: this.runOps, runsActive: this._runs.length, runsDone: this.runsDone, runPools: this.runPools,
      runPoolList: this.runPoolList.slice(), last: this.last, planes, bounds: { ...this.bounds }
    };
  }
}

export { CellFloorBlood as CellBlood };
