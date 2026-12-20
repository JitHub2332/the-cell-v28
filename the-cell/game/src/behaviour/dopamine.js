// dopamine.js - THE DOPAMINE MOVEMENT SYSTEM. Our own VR-first active-ragdoll
// behaviour layer, in the spirit of Rockstar's Euphoria but built for hands-on VR.
// It sits between the body model (body.js: what has happened to him) and the active
// ragdoll (doll.js: muscles and physics).
//
// The idea: nothing here plays an animation. Every tick it senses his
// centre of mass, his feet, what hurts and where you are, then decides what his
// muscles try to do: step to catch his balance, reach for a rail, a wall or your
// shirt, brace a fall, crawl away, hold a broken rib, check his face for blood. The
// physics decides whether he manages it. So the same punch never plays out the same.
//
// What it writes: doll.ctl (muscle per limb, stance strength, where each foot is
// placed, get-up timing), hand velocities toward a target (a reach is a physical pull
// on a jointed arm, never a teleport), and forces for a held support. What it reads:
// body.B (concussion, ataxia, pain, injuries, broken joints), doll.S, the player.
//
// Events for sound and the HUD come out of `events` (drained by vr.js every tick).

const G = 9.81;
// DOPAMINE run-out stepping strength (0 = off). See README_DOPAMINE.md, gap G4.
// G4: on at 0.6. A shoved man chases his balance with two to four long, quick steps.
const RUN_OUT_GAIN = +(globalThis.process?.env?.RUNOUT ?? 0.6);
// DOPAMINE head guard while falling. G5: on. He covers his head with the arm away from
// the fall and still posts a hand on every fall direction.
const HEAD_GUARD = (globalThis.process?.env?.HEADGUARD ?? '1') !== '0';
// FAILURE 8 (upd2/README_DOPAMINE2.md): one disturbance buys him a few steps. Euphoria
// ends a stagger with staggerFall; ours ran until he caught up. When the budget is spent
// he stops chasing his balance and goes over, which is what lets run-out stay at 0.6.
const STEPS_MIN = 2, STEPS_MAX = 5;
const CP_LOST = 0.12;        // capture point this far outside the feet is a disturbance
const BUDGET_COOL = 0.9;     // s before another disturbance refills the budget
import { createStyle, makePersona, BILLY_PERSONA } from './style.js';
import { getupHands } from './combat.js';
import { hitLoad } from './impact.js';

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const sstep = (t) => { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); };

function rotV(q, v) {
  const ix = q.w * v.x + q.y * v.z - q.z * v.y;
  const iy = q.w * v.y + q.z * v.x - q.x * v.z;
  const iz = q.w * v.z + q.x * v.y - q.y * v.x;
  const iw = -q.x * v.x - q.y * v.y - q.z * v.z;
  return {
    x: ix * q.w + iw * -q.x + iy * -q.z - iz * -q.y,
    y: iy * q.w + iw * -q.y + iz * -q.x - ix * -q.z,
    z: iz * q.w + iw * -q.z + ix * -q.y - iy * -q.x
  };
}

// which bodies a hurt joint takes the strength out of
const BELOW = {
  shL: ['uarmL', 'farmL', 'handL'], shR: ['uarmR', 'farmR', 'handR'],
  elL: ['farmL', 'handL'], elR: ['farmR', 'handR'], wrL: ['handL'], wrR: ['handR'],
  hipL: ['thighL', 'shinL', 'footL'], hipR: ['thighR', 'shinR', 'footR'],
  knL: ['shinL', 'footL'], knR: ['shinR', 'footR'], anL: ['footL'], anR: ['footR']
};
const JOINT_CHILD = { shL: 'uarmL', shR: 'uarmR', elL: 'farmL', elR: 'farmR', wrL: 'handL', wrR: 'handR',
  hipL: 'thighL', hipR: 'thighR', knL: 'shinL', knR: 'shinR', anL: 'footL', anR: 'footR' };
// v17: a dislocated joint keeps its limits (extra 0.30 rad) and the limb hangs limp (0.02 motor)
const STATE_MOTOR = { sprain: 0.6, dislocated: 0.02, broken: 0.02 };
const STATE_LIMIT = { sprain: 0, dislocated: 0.30, broken: 1.4 };
const IDS = ['pelvis', 'chest', 'head', 'uarmL', 'farmL', 'handL', 'uarmR', 'farmR', 'handR',
  'thighL', 'shinL', 'footL', 'thighR', 'shinR', 'footR'];

/**
 * @param RAPIER  the rapier module (for rays)
 * @param world   the rapier world
 * @param doll    createDoll() result
 * @param body    createBodyModel() result
 * @param opts    { player(): {chest:{x,y,z}, hands:{L:{x,y,z},R:{x,y,z}}, grip: part|null, gripHand: 'L'|'R'|null},
 *                  floorY(): number, rand(): number }
 */
