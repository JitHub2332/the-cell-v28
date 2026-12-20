// =====================================================================================
// combat.js - the shared combat-feel rules, pure and testable (no THREE, no Rapier).
//
// One place owns: how a bruise colours and fades, how a hair grab stops the legs
// helicoptering, where the player's torso capsule sits and when a hoodie drag over
// the shoulder becomes a judo slam, where the hands plant in each get-up stage, and
// how a real punch is thrown (guard, hip turn, shoulder rotation, arc, retract).
// vr.js / character.js / body.js / dopamine.js read these; nothing re-invents them.
//
// Get-up order follows the standard floor-rise sequence (roll to side -> push up on
// a planted hand -> hands and knees, hands under shoulders -> half-kneel, stronger
// foot flat -> push through front foot and hands to stand). Punch form follows
// boxing mechanics: both fists at the cheeks, elbows tucked; jab is a straight lead
// with a small shoulder roll; cross is driven by rear hip + shoulder rotation; hook
// is a tight horizontal arc with the elbow near 90 degrees, powered by hip pivot;
// every punch retracts along its line back to guard before the next one.
// =====================================================================================

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (t) => { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); };

// ------------------------------------------------------------------ bruising
// A bruise is not one flat colour and it does not stay: fresh it is red, within a
// minute it is purple and darkest, then it yellows/greens as the blood breaks down
// and the amount itself fades (body.js decays amount). Returns the vertex-colour
// MULTIPLIER (1,1,1 = untouched skin) for a mark of `amount` 0..1 at `age` seconds,
// at falloff `f` 0..1 (1 = centre of the mark). Darker skin still shows it because
// the multiplier darkens and shifts hue rather than painting a fixed colour.
export function bruiseTint(age = 0, amount = 0, f = 1) {
  const a = clamp(amount, 0, 1), ff = clamp(f, 0, 1);
  if (a <= 0.01 || ff <= 0) return { r: 1, g: 1, b: 1, t: 0 };
  // colour stops by age: fresh red -> purple peak -> blue-brown -> yellow-green
  const stops = [
    [0,   0.62, 0.16, 0.14],   // fresh: red, blood just under the skin
    [18,  0.50, 0.13, 0.26],   // turning purple
    [60,  0.36, 0.12, 0.34],   // peak purple, darkest
    [150, 0.42, 0.24, 0.30],   // blue-brown as it breaks down
    [300, 0.58, 0.52, 0.28]    // yellow-green, nearly gone
  ];
  let cr = stops[stops.length - 1][1], cg = stops[stops.length - 1][2], cb = stops[stops.length - 1][3];
  for (let i = 0; i < stops.length - 1; i++) {
    const [t0, r0, g0, b0] = stops[i], [t1, r1, g1, b1] = stops[i + 1];
    if (age >= t0 && age <= t1) {
      const k = smooth((age - t0) / Math.max(1, t1 - t0));
      cr = lerp(r0, r1, k); cg = lerp(g0, g1, k); cb = lerp(b0, b1, k);
      break;
    }
  }
  if (age < stops[0][0]) { cr = stops[0][1]; cg = stops[0][2]; cb = stops[0][3]; }
  // centre darker than edge; a light mark is a blush, a heavy one is near-black purple
  const core = ff * (0.45 + 0.55 * ff);
  const t = clamp(Math.pow(a, 0.72) * core * 1.05, 0, 0.96);
  return {
    r: 1 - (1 - cr) * t,
    g: 1 - (1 - cg) * t,
    b: 1 - (1 - cb) * t,
    t
  };
}

// how much one hit adds to a mark: severity in, amount out. A solid punch must show
// at once (the old gain left a first hit at ~0.15, invisible in the headset); repeat
// hits on hurt tissue add more, and the total saturates instead of clipping.
export function bruiseGain(sev, hits = 1, current = 0) {
  const s = clamp(sev, 0, 1);
  const repeat = 1 + Math.min(1.2, Math.max(0, hits - 1) * 0.25);
  return clamp((0.16 + 0.55 * s) * repeat * (1 - 0.45 * clamp(current, 0, 1)), 0, 1);
}

// fade: amount left after dt seconds. Holds through the purple peak, then fades so
// a mark is mostly gone in a few minutes of game time, not half an hour.
export function bruiseFade(amount, age, dt) {
  const rate = age < 45 ? 0.0006 : age < 150 ? 0.0022 : 0.0045;
  return Math.max(0, amount - rate * dt);
}

