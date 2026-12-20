// teeth.js — per-tooth damage for the NPC mouth.
//
// 28 teeth come from the Z-Anatomy parts (category "teeth"): 14 upper + 14 lower,
// left / right. Each tooth keeps its own state:
//
//   intact -> cracked -> broken -> knocked out (missing) -> shattered
//
// For now teeth are damaged only by:
//   - hammer hits to the mouth area (any solid hit escalates the nearest teeth)
//   - punches thrown hard (speed threshold) and repeated punches to the same teeth
//     area (damage accumulates and spreads to neighbouring teeth)
//
// A knocked-out / shattered tooth is covered in the mouth by a dark socket overlay
// (rigidly skinned to the head bone) and throws ivory fragments through the combat
// core's gore system. Reset clears all tooth state and overlays.
import * as THREE from 'three';
import { formatPartLabel } from './anatomy.js';

export const TOOTH_STATES = ['intact', 'cracked', 'broken', 'missing', 'shattered'];
export const TOOTH_RANK = { intact: 0, cracked: 1, broken: 2, missing: 3, shattered: 4 };
export const TOOTH_STATE_LABEL = {
  intact: 'intact', cracked: 'cracked', broken: 'broken',
  missing: 'knocked out', shattered: 'shattered'
};

export const TEETH_RULES = {
  mouth: { halfWidth: 0.040, yMin: 1.480, yMax: 1.548, zMax: -0.025, maxToothDist: 0.030 },
  hammer: { minSpeed: 2.0, knuckleRadius: 0.019, breakSpeed: 4.0, knockOutSpeed: 6.0, shatterSpeed: 8.6 },
  punch: {
    minSpeed: 6.2, hardSpeed: 7.6, baseRadius: 0.009, spreadPerHit: 0.002, spreadMax: 0.024,
    thresholds: { cracked: 0.22, broken: 0.45, missing: 0.90, shattered: 1.80 }
  },
  rankDamage: [0, 0.35, 0.65, 1.20, 2.10]
};

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const round = (v, d = 2) => +(Math.round(v * 10 ** d) / 10 ** d);

export function toothStateForDamage(damage) {
  const t = TEETH_RULES.punch.thresholds;
  if (damage >= t.shattered) return 'shattered';
  if (damage >= t.missing) return 'missing';
  if (damage >= t.broken) return 'broken';
  if (damage >= t.cracked) return 'cracked';
  return 'intact';
}

export class TeethSystem {
  constructor({ actor }) {
    this.actor = actor;
    this.scene = actor.scene;
    this.floorY = actor.floorY || (() => 0);
    this.clock = () => (actor.rig && actor.rig.clock ? actor.rig.clock.time : 0);

    const parts = (actor.anatomy && actor.anatomy.parts ? actor.anatomy.parts : [])
      .filter((p) => p && p.category === 'teeth');
    this.teeth = parts.map((p) => {
      const b = p.bbox || [[p.centroid[0] - 0.004, p.centroid[1] - 0.004, p.centroid[2] - 0.004],
        [p.centroid[0] + 0.004, p.centroid[1] + 0.004, p.centroid[2] + 0.004]];
      const c = p.centroid || [(b[0][0] + b[1][0]) / 2, (b[0][1] + b[1][1]) / 2, (b[0][2] + b[1][2]) / 2];
      const name = formatPartLabel(p);
      return {
        id: p.id, partId: p.id, raw: p.raw || p.name, name, label: name,
        jaw: /^Upper/.test(name) ? 'upper' : 'lower', side: p.side || 'center',
        kind: /molar/.test(p.name) ? 'molar' : /premolar/.test(p.name) ? 'premolar'
          : /canine/.test(p.name) ? 'canine' : 'incisor',
        cx: c[0], cy: c[1], cz: c[2],
        minX: b[0][0], maxX: b[1][0], minY: b[0][1], maxY: b[1][1], minZ: b[0][2], maxZ: b[1][2],
        width: Math.max(0.003, b[1][0] - b[0][0]), height: Math.max(0.003, b[1][1] - b[0][1]),
        frontZ: b[0][2],
        state: 'intact', rank: 0, damage: 0, hits: 0, lastCause: null, lastT: 0, vis: null
      };
    });
    this.byId = new Map(this.teeth.map((t) => [t.id, t]));
    this.zones = new Map();
    this.events = [];
    this.stats = { hits: 0, hammerHits: 0, punchHits: 0, fragments: 0, overlays: 0 };
    this._frame = new THREE.Matrix4();
    this._tmpV = new THREE.Vector3();
    this._buildVisuals();
    this.reset();
  }

