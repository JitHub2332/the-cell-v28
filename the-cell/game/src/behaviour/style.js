// =====================================================================================
// style.js - the FIGHT STYLE layer: the living stance on top of the physics.
//
// upd2/README_DOPAMINE2.md, FAILURE 9: the stance used to be one fixed guard pose held by
// stiff servos, so he stood like a robot and never fought you. Euphoria's look in GTA
// comes from a live animation underneath (activePose: muscles chase an animated target,
// physics on top). This file is that moving target: weight shift, knee bounce, chest
// sway, a lead hand that pumps, footwork that keeps range, and a decision about when to
// throw. It never touches a body position. It only moves the TARGETS the physics is
// already chasing, so a hit that lands mid-bounce lands on a moving man.
//
// What it writes on doll.ctl (doll.js reads these in the stance and the arm poses):
//   styleHipY    metres the pelvis target rises on the bounce
//   styleLean    { side, fwd } metres the chest target leans, in his own frame
//   weightL      0..1 how much weight is on the left foot (the right gets 1 - weightL)
//   styleHands   { lead, rearDrop, guardH } the guard hands: lead pump, rear sag, height
//   walkTo       { x, z, speed } where his spot should walk to next, or null
// and it returns a strike request { kind, side, wind } when it wants to throw, which
// dopamine.js publishes as E.styleStrike for vr.js's punch system to take.
// =====================================================================================

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

// The persona: one per fighter, so two enemies never move the same. Every number is a
// first guess to tune by eye (the handoff says the same about all of its starting values).
export const PERSONA = {
  tempo: 2.0,        // Hz of the bounce, 1.6..2.4
  bounce: 0.025,     // m the hips rise and fall
  sway: 0.05,        // m the chest sways side to side
  swagger: 0.5,      // 0..1 how loose the shoulders and head are
  guardH: 1.0,       // guard height multiplier
  handPump: 0.04,    // m the lead hand pumps
  aggression: 0.5,   // 0..1: wants to close the range and throw
  patience: 0.5,     // 0..1: how long he waits between punches
  stance: 'orthodox', // orthodox = left foot and left hand lead
  footwork: 0.5,      // 0..1 footwork skill: average kid ~0.5, Billy wrestler 0.78 (slightly better, not superhuman)
  wrestler: false     // wrestling stance: lower, wider weight shift, sprawl recovery
};

// Billy: slightly better footwork than the average kid. Gym = testing zone
// for better fighter models, so his numbers live here where they can be tuned
// and measured against an average persona (test/footwork_test.mjs).
export const BILLY_PERSONA = { footwork: 0.78, wrestler: true, tempo: 2.25, bounce: 0.02, sway: 0.035, swagger: 0.35, guardH: 0.94, handPump: 0.03, aggression: 0.62, patience: 0.42, stance: 'orthodox' };

// a persona from a random number source, so a seed gives a repeatable fighter
export function makePersona(rand, extra = {}) {
  const r = rand || Math.random;
  const p = {
    tempo: 1.6 + r() * 0.8,
    bounce: 0.015 + r() * 0.02,
    sway: 0.03 + r() * 0.04,
    swagger: 0.25 + r() * 0.55,
    guardH: 0.92 + r() * 0.14,
    handPump: 0.025 + r() * 0.035,
    aggression: 0.3 + r() * 0.5,
    patience: 0.3 + r() * 0.5,
    stance: r() < 0.5 ? 'orthodox' : 'southpaw',
    footwork: 0.38 + r() * 0.24,   // average kid 0.38..0.62
    wrestler: false
  };
  return Object.assign(p, extra);
}