// ------------------------------------------------------------------ hair grab
// Held by the hair, the head is pinned but the free legs kept every bit of spin the
// pull gave them and helicoptered. A real body held by the scalp drags: joint
// friction and muscle tone bleed rotation fast, hardest in the legs furthest from
// the hold. Cap + exponential damp per body, by distance from the head.
export const HAIR_SPIN_CAP = { head: 2.2, chest: 2.6, pelvis: 2.8, arm: 3.4, leg: 2.4, other: 3.0 };
export function hairCapFor(id) {
  if (id === 'head') return HAIR_SPIN_CAP.head;
  if (id === 'chest') return HAIR_SPIN_CAP.chest;
  if (id === 'pelvis') return HAIR_SPIN_CAP.pelvis;
  if (/^(thigh|shin|foot)/.test(id || '')) return HAIR_SPIN_CAP.leg;
  if (/^(uarm|farm|hand)/.test(id || '')) return HAIR_SPIN_CAP.arm;
  return HAIR_SPIN_CAP.other;
}
// damp one angular velocity toward the cap; below the cap it still bleeds slowly so
// a held man settles instead of windmilling at just-under-cap forever.
export function dampSpin(w, dt, cap) {
  const sp = Math.hypot(w.x, w.y, w.z);
  if (sp < 1e-6) return { x: w.x, y: w.y, z: w.z, sp: 0 };
  const over = Math.max(0, sp - cap);
  // over-cap spin is killed fast (time constant ~90 ms); under-cap bleeds at 1.6/s
  const target = cap + over * Math.exp(-dt / 0.09);
  const bleed = Math.exp(-1.6 * dt);
  const want = Math.min(sp * bleed + cap * (1 - bleed) * 0.35, target);
  const k = want / sp;
  return { x: w.x * k, y: w.y * k, z: w.z * k, sp: want };
}

// ------------------------------------------------------------------ player torso
// The player is a body, not a floating head: a kinematic capsule from hips to
// shoulders, centred a little behind the eyes (your chest is behind your chin),
// yaw-only (looking down must not tip your torso into the floor). Dolls collide
// with it, drape over the shoulder line, and cannot pass through the player.
export const PLAYER_TORSO = { radius: 0.21, halfHeight: 0.34, drop: 0.62, back: 0.07 };
export function playerTorso(head, fwd) {
  const fl = Math.hypot(fwd.x, fwd.z) || 1;
  const fx = fwd.x / fl, fz = fwd.z / fl;
  const cx = head.x - fx * PLAYER_TORSO.back;
  const cz = head.z - fz * PLAYER_TORSO.back;
  const cy = head.y - PLAYER_TORSO.drop;
  const hh = PLAYER_TORSO.halfHeight;
  return {
    center: { x: cx, y: cy, z: cz },
    top: { x: cx, y: cy + hh, z: cz },          // shoulder line (capsule axis top)
    bottom: { x: cx, y: cy - hh, z: cz },       // hips
    radius: PLAYER_TORSO.radius,
    halfHeight: hh,
    fwd: { x: fx, z: fz },
    right: { x: -fz, z: fx },
    yaw: Math.atan2(-fx, -fz)
  };
}
// distance from a point to the torso capsule surface (negative = inside)
export function torsoDist(torso, p) {
  const ay = torso.bottom.y, by = torso.top.y;
  const y = clamp(p.y, ay, by);
  return Math.hypot(p.x - torso.center.x, p.y - y, p.z - torso.center.z) - torso.radius;
}
// Judo slam: his chest/pelvis is draped over your shoulder/back (contact high on
// the torso capsule), you hold the hoodie, and your hand drives down and forward
// (or your core twists) - he goes over the shoulder and down in front of you.
// Returns null, or { power 0..1, dir } for the throw.
export function judoCheck(o) {
  const { torso, chest, pelvis, gripPart, handVel, yawRate = 0, cool = 0 } = o;
  if (cool > 0 || !torso || gripPart !== 'chest') return null;
  const contact = [chest, pelvis].filter(Boolean)
    .map((p) => ({ p, d: torsoDist(torso, p) }))
    .sort((a, b) => a.d - b.d)[0];
  if (!contact || contact.d > 0.14) return null;              // not on your body
  const high = contact.p.y > torso.center.y + 0.10;           // over shoulder/back, not hip-to-hip
  if (!high) return null;
  const hv = handVel || { x: 0, y: 0, z: 0 };
  const fwdDrive = hv.x * torso.fwd.x + hv.z * torso.fwd.z;  // hand driving forward
  const downDrive = -hv.y;                                    // and down
  const twist = Math.abs(yawRate);
  const drive = Math.max(fwdDrive + downDrive * 0.8, twist * 0.9);
  if (drive < 1.1) return null;                               // just leaning on you is not a throw
  return {
    power: clamp(drive / 3.2, 0.35, 1),
    dir: { x: torso.fwd.x, z: torso.fwd.z },
    contactY: contact.p.y
  };
}

