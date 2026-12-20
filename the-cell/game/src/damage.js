// damage.js — research-based trauma model for THE CELL.
//
// Sources used for the numbers (see ANATOMY.md "Trauma model"):
//  - Punch: 2.6 kg effective mass, 6-8 m/s, 26 ms contact, ~19 N*s impulse, 0.7-1.5 kN peak
//    (PMC8036214 untrained adults: 1.52 kN, 7.7 m/s, 19.6 N*s, 26 ms).
//  - Hammer: 1.35 kg effective mass, bone contact ~4 ms with e=0.4 (4.5-14 kN measured for
//    0.3-1.5 kg hammers, Ramsthaler 2019), soft-tissue contact ~11 ms; absorbed energy ~57 %.
//  - Knife: mean thrust 5.8 m/s, 36 J, ~150 N unrestrained peak; rib 0.9-1.2 kN; clean cut = no
//    bruise, hilt mark only on full insertion; skin entry slit ~ blade width - 2 mm.
//  - Bruising thresholds: ~6.5 J absorbed (Desmoulin & Anderson 2011); punch bruise ~8 x 5 cm
//    (Yukawa); hammer bruise <= striker face, doughnut with central sparing (Black 2019);
//    palms/soles/scalp bruise poorly; eyelid/orbit excluded by request.
//  - Bleeding: arterial 3-6 mL/s with pulse (femoral ~350 mL/min), capillary ooze 0.03-0.1 mL/s,
//    deep muscle stab ~0.25 mL/s, heart/lung/liver mostly bleed inward with a smaller external
//    welling stream; small wounds clot in 2-7 min, big/arterial wounds do not.

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

export const WEAPONS = {
  knife: { id: 'knife', name: 'Kitchen knife', massKg: 0.22, effMassKg: 2.0, bladeLengthM: 0.25, bladeWidthM: 0.032,
           desc: '0.22 kg · 25 cm chef knife' },
  hammer: { id: 'hammer', name: 'Hammer', massKg: 1.15, effMassKg: 1.35, headDiaM: 0.036,
            desc: '1.15 kg head · 3.6 cm steel face' },
  fist: { id: 'fist', name: 'Bare fist', massKg: 0.45, effMassKg: 2.6, contactAreaM2: 0.0012,
          desc: '2.6 kg effective mass · knuckles' }
};

// Impact site from the Z-Anatomy region + rest-local position (NPC local: face -Z, left -X).
//   bruise  : how readily the skin shows a bruise (palms/soles/scalp lowest, face/neck highest)
//   swell   : swelling multiplier (loose tissue like eyelids/scalp/lips swells more)
//   stiff   : contact stiffness: ms used for the contact time
//   lac     : skin can split over the bone underneath; lacFist / lacHammer = peak force (N) needed
const SITES = {
  scalp:   { label: 'scalp', bruise: 0.30, swell: 1.55, contactMs: 4.0, soft: false, bone: true, lacFist: 2.2e3, lacHammer: 2.6e3, bleed: 0.75 },
  brow:    { label: 'forehead / brow', bruise: 1.10, swell: 1.20, contactMs: 4.2, soft: false, bone: true, lacFist: 1.5e3, lacHammer: 2.8e3, bleed: 0.40 },
  face:    { label: 'cheek / jaw', bruise: 1.15, swell: 1.25, contactMs: 5.2, soft: true, bone: true, lacFist: 2.6e3, lacHammer: 3.6e3, bleed: 0.28 },
  lip:     { label: 'lip', bruise: 1.15, swell: 1.45, contactMs: 5.0, soft: true, bone: true, lacFist: 1.2e3, lacHammer: 2.6e3, bleed: 0.30 },
  neck:    { label: 'neck', bruise: 1.15, swell: 1.10, contactMs: 8.0, soft: true, bone: false, lacFist: 9e9, lacHammer: 9e9, bleed: 0 },
  chest:   { label: 'chest', bruise: 0.80, swell: 0.80, contactMs: 9.0, soft: false, bone: false, lacFist: 9e9, lacHammer: 9e9, bleed: 0 },
  abdomen: { label: 'abdomen', bruise: 0.80, swell: 0.75, contactMs: 11.0, soft: true, bone: false, lacFist: 9e9, lacHammer: 9e9, bleed: 0 },
  back:    { label: 'back / flank', bruise: 0.85, swell: 0.85, contactMs: 9.0, soft: false, bone: false, lacFist: 9e9, lacHammer: 9e9, bleed: 0 },
  arm:     { label: 'arm', bruise: 1.00, swell: 1.00, contactMs: 12.5, soft: false, bone: false, lacFist: 9e9, lacHammer: 9e9, bleed: 0 },
  thigh:   { label: 'thigh', bruise: 1.00, swell: 1.05, contactMs: 13.0, soft: false, bone: false, lacFist: 9e9, lacHammer: 9e9, bleed: 0 },
  shin:    { label: 'shin (over tibia)', bruise: 1.10, swell: 1.10, contactMs: 5.5, soft: false, bone: true, lacFist: 3.0e3, lacHammer: 4.2e3, bleed: 0.18 },
  hand:    { label: 'hand', bruise: 0.20, swell: 1.00, contactMs: 6.0, soft: false, bone: true, lacFist: 2.4e3, lacHammer: 3.8e3, bleed: 0.15 },
  foot:    { label: 'foot / sole', bruise: 0.20, swell: 1.00, contactMs: 6.5, soft: false, bone: true, lacFist: 9e9, lacHammer: 9e9, bleed: 0 }
};

