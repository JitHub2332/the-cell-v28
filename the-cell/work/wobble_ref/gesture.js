// gesture.js — come-here / shoo gestures, surrender + cash handover, and
// combat-depth rules (pure logic, no THREE/Rapier). vr.js owns hands/bodies;
// this decides whether a hand motion was a gesture, whether a student folds
// to it, what he hands over, and what grabs/shoves/throws do. No kicking
// anywhere, by design (Jameson's rule) — hands and thrown objects only.
//
// Coordinate frame for gestures: opts.forward is the player's horizontal
// facing {x,z} (front is -Z at identity). The player's RIGHT axis is
// right = { x: -forward.z, z: forward.x } (forward (0,-1) -> right (+1,0)).
// Lateral coordinate lat = dot(hand-chest, right): positive = player's right
// side. A hand's outward coordinate is +lat for 'R', -lat for 'L', so
// "extends outward on its own side" is outward increasing for either hand.
export const GESTURE = {
  comeWindow: 1.6,        // s to fit >= 2 curl cycles
  comeAmp: 0.06,          // m of in/out travel per curl leg
  comeCloseMax: 0.65,     // fist closure 0..1; come-here needs open-ish hand
  shooWindow: 0.8,        // s for the outward sweep
  shooTravel: 0.25,       // m of lateral travel on its own side
  shooCloseMax: 0.6,      // knuckles-out approximation: not a fist
  cooldown: 1.2,          // s after a fire; one gesture fires once
};
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// count inward legs of a distance series: zigzag extrema, a leg counts only
// if it travels >= amp. Two inward legs = two curls toward the body.
function inwardLegs(ds, amp) {
  if (ds.length < 2) return 0;
  let anchor = ds[0], extreme = ds[0], dir = 0, inward = 0;
  const legs = [];
  for (let i = 1; i < ds.length; i++) {
    const d = ds[i];
    if (dir === 0) {
      if (d - extreme >= amp) { dir = 1; extreme = d; }
      else if (extreme - d >= amp) { dir = -1; extreme = d; }
      else if (Math.abs(d - anchor) > Math.abs(extreme - anchor)) extreme = d;
    } else if (dir === 1) {                    // travelling outward
      if (d > extreme) extreme = d;
      else if (extreme - d >= amp) {
        legs.push(1); anchor = extreme; dir = -1; extreme = d;
      }
    } else {                                   // travelling inward
      if (d < extreme) extreme = d;
      else if (d - extreme >= amp) {
        legs.push(-1); anchor = extreme; dir = 1; extreme = d;
      }
    }
  }
  if (dir !== 0 && Math.abs(extreme - anchor) >= amp) legs.push(dir);
  for (const l of legs) if (l === -1) inward++;
  return inward;
}

