// cushionImpacts.js — soft padded-cell impacts for the NPC ragdoll.
//
// Every wall cushion, the padded door and the padded floor are soft:
//   - any contact removes inward normal speed, damps tangential speed and spin;
//   - light contacts never hurt;
//   - a hard slam on a cushion still stuns (stagger) or knocks out (knockdown).
//
// The core ragdoll runs its own world.step() inside doll.step(). We wrap that call
// once, compare the body velocities before and after the step, and read contacts
// against the same wall rectangles that keep the ragdoll inside the cell.

import { CELL_WALLS } from './cellCollision.js';

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const round = (v, d = 2) => +(Math.round(v * 10 ** d) / 10 ** d);

// Tuning. Speeds are closing speed along the cushion normal (m/s).
export const CUSHION = Object.freeze({
  MIN_TOUCH: 0.42,          // below this it is resting/brushing contact, not an impact
  WALL_SLOP: 0.055,         // body centre gap to the wall face that counts as touching
  FLOOR_SLOP: 0.035,        // body bottom above the padded floor that counts as touching
  COOLDOWN_S: 0.45,         // same body + surface cannot stun/KO again inside this time
  HEAD_STUN: 2.8,           // head into wall/floor at this speed = stun / stagger
  HEAD_KO: 6.2,             // hard head slam = knocked out
  BODY_STUN: 4.8,           // chest / pelvis slam = stun
  BODY_KO: 9.5,             // very hard torso slam = knocked out
  LIMB_STUN: 6.0,
  LIMB_KO: 14.0
});

const PART_KIND = (id) => id === 'head' ? 'head' : (id === 'chest' || id === 'pelvis') ? 'body' : 'limb';

export class CushionImpacts {
  constructor(actor, { walls = CELL_WALLS } = {}) {
    this.actor = actor;
    this.rig = actor.rig;
    this.doll = actor.rig.doll;
    this.walls = walls;
    this.stats = this._blankStats();
    this.lastImpact = null;
    this.recent = [];
    this._lastTrigger = new Map();
    this._wrapped = false;
    this._snap = [];
    this._wrapStep();
  }

  _blankStats() {
    return { wallDamps: 0, floorDamps: 0, stuns: 0, kos: 0, light: 0, maxClosing: 0 };
  }

  reset() {
    this.stats = this._blankStats();
    this.lastImpact = null;
    this.recent.length = 0;
    this._lastTrigger.clear();
  }

  _bodyRadius(b) {
    const sp = b.spec || {};
    if (sp.box) return Math.min(sp.box[0], sp.box[1], sp.box[2]);
    return sp.r != null ? sp.r : 0.06;
  }

  _snapshot() {
    const list = this.doll.list;
    const snap = this._snap;
    for (let i = 0; i < list.length; i++) {
      const b = list[i];
      const p = b.rb.translation(), v = b.rb.linvel(), w = b.rb.angvel();
      let s = snap[i];
      if (!s) s = snap[i] = { id: b.spec.id, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, wx: 0, wy: 0, wz: 0 };
      s.id = b.spec.id; s.x = p.x; s.y = p.y; s.z = p.z;
      s.vx = v.x; s.vy = v.y; s.vz = v.z;
      s.wx = w.x; s.wy = w.y; s.wz = w.z;
    }
    snap.length = list.length;
    return snap;
  }

  _wrapStep() {
    if (this._wrapped) return;
    const doll = this.doll;
    const orig = doll.step.bind(doll);
    const self = this;
    doll.step = (dt) => {
      const pre = self._snapshot().map((s) => ({ ...s }));
      const out = orig(dt);
      self._afterStep(pre);
      return out;
    };
    this._wrapped = true;
  }