const EYE_C = [[-0.0366, 1.5984, -0.0796], [0.0366, 1.5984, -0.0796]];   // dummy NPC rest local (left, right: eyeball centres, v26 sclera; the eye zone rule uses x, y only)
export const EYE_REST = EYE_C;
export const EYE_ZONE_RADIUS_M = 0.040;

// true when a surface point is the eyeball / eyelid / orbital skin: these do not bruise.
export function isEyeZone(restLocal, surface) {
  if (surface && (surface.category === 'eye' || /orbicularis oculi|palpebral|eyeball/i.test(surface.name || ''))) return true;
  if (!restLocal) return false;
  const [x, y, z] = Array.isArray(restLocal) ? restLocal : [restLocal.x, restLocal.y, restLocal.z];
  if (z > 0.01 || y < 1.50 || y > 1.66) return false;          // only the front of the face
  for (const c of EYE_C) if (Math.hypot(x - c[0], y - c[1]) < EYE_ZONE_RADIUS_M) return true;
  return false;
}

export function siteOf({ region = '', surface = null, restLocal = null } = {}) {
  const r = String(region || '');
  const nm = String((surface && surface.name) || '').toLowerCase();
  if (/orbicularis oris/.test(nm)) return SITES.lip;
  if (r === 'Head' || !r) {
    if (restLocal) {
      const [x, y, z] = Array.isArray(restLocal) ? restLocal : [restLocal.x, restLocal.y, restLocal.z];
      if (y > 1.64 || z > -0.005) return SITES.scalp;
      if (y > 1.622 && z < -0.02) return SITES.brow;
      if (y < 1.54 && z < -0.02) return SITES.face;    // chin / lower jaw
      return SITES.face;
      void x;
    }
    return SITES.face;
  }
  if (r === 'Neck') return SITES.neck;
  if (r === 'Chest') return (restLocal && restLocal.z > 0.02) ? SITES.back : SITES.chest;
  if (r === 'Abdomen_Pelvis') return (restLocal && restLocal.z > 0.02) ? SITES.back : SITES.abdomen;
  if (r.startsWith('UpperArm') || r.startsWith('Forearm')) return SITES.arm;
  if (r.startsWith('Hand')) return SITES.hand;
  if (r.startsWith('Thigh')) return SITES.thigh;
  if (r.startsWith('Shin')) return SITES.shin;
  if (r.startsWith('Foot')) return SITES.foot;
  return SITES.arm;
}

