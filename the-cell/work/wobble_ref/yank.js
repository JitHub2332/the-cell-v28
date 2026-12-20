// =====================================================================================
// yank.js - what a pull does to a STANDING man's balance.
//
// DOPAMINE update 2 (upd2/README_DOPAMINE2.md), FAILURE 2: grabbing and dragging a man
// must break his stance, not only move his body. Before this, a 3 m/s pull dragged him
// 0.78 m and his balance stayed at 1.00 the whole way.
//
// vr.js gripStep() calls these two functions every step: standingYank() with the pelvis
// impulse it just applied, and carried() for the 'held' (limp, off his feet) flag. The
// headless test (test/yank_test.mjs) drives the same functions, so it measures the
// game's numbers and not a copy of them.
// =====================================================================================

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

// Balance lost per m/s of pull in one step. The handoff's starting value was 1.8; that
// took all of a fresh man's balance in two steps of a 3 m/s drag, so a light tug put him
// down. 0.55 drains a hard 0.35 s yank to about 0.5 and a 1.5 m/s drag to about 0.8.
export const YANK_DRAIN = +(globalThis.process?.env?.YANKDRAIN ?? 0.55);

// One step can never take more than this: a pull is a drain, not a switch.
export const YANK_STEP_MAX = 0.15;

// A man is only "carried" (soft, limp, off his feet) when he has been lifted or is
// already down. A standing man you grabbed is yanked: his legs still work.
// A man is only "carried" (soft, limp, off his feet) when an explicit lifted flag is set.
// HANDOFF E: a standing, fallen or recovering man is NOT carried. vr.js physics() sets
// S.lifted from real foot support / wasLifted; S.grabbed marks any hold.
export function carried(S, wasLifted) {
  if (!S) return false;
  return S.lifted === true || (wasLifted || 0) > 0;
}

// The pull moved him this step: take balance in proportion to the velocity change.
//   o.S       the doll's S (yanked, yankDir, balance are written here)
//   o.impulse { x, z } the pelvis impulse applied this step, N*s
//   o.bodyMass kg, o.give 0..1 how easily he gives (1 = off balance already)
//   o.ux, o.uz the direction you are pulling him in
// Returns the balance lost this step.
export function standingYank(o = {}) {
  const S = o.S;
  if (!S) return 0;
  const m = Math.max(1, o.bodyMass || 70);
  const ix = (o.impulse && o.impulse.x) || 0;
  const iz = (o.impulse && o.impulse.z) || 0;
  const dv = Math.hypot(ix, iz) / m;                 // m/s of speed change this step
  const give = clamp(o.give == null ? 0.5 : o.give, 0, 1);
  const bal = S.balance == null ? 1 : S.balance;
  // HANDOFF F: a sustained drag breaks his stance (balance drops fast) but does not
  // drain the last of it to zero; stepping and the grip keep him on his feet.
  const loss = Math.min(YANK_STEP_MAX, dv * YANK_DRAIN * (0.6 + 0.4 * give)) * (0.15 + 0.85 * bal);
  S.yanked = true;
  S.yankDir = { x: o.ux || 0, z: o.uz || 0 };
  // Keep a floor while the grip holds him up; runout (stepBudget) still sets 0.
  S.balance = Math.max(0.2, bal - loss);
  S.yankLoss = (S.yankLoss || 0) + loss;
  return loss;
}

// A release leaves his capture point outside his feet; this only reports it, the
// stepping itself is dopamine.js's (it owns the step budget and the foot placement).
export function yankReleased(S) {
  if (!S) return false;
  S.yanked = false;
  S.yankDir = null;
  return true;
}