export function createGestureTracker() {
  let hands = { L: { come: [], shoo: [] }, R: { come: [], shoo: [] } };
  let coolUntil = -Infinity, lastT = -Infinity;
  const clear = () => { hands.L.come.length = hands.L.shoo.length = 0;
    hands.R.come.length = hands.R.shoo.length = 0; };
  function fire(kind, t) { coolUntil = t + GESTURE.cooldown; clear(); return kind; }

  // feed one hand sample; returns 'come-here' | 'shoo' | null.
  // opts: { close: 0..1 fist, chest: {x,y,z}, forward: {x,z} }, t seconds.
  function feed(hand, pos, opts = {}, t = 0) {
    if ((hand !== 'L' && hand !== 'R') || !pos) return null;
    if (t < lastT) { clear(); coolUntil = -Infinity; }   // clock restarted
    lastT = t;
    if (t < coolUntil) { clear(); return null; }
    const chest = opts.chest || { x: 0, y: 1.35, z: 0 };
    const f0 = opts.forward || { x: 0, z: -1 };
    const fl = Math.hypot(f0.x, f0.z) || 1;
    const fwdAxis = { x: f0.x / fl, z: f0.z / fl };
    const right = { x: -fwdAxis.z, z: fwdAxis.x };
    const rel = { x: pos.x - chest.x, y: pos.y - chest.y, z: pos.z - chest.z };
    const lat = rel.x * right.x + rel.z * right.z;
    const fwd = rel.x * fwdAxis.x + rel.z * fwdAxis.z;
    const close = opts.close ?? 0;
    const H = hands[hand];
    const out = (hand === 'R' ? 1 : -1) * lat;   // outward on its own side

    // ---- shoo: starts near chest/face/hip, sweeps outward to its own side
    if (close < GESTURE.shooCloseMax && rel.y >= -0.65 && rel.y <= 0.55) {
      H.shoo.push({ t, out, fwd, lat, y: rel.y });
      while (H.shoo.length && t - H.shoo[0].t > GESTURE.shooWindow)
        H.shoo.shift();
      for (let i = 0; i < H.shoo.length - 1; i++) {
        const s = H.shoo[i];
        const nearBody = Math.abs(s.lat) <= 0.30 && s.fwd >= -0.20 &&
          s.fwd <= 0.55 && s.y >= -0.55 && s.y <= 0.45;  // chest/face/hip band
        if (!nearBody) continue;
        const travel = out - s.out, dt = t - s.t;
        if (travel >= GESTURE.shooTravel && out >= 0.28 && fwd <= 0.70 &&
            Math.abs(fwd - s.fwd) <= travel &&          // lateral, not a punch
            travel / Math.max(dt, 0.01) >= 0.5)          // a sweep, not a drift
          return fire('shoo', t);
      }
    } else H.shoo.length = 0;

    // ---- come-here: open-ish hand in front of chest, curling in/out
    const inFront = fwd >= 0.04 && fwd <= 0.80 && Math.abs(lat) <= 0.45 &&
      rel.y >= -0.45 && rel.y <= 0.40;
    if (close <= GESTURE.comeCloseMax && inFront) {
      H.come.push({ t, d: Math.hypot(rel.x, rel.y, rel.z) });
      while (H.come.length && t - H.come[0].t > GESTURE.comeWindow)
        H.come.shift();
      if (inwardLegs(H.come.map((s) => s.d), GESTURE.comeAmp) >= 2)
        return fire('come-here', t);
    } else H.come.length = 0;
    return null;
  }
  return { feed, reset: () => { clear(); coolUntil = -Infinity; } };
}

// ---- surrender gate: come-here only works with leverage. Beaten, already
// folded from memory, or hurt badly enough works on anyone. Threatened
// (shirt-grabbed / wall-slammed / stared down) works on timid + steady;
// a plain grab only folds the timid. Proud/hothead need beaten or folded —
// threats alone get laughed off. health is 0..1 (0..100 also accepted).
export function surrenderGate(student, ctx = {}) {
  if (!student) return { works: false, reason: 'no-student' };
  const mem = student.memory || {};
  const health = student.health == null ? 1
    : student.health > 1 ? student.health / 100 : student.health;
  const temp = student.temp || 'steady';
  if (mem.folds) return { works: true, reason: 'folded' };
  if (ctx.beaten) return { works: true, reason: 'beaten' };
  const hurtAt = temp === 'timid' ? 0.60
    : (temp === 'proud' || temp === 'hothead') ? 0.25 : 0.40;
  if (health <= hurtAt) return { works: true, reason: 'hurt' };
  if (temp === 'proud' || temp === 'hothead')
    return { works: false, reason: 'needs-beating' };
  if (ctx.threatened) return { works: true, reason: 'threatened' };
  if (ctx.grabbed) {
    if (temp === 'timid') return { works: true, reason: 'grabbed' };
    return { works: false, reason: 'grab-not-enough' };
  }
  return { works: false, reason: 'no-leverage' };
}

