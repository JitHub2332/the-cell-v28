// bloodFlow.js — own blood flow system: wounds bleed, blood runs DOWN the skin, drips off
// low points (chin, fingers, elbow, knee, toes), falls under gravity, and pools on the floor.
//
// Physics anchors (see ANATOMY.md "Blood flow"):
//  - volume: 1 mL = 1000 mm3; drops are 0.025-0.08 mL (= 3.6-5.3 mm spheres)
//  - flow down skin: Nusselt film, thin rivulet 0.06-0.25 m/s; blood beads on skin (partial wetting)
//  - falling drop: g = 9.81 m/s2, terminal velocity capped at 7.6 m/s (0.05 mL drop)
//  - floor pool: film ~1.2 mm on tile -> radius r = sqrt(V / (pi * h)); mapped to gore.blood.pool
//  - clotting: capillary / small wounds stop in 2-5 min, venous 5-8 min, arterial / heart never
//  - arterial spurts: pulsatile, 1.6-1.7 Hz, 1.2-4 m/s (systolic jet), mean rate matches mL/s
import * as THREE from 'three';
import { CELL_ROOM } from './cellCollision.js';

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const G = 9.81;
const TERMINAL = 7.6;                 // m/s, 0.05 mL drop
const POOL_AREA_PER_ML = 2.04e-4;     // gore.blood.pool area param per mL (gives r = sqrt(V*2.65e-4), 1.2 mm film)

function dropRadius(volML) {
  const v = Math.max(1e-4, volML) * 1e-6;      // mL -> m3 (1 mL = 1e-6 m3 = 1000 mm3)
  return Math.cbrt((3 * v) / (4 * Math.PI));
}

function makeDropTexture() {
  const s = 64; const cv = document.createElement('canvas'); cv.width = cv.height = s;
  const c = cv.getContext('2d');
  const g = c.createRadialGradient(s * 0.42, s * 0.38, 1, s * 0.5, s * 0.5, s * 0.48);
  g.addColorStop(0, 'rgba(214,44,40,1)'); g.addColorStop(0.55, 'rgba(146,16,20,1)'); g.addColorStop(0.9, 'rgba(82,8,12,0.95)'); g.addColorStop(1, 'rgba(60,6,10,0)');
  c.fillStyle = g; c.beginPath(); c.arc(s / 2, s / 2, s * 0.48, 0, 6.2832); c.fill();
  // REALISM PATCH (v4.1): glossy bead look (soft reflection band + sharp specular hot spot + rim darkening)
  const sh = c.createRadialGradient(s * 0.36, s * 0.3, 0, s * 0.36, s * 0.3, s * 0.2);
  sh.addColorStop(0, 'rgba(255,240,235,0.85)'); sh.addColorStop(0.35, 'rgba(255,190,185,0.35)'); sh.addColorStop(1, 'rgba(255,160,160,0)');
  c.fillStyle = sh; c.beginPath(); c.arc(s * 0.36, s * 0.3, s * 0.2, 0, 6.2832); c.fill();
  c.fillStyle = 'rgba(255,255,255,0.95)'; c.beginPath(); c.arc(s * 0.34, s * 0.28, s * 0.045, 0, 6.2832); c.fill();
  c.fillStyle = 'rgba(255,200,190,0.25)'; c.beginPath(); c.ellipse(s * 0.6, s * 0.72, s * 0.12, s * 0.05, -0.6, 0, 6.2832); c.fill();
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; return t;
}

function segClosest(px, py, pz, ax, ay, az, bx, by, bz, out) {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const l2 = abx * abx + aby * aby + abz * abz || 1e-12;
  let t = ((px - ax) * abx + (py - ay) * aby + (pz - az) * abz) / l2;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  out.x = ax + abx * t; out.y = ay + aby * t; out.z = az + abz * t;
  out.t = t;
  return out;
}