  // ---------------------------------------------------------------- visuals
  _buildVisuals() {
    const actor = this.actor;
    const sk = actor.mesh && actor.mesh.skeleton;
    let bi = -1;
    if (sk && sk.bones) {
      const ref = actor.binding && actor.binding.bones ? actor.binding.bones.head : null;
      bi = sk.bones.findIndex((b) => b === ref) ;
      if (bi < 0 && ref) bi = sk.bones.findIndex((b) => b.name === ref.name);
      if (bi < 0 && ref) bi = sk.bones.findIndex((b) => /^Head$|head/i.test(b.name || ''));
    }
    this.headBone = bi >= 0 ? sk.bones[bi] : (actor.binding && actor.binding.bones ? actor.binding.bones.head : null);
    this.headInv = bi >= 0 && sk.boneInverses && sk.boneInverses[bi]
      ? sk.boneInverses[bi].clone() : new THREE.Matrix4();

    this.overlayRoot = new THREE.Group();
    this.overlayRoot.name = 'TeethOverlay';
    this.overlayRoot.matrixAutoUpdate = false;
    this.scene.add(this.overlayRoot);

    this.matCrack = new THREE.MeshBasicMaterial({ color: 0x24100b, toneMapped: false });
    this.matSocket = {
      broken: new THREE.MeshBasicMaterial({ color: 0x6e2d1e, toneMapped: false }),
      missing: new THREE.MeshBasicMaterial({ color: 0x260909, toneMapped: false }),
      shattered: new THREE.MeshBasicMaterial({ color: 0x150404, toneMapped: false })
    };
    const lineGeo = new THREE.BoxGeometry(1, 1, 1);
    const socketGeo = new THREE.SphereGeometry(1, 8, 6);

    for (const t of this.teeth) {
      const group = new THREE.Group();
      group.name = 'tooth-' + t.id;
      group.matrixAutoUpdate = false;
      group.visible = false;
      const crack = new THREE.Group();
      const z = t.frontZ - 0.0009;
      const crackSpec = [
        { x: -t.width * 0.10, rot: 0.55, sx: t.width * 0.07, sy: t.height * 0.86 },
        { x: t.width * 0.14, rot: -0.62, sx: t.width * 0.06, sy: t.height * 0.55 }
      ];
      for (const cs of crackSpec) {
        const m = new THREE.Mesh(lineGeo, this.matCrack);
        m.position.set(t.cx + cs.x, t.cy, z);
        m.rotation.z = cs.rot;
        m.scale.set(cs.sx, cs.sy, 0.0009);
        m.frustumCulled = false;
        crack.add(m);
      }
      crack.visible = false;
      group.add(crack);

      const socket = new THREE.Mesh(socketGeo, this.matSocket.missing);
      socket.position.set(t.cx, t.cy, t.frontZ - 0.0005);
      socket.scale.set(t.width * 0.48, t.height * 0.48, 0.0020);
      socket.visible = false;
      socket.frustumCulled = false;
      group.add(socket);

      this.overlayRoot.add(group);
      t.vis = { group, crack, socket };
    }
  }

  _refreshVisual(t) {
    if (!t.vis) return;
    const g = t.vis.group;
    const st = t.state;
    g.visible = st !== 'intact';
    t.vis.crack.visible = st === 'cracked';
    const showSocket = st === 'broken' || st === 'missing' || st === 'shattered';
    t.vis.socket.visible = showSocket;
    if (showSocket) t.vis.socket.material = this.matSocket[st] || this.matSocket.missing;
    g.matrixWorldNeedsUpdate = true;
  }

  _syncFrame() {
    if (!this.headBone) return;
    this.headBone.updateWorldMatrix(true, false);
    const mesh = this.actor.mesh;
    this._frame.copy(this.headBone.matrixWorld).multiply(this.headInv);
    if (mesh) {
      // complete skinned-mesh bind chain (bind matrices are identity for this NPC)
      this._tmpM = this._tmpM || new THREE.Matrix4();
      this._tmpM.copy(mesh.matrixWorld).multiply(mesh.bindMatrixInverse || IDENTITY_4)
        .multiply(this.headBone.matrixWorld).multiply(this.headInv)
        .multiply(mesh.bindMatrix || IDENTITY_4);
      this._frame.copy(this._tmpM);
    }
    for (const t of this.teeth) {
      if (!t.vis || !t.vis.group.visible) continue;
      t.vis.group.matrix.copy(this._frame);
      t.vis.group.matrixWorldNeedsUpdate = true;
    }
  }

  update(dt) {
    void dt;
    this._syncFrame();
  }

