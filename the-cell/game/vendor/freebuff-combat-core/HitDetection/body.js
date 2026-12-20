// =====================================================================================
// body.js - the simulated body under the ragdoll: brain, nervous system, blood.
//
// This is the one place where damage is decided. doll.js only moves the body; this file
// says what an impact does to the man. Numbers come from the head-injury literature
// (see reports/trauma-research.md): a 12 ms knuckle contact to the chin of 2.5 kN is
// about 150 g and 7 krad/s^2, a basketball is 20-40 ms and soft, and concrete is 2-6 ms
// and gives the skull no time to slow down.
//
// Units: impulses in N*s, accelerations in g, angular speed in rad/s.
// =====================================================================================

import { bruiseGain, bruiseFade, bodyZone, BODY_ZONE_K, liverDelay } from './math.js';

// how sharp a contact is; a stiffer surface makes a shorter pulse and a higher peak
export const SURFACE = {
  glove: 0.45, knuckle: 1.0, palm: 0.5, elbow: 1.15, ball: 0.3, foot: 1.6,
  canvas: 0.35, asphalt: 2.4, concrete: 2.6, wood: 1.8, metal: 3.0, steel: 3.2,
  brick: 2.6, bat: 2.8, pipe: 3.0, weapon: 2.8, edge: 3.4, curb: 3.2
};

// a palm spreads the impact over ~20 ms and a wide area, so the brain sees far less
// peak acceleration than it does from a knuckle, even at the same hand speed
const CONTACT_MS = { glove: 22, knuckle: 12, palm: 18, elbow: 9, ball: 30, foot: 10, hard: 4, bat: 5, pipe: 4, weapon: 5, edge: 3 };
// INJURY: weapons; a hard ground or a wall counts as a slam
const WEAPON = { bat: 1, pipe: 1, weapon: 1 };
const HARD = { asphalt: 1, concrete: 1, brick: 1, metal: 1, steel: 1, wood: 1 };
// the joint a limb part hangs from, and the joint above it
const PART_JOINT = { uarmL: 'shL', uarmR: 'shR', farmL: 'elL', farmR: 'elR', handL: 'wrL', handR: 'wrR',
  thighL: 'hipL', thighR: 'hipR', shinL: 'knL', shinR: 'knR', footL: 'anL', footR: 'anR' };

const HEAD_MASS = 5.0;
const HEAD_I = 0.045;          // kg m^2 about the neck, a small sphere on a short lever
const BRAIN_KO = 0.9;          // concussion index that loses consciousness
const BRAIN_DEATH = 1.9;       // index where the skull and brain give up
const CONCUSSION_G = 45;       // below this the head takes it
const BLOOD_L = 5.2;           // litres

// ---------------------------------------------------------------- PART 2: brain signs
// Two real signs after a hard head impact, from the medical literature.
//
// FENCING RESPONSE (Hosseini & Lifshitz, Med Sci Sports Exerc 2009, PMC11421656):
//   at the moment of impact one arm extends and the other flexes, and the posture is
//   held against gravity while he falls. It lasted 2-16 s, mean 6.3 +/- 4.0 s, in 23 of 35
//   knockout videos. In the rat fluid-percussion model it appeared at moderate severity
//   (39/44 animals at 1.9 atm) and never at mild (0/19 at 1.1 atm), so it marks a
//   moderate-magnitude impact, not a small one.
//   Outcome: the NFL series of 57 cases found NO difference in recovery or severity
//   (Neurosurgery 2025, PMC12507125). So the longer daze below is a game choice, not a
//   medical claim, and it is commented as one.
//
// CONCUSSIVE SEIZURE (McCrory et al., BMJ 1997; McCrory & Berkovic, Sports Med 1998):
//   tonic stiffening then clonic jerks, starting within 2 s of the impact and usually over
//   in under a minute; about one per 70 concussions.
// OWNER RULE: this sign is only for REALLY bad knockouts. The fencing response needs a
// hard head impact, so the floor is 255 g of effective head acceleration (a clean chin
// shot is about 150-160 g here), and even then it is one KO in three at most. A moderate
// knockout never shows it. The rat model backs the idea of a severity floor: fencing
// appeared at 1.9 atm and never at 1.1 atm (Hosseini & Lifshitz 2009).
const SEIZE_G = 255;          // g. Below this the impact is not bad enough: no fencing, no seizure
const SEIZE_G_SPAN = 260;     // g above SEIZE_G that adds to the chance
const SEIZE_CHANCE_MAX = 0.45;// even a huge impact does not always do it
const CONVULSION_SHARE = 0.14;// of the responders; about 1 per 70 concussions overall
const SEIZE_MIN = 2, SEIZE_MAX = 16, SEIZE_MEAN = 6.3, SEIZE_SD = 4.0;