export class BloodFlow {
  constructor({ actor, gore, skinFx, floorY = () => 0, maxParticles = 220, maxWounds = 24, cellBlood = null }) {
    this.actor = actor;
    this.gore = gore;
    this.blood = gore && gore.blood ? gore.blood : null;
    this.skinFx = skinFx;
    this.floorY = floorY;
    this.cellBlood = cellBlood;          // real-mesh blood layer: walls / door / ceiling / floor
    this.maxParticles = maxParticles;
    this.maxWounds = maxWounds;
    this.time = 0;
    this.wounds = [];
    this._nextId = 1;
    this._nextP = 0;
    this.particles = [];
    for (let i = 0; i < maxParticles; i++) {
      this.particles.push({
        i, alive: false, type: 'drop', part: '', pos: new THREE.Vector3(0, -100, 0), vel: new THREE.Vector3(),
        volML: 0.03, r: 0.002, age: 0, tone: 'venous', width: 0.003, vmax: 0.1, woundId: 0, originPart: '', grace: 0,
        lastUv: null, lastPaint: new THREE.Vector3(), painted: 0, bounces: 0
      });
    }
    // airborne drops + rivulet leading beads (one Points cloud)
    this._posArr = new Float32Array(maxParticles * 3);
    for (let i = 0; i < maxParticles; i++) this._posArr[i * 3 + 1] = -100;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this._posArr, 3));
    this._mat = new THREE.PointsMaterial({ map: makeDropTexture(), size: 0.0075, sizeAttenuation: true, transparent: true, depthWrite: false, alphaTest: 0.04, color: 0xffffff });
    this.points = new THREE.Points(geo, this._mat);
    this.points.name = 'blood-flow-drops'; this.points.frustumCulled = false; this.points.renderOrder = 3;
    actor.scene.add(this.points);
    this.stats = { wounds: 0, rivuletsSpawned: 0, dropsSpawned: 0, landedDrops: 0, landedML: 0, emittedML: 0, rivuletsDone: 0, skinSplats: 0, arterialSpurts: 0, peakRivulets: 0, peakDrops: 0, wallHits: 0 };
    this._tmp = { x: 0, y: 0, z: 0, t: 0 };
    this._caps = [];
    this._v1 = new THREE.Vector3(); this._v2 = new THREE.Vector3(); this._n = new THREE.Vector3();
  }

  // ---------------------------------------------------------------- wounds
  addWound(opts) {
    const bl = opts.bleeding;
    if (!bl || !(bl.rateMLs > 0)) return null;
    if (this.wounds.length >= this.maxWounds) this.wounds.shift();
    const ep = opts.entryWorld;
    // v18: the wound entry, outward normal and weapon direction are stored in the part's
    // bone rest space too. Every frame update() re-projects them through the bone matrix,
    // so the spurt, the rivulets and the skin flow follow the NPC after he moves.
    let restEntry = null, restOutward = null, restDir = null;
    try {
      const bm = this.skinFx && this.skinFx._boneMatrix ? this.skinFx._boneMatrix(opts.part) : null;
      if (bm) {
        restEntry = new THREE.Vector3(ep.x, ep.y, ep.z).applyMatrix4(bm.inv);
        restOutward = new THREE.Vector3(opts.outwardWorld.x, opts.outwardWorld.y, opts.outwardWorld.z).transformDirection(bm.inv).normalize();
        if (opts.weaponDirWorld) restDir = new THREE.Vector3(opts.weaponDirWorld.x, opts.weaponDirWorld.y, opts.weaponDirWorld.z).transformDirection(bm.inv).normalize();
      }
    } catch (e) { restEntry = null; }
    const w = {
      id: this._nextId++, kind: opts.kind || 'stab', part: opts.part, restLocal: opts.restLocal ? opts.restLocal.slice ? opts.restLocal.slice() : [opts.restLocal.x, opts.restLocal.y, opts.restLocal.z] : [0, 0, 0],
      uv: opts.uv ? { u: opts.uv.u, v: opts.uv.v } : null, mPerUv: opts.mPerUv || 0.01,
      entry: new THREE.Vector3(ep.x, ep.y, ep.z), outward: new THREE.Vector3(opts.outwardWorld.x, opts.outwardWorld.y, opts.outwardWorld.z).normalize(),
      dir: opts.weaponDirWorld ? new THREE.Vector3(opts.weaponDirWorld.x, opts.weaponDirWorld.y, opts.weaponDirWorld.z).normalize() : null,
      restEntry, restOutward, restDir,
      surfaceName: opts.surfaceName || '',
      rate0: bl.rateMLs, bleedKind: bl.kind, vessel: bl.vessel || '', clotsAtS: bl.clotsAtS != null ? bl.clotsAtS : Infinity, pulseHz: bl.pulse || 1.7,
      tone: (bl.kind === 'arterial' || bl.kind === 'cardiac') ? 'arterial' : 'venous',
      born: this.time, accRiv: 0.3 * Math.min(0.06, 0.03 + bl.rateMLs * 0.05), accDrop: 0, emittedML: 0, rateNow: bl.rateMLs,
      active: true, dead: false, rivCount: 0, firstRiv: true, seed: this._nextId * 7919 + 13
    };
    this.wounds.push(w);
    this.stats.wounds++;
    return w;
  }

  _isDead() { return !!(this.actor.dead || (this.actor.rig && this.actor.rig.dead)); }

  _rateNow(w) {
    if (!w.active) return 0;
    const age = this.time - w.born;
    let k = 1;
    if (isFinite(w.clotsAtS)) {
      const start = w.clotsAtS * 0.55;
      if (age > start) k = clamp(1 - (age - start) / Math.max(1, w.clotsAtS - start), 0, 1);
    }
    // circulatory pressure falls a little as blood is lost
    let bp = 1;
    try { const B = this.actor.rig.body.B; bp = clamp((B.blood || 5.0) / 5.0, 0.35, 1.0); } catch (e) { /* ignore */ }
    // after death there is no pump: only weak passive drainage
    if (this._isDead()) k *= 0.22;
    return w.rate0 * k * bp;
  }

  _pulseFactor(w) {
    if (w.bleedKind !== 'arterial' && w.bleedKind !== 'cardiac') return 1;
    if (this._isDead()) return 0.3;                          // no pulse after death
    const age = this.time - w.born;
    const wave = Math.max(0, Math.sin(age * w.pulseHz * Math.PI * 2));
    return (0.32 + 1.95 * wave) / (0.32 + 1.95 * 0.3183);   // mean ~1, systolic peak ~2.2
  }

  _freeParticle() {
    const N = this.particles.length;
    for (let k = 0; k < N; k++) {
      const i = (this._nextP + k) % N;
      if (!this.particles[i].alive) { this._nextP = (i + 1) % N; return this.particles[i]; }
    }
    return null;
  }

  _aliveRivulets(w) { let n = 0; for (const p of this.particles) if (p.alive && p.type === 'rivulet' && p.woundId === w.id) n++; return n; }

  // spawn a rivulet that creeps down the skin from a surface point
  _spawnRivulet(part, worldPoint, volML, tone, woundId, speedUp = 0) {
    const p = this._freeParticle();
    if (!p) return null;
    const snap = this.skinFx.surfaceSnap(worldPoint, part);
    p.alive = true; p.type = 'rivulet'; p.part = part; p.volML = clamp(volML, 0.012, 0.12);
    p.r = dropRadius(p.volML);
    p.pos.copy(snap ? snap.world : worldPoint);
    p.vel.set(0, 0, 0);
    p.age = 0; p.tone = tone; p.woundId = woundId; p.originPart = part; p.grace = 0.0;
    p.width = 0.0050 + 0.0070 * clamp(p.volML / 0.08, 0, 1);
    p.vmax = 0.065 + 0.17 * clamp(p.volML / 0.08, 0, 1) + speedUp;
    p.lastUv = snap ? { u: snap.u, v: snap.v } : null; p.bounces = 0; p.painted = 0;
    p.lastPaint.copy(p.pos);
    if (snap) { p.vel.set(snap.normalWorld.x * 0.02, 0, snap.normalWorld.z * 0.02); this.skinFx.paintBloodDab(snap.u, snap.v, p.width * 1.5, snap.mPerUv, 0.92, tone); }
    this.stats.rivuletsSpawned++;
    return p;
  }

  _spawnDrop(pos, vel, volML, tone, originPart, grace = 0.0) {
    const p = this._freeParticle();
    if (!p) return null;
    p.alive = true; p.type = 'drop'; p.part = ''; p.volML = clamp(volML, 0.008, 0.14); p.r = dropRadius(p.volML);
    p.pos.copy(pos); p.vel.copy(vel); p.age = 0; p.tone = tone; p.woundId = 0; p.originPart = originPart || ''; p.grace = grace;
    p.width = p.r * 1.2; p.vmax = 0; p.lastUv = null; p.bounces = 0; p.painted = 0;
    this.stats.dropsSpawned++;
    return p;
  }

  // v21: directional blood burst (knife slashes, hammer blows). Throws drops in a cone around
  // `dir` with real speed so they cross the room and stick on walls, the door and the ceiling
  // (same _stepDrop -> _wallHit -> floorBlood.surfaceImpact path as falling drops).
  spray(origin, dir, { count = 6, speed = 5.2, spread = 0.36, volML = 0.035, tone = 'arterial', up = 0.25, grace = 0.02 } = {}) {
    if (!origin || !dir) return 0;
    const d = new THREE.Vector3(dir.x || 0, dir.y || 0, dir.z || 0);
    if (d.lengthSq() < 1e-8) d.set(0, 1, 0);
    d.normalize();
    const ax = Math.abs(d.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
    const e1 = new THREE.Vector3().crossVectors(d, ax).normalize();
    const e2 = new THREE.Vector3().crossVectors(d, e1).normalize();
    let n = 0;
    for (let i = 0; i < count; i++) {
      const a = Math.random() * 6.283, r = Math.sqrt(Math.random()) * spread;
      const ca = Math.cos(a) * r, sa = Math.sin(a) * r;
      const v = new THREE.Vector3(
        d.x + e1.x * ca + e2.x * sa,
        d.y + e1.y * ca + e2.y * sa + up * (0.35 + Math.random() * 0.9),
        d.z + e1.z * ca + e2.z * sa);
      const sp = speed * (0.55 + 0.65 * Math.random());
      const vl = v.length() || 1;
      const pos = new THREE.Vector3(origin.x + (Math.random() - 0.5) * 0.03, origin.y + (Math.random() - 0.5) * 0.03, origin.z + (Math.random() - 0.5) * 0.03);
      const p = this._spawnDrop(pos, v.multiplyScalar(sp / vl), volML * (0.6 + Math.random() * 0.8), tone, '', grace);
      if (p) n++;
    }
    this.stats.bursts = (this.stats.bursts || 0) + 1;
    return n;
  }

  // ---------------------------------------------------------------- body capsules (15 physics bodies)
  _capsules() {
    const caps = this._caps;
    caps.length = 0;
    const bodies = this.actor.rig.doll.bodies;
    this.actor.root.updateMatrixWorld(true);
    for (const [id, b] of bodies) {
      const sp = b.spec || {};
      const t = b.rb.translation(), q = b.rb.rotation();
      const r = sp.r != null ? sp.r : 0.06, hh = sp.hh != null ? sp.hh : 0.02;
      // local +Y of the body rotated by q
      const qx = q.x, qy = q.y, qz = q.z, qw = q.w;
      const ayx = 2 * (qx * qy - qw * qz), ayy = 1 - 2 * (qx * qx + qz * qz), ayz = 2 * (qy * qz + qw * qx);
      caps.push({
        id, r, hh, cx: t.x, cy: t.y, cz: t.z,
        ax: t.x - ayx * hh, ay: t.y - ayy * hh, az: t.z - ayz * hh,
        bx: t.x + ayx * hh, by: t.y + ayy * hh, bz: t.z + ayz * hh
      });
    }
    return caps;
  }

  // nearest capsule surface for a world point (distance to the capsule surface; negative = inside)
  _nearestCapsule(x, y, z, preferPart = '') {
    let best = null, bestD = 1e9;
    const c0 = this._tmp;
    for (const c of this._caps) {
      segClosest(x, y, z, c.ax, c.ay, c.az, c.bx, c.by, c.bz, c0);
      const dx = x - c0.x, dy = y - c0.y, dz = z - c0.z;
      const d = Math.hypot(dx, dy, dz) - c.r;
      const bias = c.id === preferPart ? -0.0075 : 0;      // stay on the current body unless clearly closer
      if (d + bias < bestD) { bestD = d + bias; best = { c, d, qx: c0.x, qy: c0.y, qz: c0.z }; }
    }
    return best;
  }

  // ---------------------------------------------------------------- floor deposit + pool
  _depositFloor(x, z, volML, speed, tone) {
    const fy = this.floorY();
    if (this.blood) {
      const area = volML * POOL_AREA_PER_ML;
      this.blood.pool(x, z, fy, area);
      if (speed > 2.0) {
        // small satellite drops thrown out on impact
        const n = speed > 4.5 ? 2 : 1;
        for (let k = 0; k < n; k++) {
          const a = Math.random() * 6.283, d = 0.012 + Math.random() * 0.03;
          this.blood.pool(x + Math.cos(a) * d, z + Math.sin(a) * d, fy, area * (0.12 + Math.random() * 0.15));
        }
      }
    }
    this.stats.landedDrops++; this.stats.landedML += volML;
    void tone;
  }

  // ---------------------------------------------------------------- wall / door / ceiling deposit
  // A falling drop that crosses a cell wall, the recessed door or the ceiling sticks to that
  // surface: a directional splat + gravity run on the real bumpy mesh (through cellBlood).
  _depositWall(hit, volML, speed, vel) {
    if (this.cellBlood && this.cellBlood.surfaceImpact) {
      const area = Math.max(0.00065, volML * 4.1e-4 * (speed > 1.2 ? 2.4 : 1.2));
      this.cellBlood.surfaceImpact({
        x: hit.x, y: hit.y, z: hit.z, normal: { x: hit.nx, y: hit.ny, z: hit.nz },
        area, dir: vel ? { x: vel.x, y: vel.y, z: vel.z } : null, speed, volML, kind: 'wall-drop'
      });
      this.stats.wallHits++; this.stats.landedDrops++; this.stats.landedML += volML;
      return true;
    }
    if (this.blood) {
      const ok = this.blood.surfaceHit && this.blood.surfaceHit({
        x: hit.x, y: hit.y, z: hit.z, normal: { x: hit.nx, y: hit.ny, z: hit.nz },
        speed, dir: vel, kind: 'wall-drop'
      });
      if (ok) { this.stats.wallHits++; this.stats.landedDrops++; this.stats.landedML += volML; return true; }
      // fallback: pool on the floor below the hit
      this._depositFloor(hit.x, hit.z, volML, speed, 'venous');
      return true;
    }
    return false;
  }

  // segment (x0,y0,z0) -> (x1,y1,z1) against the padded cell planes: returns the first hit
  _wallHit(x0, y0, z0, x1, y1, z1) {
    const R = CELL_ROOM, D = R.door, DOOR_H = 1.97, CEIL = 2.92;
    const dx = x1 - x0, dy = y1 - y0, dz = z1 - z0;
    let best = null;
    const test = (t, nx, ny, nz, check) => {
      if (!(t >= 0 && t <= 1)) return;
      if (best && t >= best.t) return;
      const x = x0 + dx * t, y = y0 + dy * t, z = z0 + dz * t;
      if (check && !check(x, y, z)) return;
      best = { t, x, y, z, nx, ny, nz };
    };
    const tX = (plane) => (Math.abs(dx) > 1e-9 ? (plane - x0) / dx : Infinity);
    const tZ = (plane) => (Math.abs(dz) > 1e-9 ? (plane - z0) / dz : Infinity);
    const tY = (plane) => (Math.abs(dy) > 1e-9 ? (plane - y0) / dy : Infinity);
    // side walls
    test(tX(R.xMin), 1, 0, 0, (x, y, z) => y >= 0 && y <= CEIL && z >= R.zMin && z <= D.zFace);
    test(tX(R.xMax), -1, 0, 0, (x, y, z) => y >= 0 && y <= CEIL && z >= R.zMin && z <= D.zFace);
    // back wall
    test(tZ(R.zMin), 0, 0, 1, (x, y, z) => x >= R.xMin && x <= R.xMax && y >= 0 && y <= CEIL);
    // ceiling
    test(tY(CEIL), 0, -1, 0, (x, y, z) => x >= R.xMin && x <= R.xMax && z >= R.zMin && z <= D.zFace);
    // door face + recess
    test(tZ(D.zFace), 0, 0, -1, (x, y, z) => x >= D.xMin && x <= D.xMax && y >= 0 && y <= DOOR_H);
    test(tX(D.xMin), 1, 0, 0, (x, y, z) => z >= R.zMax && z <= D.zFace && y >= 0 && y <= DOOR_H);
    test(tX(D.xMax), -1, 0, 0, (x, y, z) => z >= R.zMax && z <= D.zFace && y >= 0 && y <= DOOR_H);
    // front wall around the doorway
    test(tZ(R.zMax), 0, 0, -1, (x, y, z) => x >= R.xMin && x <= R.xMax && y >= 0 && y <= CEIL &&
      !(x > D.xMin && x < D.xMax && y < DOOR_H));
    // recess lintel (underside of the wall above the door opening)
    test(tY(DOOR_H), 0, -1, 0, (x, y, z) => x > D.xMin && x < D.xMax && z > R.zMax && z <= D.zFace);
    return best;
  }

  // ---------------------------------------------------------------- update
  update(dtRaw) {
    const dt = clamp(dtRaw, 0, 0.05);
    this.time += dt;
    const h = dt;
    if (!this.actor.rig || !this.actor.rig.doll) return;
    this._capsules();
    const caps = this._caps;

    // 1. wounds emit blood
    const bmFrame = new Map();                       // part -> { M } for this frame
    const partBM = (part) => {
      if (bmFrame.has(part)) return bmFrame.get(part);
      let bm = null;
      try { bm = (this.skinFx && this.skinFx._boneMatrix) ? this.skinFx._boneMatrix(part) : null; } catch (e) { bm = null; }
      bmFrame.set(part, bm);
      return bm;
    };
    for (const w of this.wounds) {
      if (!w.active) continue;
      // v18: move the wound with the NPC - re-project the rest-space entry / normal / dir
      if (w.restEntry && w.restOutward) {
        const bm = partBM(w.part);
        if (bm) {
          w.entry.copy(w.restEntry).applyMatrix4(bm.M);
          w.outward.copy(w.restOutward).transformDirection(bm.M).normalize();
          if (w.restDir && w.dir) w.dir.copy(w.restDir).transformDirection(bm.M).normalize();
        }
      }
      const age = this.time - w.born;
      const rate = this._rateNow(w);
      w.rateNow = rate;
      if (rate <= 0) {
        if (age > 0.5) w.active = false;
        continue;
      }
      const pf = this._pulseFactor(w);
      const ml = rate * pf * h;
      w.emittedML += ml;
      this.stats.emittedML += ml;
      const pulsing = w.bleedKind === 'arterial' || w.bleedKind === 'cardiac';
      if (pulsing) {
        w.accDrop += ml * 0.72; w.accRiv += ml * 0.28;
        // spurts: bigger drops during systole; dribble back onto the skin in diastole
        const thrD = 0.045;
        if (w.accDrop >= thrD && this.stats.dropsSpawned < 4000) {
          w.accDrop = Math.min(w.accDrop - thrD, thrD);
          const wave = clamp((pf - 0.45) / 1.4, 0, 1.2);
          if (wave > 0.12) {
            const sp = 1.4 + 3.9 * wave;
            const n = this.skinFx.uvAt ? 1 : 1;
            void n;
            const o = w.outward;
            const dir = this._v1.set(o.x * 0.8 + (Math.random() - 0.5) * 0.6, o.y * 0.7 + 0.5 + Math.random() * 0.6, o.z * 0.8 + (Math.random() - 0.5) * 0.6).normalize();
            this._spawnDrop(this._v2.copy(w.entry).addScaledVector(o, 0.012), dir.multiplyScalar(sp), 0.03 + Math.random() * 0.04, w.tone, w.part, 0.14);
            this.stats.arterialSpurts++;
          } else if (this._aliveRivulets(w) < 4) {
            const p = this._spawnRivulet(w.part, w.entry, 0.05, w.tone, w.id, 0.05);
            if (p) w.rivCount++;
          }
        }
      } else {
        w.accRiv += ml;
      }
      // slow / continuous skin flow from the wound
      const thrR = rate > 1.0 ? 0.06 : rate > 0.3 ? 0.04 : 0.022;
      const maxRiv = rate > 1.0 ? 5 : rate > 0.25 ? 4 : 3;
      if (w.accRiv >= thrR) {
        if (this._aliveRivulets(w) < maxRiv) {
          w.accRiv = Math.min(w.accRiv - thrR, thrR);
          const vol = clamp(thrR * (0.9 + Math.random() * 0.5), 0.02, 0.1);
          const jitter = this._v1.set((Math.random() - 0.5) * 0.02, (Math.random() - 0.5) * 0.015, (Math.random() - 0.5) * 0.02);
          const start = this._v2.copy(w.entry).add(jitter);
          const p = this._spawnRivulet(w.part, start, vol, w.tone, w.id, rate > 1 ? 0.06 : 0);
          if (p) { w.rivCount++; w.accRiv = Math.min(w.accRiv, thrR * 0.8); }
        } else w.accRiv = Math.min(w.accRiv, thrR * 0.95);
      }
    }

    // 2. particles
    const fy = this.floorY();
    for (const p of this.particles) {
      if (!p.alive) continue;
      p.age += h;
      if (p.type === 'rivulet') this._stepRivulet(p, h);
      else this._stepDrop(p, h, fy);
      if (p.age > 45) p.alive = false;
    }

    // 3. render buffer
    const arr = this._posArr;
    for (let i = 0; i < this.particles.length; i++) {
      const p = this.particles[i];
      if (p.alive) { arr[i * 3] = p.pos.x; arr[i * 3 + 1] = p.pos.y; arr[i * 3 + 2] = p.pos.z; }
      else arr[i * 3 + 1] = -100;
    }
    this.points.geometry.attributes.position.needsUpdate = true;
    // point size scaled per frame by the largest drop? keep a fixed 7.5 mm sprite (drops are 4-5 mm + bead)
  }

  _stepRivulet(p, dt) {
    // the rivulet stays on its own body part's skinned mesh; the capsule of that same part is
    // only a fallback guide where the mesh has gaps (wrist, neck, joints)
    const caps = this._caps;
    let cap = null;
    for (const c of caps) if (c.id === p.part) { cap = c; break; }
    if (!cap) { p.alive = false; return; }
    let nx, ny, nz;
    const snap = this.skinFx.surfaceSnap(p.pos, p.part);
    if (snap && snap.dist < 0.055) {
      p.pos.copy(snap.world);
      nx = snap.normalWorld.x; ny = snap.normalWorld.y; nz = snap.normalWorld.z;
      // paint the trail
      const mv = p.pos.distanceTo(p.lastPaint);
      if (p.lastUv) {
        const du = snap.u - p.lastUv.u, dv = snap.v - p.lastUv.v;
        if (Math.abs(du) < 0.12 && Math.abs(dv) < 0.12 && mv > 0.002) {
          this.skinFx.paintBloodStroke(p.lastUv.u, p.lastUv.v, snap.u, snap.v, p.width, snap.mPerUv, 0.92, p.tone);
          p.painted++;
        } else if (Math.abs(du) >= 0.12 || Math.abs(dv) >= 0.12) {
          // UV island jump: do not bridge across the atlas; restart the trail here
          this.skinFx.paintBloodDab(snap.u, snap.v, p.width * 1.2, snap.mPerUv, 0.9, p.tone);
        }
      } else {
        this.skinFx.paintBloodDab(snap.u, snap.v, p.width * 1.2, snap.mPerUv, 0.9, p.tone);
      }
      p.lastUv = { u: snap.u, v: snap.v };
      if (mv > 0.0015) p.lastPaint.copy(p.pos);
    } else {
      // hop to a touching part's mesh surface (e.g. forearm -> hand across the wrist seam)
      let best = null, bestD = 0.035, bestId = '';
      for (const c of caps) {
        if (c.id === p.part) continue;
        const s2 = this.skinFx.surfaceSnap(p.pos, c.id);
        if (s2 && s2.dist < bestD) { bestD = s2.dist; best = s2; bestId = c.id; }
      }
      if (best) {
        p.part = bestId; p.pos.copy(best.world);
        nx = best.normalWorld.x; ny = best.normalWorld.y; nz = best.normalWorld.z;
        p.lastUv = { u: best.u, v: best.v }; p.lastPaint.copy(p.pos);
        this.skinFx.paintBloodDab(best.u, best.v, p.width * 1.2, best.mPerUv, 0.9, p.tone);
      } else {
        // guide along the own capsule (no transfer to other bodies)
        const q = segClosest(p.pos.x, p.pos.y, p.pos.z, cap.ax, cap.ay, cap.az, cap.bx, cap.by, cap.bz, this._tmp);
        const dx = p.pos.x - q.x, dy = p.pos.y - q.y, dz = p.pos.z - q.z;
        const dl = Math.hypot(dx, dy, dz) || 1;
        const surfD = dl - cap.r;
        if (surfD > 0.14) { p.alive = false; return; }
        nx = dx / dl; ny = dy / dl; nz = dz / dl;
        if (surfD > 0.02) { const k = (surfD - 0.02) * Math.min(1, 6 * dt); p.pos.x -= nx * k; p.pos.y -= ny * k; p.pos.z -= nz * k; }
      }
    }
    // gravity projected on the skin surface
    const gn = -G * ny;
    const gx = -gn * nx, gy = -G - gn * ny, gz = -gn * nz;
    const gl = Math.hypot(gx, gy, gz);
    // on an overhang / underside the blood can no longer cling -> it drips off
    if (gl < 3.2 || ny < -0.62 || p.age < 0.01) {
      this._detachRivulet(p, nx, ny, nz);
      return;
    }
    const vmax = p.vmax * (p.age < 0.25 ? 0.7 + 1.2 * p.age : 1);
    const k = 1 - Math.exp(-7 * dt);
    p.vel.x += ((gx / gl) * vmax - p.vel.x) * k;
    p.vel.y += ((gy / gl) * vmax - p.vel.y) * k;
    p.vel.z += ((gz / gl) * vmax - p.vel.z) * k;
    p.pos.x += p.vel.x * dt; p.pos.y += p.vel.y * dt; p.pos.z += p.vel.z * dt;
    if (p.pos.y < this.floorY() + 0.015) {
      // reached the floor while still on the foot
      this._depositFloor(p.pos.x, p.pos.z, p.volML, 0.2, p.tone);
      p.alive = false; this.stats.rivuletsDone++;
    }
  }

  _detachRivulet(p, nx, ny, nz) {
    // leave a bead at the detachment point, then fall
    const d = this._spawnDrop(p.pos, this._v1.set(p.vel.x + nx * 0.04, Math.min(0, p.vel.y) - 0.02, p.vel.z + nz * 0.04), p.volML, p.tone, p.part, 0.0);
    if (d) { d.r = p.r; }
    p.alive = false; this.stats.rivuletsDone++;
  }

  _stepDrop(p, dt, fy) {
    p.vel.y -= G * dt;
    const sp = Math.hypot(p.vel.x, p.vel.y, p.vel.z);
    if (sp > TERMINAL) { const k = TERMINAL / sp; p.vel.x *= k; p.vel.y *= k; p.vel.z *= k; }
    const px = p.pos.x, py = p.pos.y, pz = p.pos.z;
    p.pos.x += p.vel.x * dt; p.pos.y += p.vel.y * dt; p.pos.z += p.vel.z * dt;
    if (p.grace > 0) p.grace -= dt;
    // wavefront walls, door, ceiling: stick to the real surface (splat + gravity run)
    if (py > 0.016) {
      const wh = this._wallHit(px, py, pz, p.pos.x, p.pos.y, p.pos.z);
      if (wh) {
        p.pos.x = wh.x; p.pos.y = wh.y; p.pos.z = wh.z;
        this._depositWall(wh, p.volML, Math.hypot(p.vel.x, p.vel.y, p.vel.z), p.vel);
        p.alive = false;
        return;
      }
    }
    // floor
    if (p.pos.y - p.r <= fy) {
      p.pos.y = fy + p.r;
      this._depositFloor(p.pos.x, p.pos.z, p.volML, Math.abs(p.vel.y), p.tone);
      p.alive = false;
      return;
    }
    // other body parts (e.g. blood dripping from the chin onto the chest, or arterial spurt onto a limb)
    if (p.grace <= 0) {
      const near = this._nearestCapsule(p.pos.x, p.pos.y, p.pos.z, '');
      if (near && near.d <= p.r * 0.9) {
        // only collide when the drop is really at the visible mesh of that part
        const s2 = this.skinFx.surfaceSnap(p.pos, near.c.id);
        if (!s2 || s2.dist > 0.022) { near.d = 1e9; }
      }
      if (near && near.d <= p.r * 0.9) {
        // splatter or stick
        if (p.speed0 == null) p.speed0 = 0;
        const speed = Math.hypot(p.vel.x, p.vel.y, p.vel.z);
        const b = near.c.id;
        if (speed > 1.2) {
          this.skinFx.splatOnSkin(p.pos, b, 0.0025 + p.volML * 0.02, 3, p.tone);
          this.stats.skinSplats++;
          // keep half the volume running down from there
          const rv = this._spawnRivulet(b, p.pos, Math.max(0.015, p.volML * 0.5), p.tone, 0, 0.02);
          if (rv) rv.originPart = b;
          p.alive = false;
          return;
        }
        const rv = this._spawnRivulet(b, p.pos, p.volML, p.tone, 0, 0);
        if (rv) { rv.originPart = b; rv.vel.set(p.vel.x * 0.5, p.vel.y * 0.5, p.vel.z * 0.5); }
        p.alive = false;
        return;
      }
    }
    if (p.pos.y < fy - 0.3 || Math.abs(p.pos.x) > 3.2 || Math.abs(p.pos.z) > 3.2) p.alive = false;
    void px; void py; void pz;
  }

  // ---------------------------------------------------------------- stats / reset
  rateSum() { let r = 0; for (const w of this.wounds) if (w.active) r += this._rateNow(w); return r; }

  summary() {
    let riv = 0, drop = 0;
    for (const p of this.particles) if (p.alive) { if (p.type === 'rivulet') riv++; else drop++; }
    if (riv > this.stats.peakRivulets) this.stats.peakRivulets = riv;
    if (drop > this.stats.peakDrops) this.stats.peakDrops = drop;
    return {
      time: +this.time.toFixed(2),
      wounds: this.wounds.map((w) => ({
        id: w.id, kind: w.kind, part: w.part, vessel: w.vessel, bleedKind: w.bleedKind, rateMLs: +w.rateNow.toFixed(3),
        rate0: w.rate0, emittedML: +w.emittedML.toFixed(2), ageS: +(this.time - w.born).toFixed(2), active: w.active,
        clotsAtS: isFinite(w.clotsAtS) ? w.clotsAtS : null, surface: w.surfaceName, tone: w.tone,
        entry: [+w.entry.x.toFixed(3), +w.entry.y.toFixed(3), +w.entry.z.toFixed(3)]
      })),
      activeRivulets: riv, airborneDrops: drop, totalRateMLs: +this.rateSum().toFixed(3),
      emittedML: +this.stats.emittedML.toFixed(2), landedML: +this.stats.landedML.toFixed(2),
      landedDrops: this.stats.landedDrops, dropsSpawned: this.stats.dropsSpawned, rivuletsSpawned: this.stats.rivuletsSpawned,
      arterialSpurts: this.stats.arterialSpurts, skinSplats: this.stats.skinSplats, peakRivulets: this.stats.peakRivulets, peakDrops: this.stats.peakDrops,
      wallHits: this.stats.wallHits || 0,
      // floor pools are painted on the real-mesh overlay (cellBlood) when present; the legacy
      // flat gore pool meshes stay hidden. legacyPoolNodes is reported separately.
      poolNodes: this.cellBlood ? this.cellBlood.poolOps : (this.blood ? this.blood.stats().poolNodes : 0),
      legacyPoolNodes: this.blood ? this.blood.stats().poolNodes : 0,
      decals: this.blood ? this.blood.stats().decals : 0
    };
  }

  // test helper: advance the simulation deterministically without rendering
  advance(seconds, step = 1 / 40) {
    let t = Math.max(0, seconds);
    const h = Math.min(0.05, step);
    while (t > 1e-6) { const s = Math.min(h, t); this.update(s); t -= s; }
  }

  reset() {
    for (const p of this.particles) { p.alive = false; p.pos.set(0, -100, 0); }
    this.wounds.length = 0; this.time = 0; this._nextId = 1; this._nextP = 0;
    for (let i = 0; i < this.maxParticles; i++) this._posArr[i * 3 + 1] = -100;
    this.points.geometry.attributes.position.needsUpdate = true;
    this.stats = { wounds: 0, rivuletsSpawned: 0, dropsSpawned: 0, landedDrops: 0, landedML: 0, emittedML: 0, rivuletsDone: 0, skinSplats: 0, arterialSpurts: 0, peakRivulets: 0, peakDrops: 0, wallHits: 0 };
  }
}