// ------------------------------------------------------------------ get-up hands
// Where each hand plants in each stage, in a frame anchored on the chest with the
// floor at y=0 offsets: { side: {fwd, lat, up, load} } metres from chest centre,
// lat + = his left, load 0..1 = share of body weight through that hand. The doll
// reaches the hands to these floor points and pushes; the pelvis servo only helps.
// roll: top hand plants in front of the chest and presses him onto his hip/side,
//       bottom forearm props. all4: both hands under shoulders, weight even.
// plant: one hand stays planted, the other comes onto the raised knee.
// rise: planted hand pushes off the thigh/floor as the front leg drives, then both
//       hands come up to guard.
// fwd is small on purpose: hands plant UNDER the shoulders. At fwd 0.30 the
// floor point sat ~0.66 m from the shoulder, past arm length (~0.55 m), so
// hands hovered 20-40 cm up and never planted.
export function getupHands(stage, rollSide = 1) {
  const s = rollSide >= 0 ? 1 : -1;   // side he rolls toward (+1 = his left)
  switch (stage) {
    case 'roll':
      return {
        L: { fwd: 0.18, lat: 0.20 * s + (s > 0 ? 0.10 : -0.06), up: 0.02, load: s > 0 ? 0.75 : 0.3 },
        R: { fwd: 0.18, lat: -0.20 * s + (s < 0 ? -0.10 : 0.06), up: 0.02, load: s < 0 ? 0.75 : 0.3 }
      };
    case 'all4':
      return {
        L: { fwd: 0.08, lat: 0.22, up: 0.02, load: 0.85 },
        R: { fwd: 0.08, lat: -0.22, up: 0.02, load: 0.85 }
      };
    case 'plant':
      // left hand stays down, right hand on the raised (right) knee - mirrored by roll side
      return s > 0 ? {
        L: { fwd: 0.12, lat: 0.24, up: 0.02, load: 0.8 },
        R: { fwd: 0.22, lat: -0.14, up: 0.38, load: 0.45 }
      } : {
        L: { fwd: 0.22, lat: 0.14, up: 0.38, load: 0.45 },
        R: { fwd: 0.12, lat: -0.24, up: 0.02, load: 0.8 }
      };
    case 'rise':
      // hands stay planted low and PUSH through the rise (hand on floor/knee
      // until the hips are nearly up) - not a no-hands levitate
      return {
        L: { fwd: 0.10, lat: 0.22, up: 0.08, load: 0.65 },
        R: { fwd: 0.10, lat: -0.22, up: 0.08, load: 0.65 }
      };
    default:
      return null;
  }
}

