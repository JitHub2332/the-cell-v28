// =====================================================================================
// GoreSystem/blood.js - blood decals, pooled spray bursts, world-anchored pooling.
//
// Fixed budgets:
//   - decal ring buffer .......... 48 slots (oldest overwritten)
//   - pooled spray bursts ........ 24 slots (ring)
//   - world-space pool nodes ..... 64 nodes (ring), re-anchored every 0.22 m
//   - blood drops ................ 220 particles (one THREE.Points cloud)
//
// Pool nodes live in a scene-root group at world coordinates. They are NEVER parented
// to a moving bone. A continuous bleed source keeps its own anchor; when the source
// moves 0.22 m from its current anchor, the next pool node is claimed from the ring.
// =====================================================================================

import * as THREE from 'three';

export const BLOOD_RGB = [112, 8, 10];
export const BLOOD_LIMITS = {
  MAX_DECALS: 48,
  MAX_SPRAY_BURSTS: 24,
  MAX_POOL_NODES: 64,
  REANCHOR_DIST: 0.22,
  MAX_DROPS: 220,
  MAX_TEETH: 12,
  MAX_BLEED_SOURCES: 32,
  POOL_MAX_RADIUS: 0.5
};

const rgba = (a) => `rgba(${BLOOD_RGB[0]},${BLOOD_RGB[1]},${BLOOD_RGB[2]},${a.toFixed(3)})`;
const rim = (a) => `rgba(${(BLOOD_RGB[0] * 0.62) | 0},${(BLOOD_RGB[1] * 0.6) | 0},${(BLOOD_RGB[2] * 0.6) | 0},${a.toFixed(3)})`;

function makeTexture(size, draw) {
  if (typeof document !== 'undefined') {
    const cv = document.createElement('canvas');
    cv.width = cv.height = size;
    const c = cv.getContext('2d');
    draw(c, size);
    const t = new THREE.CanvasTexture(cv);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  }
  // headless fallback: a DataTexture with the same single blood colour
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const dx = (x / size - 0.5) * 2, dy = (y / size - 0.5) * 2;
    const d = Math.hypot(dx, dy);
    const a = Math.max(0, Math.min(1, 1 - d));
    const i = (y * size + x) * 4;
    data[i] = BLOOD_RGB[0]; data[i + 1] = BLOOD_RGB[1]; data[i + 2] = BLOOD_RGB[2];
    data[i + 3] = Math.round(255 * a);
  }
  const t = new THREE.DataTexture(data, size, size);
  t.colorSpace = THREE.SRGBColorSpace;
  t.needsUpdate = true;
  return t;
}

function poolTexture() {
  return makeTexture(256, (c, size) => {
    const cx = size / 2, cy = size / 2, lobes = [];
    for (let i = 0; i < 11; i++) {
      const a = (i / 11) * Math.PI * 2 + 0.37 * i, d = size * (0.05 + 0.13 * ((i * 7) % 5) / 5);
      lobes.push([cx + Math.cos(a) * d, cy + Math.sin(a) * d, size * (0.15 + 0.12 * ((i * 3) % 4) / 4)]);
    }
    lobes.push([cx, cy, size * 0.27]);
    c.fillStyle = rim(0.95);
    for (const [x, y, r] of lobes) { c.beginPath(); c.arc(x, y, r + size * 0.016, 0, 7); c.fill(); }
    c.fillStyle = rgba(0.97);
    for (const [x, y, r] of lobes) { c.beginPath(); c.arc(x, y, r, 0, 7); c.fill(); }
    c.save(); c.beginPath();
    for (const [x, y, r] of lobes) { c.moveTo(x + r, y); c.arc(x, y, r, 0, 7); }
    c.clip();
    const cg = c.createRadialGradient(cx, cy, 0, cx, cy, size * 0.24);
    cg.addColorStop(0, rim(0.5)); cg.addColorStop(0.7, rim(0.2)); cg.addColorStop(1, rim(0));
    c.fillStyle = cg; c.fillRect(0, 0, size, size);
    c.restore();
  });
}