const gradeOf = (eAbs, kind) => (eAbs < 4 ? 'none' : eAbs < 12 ? 'mild' : eAbs < 28 ? 'moderate' : eAbs < 55 ? 'severe' : 'haematoma');

// ------------------------------------------------------------------ bare fist
export function classifyFist({ speed = 7.0, region, surface, restLocal } = {}) {
  const site = siteOf({ region, surface, restLocal });
  const v = clamp(speed, 1.0, 14.0);
  const E = 0.5 * WEAPONS.fist.effMassKg * v * v;              // J
  const Jimp = WEAPONS.fist.effMassKg * v * 1.05;               // N*s (fist does not bounce)
  const contactMs = site.contactMs;
  const peakN = 0.95 * Jimp / (contactMs / 1000);              // ~2-3.5 kN peak (measured punches 1.5-5 kN)
  const eAbs = 0.72 * E;
  const eye = isEyeZone(restLocal, surface);
  const grade = gradeOf(eAbs, 'fist');
  const d = {
    weapon: 'fist', weaponName: WEAPONS.fist.name, speed: +v.toFixed(1), energyJ: +E.toFixed(1), impulseNs: +Jimp.toFixed(1),
    peakForceN: Math.round(peakN), contactMs, site: site.label, siteKey: Object.keys(SITES).find((k) => SITES[k] === site),
    grade, absorbedJ: +eAbs.toFixed(1), eyeSpared: !!eye, deep: site.soft, vmax: region, surfaceName: surface && surface.name,
    bruise: null, laceration: null, bleeding: null, notes: []
  };
  if (eye) { d.notes.push('eye / eyelid area — no bruise'); return d; }
  if (eAbs >= 4) {
    const softR = (site === SITES.abdomen || site === SITES.chest || site === SITES.thigh) ? 1.08 : 0.86;
    const rMinor = clamp(0.019 + 0.00030 * eAbs, 0.020, 0.042) * softR;
    d.bruise = {
      radiusM: +(rMinor * 1.35).toFixed(4), minRadiusM: +rMinor.toFixed(4), aspect: 1.35,
      intensity: +clamp(0.22 + 0.012 * eAbs, 0.22, 1.15).toFixed(3) * site.bruise,
      swellingM: +(clamp(0.0008 + 0.000055 * eAbs, 0.0008, 0.010) * site.swell).toFixed(4),
      depressionM: 0, shape: 'oval', deep: site.soft ? 0.75 : 0.55, delayH: site.soft ? 9 : 5, bio: site.bruise
    };
    d.notes.push(`${(d.bruise.radiusM * 200).toFixed(1)} cm oval contusion (${grade})`);
  }
  if (site.lacFist < 8e8 && peakN >= site.lacFist) {
    const len = clamp(0.008 + 0.00016 * eAbs, 0.008, 0.022);
    const bleed = clamp(site.bleed * (0.55 + eAbs / 60), 0.04, 0.45);
    d.laceration = { lengthM: +len.toFixed(4), widthM: 0.0018, shape: 'split', bleedMLs: +bleed.toFixed(2), vessel: `${site.label} skin split` };
    d.bleeding = { kind: bleed > 0.18 ? 'venous' : 'capillary', rateMLs: +bleed.toFixed(2), vessel: `${site.label} laceration`, clotsAtS: 240 + Math.round(120 * clamp(1 - bleed / 0.4, 0, 1)) };
    d.notes.push(`skin split ${(len * 1000).toFixed(0)} mm, oozing ${bleed.toFixed(2)} mL/s`);
  }
  if (d.notes.length === 0) d.notes.push('below the bruising threshold (~6.5 J absorbed)');
  return d;
}