// ---- what he hands over: his choice, not the player's. Timid/nerds give up
// the bag; proud/hotheads toss cash and keep it; a fat wallet means cash,
// near-empty pockets mean the backpack is all there is to take.
export function chooseGive(student, rand = Math.random) {
  const s = student || {};
  const cash = s.cash ?? 10;
  const w = { cash: 50, backpack: 30, 'both-small': 20 };
  if (s.temp === 'timid') { w.backpack += 20; w['both-small'] += 10; w.cash -= 10; }
  if (s.temp === 'proud' || s.temp === 'hothead') {
    w.cash += 25; w.backpack -= 15; w['both-small'] -= 5;
  }
  if (s.clique === 'nerd') { w.backpack += 10; w['both-small'] += 10; }
  if (s.clique === 'jock' || s.clique === 'bully') w.cash += 15;
  if (s.clique === 'popular') { w.cash += 10; w.backpack -= 10; }
  if (cash >= 15) { w.cash += 20; w['both-small'] += 10; }
  else if (cash < 5) { w.cash -= 20; w.backpack += 20; }
  if (cash <= 0) { w.cash = 0; w['both-small'] = 0; }
  if (s.hasBackpack === false) { w.backpack = 0; w['both-small'] = 0; }
  for (const k in w) if (w[k] > 0) w[k] = Math.max(1, w[k]);
  const total = w.cash + w.backpack + w['both-small'];
  let roll = rand() * total;
  for (const k of ['cash', 'backpack', 'both-small']) {
    roll -= w[k];
    if (roll < 0) return k;
  }
  return 'cash';
}
// $2-$20, never more than he carries; timid/popular hand over more of it,
// proud/hothead stingy. Whole dollars.
export function cashAmount(student, rand = Math.random) {
  const s = student || {};
  const hi = s.cash == null ? 20 : Math.min(20, Math.floor(s.cash));
  if (hi < 2) return Math.max(0, hi);
  let exp = 1;
  if (s.temp === 'timid' || s.clique === 'popular') exp = 0.7;
  if (s.temp === 'proud' || s.temp === 'hothead') exp = 1.4;
  return 2 + Math.floor(Math.pow(clamp(rand(), 0, 0.9999), exp) * (hi - 1));
}

// ---- demand state machine: idle -> demanded -> handed-over | refused |
// released. Come-here with leverage starts it; he begs during a reluctant
// 0.8-1.5 s delay, then hands over his choice (D.lastGive / D.lastCash).
// Shoo during the demand lets him go ('released'). Losing leverage mid-
// demand (ctx supplied and gate now fails) = 'refused'. Come-here with no
// leverage = 'refused' and stays idle, so it can be retried after a beating.
export function createDemand(student, rand = Math.random) {
  const D = { state: 'idle', t: 0, delay: 0, begged: false,
    lastGive: null, lastCash: 0, lastReason: null };
  function toIdle() { D.state = 'idle'; D.t = 0; D.begged = false; }
  function update(dt, ev = {}) {
    const out = [];
    if (D.state === 'idle') {
      if (ev.gesture === 'come-here') {
        const gate = surrenderGate(student, ev.ctx || {});
        D.lastReason = gate.reason;
        if (!gate.works) { out.push('refused'); return out; }
        D.state = 'demanded'; D.t = 0; D.begged = false;
        D.delay = 0.8 + rand() * 0.7;             // reluctant 0.8-1.5 s
        out.push('demanded');
      }
      return out;
    }
    // demanded
    if (ev.gesture === 'shoo') { toIdle(); out.push('released'); return out; }
    if (ev.ctx && !surrenderGate(student, ev.ctx).works) {
      toIdle(); out.push('refused'); return out;
    }
    D.t += dt;
    if (!D.begged && D.t >= Math.min(0.3, D.delay / 2)) {
      D.begged = true; out.push('begging');
    }
    if (D.t >= D.delay) {
      D.lastGive = chooseGive(student, rand);
      D.lastCash = D.lastGive === 'backpack' ? 0
        : D.lastGive === 'both-small'
          ? Math.max(1, Math.round(cashAmount(student, rand) / 2))
          : cashAmount(student, rand);
      toIdle(); out.push('handed-over');
    }
    return out;
  }
  return { D, update, reset: toIdle };
}

// ---- shirt grab: local point on the chest, metres from chest centre,
// +x = student's right, +y up. Two hands must hold DIFFERENT spots (a real
// two-handed shirt grab, not both fists in the same handful of cloth).
export function shirtGrabSpot(local) {
  if (!local || Math.abs(local.x) > 0.50 || local.y < -0.55 || local.y > 0.45)
    return null;
  if (Math.abs(local.x) >= 0.24)
    return local.x < 0 ? 'sleeve-L' : 'sleeve-R';
  if (local.y >= 0.16) return 'collar';
  if (local.y <= -0.22) return 'hem';
  return local.x < 0 ? 'left-chest' : 'right-chest';
}
export const twoHandsHold = (spotA, spotB) =>
  !!spotA && !!spotB && spotA !== spotB;
