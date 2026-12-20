// heightCalibration.js — Height Calibration & Scale Normalization for THE CELL.
//
// One calibration pass (startup, or pause: key C / __game.calibrate) measures the player:
//   eye height  = tracked head height above the floor (local-floor: camera world Y)
//   arm span    = widest distance between the two tracked hands during the pass
// and derives every player-relative number from it, so a short or tall player gets the
// same feel:
//   scale        = clamp(eyeHeight / 1.66 m, 0.85, 1.12)        (core STATURE_MIN..MAX)
//   stature      = eyeHeight * 1.78 / 1.66                      (eye = 93.3 % of stature)
//   armSpan      = measured span, else stature (span ~ height)
//   reach        = base reach * armSpanScale                    (knife / fist / hammer rays)
//   move speed   = 1.25 m/s * scale                             (locomotion bound)
//   NPC stand-off= 0.55 m * armSpanScale                        (keeps hands off the NPC)
//   grab distance= clamp(armSpan / 2 - 0.10 m, 0.38, 0.78)      (palm centre reach)
// The NPC is NEVER scaled by the player: its 1.701 m height and 0.9556 stature stay fixed
// (npc.scaledByPlayer = false), and grab distance is reported as a fraction of NPC height
// (npc.grabRatio) so the NPC proportions stay consistent for every player height.
//
// Sources:
//  - Ready Player Me, "Setup the Player Avatar — Player Height Calibration": clamp the
//    tracked head height (1.35..2.2 m), scale = height / default height.
//    https://docs.readyplayer.me/ready-player-me/integration-guides/unity/setup-for-xr-beta/setup-the-player-avatar
//  - VirtualCast, "Motion filter" / calibration: arm length (shoulder-wrist) ~ height*0.34,
//    leg ~ height*0.52, shoulder width ~ height*0.25; scale the play area by eye/avatar ratio.
//    https://blog.virtualcast.jp/blog/2019/12/motionfilter
//  - Epic XR forum, "How to calibrate HMD to player height": read the headset height from
//    the floor, use the controllers for arm length, keep a player/avatar height ratio.
//    https://forums.unrealengine.com/t/how-to-calibrate-hmd-to-player-height/57480
//  - VRC School, "Designing Scale-Friendly Systems": relative effects (reach, distances)
//    scale with avatar height.
//    https://vrc.school/docs/Other/Scale-Friendly
//  - Meta Horizon OS "Grab specs" (grab reach / cone limits):
//    https://developers.meta.com/horizon/design/grab_specs
//  - A. Zenner / ACM CHI "Reach-bounded non-linear input amplification" (reach-bounded
//    scaling of virtual arm reach):
//    https://dl.acm.org/doi/fullHtml/10.1145/3313831.3376687

export const REF_EYE_HEIGHT_M = 1.66;        // core RIG_EYE_HEIGHT (1.78 m reference human)
export const REF_STATURE_M = 1.78;           // core REFERENCE_HEIGHT_M
export const REF_ARM_SPAN_M = 1.70;          // reference adult arm span
export const EYE_TO_STATURE = REF_STATURE_M / REF_EYE_HEIGHT_M;  // 1.0723
export const CAL_EYE_MIN_M = 1.35;           // Ready Player Me clamp
export const CAL_EYE_MAX_M = 2.20;
export const CAL_SCALE_MIN = 0.85;           // core STATURE_MIN
export const CAL_SCALE_MAX = 1.12;           // core STATURE_MAX
export const CAL_SPAN_MIN_M = 0.80;
export const CAL_SPAN_MAX_M = 2.40;
export const CAL_PASS_S = 2.5;               // default sampling window
export const NPC_HEIGHT_M = 1.701;           // Z-Anatomy NPC height (never scaled by the player)
export const NPC_STATURE = NPC_HEIGHT_M / REF_STATURE_M;   // 0.9556
export const BASE_MOVE_SPEED_MPS = 1.25;
export const BASE_NPC_DIST_M = 0.55;
export const BASE_REACH_M = { knife: 1.55, fist: 1.35, hammer: 1.65 };
export const GRAB_PALM_OFFSET_M = 0.10;      // wrist -> palm centre
export const GRAB_MIN_M = 0.38;
export const GRAB_MAX_M = 0.78;

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const round = (v, d = 3) => +(Math.round(v * 10 ** d) / 10 ** d);
const median = (arr) => {
  if (!arr.length) return null;
  const s = arr.slice().sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : 0.5 * (s[m - 1] + s[m]);
};