export function createStyle(doll, dop, persona = {}) {
  const P = Object.assign({}, PERSONA, persona);
  const rand = (dop && dop.rand) || Math.random;
  const ctl = doll.ctl;
  // four slow cycles with their own phases: nothing repeats inside half a second, and the
  // two enemies are never in step
  const ph = {
    sway: rand() * 6.283,
    lead: rand() * 6.283,
    head: rand() * 6.283,
    drift: rand() * 6.283
  };
  let t = rand() * 10;
  let walkT = 0;
  let move = null;        // { kind:'pivot'|'angle'|'sprawl', t, T, dir }
  let moveCool = 0.6;
  const stats = { pivot: 0, angle: 0, sprawl: 0, bounceCycles: 0 };
  let lastBounceSign = 0;
  let cool = 0.8 + rand() * 1.2;      // he does not throw on the first frame
  let lastReq = null;
  const lead = P.stance === 'orthodox' ? 0 : Math.PI;   // the lead hand is out of phase
  const out = { hipY: 0, lean: { side: 0, fwd: 0 }, weightL: 0.5, hands: { lead: 0, rearDrop: 0, guardH: P.guardH }, head: 0 };

  function neutral() {
    move = null;
    out.hipY = 0; out.lean.side = 0; out.lean.fwd = 0;
    out.weightL = 0.5; out.hands.lead = 0; out.hands.rearDrop = 0; out.hands.guardH = P.guardH;
    out.head = 0;
    if (ctl) {
      ctl.styleHipY = 0;
      ctl.styleLean = { side: 0, fwd: 0 };
      ctl.weightL = 0.5;
      ctl.styleHands = { lead: 0, rearDrop: 0, guardH: P.guardH };
      ctl.walkTo = null;
      // a man who is no longer fighting has no walk target and no held foot step: the
      // style is the only thing that puts them there, so it takes them away again.
      if (ctl.foot) { ctl.foot.L = null; ctl.foot.R = null; }
    }
  }

  function write() {
    ctl.styleHipY = out.hipY;
    ctl.styleLean = { side: out.lean.side, fwd: out.lean.fwd };
    ctl.weightL = out.weightL;
    ctl.styleHands = { lead: out.hands.lead, rearDrop: out.hands.rearDrop, guardH: out.hands.guardH };
  }

  // ctx: { behaviour, range, tired 0..1, hurt 0..1, player {x,y,z}|null, strength 0..1,
  //        retreat } retreat = dopamine owns a hurt back-away (body-shot hunker/kneel):
  //        the style must not re-engage, step in or throw through it. The arbiter can
  //        flip back to 'fight' mid-hunker when balance recovers, so behaviour alone
  //        does not say he is fit to fight; ctl.kneel says the same for any kneel.
  function update(dt, ctx = {}) {
    const S = doll.S;
    // a footwork move (pivot/angle/sprawl) finishes through a stagger tick:
    // stepping IS how he recovers balance, cancelling it mid-step froze the move
    const fighting = (ctx.behaviour === 'fight' || (ctx.behaviour === 'stagger' && P.wrestler && (ctx.hurt || 0) < 0.2)) &&
      !ctx.retreat && !(ctl.kneel > 0.05) &&
      S.phase === 'stance' && !S.held && !S.grabbed && !S.yanked &&
      S.hitT <= 0 && S.downT <= 0 && !S.dead;
    if (!fighting) { neutral(); return null; }
    const tired = clamp(ctx.tired || 0, 0, 1);
    const hurt = clamp(ctx.hurt || 0, 0, 1);
    const str = clamp(ctx.strength == null ? 1 : ctx.strength, 0, 1);
    const range = ctx.range == null ? 3 : ctx.range;

    // a dazed, hurt man bounces slower, and his guard sags
    t += dt * P.tempo * (1 - 0.35 * tired - 0.2 * hurt);
    const w = t * 2 * Math.PI;                       // one bounce per cycle
    const bw = P.bounce * (0.45 + 0.55 * Math.max(0, Math.sin(w)));
    const soak = Math.sin(w * 0.5 + ph.sway);        // weight shift: one per two bounces
    const drift = Math.sin(w * 0.23 + ph.drift);     // a slower wander so it never loops

    // stance bounce: a wrestler sits lower and shifts weight foot-to-foot
    // (that is what lets him shoot/sprawl without a tell); average kid upright.
    const fw = clamp(P.footwork == null ? 0.5 : P.footwork, 0, 1);
    out.hipY = (bw - (P.wrestler ? 0.034 : 0)) * str;
    const bSign = Math.sin(w) > 0 ? 1 : -1;
    if (bSign !== lastBounceSign) { if (lastBounceSign !== 0) stats.bounceCycles += 0.5; lastBounceSign = bSign; }
    out.lean.side = (P.sway * soak + 0.012 * drift) * (0.6 + 0.4 * P.swagger);
    // he leans in when you are out of range and sits back when you crowd him
    const press = clamp((range - 1.0) * 0.35, -0.04, 0.05);
    out.lean.fwd = ((P.wrestler ? 0.045 : 0.02) * P.aggression + press) * (1 - 0.4 * hurt) + 0.008 * Math.sin(w * 0.37);
    out.weightL = clamp(0.5 + (P.wrestler ? 0.30 : 0.18) * soak + 0.05 * (P.swagger - 0.5), 0.12, 0.88);

    // hands: the lead paws and pumps, the rear hand sags as he tires, both drop when hurt
    const pump = Math.max(0, Math.sin(w * 1.5 + ph.lead + lead));
    out.hands.lead = P.handPump * pump * (0.6 + 0.4 * str);
    out.hands.rearDrop = 0.05 * tired + 0.04 * hurt;
    out.hands.guardH = P.guardH * (1 - 0.22 * hurt - 0.10 * tired);
    // the head slips off the line: a slow bob, and a dip when he steps in
    out.head = 0.03 * Math.sin(w * 0.73 + ph.head) * (0.5 + 0.5 * P.swagger);

    write();

    // ------------------------------------------------------------ footwork
    // Keep the range and the angle. This is a target on his spot, not a teleport: the
    // balance layer walks his feet to it. He picks a new one every half second or so.
    // Skill (P.footwork) scales how OFTEN and how CLEANLY he moves: average kid
    // mostly steps in/out and occasionally circles; Billy (0.78, wrestler) adds
    // pivots (turn off the line), angle steps (step off at 45deg, not straight back)
    // and sprawl recovery (hips back/down, then snap back to stance + angle out).
    walkT -= dt; moveCool -= dt;
    const want = 0.95 - 0.25 * P.aggression;
    const skill = fw;
    // sprawl recovery is event-driven: his shot got stopped / he got shot on
    if (ctx.sprawl && !move) {
      move = { kind: 'sprawl', t: 0, T: 0.85 - 0.35 * skill, dir: rand() < 0.5 ? 1 : -1 };
      stats.sprawl++;
    }
    if (move && ctx.player) {
      move.t += dt;
      const k = clamp(move.t / move.T, 0, 1);
      const dx = ctx.player.x - doll.pose.x, dz = ctx.player.z - doll.pose.z;
      const d = Math.hypot(dx, dz) || 1;
      const fx = dx / d, fz = dz / d;              // toward player
      const lx = fz * move.dir, lz = -fx * move.dir; // lateral
      if (move.kind === 'sprawl') {
        // phase 1 (0..0.45): hips shoot back + down, chest heavy forward (sprawl)
        // phase 2 (0.45..1): snap hips back under him and angle out to stance
        if (k < 0.45) {
          const q = k / 0.45;
          out.hipY -= 0.075 * Math.sin(q * Math.PI * 0.5) * str;
          out.lean.fwd += 0.07 * q;
          ctl.walkTo = { x: doll.pose.x - fx * 0.30, z: doll.pose.z - fz * 0.30, speed: 0.9 + 0.5 * skill };
        } else {
          const q = (k - 0.45) / 0.55;
          out.hipY -= 0.075 * (1 - q) * str;
          out.lean.fwd += 0.07 * (1 - q);
          ctl.walkTo = { x: doll.pose.x + lx * 0.28 + fx * 0.10, z: doll.pose.z + lz * 0.28 + fz * 0.10, speed: 0.8 + 0.5 * skill };
        }
        write();
      } else if (move.kind === 'pivot') {
        // pivot on the lead foot: arc around the player, yaw turns with the arc
        const arc = (0.35 + 0.45 * skill) * move.dir;      // radians of arc
        const yaw = Math.atan2(-fx, -fz) + arc * k;        // face player, turned off line
        ctl.walkTo = {
          x: doll.pose.x + lx * (0.30 + 0.25 * skill),
          z: doll.pose.z + lz * (0.30 + 0.25 * skill),
          speed: 0.65 + 0.55 * skill, yaw, yawRate: 2.2 + 1.6 * skill
        };
      } else { // angle step: 45deg off-line, never straight back, feet stay under him
        ctl.walkTo = {
          x: doll.pose.x + (lx * 0.34 + fx * (range < want ? -0.20 : 0.16)),
          z: doll.pose.z + (lz * 0.34 + fz * (range < want ? -0.20 : 0.16)),
          speed: 0.7 + 0.6 * skill
        };
      }
      if (k >= 1) { move = null; moveCool = (1.5 - 0.9 * skill) * (0.7 + rand() * 0.6); walkT = 0.15; }
    } else if (walkT <= 0 && ctx.player) {
      const dx = ctx.player.x - doll.pose.x, dz = ctx.player.z - doll.pose.z;
      const d = Math.hypot(dx, dz) || 1;
      let wx = null, wz = null;
      // Footwork keeps range once engaged; it does not chase. Past the engagement
      // range he holds his ground (bounce/guard only) and closing the distance is
      // the game AI's walk, not a step-in repeated until a far man is in punch
      // range (measured: 2.6 m closed to a throw in ~4 s).
      const engage = want + 0.65;
      // skilled footwork first: pivot/angle when crowded or on a rhythm
      const crowded = range < want - 0.05;
      if (range <= engage && moveCool <= 0 && skill > 0.55 && (crowded || rand() < 0.20 + 0.50 * skill)) { // per-decision chance (decisions ~2/s)
        const kind = rand() < (P.wrestler ? 0.45 : 0.3) ? 'pivot' : 'angle';
        move = { kind, t: 0, T: kind === 'pivot' ? 0.55 - 0.2 * skill : 0.42 - 0.15 * skill, dir: rand() < 0.5 ? 1 : -1 };
        stats[kind]++;
      } else if (range > want + 0.2 && range <= engage) { wx = dx / d * 0.3; wz = dz / d * 0.3; }        // step in
      else if (range < want - 0.2) { wx = -dx / d * 0.25; wz = -dz / d * 0.25; } // step out
      else if (rand() < dt * (0.8 + 1.2 * skill) + 0.02) {                            // circle
        const sg = rand() < 0.5 ? 1 : -1;
        wx = (dz / d) * 0.22 * sg; wz = (-dx / d) * 0.22 * sg;
      }
      if (wx !== null) {
        ctl.walkTo = { x: doll.pose.x + wx, z: doll.pose.z + wz, speed: (0.45 + 0.3 * str) * (0.8 + 0.45 * skill) };
        walkT = 0.45 + rand() * 0.7;
      } else if (!move && walkT <= 0) {
        ctl.walkTo = null;
        walkT = 0.3 + rand() * 0.4;
      }
    }

    // ------------------------------------------------------------ when to throw
    // ONE request, not a punch: vr.js owns the arm and the hit. Cooldown and patience
    // keep him from spamming, and he only throws when you are inside his reach.
    // A strike request is NOT a grab and attaches nothing: a detachable (hat)
    // knocked loose by a punch must fall as physics, never snap into a hand.
    // Attaching anything to a hand is caller-side and needs an explicit grab
    // input held on that object, not a hit, a strike, or a hand passing near it.
    cool = Math.max(0, cool - dt);
    lastReq = null;
    const reach = 1.0 + 0.18 * P.aggression + 0.05 * str;
    if (cool <= 0 && ctx.player && range <= reach && rand() < dt * (2.2 - 1.2 * P.patience)) {
      const kind = range < reach * 0.62 ? (rand() < 0.5 ? 'uppercut' : 'hook') : 'straight';
      // orthodox: the rear (right) hand is the power hand; southpaw the other way
      const rear = P.stance === 'orthodox' ? 'R' : 'L';
      const side = kind === 'straight' ? (rand() < 0.6 ? rear : (rear === 'R' ? 'L' : 'R')) : rear;
      lastReq = { kind, side, wind: 0.08 + rand() * 0.07, range: +range.toFixed(2) };
      cool = (0.9 + rand() * 0.8) * (0.6 + 0.8 * P.patience);
      // the wind-up is body work: he loads the rear hip and shoulder before the arm
      write();
    }
    return lastReq;
  }

  function reset() {
    t = rand() * 10;
    cool = 1 + rand();
    walkT = 0;
    lastReq = null;
    neutral();
  }

  function state() {
    return {
      persona: P,
      t: +t.toFixed(2),
      hipY: +out.hipY.toFixed(4),
      leanSide: +out.lean.side.toFixed(4),
      leanFwd: +out.lean.fwd.toFixed(4),
      weightL: +out.weightL.toFixed(3),
      hands: { lead: +out.hands.lead.toFixed(4), rearDrop: +out.hands.rearDrop.toFixed(4), guardH: +out.hands.guardH.toFixed(3) },
      head: +out.head.toFixed(4),
      walkTo: ctl.walkTo ? { x: +ctl.walkTo.x.toFixed(2), z: +ctl.walkTo.z.toFixed(2) } : null,
      cool: +cool.toFixed(2),
      move: move ? move.kind : null,
      stats: { ...stats },
      strike: lastReq
    };
  }

  neutral();
  return { update, reset, state, persona: P };
}