// ------------------------------------------------------------------ NPC punches
// A punch plan: type decides the mechanics, not a random arc. Lead hand = left.
// jab: straight, fast, small shoulder roll, hip barely turns, snap retract.
// cross: rear hand, rear hip + shoulder rotate through, longest reach, power.
// hook: lead hand, elbow bent ~90 deg, tight horizontal arc round the guard,
//       hip pivot drives it, fist stays at chin height.
export function punchPlan(rand = Math.random, forceType = null) {
  const r = rand();
  // hooks and uppercuts are real parts of the mix, not only straights
  const type = forceType || (r < 0.36 ? 'jab' : r < 0.64 ? 'cross' : r < 0.84 ? 'hook' : 'uppercut');
  const side = (type === 'cross' || type === 'uppercut') ? -1 : 1;   // +1 left (lead), -1 right (rear)
  const base = {
    jab:      { wind: 0.10, swing: 0.13, retract: 0.16, arc: 0.012, hip: 0.16, shoulder: 0.30, reach: 0.92, power: 0.75, lift: 0 },
    cross:    { wind: 0.16, swing: 0.17, retract: 0.22, arc: 0.020, hip: 0.55, shoulder: 0.72, reach: 1.0, power: 1.15, lift: 0 },
    hook:     { wind: 0.15, swing: 0.16, retract: 0.20, arc: 0.17, hip: 0.62, shoulder: 0.80, reach: 0.82, power: 1.05, lift: 0 },
    // uppercut: rear hand, knees dip in the wind, fist drives UP under the chin
    uppercut: { wind: 0.17, swing: 0.15, retract: 0.22, arc: 0.03, hip: 0.48, shoulder: 0.62, reach: 0.78, power: 1.25, lift: 0.30 }
  }[type];
  const jitter = () => 0.9 + rand() * 0.25;
  return {
    type, side,
    wind: base.wind * jitter(),
    swing: base.swing * jitter(),
    retract: base.retract * jitter(),
    arc: base.arc * (0.85 + rand() * 0.4),
    hip: base.hip, shoulder: base.shoulder,
    reach: base.reach, power: base.power, lift: base.lift || 0,
    aim: { x: (rand() - 0.5) * 0.13, y: (rand() - 0.5) * 0.10, z: (rand() - 0.5) * 0.13 }
  };
}
// Pose at time t into the punch. ext 0 = fist at the cheek in guard, 1 = full
// extension. hipYaw/shoulderYaw in radians, signed toward the punch side (the
// punching shoulder comes forward). arcOff = lateral offset of the fist from the
// straight line (hook swings wide then cuts in). guard = how tight the OTHER hand
// stays to the chin (1 = glued). phase: wind | swing | retract | done.
export function punchPose(plan, t) {
  const { wind, swing, retract } = plan;
  if (t < wind) {
    // load: a small counter-turn, fist stays at the cheek - no big telegraph
    const u = smooth(t / wind);
    return { phase: 'wind', ext: -0.06 * u, hipYaw: -plan.hip * 0.35 * u * plan.side,
      shoulderYaw: -plan.shoulder * 0.30 * u * plan.side, arcOff: plan.arc * 0.55 * u, guard: 1,
      lift: -(plan.lift || 0) * 0.55 * u };   // uppercut dips before it drives up
  }
  if (t < wind + swing) {
    const u = (t - wind) / swing;
    const e = 1 - Math.pow(1 - u, 3);                    // fast out, decelerates into the target
    // hip leads, shoulder follows a beat later (kinetic chain)
    const hipU = smooth(Math.min(1, u * 1.25));
    const shU = smooth(clamp((u - 0.12) / 0.88, 0, 1));
    return { phase: 'swing', ext: e, hipYaw: plan.hip * hipU * plan.side,
      shoulderYaw: plan.shoulder * shU * plan.side,
      arcOff: plan.arc * Math.sin(Math.PI * Math.min(1, u * 0.92)),
      guard: 1, lift: (plan.lift || 0) * (e * 1.55 - 0.55) };
  }
  if (t < wind + swing + retract) {
    const u = (t - wind - swing) / retract;
    const e = smooth(u);                                  // snap back along the same line
    return { phase: 'retract', ext: 1 - e, hipYaw: plan.hip * (1 - e) * plan.side,
      shoulderYaw: plan.shoulder * (1 - e) * plan.side,
      arcOff: plan.arc * 0.25 * (1 - e) * Math.sin(Math.PI * u), guard: 1,
      lift: (plan.lift || 0) * (1 - e) };
  }
  return { phase: 'done', ext: 0, hipYaw: 0, shoulderYaw: 0, arcOff: 0, guard: 1, lift: 0 };
}
// guard hand target relative to the head: fist at the cheek, elbow tucked. lat
// signed by side, fwd in front of the face, up from chin. Both hands live here
// between punches; the non-punching hand never leaves it during a punch.
export function guardHand(side) {
  return { lat: 0.13 * (side > 0 ? 1 : -1), fwd: 0.16, up: -0.04 };
}