// ------------------------------------------------------------------ hammer
export function classifyHammer({ speed = 6.5, region, surface, restLocal, fracture = false } = {}) {
  const site = siteOf({ region, surface, restLocal });
  const v = clamp(speed, 1.5, 14.0);
  const E = 0.5 * WEAPONS.hammer.effMassKg * v * v;
  const bone = site.contactMs <= 6.5;
  const contactMs = bone ? Math.min(site.contactMs, 4.6) : 11.0;   // steel head on bone: ~4-5 ms
  const e = bone ? 0.40 : 0.20;                                   // restitution
  const Jimp = WEAPONS.hammer.effMassKg * v * (1 + e);
  const peakN = 1.55 * Jimp / (contactMs / 1000);
  const eAbs = 0.57 * E * (site.soft ? 0.85 : 1.0);
  const eye = isEyeZone(restLocal, surface);
  const grade = gradeOf(eAbs, 'hammer');
  const d = {
    weapon: 'hammer', weaponName: WEAPONS.hammer.name, speed: +v.toFixed(1), energyJ: +E.toFixed(1), impulseNs: +Jimp.toFixed(1),
    peakForceN: Math.round(peakN), contactMs, site: site.label, siteKey: Object.keys(SITES).find((k) => SITES[k] === site),
    grade, absorbedJ: +eAbs.toFixed(1), eyeSpared: !!eye, deep: true, surfaceName: surface && surface.name,
    bruise: null, laceration: null, bleeding: null, notes: []
  };
  const sev = clamp(eAbs / 30, 0, 1.6);
  if (!eye && eAbs >= 4) {
    const r = clamp(0.0175 * (0.95 + 0.32 * sev), 0.016, 0.028) * (site === SITES.scalp ? 1.12 : 1);
    const swelling = clamp((0.0015 + 0.00021 * eAbs) * site.swell, 0.0015, 0.014);
    const depression = (bone && (fracture || peakN >= 5.2e3)) ? clamp(0.0009 * (peakN / 1000 - 3.8), 0.0006, 0.0055) : 0;
    d.bruise = {
      radiusM: +r.toFixed(4), minRadiusM: +r.toFixed(4), aspect: 1.0,
      intensity: +(clamp(0.42 + eAbs / 30, 0.42, 1.3) * site.bruise).toFixed(3),
      swellingM: +swelling.toFixed(4), depressionM: +depression.toFixed(4), shape: bone ? 'doughnut' : 'round',
      deep: 0.9, delayH: 2, bio: site.bruise
    };
    d.notes.push(`${(r * 200).toFixed(1)} cm ${bone ? 'ring' : 'round'} contusion (${grade})${depression ? ', depressed ' + (depression * 1000).toFixed(1) + ' mm' : ''}`);
  } else if (eye) {
    d.notes.push('eye / eyelid area — no bruise');
  }
  if (site.lacHammer < 8e8 && peakN >= site.lacHammer && !eye) {
    const len = clamp(0.016 + 0.012 * sev, 0.016, 0.038);
    const bleed = clamp(site.bleed * (0.6 + eAbs / 40), 0.08, 0.95);
    d.laceration = { lengthM: +len.toFixed(4), widthM: 0.0032, shape: bone ? 'stellate' : 'split', bleedMLs: +bleed.toFixed(2), vessel: `${site.label} laceration` };
    d.bleeding = { kind: 'venous', rateMLs: +bleed.toFixed(2), vessel: `${site.label} laceration`, clotsAtS: 300 + Math.round(120 * clamp(1 - bleed / 1.0, 0, 1)) };
    d.notes.push(`skin split ${(len * 1000).toFixed(0)} mm, bleeding ${bleed.toFixed(2)} mL/s`);
  } else if (!eye && eAbs >= 8) {
    const bleed = 0.012;
    d.bleeding = { kind: 'oozing', rateMLs: bleed, vessel: 'abrasion ooze', clotsAtS: 90 };
  }
  if (d.notes.length === 0) d.notes.push('below the bruising threshold');
  return d;
}