  // ---------------------------------------------------------------- helpers
  _mouthInfo(rest) {
    const r = Array.isArray(rest) ? rest : [rest.x, rest.y, rest.z];
    const x = +r[0], y = +r[1], z = +r[2];
    const M = TEETH_RULES.mouth;
    if (!(z < M.zMax) || y < M.yMin || y > M.yMax || Math.abs(x) > M.halfWidth) return null;
    const sorted = this.teeth.map((t) => ({ t, d: Math.hypot(x - t.cx, y - t.cy) }))
      .sort((a, b) => a.d - b.d);
    if (!sorted.length || sorted[0].d > M.maxToothDist) return null;
    return { rest: [x, y, z], sorted };
  }

  _zoneFor(info) {
    const near = info.sorted[0].t;
    const x = info.rest[0];
    const side = x < -0.009 ? 'left' : (x > 0.009 ? 'right' : 'center');
    return near.jaw + ':' + side;
  }

  _setState(t, newState, cause, extra = {}) {
    const fromRank = t.rank;
    const toRank = TOOTH_RANK[newState] != null ? TOOTH_RANK[newState] : 0;
    if (toRank <= fromRank) return null;
    const from = t.state;
    t.state = newState;
    t.rank = toRank;
    t.damage = Math.max(t.damage, TEETH_RULES.rankDamage[toRank] || t.damage);
    t.lastCause = cause;
    t.lastT = round(this.clock(), 2);
    this._refreshVisual(t);
    const ev = {
      t: t.lastT, id: t.id, label: t.label, name: t.name, jaw: t.jaw, side: t.side,
      from, to: newState, toLabel: TOOTH_STATE_LABEL[newState], cause, causeLabel: cause === 'hammer' ? 'hammer' : 'punch'
    };
    const rank = toRank;
    const n = rank >= 4 ? 4 : rank === 3 ? 2 : rank === 2 ? 1 : 0;
    if (n > 0) {
      ev.fragments = this._spawnFragments(t, n, extra, cause);
      this.stats.fragments += ev.fragments;
    }
    this.events.push(ev);
    if (this.events.length > 48) this.events.shift();
    if (this.actor.rig && this.actor.rig.body && this.actor.rig.body.B) {
      this.actor.rig.body.B.teeth = this.presentCount();
    }
    return ev;
  }

  _escalate(t, addRanks, cause, extra) {
    const newRank = clamp(t.rank + Math.max(0, addRanks | 0), 0, 4);
    const newState = TOOTH_STATES[newRank];
    if (newState === t.state) return null;
    const ev = this._setState(t, newState, cause, extra);
    if (ev) { t.hits++; t.damage = Math.max(t.damage, TEETH_RULES.rankDamage[newRank]); }
    return ev;
  }

  _addDamage(t, dmg, cause, extra) {
    if (!(dmg > 0)) return null;
    t.hits++;
    t.damage = Math.min(3.2, t.damage + dmg);
    const newState = toothStateForDamage(t.damage);
    if (TOOTH_RANK[newState] <= t.rank) return null;
    return this._setState(t, newState, cause, extra);
  }

  _toothWorld(t) {
    this._tmpV.set(t.cx, t.cy, t.frontZ - 0.006).applyMatrix4(this._frame);
    return { x: this._tmpV.x, y: this._tmpV.y, z: this._tmpV.z };
  }

  _spawnFragments(t, count, extra = {}, cause = '') {
    const blood = this.actor.gore && this.actor.gore.blood;
    if (!blood || typeof blood.teeth !== 'function') return 0;
    const p = extra.point || this._toothWorld(t);
    const d = extra.dir || { x: 0, y: 0, z: -1 };
    // teeth fly back out of the mouth (opposite the incoming strike), plus a little spread
    const fly = { x: -(d.x || 0) * 0.9, y: 0.2, z: -(d.z || 0) * 0.9 };
    if (Math.hypot(fly.x, fly.z) < 0.05) fly.z = 1;
    try { blood.teeth(p.x, p.y, p.z, fly, Math.max(1, count | 0)); } catch (e) { return 0; }
    void cause;
    return Math.max(1, count | 0);
  }