// a hard enough shove tears the grip loose; gripStrength 0..1 (1 = death
// grip, e.g. two hands), shoveImpulse in N·s (a hard shove is ~40-60).
export function shoveCancelsGrab(shoveImpulse, gripStrength = 0.5) {
  const need = 18 + clamp(gripStrength, 0, 1) * 42;
  return shoveImpulse >= need;
}
// driven into a wall: slam only at contact range and real speed.
export function wallSlam(velIntoWall, distToWall) {
  if (velIntoWall < 1.6 || distToWall > 0.35)
    return { slam: false, damage: 0 };
  return { slam: true,
    damage: Math.round(clamp((velIntoWall - 1.2) * 14, 4, 45)) };
}

// ---- wrist-grab drive: drag a student by the wrist. Grip force is capped,
// so mass + resistance decide how fast he actually comes along — bigger
// students lag, bullies plant their feet. playerVel {x,z} m/s (or a speed
// number = straight ahead -Z). Returns force vector + resulting accel.
const BUILD_MASS = { scrawny: 48, lean: 58, average: 65, chubby: 78,
  athletic: 80, muscular: 92 };
export function wristGrabDrive(playerVel, student = {}) {
  const v = typeof playerVel === 'number'
    ? { x: 0, z: -playerVel } : (playerVel || { x: 0, z: 0 });
  const speed = Math.hypot(v.x, v.z);
  const mass = student.mass || BUILD_MASS[student.build] || 65;
  let resist = clamp(mass / 65, 0.7, 1.6);
  if (student.clique === 'bully') resist *= 1.35;
  else if (student.clique === 'jock') resist *= 1.15;
  else if (student.clique === 'nerd') resist *= 0.85;
  if (student.temp === 'hothead' || student.temp === 'proud') resist *= 1.15;
  if (student.temp === 'timid') resist *= 0.85;
  if (speed < 0.05)
    return { fx: 0, fz: 0, force: 0, accel: 0, mass, resist };
  const force = Math.min(430, mass * Math.min(speed, 3) * 2.6) / resist;
  return { fx: force * v.x / speed, fz: force * v.z / speed,
    force, accel: force / mass, mass, resist };
}

// ---- arm-behind-the-back hold: steady tension/angle only makes him beg —
// it NEVER breaks on its own, no matter how long. Only a sudden jerk at a
// cranked angle dislocates or breaks. jerk = yank speed spike, m/s.
export function armBehindHold(angleDeg, tension = 0, jerk = 0) {
  const pain = clamp(angleDeg / 90 * 0.7 + clamp(tension, 0, 1) * 0.3, 0, 1);
  let state = 'hold';
  if (jerk >= 2.6 && angleDeg >= 50) state = 'break';
  else if ((jerk >= 1.8 && angleDeg >= 65) ||
           (jerk >= 2.6 && angleDeg >= 35)) state = 'dislocate';
  else if (angleDeg >= 35 || tension >= 0.45) state = 'beg';
  return { state, pain };
}

// ---- thrown objects: books hurt, a fast unblocked chair is a KO, bricks
// and rocks KO only thrown hard. Skilled targets catch (not while blocking);
// blocking cuts damage to a stagger. speed m/s, targetSkill 0..1.
const THROWN = {
  book:  { base: 6,  per: 1.2, koSpeed: Infinity, catchBase: 0.55 },
  chair: { base: 14, per: 3.2, koSpeed: 4.5,      catchBase: 0.12 },
  rock:  { base: 8,  per: 2.0, koSpeed: 8.5,      catchBase: 0.35 },
  brick: { base: 12, per: 2.6, koSpeed: 7.0,      catchBase: 0.25 },
  football: { base: 5, per: 1.0, koSpeed: Infinity, catchBase: 0.6 },
};
export function thrownImpact(kind, speed, blocked = false,
    targetSkill = 0, rand = Math.random) {
  const k = THROWN[kind];
  if (!k || speed <= 0)
    return { ko: false, damage: 0, caught: false, stagger: false };
  if (!blocked) {
    const chance = clamp(k.catchBase * (0.35 + 0.9 * clamp(targetSkill, 0, 1)) *
      clamp(1.15 - speed * 0.09, 0.05, 1), 0, 0.85);
    if (rand() < chance)
      return { ko: false, damage: 0, caught: true, stagger: false };
  }
  let damage = (k.base + speed * k.per) * clamp(speed / 3, 0.15, 1);
  if (blocked) damage *= 0.3;
  damage = Math.round(clamp(damage, 0, 60));
  const ko = !blocked && (speed >= k.koSpeed || damage >= 42);
  return { ko, damage, caught: false, stagger: damage >= 10 };
}