// ---- body-shot zones (chest-local: +x his left, -z front, y rel chest centre)
// liver = his right lower ribs; solar = centre front under sternum;
// ribs = either flank; gut = pelvis. Guard cannot cover head+body: vr.js
// eases guard height toward the player's hand height, opening the other.
export function bodyZone(part, local) {
  if (part === 'pelvis') return 'gut';
  if (part !== 'chest') return null;
  const l = local || { x: 0, y: -0.05, z: -0.12 };
  if (l.x < -0.055 && l.y < 0.02) return 'liver';
  if (Math.abs(l.x) < 0.075 && l.y > -0.16 && l.y < 0.10) return 'solar';
  if (Math.abs(l.x) >= 0.075) return l.x > 0 ? 'ribsL' : 'ribsR';
  return 'solar';
}
export const BODY_ZONE_K = { liver: 1.7, solar: 1.35, ribsL: 1.1, ribsR: 1.1, gut: 1.0 };
// delayed liver shutdown: 2-4 s after a solid liver shot (sooner/heavier
// when body wear is already up); returns delay s or 0 = no shutdown
export function liverDelay(imp, wear) {
  if (imp < 26 && !(wear > 0.4 && imp > 16)) return 0;
  return Math.max(2, Math.min(4, 4.2 - imp / 45 - wear * 1.2));
}
// ---- player arm-swing run: PHYSICAL alternating fore-aft hand swing drives
// locomotion speed. update(lFwd, rFwd, dt): hand offset along facing (m).
// Score 0..1 is continuous in measured swing SPEED (anti-phase hand velocity
// x amplitude x anti-phase purity), not a flip counter: swing your arms
// faster/wider and you run faster, ease off and you slow. Punching (one
// hand, or both together) has common-mode velocity as large as anti-phase,
// so purity crushes its score. Cadence is tracked for the leg rig/readout.
export function createArmSwing() {
  const S = { score: 0, phase: 0, amp: 0, swingSpeed: 0, cadence: 0, purity: 0 };
  let prevAnti = null, prevCommon = null, velE = 0, commonE = 0, lastFlip = -9, tNow = 0;
  function update(l, r, dt) {
    const h = Math.max(1e-4, Math.min(0.05, dt || 0.016));
    tNow += h;
    const anti = (l - r) / 2;                 // anti-phase component (running)
    const common = (l + r) / 2;               // common-mode (punching/reaching)
    if (prevAnti === null) { prevAnti = anti; prevCommon = common; }
    const vAnti = Math.abs(anti - prevAnti) / h;      // m/s of swing travel
    const vCommon = Math.abs(common - prevCommon) / h;
    prevAnti = anti; prevCommon = common;
    const k = Math.min(1, h * 7);             // ~140 ms velocity envelope
    velE += (vAnti - velE) * k;
    commonE += (vCommon - commonE) * k;
    const amp = Math.min(1, Math.abs(anti) / 0.26);
    S.amp += (amp - S.amp) * Math.min(1, h * 5);
    // purity: 1 = perfect alternation, ~0.5 = one hand only, 0 = both together
    S.purity = velE / (velE + commonE + 1e-6);
    S.swingSpeed = velE;
    if (Math.abs(anti) > 0.12) {
      const sg = Math.sign(anti);
      if (S.phase !== 0 && sg !== S.phase) {
        const half = tNow - lastFlip;         // half stride period
        if (half > 0.12 && half < 1.2) S.cadence = 0.5 / half;  // strides/s
        lastFlip = tNow;
      }
      S.phase = sg;
    }
    if (tNow - lastFlip > 0.9) S.cadence *= Math.exp(-h * 3);
    // target from real swing speed: a lazy 0.6 m/s sway barely moves you,
    // a hard 3+ m/s arm pump is a full sprint. Amplitude gates tiny fast
    // wrist wiggles; purity gates punching.
    const speedT = Math.max(0, Math.min(1, (velE - 0.45) / 2.35));
    const ampGate = Math.max(0, Math.min(1, (S.amp - 0.25) / 0.55));
    const purityGate = Math.max(0, Math.min(1, (S.purity - 0.58) / 0.34));
    const target = speedT * (0.25 + 0.75 * ampGate) * purityGate;
    // rise fast (responsive), fall a touch slower (stride glide, no lurch)
    const rate = target > S.score ? 5.5 : 2.6;
    S.score += (target - S.score) * Math.min(1, h * rate);
    if (S.score < 0.005 && target === 0) S.score = 0;
    return S.score;
  }
  return { S, update };
}
// score -> locomotion. Pure arm run (no stick): a real jog at half score,
// ~5.2 m/s sprint at full. Stick walk gets the same ceiling as a boost.
export const ARM_RUN_MAX = 5.2;
export function armSwingSpeed(score, stickSpeed = 0) {
  const s = Math.max(0, Math.min(1, score || 0));
  if (stickSpeed > 0) return stickSpeed * (1 + s * 1.75);
  return s < 0.16 ? 0 : 1.05 + (s - 0.16) / 0.84 * (ARM_RUN_MAX - 1.05);
}