function gauss(rand = Math.random) {
  let u = 0, v = 0;
  while (u === 0) u = rand();
  while (v === 0) v = rand();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
function len(x, y, z) { return Math.hypot(x, y, z); }

// where on the face/head the contact landed, from the point in the head's own frame.
// The head mesh looks along its own -Z, the same way the body rig faces, so the face is
// at negative z and the back of the skull at positive z.
export function headZone(local) {
  const { x, y, z } = local;
  if (y < -0.095) return 'neck';          // INJURY: below the jaw line
  if (z > 0.02) return 'back';
  if (y > 0.045) return Math.abs(x) > 0.055 ? 'temple' : 'forehead';
  if (y < -0.045) return 'jaw';
  if (Math.abs(x) > 0.055) return 'cheek';
  // the eye sits off the centre line; the centre is the nose
  if (z < -0.07 && y > -0.01 && y < 0.035 && Math.abs(x) > 0.025) return x >= 0 ? 'eyeR' : 'eyeL';
  return 'nose';
}

export function createBodyModel(opts = {}) {
  // SEEDED RANDOM: every roll (bruise/cut/tooth/seizure) uses this source so a test or
  // an A/B comparison gets the same outcome twice: createBodyModel({ rand: rng(3) }).
  // Default stays Math.random for normal play. B.setRand(fn) swaps it at runtime.
  let RAND = typeof opts.rand === 'function' ? opts.rand : Math.random;
  const LETHAL = opts.lethal !== false;   // false in the main game (no death, long KO)
  // LETHAL defaults true so the pure body-model tests (and an optional ?lethal=1
  // test copy) keep fatal outcomes. The main VR game passes lethal:false: fatal
  // thresholds become a long knockout instead, so a beaten student never becomes
  // a permanently dead / unhittable body.
  const B = {
    setRand: (fn) => { RAND = typeof fn === 'function' ? fn : Math.random; },
    mass: opts.mass || 76,
    blood: BLOOD_L,
    conc: 0,            // concussion index, 0..2+
    rot: 0,             // remembered rotational load, rad/s
    coup: 0,            // memory of the worst single hit
    pain: 0,
    fatigue: 0,
    eye: { L: 0, R: 0 },// 0..1 damage, 1 is useless for now
    guardEye: 0,        // seconds left of holding the hurt eye
    sites: [],          // open wounds: {part, local:{x,y,z}, zone, rate L/s, kind, poured L}
    bruise: [],         // marks on the face: {zone, local:{x,y,z}, amount 0..1, r, deform 0..1, hits}
    soaked: 0,          // 0..1 blood in the clothes
    faceBlood: 0,       // 0..1 blood on the face
    state: 'ok',        // ok | dazed | ko | dead
    koT: 0,             // seconds left unconscious
    downT: 0,           // seconds left on the floor before trying to get up
    confusion: 0,       // blank stare after waking
    ataxia: 0,          // wobbly legs after waking
    seizure: null,      // PART 2: { kind:'fencing'|'convulsion', t, g, sev } after a hard KO
    dead: false,
    surface: opts.surface || 'asphalt',
    boxing: !!opts.boxing,   // gloved hands: softer, blunter, damage comes in rounds
    // INJURY: no health bar. Trauma builds per area and heals; past a line it turns
    // into a lasting injury that stays for the fight and changes how he moves.
    trauma: { nose: 0, neck: 0, ribsL: 0, ribsR: 0, gut: 0, skull: 0 },
    teeth: 28, skullCracked: false,
    injuries: [],       // {kind, area, side, sev 0..1, t, dir:{x,y,z}}
    joints: {},         // joint id -> {state: 'sprain'|'dislocated'|'broken', sev, dir}
    internal: 0,        // litres per second of hidden bleeding
    knockdowns: 0,
    marks: [],          // body bruises: {part, local:{x,y,z}, amount, age}
    wear: 0,                 // 0..1 accumulated blunt head damage
    bodyWear: 0,             // 0..1 accumulated body damage
    liverT: -1, liverSev: 0, // delayed liver shutdown countdown / severity
    liverDropT: 0,           // active double-over + knee buckle (s left)
    windT: 0,                // solar-plexus winded: guard down, gasping
    clutch: null,            // 'L'|'R'|null side he clutches
    kneeT: 0,                // took a knee from body damage
    events: []
  };

  function event(e) { B.events.push(e); return e; }

  // ---------------------------------------------------------------- damage intake
  // part: a doll body id. point: world position of the contact. j: impulse N*s.
  // surfaceName: what he was hit with or what he hit ('knuckle', 'ball', 'concrete'...)
  function hit(part, j, point, headLocal, surfaceName, info) {
    const surf = SURFACE[surfaceName] ?? 1;
    const contact = (CONTACT_MS[surfaceName] ?? (surf > 1.5 ? 4 : 12)) / 1000;
    const imp = Math.max(0, Math.min(200, j || 0));
    if (imp < 0.5) return null;

    const isHead = part === 'head';
    const isChest = part === 'chest' || part === 'pelvis';
    const dv = imp / (isHead ? HEAD_MASS : isChest ? 22 : 6);
    const g = (dv / contact) / 9.81 * surf;      // effective head acceleration in g

    // rotational load: the head snaps about the neck
    const lever = isHead ? 0.075 : 0.02;
    const omega = (imp * lever) / HEAD_I;        // rad/s, rough
    const rotNorm = omega / 40;                  // 40 rad/s is a heavy KO load

    B.pain = clamp(B.pain + imp / 130 + (g > 60 ? 0.1 : 0), 0, 1);
    B.fatigue = clamp(B.fatigue + imp / 700, 0, 1);

    const e = {
      t: 'hit', part, j: +imp.toFixed(1), g: Math.round(g), omega: Math.round(omega),
      surface: surfaceName, zone: null, cut: false, ko: false, death: false,
      sting: surfaceName === 'palm'
    };

    if (!isHead) {
      // BODY ZONES: liver / solar / ribs / gut describe local anatomy and injury.
      // They do not pick a fall: balance, tone and collapse come from the hit's
      // force, its angle and the man's current state (boxing wear included).
      let zk = 1;
      if (isChest) {
        const zone = bodyZone(part, info && info.local);
        e.zone = zone;
        zk = BODY_ZONE_K[zone] || 1;
        if (zone === 'liver') {
          const d = liverDelay(imp, B.bodyWear);
          if (d > 0 && B.liverT < 0) { B.liverT = d; B.liverSev = clamp(imp / 70 + B.bodyWear * 0.5, 0.4, 1.2); e.liver = d; }
        } else if (zone === 'solar' && imp > 22) {
          B.windT = Math.max(B.windT, 2.2 + imp / 35); e.wind = true;
        } else if ((zone === 'ribsL' || zone === 'ribsR')) {
          const tr = B.trauma[zone] + imp / 260;
          if (tr > 0.5) { B.clutch = zone === 'ribsL' ? 'L' : 'R'; e.clutch = B.clutch; }
        }
      }
      // cumulative body wear from any non-head blow; anatomy only scales how much
      // the local tissue takes, never a fixed reaction outcome.
      B.bodyWear = clamp(B.bodyWear + imp * (0.35 + 0.65 * zk) / 320, 0, 1);
      e.bodyWear = +B.bodyWear.toFixed(2);
      bodyInjury(part, imp, g, surfaceName, e, info);
      // gloved blows wear the whole body down. When the accumulated load and the
      // man's state cross the collapse line, the knees give or he goes out; the
      // same rule runs for every non-head contact, not one zone.
      if (B.boxing) {
        B.bodyWear = clamp(B.bodyWear + imp / 300, 0, 1);
        const stateLoad = imp * (0.45 + 0.55 * B.bodyWear) *
          (0.55 + 0.45 * (1 - B.fatigue));
        const dropChance = 0.25 + 0.55 * B.bodyWear + 0.20 * B.fatigue;
        if (!B.dead && B.state !== 'ko' && stateLoad > 20 && RAND() < dropChance) {
          const flat = B.bodyWear > 0.64 || stateLoad > 52;
          if (!flat) {
            B.kneeT = Math.max(B.kneeT, 1.4 + Math.min(1.4, stateLoad / 55));
            B.windT = Math.max(B.windT, 1.2 + B.bodyWear);
            B.pain = clamp(B.pain + 0.16 + 0.12 * B.bodyWear, 0, 1);
            e.knee = true;
            e.wind = true;
            event({ t: 'knee', zone: 'body', j: Math.round(imp) });
          } else {
            B.state = 'ko';
            B.koT = 4 + 8 * B.bodyWear + (stateLoad > 60 ? 4 : 0);
            B.downT = B.koT + 4;
            B.confusion = 5 + 3 * B.bodyWear;
            B.ataxia = 9 + 8 * B.bodyWear;
            B.pain = clamp(B.pain + 0.25 + 0.15 * B.bodyWear, 0, 1);
            e.ko = true;
            e.wind = true;
            e.bodyDrop = true;
            event({ t: 'ko', seconds: +B.koT.toFixed(1), zone: 'body', g: Math.round(g) });
          }
        }
      }
      B.events.push(e);
      return e;
    }

    // ------------------------------------------------------------ the head
    const zone = headZone(headLocal || { x: 0, y: 0, z: -0.08 });
    e.zone = zone;
    const face = zone !== 'back';
    let concAdd;
    if (B.boxing) {
      // a glove spreads the load over 22 ms and a wide pad: the peak is lower, so one
      // punch rarely ends it. The head still snaps about the neck, and the wear adds up.
      concAdd = clamp((g - 30) / 250, 0, 1) * 0.35 +
        clamp((omega - 25) / 80, 0, 1) * 0.45 +
        (zone === 'jaw' || zone === 'temple' ? 0.04 : 0);
      B.wear = clamp(B.wear + imp / 640, 0, 1);
      concAdd *= 0.72;
    } else {
      concAdd = clamp((g - CONCUSSION_G) / 260, 0, 1.1) * 0.55 +
        clamp((omega - 35) / 70, 0, 1) * 0.45 +
        (zone === 'jaw' || zone === 'temple' ? 0.05 : 0);
      if (surf >= 2) concAdd *= 1.8;      // the skull did not get time to slow down
    }
    B.conc = clamp(B.conc + concAdd * (0.75 + 0.5 * B.conc), 0, 3);
    headInjury(zone, imp, g, surf, surfaceName, e);
    if (zone === 'neck') { const nj = imp * (WEAPON[surfaceName] ? 2.4 : 1); if (nj > 70) e.snap = true; }
    B.rot = Math.max(B.rot, omega);
    B.coup = Math.max(B.coup, g);
    B.faceBlood = face ? B.faceBlood : B.faceBlood;

    // ------------------------------------------------------------ skin: cuts and blood
    // a hard, small contact splits skin; a ball mostly bruises
    const sharp = surf >= 0.9;
    // G13: in the ring a glove is blunt. Skin swells and bruises more than under a bare
    // knuckle, and it splits and bleeds less. Bare knuckle keeps its old numbers.
    const cutK = B.boxing ? 0.35 : 1;        // chance that a hit opens a cut
    const bleedK = B.boxing ? 0.55 : 1;      // litres per second from a new site
    const bruiseK = B.boxing ? 1.45 : 1;     // bruise and swell gain
    const cutChance = (sharp ? 0.55 : 0.08) * clamp((g - 55) / 140, 0, 1) * cutK;
    if (face && g > 55 && RAND() < cutChance) {
      const kind = zone === 'nose' ? 'nose' : zone === 'jaw' ? 'lip' : 'gash';
      addSite(Object.assign({ part: 'head', zone, kind,
        rate: (kind === 'nose' ? 0.0016 : 0.0038 + g / 90000) * bleedK }, siteFromZone(zone, headLocal)));
      e.cut = true;
      B.faceBlood = clamp(B.faceBlood + 0.35, 0, 1);
    } else if (face && (zone === 'nose') && g > 38) {
      // a nose that is not split still runs - from the nostril on the hit side,
      // and from both nostrils when it is really smashed
      addSite(Object.assign({ part: 'head', zone, kind: 'nose', rate: 0.0012 * bleedK }, siteFromZone(zone, headLocal)));
      if (g > 110) addSite(Object.assign({ part: 'head', zone: 'nose2', kind: 'nose', rate: 0.0009 * bleedK }, siteFromZone('nose2', headLocal)));
      e.cut = true; e.nostril = true;
    }
    // mouth blood: a hard lip/jaw shot splits the lip / bloodies the mouth at the
    // hit point on the mouth line, separate from any cheek gash
    if (face && (zone === 'lip' || zone === 'jaw') && g > 48) {
      addSite(Object.assign({ part: 'head', zone: 'mouth', kind: 'mouth',
        rate: (0.0016 + g / 60000) * bleedK }, siteFromZone('mouth', headLocal)));
      e.mouth = true;
      B.faceBlood = clamp(B.faceBlood + 0.25, 0, 1);
    }

    // ------------------------------------------------------------ bruising and swelling
    // the skin remembers. A second hit on the same spot is worse than the first, and
    // after enough of them the face deforms: it swells, an eyelid closes, the nose bends.
    const br = addBruise(zone, headLocal, g, surf, omega, bruiseK);
    if (br) {
      e.bruise = +br.amount.toFixed(2);
      e.swell = !!br.crossed;
      // NEW: a badly swollen bruise hit again splits open down the middle and pours
      // count only the hits that land on a spot that is ALREADY swollen
      if (br.wasSwollen && g > 22) br.onSwollen = (br.onSwollen || 0) + 1;
      if (br.crossed) br.wasSwollen = true;
      if (br.onSwollen >= 3 && !br.split) {
        br.split = true;
        const s = addSite({ part: 'head', zone, kind: 'split',
          rate: (0.006 + 0.004 * br.deform) * bleedK,
          local: { x: br.local.x, y: br.local.y, z: br.local.z } });
        s.kind = 'split';
        e.split = true;
        e.cut = true;
        B.faceBlood = clamp(B.faceBlood + 0.5, 0, 1);
      }
    }

    // NEW (placeholder): teeth. A hard mouth impact (floor, wall, weapon) or a very heavy
    // bare-knuckle shot to the mouth knocks teeth out. The page throws them.
    // THE CELL sets opts.teethManaged and runs its per-tooth system in src/teeth.js instead.
    if (!opts.teethManaged && (zone === 'jaw' || zone === 'lip') && B.teeth > 0 &&
        ((surf >= 2 && g > 110) || (!B.boxing && g > 170))) {
      const n = Math.min(B.teeth, 1 + Math.floor(RAND() * (g > 220 ? 3 : 2)));
      B.teeth -= n;
      e.teeth = n;
      addSite(Object.assign({ part: 'head', zone: 'mouth', kind: 'mouth', rate: 0.003 }, siteFromZone('mouth', headLocal)));
      e.cut = true;
    }

    // ------------------------------------------------------------ the eye
    if (zone === 'eyeL' || zone === 'eyeR') {
      const side = zone === 'eyeR' ? 'R' : 'L';
      B.eye[side] = clamp(B.eye[side] + (sharp ? 0.55 : 0.3) * clamp((g - 30) / 120, 0.2, 1), 0, 1);
      B.guardEye = Math.max(B.guardEye, sharp ? 3.2 : 1.6);
      e.eye = side;
      e.squint = Math.round(B.eye[side] * 100);
    }

    // ------------------------------------------------------------ unconscious
    // A knockout is decided by the load (linear g and rotational omega) and the
    // brain's current concussion, not by which patch of the skull was touched.
    // 158 g bare-knuckle / 200 g gloved are the uniform one-shot lines; the
    // concussion build still puts him out at its own threshold.
    const oneShot = B.boxing
      ? (g >= 200 || omega >= 85)
      : ((g >= 158 && surf >= 1) || g >= 290);
    const koNow = B.conc >= BRAIN_KO * (B.boxing ? 1 - 0.55 * B.wear : 1) || oneShot;
    if (koNow && !B.dead && B.state !== 'ko') {
      B.state = 'ko';
      // most knockouts are seconds; a bad one is a minute or more
      const sev = clamp((B.conc - BRAIN_KO) / 1.0, 0, 1);
      B.koT = (B.boxing ? 4.5 : 3.5) + sev * (B.boxing ? 26 : 55) + (g > 180 ? 30 : 0);
      B.downT = B.koT + 2 + sev * 6;
      B.confusion = 4 + sev * 14;
      B.ataxia = 8 + sev * 40;
      e.ko = true;
      event({ t: 'ko', seconds: +B.koT.toFixed(1), g: Math.round(g), zone });
      // PART 2: the fencing response and the concussive seizure start AT the impact, before
      // he lands, so they are rolled here and not on the floor.
      const sz = maybeSeize(g, e);
      if (sz) {
        // the seizure case stays under longer in the game. Human recovery data show no
        // difference (NFL, 57 cases, PMC12507125); the preclinical model does call it a
        // worse injury, and a man who is rigid on the floor is out for longer here.
        B.koT += sz.t;
        B.downT = B.koT + 2 + sev * 6;
        B.confusion += sz.t * 0.6;
        B.ataxia += sz.t * 0.5;
      }
    }

    // ------------------------------------------------------------ death
    // only the skull on a hard surface, or a hit the brain cannot survive.
    // Non-lethal play (the main game): the same threshold is a long KO with a
    // guaranteed recovery, never a dead / permanently unhittable body.
    const skullOnHard = surf >= 2.0 && g >= 220;
    const brainTooFar = B.conc >= BRAIN_DEATH;
    if (!B.dead && (skullOnHard || brainTooFar)) {
      if (LETHAL) {
        B.dead = true;
        B.state = 'dead';
        B.koT = Infinity;
        B.downT = Infinity;
        e.death = true;
        if (face) addSite(Object.assign({ part: 'head', zone, kind: 'gash', rate: 0.006 }, siteFromZone(zone)));
        event({ t: 'death', cause: skullOnHard ? 'head on ' + surfaceName : 'brain injury', g: Math.round(g) });
      } else {
        B.state = 'ko';
        B.koT = Math.max(B.koT, 35);
        B.downT = B.koT + 6;
        B.confusion = Math.max(B.confusion, 14);
        B.conc = Math.min(B.conc, BRAIN_DEATH * 0.92);
        e.ko = true;
        event({ t: 'ko', seconds: +B.koT.toFixed(1), g: Math.round(g), zone, severe: true });
      }
    }

    B.events.push(e);
    return e;
  }

  // ---------------------------------------------------------------- INJURY
  function injure(kind, area, side, sev, dir, e) {
    let inj = B.injuries.find((i) => i.kind === kind && i.area === area);
    if (inj) { inj.sev = clamp(Math.max(inj.sev, sev) + 0.1, 0, 1); }
    else { inj = { kind, area, side: side || 0, sev: clamp(sev, 0, 1), t: 0, dir: dir || null }; B.injuries.push(inj); }
    if (e) { e.injury = e.injury || []; e.injury.push(kind); }
    event({ t: 'injury', kind, area, side: side || 0, sev: +inj.sev.toFixed(2) });
    return inj;
  }
  // a joint hurt: 'sprain' < 'dislocated' < 'broken'. dir is the way the bone went
  const JRANK = { sprain: 1, dislocated: 2, broken: 3 };
  function hurtJoint(joint, state, sev, dir, e) {
    const old = B.joints[joint];
    if (old && JRANK[old.state] >= JRANK[state]) { old.sev = clamp(old.sev + sev * 0.3, 0, 1); return old; }
    B.joints[joint] = { state, sev: clamp(sev, 0, 1), dir: dir ? { x: dir.x, y: dir.y, z: dir.z } : null, t: 0 };
    B.pain = clamp(B.pain + (state === 'sprain' ? 0.25 : 0.6), 0, 1);
    if (e) { e.joint = joint; e.jointState = state; }
    event({ t: 'joint', joint, state, sev: +sev.toFixed(2), dir: dir || null });
    return B.joints[joint];
  }
  function bleedInside(rate, area, e) {
    B.internal = Math.min(0.004, B.internal + rate);
    injure('internal', area, 0, clamp(B.internal / 0.002, 0.2, 1), null, e);
  }

  // body parts: ribs, gut, joints. dir/side ride in on opts.dir from the caller
  function bodyInjury(part, imp, g, surfaceName, e, info) {
    const weapon = !!WEAPON[surfaceName], hard = !!HARD[surfaceName];
    const k = weapon ? 2.6 : hard ? 1.6 : B.boxing ? 0.55 : 1;
    const dir = info && info.dir ? info.dir : null;
    const side = info && info.side ? info.side : 0;
    const mk = addMark(part, info && info.local, imp * k);
    if (mk && (part === 'chest' || part === 'pelvis')) { mk.dent = Math.min(1, imp / 80); mk.dentAge = 0; e.dent = mk.dent; }
    if (mk) e.mark = +mk.amount.toFixed(2);
    if (part === 'chest' || part === 'pelvis') {
      const area = part === 'pelvis' ? 'gut' : side >= 0 ? 'ribsL' : 'ribsR';
      B.trauma[area] = clamp(B.trauma[area] + imp * k / 260, 0, 2);
      if (area !== 'gut' && (B.trauma[area] > 1 || imp * k > 120)) {
        const inj = injure('ribs', area, side, (B.trauma[area] - 0.6) * 0.8 + (weapon ? 0.3 : 0), dir, e);
        if (inj.sev > 0.7 || weapon && imp > 40) bleedInside(0.0004 + 0.0006 * inj.sev, area, e);
        e.crack = true;
        // PART 3 broken rib: the crack is one event, with the side, so the sound layer can
        // play it and the behaviour layer can make him hold that side. Only the first
        // break of a given rib cracks: the tissue keeps reporting trauma after it.
        e.ribSide = area === 'ribsL' ? 'L' : 'R';
        if (!inj.cracked) {
          inj.cracked = true;
          event({ t: 'ribcrack', area, side: e.ribSide, sev: +inj.sev.toFixed(2) });
        }
      }
      if (area === 'gut' && (B.trauma.gut > 1.2 || weapon && imp > 50)) bleedInside(0.0005, 'gut', e);
    }
    const joint = PART_JOINT[part];
    if (joint) {
      const key = 'j_' + joint;
      B.trauma[key] = clamp((B.trauma[key] || 0) + imp * k / 140, 0, 3);
      const t = B.trauma[key];
      // knees and elbows go first, shoulders dislocate, the rest sprain or snap
      // FIX random breaks (Dec 14 headset): cumulative trauma used to break the joint
      // once t * frail passed 3.4, and trauma barely decays (0.004/s), so ~13 ordinary
      // punches to the same forearm over a long fight snapped the elbow out of nowhere
      // with no torque on it. Bare-hand hits now cap at a sprain, however many land.
      // A break needs a real mechanism in THIS hit: a deliberate technique (surface
      // 'joint', the arm-behind jerk -- which before only added trauma and often did
      // not break anything at all), a heavy object/weapon, or a huge hard-surface slam.
      const frail = /^(kn|el)/.test(joint) ? 1.25 : /^(an|wr)/.test(joint) ? 1.1 : 0.85;
      const heavyObj = weapon || /^(brick|rock|chair)$/.test(surfaceName || '');
      const technique = surfaceName === 'joint';
      if (technique && imp >= 35 || heavyObj && imp * frail > 55 || hard && imp > 110) {
        const state = technique && imp < 55 ? 'dislocated'
          : /^sh|^hip/.test(joint) && !heavyObj ? 'dislocated' : 'broken';
        hurtJoint(joint, state, clamp(imp / 60, 0.4, 1), dir, e);
        e.snap = true;
      } else if (t * frail > 1.5) {
        hurtJoint(joint, 'sprain', t / 3, dir, e);
      }
    }
  }

  // PART 2: the fencing response and the concussive seizure. Called once, at the KO.
  function maybeSeize(g, e) {
    if (g < SEIZE_G) return null;                    // a mild impact does not do this
    // a moderate impact starts the chance, a bigger one raises it (rat model: 39/44 at
    // 1.9 atm, 0/19 at 1.1 atm)
    const chance = Math.min(SEIZE_CHANCE_MAX, (g - SEIZE_G) / SEIZE_G_SPAN);
    if (RAND() >= chance) return null;
    const kind = RAND() < CONVULSION_SHARE ? 'convulsion' : 'fencing';
    // held 2-16 s, mean 6.3 +/- 4.0 s
    const t = clamp(SEIZE_MEAN + SEIZE_SD * gauss(RAND), SEIZE_MIN, SEIZE_MAX);
    const rec = { kind, t: +t.toFixed(1), g: Math.round(g), sev: +clamp(0.55 + g / 600, 0.4, 1).toFixed(2) };
    B.seizure = rec;
    // it counts as a severe brain injury, so his reaction time, stepping and recovery are
    // all worse after it (dopamine.js vitals() reads the brain injuries)
    B.injuries.push({ kind: 'brain', area: 'head', side: 0, sev: rec.sev, t: 0, dir: null, seizure: kind });
    e.seizure = kind;
    e.seizureT = rec.t;
    event({ t: 'seizure', kind, seconds: rec.t, g: Math.round(g) });
    return rec;
  }

  function headInjury(zone, imp, g, surf, surfaceName, e) {
    const weapon = !!WEAPON[surfaceName], hard = !!HARD[surfaceName];
    if (zone === 'nose') {
      B.trauma.nose = clamp(B.trauma.nose + imp / (B.boxing ? 260 : 120) * (weapon ? 2.5 : 1), 0, 2);
      if (B.trauma.nose > 1) { injure('nose', 'nose', 0, B.trauma.nose - 0.6, null, e); e.crack = true; }
    }
    if (zone === 'neck') {
      B.trauma.neck = clamp(B.trauma.neck + imp / 90 * (weapon ? 2.5 : 1), 0, 2);
      B.pain = clamp(B.pain + 0.2, 0, 1);
      e.choke = true;
      if (B.trauma.neck > 0.9) injure('neck', 'neck', 0, B.trauma.neck - 0.5, null, e);
    }
    // small clacks of the skull on a hard floor add up; so does a weapon to the head
    if (hard || weapon) {
      B.trauma.skull = clamp(B.trauma.skull + (hard ? 0.18 : 0.4) + g / 600, 0, 3);
      // NEW: the scalp splits and the skull cracks once the trauma is bad enough
      if (!B.skullCracked && B.trauma.skull > 1.2) {
        B.skullCracked = true;
        e.skullCrack = true;
        const z = zone === 'back' ? 'back' : 'forehead';
        addSite(Object.assign({ part: 'head', zone: z, kind: 'gash', rate: 0.005 }, siteFromZone(z)));
        e.cut = true;
      }
      if (B.trauma.skull > 1 || g > 180) {
        injure('brain', 'head', 0, B.trauma.skull / 2, null, e);
        if (B.trauma.skull > 1.6) bleedInside(0.0004, 'head', e);
      }
    }
  }

  // he hit the ground hard enough to count as going down
  function knockdown() {
    B.knockdowns++;
    if (B.knockdowns >= 3) injure('brain', 'head', 0, 0.25 * (B.knockdowns - 2), null, null);
  }

  // body bruises: a blunt mark per spot that darkens, then ages red -> purple -> green
  // and fades (combat.js bruiseTint/bruiseFade; character.js paints B.marks).
  // local is the contact in the part's own frame, so the mark sits where he was hit.
  function addMark(part, local, force) {
    const sev = clamp((force - 6) / 62, 0, 1);
    if (sev <= 0.02) return null;
    const lp = local || { x: 0, y: 0, z: -0.08 };
    let m = B.marks.find((x) => x.part === part && Math.hypot(x.local.x - lp.x, x.local.y - lp.y, x.local.z - lp.z) < 0.07);
    if (!m) {
      if (B.marks.length >= 24) {
        // keep the worst marks: drop the faintest to make room
        B.marks.sort((a, b) => b.amount - a.amount);
        B.marks.length = 23;
      }
      m = { part, local: { x: +lp.x.toFixed(3), y: +lp.y.toFixed(3), z: +lp.z.toFixed(3) },
        amount: 0, age: 0, r: 0.04, hits: 0 };
      B.marks.push(m);
    }
    m.hits = (m.hits || 0) + 1;
    m.amount = clamp(m.amount + bruiseGain(sev, m.hits, m.amount), 0, 1);
    m.age = Math.min(m.age, 4);          // a fresh hit on an old mark bleeds red again
    m.r = 0.04 + 0.055 * m.amount;
    return m;
  }

  // what hurts, worst first, for the behaviour layer: where to hold, how to move
  function hurts() {
    const list = [];
    for (const i of B.injuries) list.push({ area: i.area, kind: i.kind, sev: i.sev, side: i.side });
    for (const j in B.joints) list.push({ area: j, kind: 'joint:' + B.joints[j].state, sev: B.joints[j].sev, dir: B.joints[j].dir });
    if (B.sites.length) list.push({ area: 'face', kind: 'bleeding', sev: clamp(B.faceBlood, 0.2, 1) });
    return list.sort((a, b) => b.sev - a.sev);
  }

  // situational bleed points: blood comes from the NOSTRIL under the nose (side of
  // the hit), not the nose tip; mouth blood comes from the lip/mouth line where he
  // was hit, not a fixed cheek point. local = contact in head frame when known.
  function siteFromZone(zone, local) {
    const lx = local ? local.x : 0;
    if (zone === 'nose' || zone === 'nose2') {
      const side = zone === 'nose2' ? (lx >= 0 ? -1 : 1) : (lx >= 0 ? 1 : -1);
      return { local: { x: 0.013 * side, y: -0.021, z: -0.090 } };   // nostril, under the tip
    }
    if (zone === 'lip' || zone === 'mouth') {
      return { local: { x: clamp(lx * 0.65, -0.032, 0.032), y: -0.052, z: -0.088 } };
    }
    const s = {
      nose: { x: 0.013, y: -0.021, z: -0.090 },
      lip: { x: 0, y: -0.052, z: -0.088 },
      mouth: { x: 0, y: -0.052, z: -0.088 },
      jaw: { x: 0.04, y: -0.06, z: -0.085 },
      forehead: { x: 0.02, y: 0.075, z: -0.075 },
      temple: { x: 0.085, y: 0.045, z: -0.045 },
      cheek: { x: 0.07, y: -0.01, z: -0.08 },
      eyeL: { x: -0.045, y: 0.015, z: -0.095 },
      eyeR: { x: 0.045, y: 0.015, z: -0.095 },
      back: { x: 0, y: 0.05, z: 0.09 },
      neck: { x: 0.03, y: -0.12, z: -0.04 }
    };
    return { local: s[zone] || s.forehead };
  }

  // A blunt contact on the same place again and again leaves a mark. The spot keeps the
  // first contact point and grows from there, so the renderer can dent and tint the face
  // near it. A glove bruises more than a knuckle, which often cuts instead.
  const BRUISE_ZONE = {
    nose: 1.15, lip: 1.05, eyeL: 1.2, eyeR: 1.2, cheek: 1.0,
    jaw: 1.0, temple: 0.95, forehead: 0.8, back: 0.45, neck: 0.9
  };

  function addBruise(zone, local, g, surf, omega, gain = 1) {
    const soft = surf <= 0.6;
    // a glove has a low peak g but still rocks the head: the swing load counts too
    // G13: gain > 1 is the ring, where a padded glove leaves a heavier mark
    const base = (clamp((g - 18) / 90, 0, 1) * 0.55 + clamp((omega - 20) / 60, 0, 1) * 0.75) *
      (soft ? 1 : 0.85) * (BRUISE_ZONE[zone] ?? 1) * gain;
    if (base < 0.02) return null;
    let lp = local || { x: 0, y: 0, z: -0.09 };
    // black eye by hit point: a shot landing on/near the eye socket bruises AROUND
    // the eye (blood pools in the loose lid tissue), so the mark centre snaps most
    // of the way to that socket and the zone becomes the eye - a cheek hit 2 cm
    // under the eye still blacks it, a jaw hit does not
    const eyeC = { x: lp.x >= 0 ? 0.045 : -0.045, y: 0.015, z: -0.092 };
    const eyeD = Math.hypot(lp.x - eyeC.x, lp.y - eyeC.y, lp.z - eyeC.z);
    if (((zone === 'eyeL' || zone === 'eyeR' || zone === 'cheek' || zone === 'temple') ||
        (zone === 'nose' && Math.abs(lp.x) > 0.04)) && eyeD < 0.058) {
      const k = zone === 'eyeL' || zone === 'eyeR' ? 0.62 : 0.5;
      lp = { x: lp.x + (eyeC.x - lp.x) * k, y: lp.y + (eyeC.y - lp.y) * k, z: lp.z + (eyeC.z - lp.z) * k };
      zone = lp.x >= 0 ? 'eyeR' : 'eyeL';
    }
    let s = B.bruise.find((b) => b.zone === zone ||
      Math.hypot(b.local.x - lp.x, b.local.y - lp.y, b.local.z - lp.z) < 0.035);
    if (!s) {
      if (B.bruise.length >= 12) return null;
      s = {
        zone, local: { x: +lp.x.toFixed(3), y: +lp.y.toFixed(3), z: +lp.z.toFixed(3) },
        amount: 0, hits: 0, r: 0.042, deform: 0, crossed: false, age: 0
      };
      B.bruise.push(s);
    }
    s.hits++;
    // the tissue is already hurt: the same spot so soon after hurts more, and a
    // solid punch shows at once (combat.js bruiseGain; the old 0.10+ gain was
    // invisible on a first hit in the headset)
    s.amount = clamp(s.amount + bruiseGain(clamp(base, 0, 1), s.hits, s.amount) * Math.min(1.3, gain), 0, 1);
    s.age = Math.min(s.age || 0, 4);     // fresh blood in an old bruise reads red again
    // 2 cm at the first hit, 5 cm when it is bad; a glove spreads it a little wider
    const wide = (gain > 1 ? 0.030 : 0.026) * (zone === 'eyeL' || zone === 'eyeR' ? 1.35 : 1);
    s.r = 0.022 + wide * s.amount;
    const before = s.deform;
    // G13: in the ring the swelling starts sooner and rises further for the same mark
    s.deform = gain > 1
      ? clamp((s.amount - 0.28) / 0.52, 0, 1)
      : clamp((s.amount - 0.30) / 0.55, 0, 1);
    s.crossed = before < 0.4 && s.deform >= 0.4;
    return s;
  }

  function addSite(site) {
    // one open wound per zone, the worst one wins
    const old = B.sites.find((s) => s.zone === site.zone);
    if (old) { old.rate = Math.max(old.rate, site.rate); return old; }
    const s = Object.assign({ poured: 0, t: 0, kind: 'gash', part: 'head' }, site);
    B.sites.push(s);
    return s;
  }

  // a knife or a sharp edge: a long cut that keeps running
  function cut(part, zone, depth = 1) {
    const s = addSite(Object.assign({ part, zone, kind: 'knife',
      rate: 0.004 + 0.006 * clamp(depth, 0, 1) }, siteFromZone(zone)));
    s.kind = 'knife';
    event({ t: 'cut', part, zone, rate: s.rate });
    return s;
  }

  // ---------------------------------------------------------------- time
  function update(dt) {
    // bleeding: each site pours until it clots
    let lost = 0;
    for (const s of B.sites) {
      s.t += dt;
      // clotting: the rate falls off over 20-90 s, a knife cut keeps going
      const clot = s.kind === 'knife' ? 0.35 : Math.max(0, 1 - s.t / (25 + 60 * (1 - B.soaked)));
      const rate = s.rate * clot;
      const pour = rate * dt;
      s.poured += pour;
      lost += pour;
      s.rateNow = rate;
    }
    // INJURY: internal bleeding drains blood with no drops to show it, and slows
    if (B.internal > 0) {
      B.blood = Math.max(0, B.blood - B.internal * dt);   // not in the clothes, not on the face
      B.internal = Math.max(0, B.internal - dt * 0.000004);
      B.fatigue = clamp(B.fatigue + dt * B.internal * 4, 0, 1);
      B.pain = clamp(B.pain + dt * B.internal * 8, 0, 1);
    }
    for (const k in B.trauma) B.trauma[k] = Math.max(0, B.trauma[k] - dt * 0.004);  // the tissue settles
    for (const i of B.injuries) { i.t += dt; if (i.kind !== 'internal') i.sev = Math.max(0.15, i.sev - dt * 0.0015); }
    for (const k in B.joints) { const j = B.joints[k]; j.t += dt; if (j.state === 'sprain') { j.sev -= dt * 0.006; if (j.sev <= 0) delete B.joints[k]; } }
    // bruises age red -> purple -> yellow-green and fade out over minutes
    // (combat.js bruiseFade); a faded mark is removed so the skin clears
    for (let i = B.marks.length - 1; i >= 0; i--) {
      const m = B.marks[i];
      m.age += dt; m.amount = bruiseFade(m.amount, m.age, dt);
      if (m.amount <= 0.01) B.marks.splice(i, 1);
    }
    for (let i = B.bruise.length - 1; i >= 0; i--) {
      const b = B.bruise[i];
      b.age = (b.age || 0) + dt;
      b.amount = bruiseFade(b.amount, b.age, dt);
      b.deform = clamp((b.amount - 0.30) / 0.55, 0, 1);
      if (b.amount <= 0.01) B.bruise.splice(i, 1);
    }
    if (lost > 0) {
      B.blood = Math.max(0, B.blood - lost);
      B.soaked = clamp(B.soaked + lost * 0.55, 0, 1);
      if (B.sites.some((s) => s.zone !== 'nose')) B.faceBlood = clamp(B.faceBlood + lost * 0.9, 0, 1);
    }

    // blood pressure: pale, weak, then out, then dead
    if (!B.dead) {
      if (B.blood < 2.6 && B.state !== 'ko') {
        B.state = 'ko'; B.koT = Math.max(B.koT, 8); B.downT = Math.max(B.downT, 10); B.confusion = 8;
        event({ t: 'shock', blood: +B.blood.toFixed(2) });
      }
      if (B.blood < 1.9) {
        if (LETHAL) {
          B.dead = true; B.state = 'dead'; B.koT = Infinity; B.downT = Infinity;
          event({ t: 'death', cause: 'blood loss' });
        } else {
          // main game: severe blood loss = very long knock-out, never death
          B.blood = Math.max(1.9, B.blood);
          if (B.state !== 'ko') { B.state = 'ko'; B.confusion = Math.max(B.confusion, 10); }
          B.koT = Math.max(B.koT || 0, 30); B.downT = Math.max(B.downT || 0, 36);
        }
      }
    }

    // consciousness
    if (B.state === 'ko') {
      B.koT -= dt;
      B.downT -= dt;
      if (B.koT <= 0 && !B.dead) {
        B.state = 'dazed';
        event({ t: 'wake', confusion: +B.confusion.toFixed(1) });
      }
    } else if (B.state === 'dazed') {
      B.confusion -= dt;
      if (B.confusion <= 0) { B.state = 'ok'; event({ t: 'recovered' }); }
    }
    if (B.ataxia > 0) B.ataxia -= dt;
    // delayed liver shutdown lands: involuntary double-over, legs buckle,
    // often a knee, guard gone while it lasts
    if (B.liverT > 0) { B.liverT -= dt;
      if (B.liverT <= 0) { B.liverT = -1; B.liverDropT = 2.4 * B.liverSev;
        B.kneeT = Math.max(B.kneeT, 1.8); B.clutch = 'R';
        B.pain = clamp(B.pain + 0.35, 0, 1); B.fatigue = clamp(B.fatigue + 0.18, 0, 1);
        event({ t: 'liverdrop', sev: +B.liverSev.toFixed(2) }); } }
    if (B.liverDropT > 0) B.liverDropT -= dt;
    if (B.windT > 0) B.windT -= dt;
    if (B.kneeT > 0) B.kneeT -= dt;
    if (B.liverDropT <= 0 && B.windT <= 0 && B.trauma.ribsL < 0.4 && B.trauma.ribsR < 0.4) B.clutch = null;
    if (B.guardEye > 0) B.guardEye -= dt;
    for (const k of ['L', 'R']) if (B.eye[k] > 0) B.eye[k] = Math.max(0, B.eye[k] - dt * 0.012);

    // the brain slowly clears, but never below a floor while concussed
    B.conc = Math.max(0, B.conc - dt * 0.0025);
    B.pain = Math.max(0, B.pain - dt * 0.06);
    B.fatigue = Math.max(0, B.fatigue - dt * 0.008);
    B.wear = Math.max(0, B.wear - dt * 0.0035);
    B.bodyWear = Math.max(0, B.bodyWear - dt * 0.005);
    B.rot = Math.max(0, B.rot - dt * 3);
    return B.events.length ? B.events.splice(0) : null;
  }

  // what the body wants the doll to do, each tick
  function drive() {
    if (B.dead) return { phase: 'dead' };
    if (B.state === 'ko') return { phase: 'ko' };
    if (B.state === 'dazed') return { phase: 'dazed', ataxia: B.ataxia > 0 };
    return { phase: 'ok', guardEye: B.guardEye > 0 ? (B.eye.L > B.eye.R ? 'L' : 'R') : null };
  }

  function occluded() {
    // vision: one bad eye dims the picture, both bad nearly blind
    return clamp(0.5 * B.eye.L + 0.5 * B.eye.R + (B.conc > 0.5 ? 0.15 : 0), 0, 0.9);
  }

  function state() {
    return {
      state: B.state, dead: B.dead, conc: +B.conc.toFixed(2), pain: +B.pain.toFixed(2),
      blood: +B.blood.toFixed(2), soaked: +B.soaked.toFixed(2), sites: B.sites.length,
      eyeL: +B.eye.L.toFixed(2), eyeR: +B.eye.R.toFixed(2), koT: +Math.min(999, B.koT).toFixed(1),
      ataxia: +Math.max(0, B.ataxia).toFixed(1), coup: Math.round(B.coup),
      seizure: B.seizure ? B.seizure.kind : null,
      wear: +B.wear.toFixed(2), bodyWear: +B.bodyWear.toFixed(2),
      bruise: B.bruise.length, marks: B.marks.length,
      bruiseAmt: +B.bruise.reduce((m, b) => Math.max(m, b.amount), 0).toFixed(2),
      markAmt: +B.marks.reduce((m, b) => Math.max(m, b.amount), 0).toFixed(2),
      internal: +(B.internal * 1000).toFixed(2),
      injuries: B.injuries.map((i) => i.kind + ':' + i.area + ':' + i.sev.toFixed(2)),
      joints: Object.keys(B.joints).map((k) => k + ':' + B.joints[k].state),
      swell: +B.bruise.reduce((m, b) => Math.max(m, b.deform), 0).toFixed(2)
    };
  }

  // FAILURE 6 / Euphoria rule D: the one definition of strength and health, from the
  // injury model. The behaviour layer adds its own short-term daze on top; nothing else
  // should invent its own numbers, and KO chance must never read these.
  function vitals() {
    let brain = 0;
    for (const i of B.injuries) if (i.kind === 'brain') brain = Math.max(brain, i.sev);
    const strength = clamp(1 - 0.6 * B.fatigue - 0.3 * B.pain - 0.25 * Math.min(1, brain), 0.15, 1);
    const health = clamp(1 - 0.7 * B.conc - 0.5 * brain - 0.3 * (1 - B.blood / BLOOD_L), 0, 1);
    return { strength, health };
  }

  // Deterministic body reset: clears trauma, fractures/joints, blood states and
  // temporary timers. The caller re-enables the ragdoll PD drives after this.
  function reset() {
    B.blood = BLOOD_L; B.conc = 0; B.rot = 0; B.coup = 0; B.pain = 0; B.fatigue = 0;
    B.eye.L = 0; B.eye.R = 0; B.guardEye = 0;
    B.sites.length = 0; B.bruise.length = 0; B.marks.length = 0;
    B.soaked = 0; B.faceBlood = 0;
    B.state = opts.initialState || 'ok'; B.koT = 0; B.downT = 0; B.confusion = 0; B.ataxia = 0;
    B.seizure = null; B.dead = false;
    for (const k in B.trauma) B.trauma[k] = 0;
    B.teeth = 28; B.skullCracked = false;
    B.injuries.length = 0; B.joints = {}; B.internal = 0; B.knockdowns = 0;
    B.wear = 0; B.bodyWear = 0;
    B.liverT = -1; B.liverSev = 0; B.liverDropT = 0; B.windT = 0; B.clutch = null; B.kneeT = 0;
    B.events.length = 0;
    return B;
  }

  return { B, hit, cut, update, drive, occluded, state, addSite, SURFACE, hurtJoint, injure, knockdown, hurts, vitals, reset };
}

// the surface a body lands on in each arena
export function arenaSurface(name) {
  return name === 'ring' ? 'canvas' : 'asphalt';
}