function splatTexture() {
  return makeTexture(192, (c, size) => {
    const cx = size / 2, cy = size / 2, n = 11;
    c.fillStyle = rgba(0.95);
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + 0.23;
      const len = size * (0.16 + 0.12 * ((i * 5) % 3) / 3), w = size * (0.012 + 0.02 * ((i * 2) % 4) / 4);
      c.beginPath();
      c.moveTo(cx + Math.cos(a - 0.5) * w, cy + Math.sin(a - 0.5) * w);
      c.quadraticCurveTo(cx + Math.cos(a) * len * 0.6, cy + Math.sin(a) * len * 0.6, cx + Math.cos(a) * len, cy + Math.sin(a) * len);
      c.quadraticCurveTo(cx + Math.cos(a) * len * 0.6, cy + Math.sin(a) * len * 0.6, cx + Math.cos(a + 0.5) * w, cy + Math.sin(a + 0.5) * w);
      c.closePath(); c.fill();
    }
    c.beginPath(); c.arc(cx, cy, size * 0.15, 0, 7); c.fill();
  });
}

function spatterTexture() {
  return makeTexture(128, (c, size) => {
    const cx = size / 2, cy = size / 2;
    c.fillStyle = rgba(0.95);
    c.beginPath(); c.arc(cx, cy, size * 0.16, 0, 7); c.fill();
    for (let i = 0; i < 16; i++) {
      const a = i * 2.399, d = size * (0.18 + 0.08 * ((i * 3) % 5));
      c.fillStyle = rgba(0.78 + 0.04 * (i % 5));
      c.beginPath(); c.ellipse(cx + Math.cos(a) * d, cy + Math.sin(a) * d, size * 0.03, size * 0.016, a, 0, 7); c.fill();
    }
  });
}

function dropDecalTexture() {
  return makeTexture(64, (c, size) => {
    const cx = size / 2, cy = size / 2;
    c.fillStyle = rim(0.95); c.beginPath(); c.arc(cx, cy, size * 0.27, 0, 7); c.fill();
    c.fillStyle = rgba(0.95); c.beginPath(); c.arc(cx, cy, size * 0.25, 0, 7); c.fill();
  });
}

function smearTexture() {
  return makeTexture(128, (c, size) => {
    for (let i = 0; i < 7; i++) {
      const y = size * (0.35 + 0.04 * i), w = size * (0.03 + 0.02 * (i % 3));
      const g = c.createLinearGradient(size * 0.1, 0, size * 0.95, 0);
      g.addColorStop(0, rgba(0.92)); g.addColorStop(0.6, rgba(0.55)); g.addColorStop(1, rgba(0));
      c.strokeStyle = g; c.lineWidth = w; c.lineCap = 'round';
      c.beginPath(); c.moveTo(size * 0.12, y); c.lineTo(size * (0.6 + 0.06 * (i % 4)), y); c.stroke();
    }
  });
}

function dropSpriteTexture() {
  return makeTexture(64, (c, size) => {
    const g = c.createLinearGradient(0, 0, 0, size);
    g.addColorStop(0, rgba(0.95)); g.addColorStop(1, rgba(0.35));
    c.fillStyle = g; c.beginPath(); c.ellipse(size / 2, size / 2, size * 0.11, size * 0.4, 0, 0, 7); c.fill();
  });
}