// ------------------------------------------------------------------ knife
const KNIFE_VESSELS = {
  pulmonary_trunk: { kind: 'arterial', rate: 4.5, vessel: 'pulmonary trunk', clotsAtS: Infinity, pulse: 1.7 },
  heart: { kind: 'cardiac', rate: 2.2, vessel: 'heart wall / coronary vessels', clotsAtS: Infinity, pulse: 1.7 },
  brain: { kind: 'venous', rate: 0.50, vessel: 'scalp / dural vessels', clotsAtS: Infinity },
  spinal_cord: { kind: 'venous', rate: 0.45, vessel: 'paraspinal venous plexus', clotsAtS: Infinity },
  pituitary: { kind: 'venous', rate: 0.40, vessel: 'pituitary stalk vessels', clotsAtS: Infinity },
  pineal_gland: { kind: 'venous', rate: 0.40, vessel: 'pineal vessels', clotsAtS: Infinity },
  liver: { kind: 'venous', rate: 0.70, vessel: 'hepatic parenchyma (dark venous blood)', clotsAtS: 420 },
  spleen: { kind: 'venous', rate: 0.60, vessel: 'splenic pulp', clotsAtS: 420 },
  kidney: { kind: 'venous', rate: 0.50, vessel: 'renal vessels', clotsAtS: 420 },
  adrenal_gland: { kind: 'venous', rate: 0.45, vessel: 'suprarenal vessels', clotsAtS: 360 },
  lung: { kind: 'venous', rate: 0.35, vessel: 'pulmonary / intercostal vessels', clotsAtS: 360 },
  stomach: { kind: 'venous', rate: 0.45, vessel: 'gastric vessels', clotsAtS: 360 },
  small_intestine: { kind: 'venous', rate: 0.45, vessel: 'mesenteric vessels', clotsAtS: 360 },
  large_intestine: { kind: 'venous', rate: 0.45, vessel: 'mesenteric vessels', clotsAtS: 360 },
  pancreas: { kind: 'venous', rate: 0.45, vessel: 'pancreatic vessels', clotsAtS: 360 },
  trachea: { kind: 'venous', rate: 0.30, vessel: 'inferior thyroid / tracheal vessels', clotsAtS: 300 },
  pharynx: { kind: 'venous', rate: 0.30, vessel: 'pharyngeal vessels', clotsAtS: 300 },
  epiglottis: { kind: 'venous', rate: 0.25, vessel: 'laryngeal vessels', clotsAtS: 300 },
  tongue: { kind: 'venous', rate: 0.40, vessel: 'lingual vessels', clotsAtS: 240 },
  eye: { kind: 'capillary', rate: 0.06, vessel: 'ocular vessels', clotsAtS: 120 }
};

export function knifeBleed({ organIds = [], zone = null, bladeLength = 0.30, region = '', surface = null } = {}) {
  if (zone === 'neck' && bladeLength >= 0.04) {
    return { kind: 'arterial', rate: 5.8, vessel: 'carotid / jugular vessels (neck)', clotsAtS: Infinity, pulse: 1.7 };
  }
  if (zone === 'thigh') {
    return { kind: 'arterial', rate: 6.0, vessel: 'femoral artery', clotsAtS: Infinity, pulse: 1.7 };
  }
  for (const id of organIds) if (KNIFE_VESSELS[id]) return { ...KNIFE_VESSELS[id] };
  // no organ/vessel in the blade path: depends on the depth of the track in muscle
  const inMuscle = region !== 'Hand' && region !== 'Foot' && !(surface && surface.category === 'eye');
  if (bladeLength >= 0.08 && inMuscle) return { kind: 'venous', rate: 0.25, vessel: 'muscle / subcutaneous vessels', clotsAtS: 300 };
  if (bladeLength >= 0.03 && inMuscle) return { kind: 'capillary', rate: 0.10, vessel: 'dermal / subcutaneous capillaries', clotsAtS: 180 };
  return { kind: 'capillary', rate: 0.04, vessel: 'dermal capillaries', clotsAtS: 120 };
}

// Knife grip states: forward (saber) and reverse (icepick). The reverse grip trades reach
// and thrust speed for a deeper blade track, more impulse and more bleeding.
export const KNIFE_GRIPS = {
  forward: { id: 'forward', label: 'forward (saber)', depthMul: 1.0, speedMul: 1.0, bleedMul: 1.0, impulseMul: 1.0, damageMul: 1.0, reachMul: 1.0,
             note: 'forward grip: thrust and slash, full reach' },
  reverse: { id: 'reverse', label: 'reverse (icepick)', depthMul: 1.10, speedMul: 0.92, bleedMul: 1.25, impulseMul: 1.15, damageMul: 1.15, reachMul: 0.90,
             note: 'reverse grip: shorter reach, deeper track (+10 %), 1.25x bleeding, 1.15x impulse' }
};

