// combatResolver.js — Combat Core & Trauma Resolution for THE CELL.
//
// One front door for every strike (knife thrust / slash, hammer blow, bare fist). The
// resolver owns the whole pipeline so a contact updates the damage state exactly once:
//
//   1. HIT DETECTION  : ray / blade sweep against the skinned NPC mesh -> body part,
//                       surface part, contact point. A pre-pass raycast finds the contact
//                       BEFORE any damage is applied, so duplicates can be rejected early.
//   2. DEDUPE         : same weapon kind + hand + body part + contact point (5 cm grid)
//                       inside DEDUPE_WINDOW_S = 0.10 s is the same hit (e.g. a trigger
//                       press and a swing frame landing together). It returns the first
//                       record marked duplicate:true and applies NOTHING again.
//   3. GRIP MODIFIERS : knife forward (saber) vs reverse (icepick) grip:
//                        reverse -> deeper track (+10 %), 1.25x bleeding, 1.15x impulse,
//                        0.92x thrust speed, 0.90x reach (see damage.js KNIFE_GRIPS).
//   4. DIRECTIONAL IMPULSE + STAGGER : impulse vector = dir * impulse; the rig gets the
//                       hit once with its direction, then one stagger call scaled by
//                       impulse and body part (head 1.3, chest 1.0, limbs 0.35-0.7).
//   5. TRAUMA STATE   : the actor's low-level strike applies skin / blood / organ effects
//                       once; the resolver records the event, per-part accumulated
//                       trauma, the last direction / stagger / impulse, and calls the
//                       actor's _record + onTrauma listener once.
//
// Sources:
//  - Valve Developer Community, "Hitboxes" / "Collision detection": a single hit event
//    per contact, no double hits from the same attack.
//    https://developer.valvesoftware.com/wiki/Hitbox
//  - GDC / Game Programming Patterns "Game Loop" + "Command": route every input through
//    one command path so the effect happens once.
//    https://gameprogrammingpatterns.com/command.html
//  - "Weapon grip types" — forward (saber) and reverse (icepick) grips change reach,
//    penetration and bleeding:
//    https://en.wikipedia.org/wiki/Knife_fighting
//  - "Stagger" mechanics: directional impulses cause hit reactions / loss of balance:
//    https://en.wikipedia.org/wiki/Stagger_(fighting_games)
//  - previous THE CELL notes in ANATOMY.md "Trauma model" (damage.js).

import * as THREE from 'three';
import { partFromRegion } from './bodyMap.js';
import { knifeGrip, KNIFE_GRIPS } from './damage.js';

export const DEDUPE_WINDOW_S = 0.10;        // same kind + hand + part + point within this = one hit
export const STAGGER_IMPULSE_REF = 55;      // N*s on the chest -> stagger 1.0
export const STAGGER_MIN = 0.15;            // below this the rig gets no extra stagger call
export const STAGGER_MAX = 1.25;
export const PART_STAGGER = {
  head: 1.30, chest: 1.00, pelvis: 0.85,
  uarmL: 0.60, uarmR: 0.60, farmL: 0.50, farmR: 0.50, handL: 0.35, handR: 0.35,
  thighL: 0.70, thighR: 0.70, shinL: 0.50, shinR: 0.50, footL: 0.35, footR: 0.35
};
export const CONTACT_GRID_M = 0.05;         // contact point rounded to 5 cm for the dedupe key

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const round = (v, d = 2) => +(Math.round(v * 10 ** d) / 10 ** d);

export function partStaggerFactor(part) {
  return PART_STAGGER[part] != null ? PART_STAGGER[part] : 0.6;
}

export function staggerFor(impulseNs, part) {
  const imp = Math.max(0, +impulseNs || 0);
  return round(clamp((imp / STAGGER_IMPULSE_REF) * partStaggerFactor(part), 0, STAGGER_MAX));
}

export class CombatResolver {
  constructor(actor, opts = {}) {
    this.actor = actor;
    this.rig = actor.rig;
    // game clock (rig.clock.time, 120 Hz, advances with real frames and with __game.advance) so the
    // dedupe window is deterministic and does not depend on wall-clock time between frames.
    this.now = opts.now || (() => (this.rig && this.rig.clock ? this.rig.clock.time : performance.now() / 1000));
    this.seq = 0;
    this.knifeGrip = 'forward';
    this.recent = new Map();           // dedupe key -> { t, rec, event }
    this.events = [];                  // resolved trauma events (newest last, capped 64)
    this.listeners = new Set();
    this.stats = { duplicates: 0, total: 0, duplicatesLog: [] };
    this.state = { total: 0, parts: {}, last: null };
  }