export class HeightCalibration {
  constructor(opts = {}) {
    this.mode = opts.mode || 'desktop';
    this.pass = null;                 // active sampling pass: { mode, t, durationS, eye[], spans, maxSpan }
    this.metrics = {
      eyeHeightM: opts.eyeHeightM != null ? opts.eyeHeightM : REF_EYE_HEIGHT_M,
      armSpanM: opts.armSpanM != null ? opts.armSpanM : REF_ARM_SPAN_M,
      source: opts.eyeHeightM != null ? 'manual' : 'default'
    };
    this.passes = 0;
    this.lastPass = null;
    this.applyMetrics();
  }

  // ---------------------------------------------------------------- calibration pass
  // Start a pass. At startup it runs in the background; when the game is paused (key C)
  // the pass runs while the actor is frozen and ends on its own or on Done.
  beginPass({ mode = this.mode, durationS = CAL_PASS_S } = {}) {
    this.mode = mode;
    this.pass = { mode, t: 0, durationS: Math.max(0.2, +durationS || CAL_PASS_S), eye: [], spans: [], maxSpan: 0, active: true };
    return { active: true, mode, durationS: this.pass.durationS };
  }

  // Feed one frame of tracking data into the pass. Returns the summary when the pass ends.
  samplePass(dt, { eyeHeightM = null, left = null, right = null } = {}) {
    const p = this.pass;
    if (!p || !p.active) return null;
    p.t += Math.max(0, +dt || 0);
    if (eyeHeightM != null && isFinite(eyeHeightM) && eyeHeightM > 0.4 && eyeHeightM < 2.5) p.eye.push(+eyeHeightM);
    if (left && right) {
      const span = Math.hypot(left.x - right.x, left.y - right.y, left.z - right.z);
      if (span > p.maxSpan) p.maxSpan = span;
      if (span >= CAL_SPAN_MIN_M && span <= CAL_SPAN_MAX_M) p.spans.push(span);
    }
    if (p.t >= p.durationS - 1e-9) return this.endPass();
    return null;
  }

  endPass() {
    const p = this.pass;
    if (!p) return this.summary();
    p.active = false;
    this.passes++;
    const eye = median(p.eye);
    if (eye != null) {
      const clamped = clamp(eye, CAL_EYE_MIN_M, CAL_EYE_MAX_M);
      this.metrics.eyeHeightM = clamped;
      this.metrics.source = p.eye.length >= 3 ? 'measured' : 'default';
      // no usable hand span: use the stature estimate (arm span ~ height)
      if (p.maxSpan >= CAL_SPAN_MIN_M) this.metrics.armSpanM = clamp(p.maxSpan, CAL_SPAN_MIN_M, CAL_SPAN_MAX_M);
      else this.metrics.armSpanM = clamp(clamped * EYE_TO_STATURE, CAL_SPAN_MIN_M, CAL_SPAN_MAX_M);
    } else if (p.maxSpan >= CAL_SPAN_MIN_M) {
      this.metrics.armSpanM = clamp(p.maxSpan, CAL_SPAN_MIN_M, CAL_SPAN_MAX_M);
    }
    this.lastPass = {
      mode: p.mode, samples: p.eye.length, spanSamples: p.spans.length,
      eyeMedianM: eye != null ? round(eye) : null, maxSpanM: p.maxSpan ? round(p.maxSpan) : null,
      source: this.metrics.source
    };
    this.pass = null;
    return this.applyMetrics();
  }

  cancelPass() { this.pass = null; return this.summary(); }

  // ---------------------------------------------------------------- manual / API override
  setMetrics({ eyeHeightM, armSpanM, source = 'manual' } = {}) {
    if (eyeHeightM != null && isFinite(eyeHeightM)) this.metrics.eyeHeightM = clamp(+eyeHeightM, CAL_EYE_MIN_M, CAL_EYE_MAX_M);
    if (armSpanM != null && isFinite(armSpanM)) this.metrics.armSpanM = clamp(+armSpanM, CAL_SPAN_MIN_M, CAL_SPAN_MAX_M);
    this.metrics.source = source;
    return this.applyMetrics();
  }