// ---- jump punch: airborne body weight behind the fist. Superman = airborne
// + fast hand + real height gain; a grounded punch is baseline 1.0 with a
// small fast-hand bonus. Returns the damage multiplier (cap 2.5).
export function jumpPunch(playerAirborne, handSpeed, heightGain = 0) {
  if (!playerAirborne)
    return 1 + clamp((handSpeed - 4.5) * 0.05, 0, 0.2);
  return Math.min(2.5, 1 + 0.25 +
    clamp((handSpeed - 2.5) * 0.14, 0, 0.8) +
    clamp(heightGain * 0.7, 0, 0.35));
}

// ---- cloth pull physics: how much fabric stretches by grab spot + sleeve.
// Long sleeve stretches, short-sleeve bare arm = none, shoulder = a little.
export function clothPull(spot, sleeve = 'long') {
  if (spot === 'bare-arm' || sleeve === 'none') return { stretch: 0, radius: 0, cloth: false };
  if (spot === 'shoulder' || spot === 'sleeve-L' || spot === 'sleeve-R')
    return sleeve === 'short' ? { stretch: 0.08, radius: 0.13, cloth: true }
                              : { stretch: 0.16, radius: 0.18, cloth: true };
  if (spot === 'forearm') return { stretch: 0.30, radius: 0.22, cloth: true };
  if (spot === 'collar') return { stretch: 0.34, radius: 0.34, cloth: true };
  return { stretch: 0.26, radius: 0.27, cloth: true };
}
// NPC other arm pulls your grip off: free hand hauls on your wrist; two-hand
// grip and stronger grip resist, skill/temperament/fatigue decide.
export function gripPullOff(student = {}, gripStrength = 0.5, twoHands = false, rand = Math.random) {
  const skill = student.skill ?? 0.4;
  const pull = 0.25 + skill * 0.75 + (student.temp === 'hothead' || student.temp === 'proud' ? 0.15 : 0)
    - (student.temp === 'timid' ? 0.2 : 0) - (student.fatigue || 0) * 0.3;
  const hold = clamp(gripStrength, 0, 1) * (twoHands ? 1.7 : 1);
  return { pulls: true, breaks: pull * (0.7 + rand() * 0.6) > hold + 0.35, pull, hold };
}

// ---- coherent grip momentum -------------------------------------------------
// A pickup/slam is a whole-body momentum change, not an impulse whose size
// depends on whether the hand happened to close on hips, chest, head or a
// 0.6 kg hand. The grabbed part may LEAD (leadDv), but that lead is paid for
// out of the same COM budget: baseDv is what every segment receives, and
// baseDv*bodyMass + leadDv*partMass === dv*bodyMass exactly. vr.js applies
// baseDv mass-proportionally to every body and leadDv at the grab point, so
// a hip slam carries chest/head down with the hips instead of pelvis-only
// momentum whipping the trunk late, and a hand grab cannot launch the arm.
const GRIP_LEAD = { pelvis: 0.45, chest: 0.45, head: 0.35 };
function gripLeadFor(part) {
  if (GRIP_LEAD[part] != null) return GRIP_LEAD[part];
  if (/^(thigh|uarm)/.test(part || '')) return 0.25;
  return 0.12;
}
// Purple hoodie (test bully) is the durable reference: armor 0.40, getup
// scale 1.0 - DO NOT CHANGE HIM. Black hoodies balance TOWARD him: armor
// 0.62 (was 1.0, one body punch dropped them) and a quicker get-up.
export const HOODIE_BALANCE = { purpleArmor: 0.40, blackArmor: 0.62, purpleGetup: 1.0, blackGetup: 0.78 };