  // ---------------------------------------------------------------- grip state (knife)
  setKnifeGrip(g) {
    const id = g === 'reverse' ? 'reverse' : 'forward';
    this.knifeGrip = id;
    return this.gripState();
  }
  toggleKnifeGrip() { return this.setKnifeGrip(this.knifeGrip === 'forward' ? 'reverse' : 'forward'); }
  gripState() {
    const G = knifeGrip(this.knifeGrip);
    return { knife: this.knifeGrip, label: G.label, grip: G, all: Object.keys(KNIFE_GRIPS) };
  }

  onEvent(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }

  reset() {
    this.seq = 0;
    this.recent.clear();
    this.events.length = 0;
    this.stats = { duplicates: 0, total: 0, duplicatesLog: [] };
    this.state = { total: 0, parts: {}, last: null };
  }

  // ---------------------------------------------------------------- pipeline entry
  // kind: 'knife' | 'hammer' | 'fist'. Returns the strike record (same shape the game
  // already uses) or null when nothing is hit. A duplicate returns the first record with
  // duplicate:true and does not change any damage state.
  strike(kind, origin, dir, opts = {}) {
    const actor = this.actor;
    if (!actor) return null;   // v20: dead / unconscious NPC can still be hit, stabbed and grabbed
    const K = kind === 'hammer' ? 'hammer' : kind === 'fist' ? 'fist' : 'knife';
    const reach = opts.reach != null ? +opts.reach : (K === 'fist' ? 1.3 : 2.0);
    const handSide = opts.handSide || (K === 'hammer' ? 'L' : 'R');

    // 1) hit-detection pre-pass (same ray the low-level strike uses)
    const rc = actor._ray(origin, dir, reach);
    const hits = rc.intersectObject(actor.mesh, false);
    if (!hits.length) return null;
    const hit = hits[0];
    const regionId = actor.regionAtHit(hit);
    const part = partFromRegion(regionId);
    if (!part) return null;
    const rd = rc.ray.direction.clone();
    const point = hit.point.clone();
    const now = this.now();

    // 2) dedupe: same kind + hand + part + contact cell inside the window = same hit
    const gx = Math.round(point.x / CONTACT_GRID_M), gy = Math.round(point.y / CONTACT_GRID_M), gz = Math.round(point.z / CONTACT_GRID_M);
    const key = `${K}|${handSide}|${part}|${gx}|${gy}|${gz}`;
    const prev = this.recent.get(key);
    if (prev && (now - prev.t) < DEDUPE_WINDOW_S && !opts.allowRepeat) {
      this.stats.duplicates++;
      const ev = { ...prev.event, duplicate: true, duplicateOf: prev.event.id };
      if (this.stats.duplicatesLog.length > 24) this.stats.duplicatesLog.shift();
      this.stats.duplicatesLog.push({ t: round(prev.event.t, 2), kind: K, part, handSide, blocked: true });
      return Object.assign({}, prev.rec, { duplicate: true, duplicateOf: prev.event.id });
    }

    // 3) grip-state modifiers (knife forward vs reverse; hammer swing; bare fist)
    const ctx = { id: ++this.seq, kind: K, handSide, part, regionId, point, dir: rd, dedupeKey: key, t: now, source: opts.source || 'strike', quiet: !!opts.quiet };
    const o2 = Object.assign({}, opts, { reach, handSide, quiet: true });
    if (K === 'knife') {
      const G = knifeGrip(opts.grip || this.knifeGrip);
      ctx.grip = G.id; ctx.gripInfo = G;
      const baseBlade = opts.bladeLength != null ? +opts.bladeLength : 0.30;
      o2.bladeLength = clamp(baseBlade * G.depthMul, 0.01, 0.46);         // deeper track in reverse grip
      o2.grip = G.id;
      if (o2.impulse == null) o2.impulse = 14 * G.impulseMul;              // directional impulse into the rig
    } else if (K === 'hammer') {
      ctx.grip = 'swing';
    } else {
      ctx.grip = 'bare';
    }

    // 4) low-level strike: geometry, rig impulse (one applyHit / applyHandHit), organs, skin
    const fn = K === 'knife' ? '_strike_knife' : K === 'hammer' ? '_strike_hammer' : '_strike_fist';
    let rec = null;
    try { rec = actor[fn](origin, dir, o2, ctx); } catch (e) { rec = null; }
    if (!rec) return null;
    return this.commit(rec, ctx, { dir: rd, point, opts: o2 });
  }