export function knifeGrip(g) { return KNIFE_GRIPS[g === 'reverse' ? 'reverse' : 'forward']; }

export function classifyKnife({ speed = 4.6, bladeLength = 0.30, region, surface, restLocal, organIds = [], zone = null, grip = 'forward' } = {}) {
  const G = knifeGrip(grip);
  const site = siteOf({ region, surface, restLocal });
  const v = clamp(speed * G.speedMul, 0.8, 12.0);
  const E = 0.5 * WEAPONS.knife.effMassKg * v * v * G.damageMul;
  const Jimp = WEAPONS.knife.effMassKg * v * G.impulseMul;
  const peakN = 30 * v;                                        // measured: ~150 N typical, 1.9 kN 95th pct
  const eye = isEyeZone(restLocal, surface);
  const b = knifeBleed({ organIds, zone, bladeLength, region, surface });
  if (b && b.rateMLs == null) b.rateMLs = b.rate;
  if (b && G.bleedMul !== 1) b.rateMLs = +(b.rateMLs * G.bleedMul).toFixed(2);
  const d = {
    weapon: 'knife', weaponName: WEAPONS.knife.name, speed: +v.toFixed(1), energyJ: +E.toFixed(1), impulseNs: +Jimp.toFixed(1),
    grip: G.id, gripLabel: G.label,
    peakForceN: Math.round(peakN), contactMs: 35, site: site.label, siteKey: Object.keys(SITES).find((k) => SITES[k] === site),
    grade: 'incised', absorbedJ: +(0.3 * bladeLength * 100).toFixed(1), eyeSpared: !!eye, deep: true, surfaceName: surface && surface.name,
    bruise: null, laceration: null, bleeding: b, bladeLengthM: bladeLength,
    notes: [`clean ${Math.round(WEAPONS.knife.bladeWidthM * 1000 - 2)} mm entry slit, blade track ${(bladeLength * 100).toFixed(0)} cm`, G.note]
  };
  // full-depth thrust drives the guard / hilt into the skin -> hilt bruise ring
  if (bladeLength >= 0.27 && v >= 4.0 && site.bruise >= 0.5) {
    d.bruise = { radiusM: 0.014, minRadiusM: 0.014, aspect: 1.0, intensity: +(0.28 * site.bruise).toFixed(3),
                 swellingM: 0.0006, depressionM: 0, shape: 'ring', deep: 0.4, delayH: 3, bio: site.bruise, hilt: true };
    d.notes.push('faint hilt bruise around the entry (full-depth thrust)');
  }
  d.laceration = { lengthM: +(WEAPONS.knife.bladeWidthM * 0.94).toFixed(4), widthM: 0.0022, shape: 'slit',
                   bleedMLs: b.rate, vessel: b.vessel, angleHint: 0 };
  if (b.kind === 'arterial') d.notes.push(`arterial bleeding: ${b.vessel}`);
  else if (b.kind === 'cardiac') d.notes.push(`pulsing dark-red welling: ${b.vessel}`);
  return d;
}