export function gripMomentum({ handVel, bodyMass = 72, part = 'chest', partMass = 15, mode = 'slam' } = {}) {
  const mass = Math.max(20, Math.min(180, bodyMass || 72));
  const pm = Math.max(0.2, Math.min(mass, partMass || 15));
  let vx = handVel?.x || 0, vy = handVel?.y || 0, vz = handVel?.z || 0;
  if (!Number.isFinite(vx + vy + vz)) vx = vy = vz = 0;
  let speed = Math.hypot(vx, vy, vz);
  const handCap = 7;
  if (speed > handCap) { const k = handCap / speed; vx *= k; vy *= k; vz *= k; speed = handCap; }
  const factor = mode === 'takedown' ? 0.55 : mode === 'release' || mode === 'throw' ? 0.72 : 1.0;
  let dv = { x: vx * factor, y: vy * factor, z: vz * factor };
  if ((mode === 'release' || mode === 'throw') && speed < 0.35) dv = { x: 0, y: 0, z: 0 };
  const dvCap = mode === 'slam' ? 6.5 : 5.5;
  const dvSpeed = Math.hypot(dv.x, dv.y, dv.z);
  if (dvSpeed > dvCap) { const k = dvCap / dvSpeed; dv = { x: dv.x * k, y: dv.y * k, z: dv.z * k }; }
  const power = clamp(speed / 5, 0, 1);
  const leadMag = gripLeadFor(part) * power;
  const leadDv = dvSpeed > 1e-6
    ? { x: dv.x / dvSpeed * leadMag, y: dv.y / dvSpeed * leadMag, z: dv.z / dvSpeed * leadMag }
    : { x: 0, y: 0, z: 0 };
  const baseDv = {
    x: dv.x - leadDv.x * pm / mass,
    y: dv.y - leadDv.y * pm / mass,
    z: dv.z - leadDv.z * pm / mass
  };
  // trunk rotation lead: a hip/chest slam tips the whole trunk toward the
  // hand's horizontal travel so the head carries down with the body instead
  // of lagging upright while the feet/pelvis stop first (measured head vy
  // only -2.8 m/s on a -5.2 m/s hip slam without it). Distal grabs get less.
  const horiz = Math.hypot(vx, vz);
  const rotK = part === 'pelvis' || part === 'chest' ? 2.4 : part === 'head' ? 1.2 : 0.7;
  const angularLead = (mode === 'slam' && vy < -1 && horiz > 0.15)
    ? { x: (vz / horiz) * rotK * power, y: 0, z: (-vx / horiz) * rotK * power }
    : { x: 0, y: 0, z: 0 };
  return {
    dv, baseDv, leadDv, angularLead, power, speed,
    totalImpulse: { x: dv.x * mass, y: dv.y * mass, z: dv.z * mass }
  };
}