export function createDopamine(RAPIER, world, doll, body, opts = {}) {
  const rand = opts.rand || Math.random;
  const getupScale = Math.max(0.5, Math.min(1.3, opts.getupScale || 1));   // <1 = quicker get-up (black hoodies toward purple)
  const ctl = doll.ctl;
  const B = body.B;
  const S = doll.S;
  const events = [];
  const say = (t, extra) => { if (events.length > 64) events.shift(); events.push(Object.assign({ t }, extra || {})); };

  // a slow wobble per limb: the brain's command reaches each limb a little wrong
  const phase = {};
  for (const id of IDS) phase[id] = { a: rand() * 6.28, f: 0.35 + rand() * 0.9 };

  const E = {
    daze: 0,            // 0..1: how much his body ignores what his brain asks
    jolt: 0,            // a fresh heavy head blow, decays over seconds
    t: 0,
    cpErr: 0,           // how far his capture point is outside his feet
    cpHist: [],
    feet: { L: null, R: null },
    swing: null,        // { side, from, to, t, T }
    stepCool: 1.0,      // let him settle on his spawn before he steps
    giveT: 0, giveSide: 'L',
    support: null,      // { kind: 'player'|'world', hand, anchor, t, calm }
    reachT: 0, rayCool: 0, wall: null,
    braceT: 0, wasLimp: false,
    crawlT: 0, crawlPhase: 0,
    riseFails: 0, failT: 0,
    stumbleT: 0,
    act: null,          // { kind: 'hold'|'check', t, T, ... } an arm behaviour
    actCool: 2,
    struggleT: 0,
    breathT: 0,
    lastPhase: S.phase,
    upSinceDown: true,  // pass 3: one knockdown per trip to the floor
    wantsDistance: false,
    urgentRun: 0,       // G4: urgent steps taken in a row (four at most)
    bodyShot: null,     // G12: { t, side, area, hard } a rib hit he cannot walk off
    kneelT: 0,          // G12: seconds left on one knee
    dropT: 0,           // G12: a hard body shot goes down after this
    fallSide: 0,        // G12: which side he goes down on
    ribSide: null,      // G5/G12: the side he holds his ribs on
    ribT: 0,
    lastPose: { x: doll.pose.x, z: doll.pose.z, yaw: doll.pose.yaw },
    feetYaw: doll.pose.yaw,   // yaw the planted feet face; a turn past ~0.55 rad steps round
    poseSpeed: 0,             // commanded root speed m/s (idle gate: no steps at ~0)
    // FAILURE 8: steps left for this disturbance, and the disturbance it was counted for
    stepBudget: STEPS_MAX, stepBudgetMax: STEPS_MAX, budgetT: 0,
    disturbedT: 0,   // seconds left in the current disturbance (one budget per disturbance)
    cpWasOut: false, lastHitT: 0, lastYanked: false,
    // FAILURE 10: the behaviour the arbiter picked for this tick
    behaviour: 'fight', crawlWant: false,
    // FAILURE 6: strength and health, 0..1, recomputed every tick
    virt: { strength: 1, health: 1 },
    // PART 2: the fencing response / concussive seizure after a hard head KO. body.js rolls
    // it at the impact and stores it as B.seizure; this layer holds the posture.
    seizureT: 0, seizureRec: null, seizureAsym: 1, seizureKind: null,
    // FAILURE 7: the get-up stage machine (doll.js owns the pose drives)
    getup: null, getupStage: null, downSev: 0, downExtended: false
  };

  // FAILURE 9: the fight style layer. One persona per fighter from the seed, so two
  // enemies in the same ring move differently. It only moves targets (doll.ctl), never
  // a body, and it hands its punch request back to vr.js's punch system.
  let style = null;
  try {
    // Billy (opts.fighterId) gets the wrestler persona: slightly better
    // footwork than the average kid; everyone else a random average persona.
    const persona = opts.persona || (opts.fighterId === 'billy' ? makePersona(rand, BILLY_PERSONA) : makePersona(rand));
    style = createStyle(doll, { rand }, persona);
  } catch (e) {
    console.warn('style layer not started', e);   // the doll still stands without it
  }
  E.styleStrike = null;
  E.styleStrikeT = -1;

  const bodyOf = (id) => doll.bodies.get(id);
  const P = (id) => bodyOf(id).rb.translation();
  const floor = () => (opts.floorY ? opts.floorY() : doll.pose.y);

  // ------------------------------------------------------------------ sensing
  const com = { x: 0, y: 0, z: 0 }, vel = { x: 0, y: 0, z: 0 };
  function sense() {
    let m = 0;
    com.x = com.y = com.z = vel.x = vel.y = vel.z = 0;
    for (const b of doll.list) {
      const mm = b.spec.mass, p = b.rb.translation(), v = b.rb.linvel();
      m += mm;
      com.x += p.x * mm; com.y += p.y * mm; com.z += p.z * mm;
      vel.x += v.x * mm; vel.y += v.y * mm; vel.z += v.z * mm;
    }
    com.x /= m; com.y /= m; com.z /= m; vel.x /= m; vel.y /= m; vel.z /= m;
  }

  // the capture point: where he would have to put a foot to stop (inverted pendulum)
  function capture() {
    const h = Math.max(0.45, com.y - floor());
    const w = Math.sqrt(G / h);
    return { x: com.x + vel.x / w, z: com.z + vel.z / w };
  }

  // distance of a point outside the segment between the two feet, with foot size
  function outside(p, a, b) {
    const abx = b.x - a.x, abz = b.z - a.z;
    const l2 = abx * abx + abz * abz || 1e-6;
    const t = clamp(((p.x - a.x) * abx + (p.z - a.z) * abz) / l2, 0, 1);
    const cx = a.x + abx * t, cz = a.z + abz * t;
    // The existing 0.09 m base margin already includes the ~0.06 m foot half-width;
    // keep it so gait/stepbudget calibration is unchanged.
    return Math.max(0, Math.hypot(p.x - cx, p.z - cz) - 0.09);
  }

  // ------------------------------------------------------- strength and health
  // FAILURE 6 / Euphoria rule D: strength is muscle quality, health is how "present"
  // the brain is. Both are continuous 0..1 and scale the behaviours above, so a hurt man
  // does the same things weaker and later instead of switching to another system.
  function vitals() {
    // body.js owns the medical numbers; the behaviour layer only adds its own short-term
    // daze, because that is a state this layer tracks, not an injury.
    const v = body.vitals ? body.vitals() : { strength: 1, health: 1 };
    return { strength: clamp(v.strength, 0.15, 1), health: clamp(v.health - 0.25 * E.daze, 0, 1) };
  }

  // FAILURE 8: a new disturbance (a hit, a yank, or the capture point leaving his feet)
  // buys a fresh handful of steps: 2 for a wrecked man, 5 for a fresh one.
  function disturbances(dt) {
    const v = vitals();
    E.virt = v;
    if (E.budgetT > 0) E.budgetT = Math.max(0, E.budgetT - dt);
    if (E.disturbedT > 0) E.disturbedT = Math.max(0, E.disturbedT - dt);
    const hitNew = S.hitT > 0 && !(E.lastHitT > 0);
    const yankNew = !!S.yanked && !E.lastYanked;
    const outNow = E.cpErr > CP_LOST;
    const cpJump = outNow && !E.cpWasOut;
    E.lastHitT = S.hitT; E.lastYanked = !!S.yanked; E.cpWasOut = outNow;
    // FIX step-budget leak: one disturbance buys ONE budget. The capture point
    // oscillates in/out while he staggers, and each cpJump after the 0.9 s
    // cooldown used to refill the budget mid-stagger (measured refill at 1.1 s
    // from the same 60 N*s shove), so the budget never ran out. A cpJump only
    // starts a disturbance when he was settled; a hit/yank always does, but
    // the budget itself only refills on a fresh disturbance or once settled.
    const wasDisturbed = E.disturbedT > 0;
    // A capture point outside the feet with full balance and no hit landing
    // is locomotion, not a disturbance: at a 1.15 m/s walk cpErr sits at
    // 0.3 m the whole way (gait_test), and treating that as a stagger spent
    // the budget, suppressed walk steps and ran him out of steps mid-walk.
    const cpDisturbance = cpJump && (S.balance < 0.99 || S.hitT > 0 || S.offT > 0);
    const fresh = hitNew || yankNew || (cpDisturbance && !wasDisturbed);
    if (fresh) E.disturbedT = Math.max(E.disturbedT, 2.2);
    // steady again: disturbance over, the next one starts from a full budget
    if (S.phase === 'stance' && S.balance > 0.99 && E.cpErr < 0.05 && !E.swing) {
      E.disturbedT = 0; E.runoutSaid = false;
      E.stepBudget = E.stepBudgetMax;
    }
    if (E.budgetT > 0) return;
    if (fresh) {
      E.stepBudget = Math.round(STEPS_MIN + (STEPS_MAX - STEPS_MIN) * v.strength * v.health);
      E.stepBudgetMax = E.stepBudget;
      E.urgentRun = 0; E.runoutSaid = false;
      E.budgetT = BUDGET_COOL;
      say('budget', { steps: E.stepBudget, strength: +v.strength.toFixed(2), health: +v.health.toFixed(2) });
    }
  }

  // ------------------------------------------------------------------ the brain
  function updateDaze(dt) {
    let brain = 0;
    for (const i of B.injuries) if (i.kind === 'brain') brain = Math.max(brain, i.sev);
    const want = clamp(B.conc * 0.5 + B.ataxia * 0.9 + brain * 0.35 + E.jolt, 0, 1);
    // it comes on at once and clears slowly
    E.daze = want > E.daze ? want : E.daze + (want - E.daze) * Math.min(1, dt * 0.25);
    E.jolt = Math.max(0, E.jolt - dt * 0.05);
  }

  // Damage severity 0..1 for knockdown/get-up scaling: a small punch that
  // drops him (low concussion/body wear) gets up quick; a hard slam/head
  // trauma stays down, rises against a downward pull, wobbles, may fail a
  // rise and cannot stand straight (UFC KO / Euphoria: the motor system
  // keeps trying, the damaged body does not fully listen). Caller-set
  // knockout(sec) is the floor; severity only adds on real body damage.
  function downSeverity() {
    let brain = 0;
    for (const i of B.injuries || []) if (i.kind === 'brain') brain = Math.max(brain, i.sev);
    return clamp(E.daze * 0.55 + Math.min(1, B.conc || 0) * 0.35 +
      (B.bodyWear || 0) * 0.30 + brain * 0.30 + (B.fatigue || 0) * 0.15, 0, 1);
  }

  function muscles(dt) {
    const d = E.daze;
    // every limb hears the command with its own slow error: an arm comes up late, a
    // knee locks when he asked it to bend. This is the 'body not following the brain'.
    for (const id of IDS) {
      const ph = phase[id];
      ph.a += dt * ph.f * (1 + d);
      const wob = 0.5 + 0.5 * Math.sin(ph.a) * Math.sin(ph.a * 0.37 + 1.3);
      ctl.motor[id] = 1 - d * 0.6 * wob;
    }
    // hurt joints: a dislocated shoulder hangs, a broken knee cannot hold weight
    const lim = ctl.limit || (ctl.limit = {});
    let legL = 1, legR = 1;
    for (const k in BELOW) lim[k] = 0;
    for (const k in ctl.free) ctl.free[k] = false;
    for (const j in B.joints) {
      const st = B.joints[j].state;
      for (const id of BELOW[j] || []) ctl.motor[id] = Math.min(ctl.motor[id], STATE_MOTOR[st]);
      lim[j] = STATE_LIMIT[st];
      // a broken leg below the joint hangs free: the stance stops holding it in place
      if (st !== 'sprain' && /^(hip|kn|an)/.test(j)) for (const id of BELOW[j]) ctl.free[id] = true;
      if (/L$/.test(j) && /^(hip|kn|an)/.test(j)) legL = Math.min(legL, st === 'sprain' ? 0.75 : 0.35);
      if (/R$/.test(j) && /^(hip|kn|an)/.test(j)) legR = Math.min(legR, st === 'sprain' ? 0.75 : 0.35);
    }
    E.legL = legL; E.legR = legR;
    // the legs give way for a beat, worse when dazed, and on a hurt leg
    E.giveT -= dt;
    const giveRate = d * 0.7 + (2 - legL - legR) * 0.25;
    if (E.giveT <= -0.6 && S.phase === 'stance' && rand() < dt * giveRate) {
      E.giveT = 0.18 + 0.25 * d;
      E.giveSide = legL < legR ? 'L' : legR < legL ? 'R' : rand() < 0.5 ? 'L' : 'R';
      say('giveway', { side: E.giveSide, sev: +d.toFixed(2) });
    }
    let stance = (1 - d * 0.3) * (0.55 + 0.45 * Math.min(legL, legR));
    if (E.giveT > 0) {
      stance *= 0.35;
      for (const id of ['thigh', 'shin']) ctl.motor[id + E.giveSide] = 0.12;
    }
    if (E.failT > 0) stance *= 0.1;
    // a grip on something solid takes weight off his legs
    if (E.support && E.support.on) stance = Math.max(stance, 0.7);
    // HANDOFF E: a grabbed standing man keeps most of his stance (not 0.08); only a real
    // lift gives it up. Softer knees while staggering.
    if (S.grabbed && !S.held && !S.lifted) {
      const fs = E.feetSupport == null ? 0.8 : E.feetSupport;
      stance *= 0.55 + 0.45 * fs;
      if (E.give != null) stance *= 1 - 0.35 * clamp(E.give, 0, 1);
    }
    if (E.behaviour === 'stagger') stance *= 0.75;
    ctl.stance = stance;
    // the get-up is slower when the head is gone
    ctl.riseHold = (1.8 + d * 2.4) * getupScale;
  }

  // ------------------------------------------------------------------ feet
    function defaultFoot(side) {
    const c = Math.cos(doll.pose.yaw), s = Math.sin(doll.pose.yaw);
    const lx = (side === 'L' ? 0.11 : -0.11) * (doll.stature || 1), lz = -0.05;  // feet sit forward of hips (front -Z)
    return { x: doll.pose.x + lx * c + lz * s, z: doll.pose.z - lx * s + lz * c, lift: 0 };
  }

  function plantFeet() {
    const l = P('footL'), r = P('footR');
    E.feet.L = { x: l.x, z: l.z, lift: 0, roll: 0 };
    E.feet.R = { x: r.x, z: r.z, lift: 0, roll: 0 };
    // HANDOFF F: S.plant holds the REAL foot XZ/yaw at touchdown.
    if (doll.S && doll.S.plant) {
      doll.S.plant.L = { x: l.x, z: l.z, yaw: doll.pose.yaw };
      doll.S.plant.R = { x: r.x, z: r.z, yaw: doll.pose.yaw };
    }
  }

  // GAIT (measured 1.15 m/s: lift 20 cm, 23 landings/6 s, drag 1.68 m): a
  // commanded walk is sized by speed like a man's, not by the capture point.
  // Step length grows with speed, swing takes ~82% of the step cycle and the
  // rest is double support: at 1.15 m/s that is a 0.55 m step, 0.39 s swing,
  // 0.09 s both-feet-down, ~12 landings in 6 s. The old balance stepper
  // chased the capture point with 1.35 m of swing travel in a 0.21 s swing,
  // which the foot servo (3.4 m/s cap) could never track: the foot lagged,
  // flipped toe-down ~65 deg, its centre rode 20 cm up, and it bounced
  // across the landing threshold twice per real step.
  function gaitStep(sp, st) {
    const ST = st || doll.stature || 1;
    // Cadence-first: a foot travels 2x pose-travel per stride, so cycle
    // time (not step length) is the budget. The old length-first cycle at
    // 1.35 m/s asked each foot for 1.02 m per swing but only 0.62 m of
    // pose travel per cycle to pay for it: perpetual chase, feet lagging
    // 0.55 m behind the hips, scraping. Faster cadence = reachable split.
    // FIX short stature: step dimensions scale with leg length; the same
    // absolute cycle at 0.85 ST asked a short leg for a full-size stride,
    // so the feet never caught the root and the hips sank into a crouch.
    const cycle = clamp(0.58 - sp * 0.165, 0.28, 0.50) * ST;
    const stepLen = sp * cycle;               // pose travel per step
    const T = clamp(cycle * 0.80, 0.22 * ST, 0.44 * ST);
    return { stepLen, cycle, T, cool: clamp(cycle - T, 0.02 * ST, 0.09 * ST) };
  }

  function startStep(target, why, forceSide) {
    const ST = doll.stature || 1;  // leg length scales every step dimension
    // FAILURE 8: a step he takes to save a real loss of balance is paid for out of the
    // step budget. Normal sway does not spend one, so a calm man still shuffles all day.
    // FIX: while a disturbance is active EVERY balance step is paid - the old
    // cpErr/balance gates let later stagger steps go free once balance regen
    // crossed 0.75, so a shove used 7 steps on a 5-step budget and an empty
    // budget never ran out at all.
    // ...but a balance step at full balance with no disturbance active is a
    // gait step (capture point ahead of the feet is how walking works), so
    // the cpErr gate only spends budget once balance is already spent.
    // HANDOFF F: after a grab/drag release he gets 1-3 quick free recovery steps
    // (capture point ahead of his feet) without spending the disturbance budget.
    const freeRecover = why === 'balance' && (E.recoverSteps || 0) > 0 && !S.hitT && !S.grabbed;
    if (freeRecover) E.recoverSteps--;
    else if (why === 'balance' && (E.disturbedT > 0 || (E.cpErr > CP_LOST && S.balance < 0.99) || S.balance < 0.75)) {
      if (E.stepBudget == null) E.stepBudget = STEPS_MAX;
      if (E.stepBudget <= 0) {
        // out of ideas: staggerFall ends here and the fall check takes him down
        S.balance = 0;
        if (!E.runoutSaid) { E.runoutSaid = true; say('runout', { steps: E.stepBudgetMax }); }
        return;
      }
      E.stepBudget--;
    }
    // Stagger steps are counted for diagnostics, but they do not force a fall:
    // the step budget and the real balance/COM decide whether he catches himself.
    if (why === 'balance' && E.behaviour === 'stagger') {
      E.staggerSteps = (E.staggerSteps || 0) + 1;
    }
    const fl = E.feet.L, fr = E.feet.R;
    const dl = Math.hypot(target.x - fl.x, target.z - fl.z);
    const dr = Math.hypot(target.x - fr.x, target.z - fr.z);
    // swing the foot that is further from where he needs to be; a broken leg he
    // cannot stand on, so he swings the good one (a hop) and lurches
    let side = forceSide || (dl > dr ? 'L' : 'R');
    // when both feet are as far out, step with the one that did not go last, so a shove
    // produces a stride and not the same foot twitching three times
    if (Math.abs(dl - dr) < 0.06 && E.lastSwing) side = E.lastSwing === 'L' ? 'R' : 'L';
    if (side === 'L' && E.legR < 0.5) side = 'R';
    else if (side === 'R' && E.legL < 0.5) side = 'L';
    E.lastSwing = side;
    const stand = side === 'L' ? fr : fl;
    const c = Math.cos(doll.pose.yaw), s = Math.sin(doll.pose.yaw);
    const left = { x: c, z: -s };                       // his left in the world
    const sgn = side === 'L' ? 1 : -1;
    let tx = target.x, tz = target.z;
    // keep the feet apart, on their own sides; dazed, he sometimes crosses them
    const lat = (tx - stand.x) * left.x + (tz - stand.z) * left.z;
    const cross = E.daze > 0.4 && rand() < E.daze * 0.25;
    const want = cross ? sgn * 0.04 * ST : sgn * Math.max(sgn * lat, 0.15 * ST);
    tx += left.x * (want - lat); tz += left.z * (want - lat);
    // noise: his foot lands where his body throws it, not where he aimed
    const n = 0.03 + E.daze * 0.12;
    tx += (rand() - 0.5) * n; tz += (rand() - 0.5) * n;
    // a leg reaches only so far, a hurt one less
    let dx = tx - stand.x, dz = tz - stand.z;
    const dd = Math.hypot(dx, dz) || 1;
    // DOPAMINE run-out: thrown or shoved hard, his capture point is far outside his feet
    // and he chases it with longer, quicker steps (he runs to get under himself).
    // G4: run-out only at a speed a man can still recover from. Past 2.6 m/s the centre of
    // mass is over the point of no return, urgent stays 0 and he goes down instead. Four
    // urgent steps in a row at most: after that his feet are out of ideas.
    const comSp = Math.hypot(vel.x, vel.z);
    const urgWant = why === 'balance' && E.cpErr < 0.4 && comSp < 2.6 && E.urgentRun < 4
      ? RUN_OUT_GAIN * Math.min(1, Math.max(0, (E.cpErr - 0.12) / 0.28)) : 0;
    const urgent = urgWant;
    if (urgent > 0.05) E.urgentRun++; else E.urgentRun = 0;
    const maxL = (why === 'walk' ? 1.05 : 0.6 * Math.min(side === 'L' ? E.legL : E.legR, 1) + 0.12 + 0.2 * urgent) * ST;
    if (dd > maxL) { tx = stand.x + dx / dd * maxL; tz = stand.z + dz / dd * maxL; }
    // FIX step length: a small shove moved the target 4 cm, so the foot barely left its
    // spot and the step read as a twitch. A balance step is at least one foot long.
    // BONELAB/LiteLoco (Footstep.CalculateStepDistance): the stride is a function of how
    // fast the body is really travelling, with the leg length as the budget. A standing
    // man shuffles; a man who is moving puts the foot further out, so the step catches
    // the body instead of being a twitch every time.
    const spd = Math.hypot(vel.x, vel.z);
    let stride = Math.min(0.44 * ST, (0.08 + 0.30 * spd + 0.10 * urgent) * ST);
    // HANDOFF F: grabbed/dragged men take short, quick catch steps; stagger steps
    // are 0.18-0.32 ST.
    if (E.behaviour === 'grabbed') stride = Math.max(0.20 * ST, Math.min(0.30 * ST, stride));
    else if (E.behaviour === 'stagger') stride = Math.max(0.18 * ST, Math.min(0.32 * ST, stride));
    // a WALK step grows with the body's speed; a balance step is sized by the capture
    // point, not by the strides of a walking gear. A 0.6 m balance step at a 3 m/s drag
    // reached the end of the leg and bent the knee sideways (measured 18.5 deg).
    const stepMin = why === 'balance' ? (E.behaviour === 'grabbed' ? 0.14 * ST : 0.17 * ST)
      : Math.max(0.07 * ST, Math.min(stride, maxL * 0.7));
    const sd = Math.hypot(tx - stand.x, tz - stand.z) || 1;
    if (sd < stepMin) {
      tx = stand.x + (tx - stand.x) / sd * stepMin;
      tz = stand.z + (tz - stand.z) / sd * stepMin;
    }
    const from = E.feet[side];
    // LiteLoco Gear.StepRateVCurve: each gear has its own step rate, so a faster walk has
    // a shorter swing time. A dazed man and a hurt leg slow it down.
    let T = Math.max(0.13, Math.min(0.38,
      (0.28 - 0.055 * spd - 0.08 * urgent + E.daze * 0.16 + (1 - Math.min(E.legL, E.legR)) * 0.1) * ST));
    let cool = null;
    if (why === 'walk' && Math.max(spd, E.poseSpeed || 0, (ctl.walkTo && ctl.walkTo.speed) || 0) > 0.10) {
      const g = gaitStep(Math.max(spd, E.poseSpeed || 0, (ctl.walkTo && ctl.walkTo.speed) || 0), ST);
      // a dazed man / hurt leg swings slower, but the cycle stays a walk cycle
      T = Math.min(0.62, g.T * (1 + E.daze * 0.3 + (1 - Math.min(E.legL, E.legR)) * 0.2));
      cool = g.cool;
    }
    if (E.behaviour === 'grabbed') T = Math.max(0.14, Math.min(0.20, T));
    else if (E.behaviour === 'stagger') T = Math.max(0.16, Math.min(0.24, T));
    E.swing = { side, from: { x: from.x, z: from.z }, to: { x: tx, z: tz }, t: 0, T, cool, why, urgent, stride: +stride.toFixed(2) };
    E.stepCool = 0.06;
    say('step', { why, heavy: +Math.min(1, E.cpErr * 4 + 0.3).toFixed(2), daze: +E.daze.toFixed(2) });
  }

  function feetStep(dt) {
    // FIX seated fall (owner: most students wriggling on the floor): a seated
    // man's capture point is always outside his forward-planted feet, so the
    // balance stepper stepped him off his chair, drained the step budget and
    // set balance=0. Seated = no stepping; feet stay where they really are.
    if (S.phase === 'stance' && (S.sit > 0.35 || (ctl.sit || 0) > 0.5)) {
      E.swing = null; E.cpErr = 0; E.cpHist.length = 0;
      // doll.js seated foot target (forward of the chair) owns the feet here
      E.feet.L = E.feet.R = null;
      ctl.foot.L = ctl.foot.R = null;
      E.lastPose.x = doll.pose.x; E.lastPose.z = doll.pose.z;
      return;
    }
    if (S.phase !== 'stance') {
      E.feet.L = E.feet.R = null; E.swing = null;
      ctl.foot.L = ctl.foot.R = null;
      E.lastPose.x = doll.pose.x; E.lastPose.z = doll.pose.z;
      return;
    }
    if (!E.feet.L) plantFeet();
    // FIX stale feet after teleport/freeze-wake: routine teleports move the
    // bodies but not this brain, so ctl.foot targets stayed at the old spot
    // metres away and dragged/stretched/crossed his feet toward it. If the
    // remembered feet are nowhere near the real feet, replant from reality.
    {
      const rl0 = P('footL'), rr0 = P('footR');
      // GAIT: the swing foot's remembered spot is its TARGET, legitimately
      // >0.6 m from the real foot mid-swing on a long step; judging it stale
      // aborted the swing in mid-air (foot dropped from 17 cm, instant
      // re-step = phantom cadence). A teleport still shows on the planted
      // foot, so judge staleness there only.
      const staleL = !(E.swing && E.swing.side === 'L') &&
        Math.hypot(E.feet.L.x - rl0.x, E.feet.L.z - rl0.z) > 0.6;
      const staleR = !(E.swing && E.swing.side === 'R') &&
        Math.hypot(E.feet.R.x - rr0.x, E.feet.R.z - rr0.z) > 0.6;
      if (staleL && staleR) {
        E.swing = null; plantFeet();
        E.lastPose.x = doll.pose.x; E.lastPose.z = doll.pose.z;
      } else if ((staleL || staleR) && E.walking) {
        // GAIT: a planted foot dragged far from its remembered spot (feet
        // lagging a travelling pelvis) is replanted where it really is,
        // but the swing in progress is NOT aborted: dropping it mid-air
        // and re-stepping was phantom cadence and a lift bounce.
        if (staleL) E.feet.L = { x: rl0.x, z: rl0.z, lift: 0, roll: E.feet.L.roll || 0 };
        if (staleR) E.feet.R = { x: rr0.x, z: rr0.z, lift: 0, roll: E.feet.R.roll || 0 };
      } else if (staleL || staleR) {
        E.swing = null; plantFeet();
        E.lastPose.x = doll.pose.x; E.lastPose.z = doll.pose.z;
      }
    }
    // commanded root speed, smoothed: vr.js moves the pose once per frame while
    // physics substeps, so the raw per-step speed spikes 0/high/0
    {
      const inst = dt > 0 ? Math.hypot(doll.pose.x - E.lastPose.x,
        doll.pose.z - E.lastPose.z) / dt : 0;
      // GAIT: dt*9 lagged a walk start so badly the first step was sized
      // for 0.17 m/s while the pose travelled 1.15: tiny target, 0.55 s
      // swing, feet stranded behind the pelvis for the whole walk.
      E.poseSpeed += (inst - E.poseSpeed) * Math.min(1, dt * 16);
    }
    const cpNow = capture();
    // a dazed brain sees the fall late
    E.cpHist.push(cpNow);
    const lag = Math.round((E.daze * 0.16) / (dt || 1 / 90));
    while (E.cpHist.length > lag + 1) E.cpHist.shift();
    const cp = E.cpHist[0];
    // judge balance on where the feet really are, not where they were sent
    const rl = P('footL'), rr = P('footR');
    E.cpErr = outside(cpNow, rl, rr);
    const err = outside(cp, rl, rr);
    // HANDOFF F: explicit stagger catch: capture point inside the feet and nearly still
    // for 0.15 s clears the consecutive-stagger-step counter.
    if (!E.swing && E.cpErr < 0.06 && Math.hypot(vel.x, vel.z) < 0.22 && S.phase === 'stance') {
      E.catchT = (E.catchT || 0) + dt;
      if (E.catchT > 0.15) { E.staggerSteps = 0; E.catchT = 0; }
    } else E.catchT = 0;

    E.stepCool -= dt;
    // planted ankle roll decays flat: landing used to leave +0.42 toe-up on the
    // stance foot forever, so the planted foot hovered heel-down at 12 cm
    for (const sd of ['L', 'R']) if (!E.swing || E.swing.side !== sd) {
      const ff = E.feet[sd]; if (ff && ff.roll) ff.roll -= Math.sign(ff.roll) * Math.min(Math.abs(ff.roll), 2.8 * dt);
    }
    if (E.swing) {
      const sw = E.swing;
      sw.t += dt;
      const p01 = Math.min(1, sw.t / sw.T);
      const k = sstep(p01);   // GAIT: smoothstep exactly; the old x1.5 lead slammed the target to the end at 67% swing, then the real foot dragged/shook catching it
      const f = E.feet[sw.side];
      f.x = sw.from.x + (sw.to.x - sw.from.x) * k;
      f.z = sw.from.z + (sw.to.z - sw.from.z) * k;
      // FEEDFORWARD: target velocity for the doll foot servo. Without it the
      // servo lags ~v/gain behind the moving target and arrives at touchdown
      // still doing 1.4 m/s horizontally = landing skid every step (measured).
      const dkdt = 6 * p01 * (1 - p01) / sw.T;
      f.vx = (sw.to.x - sw.from.x) * dkdt;
      f.vz = (sw.to.z - sw.from.z) * dkdt;
      const p = Math.min(1, sw.t / sw.T);
      // GAIT lift: 6.8 cm peak on a walk step (5-9 cm is a man's clearance;
      // the measured 20 cm was centre height from a toe-down flip, not lift
      // target, which was already 6.5 cm). Rise is quick off the toe so the
      // centre is not dragged along the ground at either end of the swing.
      const peak = (sw.why === 'walk'
        ? Math.min(0.095, 0.046 + Math.max(E.poseSpeed || 0, 0) * 0.018) : 0.075) + E.daze * 0.02;
      // plateau lift: quick toe-off rise, held clearance, late descent.
      // The old sin^0.45 spent ~40% of swing under 1.5 cm clearance moving
      // at full swing speed = the visible ground scrape/drag at >=1.35 m/s.
      const liftNow = peak * sstep(p / 0.16) * (1 - sstep((p - 0.80) / 0.20));
      // vertical feedforward, same reason as vx/vz: without it the servo
      // overshoots the lift peak by ~3 cm (measured centre 14 cm on a
      // 6.8 cm lift target) and lags the descent into landing.
      f.vy = dt > 0 ? clamp((liftNow - (sw.prevLift || 0)) / dt, -1.2, 1.2) : 0;
      sw.prevLift = liftNow;
      f.lift = liftNow;
      // BONELAB/LiteLoco StepAnkleBend: the ankle rolls through the step instead of the
      // foot staying a flat plate. Toe-off plantarflexion peaks just after
      // liftoff (-0.40 rad), then dorsiflexion carries the toe up clear
      // (+0.16 mid-swing) and a little more for heel strike (+0.26).
      // Radians, + = toe up. Smoothstepped: no pitch snap at liftoff.
      f.roll = p < 0.12
        ? -0.34 * sstep(p / 0.12)
        : p < 0.55
          ? -0.34 + 0.58 * sstep((p - 0.12) / 0.43)
          : 0.24 + 0.08 * sstep((p - 0.55) / 0.45);
      f.swing = true; f.walk = sw.why === 'walk';
      // the swing leg's joint drives would hold it in the old pose: soften
      // thigh/shin, but NOT the foot: softening the ankle to 0.25 is what
      // let the solver flip the swing foot toe-down ~65 deg (centre 20 cm
      // up, landing on its toe). The ankle drive owns the roll above.
      for (const id of ['thigh', 'shin']) ctl.motor[id + sw.side] = Math.min(ctl.motor[id + sw.side], 0.25);   // firmer (0.55) measured far worse: lift 15 cm, drag 2.78
      // balance/stagger swing keeps the old soft ankle (a stagger leg
      // folds); only the walk ankle stays driven. Scoping this to walk
      // also restored the stepbudget shove fall (110 N*s puts him down).
      if (sw.why !== 'walk') ctl.motor['foot' + sw.side] = Math.min(ctl.motor['foot' + sw.side], 0.25);
      const real = P('foot' + sw.side);
      // GAIT landing: a walk step plants where it came down by 1.35T at
      // the latest. Waiting 2.2T for a foot centre under 8.5 cm (a pitched
      // heel-strike centre is ~7-9 cm) left the target stationary while
      // the pelvis travelled on, so every cycle ran ~0.65 s against a
      // 0.48 s step cycle and the feet fell further behind each step.
      // Balance steps keep the long wait: they must reach the capture point.
      const landNear = sw.why === 'walk' ? 0.055 : 0.07;
      const landY = sw.why === 'walk' ? 0.105 : 0.085;
      const landT = sw.why === 'walk' ? 1.14 : 2.2;
      if (sw.t >= sw.T && ((Math.hypot(real.x - sw.to.x, real.z - sw.to.z) < landNear && real.y < floor() + landY) || sw.t >= sw.T * landT)) {
        f.lift = 0; f.swing = false; f.walk = false; f.vx = 0; f.vz = 0; f.vy = 0;
        if (sw.why !== 'walk') f.roll = (f.roll || 0) * 0.35;   // walk: heel-strike roll kept, decays to foot-flat below
        // planted where it really came down, not where it was aimed
        f.x = real.x; f.z = real.z;
        if (doll.S && doll.S.plant) doll.S.plant[sw.side] = { x: real.x, z: real.z, yaw: doll.pose.yaw };
        const why = sw.why;
        E.swing = null;
        if (why === 'turn' || why === 'walk') E.feetYaw = doll.pose.yaw;
        // his hips settle over the new base; the AI's wish for where he stands stays
        const mx = (E.feet.L.x + E.feet.R.x) / 2, mz = (E.feet.L.z + E.feet.R.z) / 2;
        const c = Math.cos(doll.pose.yaw), s = Math.sin(doll.pose.yaw);
        const px = mx - 0.05 * s, pz = mz - 0.05 * c;    // feet sit 5 cm forward of the hips
        // POLISH: this used to move the root 70% of the way to his feet in one call, so a
        // long step snapped the whole man up to 0.7 m across the floor. Railed now: the
        // root walks to his new base over the next few frames instead of teleporting.
        // BONELAB: he walks to where the nav target is and his feet catch up under him. A
        // balance step only pulls the root back to the feet when he is NOT walking; while
        // he walks the root leads, and a landing that dragged it back turned every step
        // into a crawl (probe_feet: 0.56 m in 4 s at a 0.7 m/s walk).
        // ...and only once he has actually stopped travelling: pulling the
        // root to the feet mid-shove cancelled the shove (reanchor: 0.03 m)
        if (why === 'balance' && !E.walking && Math.hypot(vel.x, vel.z) < 0.22) doll.setPose(doll.pose.x + (px - doll.pose.x) * 0.7, doll.pose.z + (pz - doll.pose.z) * 0.7, doll.pose.yaw, undefined, true);
        E.lastPose.x = doll.pose.x; E.lastPose.z = doll.pose.z;
        E.stepCool = (E.behaviour === 'grabbed' && why === 'balance') ? 0.04
          : why === 'balance' ? 0.12 - 0.09 * (sw.urgent || 0) : why === 'turn' ? 0.3 : (sw.cool != null ? sw.cool : 0.05);
        say('land', { heavy: +Math.min(1, 0.3 + E.cpErr * 3).toFixed(2) });
      }
    } else if (E.stepCool <= 0) {
      // IDLE GATE (Euphoria rule, Quest: NPCs constantly stepping standing still):
      // a step is only for a capture point OUTSIDE the support polygon, a real
      // commanded walk, or a turn his feet have not caught up with. Standing
      // sway inside the feet = planted feet, no step, no footstep sound.
      let yawErr = doll.pose.yaw - E.feetYaw;
      while (yawErr > Math.PI) yawErr -= Math.PI * 2;
      while (yawErr < -Math.PI) yawErr += Math.PI * 2;
      const comSpd = Math.hypot(vel.x, vel.z);
      const idle = E.poseSpeed < 0.08 && comSpd < 0.22 && E.disturbedT <= 0 && S.hitT <= 0 && S.balance > 0.92;
      // G4: a man with weight still travelling puts a foot down sooner. The threshold drops
      // only while he is really moving (E7: while pushed), never in general, so a standing
      // man's balance is as calm as before.
      const moving = comSpd > 0.12;
      const thr = 0.06 - Math.min(0.035, E.daze * 0.035) - (moving ? 0.028 : 0);
      // commanded walking with balance intact: capture point ahead of the
      // feet IS gait, not a stagger. Balance steps here made long split
      // steps the planted leg could not reach (feet hovering, hips folded).
      // GAIT: err<0.5 used to gate this, but at 1.15 m/s the capture point
      // sits 0.7-0.9 m outside the (lagging) feet the whole walk, so every
      // step after the first was a 'balance' chase. Commanded travel with
      // balance intact and no disturbance IS gait however far the capture
      // point leads; a hit/disturbance/balance loss hands stepping back to
      // the balance stepper at once.
      const gaitWalk = E.poseSpeed > 0.10 && S.balance > 0.9 && E.disturbedT <= 0 && S.hitT <= 0;
      if (gaitWalk) E.walking = true; // plant must not ease toward moving target
      if (err > thr && !(idle && err < 0.09) && !gaitWalk) {
        // during a body-shot retreat a balance step still catches him, but
        // biased away: the fold rebound puts the capture point toward the
        // player, and stepping there is what walks him (and the fall) into him.
        // Early, the bias also plants the first foot back where the travelling
        // pelvis needs support, instead of feet lagging and hips sinking.
        const away = (E.bodyShot && E.bodyShot.hard && E.bodyShot.away) || null;
        startStep(away ? { x: cp.x + away.x * 0.18, z: cp.z + away.z * 0.18 } : cp, 'balance');
      } else if (idle && Math.abs(yawErr) > 0.45) {
        // TURN STEP: his body turned (facePoint/facePlayer) but planted feet did
        // not; twisting them in place dragged 0.79 m in a 1.5 rad turn (probe).
        // Step the trailing foot round to the new facing instead.
        const side = E.lastSwing === 'L' ? 'R' : 'L';
        startStep(defaultFoot(side), 'turn');
      } else if (!E.walking && E.poseSpeed < 0.08 && E.disturbedT <= 0 && S.hitT <= 0 && Math.hypot(vel.x, vel.z) < 0.25 &&
                 Math.hypot((E.feet.L.x+E.feet.R.x)/2 - doll.pose.x, (E.feet.L.z+E.feet.R.z)/2 - doll.pose.z) > 0.14) {
        // RECOVERY STEP: after a balance step he stood split forever (trailing
        // foot 30cm behind pelvis). Bring trailing foot back under him.
        const pel = P('pelvis');
        const dL = Math.hypot(E.feet.L.x - pel.x, E.feet.L.z - pel.z);
        const dR = Math.hypot(E.feet.R.x - pel.x, E.feet.R.z - pel.z);
        const tr = dL > dR ? 'L' : 'R'; startStep(defaultFoot(tr), 'walk', tr);
      } else {
        // the AI moved him (stepping in to punch, backing off): walk there for real
        const mx = (E.feet.L.x + E.feet.R.x) / 2, mz = (E.feet.L.z + E.feet.R.z) / 2;
        const c = Math.cos(doll.pose.yaw), s = Math.sin(doll.pose.yaw);
        // GAIT: feet sit 5 cm FORWARD of the hips (front -Z, defaultFoot
        // lz=-0.05); this was +0.05, a neutral point behind the pelvis, so
        // d read 0.10 at a standstill and targets landed 10 cm short.
        const fx = doll.pose.x - 0.05 * s, fz = doll.pose.z - 0.05 * c;
        const dx = fx - mx, dz = fz - mz;
        const d = Math.hypot(dx, dz);
        // BONELAB: the nav target follows the body (BehaviourBaseNav.SetNavAgentToPhysics),
        // and the walk is judged on how fast the hips are REALLY travelling. The old test
        // wanted 4 cm of root travel per step land, which a slow walk never reaches, so
        // the walk cycle never started and he crept instead of walked.
        const hipSpd = Math.hypot(vel.x, vel.z);
        // IDLE GATE: walking means the ROOT is really being commanded somewhere.
        // The old test (feet midpoint >8 cm from pose) stayed true forever after
        // any landing offset, so standing students stepped in place all day.
        const commanded = E.poseSpeed > 0.10 || (E.walking && E.poseSpeed > 0.04);
        E.walking = commanded && d > 0.055;
        // FIX: a staggering man does not take walk steps. The pose reanchors to
        // his displaced pelvis, so the walk logic read the stagger as travel
        // and spent unbudgeted 'walk' steps chasing his own spot.
        if (E.disturbedT > 0) E.walking = false;
        if (E.walking && d > 0.04) {
          // GAIT target: the foot lands half a step ahead of where the hips
          // WILL BE at touchdown (pose + travel x swing time), so the split
          // at landing is symmetric (+-half step) and the next step starts
          // from a trailing foot, not from feet stranded behind the pelvis.
          // The old target (midpoint + <=0.40 m) landed behind the travelling
          // pelvis, so the feet chased him from behind all walk.
          const sp = Math.max(hipSpd, E.poseSpeed, (ctl.walkTo && ctl.walkTo.speed) || 0);
          const STg0 = doll.stature || 1;
          const g = gaitStep(sp, STg0);
          const ux = dx / d, uz = dz / d;
          // BONEWORKS/BONELAB foot planting: land where the HIPS will be at
          // touchdown, half a step ahead of them, not half a step behind. The
          // target is set at swing start, so it must include the pose travel
          // during swing (sp*T). Without that term every foot landed 0.15 m
          // behind the pelvis: the root ran away, the legs stretched, the
          // pelvis sank 10 cm and the torso tipped to chase the feet.
          // Anchor the target on the REAL pelvis, not the pose root: the root
          // leads the physics body by ~0.12 m, and adding that lag on top of a
          // full step put the target beyond leg reach (the IK clamped it, the
          // stance leg pulled the pelvis into a 20 deg forward fold).
          const STg = doll.stature || 1;
          const pel = P('pelvis');
          const ahead = Math.min(0.68 * STg, sp * g.T + g.stepLen * 0.5 + 0.05 * STg);
          startStep({ x: pel.x + ux * ahead, z: pel.z + uz * ahead }, 'walk');
        }
      }
    }
    // a planted foot rolls flat again: the heel comes down and the sole settles
    for (const s of ['L', 'R']) {
      const f = E.feet[s];
      if (f && !f.swing && f.roll) f.roll *= Math.max(0, 1 - dt * 9);
    }
    // Arm phase follows the actual commanded swing foot, not an independent clock.
    // A stumble or stopped gait therefore cannot leave the arms pumping in place.
    const activeWalkSwing = !!(E.swing && E.swing.why === 'walk' && E.walking &&
      E.disturbedT <= 0 && S.phase === 'stance');
    const walkWant = activeWalkSwing ? 1 : 0;
    E.walkAmt = (E.walkAmt || 0) + (walkWant - (E.walkAmt || 0)) * Math.min(1, dt * 6);
    if (activeWalkSwing) {
      const p = clamp(E.swing.t / Math.max(0.01, E.swing.T), 0, 1);
      E.gaitPhase = (E.swing.side === 'L' ? 0 : Math.PI) + p * Math.PI;
    } else if (E.walkAmt < 0.05) E.gaitPhase = 0;
    ctl.foot.L = E.feet.L; ctl.foot.R = E.feet.R;
    E.lastPose.x = doll.pose.x; E.lastPose.z = doll.pose.z; E.lastPose.yaw = doll.pose.yaw;
  }

  // G4: while he runs out a shove, his trunk tips into the run. ctl has no lean channel,
  // so it is a small forward pitch: a push on the chest toward the way he is travelling,
  // with a little back on the pelvis so the trunk tips and he does not just slide.
  function runLean(dt) {
    if (S.phase !== 'stance' || !E.swing || (E.swing.urgent || 0) <= 0.3) return;
    const sp = Math.hypot(vel.x, vel.z);
    if (sp < 0.2) return;
    const k = 26 * E.swing.urgent;
    const mx = vel.x / sp, mz = vel.z / sp;
    push(bodyOf('chest').rb, mx * k, 0, mz * k, dt);
    push(bodyOf('pelvis').rb, -mx * k * 0.35, 0, -mz * k * 0.35, dt);
  }

  // ------------------------------------------------------------------ hands
  // pull a hand toward a world point through the arm: it is a velocity on a jointed
  // arm, capped at what an arm does, so the joints hold and nothing stretches
  function reach(side, t, gain, maxV) {
    const h = bodyOf('hand' + side).rb, fa = bodyOf('farm' + side).rb;
    const p = h.translation(), v = h.linvel();
    let dx = t.x - p.x, dy = t.y - p.y, dz = t.z - p.z;
    const d = Math.hypot(dx, dy, dz) || 1e-6;
    const sp = Math.min(maxV || 3.2, d * (gain || 9));
    const k = 0.35;
    h.setLinvel({ x: v.x + (dx / d * sp - v.x) * k, y: v.y + (dy / d * sp - v.y) * k, z: v.z + (dz / d * sp - v.z) * k }, true);
    const fv = fa.linvel();
    fa.setLinvel({ x: fv.x + (dx / d * sp * 0.5 - fv.x) * k * 0.5, y: fv.y + (dy / d * sp * 0.5 - fv.y) * k * 0.5,
      z: fv.z + (dz / d * sp * 0.5 - fv.z) * k * 0.5 }, true);
    // the drives would fight the reach; the reaching arm goes soft at the shoulder
    ctl.motor['hand' + side] = Math.min(ctl.motor['hand' + side], 0.3);
    ctl.motor['farm' + side] = Math.min(ctl.motor['farm' + side], 0.3);
    ctl.motor['uarm' + side] = Math.min(ctl.motor['uarm' + side], 0.5);
    return d;
  }
  const armOK = (side) => {
    for (const j of ['sh' + side, 'el' + side]) {
      const s = B.joints[j];
      if (s && s.state !== 'sprain') return false;
    }
    return true;
  };
  // a point on a body in its own frame (for 'hold your ribs', 'touch your nose')
  function onBody(id, lx, ly, lz) {
    const rb = bodyOf(id).rb, p = rb.translation();
    const o = rotV(rb.rotation(), { x: lx, y: ly, z: lz });
    return { x: p.x + o.x, y: p.y + o.y, z: p.z + o.z };
  }

  // ------------------------------------------------------------------ support
  function findWall() {
    // look around at chest height for something solid and fixed: a rail, a wall,
    // the ropes, the hoop pole. Cheap: 8 rays, 4 times a second.
    const c = P('chest');
    let best = null;
    const vx = vel.x, vz = vel.z, vl = Math.hypot(vx, vz);
    for (let i = 0; i < 8; i++) {
      const a = i * Math.PI / 4;
      const dir = { x: Math.cos(a), y: -0.25, z: Math.sin(a) };
      const n = Math.hypot(dir.x, dir.y, dir.z);
      dir.x /= n; dir.y /= n; dir.z /= n;
      let hit = null;
      try {
        const ray = new RAPIER.Ray({ x: c.x, y: c.y, z: c.z }, dir);
        hit = world.castRay(ray, 1.15, true, undefined, undefined, undefined, undefined,
          (col) => { const rb = col.parent(); return !!rb && rb.isFixed(); });
      } catch (e) { hit = null; }
      if (!hit) continue;
      const toi = hit.timeOfImpact !== undefined ? hit.timeOfImpact : hit.toi;
      const pt = { x: c.x + dir.x * toi, y: c.y + dir.y * toi, z: c.z + dir.z * toi };
      if (pt.y < floor() + 0.45) continue;               // the floor is not a rail
      // prefer the side he is falling to
      const along = vl > 0.2 ? (dir.x * vx + dir.z * vz) / vl : 0;
      const score = toi - along * 0.5;
      if (!best || score < best.score) best = { p: pt, score };
    }
    return best ? best.p : null;
  }

  // Rapier keeps a force on a body until resetForces is called, so a force added every
  // step grows without end: that is what lifted him off the floor. Force x dt as an
  // impulse lasts one step only and gives the same push.
  function push(rb, fx, fy, fz, dt) {
    rb.applyImpulse({ x: fx * dt, y: fy * dt, z: fz * dt }, true);
  }

  function supportStep(dt, pl) {
    const unsteady = S.phase === 'stance' && (E.cpErr > 0.06 || E.giveT > 0 || E.stumbleT > 0 && E.daze > 0.25);
    // FAILURE 7: during 'plant' and 'rise' he looks for a rope or a wall to pull on,
    // even with a clear head (the stage machine asks for it in getupStep)
    const getupReach = !!(E.getup && (E.getup.i === 2 || E.getup.i === 3));
    const rising = S.phase === 'recover' && (E.daze > 0.2 || getupReach);
    const sp = E.support;
    if (sp) {
      sp.t += dt;
      const h = P('hand' + sp.hand);
      const anchor = sp.kind === 'player' && pl ? pl.chest : sp.anchor;
      if (!anchor) { E.support = null; return; }
      const dx = anchor.x - h.x, dy = anchor.y - h.y, dz = anchor.z - h.z;
      const d = Math.hypot(dx, dy, dz);
      if (!sp.on) {
        reach(sp.hand, anchor, 10, 3.6);
        if (d < 0.13) { sp.on = true; say('grab', { kind: sp.kind }); }
        else if (sp.t > 1.1) { E.support = null; }
      } else {
        // holding on: the arm takes some of his weight toward the grip
        reach(sp.hand, anchor, 14, 2.5);
        const k = Math.min(260, 700 * Math.max(0, d - 0.04) + 90 * (sp.kind === 'world' ? 1 : 0.6));
        const c = P('chest');
        const cx = anchor.x - c.x, cy = anchor.y - c.y + 0.1, cz = anchor.z - c.z;
        const cl = Math.hypot(cx, cy, cz) || 1;
        push(bodyOf('chest').rb, cx / cl * k * 0.5, Math.max(0, cy / cl) * k + 60, cz / cl * k * 0.5, dt);
        sp.calm = unsteady || rising ? 0 : sp.calm + dt;
        // he lets go when steady, when you pull away, or when the arm gives out
        if (sp.calm > 1.3 || d > 0.45 || sp.t > 7 || !armOK(sp.hand) || S.phase === 'limp') {
          E.support = null;
          say('release', { kind: sp.kind });
        }
      }
      return;
    }
    if (!(unsteady || rising)) return;
    E.rayCool -= dt;
    const c = P('chest');
    // you are the nearest thing: he grabs your clothes
    if (pl && Math.hypot(pl.chest.x - c.x, pl.chest.z - c.z) < 0.9) {
      const left = P('handL'), right = P('handR');
      let side = Math.hypot(left.x - pl.chest.x, left.z - pl.chest.z) < Math.hypot(right.x - pl.chest.x, right.z - pl.chest.z) ? 'L' : 'R';
      if (!armOK(side)) side = side === 'L' ? 'R' : 'L';
      if (armOK(side)) { E.support = { kind: 'player', hand: side, anchor: null, t: 0, calm: 0, on: false }; say('reach', { kind: 'player' }); return; }
    }
    if (E.rayCool <= 0) {
      E.rayCool = 0.25;
      const w = findWall();
      if (w) {
        const left = P('handL'), right = P('handR');
        let side = Math.hypot(left.x - w.x, left.z - w.z) < Math.hypot(right.x - w.x, right.z - w.z) ? 'L' : 'R';
        if (!armOK(side)) side = side === 'L' ? 'R' : 'L';
        if (armOK(side)) { E.support = { kind: 'world', hand: side, anchor: w, t: 0, calm: 0, on: false }; say('reach', { kind: 'world' }); }
      }
    }
  }

  // ------------------------------------------------------------------ the seizure
  // PART 2. The fencing response: one arm extended and the other flexed, held against
  // gravity, with the legs stiff; an impact seizure adds a fast tremor to it. It runs only
  // while body.js says the seizure is on, and it wins over the limp body, because a man in
  // tonic posturing is not loose. It starts instantly (at the KO) and ends in full relax.
  function seizureStep(dt) {
    E.seizureT = Math.max(0, E.seizureT - dt);
    const lm = ctl.limpMotor || (ctl.limpMotor = {});
    for (const id of IDS) lm[id] = 0;
    // rigid: arms and legs are held hard, the trunk and neck too
    for (const s of ['L', 'R']) {
      lm['uarm' + s] = 1.0; lm['farm' + s] = 0.98; lm['hand' + s] = 0.95;
      lm['thigh' + s] = 0.8; lm['shin' + s] = 0.75; lm['foot' + s] = 0.7;
    }
    lm.chest = 0.7; lm.head = 0.6; lm.pelvis = 0.6;
    // asymmetric is correct: one arm extended, the other flexed across the chest
    const ext = E.seizureAsym > 0 ? 'R' : 'L';
    const flex = ext === 'R' ? 'L' : 'R';
    const hp = P('head'), ch = P('chest');
    // the extended arm goes up and in front of the face, where the fencing posture puts it
    if (armOK(ext)) reach(ext, { x: hp.x + (ext === 'R' ? 0.16 : -0.16), y: hp.y + 0.22, z: hp.z - 0.12 }, 9, 3.2);
    // the other arm folds in over the chest, elbow bent
    if (armOK(flex)) reach(flex, { x: ch.x + (flex === 'R' ? 0.12 : -0.12), y: ch.y + 0.08, z: ch.z - 0.10 }, 5, 2.0);
    // the tremor: a fast small shake, 8-12 Hz, on the extended arm and both hands
    const hz = E.seizureKind === 'convulsion' ? 12 : 9;
    const tw = Math.sin(E.t * Math.PI * 2 * hz) * 0.55;
    for (const id of ['handR', 'handL', 'farm' + ext]) {
      const rb = bodyOf(id).rb;
      rb.applyImpulse({ x: tw * 0.35, y: tw * 0.5, z: tw * 0.2 }, true);
    }
    // what doll.js needs to hold the pose itself (it owns the joint drives)
    ctl.seizure = { t: E.seizureT, gain: 1, asym: E.seizureAsym };
    if (E.seizureT <= 0) {
      ctl.seizure = null;
      ctl.limpMotor = null;        // then full bodyRelax for the count
      say('seizureover', { kind: E.seizureKind });
      E.seizureKind = null;
    }
  }
  // body.js rolls the sign once, at the KO, and keeps the record. This takes it over.
  function seizureSync() {
    if (!B.seizure || B.seizure === E.seizureRec) return;
    E.seizureRec = B.seizure;
    if (!(B.seizure.t > 0)) return;
    E.seizureT = B.seizure.t;                       // instant: the same tick as the KO
    E.seizureKind = B.seizure.kind;
    // which arm extends is not fixed by the side of the blow, so it is random
    E.seizureAsym = rand() < 0.5 ? 1 : -1;
    say('seizure', { kind: B.seizure.kind, seconds: B.seizure.t, g: B.seizure.g });
  }

  // ------------------------------------------------------------------ on the ground
  function groundStep(dt, pl) {
    // a man in tonic posturing is not limp: the seizure owns the body while it lasts
    if ((E.seizureT || 0) > 0) { seizureStep(dt); return; }
    const ko = S.downT > 0 || S.dead || B.state === 'ko' || B.dead;
    if (S.phase !== 'limp') { ctl.limpMotor = null; E.crawlT = 0; return; }
    if (ko) { ctl.limpMotor = null; return; }
    const lm = ctl.limpMotor || (ctl.limpMotor = {});
    for (const id of IDS) lm[id] = 0;
    // hurt enough, and you are close: he crawls/drags himself away before getting up
    const hurt = B.pain > 0.55 || worst() > 0.55 || B.blood < 4;
    const c = P('chest');
    const near = pl && Math.hypot(pl.chest.x - c.x, pl.chest.z - c.z) < 3.6;
    const wantCrawl = hurt && near && E.crawlT < 5;
    E.crawlWant = wantCrawl;                 // the arbiter reads this next tick
    // the first moment of a fall: arms out to catch himself, toward where he lands
    if (E.braceT > 0 && !wantCrawl) {
      E.braceT -= dt;
      // FIX post: the hands were aimed at the point he was sliding to, which is under his
      // own chest once he stops, so the arm could not get round it and the hand hovered.
      // He reaches out in front of himself instead, where a falling man puts his hands.
      const q = bodyOf('chest').rb.rotation();
      const fw = rotV(q, { x: 0, y: 0, z: -1 });
      const sp0 = Math.hypot(vel.x, vel.z);
      const lean = sp0 > 0.6 ? 0.3 : 0;
      const ahead = { x: com.x + fw.x * 0.34 + (lean ? vel.x / sp0 * lean : 0), y: floor() + 0.05,
        z: com.z + fw.z * 0.34 + (lean ? vel.z / sp0 * lean : 0) };
      // DOPAMINE head guard: a conscious man going down protects his head. Forward, both
      // hands post. Backward, he tucks his chin and brings his forearms up round his head.
      // Sideways, the arm on the falling side posts and the other one covers his head.
      // His neck stays firm (chin tucked) so the head does not whip into the floor.
      const lf = rotV(q, { x: 1, y: 0, z: 0 });
      const fwd = sp0 > 0.25 ? (vel.x * fw.x + vel.z * fw.z) / sp0 : 0;
      const lat = sp0 > 0.25 ? (vel.x * lf.x + vel.z * lf.z) / sp0 : 0;   // + = falling to his +x side
      const hp = P('head');
      // G5: a backward fall posts BEHIND the hips, where a falling man puts his hand. The
      // post used to be aimed in front only, so a backward fall found no floor and the
      // posting check never saw a hand down.
      const behind = !!E.braceBack || fwd < -0.35;
      const postP = behind
        ? { x: com.x - fw.x * 0.3 - (lean ? vel.x / sp0 * lean : 0), y: floor() + 0.05,
            z: com.z - fw.z * 0.3 - (lean ? vel.z / sp0 * lean : 0) }
        : ahead;
      // G5/G12: after a rib hit the arm on that side holds the ribs through the fall and
      // the roll, instead of covering the head.
      const hurtSide = (HEAD_GUARD && E.ribT > 0) ? E.ribSide : null;
      if (HEAD_GUARD && behind) {   // falling backward: chin tucked, neck and chest firm
        lm.head = Math.max(lm.head || 0, 0.6);
        lm.chest = Math.max(lm.chest || 0, 0.3);
      }
      // FAILURE 8 head guard: exactly ONE arm can cover, and it is never the arm the fall
      // is going toward: that arm has to post, or he lands on his own elbow. The hurt arm
      // stays on the ribs.
      const coverSide = (() => {
        if (!HEAD_GUARD) return null;
        if (hurtSide) return hurtSide === 'L' ? 'R' : 'L';
        // BTN POST: a sitting/butt fall needs BOTH arms to post behind him; no arm is
        // spent on the head cover there (the chin stays tucked below).
        if (Math.abs(lat) > 0.55) return lat < 0 ? 'L' : 'R';     // arm away from the fall
        return null;                                             // forward: both hands post
      })();
      for (const side of ['L', 'R']) {
        if (!armOK(side)) continue;
        // the arm on the hurt side stays on the ribs: no cover, no post
        if (side === hurtSide) {
          lm['uarm' + side] = lm['farm' + side] = lm['hand' + side] = 0.4;
          reach(side, onBody('chest', side === 'L' ? 0.13 : -0.13, -0.06, -0.08), 7, 2.6);
          continue;
        }
        if (side === coverSide) {
          lm['uarm' + side] = lm['farm' + side] = 0.75;
          lm['hand' + side] = 0.6;
          const sx = side === 'L' ? 0.1 : -0.1;
          reach(side, { x: hp.x + lf.x * sx + fw.x * 0.1, y: hp.y + 0.02, z: hp.z + lf.z * sx + fw.z * 0.1 }, 12, 5);
          continue;
        }
        // FIX posting: the wrist was left on the guard pose, so the hand hovered 23 cm
        // above the floor and never caught him. The whole arm goes loose.
        if (behind) {
          // butt/back post: keep the arm motors strong and aim the bones at the floor
          lm['uarm' + side] = lm['farm' + side] = lm['hand' + side] = 0.9;
          (ctl.handTarget || (ctl.handTarget = {}))[side] = backPostPoint(side);
        } else {
          lm['uarm' + side] = lm['farm' + side] = lm['hand' + side] = 0.5;
          if (!E.posted[side]) reach(side, { x: postP.x + (side === 'L' ? 0.12 : -0.12), y: postP.y, z: postP.z }, 10, 5);   // Maya fix 2: was 8, 3.5: the hands never got to the floor before his chest did
        }
      }
      return;
    }
    // FIX crawl range: he was thrown back past 2.4 m, so a hurt man stopped crawling after
    // 0.07 s and stood up. He drags himself away from anyone within a few metres.
    if (wantCrawl) {
      E.crawlT += dt;
      if (E.crawlT === dt) say('crawl', {});
      S.limp = Math.max(S.limp, 0.3);                    // stay down while crawling
      // FIX: he started standing up 1.4 s into the crawl because the get-up timer only saw
      // the short limp. Crawling owns the body until it is done.
      S.riseT = 0;
      let ax = c.x - pl.chest.x, az = c.z - pl.chest.z;
      const al = Math.hypot(ax, az) || 1; ax /= al; az /= al;
      E.crawlPhase += dt * 1.7 * (1 - E.daze * 0.5);   // toned down: drag, don't flop-scoot
      const side = Math.sin(E.crawlPhase) > 0 ? 'L' : 'R';
      for (const id of ['uarm', 'farm', 'hand', 'thigh', 'shin']) { lm[id + 'L'] = 0.26; lm[id + 'R'] = 0.26; }
      if (armOK(side)) {
        const hp = P('hand' + side);
        reach(side, { x: c.x + ax * 0.55, y: floor() + 0.04, z: c.z + az * 0.55 }, 5, 1.9);
        // a planted hand drags the body after it
        if (hp.y < floor() + 0.38) {   // chest is on the floor; a hand at 0.2-0.35 m is planted, 0.16 never fired
          const pull = 560 * (1 - E.daze * 0.4) * Math.max(0.3, 1 - B.fatigue);
          // FIX crawl: the doll's momentum conservation cancels controller writes on
          // the floor; a planted-hand drag is an external motive push, so record it
          // with the impulse bookkeeping or the crawl pull was removed every tick.
          const extPull = (rb, fx, fy, fz) => {
            rb.applyImpulse({ x: fx * dt, y: fy * dt, z: fz * dt }, true);
            const ex = doll.S._extJ || (doll.S._extJ = { x: 0, y: 0, z: 0 });
            ex.x += fx * dt; ex.y += fy * dt; ex.z += fz * dt;
          };
          extPull(bodyOf('chest').rb, ax * pull, 25, az * pull);
          extPull(bodyOf('pelvis').rb, ax * pull * 0.8, 0, az * pull * 0.8);
        }
      }
      return;
    }
    // down and hurting, not crawling: he curls and holds what hurts. Writhe is a
    // slow, small rock now - the old 0.18+-0.12 motor at 1.7 rad/s flopped like a fish.
    for (const id of ['uarmL', 'uarmR', 'farmL', 'farmR', 'handL', 'handR', 'thighL', 'thighR']) lm[id] = 0.075 + 0.035 * Math.sin(E.t * 0.85 + id.length);
    holdHurt(dt, true);
  }

  // ------------------------------------------------------------------ what hurts
  function worst() {
    let w = 0;
    for (const i of B.injuries) w = Math.max(w, i.sev);
    for (const j in B.joints) w = Math.max(w, B.joints[j].sev * (B.joints[j].state === 'sprain' ? 0.5 : 1));
    return w;
  }

  // the hand goes to what hurts: ribs, gut, neck, a broken arm cradled by the good one
  function holdTarget() {
    let best = null;
    for (const i of B.injuries) {
      if (i.sev < 0.3 || (best && best.sev >= i.sev)) continue;
      if (i.area === 'ribsL') best = { sev: i.sev, side: 'L', id: 'chest', l: [0.13, -0.06, -0.08] };
      else if (i.area === 'ribsR') best = { sev: i.sev, side: 'R', id: 'chest', l: [-0.13, -0.06, -0.08] };
      else if (i.area === 'gut' || i.kind === 'internal' && i.area !== 'head') best = { sev: i.sev, side: 'both', id: 'pelvis', l: [0, 0.1, -0.12] };
      else if (i.area === 'neck') best = { sev: i.sev, side: 'R', id: 'head', l: [0, -0.12, -0.05] };
    }
    for (const j in B.joints) {
      const st = B.joints[j];
      if (st.state === 'sprain' && st.sev < 0.4) continue;
      if (best && best.sev >= st.sev) continue;
      const s = j.slice(-1), o = s === 'L' ? 'R' : 'L';
      if (/^(sh|el|wr)/.test(j)) best = { sev: st.sev, side: o, id: JOINT_CHILD[j], l: [0, 0, -0.05] };   // cradle it
      else best = { sev: st.sev, side: s, id: JOINT_CHILD[j], l: [0, 0.08, -0.06] };                    // grab the knee
    }
    return best;
  }

  function holdHurt(dt, down) {
    const t = holdTarget();
    if (!t) return false;
    for (const side of t.side === 'both' ? ['L', 'R'] : [t.side]) {
      if (!armOK(side)) continue;
      const p = onBody(t.id, t.l[0] + (t.side === 'both' ? (side === 'L' ? 0.07 : -0.07) : 0), t.l[1], t.l[2]);
      reach(side, p, down ? 5 : 7, 2.2);
      if (down && ctl.limpMotor) { ctl.limpMotor['uarm' + side] = 0.4; ctl.limpMotor['farm' + side] = 0.4; }
    }
    return true;
  }

  // Hit yield: every location uses the same gradual response. A blow raises the
  // guard and sinks the stance only as far as its force, angle and his current
  // body state ask. There is no fixed knee/drop outcome and no fixed fall side:
  // balance and the real impulse decide whether he catches himself or goes over.
  function bodyShotHands(side) {
    for (const s of ['L', 'R']) {
      if (!armOK(s)) continue;
      const hurt = s === side;
      reach(s, onBody('chest', s === 'L' ? 0.16 : -0.16, hurt ? 0.04 : 0.18, -0.29), 9, 3.2);
    }
    ctl.guard = 1;
  }
  // A retreat step lands behind the COM in the away direction (the folded
  // trunk needs support back there), but not endlessly: repeated fixed
  // midpoint+0.36 steps outran the body, left both feet 0.45-0.74 m behind
  // the COM, and he then toppled FORWARD into the player when the legs
  // weakened (kneel). Cap the landing at COM+0.34 along away; returns false
  // when the feet are already well behind him, so the retreating spot brings
  // the body over its feet instead of stepping further back.
  function retreatStep(from, away, reach) {
    const midAlong = (from.x - com.x) * away.x + (from.z - com.z) * away.z;
    if (midAlong > 0.20) return false;
    let tx = from.x + away.x * reach, tz = from.z + away.z * reach;
    const along = (tx - com.x) * away.x + (tz - com.z) * away.z;
    if (along > 0.26) { tx -= away.x * (along - 0.26); tz -= away.z * (along - 0.26); }
    startStep({ x: tx, z: tz }, 'hurt');
    return true;
  }
  function bodyShotStep(dt, pl) {
    if (E.ribT > 0) E.ribT = Math.max(0, E.ribT - dt);
    // a grip owns him: the yield pauses (no pose/step/push fighting the hold)
    if (S.grabbed || S.held) { ctl.kneel = 0; return; }
    const bs = E.bodyShot;
    if (!bs) return;
    if (S.phase !== 'stance' || B.state === 'ko' || B.dead) {
      E.bodyShot = null; ctl.kneel = 0; return;
    }
    bs.age += dt;
    const load = Math.max(0, bs.load || 0);
    const amt = sstep((bs.age - 0.35) / 1.0) * clamp(load / 0.55, 0, 1.25);
    const side = bs.side;
    E.wantsDistance = true;
    // legs yield only as far as the load and their current strength allow
    const legStrength = clamp(Math.min(E.legL == null ? 1 : E.legL, E.legR == null ? 1 : E.legR) *
      (E.feetSupport == null ? 1 : E.feetSupport), 0.1, 1);
    const sink = clamp((load - 0.18) * 0.40 / Math.max(0.35, legStrength), 0, 0.55) *
      sstep((bs.age - 0.55) / 0.9);
    ctl.kneel = Math.max(ctl.kneel || 0, sink);
    ctl.stance = Math.max(Math.min(ctl.stance, 1 - 0.14 * amt), 0.76 - 0.14 * amt);
    for (const id of ['thigh', 'shin', 'foot']) {
      ctl.motor[id + 'L'] = Math.min(ctl.motor[id + 'L'], 1 - 0.18 * amt);
      ctl.motor[id + 'R'] = Math.min(ctl.motor[id + 'R'], 1 - 0.18 * amt);
    }
    S.toneDip = Math.max(S.toneDip, 0.10 + 0.22 * amt);
    const foldScale = clamp(1.25 - load * 1.4, 0.35, 1);
    S.foldT = Math.max(S.foldT || 0, (0.20 + 0.24 * amt) * clamp(load / 0.35, 0, 1) * foldScale);
    bodyShotHands(side);
    // follow-through along the real impact direction, scaled by load
    if (bs.age > 0.18) {
      const k = (0.3 + 0.7 * amt) * clamp(load, 0, 1.2);
      push(bodyOf('chest').rb, bs.away.x * 70 * k, 0, bs.away.z * 70 * k, dt);
      // leg drive under the pelvis while it is still high: the follow-through
      // carries the hips away and keeps them from sinking before the feet move
      const py = P('pelvis').y, pvy = bodyOf('pelvis').rb.linvel().y;
      const up = Math.min(520, Math.max(0, (0.86 - py) * 1100) + Math.max(0, -pvy) * 130) *
        (1 - 0.45 * amt) * clamp(load / 0.35, 0, 1) * clamp(1 - load / 0.65, 0, 1);
      push(bodyOf('pelvis').rb, bs.away.x * 30 * k, up, bs.away.z * 30 * k, dt);
    }
    const hunkerFor = 1.55 + 0.4 * Math.min(load, 0.35) - 0.35 * clamp((load - 0.35) / 0.3, 0, 1);
    // step back along the actual impact direction while the load is live; the
    // capture stepper still owns the foot placement, this only asks for ground
    if (bs.age > 0.18 && bs.age < hunkerFor) {
      const sp = 0.62 * clamp(load / 0.35, 0, 1) * (0.35 + 0.65 * amt);
      doll.setPose(doll.pose.x + bs.away.x * sp * dt,
        doll.pose.z + bs.away.z * sp * dt, doll.pose.yaw, undefined, true);
      bs.stepT -= dt;
      if (bs.stepT <= 0 && !E.swing && E.feet.L && E.feet.R) {
        const mx = (E.feet.L.x + E.feet.R.x) / 2, mz = (E.feet.L.z + E.feet.R.z) / 2;
        bs.stepT = retreatStep({ x: mx, z: mz }, bs.away, 0.36) ? 0.55 : 0.18;
      }
    }
    if (bs.age < hunkerFor) return;
    E.bodyShot = null;
    ctl.kneel = 0;
    say(load > 0.3 ? 'hunker-recover' : 'recover', { side, load: +load.toFixed(2) });
  }

  // standing arm behaviours: check his face for blood, hold a hurt spot
  function armStep(dt, busy) {
    // the arbiter decides who has the arms: a falling, held, knocked-out or crawling man
    // is not going to check his nose. Standing (fight) and staggering keep them.
    if (E.behaviour !== 'fight' && E.behaviour !== 'stagger') { E.act = null; E.actCool = Math.max(E.actCool, 0.5); return; }
    E.actCool -= dt;
    if (S.phase !== 'stance' || busy || (E.support && E.support.hand)) { E.act = null; return; }
    if (doll.R && doll.R.kind !== 'none') return;          // a reaction owns the arms
    if (!E.act && E.actCool <= 0) {
      const bleeding = B.sites.length > 0 || B.injuries.some((i) => i.kind === 'nose');
      const hurt = worst();
      if (bleeding && rand() < 0.5) {
        const side = armOK('R') ? 'R' : 'L';
        E.act = { kind: 'check', t: 0, T: 1.9, side };
        say('checkface', {});
      } else if (hurt > 0.35) {
        E.act = { kind: 'hold', t: 0, T: 1.5 + hurt * 2.5 };
        say('hold', { sev: +hurt.toFixed(2) });
      }
      E.actCool = E.act ? 3 + rand() * 4 : 1.5;
    }
    const a = E.act;
    if (!a) return;
    a.t += dt;
    if (a.t > a.T) { E.act = null; return; }
    if (a.kind === 'hold') { holdHurt(dt, false); return; }
    // check: fingers to the nose/mouth, then the hand comes away in front of his eyes
    if (a.t < 0.8) reach(a.side, onBody('head', 0, -0.05, -0.13), 8, 2.6);
    else reach(a.side, onBody('head', a.side === 'L' ? 0.05 : -0.05, -0.12, -0.32), 6, 1.8);
  }

  // HANDOFF E: grabbed / carried behaviour. The free hand reaches for your grip or
  // forearm, the torso curls toward it, and he keeps struggling (voice/events).
  function grabbedStep(dt, pl) {
    if (!(E.behaviour === 'grabbed' || E.behaviour === 'held')) return;
    E.grabT = (E.grabT || 0) + dt;
    const target = pl && pl.gripPoint ? pl.gripPoint : (pl && pl.chest);
    if (target) {
      const side = (Math.floor(E.grabT * 1.7) % 2) ? 'L' : 'R';
      if (armOK(side) && !(E.support && E.support.hand === side)) reach(side, target, 10, 3.6);
      // torso curls toward the grab point; held bodies keep responsive chest/head
      const c = P('chest');
      const dx = target.x - c.x, dy = target.y - c.y, dz = target.z - c.z;
      const dl = Math.hypot(dx, dz) || 1;
      const k = (E.behaviour === 'held' ? 14 : 26) * (0.5 + 0.5 * (1 - (S.balance == null ? 1 : S.balance)));
      push(bodyOf('chest').rb, dx / dl * k, Math.max(0, Math.min(1, dy)) * k * 0.6, dz / dl * k, dt);
    }
    // legs trail/bend while carried: soften extensor tone
    if (E.behaviour === 'held') {
      ctl.motor.thighL = Math.min(ctl.motor.thighL, 0.55);
      ctl.motor.thighR = Math.min(ctl.motor.thighR, 0.55);
      ctl.motor.shinL = Math.min(ctl.motor.shinL, 0.55);
      ctl.motor.shinR = Math.min(ctl.motor.shinR, 0.55);
    }
    E.grabVoiceT = (E.grabVoiceT == null ? 0.9 : E.grabVoiceT) - dt;
    if (E.grabVoiceT <= 0) {
      E.grabVoiceT = 1.5 + rand() * 1.3;
      say('grabbed', { effort: +(1 - B.fatigue).toFixed(2), lifted: !!S.lifted });
    }
  }

  // HANDOFF F: staggering = arm counterbalance out/up laterally, chest leaning toward
  // the capture point, pelvis slightly opposite, softer knees via ctl.stance.
  function staggerStep(dt, pl) {
    if (E.behaviour !== 'stagger' || S.phase !== 'stance' || S.held || S.lifted || S.grabbed) return;
    const cp = capture();
    let dx = cp.x - com.x, dz = cp.z - com.z;
    let dl = Math.hypot(dx, dz);
    if (dl < 0.02) { dx = vel.x; dz = vel.z; dl = Math.hypot(dx, dz); }
    if (dl < 0.02) return;
    dx /= dl; dz /= dl;
    const lx = -dz, lz = dx;
    const c = P('chest');
    for (const side of ['L', 'R']) {
      if (!armOK(side)) continue;
      const sgn = side === 'L' ? 1 : -1;
      const tgt = { x: c.x + lx * sgn * 0.48 - dx * 0.10, y: c.y + 0.28, z: c.z + lz * sgn * 0.48 - dz * 0.10 };
      reach(side, tgt, 10, 3.6);
    }
    const k = Math.min(46, 70 * Math.max(0.2, E.cpErr * 2 + 0.3)) * Math.max(0.25, 1 - E.daze * 0.5);
    push(bodyOf('chest').rb, dx * k, 0, dz * k, dt);
    push(bodyOf('pelvis').rb, -dx * k * 0.25, 0, -dz * k * 0.25, dt);
    E.staggerT = (E.staggerT || 0) + dt;
    if (E.staggerT > 0.5) { E.staggerT = 0; say('stagger-lean', { cpErr: +E.cpErr.toFixed(2) }); }
  }

  // you have hold of him: he grabs your wrist and fights it
  function struggleStep(dt, pl) {
    if (!pl || !pl.grip || S.phase === 'limp' || B.state === 'ko') { E.struggleT = 0; return false; }
    E.struggleT += dt;
    const hp = pl.hands[pl.gripHand];
    if (!hp) return false;
    const side = (Math.floor(E.struggleT * 1.6) % 2) ? 'L' : 'R';
    if (armOK(side) && !(E.support && E.support.hand === side)) {
      // his hand on your wrist, yanking at it
      const jig = 0.06 * Math.sin(E.struggleT * 9);
      reach(side, { x: hp.x + jig, y: hp.y + jig, z: hp.z }, 9, 3.4);
    }
    // and he leans his weight away from you
    const c = P('chest');
    let ax = c.x - pl.chest.x, az = c.z - pl.chest.z;
    const al = Math.hypot(ax, az) || 1;
    const pulse = 70 * (0.5 + 0.5 * Math.sin(E.struggleT * 5)) * (1 - B.fatigue * 0.6) * (1 - E.daze * 0.5);
    push(bodyOf('pelvis').rb, ax / al * pulse, 0, az / al * pulse, dt);
    if (Math.floor(E.struggleT * 1.6) !== Math.floor((E.struggleT - dt) * 1.6)) say('struggle', { effort: +(1 - B.fatigue).toFixed(2) });
    return true;
  }

  // ------------------------------------------------------------------ the get-up
  // FAILURE 7: a get-up is a sequence of stages, each one driven by muscle until the
  // physics reaches the next. doll.js owns the phase and the pose drives; this side only
  // senses how he is lying, advances a stage when he really got there, and sags him back
  // one stage when he fails it instead of teleporting him.
  const GETUP_STAGES = [
    { id: 'roll', T: 0.8 },        // off his back onto his side
    { id: 'all4', T: 1.2 },        // hands and knees
    { id: 'plant', T: 1.0 },       // one foot flat, knee up
    { id: 'rise', T: 1.4 }         // push up through hip and knee
  ];
  function senseLying() {
    const fy = floor();
    const q = bodyOf('chest').rb.rotation();
    const up = rotV(q, { x: 0, y: 1, z: 0 });
    const side = rotV(q, { x: 0, y: 0, z: 1 });
    const pel = P('pelvis'), head = P('head');
    const handsDown = ['L', 'R'].filter((s) => P('hand' + s).y - fy < 0.16).length;   // hand centre planted ~0.06-0.14
    const footFlat = ['L', 'R'].some((s) => rotV(bodyOf('foot' + s).rb.rotation(), { x: 0, y: 1, z: 0 }).y > 0.7);
    // a knee is down when a shin centre is on/near the floor (kneeling shin
    // lies flat, centre ~0.08-0.20 m; a standing shin centre is ~0.28 m)
    const kneeDown = ['L', 'R'].some((s) => P('shin' + s).y - fy < 0.22 * (doll.stature || 1));
    return {
      chestDown: up.y < 0.35,
      upY: up.y,
      onSide: Math.abs(up.y) < 0.6 && Math.abs(side.y) < 0.6,
      handsDown, footFlat, kneeDown,
      pelvisY: pel.y - fy, chestY: P('chest').y - fy, headUp: head.y - fy, tilt: S.tilt
    };
  }
  function stageOK(stage, s, g) {
    // stages pass on real support (hand planted, knee down), never on trunk
    // height alone: an upright trunk with hands in the air is not all4/plant
    if (stage.id === 'roll') return s.onSide || s.chestDown || (s.handsDown >= 1 && s.kneeDown);
    if (stage.id === 'all4') return s.pelvisY > 0.38 * doll.stature && s.handsDown >= 1 && s.kneeDown;
    if (stage.id === 'plant') {
      if (s.footFlat && s.pelvisY > 0.50 * doll.stature &&
        (s.handsDown >= 1 || (g && g.handsSeen && s.pelvisY > 0.68 * doll.stature) ||
         // deadlock break: half-kneel equilibrium (pelvis ~0.59, folded trunk)
         // can leave the plant hand hovering 18-26 cm forever, so the stage
         // looped until the 8 s reset. A flat foot + knee down IS real
         // support; after one failed attempt that posture advances to rise,
         // whose leg drive is what actually lifts him out of the crouch.
         (g && g.fails > 0 && s.kneeDown))) return true;
      // FIX plant loop: after a real hand plant, a flat foot, a knee down and an
      // upright trunk with the head already at standing height mean he is in the
      // half-kneel ready to rise; his hips can sit near 0.44 ST until rise stage
      // lifts them. Without this he waited 1.5 s per stage and hit the blend.
      return !!(g && g.handsSeen && s.footFlat && s.kneeDown && s.upY > 0.75 &&
        s.headUp > 1.02 * doll.stature);
    }
    return s.headUp > 1.4 * doll.stature && s.tilt < 0.35;
  }
  function getupStep(dt) {
    if (S.phase !== 'recover') {
      // he made it up or went down again: drop the stage (doll.js owns the switch)
      if (E.getup) { E.getup = null; E.getupStage = null; }
      return;
    }
    if (!E.getup) {
      // reanchor the defended pose to where he actually fell: root/foot
      // targets at the old spot dragged his feet under the floor toward it
      // while his hips climbed metres away (get-up leg spaz/twist)
      const pel0 = P('pelvis'), hd0 = P('head');
      // get-up facing: along pelvis -> head (same rule as doll.js limp -> recover), so
      // the trailing feet stay behind the hips and the legs never fold over his head.
      const hx0 = hd0.x - pel0.x, hz0 = hd0.z - pel0.z, hl0 = Math.hypot(hx0, hz0);
      const yaw0 = hl0 > 0.25 * (doll.stature || 1) ? Math.atan2(-hx0, -hz0) : doll.pose.yaw;
      doll.setPose(pel0.x, pel0.z, yaw0);
      const s0 = senseLying();
      // FIX get-up stage from his actual pose: a knockdown often leaves him in
      // an upright crouch (trunk upY ~1, pelvis 0.2 m), not lying on his back.
      // Starting him at 'roll' there could never pass, so he starts at 'all4'
      // and puts his hands/knee down like a man does; only a crouch already
      // at plant height (pelvis > 0.58) skips to 'plant', nearly standing =
      // 'rise', face down = past 'roll' at 'all4'.
      const ST0 = doll.stature || 1;
      const i = (s0.headUp > 1.25 * ST0 && s0.pelvisY > 0.7 * ST0) ? 3
        : s0.upY > 0.55 ? (s0.pelvisY > 0.58 * ST0 ? 2 : 1)
        : s0.chestDown ? 1 : 0;
      E.getup = { i, t: 0, fails: 0, handsSeen: s0.handsDown >= 1, kneeSeen: !!s0.kneeDown };
      say('getupstage', { stage: GETUP_STAGES[i].id, i });
    }
    const g = E.getup, stage = GETUP_STAGES[g.i];
    if (!stage) { E.getup = null; return; }
    g.t += dt;
    // near a rope or a wall, the free hand reaches it during 'plant' and 'rise'
    if ((stage.id === 'plant' || stage.id === 'rise') && !E.support) E.rayCool = 0;
    const s = senseLying();
    if (s.handsDown >= 1) g.handsSeen = true;
    if (s.kneeDown) g.kneeSeen = true;
    // Anti-loop shortcuts, gated on real support: they exist for a man who
    // DID plant a hand/knee in this get-up and then came upright (folded
    // over a desk, crouch after all4), where re-asking for hands-down would
    // loop forever. Without handsSeen they must not fire: trunk height
    // alone skipping all4/plant is the no-hands levitate (and a standing
    // man seeded into all4 must fail/sag, not pass through it).
    if (g.handsSeen && g.i < 3 && g.fails > 0 && s.headUp > 1.05 * doll.stature && s.pelvisY > 0.65 * doll.stature &&
        !(s.headUp > 1.4 * doll.stature && s.pelvisY > 0.78 * doll.stature)) {
      g.i = 3; g.t = 0;
    }
    if (g.handsSeen && g.i === 1 && ((s.headUp > 0.95 * doll.stature && s.upY > 0.55) ||
        // kneeling upright after the hands did touch down: he is past all4 even if
        // his hips have not reached 0.38 ST and the hands now hover above 0.16 m
        (s.kneeDown && s.upY > 0.70 && s.headUp > 0.80 * doll.stature))) { g.i = 2; g.t = 0; }
    if (g.handsSeen && g.i === 2 && g.fails > 0 && s.headUp > 1.10 * doll.stature && s.upY > 0.70) { g.i = 3; g.t = 0; }
    E.getupStage = { id: GETUP_STAGES[g.i].id, i: g.i, t: +g.t.toFixed(2), fails: g.fails, s };
    // HANDS DO THE GET-UP (combat.js getupHands): roll = top hand plants in front
    // of the chest and presses him onto his side/hip; all4 = both hands under the
    // shoulders; plant = one hand stays down, other on the raised knee; rise =
    // hand pushes off thigh/floor as the front leg drives. A planted hand takes
    // real load: chest/pelvis get pushed up through it, so the pelvis servo is
    // help, not the whole lift - he visibly pushes himself up with his arms.
    {
      if (g.rollSide == null) {
        const q0 = bodyOf('chest').rb.rotation();
        const left0 = rotV(q0, { x: 1, y: 0, z: 0 });
        g.rollSide = left0.y < 0 ? 1 : -1;    // roll toward the side already lower
      }
      const plan = getupHands(GETUP_STAGES[g.i].id, g.rollSide);
      if (plan) {
        const c = P('chest'), q = bodyOf('chest').rb.rotation();
        let fw = rotV(q, { x: 0, y: 0, z: -1 });
        const fl = Math.hypot(fw.x, fw.z);
        if (fl < 0.2) { const yaw = doll.pose.yaw; fw = { x: -Math.sin(yaw), y: 0, z: -Math.cos(yaw) }; }
        else { fw = { x: fw.x / fl, y: 0, z: fw.z / fl }; }
        const left = { x: -fw.z, z: fw.x };   // his left in world (front -Z, left +X)
        const ST = doll.stature || 1;
        let planted = 0;
        for (const side of ['L', 'R']) {
          if (!armOK(side)) continue;
          const h = plan[side];
          const target = {
            x: c.x + fw.x * h.fwd * ST + left.x * h.lat * ST,
            y: floor() + h.up * ST,
            z: c.z + fw.z * h.fwd * ST + left.z * h.lat * ST
          };
          reach(side, target, 10 + 12 * h.load, 3.4);
          const hp = P('hand' + side);
          if (hp.y < floor() + 0.16 * ST && h.load > 0.3) {
            planted++;
            // push through the planted hand: up and slightly back over the hips
            const F = 340 * h.load * (0.5 + 0.5 * E.virt.strength) * (1 - 0.45 * E.downSev);
            push(bodyOf('chest').rb, -fw.x * F * 0.25, F, -fw.z * F * 0.25, dt);
            push(bodyOf('pelvis').rb, 0, F * 0.45, 0, dt);
          }
        }
        E.getupStage.handsPlanted = planted;
        E.getupStage.rollSide = g.rollSide;
      }
    }
    // damage pulls him back down while he tries to rise (not a set
    // animation): gravity-feel load on pelvis/chest + lateral wobble he
    // must step/brace against, scaled by severity, plant/rise only
    if (E.downSev > 0.3 && (stage.id === 'plant' || stage.id === 'rise')) {
      const sev = E.downSev;
      push(bodyOf('pelvis').rb, 0, -150 * sev, 0, dt);
      const wob = 95 * sev * Math.sin(E.t * 2.17) * Math.sin(E.t * 0.83 + 1.7);
      const pp2 = P('pelvis');
      const fw2 = { x: -Math.sin(doll.pose.yaw), z: -Math.cos(doll.pose.yaw) };
      push(bodyOf('chest').rb, -fw2.z * wob, -60 * sev, fw2.x * wob, dt);
    }
    if (stageOK(GETUP_STAGES[g.i], s, g)) {
      g.i++; g.t = 0;
      if (g.i >= GETUP_STAGES.length) { say('getupdone', { fails: g.fails }); E.getup = null; E.getupStage = null; return; }
      say('getupstage', { stage: GETUP_STAGES[g.i].id, i: g.i });
      return;
    }
    if (g.t > GETUP_STAGES[g.i].T * getupScale * (1 + (1 - E.virt.health) + E.downSev)) {
      g.fails++;
      // FIX get-up sag trap: sagging one stage lowers the pelvis target and
      // leg drive (plant 0.70 m/0.8 -> all4 0.55/0.55 -> roll 0.34/0.35), so
      // an upright crouch that merely needed more time regressed stage by
      // stage and looped. While his trunk is upright AND he already planted
      // a hand in this get-up he has not gone back to lying: the sag floors
      // at 'plant'. No hand planted yet = he really sags back a stage.
      const sagFloor = (s.upY > 0.55 && g.handsSeen) ? 2 : 0;
      g.i = Math.min(g.i, Math.max(g.i - 1, sagFloor));
      g.t = 0;
      E.riseFails = Math.min(4, E.riseFails + 1);
      say('getupfail', { stage: GETUP_STAGES[g.i].id, fails: g.fails });
    }
  }

  function riseStep(dt) {
    if (S.phase !== 'recover') { E.failT = Math.max(0, E.failT - dt); return; }
    // a man whose brain is scrambled tries to stand and his legs fold under him
    if (E.failT <= 0 && S.riseT > 0.7 && S.riseT < 0.75 && E.riseFails < 2 &&
        (E.downSev > 0.55 || rand() < E.daze * 0.8)) {
      E.failT = 0.5;
      E.riseFails++;
      say('failrise', { n: E.riseFails });
    }
    E.failT = Math.max(0, E.failT - dt);
  }

  // ------------------------------------------------------------------ the arbiter
  // FAILURE 10 / Euphoria rule B: exactly one body behaviour runs each tick, picked in
  // one place in priority order instead of five scattered checks of S.phase. Every change
  // is an event, so the HUD and the sound layer can show why he did something.
  // HANDOFF E/F: held is only a real carried/lifted man (S.lifted via S.held), grabbed is
  // any standing man in the player's grip, stagger is an explicit balance-loss state.
  const BEHAVIOURS = ['dead', 'seizure', 'ko', 'held', 'falling', 'grabbed', 'yanked', 'stagger',
    'groundHurt', 'getup', 'fight'];
  function pickBehaviour() {
    if (B.dead || S.dead) return 'dead';
    if ((E.seizureT || 0) > 0) return 'seizure';
    if (S.downT > 0 || B.state === 'ko') return 'ko';
    if (S.held || S.lifted) return 'held';
    if (S.phase === 'falling') return 'falling';
    if (S.grabbed) return 'grabbed';
    if (S.yanked) return 'yanked';
    if (S.phase === 'stance' && !S.lifted && !S.grabbed &&
        (S.hitT > 0 || S.balance < 0.9 || (!!E.swing && E.swing.why === 'balance') ||
         (!E.walking && E.cpErr > 0.05))) return 'stagger';
    if (S.phase === 'limp' && E.crawlWant) return 'groundHurt';
    if (S.phase === 'limp' || S.phase === 'recover') return 'getup';
    return 'fight';
  }
  function setBehaviour() {
    const b = pickBehaviour();
    if (b !== E.behaviour) {
      say('behaviour', { from: E.behaviour, to: b });
      E.behaviour = b;
    }
    return b;
  }

  // ------------------------------------------------------------------ public
  function step(dt) {
    E.t += dt;
    ctl.handTarget = null;   // BTN POST: set again below while a hand must post on the floor
    sense();
    updateDaze(dt);
    seizureSync();
    muscles(dt);
    // HANDOFF F: detect the hold being released while he is still standing.
    if (S.grabbed) E.wasGrabbed = true;
    else if (E.wasGrabbed) {
      E.wasGrabbed = false;
      if (S.phase === 'stance') { E.recoverSteps = 3; E.staggerSteps = 0; }
    }
    const pl = opts.player ? opts.player() : null;
    if (pl) {
      if (pl.feetSupport != null) E.feetSupport = pl.feetSupport;
      if (pl.give != null) E.give = pl.give;
    }
    const busy = opts.busy ? opts.busy() : false;
    setBehaviour();

    // phase changes: a fall starts a brace; standing up starts the stumble
    if (S.phase === 'limp' && E.lastPhase !== 'limp') {
      // FIX post window: 0.55 s was not enough for the hands to find the floor, so they
      // were still 20 cm up when it ended and no post was ever recorded. He keeps reaching
      // for the floor until he is down.
      E.braceT = (S.downT > 0 || B.state === 'ko') ? 0 : 1.6;
      E.downSev = downSeverity();
      if (!E.downExtended && E.downSev > 0.6 && S.downT > 0) {
        S.downT += (E.downSev - 0.6) * 7.5;   // hard slam/trauma: stay down a while
        E.downExtended = true;
        say('staydown', { sev: +E.downSev.toFixed(2), extra: +((E.downSev - 0.6) * 7.5).toFixed(2) });
      }
      E.support = null; E.act = null; E.crawlT = 0;
      say('fall', { ko: S.downT > 0, speed: +Math.hypot(vel.x, vel.y, vel.z).toFixed(2) });
      // pass 3: every trip to the floor counts toward brain injury (body.js: the 3rd
      // and later knockdowns add a lasting brain injury, which makes him dizzier)
      if (E.upSinceDown && body.knockdown) {
        body.knockdown();
        E.upSinceDown = false;
        say('knockdown', { n: B.knockdowns });
      }
    }
    if (S.phase === 'stance' && E.lastPhase === 'recover') {
      E.stumbleT = 1.5 + E.daze * 4 + E.downSev * 3;
      E.downExtended = false;
      E.riseFails = 0;
      plantFeet();
      say('up', { daze: +E.daze.toFixed(2) });
      E.upSinceDown = true;
    }
    // BTN POST: remember how a fall started: backward / straight down (butt first) or
    // forward. The later vertical drop of a forward fall must not aim the hands behind him.
    if (S.phase === 'falling' && E.lastPhase !== 'falling') {
      const sy0 = Math.sin(doll.pose.yaw), cy0 = Math.cos(doll.pose.yaw);
      const vf0 = vel.x * -sy0 + vel.z * -cy0, vb0 = vel.x * sy0 + vel.z * cy0;
      E.fallBack = vb0 > 0.15 || vf0 < 0.30 || S.sit > 0.35;
    } else if (S.phase !== 'falling') E.fallBack = null;
    E.lastPhase = S.phase;
    E.stumbleT = Math.max(0, E.stumbleT - dt);

    // stumbling: his legs drift off under him (small sideways pushes he must step for)
    if (S.phase === 'stance' && E.stumbleT > 0 && (E.daze > 0.15 || E.downSev > 0.35)) {
      const k = (55 * E.daze + 80 * E.downSev) * (0.5 + 0.5 * Math.sin(E.t * 1.73) * Math.sin(E.t * 0.79));
      const a = E.t * 0.9;
      push(bodyOf('chest').rb, Math.cos(a) * k, 0, Math.sin(a * 1.3) * k, dt);
    }

    // FAILURE 9: the living stance runs only while the arbiter says 'fight'. In ko, held,
    // falling, getup and dead it is neutral, so a knocked-out man cannot bounce or guard.
    if (style) {
      const pp = P('pelvis');
      const pc = pl && pl.chest ? pl.chest : null;
      const range = pc ? Math.hypot(pc.x - pp.x, pc.z - pp.z) : 1.4;
      E.playerDist = pc ? range : 99;
      const req = style.update(dt, {
        behaviour: E.behaviour, range, player: pc, walking: E.walking,
        // a body-shot hunker/kneel is a retreat this layer owns: the style must
        // not step back in (or throw) when the arbiter flips to 'fight' mid-hunker
        retreat: !!(E.bodyShot || E.kneelT > 0),
        sprawl: (() => { if (opts.sprawlEvent && opts.sprawlEvent()) E.sprawlPending = 1.5;
          E.sprawlPending = Math.max(0, (E.sprawlPending || 0) - dt);
          if (style.state().move === 'sprawl') E.sprawlPending = 0;
          return E.sprawlPending > 0; })(),
        tired: B.fatigue, hurt: Math.min(1, B.pain + B.conc * 0.5),
        strength: E.virt ? E.virt.strength : 1
      });
      if (req) {
        E.styleStrike = req;
        E.styleStrikeT = E.t;
        say('styleStrike', req);
      }
    }

    jointBreaks(dt, pl);
    bodyShotStep(dt, pl);
    disturbances(dt);   // sense the disturbance before the feet spend steps on it
    feetStep(dt);
    runLean(dt);
    riseStep(dt);
    getupStep(dt);
    const struggling = struggleStep(dt, pl);
    grabbedStep(dt, pl);
    staggerStep(dt, pl);
    supportStep(dt, pl);
    groundStep(dt, pl);
    if (!struggling) armStep(dt, busy);
    preBrace();

    // breathing, heavier with pain, fatigue and blood loss: for the sound layer
    E.breathT -= dt;
    if (E.breathT <= 0 && !B.dead && S.downT <= 0) {
      const effort = clamp(B.fatigue * 0.6 + B.pain * 0.5 + (5.2 - B.blood) * 0.3, 0, 1);
      E.breathT = 2.6 - effort * 1.5;
      if (effort > 0.25) say('breath', { effort: +effort.toFixed(2), hurt: B.pain > 0.5 });
    }

    // the AI reads this: hurt enough, he wants distance before he engages again.
    // A live body-shot hunker/kneel counts too (bodyShotStep sets it, this
    // recompute used to overwrite it the same tick).
    E.wantsDistance = !B.dead && (!!E.bodyShot || E.kneelT > 0 ||
      B.pain > 0.62 || worst() > 0.6 || B.blood < 3.9 || E.daze > 0.55);
  }

  // ------------------------------------------------------------------ Maya fix 2: technique breaks
  // A joint breaks from what is done to it, not from a bare punch: forced past its range
  // and held (a lever, a palm pressed on a straight elbow, an elbow snapped over a
  // fulcrum), a shoulder yanked out or cranked in a kimura, or a hand that posts badly
  // when he is thrown or slammed. Only then does the limb go limp or bend the wrong way.
  // FIX bone breaks: every number here was low enough that a hard punch or a fall could
  // snap a joint by accident. A break now needs a real mechanism: you hold the limb and
  // lever it, you yank it, or he comes down hard onto a posted hand.
  // FIX random breaks (Dec 14 headset): there is NO luck break. The old JB.luck was
  // 0.02 PER STEP at 120 Hz, so any joint left strained past 80% of threshold with
  // nobody touching it broke within ~0.4 s on average -- that read as bones breaking
  // for no reason. Unheld strain now never breaks anything; it just decays.
  // Thresholds raised too: an ordinary knockdown posts at ~4.3 m/s chest speed
  // (break_test), so postHard 5.0 was one hard shove from a random wrist break.
  const JB = {
    strain: +(globalThis.process?.env?.JBS ?? 0.11),  // held past range (rad*s) that snaps an elbow or knee
    snap: 0.75,          // rad past range in one moment: snapped over a fulcrum
    shStrain: 0.21,      // a shoulder held past its cone (raised: a light pull dislocated it)
    yank: 6.4,           // m/s the held arm is torn away from the chest (a drag is not a yank)
    snapSpin: 25,        // Maya fix 3: rad/s a held limb is driven backwards into its stop (fulcrum)
    kimura: 3.9,         // Maya fix 3: rad/s the bent arm is cranked round in the socket...
    kimuraTwist: 0.9,    // ...kept up through this much turn (rad, about 63 degrees) in one go
    postWrong: 0.42,     // rad the posting elbow is bent the wrong way when the hand lands
    postHard: 5.6        // m/s he comes down onto a posted hand (a slam, not a fall)
  };
  E.posted = { L: false, R: false };
  function breakJoint(j, state, why, dir) {
    // FIX chain reaction: a shoulder dislocation spins the whole arm, and the next joint
    // down was then blamed for the spin and broke too. A hard yank is meant to pop the
    // shoulder out, not to snap the elbow. One break at a time.
    E.breakCool = 0.45;
    if (j && j[0] === 's') E.breakCool = 0.6;
    const e = {};
    body.hurtJoint(j, state, 0.85, dir || null, e);
    e.snap = true;
    say('break', { joint: j, state, why });
    const c = bodyOf(JOINT_CHILD[j]);
    let d = dir;
    if (!d && c) {
      const v = c.rb.linvel(), sp = Math.hypot(v.x, v.y, v.z);
      d = sp > 0.2 ? { x: v.x / sp, y: v.y / sp, z: v.z / sp } : { x: 0, y: -1, z: 0 };
    }
    onHit(e, JOINT_CHILD[j], d, 30);
  }
  // BTN POST: a character who sits down hard or drops back onto his butt puts both
  // arms behind him and posts his hands on the floor, so the hand is down to catch the
  // weight before his torso lands. The old test only read horizontal speed, so a
  // vertical drop or a fall that stopped sliding aimed the hands in FRONT (between
  // the legs), where the body blocked them.
  function buttFall() {
    if (S.downT > 0 || B.state === 'ko' || B.dead) return false;
    const p = P('pelvis'), c = P('chest');
    const sy = Math.sin(doll.pose.yaw), cy = Math.cos(doll.pose.yaw);
    const vf = vel.x * -sy + vel.z * -cy;        // speed toward his front
    const vb = vel.x * sy + vel.z * cy;          // speed toward his back
    const behind = (c.x - p.x) * sy + (c.z - p.z) * cy;  // chest sits behind his hips
    // a real loss of balance / a real hit: a firm shove he steps out of stays upright
    const losing = S.tilt > 0.45 || (S.balance != null && S.balance < 0.35) || vel.y < -0.6;
    if (S.sit > 0.35 && S.phase !== 'stance') return true;
    if (vb > 0.20 && vf < 0.45 && losing && (E.fallBack !== false || S.phase === 'stance')) return true;
    // chest sits behind his hips while he is going down or sitting (not rising or bouncing,
    // and not a forward fall that has merely rolled back for a moment)
    if (behind > 0.08 && vb > -0.05 && vel.y < 0.30 && E.fallBack !== false) return true;
    // straight drop onto the butt from standing (hips still high), torso upright. A forward
    // fall also ends with the hips dropping fast, but only after the hips are already low;
    // its hands go in FRONT, and E.fallBack records how the fall started.
    if (vel.y < -0.9 && vf < 0.30 && behind > -0.08 && E.fallBack !== false &&
        p.y - floor() > 0.50) return true;
    return false;
  }
  // floor point behind and beside the shoulders, within arm reach
  function backPostPoint(side) {
    const c = P('chest'), p = P('pelvis');
    const sy = Math.sin(doll.pose.yaw), cy = Math.cos(doll.pose.yaw);
    let bx = c.x - p.x, bz = c.z - p.z;
    const bl = Math.hypot(bx, bz);
    if (bl < 0.16 || bl > 1.2) { bx = sy; bz = cy; } else { bx /= bl; bz /= bl; }
    const lx = cy, lz = -sy;                     // his left
    const sgn = side === 'L' ? 1 : -1;
    return { x: c.x + bx * 0.17 + lx * sgn * 0.25, y: floor() + 0.08, z: c.z + bz * 0.17 + lz * sgn * 0.25 };
  }
  // Maya fix 2: he starts to put his hands out while he is still going over, not only once
  // the doll has gone limp (by then his chest was already on the floor)
  function preBrace() {
    if (S.downT > 0 || B.state === 'ko' || B.dead) { E.preBraceT = 0; E.braceBack = false; return; }
    if (S.phase !== 'stance' && S.phase !== 'falling') {
      // keep the rear-post flag through the down phase so groundStep still posts behind
      if (S.phase !== 'limp') { E.preBraceT = 0; E.braceBack = false; }
      return;
    }
    const goingDown = vel.y < -1.0 || (S.tilt > 0.55 && vel.y < -0.35);
    const bf = buttFall();
    // a small backward shove that he can still step out of is not a fall: throwing the
    // arms back for it changed his step (dopamine_test). Wait for a real loss of balance.
    const realFall = S.phase === 'falling' || goingDown || vel.y < -0.6 ||
      (bf && (S.balance == null || S.balance < 0.55));
    // latch: once a backward/butt fall is seen, keep posting BEHIND through the whole
    // fall. At the instant the butt touches, vertical speed drops to zero and the old
    // test flipped to a forward reach mid-fall, so the hands left the floor.
    const back = realFall && (bf || (!!E.braceBack && S.phase === 'falling'));
    if (!goingDown && !(back && (S.phase === 'falling' || vel.y < -0.25))) {
      E.preBraceT = 0;
      if (S.phase !== 'falling') E.braceBack = false;
      return;
    }
    E.preBraceT = (E.preBraceT || 0) + 1;
    E.braceBack = back;
    if (back) {                                  // both hands reach back to the floor
      // doll.js aims the arm bones straight at these points (ctl.handTarget). Do not use
      // reach() here: it softens the arm motors, and the soft drive was too slow to get
      // the hands down before the butt and torso landed.
      ctl.handTarget = {};
      for (const side of ['L', 'R']) {
        if (!armOK(side)) continue;
        ctl.handTarget[side] = backPostPoint(side);
      }
      return;
    }
    const s = Math.hypot(vel.x, vel.z) || 1;
    const fy = floor();
    for (const side of ['L', 'R']) {
      if (!armOK(side)) continue;
      reach(side, { x: com.x + vel.x / s * 0.45 + (side === 'L' ? 0.12 : -0.12), y: fy + 0.05, z: com.z + vel.z / s * 0.45 }, 10, 5);
    }
  }
  const sound = (j) => !B.joints[j] || B.joints[j].state === 'sprain';
  // Maya fix 3: is the joint on the limb you are holding?
  const heldLimb = (j, g) => (j[0] === 'e' || j[0] === 's' ? /^(uarm|farm|hand)/ : /^(thigh|shin|foot)/).test(g) && g.slice(-1) === j.slice(-1);
  function jointBreaks(dt, pl) {
    if (B.dead) return;
    // the slam load is the fastest he was driven down during this fall: by the
    // time the hand finds the floor the chest has already bounced, so reading
    // cvy at post time alone missed every driven slam
    if (S.phase === 'falling' || S.phase === 'limp') E.peakDown = Math.max(E.peakDown || 0, -bodyOf('chest').rb.linvel().y);
    else E.peakDown = 0;
    doll.ctl.gripPart = pl && pl.grip ? pl.grip : null;   // strain builds only on the limb being worked
    const js = doll.jointStrain();
    E.breakCool = Math.max(0, (E.breakCool || 0) - dt);
    // his own get-up drive is not a load on the joint
    // FIX: on the floor his own weight folds a loose joint past its range and the strain
    // loop blamed it for a break. While he is down only posting can break an arm.
    if (S.phase !== 'recover' && S.phase !== 'limp') {
      for (const j in js) {
        if (!sound(j)) continue;
        const s = js[j], sh = j[0] === 's';
        // FIX accidental breaks: an elbow, knee or shoulder only snaps when you are
        // working that limb, with a live load on it right now. His own falls, a punch
        // that whips the arm, the get-up drive and leftover strain from an earlier
        // grab are not a lever, so they cannot break it (no luck path any more).
        const held = !!(pl && pl.grip && heldLimb(j, pl.grip));
        if (!held) continue;
        const liveLoad = s.over > 0.02 || (s.sideSpin || 0) > 0.8;
        // sustained lever strain is not chain-reaction spin: strong strain breaks
        // even inside the post-break cooldown (shoulder popped first under the lever)
        if (liveLoad && s.strain > (sh ? JB.shStrain : JB.strain) && (E.breakCool <= 0 || s.strain > JB.strain * 1.3)) breakJoint(j, sh ? 'dislocated' : 'broken', sh ? 'forced' : 'lever');
        else if (!sh && E.breakCool <= 0 && s.over > JB.snap) breakJoint(j, 'broken', 'fulcrum');
        // Maya fix 3: snapped backwards over a fulcrum while you hold the limb. The hinge
        // stops the angle almost at once, so the load is how fast the limb was driven into
        // that stop. Only a held limb (your hold is the fulcrum), so falls and punches,
        // which can whip an elbow just as fast, never do it.
        else if (!sh && E.breakCool <= 0 && s.jolt > JB.snapSpin) breakJoint(j, 'broken', 'fulcrum');
      }
    }
    // held by you: a yank tears the shoulder out, a fast crank of the bent arm is a kimura
    if (pl && pl.grip && /^(uarm|farm|hand)[LR]$/.test(pl.grip)) {
      const side = pl.grip.slice(-1), j = 'sh' + side;
      if (sound(j)) {
        const ch = bodyOf('chest'), ua = bodyOf('uarm' + side), fa = bodyOf('farm' + side), hd = bodyOf('hand' + side);
        const cp = ch.rb.translation(), hp = hd.rb.translation(), cv = ch.rb.linvel(), hv = hd.rb.linvel();
        let ox = hp.x - cp.x, oy = hp.y - cp.y, oz = hp.z - cp.z;
        const ol = Math.hypot(ox, oy, oz) || 1; ox /= ol; oy /= ol; oz /= ol;
        const away = (hv.x - cv.x) * ox + (hv.y - cv.y) * oy + (hv.z - cv.z) * oz;
        const ax = rotV(ua.rb.rotation(), { x: 0, y: 1, z: 0 }), fx = rotV(fa.rb.rotation(), { x: 0, y: 1, z: 0 });
        const bent = Math.acos(clamp(ax.x * fx.x + ax.y * fx.y + ax.z * fx.z, -1, 1));
        const uw = ua.rb.angvel(), cw = ch.rb.angvel();
        const crank = Math.abs((uw.x - cw.x) * ax.x + (uw.y - cw.y) * ax.y + (uw.z - cw.z) * ax.z);
        if (away > JB.yank && ol > 0.53) breakJoint(j, 'dislocated', 'yank', { x: ox, y: oy, z: oz });
        else {
          // Maya fix 3: a kimura is a fast crank kept up through a real turn of the bent
          // arm, not one fast instant; the turn builds while he is cranked and fades after
          E.kim = E.kim || { L: 0, R: 0 };
          if (bent > 0.7 && crank > JB.kimura) E.kim[side] += crank * dt;
          else E.kim[side] = Math.max(0, E.kim[side] - dt * 2);
          if (E.kim[side] > JB.kimuraTwist) breakJoint(j, 'dislocated', 'kimura');
        }
      }
    }
    // posting: the hand that lands first while he falls takes his weight
    // FIX posting: the hands only counted as down when their centre was 10 cm above the
    // floor, which never happened, and the window closed 0.5 s into the fall. His chest
    // came down first every time, so no post was ever seen. The window now stays open
    // while he is on the floor, and the hand counts when its 6 cm ball touches.
    const onFloor = S.phase === 'limp' && P('chest').y < floor() + 0.7;
    const falling = (S.phase === 'limp' && (E.braceT > 0 || onFloor)) || E.preBraceT > 0;
    if (!falling) { if (S.phase !== 'limp') E.posted.L = E.posted.R = false; return; }
    const fy = floor(), cvy = bodyOf('chest').rb.linvel().y;
    const rear = !!E.braceBack;
    // BTN POST: a rear catch is the designed way to sit down hard. Give it a little more
    // slam load than a forward post before the elbow snaps (a 170 N*s shove lands at
    // 5.7 m/s; the forward slam test is 6+ m/s). A true hard rear slam still breaks.
    const hardLim = rear ? JB.postHard + 1.0 : JB.postHard;
    for (const side of ['L', 'R']) {
      if (E.posted[side] || !armOK(side)) continue;
      // FIX: his own chest stops the hand about 18 cm up, so "on the floor" has to mean
      // low and lower than his chest, not 6 cm off the boards.
      const hp = P('hand' + side);
      // BTN POST: a rear post only counts when the hand is really ON the floor (the old
      // 24 cm gate fired while the hand still hovered, so the catch was never held).
      if (rear ? (hp.y > fy + 0.15 || hp.y > P('chest').y - 0.03) : (hp.y > fy + 0.24 || hp.y > P('chest').y + 0.05)) continue;
      E.posted[side] = true;
      const load = Math.max(0, -cvy, E.peakDown || 0), el = js['el' + side] ? js['el' + side].over : 0;
      // a sound arm takes some of the fall: it slows his chest the way a real post does
      if (el <= JB.postWrong && load <= hardLim) {
        const ch = bodyOf('chest').rb, v = ch.linvel();
        ch.setLinvel({ x: v.x, y: v.y * 0.55, z: v.z }, true);
      }
      say('post', { side, load: +load.toFixed(2), wrongWay: +el.toFixed(2) });
      if (el > JB.postWrong && load > 3.6 && sound('el' + side)) breakJoint('el' + side, 'broken', 'post-wrong-way');
      else if (load > hardLim) {
        const ua = rotV(bodyOf('uarm' + side).rb.rotation(), { x: 0, y: 1, z: 0 }), fa = rotV(bodyOf('farm' + side).rb.rotation(), { x: 0, y: 1, z: 0 });
        const straight = ua.x * fa.x + ua.y * fa.y + ua.z * fa.z > 0.94;
        const j = straight ? 'el' + side : 'wr' + side;
        if (sound(j)) breakJoint(j, 'broken', 'post-overload');
      }
    }
    // FIX posting overload: a hand already planted on the floor that then takes a driven
    // slam. Before, the load was only read at the instant the hand first touched, so being
    // driven down onto a posted arm never broke anything.
    if (E.breakCool <= 0 && cvy < -hardLim) {
      for (const side of ['L', 'R']) {
        if (!E.posted[side] || !armOK(side)) continue;
        const hp = P('hand' + side);
        if (hp.y > fy + 0.18) continue;
        const ua = rotV(bodyOf('uarm' + side).rb.rotation(), { x: 0, y: 1, z: 0 }), fa = rotV(bodyOf('farm' + side).rb.rotation(), { x: 0, y: 1, z: 0 });
        const straight = ua.x * fa.x + ua.y * fa.y + ua.z * fa.z > 0.94;
        const j = straight ? 'el' + side : 'wr' + side;
        if (sound(j)) breakJoint(j, 'broken', 'post-overload');
        break;
      }
    }
  }

  // a hit landed: vr.js passes the body model's hit report and the swing direction.
  // CALLER RULE (hat/grab): a hit never creates a grip and never attaches a
  // detachable (hat) to a hand; this layer only mirrors the caller's explicit
  // grip state (pl.grip -> ctl.gripPart in jointBreaks) and must not clear it.
  // A hat knocked off falls; only an explicit grab input held on the hat, with
  // the hand actually on it, may attach it. Likewise a style strike request
  // (E.styleStrike) is a punch ask, not a grab/attach event.
  function onHit(e, part, dir, j) {
    if (!e) return;
    // Unified hit yield for every body part. Force, impact angle and his current
    // state decide the load; the same gradual guard/hunker runs whether the blow
    // lands on the head, chest, belly or a limb. No location picks a fall side.
    if ((j || 0) >= 24 && S.phase === 'stance' && B.state !== 'ko' && !B.dead) {
      const dx = dir?.x || 0, dz = dir?.z || 0;
      const hl = Math.hypot(dx, dz) || 1;
      const c = Math.cos(doll.pose.yaw), sn = Math.sin(doll.pose.yaw);
      const lx = dx * c - dz * sn, lz = dx * sn + dz * c;
      const lateral = Math.abs(lx) / (Math.abs(lx) + Math.abs(lz) + 1e-6);
      const bp = bodyOf(part) || bodyOf('chest');
      const lever = clamp((bp.rb.translation().y - floor()) / (1.25 * (doll.stature || 1)), 0.35, 1.55);
      const feet = clamp(Math.min(E.legL == null ? 1 : E.legL, E.legR == null ? 1 : E.legR) *
        (E.feetSupport == null ? 1 : E.feetSupport), 0, 1);
      const dmg = clamp((B.bodyWear || 0) * 0.6 + (B.pain || 0) * 0.4, 0, 1);
      const ld = hitLoad({
        j: j || 0, fatigue: B.fatigue, pain: B.pain,
        conc: clamp(E.daze * 0.7 + (B.conc || 0) * 0.3, 0, 1), dmg,
        balance: S.balance, feet, lateral, vertical: dir?.y || 0, lever,
        horizontal: Math.hypot(dx, dz)
      });
      let away = { x: dx, z: dz };
      if (hl > 0.1) away = { x: dx / hl, z: dz / hl };
      else away = { x: Math.sin(doll.pose.yaw), z: Math.cos(doll.pose.yaw) };
      const side = lx >= 0 ? 'L' : 'R';
      const hard = ld.load > 0.30;
      const severe = ld.load > 0.55;
      if (E.bodyShot) {
        E.bodyShot.hard = E.bodyShot.hard || hard;
        E.bodyShot.severe = E.bodyShot.severe || severe;
        E.bodyShot.sev = Math.max(E.bodyShot.sev || 0, ld.load);
        E.bodyShot.j = (E.bodyShot.j || 0) + (j || 0);
        E.bodyShot.load = Math.max(E.bodyShot.load || 0, ld.load);
        E.bodyShot.away = away; E.bodyShot.away0 = away;
        E.bodyShot.age = Math.min(E.bodyShot.age, 0.9);
      } else {
        E.bodyShot = { age: 0, t: 0, side, hard, severe, sev: ld.load, load: ld.load,
          j: j || 0, away, away0: away, stepT: 0, part };
      }
      E.ribSide = side;
      E.ribT = 8;
      say('bodyshot', { side, hard: hard ? 1 : 0, severe: severe ? 1 : 0, sev: +ld.load.toFixed(2), part });
    }
    if (part === 'head' && e.g > 60) {
      E.jolt = Math.min(0.9, E.jolt + (e.g - 60) / 140);
      if (e.g > 110 && S.phase === 'stance') {
        // the knees go first: the legs lose the command for a moment
        E.giveT = 0.35 + Math.min(0.4, (e.g - 110) / 200);
        E.giveSide = rand() < 0.5 ? 'L' : 'R';
        say('giveway', { side: E.giveSide, sev: 1 });
      }
    }
    // a bone broke: the limb folds the way the blow was travelling
    if (e.joint && (e.jointState === 'broken' || e.jointState === 'dislocated') && dir) {
      const child = bodyOf(JOINT_CHILD[e.joint]);
      if (child) {
        const rb = child.rb;
        const ax = rotV(rb.rotation(), { x: 0, y: 1, z: 0 });      // the bone's long axis
        // torque axis = bone x swing: spins the lower bone around the joint in the
        // direction the weapon went through
        const tx = ax.y * dir.z - ax.z * dir.y, ty = ax.z * dir.x - ax.x * dir.z, tz = ax.x * dir.y - ax.y * dir.x;
        // v17: the old spin kick (22-42 rad/s) turned a dislocated shoulder into a windmill.
        // It now gets a short heavy tug only; the joint limits + spin rails do the rest.
        const dis = e.jointState === 'dislocated';
        const w = dis ? 3.0 + Math.min(2.0, (j || 30) / 14) : 8 + Math.min(6, (j || 30) / 5);
        const lv = dis ? 1.2 : 3.0;
        const av = rb.angvel();
        rb.setAngvel({ x: av.x - tx * w, y: av.y - ty * w, z: av.z - tz * w }, true);
        const v = rb.linvel();
        rb.setLinvel({ x: v.x + dir.x * lv, y: v.y + dir.y * lv, z: v.z + dir.z * lv }, true);
        // a leg that snaps under him takes him down; he cannot stand on it
        if (/^(hip|kn|an)/.test(e.joint)) S.balance = 0;
      }
      E.act = null;
    }
    if (e.snap || e.crack) E.jolt = Math.min(0.9, E.jolt + 0.1);
    // pass 3: the sound layer hears bones go (and a broken nose)
    if (e.snap || e.crack) say('snap', { joint: e.joint || null, crack: !!e.crack });
  }

  function drain() { const out = events.splice(0, events.length); return out; }
  function reset() {
    E.daze = E.jolt = 0; E.support = null; E.act = null; E.swing = null; E.feet.L = E.feet.R = null;
    E.giveT = 0; E.failT = 0; E.stumbleT = 0; E.stepCool = 1.0; E.crawlT = 0; E.riseFails = 0;
    E.upSinceDown = true;
    E.urgentRun = 0; E.bodyShot = null; E.kneelT = 0; E.kneelFell = false; E.dropT = 0;
    E.ribSide = null; E.ribT = 0; E.fallSide = 0; E.fallAway = null; ctl.kneel = 0;
    E.stepBudget = STEPS_MAX; E.stepBudgetMax = STEPS_MAX; E.budgetT = 0; E.disturbedT = 0; E.runoutSaid = false;
    E.cpWasOut = false; E.lastHitT = 0; E.lastYanked = false;
    E.behaviour = 'fight'; E.crawlWant = false; E.getup = null; E.getupStage = null;
    E.virt = { strength: 1, health: 1 };
    E.seizureT = 0; E.seizureRec = null; E.seizureKind = null; E.seizureAsym = 1;
    ctl.foot.L = ctl.foot.R = null; ctl.limpMotor = null; ctl.stance = 1;
    ctl.seizure = null;
    ctl.handTarget = null;                 // BTN POST: drop any floor target from the last life
    E.braceBack = false; E.preBraceT = 0; E.braceT = 0; E.fallBack = null;
    E.posted = { L: false, R: false };
    for (const id of IDS) ctl.motor[id] = 1;
    if (ctl.limit) for (const k in ctl.limit) ctl.limit[k] = 0;
    for (const k in ctl.free) ctl.free[k] = false;
    if (style) style.reset();
    E.styleStrike = null; E.styleStrikeT = -1;
  }

  return { E, style, rand, step, onHit, drain, reset, worst, capture, com, vel,
    // FAILURE 7 / 8 / 10 probes for the headless tests
    pickBehaviour, setBehaviour, vitals, senseLying, BEHAVIOURS, STEPS_MAX, STEPS_MIN, CP_LOST };
}