  _contactWall(s, radius) {
    let best = null;
    for (const w of this.walls) {
      const cx = clamp(s.x, w.xMin, w.xMax);
      const cz = clamp(s.z, w.zMin, w.zMax);
      let dx = s.x - cx, dz = s.z - cz;
      const d = Math.hypot(dx, dz);
      let gap, nx, nz;
      if (d > 1e-6) {
        gap = d - radius; nx = dx / d; nz = dz / d;
      } else {
        // centre inside the collider: use the nearest face normal
        const dl = s.x - w.xMin, dr = w.xMax - s.x, db = s.z - w.zMin, df = w.zMax - s.z;
        const m = Math.min(dl, dr, db, df);
        if (m === dl) { nx = -1; nz = 0; gap = -dl - radius; }
        else if (m === dr) { nx = 1; nz = 0; gap = -dr - radius; }
        else if (m === db) { nx = 0; nz = -1; gap = -db - radius; }
        else { nx = 0; nz = 1; gap = -df - radius; }
      }
      if (gap > CUSHION.WALL_SLOP) continue;
      const closing = -(s.vx * nx + s.vz * nz);
      if (closing < CUSHION.MIN_TOUCH) continue;
      if (!best || gap < best.gap || closing > best.closing) {
        best = { id: w.id, label: w.label, nx, nz, gap, closing };
      }
    }
    return best;
  }

  _contactFloor(s) {
    // The padded floor surface sits at y = 0..0.053. The physics floor is y = 0.
    const radius = s.radius != null ? s.radius : 0.06;
    const bottom = s.y - radius;
    if (bottom > 0.075 + CUSHION.FLOOR_SLOP) return null;
    const closing = -s.vy;
    if (closing < CUSHION.MIN_TOUCH) return null;
    return { id: 'floor', label: 'padded floor cushion', nx: 0, ny: 1, nz: 0, closing };
  }

  _dampWall(b, hit) {
    const rb = b.rb;
    const v = rb.linvel(), w = rb.angvel();
    const strength = clamp((hit.closing - CUSHION.MIN_TOUCH) / 5.0, 0, 1);
    const damp = 0.38 + 0.40 * strength;
    const vn = v.x * hit.nx + v.z * hit.nz;
    // kill any remaining inward velocity, damp the sliding and spin on the cushion
    let nx = v.x, nz = v.z;
    if (vn < 0) { nx -= vn * hit.nx; nz -= vn * hit.nz; }
    nx *= (1 - damp); nz *= (1 - damp);
    const vy = v.y * (1 - 0.18 * damp);       // cushion also slows vertical scrubbing a little
    const wk = 1 - clamp(0.52 + 0.35 * strength, 0, 0.88);
    rb.setLinvel({ x: nx, y: vy, z: nz }, true);
    rb.setAngvel({ x: w.x * wk, y: w.y * wk, z: w.z * wk }, true);
    this.stats.wallDamps++;
    if (hit.closing > this.stats.maxClosing) this.stats.maxClosing = round(hit.closing);
  }

  _dampFloor(b, hit) {
    const rb = b.rb;
    const v = rb.linvel(), w = rb.angvel();
    const strength = clamp((hit.closing - CUSHION.MIN_TOUCH) / 6.0, 0, 1);
    const damp = 0.35 + 0.40 * strength;
    // padded floor: no bounce, slide is damped, spin is absorbed
    const vy = v.y > 0 ? v.y * (1 - clamp(0.72 + 0.22 * strength, 0, 0.95)) : v.y;
    const vk = 1 - clamp(0.28 + 0.36 * strength, 0, 0.72);
    const wk = 1 - clamp(0.48 + 0.36 * strength, 0, 0.86);
    rb.setLinvel({ x: v.x * vk, y: vy, z: v.z * vk }, true);
    rb.setAngvel({ x: w.x * wk, y: w.y * wk, z: w.z * wk }, true);
    this.stats.floorDamps++;
    if (hit.closing > this.stats.maxClosing) this.stats.maxClosing = round(hit.closing);
  }

  _thresholds(part) {
    const k = PART_KIND(part);
    if (k === 'head') return { stun: CUSHION.HEAD_STUN, ko: CUSHION.HEAD_KO, base: 3.5, span: 1.4 };
    if (k === 'body') return { stun: CUSHION.BODY_STUN, ko: CUSHION.BODY_KO, base: 2.5, span: 0.8 };
    return { stun: CUSHION.LIMB_STUN, ko: CUSHION.LIMB_KO, base: 2.0, span: 0.4 };
  }