// v18: knife slash - a fast lateral swing draws the edge across the skin. The cut is long
// (cut length from the swing speed), shallow (2-5 cm) and aligned with the swing. Bleeding
// comes from the opened skin / muscle vessels; a long cut on the neck or thigh can reach
// the great vessels there.
export function classifySlash({ speed = 4.0, cutLengthM = 0.14, region, surface, restLocal, zone = null, grip = 'forward' } = {}) {
  const G = knifeGrip(grip);
  const site = siteOf({ region, surface, restLocal });
  const v = clamp(speed * G.speedMul, 1.4, 12.0);
  const len = clamp(cutLengthM, 0.05, 0.32);
  const depth = clamp(0.02 + 0.1 * len, 0.02, 0.05);
  const E = 0.5 * WEAPONS.knife.effMassKg * v * v * 0.55 * G.damageMul;
  const Jimp = WEAPONS.knife.effMassKg * v * 0.8 * G.impulseMul;
  const eye = isEyeZone(restLocal, surface);
  let b;
  if (zone === 'neck' && len >= 0.12) b = { kind: 'arterial', rate: 5.8, vessel: 'carotid / jugular vessels (neck)', clotsAtS: Infinity, pulse: 1.7 };
  else if (zone === 'thigh' && len >= 0.16) b = { kind: 'arterial', rate: 6.0, vessel: 'femoral artery', clotsAtS: Infinity, pulse: 1.7 };
  else if (len >= 0.12) b = { kind: 'venous', rate: 0.55, vessel: 'superficial veins / muscle vessels', clotsAtS: 240 };
  else if (len >= 0.06) b = { kind: 'capillary', rate: 0.22, vessel: 'dermal / subcutaneous capillaries', clotsAtS: 180 };
  else b = { kind: 'capillary', rate: 0.08, vessel: 'dermal capillaries', clotsAtS: 120 };
  b = { ...b };
  if (b.rateMLs == null) b.rateMLs = b.rate;
  if (G.bleedMul !== 1) b.rateMLs = +(b.rateMLs * G.bleedMul).toFixed(2);
  const d = {
    weapon: 'knife', weaponName: WEAPONS.knife.name, mode: 'slash', speed: +v.toFixed(1), energyJ: +E.toFixed(1), impulseNs: +Jimp.toFixed(1),
    grip: G.id, gripLabel: G.label, peakForceN: Math.round(36 * v), contactMs: 90, site: site.label,
    siteKey: Object.keys(SITES).find((k) => SITES[k] === site),
    grade: 'incised', absorbedJ: +(0.15 * len * 100).toFixed(1), eyeSpared: !!eye, deep: false, surfaceName: surface && surface.name,
    bruise: null, laceration: null, bleeding: b, bladeLengthM: +depth.toFixed(3), cutLengthM: +len.toFixed(3),
    notes: [`slash cut ${Math.round(len * 100)} cm long, ${(depth * 100).toFixed(1)} cm deep`, G.note]
  };
  d.laceration = { lengthM: +len.toFixed(3), widthM: +(0.0024 + len * 0.012).toFixed(4), shape: len >= 0.14 ? 'gash' : 'slit',
                   bleedMLs: b.rate, vessel: b.vessel, angleHint: 0 };
  if (b.kind === 'arterial') d.notes.push(`arterial bleeding: ${b.vessel}`);
  return d;
}

export function damageSummary(d) {
  if (!d) return null;
  return {
    weapon: d.weapon, weaponName: d.weaponName, grip: d.grip || null, speed: d.speed, energyJ: d.energyJ, impulseNs: d.impulseNs,
    peakForceN: d.peakForceN, contactMs: d.contactMs, site: d.site, grade: d.grade, eyeSpared: !!d.eyeSpared,
    absorbedJ: d.absorbedJ, bladeLengthM: d.bladeLengthM ?? null,
    bruise: d.bruise ? { radiusM: d.bruise.radiusM, aspect: d.bruise.aspect, intensity: +(+d.bruise.intensity).toFixed(3),
      swellingM: d.bruise.swellingM, depressionM: d.bruise.depressionM, shape: d.bruise.shape, deep: d.bruise.deep } : null,
    laceration: d.laceration ? { lengthM: d.laceration.lengthM, widthM: d.laceration.widthM, shape: d.laceration.shape, bleedMLs: d.laceration.bleedMLs } : null,
    bleeding: d.bleeding ? { kind: d.bleeding.kind, rateMLs: d.bleeding.rateMLs, vessel: d.bleeding.vessel, clotsAtS: d.bleeding.clotsAtS === Infinity ? null : d.bleeding.clotsAtS } : null,
    notes: d.notes.slice()
  };
}
