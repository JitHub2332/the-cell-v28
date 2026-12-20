// controller.js - behaviour driver for THE CELL NPC.
//
// Wraps the DOPAMINE brain (behaviour/dopamine.js + style.js + combat.js +
// impact.js) around one NpcActor: forwards hits into the brain, runs the
// brain's 120 Hz step inside rig.update(), drives stance facing, approach /
// back-off walking and the NPC's own punches (ported from the old game's
// startOppPunch / updateOppPunch), and drains the brain's events.
// Nothing here touches the cell's bleed / bruise / skin / blood pipeline:
// hits still go through actor.rig, and the player's fists through actor._punch.
import { createDopamine } from './dopamine.js';
import { punchPlan, punchPose, guardHand } from './combat.js';
import { resolveCircle, CELL_WALLS } from '../cellCollision.js';

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const PUNCH_CONE = Math.cos(55 * Math.PI / 180);
const HEAD_HIT = 0.40;      // fist-to-head contact radius (the cell NPC's arm is a little shorter)
const NPC_RADIUS = 0.26;
const WALK_SPEED = 1.18;
const ENGAGE_DIST = 0.84;     // stop walking in at this pelvis-to-player-chest distance
const BACKOFF_DIST = 1.90;    // wantsDistance: keep at least this far away

function rotV(q, v) {
  const tx = 2 * (q.y * v.z - q.z * v.y);
  const ty = 2 * (q.z * v.x - q.x * v.z);
  const tz = 2 * (q.x * v.y - q.y * v.x);
  return {
    x: v.x + q.w * tx + (q.y * tz - q.z * ty),
    y: v.y + q.w * ty + (q.z * tx - q.x * tz),
    z: v.z + q.w * tz + (q.x * ty - q.y * tx)
  };
}