// One total grip force budget. The old servo applied a part force AND a pelvis
// force, with the lift cap only on the pelvis half: grabbing the pelvis got
// both forces on one body, grabbing a hand got a joint-limited tug, and the
// uncapped part force could hoist him one-handed. Here part only chooses how
// much of the SAME force leads at the grab point (leadShare); total force,
// upward budget and sideways budget are identical from hips/chest/hand.
// share splits the budget between two hands so both together still lift at
// most ~1.05x body weight, one hand at most 0.45x.
export function gripServoForce({ handPos, grabPos, comVel, bodyMass = 72, part = 'chest',
  both = false, limp = false, give = 1, share = 1, feetSupport = 1, liftCapN = null, partMass = 15 } = {}) {
  const mass = Math.max(20, Math.min(180, bodyMass || 72));
  const fs = clamp(feetSupport == null ? 1 : feetSupport, 0, 1);
  const sh = clamp(share, 0.1, 1);
  const dx = (handPos?.x || 0) - (grabPos?.x || 0);
  const dy = (handPos?.y || 0) - (grabPos?.y || 0);
  const dz = (handPos?.z || 0) - (grabPos?.z || 0);
  const dist = Math.hypot(dx, dy, dz) || 1e-6;
  // Taut sooner on an airborne upward pull so the support-based cap engages in time.
  const slack = (fs < 0.35 && dy > 0) ? 0.04 : 0.08;
  const pull = Math.max(0, dist - slack);
  const want = Math.min(3.6, pull * 9) * (limp ? 1 : 0.5 + 0.5 * clamp(give, 0, 1));
  const ux = dx / dist, uy = dy / dist, uz = dz / dist;
  // HANDOFF E: vertical gain is higher when lifting so the support-based cap is
  // actually reached; horizontal stays at the old tuned value.
  const gainH = 12.8 * mass * sh;
  const gainY = (uy > 0 ? 18 : 12.8) * mass * sh;
  let fx = (ux * want - (comVel?.x || 0)) * gainH;
  let fy = (uy * want - (comVel?.y || 0)) * gainY;
  let fz = (uz * want - (comVel?.z || 0)) * gainH;
  const W = mass * 9.81;
  // Support-based lift: feet planted cannot be hoisted by one hand; as feet leave
  // the floor the cap opens. Two hands lift more than one.
  const oneCap = W * (0.45 + 0.65 * (1 - fs));
  const bothCap = W * (0.60 + 0.90 * (1 - fs));
  let upBudget = (both ? bothCap : oneCap) * sh;
  // Distal parts (hair, sleeve, hand, shin) cannot hoist a standing man.
  if (/^(head|uarm|farm|hand|shin|foot)/.test(part || '') && fs > 0.2)
    upBudget = Math.min(upBudget, W * (both ? 0.55 : 0.35) * sh);
  if (liftCapN != null) upBudget = Math.min(upBudget, Math.max(0, liftCapN));
  if (fy > upBudget) fy = upBudget;
  if (fy < -W * 1.6 * sh) fy = -W * 1.6 * sh;
  const sideMax = W * (both ? 1.2 : 0.9) * sh;
  const fh = Math.hypot(fx, fz);
  if (fh > sideMax) { fx *= sideMax / fh; fz *= sideMax / fh; }
  const fMax = (both ? 2400 : 1600) * sh;
  const fl = Math.hypot(fx, fy, fz);
  if (fl > fMax) { const k = fMax / fl; fx *= k; fy *= k; fz *= k; }
  return {
    force: { x: fx, y: fy, z: fz }, want, dist, pull, upBudget, feetSupport: fs,
    leadShare: 0
  };
}