export function createBloodSystem(opts = {}) {
  const scene = opts.scene || new THREE.Scene();
  // optional external raycast hook: (origin, dir, maxDist) -> { point, normal?, distance } | null
  const raycast = typeof opts.raycast === 'function' ? opts.raycast : null;
  const floorY = typeof opts.floorY === 'function' ? opts.floorY : () => (opts.floorY || 0);
  const rand = typeof opts.rand === 'function' ? opts.rand : Math.random;

  const limits = Object.assign({}, BLOOD_LIMITS, opts.limits || {});
  if (limits.MAX_DECALS !== 48) limits.MAX_DECALS = 48;
  if (limits.MAX_SPRAY_BURSTS !== 24) limits.MAX_SPRAY_BURSTS = 24;
  if (limits.MAX_POOL_NODES !== 64) limits.MAX_POOL_NODES = 64;

  const root = new THREE.Group();
  root.name = 'blood-world-anchored';
  scene.add(root);
  const decalGroup = new THREE.Group(); decalGroup.name = 'blood-decals';
  const poolGroup = new THREE.Group(); poolGroup.name = 'blood-pools';
  root.add(poolGroup, decalGroup);        // world space, never a bone child

  // ------------------------------------------------------------------ shared materials
  const textures = {
    pool: poolTexture(), splat: splatTexture(), spatter: spatterTexture(),
    drop: dropDecalTexture(), smear: smearTexture(), sprite: dropSpriteTexture()
  };
  const geo = new THREE.PlaneGeometry(1, 1);
  const mats = {};
  for (const key of Object.keys(textures)) {
    if (key === 'sprite') continue;
    mats[key] = new THREE.MeshBasicMaterial({
      map: textures[key], transparent: true, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -2
    });
  }
  const qFlat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);
  const qSpin = new THREE.Quaternion();
  const Y_AXIS = new THREE.Vector3(0, 1, 0);

  // ------------------------------------------------------------------ decal ring buffer (48)
  const decals = [];
  let decalNext = 0;
  for (let i = 0; i < limits.MAX_DECALS; i++) {
    const mesh = new THREE.Mesh(geo, mats.spatter);
    mesh.visible = false; mesh.frustumCulled = true; mesh.renderOrder = 2;
    decalGroup.add(mesh);
    decals.push({ i, used: false, shape: null, x: 0, y: 0, z: 0, r: 0.05, rot: 0, sx: 1, age: 0, mesh, _shape: '' });
  }
  function writeDecal(d) {
    if (!d.used) { d.mesh.visible = false; return; }
    d.mesh.visible = true;
    d.mesh.material = mats[d.shape] || mats.spatter;
    d.mesh.position.set(d.x, d.y + 0.004, d.z);
    qSpin.setFromAxisAngle(Y_AXIS, d.rot);
    d.mesh.quaternion.copy(qSpin).multiply(qFlat);
    d.mesh.scale.set(d.r * 2 * d.sx, d.r * 2, 1);
  }
  // claim the next decal slot (ring: overwrite the oldest)
  function putDecal(shape, x, z, y, r, rot = rand() * 6.283, sx = 1) {
    const d = decals[decalNext];
    decalNext = (decalNext + 1) % limits.MAX_DECALS;
    Object.assign(d, { used: true, shape, x, y, z, r, target: r, rot, sx, age: 0 });
    writeDecal(d);
    return d;
  }

  // ------------------------------------------------------------------ pool nodes (64, world anchored)
  const pools = [];
  let poolNext = 0;
  for (let i = 0; i < limits.MAX_POOL_NODES; i++) {
    const mesh = new THREE.Mesh(geo, mats.pool);
    mesh.visible = false; mesh.renderOrder = 2;
    poolGroup.add(mesh);
    pools.push({ i, used: false, x: 0, y: 0, z: 0, r: 0.04, target: 0.04, rot: 0, age: 0, amount: 0, mesh });
  }
  function writePool(p) {
    if (!p.used) { p.mesh.visible = false; return; }
    p.mesh.visible = true;
    p.mesh.position.set(p.x, p.y + 0.005, p.z);
    qSpin.setFromAxisAngle(Y_AXIS, p.rot);
    p.mesh.quaternion.copy(qSpin).multiply(qFlat);
    p.mesh.scale.set(p.r * 2, p.r * 2, 1);
  }
  function eachPool(fn) { for (const p of pools) if (p.used) fn(p); }
  // world-space pool node: merges into a nearby pool or claims the next node of 64
  function pool(x, z, y = floorY(), area = 0.02, anchor = null) {
    const add = Math.max(0.0001, area) * 1.3;
    const newR = Math.sqrt(add);
    let best = null, bestD = Infinity;
    eachPool((p) => {
      if (Math.abs(p.y - y) > 0.06) return;
      const d = Math.hypot(p.x - x, p.z - z);
      if (d > p.r * 0.75 + newR * 0.9) return;
      if (d < bestD) { bestD = d; best = p; }
    });
    if (best) {
      const a = best.target * best.target, b = add;
      best.x = (best.x * a + x * b) / (a + b);
      best.z = (best.z * a + z * b) / (a + b);
      best.target = Math.min(limits.POOL_MAX_RADIUS, Math.sqrt(a + b));
      best.amount += area;
      if (anchor) best.anchor = { x: anchor.x, z: anchor.z };
      writePool(best);
      return best;
    }
    const p = pools[poolNext];
    poolNext = (poolNext + 1) % limits.MAX_POOL_NODES;
    Object.assign(p, { used: true, x, z, y, r: 0.04, target: Math.min(limits.POOL_MAX_RADIUS, newR),
      rot: rand() * 6.283, age: 0, amount: area, anchor: anchor || { x, z } });
    writePool(p);
    return p;
  }

  // ------------------------------------------------------------------ drops (Points cloud)
  const dropGeo = new THREE.BufferGeometry();
  const dropPos = new Float32Array(limits.MAX_DROPS * 3);
  dropGeo.setAttribute('position', new THREE.BufferAttribute(dropPos, 3));
  const dropMat = new THREE.PointsMaterial({
    map: textures.sprite, transparent: true, depthWrite: false,
    color: 0xffffff, opacity: 0.95, sizeAttenuation: true, alphaTest: 0.02, size: 0.045
  });
  const dropsPoints = new THREE.Points(dropGeo, dropMat);
  dropsPoints.frustumCulled = false; dropsPoints.renderOrder = 3;
  root.add(dropsPoints);
  const dropState = [];
  for (let i = 0; i < limits.MAX_DROPS; i++) {
    dropState.push({ life: 0, vx: 0, vy: 0, vz: 0, floor: 0, burst: -1, prevY: 0 });
    dropPos[i * 3 + 1] = -100;
  }
  let dropNext = 0, landedCount = 0, stuckCount = 0;

  function drip(x, y, z, vx = 0, vy = -0.6, vz = 0, floor = null, burstId = -1) {
    const i = dropNext; dropNext = (dropNext + 1) % limits.MAX_DROPS;
    const d = dropState[i];
    d.life = 0.001; d.vx = vx; d.vy = vy; d.vz = vz;
    d.floor = floor == null ? floorY() : floor; d.burst = burstId; d.prevY = y;
    dropPos[i * 3] = x; dropPos[i * 3 + 1] = y; dropPos[i * 3 + 2] = z;
    return i;
  }
  function spurt(x, y, z, dir, n = 5, floor = null) {
    const d = dir || { x: 0, y: 0.2, z: 0 };
    for (let k = 0; k < n; k++) {
      drip(x, y, z,
        d.x * (0.7 + rand()) + (rand() - 0.5) * 0.5,
        d.y * (0.5 + rand() * 0.8) + 0.4,
        d.z * (0.7 + rand()) + (rand() - 0.5) * 0.5, floor);
    }
  }

  // ------------------------------------------------------------------ pooled spray bursts (24)
  const bursts = [];
  let burstNext = 0, burstCount = 0;
  for (let i = 0; i < limits.MAX_SPRAY_BURSTS; i++) bursts.push({ i, active: false, x: 0, y: 0, z: 0, dir: null, t: 0, life: 0.3, drops: 0 });
  function burst(origin, dir, info = {}) {
    const i = burstNext; burstNext = (burstNext + 1) % limits.MAX_SPRAY_BURSTS;
    const b = bursts[i];
    const n = Math.max(1, info.n != null ? info.n : 14);
    const speed = info.speed != null ? info.speed : 3.0;
    const d = dir ? { x: dir.x, y: dir.y, z: dir.z } : { x: 0, y: 0.3, z: 1 };
    Object.assign(b, { active: true, x: origin.x, y: origin.y, z: origin.z, dir: d, t: 0, life: 0.35, drops: n, speed });
    const floor = info.floor != null ? info.floor : floorY();
    for (let k = 0; k < n; k++) {
      const spread = (rand() - 0.5) * (info.spread != null ? info.spread : 0.45);
      const sp = speed * (0.55 + rand() * 0.75);
      drip(origin.x, origin.y, origin.z,
        (d.x * speed + spread), d.y * speed * 0.6 + 1.0 + rand() * 1.2, d.z * speed + spread, floor, i);
      // speed variation applied through the velocity scale is close enough for pools
      const idx = (dropNext - 1 + limits.MAX_DROPS) % limits.MAX_DROPS;
      dropState[idx].vx = (d.x * speed + spread) * 0.6;
      dropState[idx].vz = (d.z * speed + spread) * 0.6;
      void sp;
    }
    burstCount++;
    return b;
  }

  // Directional raycast splatter: find the surface along the blood direction and lay
  // decals + a burst there. Falls back to the floor plane when no raycast hook exists.
  function splatter(info = {}) {
    const o = info.origin || { x: 0, y: 1.2, z: 0 };
    const dirRaw = info.dir || { x: 0, y: 0, z: 1 };
    const dl = Math.hypot(dirRaw.x, dirRaw.y, dirRaw.z) || 1;
    const dir = { x: dirRaw.x / dl, y: dirRaw.y / dl, z: dirRaw.z / dl };
    const maxDist = info.maxDist != null ? info.maxDist : 6;
    let hit = null;
    if (raycast) {
      try { hit = raycast(o, dir, maxDist); } catch (e) { hit = null; }
    }
    if (!hit) {
      const fy = info.floor != null ? info.floor : floorY();
      if (dir.y < -1e-4) {
        const t = (fy - o.y) / dir.y;
        if (t > 0 && t <= maxDist) hit = { point: { x: o.x + dir.x * t, y: fy, z: o.z + dir.z * t }, normal: { x: 0, y: 1, z: 0 }, distance: t };
      }
    }
    if (!hit) return { hit: null, burst: null };
    const amt = info.amount != null ? info.amount : 1;
    const hp = hit.point;
    const floor = info.floor != null ? info.floor : floorY();
    const b = burst(o, dir, { n: Math.round(8 + 8 * amt), speed: info.speed != null ? info.speed : 2.6, floor, spread: info.spread });
    // decals at the impact spot (and a little along the direction)
    const r0 = (info.radius != null ? info.radius : 0.09) * (0.7 + 0.5 * amt);
    const dirH = { x: dir.x, z: dir.z };
    if (Math.abs(hp.y - floor) < 0.08) {
      const dec = splash(hp.x, hp.z, floor, r0, dirH);
      if (amt >= 1.3) splash(hp.x + dir.x * 0.12, hp.z + dir.z * 0.12, floor, r0 * 0.65, dirH);
      return { hit, burst: b, decal: dec };
    }
    // wall / body hit: lay a stretched decal on that plane's height
    const dec = putDecal('splat', hp.x, hp.z, hp.y, r0, Math.atan2(-dir.z, dir.x), 1.45);
    return { hit, burst: b, decal: dec };
  }

  // ------------------------------------------------------------------ decal helpers
  function splash(x, z, y = null, r = 0.16, dir = null) {
    if (y == null) y = floorY();
    if (r >= 0.12) {
      const p = pool(x, z, y, r * r * 0.6);
      return { shape: 'pool', pool: p };
    }
    // feed a nearby pool instead of stacking another decal
    let fed = null;
    eachPool((p) => {
      if (fed || Math.abs(p.y - y) > 0.06) return;
      if (Math.hypot(p.x - x, p.z - z) < p.r * 0.55) {
        p.target = Math.min(limits.POOL_MAX_RADIUS, Math.sqrt(p.target * p.target + r * r * 0.3));
        fed = p;
      }
    });
    if (fed) return { shape: 'pool', pool: fed };
    let rot = rand() * 6.283, sx = 1;
    if (dir) {
      const l = Math.hypot(dir.x, dir.z);
      if (l > 1e-4) { rot = Math.atan2(-dir.z / l, dir.x / l); sx = 1.45; }
    }
    const shape = r > 0.09 ? 'splat' : r > 0.06 ? 'spatter' : 'drop';
    return putDecal(shape, x, z, y, r, rot, sx);
  }
  function streak(x, z, y, dx, dz, len = 0.3) {
    if (y == null) y = floorY();
    return putDecal('smear', x, z, y, Math.max(0.08, len * 0.35), Math.atan2(-dz, dx), 2.8);
  }

  // ------------------------------------------------------------------ teeth (optional, 12)
  const teethMesh = (() => {
    try {
      const g = new THREE.CapsuleGeometry(0.0035, 0.006, 2, 5);
      const m = new THREE.MeshStandardMaterial({ color: 0xf1ead8, roughness: 0.35 });
      const im = new THREE.InstancedMesh(g, m, limits.MAX_TEETH);
      im.frustumCulled = false;
      for (let i = 0; i < limits.MAX_TEETH; i++) im.setMatrixAt(i, new THREE.Matrix4().makeScale(0, 0, 0));
      scene.add(im);
      return im;
    } catch (e) { return null; }
  })();
  const teethState = new Array(limits.MAX_TEETH).fill(null).map(() => ({
    on: false, p: new THREE.Vector3(), v: new THREE.Vector3(), q: new THREE.Quaternion(),
    w: new THREE.Vector3(), floor: 0, rest: false
  }));
  let toothNext = 0, teethOut = 0;
  function teeth(x, y, z, dir, n = 1, floor = null) {
    const fl = floor == null ? floorY() : floor;
    const d = dir || { x: 0, y: 0.2, z: 1 };
    for (let k = 0; k < n; k++) {
      const t = teethState[toothNext]; toothNext = (toothNext + 1) % limits.MAX_TEETH;
      t.on = true; t.rest = false; t.floor = fl;
      t.p.set(x, y, z);
      t.v.set(d.x * 1.5 + (rand() - 0.5), 0.8 + rand(), d.z * 1.5 + (rand() - 0.5));
      t.w.set(rand() * 20, rand() * 20, rand() * 20);
      teethOut++;
      drip(x, y, z, t.v.x * 0.5, 0.2, t.v.z * 0.5, fl);
    }
  }

  // ------------------------------------------------------------------ persistent knuckle blood
  // Persistent for the session: accumulates on a hand and is only cleared by reset().
  const knuckleBlood = { L: 0, R: 0 };
  const knuckleMarks = { L: [], R: [] };
  function smear(side, point, dir, amount = 0.3) {
    const k = side === 'R' ? 'R' : 'L';
    knuckleBlood[k] = Math.min(1, knuckleBlood[k] + amount);
    if (knuckleMarks[k].length < 8) knuckleMarks[k].push({ p: { ...point }, dir: dir ? { ...dir } : null, amount });
    if (typeof opts.onKnuckleBlood === 'function') {
      try { opts.onKnuckleBlood(k, point, dir, amount); } catch (e) { /* ignore */ }
    }
    return knuckleBlood[k];
  }
  function clearKnuckles() { knuckleBlood.L = 0; knuckleBlood.R = 0; knuckleMarks.L.length = 0; knuckleMarks.R.length = 0; }

  // ------------------------------------------------------------------ continuous bleeding sources
  const sources = new Map();     // id -> {x,y,z,rate,acc,dropAcc,poolNode,anchorX,anchorZ,dir}
  function setBleedSource(id, info) {
    if (!info || !(info.rate > 0)) { sources.delete(id); return null; }
    let s = sources.get(id);
    if (!s) {
      if (sources.size >= limits.MAX_BLEED_SOURCES) return null;
      s = { id, x: info.pos.x, y: info.pos.y, z: info.pos.z, rate: info.rate, acc: 0, dropAcc: 0,
        poolNode: null, anchorX: info.pos.x, anchorZ: info.pos.z, dir: info.dir || { x: 0, y: -1, z: 0 } };
      sources.set(id, s);
    }
    s.x = info.pos.x; s.y = info.pos.y; s.z = info.pos.z; s.rate = info.rate;
    if (info.dir) s.dir = info.dir;
    return s;
  }
  function removeBleedSource(id) { sources.delete(id); }

  function updateSource(s, dt) {
    // drops: rate is litres/second; one drop per 0.00025 L
    s.dropAcc += s.rate * dt;
    const dropVol = 0.00025;
    let guard = 0;
    while (s.dropAcc >= dropVol && guard++ < 4) {
      s.dropAcc -= dropVol;
      drip(s.x + (rand() - 0.5) * 0.01, s.y, s.z + (rand() - 0.5) * 0.01,
        (rand() - 0.5) * 0.12 + (s.dir.x || 0) * 0.2, -0.4 - rand() * 0.4, (rand() - 0.5) * 0.12 + (s.dir.z || 0) * 0.2, null);
    }
    // pooling: world-space node under the source; re-anchor every 0.22 m of travel
    const fy = floorY();
    const moved = Math.hypot(s.x - s.anchorX, s.z - s.anchorZ);
    if (!s.poolNode || moved >= limits.REANCHOR_DIST) {
      s.poolNode = pool(s.x, s.z, fy, Math.max(0.0004, s.rate * 0.035), { x: s.x, z: s.z });
      s.anchorX = s.x; s.anchorZ = s.z;
    } else if (Math.abs(s.poolNode.y - fy) < 0.1 && s.poolNode.anchor &&
               Math.hypot(s.poolNode.anchor.x - s.x, s.poolNode.anchor.z - s.z) > 0.02 &&
               Math.hypot(s.poolNode.anchor.x - s.x, s.poolNode.anchor.z - s.z) < limits.REANCHOR_DIST) {
      // keep the pool node's anchor with the source; the node itself stays in world space
      s.poolNode.anchor.x = s.x; s.poolNode.anchor.z = s.z;
    }
    // pool growth is handled in update() toward target radius
    s.poolNode.amount = (s.poolNode.amount || 0) + s.rate * dt;
    s.poolNode.target = Math.min(limits.POOL_MAX_RADIUS,
      Math.max(s.poolNode.target, Math.sqrt(Math.max(0.0016, s.poolNode.amount * 2.2))));
  }

  // ------------------------------------------------------------------ per-frame update
  let dryT = 0;
  function update(dt = 1 / 60) {
    const h = Math.max(0, Math.min(0.05, dt));
    // 1. sources
    for (const s of sources.values()) updateSource(s, h);
    // 2. drops
    let dirty = false;
    for (let i = 0; i < limits.MAX_DROPS; i++) {
      const d = dropState[i];
      if (!d.life) continue;
      d.life += h;
      d.vy -= 9.81 * h;
      const px = dropPos[i * 3], py = dropPos[i * 3 + 1], pz = dropPos[i * 3 + 2];
      const nx = px + d.vx * h, ny = py + d.vy * h, nz = pz + d.vz * h;
      dirty = true;
      // raycast from the current position along the travel step (directional splatter
      // and body sticking), when the host provides a raycast hook
      if (raycast && h > 0) {
        const dx = nx - px, dy = ny - py, dz = nz - pz;
        const len = Math.hypot(dx, dy, dz);
        if (len > 1e-6) {
          let hit = null;
          try { hit = raycast({ x: px, y: py, z: pz }, { x: dx / len, y: dy / len, z: dz / len }, len); } catch (e) { hit = null; }
          if (hit && hit.point) {
            const hp = hit.point;
            if (Math.abs(hp.y - d.floor) < 0.08) {
              const sp = Math.hypot(d.vx, d.vy, d.vz);
              splash(hp.x, hp.z, d.floor, 0.03 + Math.min(0.08, sp * 0.015) + rand() * 0.02, { x: d.vx, z: d.vz });
              landedCount++;
            } else {
              putDecal('spatter', hp.x, hp.z, hp.y, 0.035 + Math.min(0.05, Math.abs(d.vy) * 0.008), rand() * 6.283, 1.15);
              landedCount++;
            }
            dropPos[i * 3 + 1] = -100; d.life = 0;
            continue;
          }
        }
      }
      // floor plane
      if (ny <= d.floor + 0.005) {
        const sp = Math.hypot(d.vx, d.vy, d.vz);
        splash(nx, nz, d.floor, 0.03 + Math.min(0.08, sp * 0.015) + rand() * 0.02, { x: d.vx, z: d.vz });
        dropPos[i * 3 + 1] = -100; d.life = 0; landedCount++;
        continue;
      }
      dropPos[i * 3] = nx; dropPos[i * 3 + 1] = ny; dropPos[i * 3 + 2] = nz;
      if (d.life > 5) { dropPos[i * 3 + 1] = -100; d.life = 0; }
    }
    if (dirty) dropGeo.attributes.position.needsUpdate = true;
    // 3. bursts age out
    for (const b of bursts) {
      if (!b.active) continue;
      b.t += h;
      if (b.t >= b.life) b.active = false;
    }
    // 4. pools grow toward their target radius (liquid spread, fast then slow)
    let poolDirty = false;
    for (const p of pools) {
      if (!p.used) continue;
      if (p.r < p.target - 1e-3) {
        p.r += (p.target - p.r) * Math.min(1, h * 0.9);
        writePool(p); poolDirty = true;
      }
    }
    void poolDirty;
    // 5. decals dry/darken over two minutes
    dryT += h;
    if (dryT >= 0.5) {
      const step = dryT; dryT = 0;
      for (const d of decals) {
        if (!d.used) continue;
        d.age += step;
        const k = Math.min(1, d.age / 120);
        d.mesh.material.color.setRGB(1 - 0.45 * k, 1 - 0.58 * k, 1 - 0.62 * k);
      }
    }
    // 6. teeth
    let td = false;
    const m4 = new THREE.Matrix4(), q2 = new THREE.Quaternion(), s3 = new THREE.Vector3(1, 1, 1);
    for (let i = 0; i < limits.MAX_TEETH; i++) {
      const t = teethState[i];
      if (!t.on || t.rest) continue;
      t.v.y -= 9.81 * h;
      t.p.addScaledVector(t.v, h);
      if (t.p.y < t.floor + 0.004) {
        t.p.y = t.floor + 0.004;
        t.v.y = -t.v.y * 0.35; t.v.x *= 0.6; t.v.z *= 0.6; t.w.multiplyScalar(0.5);
        if (Math.abs(t.v.y) < 0.15 && Math.hypot(t.v.x, t.v.z) < 0.05) t.rest = true;
      }
      q2.setFromAxisAngle(s3.copy(t.w).normalize(), t.w.length() * h);
      t.q.premultiply(q2);
      m4.compose(t.p, t.q, s3.set(1, 1, 1));
      if (teethMesh) teethMesh.setMatrixAt(i, m4);
      td = true;
    }
    if (td && teethMesh) teethMesh.instanceMatrix.needsUpdate = true;
  }

  function clear() {
    for (const d of decals) {
      d.used = false; d.age = 0; writeDecal(d);
      d.mesh.material.color.setRGB(1, 1, 1);
    }
    decalNext = 0;
    for (const p of pools) { p.used = false; p.amount = 0; writePool(p); }
    poolNext = 0;
    for (let i = 0; i < limits.MAX_DROPS; i++) { dropPos[i * 3 + 1] = -100; dropState[i].life = 0; }
    dropGeo.attributes.position.needsUpdate = true;
    for (const b of bursts) b.active = false;
    burstNext = 0;
    for (let i = 0; i < limits.MAX_TEETH; i++) {
      teethState[i].on = false;
      if (teethMesh) teethMesh.setMatrixAt(i, new THREE.Matrix4().makeScale(0, 0, 0));
    }
    if (teethMesh) teethMesh.instanceMatrix.needsUpdate = true;
    sources.clear();
    clearKnuckles();
    landedCount = 0; stuckCount = 0; teethOut = 0; burstCount = 0;
  }

  function stats() {
    return {
      decals: decals.filter((d) => d.used).length, maxDecals: limits.MAX_DECALS,
      bursts: bursts.filter((b) => b.active).length, maxBursts: limits.MAX_SPRAY_BURSTS,
      burstTotal: burstCount,
      poolNodes: pools.filter((p) => p.used).length, maxPoolNodes: limits.MAX_POOL_NODES,
      drops: dropState.filter((d) => d.life > 0).length, maxDrops: limits.MAX_DROPS,
      sources: sources.size, knuckles: { ...knuckleBlood },
      landed: landedCount, teethOut
    };
  }

  return {
    root, decalGroup, poolGroup, knuckleBlood, knuckleMarks, limits,
    splash, pool, streak, drip, spurt, burst, splatter, teeth, smear,
    setBleedSource, removeBleedSource, update, clear, reset: clear, stats,
    knuckles: () => ({ ...knuckleBlood }),
    poolRadius: () => pools.filter((p) => p.used).map((p) => +p.r.toFixed(3)),
    decalCount: () => decals.filter((d) => d.used).length,
    poolNodeCount: () => pools.filter((p) => p.used).length,
    burstCount: () => bursts.filter((b) => b.active).length,
    textures
  };
}