  _react(part, hit, dt) {
    if (!part || this.rig.dead || this.actor.dead) return;
    const now = this.rig.clock.time;
    const key = part + ':' + hit.id;
    const last = this._lastTrigger.get(key);
    if (last != null && now - last < CUSHION.COOLDOWN_S) return;
    const th = this._thresholds(part);
    if (hit.closing < th.stun) return;

    const B = this.rig.body.B;
    const dir = { x: -hit.nx, y: 0, z: -hit.nz };
    const state = this.rig.state;
    const down = state === 'knocked_down' || state === 'down' || state === 'recovering';
    let outcome = 'stun';

    if (hit.closing >= th.ko) {
      // Only start a knock-out if he is not already down / knocked out.
      if (down) return;
      const sec = Math.min(18, th.base + (hit.closing - th.ko) * th.span);
      B.pain = clamp((B.pain || 0) + 0.22, 0, 1);
      B.conc = clamp((B.conc || 0) + 0.22, 0, 1.5);
      this.rig.knockdown(sec, { cause: 'cushion slam', dir });
      this.stats.kos++;
      outcome = 'ko';
    } else {
      // A medium slam can only stun when he is still standing on his feet.
      if (down || this.doll.S.phase !== 'stance') return;
      const strength = clamp(0.45 + 0.55 * ((hit.closing - th.stun) / Math.max(0.01, th.ko - th.stun)), 0.35, 1.15);
      B.pain = clamp((B.pain || 0) + 0.08 + 0.08 * strength, 0, 1);
      B.conc = clamp((B.conc || 0) + 0.04 + 0.06 * strength, 0, 1.5);
      const ok = this.rig.stagger(strength, dir, { cause: 'cushion slam' });
      if (!ok) return;
      this.stats.stuns++;
      outcome = 'stun';
    }
    if (outcome === 'stun' || outcome === 'ko') {
      this._lastTrigger.set(key, now);
      const rec = {
        t: round(now, 3), part, surface: hit.id, label: hit.label, outcome,
        closing: round(hit.closing), kind: 'cushion'
      };
      this.lastImpact = rec;
      this.recent.push(rec);
      if (this.recent.length > 20) this.recent.shift();
      if (this.actor.hitLog) {
        this.actor.hitLog.push({ type: 'cushion', t: rec.t, part, surface: hit.id, outcome, closing: rec.closing });
        if (this.actor.hitLog.length > 60) this.actor.hitLog.shift();
      }
      if (this.actor.onEvent) {
        try { this.actor.onEvent({ type: 'cushion', ...rec }); } catch (e) { /* UI must not break physics */ }
      }
    }
  }

  _afterStep(pre) {
    const list = this.doll.list;
    for (let i = 0; i < list.length; i++) {
      const b = list[i], s0 = pre[i], b0 = this._snap[i];
      if (!b0) continue;
      const radius = this._bodyRadius(b);
      b0.radius = radius;

      const wall = this._contactWall(b0, radius);
      const floor = this._contactFloor(b0);
      if (wall && floor) {
        // corner / floor-wall contact: damp both, use the stronger for the event
        this._dampWall(b, wall);
        this._dampFloor(b, floor);
        const hit = wall.closing >= floor.closing ? wall : floor;
        this._react(b.spec.id, hit);
      } else if (wall) {
        this._dampWall(b, wall);
        this._react(b.spec.id, wall);
      } else if (floor) {
        this._dampFloor(b, floor);
        this._react(b.spec.id, floor);
      }
      // track light impacts for stats (no stun/KO)
      const anyClosing = Math.max(wall ? wall.closing : 0, floor ? floor.closing : 0);
      // v25: real cushion slam recordings + body/head grunts (the sound director throttles them)
      if (anyClosing >= 0.8 && this.actor.sound) {
        const sf = wall && floor ? (wall.closing >= floor.closing ? wall.id : 'floor') : wall ? wall.id : 'floor';
        try { this.actor.sound.playCushion({ part: b.spec.id, closing: anyClosing, surface: sf }); } catch (e) { /* sound never breaks physics */ }
      }
      if (anyClosing >= CUSHION.MIN_TOUCH && anyClosing < this._thresholds(b.spec.id).stun) {
        this.stats.light++;
        this.lastImpact = this.lastImpact && this.lastImpact.t === round(this.rig.clock.time, 3)
          ? this.lastImpact
          : { t: round(this.rig.clock.time, 3), part: b.spec.id, surface: wall ? wall.id : 'floor',
              label: wall ? wall.label : 'padded floor cushion', outcome: 'damped', closing: round(anyClosing), kind: 'cushion' };
      }
      void s0;
    }
  }

  summary() {
    return {
      ...this.stats,
      maxClosing: round(this.stats.maxClosing),
      lastImpact: this.lastImpact,
      recent: this.recent.slice()
    };
  }
}