  reset() {
    this.metrics = { eyeHeightM: REF_EYE_HEIGHT_M, armSpanM: REF_ARM_SPAN_M, source: 'default' };
    this.pass = null;
    this.lastPass = null;
    return this.applyMetrics();
  }

  // ---------------------------------------------------------------- derived values
  applyMetrics() {
    const eye = this.metrics.eyeHeightM, span = this.metrics.armSpanM;
    this.eyeHeightM = round(eye);
    this.armSpanM = round(span);
    this.statureM = round(eye * EYE_TO_STATURE);
    this.scale = round(clamp(eye / REF_EYE_HEIGHT_M, CAL_SCALE_MIN, CAL_SCALE_MAX), 4);
    this.armSpanScale = round(clamp(span / REF_ARM_SPAN_M, 0.80, 1.25), 4);
    this.reachM = round(span / 2);                                     // shoulder -> fingertip
    this.handReachM = round(this.reachM - GRAB_PALM_OFFSET_M);         // shoulder -> palm centre
    this.grabDistanceM = round(clamp(this.handReachM, GRAB_MIN_M, GRAB_MAX_M));
    this.moveSpeedMps = round(BASE_MOVE_SPEED_MPS * this.scale);
    this.npcDistM = round(BASE_NPC_DIST_M * this.armSpanScale);
    this.reach = {
      knife: round(BASE_REACH_M.knife * this.armSpanScale),
      fist: round(BASE_REACH_M.fist * this.armSpanScale),
      hammer: round(BASE_REACH_M.hammer * this.armSpanScale)
    };
    // NPC proportions are fixed; only the player-relative ratio changes.
    this.npc = {
      heightM: NPC_HEIGHT_M, stature: round(NPC_STATURE, 4), scaledByPlayer: false,
      playerToNpcHeight: round(this.statureM / NPC_HEIGHT_M, 4),
      npcToPlayerHeight: round(NPC_HEIGHT_M / this.statureM, 4),
      grabToNpcHeight: round(this.grabDistanceM / NPC_HEIGHT_M, 4)
    };
    return this.summary();
  }

  summary() {
    const p = this.pass;
    return {
      mode: this.mode, calibrated: this.metrics.source !== 'default', source: this.metrics.source,
      pass: p ? { active: p.active, t: round(p.t, 2), durationS: p.durationS, samples: p.eye.length, spanSamples: p.spans.length,
                  maxSpanM: p.maxSpan ? round(p.maxSpan) : null, liveEyeM: p.eye.length ? round(median(p.eye)) : null } : null,
      passes: this.passes, lastPass: this.lastPass,
      metrics: { ...this.metrics, eyeHeightM: this.eyeHeightM, armSpanM: this.armSpanM },
      eyeHeightM: this.eyeHeightM, armSpanM: this.armSpanM, statureM: this.statureM,
      scale: this.scale, armSpanScale: this.armSpanScale,
      reachM: this.reachM, handReachM: this.handReachM, grabDistanceM: this.grabDistanceM,
      moveSpeedMps: this.moveSpeedMps, npcDistM: this.npcDistM, reach: { ...this.reach },
      npc: { ...this.npc },
      reference: { eyeHeightM: REF_EYE_HEIGHT_M, statureM: REF_STATURE_M, armSpanM: REF_ARM_SPAN_M, moveSpeedMps: BASE_MOVE_SPEED_MPS,
                   npcDistM: BASE_NPC_DIST_M, reach: { ...BASE_REACH_M }, scale: [CAL_SCALE_MIN, CAL_SCALE_MAX], eyeClamp: [CAL_EYE_MIN_M, CAL_EYE_MAX_M] },
      bounds: { x: 1.85, zMin: -2.0, zMax: 2.15, npcDistM: this.npcDistM }
    };
  }

  // one-line text for the HUD / status bar
  text() {
    return `height ${this.eyeHeightM.toFixed(2)} m · span ${this.armSpanM.toFixed(2)} m · scale ${this.scale.toFixed(2)}×` +
      ` · reach ${this.reach.knife.toFixed(2)} m · grab ${this.grabDistanceM.toFixed(2)} m · move ${this.moveSpeedMps.toFixed(2)} m/s`;
  }
}