  // ---------------------------------------------------------------- impact entry
  // kind: 'hammer' | 'fist'. Returns { mouth, changed, ... } or null when not the mouth.
  impact(kind, { restLocal = null, speed = 0, dir = null, point = null, strength = 1 } = {}) {
    const info = this._mouthInfo(restLocal);
    if (!info) return { mouth: false, kind, changed: [], lost: 0, broken: 0, shattered: 0 };
    this._syncFrame();
    const K = kind === 'hammer' ? 'hammer' : 'fist';
    const extra = { dir, point };
    const v = clamp(+speed || 0, 0, 20);
    let changed = [];
    if (K === 'hammer') {
      this.stats.hammerHits++;
      const R = TEETH_RULES.hammer;
      if (v < R.minSpeed) {
        return { mouth: true, kind: K, speed: round(v, 2), changed, lost: 0, broken: 0, shattered: 0, note: 'below tooth damage speed' };
      }
      // rankAdd: 1 cracked, 2 broken, 3 knocked out, 4 shattered
      const rankAdd = v >= R.shatterSpeed ? 4 : v >= R.knockOutSpeed ? 3 : v >= R.breakSpeed ? 2 : 1;
      const near = info.sorted.filter((e) => e.d <= R.knuckleRadius).slice(0, 3);
      if (!near.length) near.push(info.sorted[0]);
      for (let i = 0; i < near.length; i++) {
        const add = Math.max(1, rankAdd - i);
        const ev = this._escalate(near[i].t, add, 'hammer', extra);
        if (ev) changed.push(ev);
      }
    } else if (K === 'fist') {
      this.stats.punchHits++;
      const R = TEETH_RULES.punch;
      const str = clamp(+strength || 1, 0.25, 5);
      const vEff = clamp(v * str, 0, 20);
      if (vEff < R.minSpeed) {
        return { mouth: true, kind: K, speed: round(v, 2), changed, lost: 0, broken: 0, shattered: 0, note: 'not a hard enough punch' };
      }
      const zoneKey = this._zoneFor(info);
      const z = this.zones.get(zoneKey) || { hits: 0, stress: 0 };
      z.hits++; this.zones.set(zoneKey, z);
      const base = vEff >= R.hardSpeed
        ? Math.min(1.05, 0.34 + 0.09 * (vEff - R.hardSpeed))
        : 0.12 + 0.08 * (vEff - R.minSpeed);
      z.stress = round(z.stress + base, 3);
      // repeated punches to the same teeth area widen the damage to more teeth
      const spread = Math.min(R.spreadMax, R.baseRadius + R.spreadPerHit * (z.hits - 1));
      const near = info.sorted.filter((e) => e.d <= spread).slice(0, 4);
      if (!near.length) near.push(info.sorted[0]);
      const repeatBonus = z.hits >= 4 ? 0.15 : 0;
      for (let i = 0; i < near.length; i++) {
        const share = i === 0 ? 1 : (0.5 + repeatBonus);
        const ev = this._addDamage(near[i].t, base * share, 'fist', extra);
        if (ev) changed.push(ev);
      }
    }
    this.stats.hits += changed.length;
    const counts = this.counts();
    const res = {
      mouth: true, kind: K, speed: round(v, 2), zone: this._zoneFor(info),
      changed, lost: counts.missing + counts.shattered, broken: counts.broken, shattered: counts.shattered,
      knockedOut: changed.filter((e) => e.to === 'missing').length,
      newlyShattered: changed.filter((e) => e.to === 'shattered').length,
      text: changed.length ? changed.map((e) => `${e.label}: ${e.toLabel}`).join('; ') : 'no tooth damage'
    };
    return res;
  }

  // ---------------------------------------------------------------- state / report
  counts() {
    const c = { intact: 0, cracked: 0, broken: 0, missing: 0, shattered: 0 };
    for (const t of this.teeth) c[t.state] = (c[t.state] || 0) + 1;
    return c;
  }
  presentCount() {
    const c = this.counts();
    return this.teeth.length - c.missing - c.shattered;
  }
  lostCount() {
    const c = this.counts();
    return c.missing + c.shattered;
  }

  reset() {
    for (const t of this.teeth) {
      t.state = 'intact'; t.rank = 0; t.damage = 0; t.hits = 0; t.lastCause = null; t.lastT = 0;
      this._refreshVisual(t);
    }
    this.zones.clear();
    this.events.length = 0;
    this.stats = { hits: 0, hammerHits: 0, punchHits: 0, fragments: 0, overlays: 0 };
    if (this.actor.rig && this.actor.rig.body && this.actor.rig.body.B) {
      this.actor.rig.body.B.teeth = this.teeth.length;
    }
    this._syncFrame();
    return this.summary();
  }

  summary() {
    const counts = this.counts();
    return {
      total: this.teeth.length, present: this.presentCount(), lost: this.lostCount(),
      counts, intact: counts.intact, cracked: counts.cracked, broken: counts.broken,
      missing: counts.missing, shattered: counts.shattered,
      states: this.teeth.map((t) => ({ id: t.id, label: t.label, jaw: t.jaw, side: t.side, state: t.state, stateLabel: TOOTH_STATE_LABEL[t.state],
        damage: round(t.damage, 2), hits: t.hits, cause: t.lastCause })),
      events: this.events.slice(-12),
      stats: { ...this.stats },
      zones: Array.from(this.zones.entries()).map(([zone, z]) => ({ zone, hits: z.hits, stress: z.stress })),
      mouth: TEETH_RULES.mouth, rules: { hammer: TEETH_RULES.hammer, punch: TEETH_RULES.punch }
    };
  }
}

const IDENTITY_4 = new THREE.Matrix4();
