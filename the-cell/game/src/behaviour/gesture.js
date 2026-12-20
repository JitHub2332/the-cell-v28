// gesture.js - grip rules for picking up and throwing a man (from the DOPAMINE
// system: shirt grab spots, coherent grip momentum and the one total grip force
// budget). Pure arithmetic, no THREE / Rapier.
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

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
  const rotK = part === 'pelvis' || part === 'chest' ? 1.6 : part === 'head' ? 1.2 : 0.7;
  const angularLead = (mode === 'slam' && vy < -1 && horiz > 0.15)
    ? { x: (vz / horiz) * rotK * power, y: 0, z: (-vx / horiz) * rotK * power }
    : { x: 0, y: 0, z: 0 };
  return {
    dv, baseDv, leadDv, angularLead, power, speed,
    totalImpulse: { x: dv.x * mass, y: dv.y * mass, z: dv.z * mass }
  };
}

// One total grip force budget, independent of which part is grabbed. vr.js
// applies this one force to the body (55% at the grip point + 45% at the chest
// for a limb grab, or the whole force at the part point otherwise), so total
// force, upward budget and sideways budget are the same from hips/chest/hand.
// share splits the budget between two hands. Lift caps are support-based: planted
// feet hold him down, lifted feet open the cap, and two hands lift more than one.
export function gripServoForce({ handPos, grabPos, comVel, bodyMass = 72, part = 'chest',
  both = false, limp = false, give = 1, share = 1, feetSupport = 1, liftCapN = null, partMass = 15, strength = 1 } = {}) {
  const mass = Math.max(20, Math.min(180, bodyMass || 72));
  // v18: the player's strength modifier scales the grip force budgets (lift / sideways /
  // total). Nothing else in the grip servo changes.
  const st = clamp(+strength || 1, 0.25, 5);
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
  let sideMax = W * (both ? 1.2 : 0.9) * sh;
  upBudget *= st;
  if (fy > upBudget) fy = upBudget;
  if (fy < -W * 1.6 * sh * st) fy = -W * 1.6 * sh * st;
  const fh = Math.hypot(fx, fz);
  sideMax *= st;
  if (fh > sideMax) { fx *= sideMax / fh; fz *= sideMax / fh; }
  const fMax = (both ? 2400 : 1600) * sh * st;
  const fl = Math.hypot(fx, fy, fz);
  if (fl > fMax) { const k = fMax / fl; fx *= k; fy *= k; fz *= k; }
  return {
    force: { x: fx, y: fy, z: fz }, want, dist, pull, upBudget, feetSupport: fs
  };
}