export function createNpcBehaviour(actor, opts = {}) {
  const rig = actor.rig;
  const doll = rig.doll;
  const body = rig.body;
  const B = body.B;
  const S = doll.S;
  const floorY = typeof opts.floorY === 'function' ? opts.floorY : (actor.floorY || (() => 0));
  let playerSource = typeof opts.player === 'function' ? opts.player : null;
  let onPlayerHit = typeof opts.onPlayerHit === 'function' ? opts.onPlayerHit : null;
  const rand = Math.random;

  const events = [];
  let lastEvent = '';
  let lastEventT = 0;
  const stats = { hits: 0, punches: 0, landed: 0, blocked: 0, playerHits: 0, knockdowns: 0, fractures: 0 };
  const opp = { punch: null, next: 0.9, styleUsed: -1, brokenTries: { L: 0, R: 0 } };

  function say(msg) { lastEvent = msg; lastEventT = rig.clock ? rig.clock.time : 0; }

  // ---- the brain (DOPAMINE) ------------------------------------------------
  const brain = createDopamine(actor.RAPIER, actor.world, doll, body, {
    getupScale: 0.9,
    floorY: () => floorY(),
    busy: () => !!opp.punch,
    player: () => (playerSource ? playerSource() : null)
  });
  doll.setBrain(brain);
  const E = brain.E;

  // every hit the cell resolves feeds the brain (applied impulse, joint,
  // fracture flags ... the same contract the old game used)
  rig.on('hit', (e) => {
    stats.hits++;
    try {
      if (e && e.bodyEvent)
        brain.onHit(e.bodyEvent, e.part, e.dir, e.appliedImpulse != null ? e.appliedImpulse : e.impulse);
    } catch (err) { /* the brain must never break a hit */ }
  });
  rig.on('fracture', () => { stats.fractures++; say('FRACTURE'); });
  rig.on('knockdown', () => { stats.knockdowns++; say('DOWN'); });

  function player() { return playerSource ? playerSource() : null; }
  function pelPos() { return doll.bodies.get('pelvis').rb.translation(); }
  function busyWithPlayer() {
    return S.phase !== 'stance' || S.dead || B.dead || S.held || S.grabbed || S.lifted || S.yanked ||
      (S.kneel || 0) > 0.05 || (doll.ctl.kneel || 0) > 0.05 || E.bodyShot;
  }

  // ---- facing (old faceAt / facingConeTo) -----------------------------------
  function faceAt(dt, pt) {
    if (!pt || S.phase !== 'stance') return 0;
    const pel = pelPos();
    const want = Math.atan2(-(pt.x - pel.x), -(pt.z - pel.z));
    let d = want - doll.pose.yaw;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    if (Math.abs(d) > 0.02) {
      const rate = 2.8;
      const step = Math.max(-rate * dt, Math.min(rate * dt, d));
      doll.setPose(doll.pose.x, doll.pose.z, doll.pose.yaw + step, floorY(), true);
      // the muscles alone turn him slowly, so the pelvis is steered round too,
      // capped at a walking turn rate so his feet keep up with it
      if (Math.abs(d) > 0.2) {
        const pb = doll.bodies.get('pelvis');
        if (pb) {
          const pv = pb.rb.angvel();
          const wantW = clamp(d * 4, -2.2, 2.2);
          pb.rb.setAngvel({ x: pv.x, y: pv.y + (wantW - pv.y) * Math.min(1, dt * 6), z: pv.z }, true);
        }
      }
    }
    return d;
  }
  function facingConeTo(pt) {
    const c = doll.bodies.get('chest').rb.translation();
    const q = doll.bodies.get('chest').rb.rotation();
    const fw = rotV(q, { x: 0, y: 0, z: -1 });
    let dx = pt.x - c.x, dz = pt.z - c.z;
    const dl = Math.hypot(dx, dz) || 1;
    dx /= dl; dz /= dl;
    const fl = Math.hypot(fw.x, fw.z) || 1;
    return (fw.x / fl) * dx + (fw.z / fl) * dz;
  }

  // ---- walking: chase the player / back off ---------------------------------
  function aiWalk(dt, pl) {
    if (!pl || !pl.chest) return;
    if (opp.punch || S.lockT > 0) return;
    const pel = pelPos();
    const dx = pl.chest.x - pel.x, dz = pl.chest.z - pel.z;
    const dist = Math.hypot(dx, dz) || 1e-4;
    let mx = 0, mz = 0, speed = 0, ease = 1, floor = 0;
    const wantsOut = !!E.wantsDistance && dist < BACKOFF_DIST;
    if (wantsOut) {
      // hurt / wary: back off and circle sideways
      const side = dist > 0.9 ? (pel.x - pl.chest.x >= 0 ? 1 : -1) : 1;
      mx = -dx / dist * 0.72 - dz / dist * 0.45 * side;
      mz = -dz / dist * 0.72 + dx / dist * 0.45 * side;
      speed = 0.9;
      ease = clamp((BACKOFF_DIST - dist) / 0.6, 0.3, 1);
      floor = 0.80;
    } else if (dist > ENGAGE_DIST + 0.06) {
      mx = dx / dist; mz = dz / dist;
      speed = WALK_SPEED;
      ease = clamp((dist - ENGAGE_DIST) / 0.9, 0.22, 1);
      floor = 0.64;
    } else return;
    const ml = Math.hypot(mx, mz) || 1;
    mx /= ml; mz /= ml;
    const step = Math.max(0, Math.min(speed * ease * dt, dist - floor));
    if (step < 1e-5) return;
    const r = resolveCircle(doll.pose.x + mx * step, doll.pose.z + mz * step, NPC_RADIUS, CELL_WALLS);
    let nx = r.x, nz = r.z;
    // never step the root right through the player
    const pdx = nx - pl.chest.x, pdz = nz - pl.chest.z;
    const pd = Math.hypot(pdx, pdz);
    if (pd < 0.60 && pd > 1e-4) {
      const r2 = resolveCircle(pl.chest.x + pdx / pd * 0.60, pl.chest.z + pdz / pd * 0.60, NPC_RADIUS, CELL_WALLS);
      nx = r2.x; nz = r2.z;
    }
    if (Math.hypot(nx - doll.pose.x, nz - doll.pose.z) < 1e-4) return;
    doll.setPose(nx, nz, doll.pose.yaw, floorY(), true);   // railed root = walking, feet step
  }

  // ---- NPC punches (ported from the old startOppPunch / updateOppPunch) -----
  function armBroken(letter) {
    const J = B.joints || {};
    return ['sh', 'el', 'wr'].some((j) => J[j + letter] && J[j + letter].state !== 'sprain');
  }
  function letterOfPlan(plan) { return plan.side > 0 ? 'L' : 'R'; }

  function startOppPunch(pl) {
    if (doll.state().phase !== 'stance' || !pl || !pl.head) return false;
    const tp = pl.head;
    // he must face the player before he throws: outside the cone he only turns
    if (facingConeTo(tp) < PUNCH_CONE) { faceAt(0.4, tp); return false; }
    // a man who just took a hit finishes the reaction before he starts his own
    if (S.lockT > 0) return false;
    const c = doll.bodies.get('chest').rb.translation();
    // swing only inside real punching range (a hurt man keeping his distance does not swing air)
    if (Math.hypot(tp.x - c.x, tp.z - c.z) > 1.05) return false;
    // the style layer's strike request drives the pitch when it asks for one
    let plan = null;
    if (E && E.styleStrike && E.styleStrikeT >= 0 && opp.styleUsed !== E.styleStrikeT) {
      const req = E.styleStrike;
      const type = req.kind === 'straight' ? (req.side === 'L' ? 'jab' : 'cross') : req.kind;
      plan = punchPlan(Math.random, type);
      if (req.side === 'L' || req.side === 'R') plan.side = req.side === 'L' ? 1 : -1;
      opp.styleUsed = E.styleStrikeT;
    } else {
      plan = punchPlan();
    }
    let flop = false;
    if (armBroken(letterOfPlan(plan))) {
      if (opp.brokenTries[letterOfPlan(plan)] >= 2) {
        const other = letterOfPlan(plan) === 'L' ? 'R' : 'L';
        if (armBroken(other)) return false;
        plan = punchPlan(Math.random, other === 'L' ? (Math.random() < 0.6 ? 'jab' : 'hook')
          : (Math.random() < 0.6 ? 'cross' : 'uppercut'));
      } else {
        opp.brokenTries[letterOfPlan(plan)]++;
        flop = true;
      }
    }
    opp.punch = {
      plan, side: plan.side, type: plan.type, flop, t: 0, landed: false, whooshed: false,
      wind: plan.wind, swing: plan.swing, retract: plan.retract, aim: plan.aim, arc: plan.arc
    };
    stats.punches++;
    // he steps in with the punch: the arm is a real jointed arm and no longer stretches
    const dx = tp.x - c.x, dz = tp.z - c.z;
    const dl = Math.hypot(dx, dz) || 1;
    const reach = Math.max(0, dl - 0.54);
    if (reach > 0.02) {
      const r = resolveCircle(doll.pose.x + (dx / dl) * Math.min(0.45, reach),
        doll.pose.z + (dz / dl) * Math.min(0.45, reach), NPC_RADIUS, CELL_WALLS);
      doll.setPose(r.x, r.z, doll.pose.yaw, floorY(), true);
    }
    say('PUNCH ' + plan.type.toUpperCase());
    return true;
  }

  function updateOppPunch(dt, pl) {
    const p = opp.punch;
    if (!pl || !pl.head) {
      if (p) opp.punch = null;
      return;
    }
    const tp = pl.head;
    if (!p) {
      // no punch in flight: turn to him and decide when to swing
      faceAt(dt, tp);
      opp.next -= dt;
      const styleDue = E && E.styleStrike && E.styleStrikeT >= 0 && opp.styleUsed !== E.styleStrikeT;
      if (opp.next <= 0 || styleDue) {
        if (startOppPunch(pl)) {
          opp.next = 0.9 + Math.random() * 1.0;   // roughly one punch per second, not 2-4 s gaps
        } else {
          if (styleDue) opp.styleUsed = E.styleStrikeT;
          opp.next = 0.45;
        }
      }
      return;
    }
    p.t += dt;
    const plan = p.plan;
    const pose = punchPose(plan, p.t);
    p.phase = pose.phase;
    const ids = p.side > 0 ? ['uarmL', 'farmL', 'handL'] : ['uarmR', 'farmR', 'handR'];
    const hand = doll.bodies.get(p.side > 0 ? 'handL' : 'handR');
    const guardHandB = doll.bodies.get(p.side > 0 ? 'handR' : 'handL');
    if (!hand) { opp.punch = null; return; }
    for (const id of ids) {
      const b = doll.bodies.get(id);
      if (b && b.weaken != null) b.weaken = Math.min(b.weaken, p.flop ? 0.12 : 0.5);
    }
    // anchors: guard point at his cheek, target at your head (uppercut under chin)
    const chestB = doll.bodies.get('chest');
    const cq = chestB.rb.rotation();
    const fw = rotV(cq, { x: 0, y: 0, z: -1 });
    const lf = rotV(cq, { x: 1, y: 0, z: 0 });
    const headB = doll.bodies.get('head').rb.translation();
    const g = guardHand(p.side);
    const guardPt = {
      x: headB.x + lf.x * g.lat + fw.x * g.fwd,
      y: headB.y + g.up,
      z: headB.z + lf.z * g.lat + fw.z * g.fwd
    };
    if (!p.from) {
      const h0 = hand.rb.translation();
      p.from = { x: h0.x, y: h0.y, z: h0.z };
      p.to = { x: tp.x + p.aim.x, y: tp.y - 0.02 + p.aim.y, z: tp.z + p.aim.z };
      const dx = p.to.x - p.from.x, dy = p.to.y - p.from.y, dz = p.to.z - p.from.z;
      const dl = Math.hypot(dx, dy, dz) || 1;
      p.dir3 = { x: dx / dl, y: dy / dl, z: dz / dl };
      p.across = { x: p.dir3.z, y: 0, z: -p.dir3.x };
      const al = Math.hypot(p.across.x, p.across.z) || 1;
      p.across.x /= al; p.across.z /= al;
    }
    // hip leads, shoulder follows: steer pelvis/chest yaw toward pose angles
    if (!p.flop) {
      const pel = doll.bodies.get('pelvis');
      for (const [b, yaw] of [[pel, pose.hipYaw], [chestB, pose.shoulderYaw]]) {
        const w = b.rb.angvel();
        const want = yaw * 6;                    // rad/s toward the turned pose
        b.rb.setAngvel({ x: w.x, y: w.y + (want - w.y) * Math.min(1, dt * 10), z: w.z }, true);
      }
    }
    // non-punching hand stays glued to the chin (guard discipline)
    if (guardHandB && !p.flop) {
      const gg = guardHand(-p.side);
      const gp = {
        x: headB.x + lf.x * gg.lat + fw.x * gg.fwd,
        y: headB.y + gg.up,
        z: headB.z + lf.z * gg.lat + fw.z * gg.fwd
      };
      const hp0 = guardHandB.rb.translation(), gv = guardHandB.rb.linvel();
      guardHandB.rb.setLinvel({
        x: gv.x + ((gp.x - hp0.x) * 9 - gv.x) * 0.4,
        y: gv.y + ((gp.y - hp0.y) * 9 - gv.y) * 0.4,
        z: gv.z + ((gp.z - hp0.z) * 9 - gv.z) * 0.4
      }, true);
    }
    // fist path: guard -> target by ext, hook arc sideways, uppercut lift,
    // broken arm flops: extension sags, speed and power die
    const ext = p.flop ? pose.ext * 0.45 : pose.ext;
    const sag = p.flop ? 0.22 * Math.max(0, pose.ext) : 0;
    const anchor = pose.phase === 'wind' || pose.phase === 'retract' ? guardPt : p.from;
    const at = {
      x: anchor.x + (p.to.x - anchor.x) * Math.max(0, ext) + p.across.x * pose.arcOff * p.side,
      y: anchor.y + (p.to.y - anchor.y) * Math.max(0, ext) + pose.lift - sag,
      z: anchor.z + (p.to.z - anchor.z) * Math.max(0, ext) + p.across.z * pose.arcOff * p.side
    };
    const hw = hand.rb.translation(), hv = hand.rb.linvel();
    const gain = p.flop ? 3.5 : 16;
    const maxV = p.flop ? 1.6 : 7.5 * plan.power;
    let vx = (at.x - hw.x) * gain, vy = (at.y - hw.y) * gain, vz = (at.z - hw.z) * gain;
    const vl = Math.hypot(vx, vy, vz);
    if (vl > maxV) { vx *= maxV / vl; vy *= maxV / vl; vz *= maxV / vl; }
    hand.rb.setLinvel({
      x: hv.x + (vx - hv.x) * 0.65,
      y: hv.y + (vy - hv.y) * 0.65 - (p.flop ? 1.8 * dt * 8 : 0),
      z: hv.z + (vz - hv.z) * 0.65
    }, true);
    if (pose.phase === 'swing' && !p.whooshed) p.whooshed = true;
    // hit / block check during swing extension only, once
    if (pose.phase === 'swing' && pose.ext > 0.55 && !p.landed) {
      const hp = hand.rb.translation();
      const d = Math.hypot(hp.x - tp.x, hp.y - tp.y, hp.z - tp.z);
      if (d < HEAD_HIT) {
        p.landed = true;
        const hands = (pl.hands || {});
        let blocked = false;
        const s0 = p.from;
        const lx = tp.x - s0.x, ly = tp.y - s0.y, lz = tp.z - s0.z;
        const ll = lx * lx + ly * ly + lz * lz || 1;
        for (const k of ['L', 'R']) {
          const fp2 = hands[k];
          if (!fp2) continue;
          let t2 = ((fp2.x - s0.x) * lx + (fp2.y - s0.y) * ly + (fp2.z - s0.z) * lz) / ll;
          if (t2 < 0.12) continue;
          t2 = Math.min(0.97, t2);
          const cx = s0.x + lx * t2, cy = s0.y + ly * t2, cz = s0.z + lz * t2;
          if (Math.hypot(fp2.x - cx, fp2.y - cy, fp2.z - cz) < 0.32) blocked = true;
          if (Math.hypot(fp2.x - hp.x, fp2.y - hp.y, fp2.z - hp.z) < 0.2) blocked = true;
        }
        if (p.flop) {
          say('BROKEN ARM FLOPS');
        } else if (blocked) {
          stats.blocked++;
          hand.rb.setLinvel({ x: -p.dir3.x * 2.3, y: 0.5, z: -p.dir3.z * 2.3 }, true);
          say('BLOCKED');
          if (onPlayerHit) onPlayerHit({ blocked: true, type: plan.type, power: plan.power, at: { x: hp.x, y: hp.y, z: hp.z } });
        } else {
          stats.landed++; stats.playerHits++;
          say('YOU GOT HIT (' + plan.type.toUpperCase() + ')');
          if (onPlayerHit) onPlayerHit({ blocked: false, type: plan.type, power: plan.power, at: { x: hp.x, y: hp.y, z: hp.z } });
        }
      }
    }
    if (pose.phase === 'done') opp.punch = null;
  }

  // ---- frame hooks ----------------------------------------------------------
  function preUpdate(dt) {
    const d = Math.max(0, +dt || 0);
    const pl = player();
    // GUARD: the fighting guard comes up on his feet (old physics() guard line) and trades
    // off: hands low opens the head, hands high opens the body
    const pel = pelPos();
    const near = !!(pl && pl.head) && Math.hypot(pel.x - pl.head.x, pel.z - pl.head.z) < 1.9;
    const want = (S.phase === 'stance' && !S.dead && !B.dead) ? 1 : 0;
    const g0 = doll.ctl.guard == null ? 0 : doll.ctl.guard;
    const bodyDown = B.liverDropT > 0 || B.windT > 0 || B.kneeT > 0;
    doll.ctl.guard = g0 + ((bodyDown ? 0.65 : want) - g0) * Math.min(1, d * 2.6);
    if (want && near && pl && pl.hands) {
      const hy = Math.max(pl.hands.L.y, pl.hands.R.y);
      const ghWant = Math.max(0.55, Math.min(1.25, 0.55 + (hy - 1.05) * 0.9));
      opp.guardH = (opp.guardH == null ? 1 : opp.guardH) + (ghWant - (opp.guardH == null ? 1 : opp.guardH)) * Math.min(1, d * 2.6);
      doll.ctl.styleHands = { ...(doll.ctl.styleHands || {}), guardH: opp.guardH };
    }
    if (busyWithPlayer()) { opp.punch = null; return; }
    if (!pl || !pl.head) return;
    aiWalk(d, pl);
    updateOppPunch(d, pl);
  }

  function postUpdate(dt) {
    const evs = brain.drain ? brain.drain() : [];
    for (const ev of evs) {
      if (!ev) continue;
      events.push(ev);
      if (events.length > 200) events.shift();
      switch (ev.t) {
        case 'knockdown': stats.knockdowns++; say('KNOCKDOWN' + (ev.n != null ? ' ' + ev.n : '')); break;
        case 'snap': stats.fractures++; say('SNAP ' + (ev.joint || ev.part || '')); break;
        case 'bodyshot': say('BODY SHOT' + (ev.area ? ' ' + ev.area.toUpperCase() : '')); break;
        case 'break': say('GUARD BROKEN'); break;
        case 'fall': say('FALLING'); break;
        case 'up': case 'getupdone': say('BACK UP'); break;
        case 'seizure': say('SEIZURE'); break;
        case 'seizureover': say('SEIZURE OVER'); break;
        case 'grabbed': say('GRABBED'); break;
        case 'release': say('RELEASED'); break;
        case 'failrise': case 'getupfail': say('CANNOT GET UP'); break;
        case 'runout': say('OUT OF FOOTING'); break;
        default: break;
      }
    }
  }

  function reset() {
    try { brain.reset(); } catch (err) { /* ignore */ }
    doll.ctl.guard = 0; opp.guardH = 1;
    opp.punch = null; opp.next = 0.9; opp.styleUsed = -1;
    opp.brokenTries.L = 0; opp.brokenTries.R = 0;
    events.length = 0;
    stats.hits = 0; stats.punches = 0; stats.landed = 0; stats.blocked = 0;
    stats.playerHits = 0; stats.knockdowns = 0; stats.fractures = 0;
    lastEvent = ''; lastEventT = 0;
  }

  function summary() {
    let pick = null;
    try { pick = brain.pickBehaviour ? brain.pickBehaviour() : null; } catch (err) { /* ignore */ }
    return {
      behaviour: pick || (E ? E.behaviour : null),
      style: E && E.style ? E.style : null,
      daze: E ? E.daze : 0,
      jolt: E ? E.jolt : 0,
      wantsDistance: !!(E && E.wantsDistance),
      bodyShot: !!(E && E.bodyShot),
      phase: S.phase,
      dead: !!B.dead,
      lastEvent, lastEventT,
      stats: { ...stats },
      opp: { punching: !!opp.punch, type: opp.punch ? opp.punch.type : null, next: opp.next },
      pose: { x: doll.pose.x, z: doll.pose.z, yaw: doll.pose.yaw },
      events: events.slice(-12)
    };
  }

  return {
    brain, E, opp, stats, events,
    preUpdate, postUpdate, reset, summary,
    setPlayerSource: (fn) => { playerSource = fn; },
    setOnPlayerHit: (fn) => { onPlayerHit = fn; },
    say, get lastEvent() { return lastEvent; }
  };
}