  // ---------------------------------------------------------------- commit (once per contact)
  commit(rec, ctx, { dir, point, opts = {} } = {}) {
    const actor = this.actor, rig = this.rig;
    const d = dir || new THREE.Vector3(0, 0, -1);
    const dirN = { x: +d.x.toFixed(4), y: +d.y.toFixed(4), z: +d.z.toFixed(4) };
    rec.strikeId = ctx.id;
    rec.grip = ctx.grip;
    rec.source = ctx.source;
    rec.direction = dirN;
    rec.duplicate = false;

    // 4) directional impulse + stagger: the impulse vector is dir * impulse; the rig
    //    already took the impulse in applyHit / applyHandHit with the same dir. One
    //    stagger call, scaled by impulse and body part, gives the directional lurch.
    const imp = rec.out && rec.out.impulse != null ? +rec.out.impulse : (rec.damage ? +rec.damage.impulseNs : 0);
    const stagger = staggerFor(imp, rec.part);
    rec.impulseNs = round(imp, 1);
    rec.stagger = stagger;
    let applied = false;
    if (stagger >= STAGGER_MIN && !rig.dead && actor.dead !== true) {
      try { applied = !!rig.stagger(stagger, dirN, { cause: ctx.kind }); } catch (e) { applied = false; }
    }
    rec.staggerApplied = applied;

    // 5) trauma state: one event, per-part accumulation
    const ev = {
      id: ctx.id, t: round(rec.t != null ? rec.t : (rig.clock ? rig.clock.time : 0), 3), kind: ctx.kind, part: rec.part,
      surface: rec.surfaceLabel || null, grip: ctx.grip, impulseNs: rec.impulseNs, stagger, staggerApplied: applied,
      dir: dirN, speed: rec.speed != null ? rec.speed : null, ko: !!rec.ko, fracture: rec.fracture || null,
      death: !!(rec.out && rec.out.death), organ: rec.organName || null, duplicate: false
    };
    const ps = this.state.parts[rec.part] || (this.state.parts[rec.part] = { part: rec.part, hits: 0, impulseNs: 0, maxStagger: 0, lastDir: null, lastKind: null, lastGrip: null, lastT: 0 });
    ps.hits++; ps.impulseNs = round(ps.impulseNs + imp, 1); ps.maxStagger = Math.max(ps.maxStagger, stagger);
    ps.lastDir = dirN; ps.lastKind = ctx.kind; ps.lastGrip = ctx.grip; ps.lastT = ev.t;
    this.state.total++;
    this.state.last = ev;
    this.stats.total++;
    this.events.push(ev);
    if (this.events.length > 64) this.events.shift();
    this.recent.set(ctx.dedupeKey, { t: ctx.t, rec, event: ev });
    if (this.recent.size > 96) { const k = this.recent.keys().next().value; this.recent.delete(k); }

    // actor record + listeners: exactly once per contact
    if (!ctx.quiet && typeof actor._record === 'function') actor._record(rec);
    for (const fn of this.listeners) { try { fn(rec, ev); } catch (e) { /* listeners never break a hit */ } }
    return rec;
  }

  // ---------------------------------------------------------------- report for tests / HUD
  summary() {
    const parts = Object.values(this.state.parts || {}).map((p) => ({ ...p }));
    const rigState = this.rig ? this.rig.state : null;
    return {
      knifeGrip: this.knifeGrip, grip: this.gripState(),
      dedupeWindowS: DEDUPE_WINDOW_S, staggerRef: STAGGER_IMPULSE_REF, staggerMin: STAGGER_MIN,
      total: this.state.total, duplicates: this.stats.duplicates, duplicatesBlocked: this.stats.duplicatesLog.slice(-6),
      parts, last: this.state.last, events: this.events.slice(-24), eventCount: this.events.length,
      rigState, rigDead: !!(this.rig && this.rig.dead)
    };
  }
}