// ---- friendly gestures (college adults): fist bump / hug / kiss.
// Extend a fist -> they bump it if kind by nature OR they know+like you.
// Open arms wide -> hug on the same factors, stricter (a hug is closer).
// Kiss is never grabbed: persistent liking (earned trust+attraction, or
// partner) AND she/he leans in first (consent lean) AND you lean to meet;
// contact fades to black briefly instead of clipping faces (natural in VR:
// no face-through-face, no camera override, brief fade like Bully's kiss).
export function kindnessOf(student = {}) {
  if (student.kindness != null) return clamp(student.kindness, 0, 1);
  if (student.kind != null) return clamp(student.kind, 0, 1);
  let k = 0.45 + ((student.loyalty ?? 0.5) - 0.5) * 0.5;
  if (student.temp === 'steady') k += 0.18;
  else if (student.temp === 'timid') k += 0.10;
  else if (student.temp === 'proud') k -= 0.12;
  else if (student.temp === 'hothead') k -= 0.28;
  if (student.clique === 'nerd' || student.clique === 'regular') k += 0.08;
  else if (student.clique === 'bully') k -= 0.30;
  else if (student.clique === 'popular') k -= 0.05;
  return clamp(k, 0, 1);
}
export function friendlyGate(kind, student, ctx = {}) {
  if (!student) return { accept: false, reason: 'no-one' };
  if (ctx.aggro || ctx.fighting || ctx.ko || ctx.dead)
    return { accept: false, reason: 'not-now' };
  const trust = ctx.trust ?? student.memory?.trustPlayer ?? student.respectMe ?? 0;
  const attraction = ctx.attraction ?? 0;
  const fear = ctx.fear ?? student.memory?.fear ?? 0;
  const kindScore = kindnessOf(student);
  if (fear > 45 || trust <= -25) return { accept: false, reason: 'scared-of-you', trust, kindScore };
  if (kind === 'fist-bump') {
    if (kindScore >= 0.55) return { accept: true, reason: 'kind', trust, kindScore };
    if (trust >= 10) return { accept: true, reason: 'likes-you', trust, kindScore };
    return { accept: false, reason: 'doesnt-know-you', trust, kindScore };
  }
  if (kind === 'hug') {
    if (trust >= 35) return { accept: true, reason: 'likes-you', trust, kindScore };
    if (kindScore >= 0.75 && trust >= 5) return { accept: true, reason: 'kind', trust, kindScore };
    return { accept: false, reason: trust < 5 ? 'doesnt-know-you' : 'not-close-enough', trust, kindScore };
  }
  if (kind === 'kiss') {
    if (student.adult === false || (student.age != null && student.age < 18))
      return { accept: false, reason: 'not-adult', trust, kindScore };
    const persistent = ctx.partner || (trust >= 45 && attraction >= 55)
      || (trust >= 35 && attraction >= 70);
    if (!persistent) return { accept: false, reason: 'not-enough-liking', trust, kindScore };
    if (!ctx.consentLean) return { accept: false, reason: 'waiting-lean', trust, kindScore };
    return { accept: true, reason: ctx.partner ? 'partner' : 'likes-you', trust, kindScore };
  }
  return { accept: false, reason: 'unknown', trust, kindScore };
}
// Pose detection from both hands. hands: {L:{pos,close},R:{pos,close}},
// chest/forward as in createGestureTracker. Returns 'fist-bump'|'hug'|null.
// Fist bump: one closed fist extended forward at chest height, held out
// (not a punch: caller checks hand speed). Hug: both open hands wide to
// their own sides, slightly forward, arms open.
export function friendlyPose(hands, chest, forward) {
  if (!hands || !hands.L || !hands.R) return null;
  const f0 = forward || { x: 0, z: -1 };
  const fl = Math.hypot(f0.x, f0.z) || 1;
  const fwdAxis = { x: f0.x / fl, z: f0.z / fl };
  const right = { x: -fwdAxis.z, z: fwdAxis.x };
  const rel = (h) => {
    const r = { x: h.pos.x - chest.x, y: h.pos.y - chest.y, z: h.pos.z - chest.z };
    return { lat: r.x * right.x + r.z * right.z,
      fwd: r.x * fwdAxis.x + r.z * fwdAxis.z, y: r.y, close: h.close ?? 0 };
  };
  const L = rel(hands.L), R = rel(hands.R);
  const wide = (s, sign) => sign * s.lat >= 0.38 && s.fwd >= -0.05 && s.fwd <= 0.55
    && s.y >= -0.35 && s.y <= 0.35 && s.close < 0.45;
  if (wide(L, -1) && wide(R, 1)) return 'hug';
  const bump = (s) => s.close >= 0.7 && s.fwd >= 0.32 && s.fwd <= 0.75
    && Math.abs(s.lat) <= 0.38 && s.y >= -0.30 && s.y <= 0.30;
  if (bump(L) !== bump(R)) return 'fist-bump';
  return null;
}
// Kiss timing: lean (consent, she/he moves first) -> meet -> fade contact
// -> health bonus. Pure timeline so vr.js just renders it; fade peaks at
// contact so faces never clip through each other on camera.
export const KISS = { lean: 0.9, fadeIn: 0.35, hold: 0.7, fadeOut: 0.5, healthBonus: 25 };
export function kissTimeline(t) {
  const total = KISS.lean + KISS.fadeIn + KISS.hold + KISS.fadeOut;
  if (t < 0) return { phase: 'idle', lean: 0, fade: 0, done: false, bonus: 0 };
  if (t < KISS.lean) return { phase: 'lean', lean: t / KISS.lean, fade: 0, done: false, bonus: 0 };
  const t2 = t - KISS.lean;
  if (t2 < KISS.fadeIn) return { phase: 'fade-in', lean: 1, fade: t2 / KISS.fadeIn, done: false, bonus: 0 };
  const t3 = t2 - KISS.fadeIn;
  if (t3 < KISS.hold) return { phase: 'contact', lean: 1, fade: 1, done: false, bonus: 0 };
  const t4 = t3 - KISS.hold;
  if (t4 < KISS.fadeOut) return { phase: 'fade-out', lean: 1 - t4 / KISS.fadeOut * 0.6,
    fade: 1 - t4 / KISS.fadeOut, done: false, bonus: 0 };
  return { phase: 'done', lean: 0.4, fade: 0, done: true, bonus: KISS.healthBonus, total };
}
