// combatSound.js - v25 real-recording combat sound director for THE CELL.
//
// Every punch, slap, hammer blow, knife stab / slash, cushion slam, bone crack and vocal
// reaction is a real audio recording loaded from assets/audio/ (manifest.json + CREDITS.md).
// Nothing in this module synthesizes sound.
//
// Signal flow:   layered SFX sources -> sfxBus  \
//                vocal clip sources  -> voiceBus -> compressor -> master -> destination
//
// Hooks:
//   rig.audio                 : playImpact(impact, bodyEvent), update(dt), reset()
//   actor.sound.arm(hint)     : transient strike hint set by NpcActor before applyHit/applyHandHit
//   actor.cushion             : playCushion({part, closing, surface})
//   actor (.organPull)        : organSquelch(scale), organPop(), organVoice(kind, level)
//   rig events                : onFracture(rec), onJoint(ev), onRibCrack(ev)
//   handCombat / UI / tests   : vocal(cat, opts), sfx(recipe, opts), summary()

const DEFAULT_BASE = (() => {
  try { return new URL('../assets/audio/', import.meta.url).href; } catch (e) { return null; }
})();

const nowMs = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());

// voice category tuning
const VOICE_PRIORITY = { slap: 1, head_light: 1, body_soft: 1, picked_up: 2, grabbed_injured: 2, choked: 3, head_hard: 3, body_hard: 3, limb: 3, stab: 3, ribs: 4, severed: 4 };
const VOICE_COOLDOWN = { slap: 0.70, head_light: 0.85, head_hard: 1.05, body_hard: 1.05, body_soft: 0.90, stab: 1.15, ribs: 1.50, limb: 1.50, picked_up: 1.60, grabbed_injured: 1.00, severed: 1.60, choked: 1.20 };
const ARM_JOINTS = { shL: 1, shR: 1, elL: 1, elR: 1, wrL: 1, wrR: 1 };
const LEG_JOINTS = { hipL: 1, hipR: 1, knL: 1, knR: 1, anL: 1, anR: 1 };

function shuffled(n) {
  const a = new Array(n);
  for (let i = 0; i < n; i++) a[i] = i;
  for (let i = n - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); const t = a[i]; a[i] = a[j]; a[j] = t; }
  return a;
}

export function createCombatSound({ ctx = null, baseUrl = null, isDead = null } = {}) {
  const snd = {
    ctx: null, baseUrl: baseUrl || DEFAULT_BASE, manifest: null,
    buffers: new Map(), // relative path -> AudioBuffer
    sfxBus: null, voiceBus: null, comp: null, master: null,
    _manifestPromise: null, _decodePromise: null, _ready: false,
    _base: null, _decodeErrors: [], _loadError: null,
    _arm: null, _cushion: null,
    _voice: null, _voiceCool: {}, _lastVoiceStart: -9, _lastCushionT: -9,
    bags: {}, vbags: {},
    log: [],
    stats: { impacts: 0, cushions: 0, fractures: 0, joints: 0, ribs: 0, interrupts: 0, skipped: 0, sfx: {}, voices: {} },
    isDead,
  };
  void ctx;

  snd._log = (type, name, extra) => {
    const t = snd.ctx ? +snd.ctx.currentTime.toFixed(2) : 0;
    snd.log.push(Object.assign({ t, type, name }, extra || {}));
    if (snd.log.length > 160) snd.log.shift();
  };

  // ------------------------------------------------------------------ graph + loading
  snd._buildGraph = () => {
    const c = snd.ctx; if (!c) return;
    try {
      snd.sfxBus = c.createGain(); snd.sfxBus.gain.value = 0.9;
      snd.voiceBus = c.createGain(); snd.voiceBus.gain.value = 0.95;
      snd.comp = c.createDynamicsCompressor();
      snd.comp.threshold.value = -7; snd.comp.knee.value = 8; snd.comp.ratio.value = 3.5;
      snd.comp.attack.value = 0.004; snd.comp.release.value = 0.18;
      snd.master = c.createGain(); snd.master.gain.value = 0.9;
      snd.sfxBus.connect(snd.comp); snd.voiceBus.connect(snd.comp);
      snd.comp.connect(snd.master); snd.master.connect(c.destination);
    } catch (e) { snd._loadError = 'graph: ' + (e && e.message || e); }
  };

  snd.setCtx = (c) => {
    if (!c) { snd.ctx = null; return; }
    if (snd.ctx === c) {
      if (c.state === 'suspended') { try { c.resume(); } catch (e) { /* ignore */ } }
      return;
    }
    snd.ctx = c;
    snd._buildGraph();
    if (c.state === 'suspended') { try { c.resume(); } catch (e) { /* ignore */ } }
    if (snd.manifest && !snd._decodePromise) snd._decodePromise = snd._decodeAll();
  };

  snd._fetchManifest = async () => {
    const base = snd.baseUrl;
    if (!base || typeof fetch !== 'function') { snd._loadError = 'no base URL / fetch'; return false; }
    snd._base = base.endsWith('/') ? base : base + '/';
    try {
      const res = await fetch(snd._base + 'manifest.json');
      if (!res.ok) throw new Error('manifest HTTP ' + res.status);
      snd.manifest = await res.json();
      return true;
    } catch (e) { snd._loadError = String(e && e.message || e); return false; }
  };

  snd._fileList = () => {
    const m = snd.manifest, files = [];
    if (!m) return files;
    if (m.sfxFiles) for (const f of m.sfxFiles) files.push(f);
    if (m.voice) for (const cat in m.voice) for (const f of m.voice[cat]) if (files.indexOf(f) < 0) files.push(f);
    return files;
  };

  snd._decodeAll = async () => {
    const c = snd.ctx, base = snd._base || snd.baseUrl; if (!c || !base) return false;
    const files = snd._fileList();
    const queue = files.slice();
    let ok = 0, fail = 0;
    const worker = async () => {
      while (queue.length) {
        const f = queue.shift();
        try {
          const res = await fetch(base + f);
          if (!res.ok) throw new Error('HTTP ' + res.status);
          const ab = await res.arrayBuffer();
          const buf = await c.decodeAudioData(ab);
          snd.buffers.set(f, buf); ok++;
        } catch (e) {
          fail++;
          if (snd._decodeErrors.length < 16) snd._decodeErrors.push(f + ': ' + String(e && e.message || e));
        }
      }
    };
    await Promise.all([worker(), worker(), worker(), worker(), worker(), worker()]);
    snd._ready = files.length > 0 && ok === files.length;
    snd._log('load', ok + '/' + files.length + ' decoded');
    return snd._ready;
  };

  // Loads manifest + decodes every clip once the AudioContext exists. Idempotent.
  snd.load = async (url) => {
    if (url) snd.baseUrl = url;
    if (!snd.manifest) {
      if (!snd._manifestPromise) snd._manifestPromise = snd._fetchManifest();
      const ok = await snd._manifestPromise;
      if (!ok) { snd._manifestPromise = null; return false; }
    }
    if (!snd.ctx) return false;
    if (!snd._decodePromise) snd._decodePromise = snd._decodeAll();
    await snd._decodePromise;
    return snd.ready();
  };

  snd.ready = () => !!(snd.ctx && snd.manifest && snd._ready);

  // ------------------------------------------------------------------ random pickers (no-repeat bags)
  snd._pick = (bankName, bank, exclude) => {
    let st = snd.bags[bankName];
    if (!st || st.n !== bank.length) st = snd.bags[bankName] = { n: bank.length, order: [], i: 0, last: -1 };
    for (let tries = 0; tries < 8; tries++) {
      if (st.i >= st.order.length) {
        st.order = shuffled(bank.length); st.i = 0;
        if (bank.length > 1 && st.order[0] === st.last) { const t = st.order[0]; st.order[0] = st.order[1]; st.order[1] = t; }
      }
      const idx = st.order[st.i++];
      const name = bank[idx];
      if (exclude && exclude.has(name)) continue;
      st.last = idx;
      return name;
    }
    return bank[Math.floor(Math.random() * bank.length)];
  };

  snd._pickVoice = (cat, list) => {
    let st = snd.vbags[cat];
    if (!st || st.n !== list.length) st = snd.vbags[cat] = { n: list.length, order: [], i: 0, last: -1 };
    if (st.i >= st.order.length) {
      st.order = shuffled(list.length); st.i = 0;
      if (list.length > 1 && st.order[0] === st.last) { const t = st.order[0]; st.order[0] = st.order[1]; st.order[1] = t; }
    }
    const idx = st.order[st.i++]; st.last = idx;
    return list[idx];
  };

  // ------------------------------------------------------------------ SFX layers
  snd.sfx = (recipe, { gain = 1, rate = 1 } = {}) => {
    if (!snd.ready()) return null;
    const R = snd.manifest.recipes && snd.manifest.recipes[recipe];
    if (!R) return null;
    const c = snd.ctx, t0 = c.currentTime + 0.004;
    const used = new Set();
    let dur = 0, n = 0;
    for (const L of R) {
      const bank = snd.manifest.banks[L.from];
      if (!bank || !bank.length) continue;
      const name = snd._pick(L.from, bank, used); used.add(name);
      const buf = snd.buffers.get('sfx/' + name + '.wav'); if (!buf) continue;
      try {
        const src = c.createBufferSource(); src.buffer = buf;
        const r = (L.rate ? L.rate[0] + Math.random() * (L.rate[1] - L.rate[0]) : 1) * rate;
        src.playbackRate.value = Math.max(0.5, Math.min(2.0, r));
        const g = c.createGain();
        g.gain.value = (L.gain != null ? L.gain : 1) * gain * (0.93 + Math.random() * 0.14);
        src.connect(g); g.connect(snd.sfxBus);
        const dl = L.delay ? L.delay[0] + Math.random() * (L.delay[1] - L.delay[0]) : 0;
        src.start(t0 + dl);
        dur = Math.max(dur, dl + buf.duration / Math.max(0.5, r));
        n++;
      } catch (e) { /* a broken layer never stops the game */ }
    }
    if (!n) return null;
    snd.stats.sfx[recipe] = (snd.stats.sfx[recipe] || 0) + 1;
    snd._log('sfx', recipe, { gain: +gain.toFixed(2) });
    return { recipe, dur: +dur.toFixed(3), layers: n };
  };

  // ------------------------------------------------------------------ vocals
  snd._killVoice = (fade = 0.06) => {
    const v = snd._voice; if (!v) return;
    snd._voice = null;
    if (!snd.ctx) return;
    try {
      const now = snd.ctx.currentTime;
      const g = v.g.gain;
      g.cancelScheduledValues(now);
      g.setValueAtTime(g.value, now);
      g.linearRampToValueAtTime(0.0001, now + fade);
      v.src.stop(now + fade + 0.03);
      snd.stats.interrupts++;
    } catch (e) { /* ignore */ }
  };

  snd.vocal = (cat, { gain = 1, priority = null, force = false, maxDur = null } = {}) => {
    if (!snd.ready()) return null;
    const list = snd.manifest.voice && snd.manifest.voice[cat];
    if (!list || !list.length) return null;
    const c = snd.ctx, now = c.currentTime;
    const pr = priority != null ? priority : (VOICE_PRIORITY[cat] != null ? VOICE_PRIORITY[cat] : 2);
    const cd = VOICE_COOLDOWN[cat] != null ? VOICE_COOLDOWN[cat] : 0.8;
    if (!force) {
      if (snd._voiceCool[cat] != null && now - snd._voiceCool[cat] < cd) { snd.stats.skipped++; return null; }
      const cur = snd._voice;
      const curLive = !!(cur && now < cur.end - 0.06);
      // a voice that started in the last 100 ms is only cut by a higher-priority reaction;
      // otherwise every hit gets its own reaction and a lower-priority one waits its turn
      if (now - snd._lastVoiceStart < 0.10 && !(curLive && pr > cur.priority)) { snd.stats.skipped++; return null; }
      if (curLive && cur.priority > pr) { snd.stats.skipped++; return null; }
    }
    const path = snd._pickVoice(cat, list);
    const buf = snd.buffers.get(path);
    if (!buf) return null;
    if (snd._voice) snd._killVoice(0.07);
    try {
      const src = c.createBufferSource(); src.buffer = buf;
      const g = c.createGain();
      const vg = (snd.manifest.vocalGain && snd.manifest.vocalGain[cat] != null ? snd.manifest.vocalGain[cat] : 1) * gain;
      g.gain.value = vg;
      src.connect(g); g.connect(snd.voiceBus);
      const startAt = now + 0.008;
      src.start(startAt);
      let dur = buf.duration, end = startAt + dur;
      if (maxDur && dur > maxDur) {
        end = startAt + maxDur;
        g.gain.setValueAtTime(vg, startAt + maxDur - 0.25);
        g.gain.linearRampToValueAtTime(0.0001, startAt + maxDur);
        try { src.stop(startAt + maxDur + 0.04); } catch (e) { /* ignore */ }
      }
      snd._voice = { src, g, cat, priority: pr, end, name: path, t0: startAt };
      snd._voiceCool[cat] = now; snd._lastVoiceStart = now;
      snd.stats.voices[cat] = (snd.stats.voices[cat] || 0) + 1;
      snd._log('voice', cat, { clip: path.replace(/^voice\//, '').replace(/\.mp3$/, ''), gain: +gain.toFixed(2) });
      return { cat, clip: path, dur: +(end - startAt).toFixed(3), end };
    } catch (e) { return null; }
  };

  // ------------------------------------------------------------------ impact transients
  snd.arm = (hint) => { snd._arm = Object.assign({ at: nowMs() }, hint || {}); };

  snd._takeArm = () => {
    const a = snd._arm; snd._arm = null;
    if (!a) return null;
    return (nowMs() - a.at) < 400 ? a : null;
  };

  // rig.audio.playImpact(out, bodyEvent) - called by reaction.js applyHit; the transient hint
  // armed by NpcActor's strike methods says which weapon / fist speed made the contact.
  snd.playImpact = (impact, bodyEvent) => {
    const hint = snd._takeArm();
    if (!impact) return;
    snd.stats.impacts++;
    if (!snd.ready()) return;
    const part = impact.part || 'chest';
    const isHead = part === 'head';
    const isBody = part === 'chest' || part === 'pelvis';
    const surface = impact.surface || 'knuckle';
    const kind = hint && hint.kind ? hint.kind : (surface === 'weapon' ? 'stab' : 'punch');
    const speed = hint && hint.speed != null ? +hint.speed : +impact.contactVelocity || 0;
    const imp = impact.impulse != null ? +impact.impulse : (+impact.appliedImpulse || 0);
    const rate = Math.max(0.82, Math.min(1.16, 1.12 - speed * 0.036));
    void bodyEvent;

    if (kind === 'stab') {
      const deep = !!((hint && (hint.bladeLength >= 0.16 || hint.penetration >= 0.10)) || speed >= 5.5);
      snd.sfx('stab', { gain: deep ? 0.95 : 0.76, rate });
      if (deep) snd.sfx('wet', { gain: 0.48, rate: 1 });
      if (isBody || isHead) snd.vocal(deep ? 'stab' : 'stab', { gain: deep ? 1.02 : 0.86, priority: deep ? 3 : 2 });
      else if (deep) snd.vocal('severed', { gain: 0.95, priority: 3 });
      return;
    }

    if (kind === 'slash') {
      const gash = speed >= 6.2 || !!((hint && hint.cutLengthM >= 0.20));
      snd.sfx('slash', { gain: gash ? 0.95 : 0.78, rate });
      if (gash || isBody) snd.sfx('wet', { gain: gash ? 0.48 : 0.26, rate: 1 });
      const limbPart = !isHead && !isBody;
      if (impact.zone === 'neck' || (limbPart && gash)) snd.vocal('severed', { gain: 0.98, priority: 4 });
      else if ((isBody || isHead) && gash) snd.vocal('severed', { gain: 0.92, priority: 3 });
      else if (isBody || isHead) snd.vocal('stab', { gain: 0.82, priority: 2 });
      return;
    }

    if (kind === 'hammer') {
      const heavy = Math.max(0, Math.min(1, (speed - 4) / 5));
      snd.sfx('hammer', { gain: 0.72 + 0.30 * heavy, rate: 1.06 - 0.14 * heavy });
      if (isHead) {
        const hardHit = speed >= 6.5 || imp >= 45 || impact.fracture;
        snd.vocal(hardHit ? 'head_hard' : 'head_light', { gain: hardHit ? 1.05 : 0.95 });
      } else if (isBody) {
        const hardHit = speed >= 4.5 || imp >= 35 || impact.fracture;
        snd.vocal(hardHit ? 'body_hard' : 'body_soft', { gain: hardHit ? 1.05 : 0.9 });
      } else {
        snd.vocal('body_soft', { gain: 0.72, priority: 1 });
      }
      return;
    }

    // bare fist / palm / open hand
    if (surface === 'palm' || (isHead && (speed < 3.0 || imp < 9))) {
      snd.sfx('slap', { gain: isHead ? 0.72 + 0.24 * Math.min(1, speed / 3) : 0.6, rate });
      snd.vocal('slap', { gain: 0.92 });
      return;
    }
    if (isHead) {
      const hardHit = speed >= 6.3 || imp >= 26;
      if (hardHit) {
        snd.sfx('head_hard', { gain: 0.96, rate });
        snd.vocal('head_hard', { gain: 1.05 });
      } else {
        snd.sfx('head_light', { gain: 0.78, rate });
        snd.vocal('head_light', { gain: 0.9 });
      }
      return;
    }
    if (isBody) {
      const hardHit = speed >= 6.0 || imp >= 22;
      if (hardHit) {
        snd.sfx('body_hit_hard', { gain: 0.96, rate });
        snd.vocal('body_hard', { gain: 1.05 });
      } else if (speed >= 3.2 || imp >= 12) {
        snd.sfx('body_hit', { gain: 0.8, rate });
        snd.vocal('body_soft', { gain: 0.9 });
      } else {
        snd.sfx('body_hit', { gain: 0.5, rate: Math.min(1.12, rate + 0.05) });
        snd.vocal('body_soft', { gain: 0.78, priority: 1 });
      }
      return;
    }
    // limb / guarded block: impact only, no voice (handled by fracture / dislocation events)
    const rec = speed >= 6 ? 'punch_hard' : speed >= 3.2 ? 'punch_med' : 'punch_light';
    snd.sfx(rec, { gain: (0.62 + 0.3 * Math.min(1, speed / 9)) * (surface === 'knuckle' ? 0.85 : 1), rate: Math.min(1.14, rate + 0.06) });
  };

  // ------------------------------------------------------------------ padded wall / floor slams
  // Called for every cushion contact with closing speed >= 0.8 m/s; the strongest contact of
  // the frame wins and is played once from update().
  snd.playCushion = (hit) => {
    if (!hit || !(hit.closing >= 0.8)) return;
    const p = snd._cushion;
    if (!p || hit.closing > p.closing) snd._cushion = { part: hit.part, closing: hit.closing, surface: hit.surface };
  };

  snd._flushCushion = () => {
    const c0 = snd._cushion; snd._cushion = null;
    if (!c0 || !snd.ready()) return;
    const now = snd.ctx.currentTime;
    if (now - snd._lastCushionT < 0.10) return;
    const part = c0.part || 'chest';
    const isHead = part === 'head', isBody = part === 'chest' || part === 'pelvis';
    const v = c0.closing;
    const norm = Math.max(0, Math.min(1, (v - 0.8) / 8));
    const rate = 1.12 - 0.22 * norm;
    if (v >= 2.4) snd.sfx('slam_hard', { gain: 0.42 + 0.52 * norm, rate });
    else snd.sfx('slam_soft', { gain: 0.3 + 0.3 * Math.min(1, (v - 0.8) / 1.6), rate: 1.05 - 0.1 * norm });
    snd.stats.cushions++;
    snd._lastCushionT = now;
    if (isHead) {
      if (v >= 5.4) snd.vocal('head_hard', { gain: 1.0, priority: 3 });
      else if (v >= 3.0) snd.vocal('head_light', { gain: 0.86, priority: 2 });
      else if (v >= 2.2) snd.vocal('slap', { gain: 0.74, priority: 1 });
    } else if (isBody) {
      if (v >= 3.4) snd.vocal('body_hard', { gain: 1.0, priority: 3 });
      else if (v >= 1.5) snd.vocal('body_soft', { gain: 0.86, priority: 1 });
    }
  };

  // ------------------------------------------------------------------ bone / joint events
  snd.onFracture = (rec) => {
    if (!rec || !snd.ready()) return;
    const j = rec.joint || '';
    snd.stats.fractures++;
    if (j === 'skull') {
      snd.sfx('bone', { gain: 0.9, rate: 0.92 });
      snd.vocal('head_hard', { gain: 1.08, priority: 4, force: true });
    } else if (j === 'ribs') {
      snd.sfx('bone', { gain: 0.86, rate: 0.95 });
      snd.vocal('ribs', { gain: 1.05, priority: 4 });
    } else {
      const r = LEG_JOINTS[j] ? 0.94 : ARM_JOINTS[j] ? 1.04 : 0.97;
      snd.sfx('bone', { gain: 0.88, rate: r });
      snd.vocal('limb', { gain: 1.05, priority: 3 });
    }
  };

  snd.onJoint = (ev) => {
    // dislocated shoulder (or any joint popped out without a break): dull pop + limb yelp
    if (!ev || ev.state !== 'dislocated' || !snd.ready()) return;
    snd.stats.joints++;
    snd.sfx('bone', { gain: 0.5, rate: 1.12 });
    snd.vocal('limb', { gain: 1.0, priority: 3 });
  };

  snd.onRibCrack = (ev) => {
    if (!ev || !snd.ready()) return;
    snd.stats.ribs++;
    const sev = ev.sev != null ? +ev.sev : 0.6;
    snd.sfx('bone', { gain: 0.6 + 0.3 * Math.max(0, Math.min(1, sev)), rate: 0.98 });
    snd.vocal('ribs', { gain: 0.95 + 0.1 * Math.max(0, Math.min(1, sev)), priority: 4 });
  };

  // ------------------------------------------------------------------ organ pulling (PainAudio hook)
  // Each returns true when a real recording was played so PainAudio can skip its synth fallback.
  snd.organSquelch = (scale = 1) => {
    if (!snd.ready()) return false;
    return !!snd.sfx('wet', { gain: Math.min(1, 0.52 * (+scale || 1)), rate: 0.88 + Math.random() * 0.24 });
  };
  snd.organPop = () => {
    if (!snd.ready()) return false;
    snd.sfx('wet', { gain: 0.62, rate: 0.76 + Math.random() * 0.12 });
    snd.sfx('stab', { gain: 0.3, rate: 1.22 });
    return true;
  };
  snd.organVoice = (kind = 'groan', level = 1) => {
    if (!snd.ready()) return false;
    const lv = Math.max(0.3, Math.min(1.2, +level || 1));
    const g = 0.82 + 0.22 * Math.max(0, Math.min(1, (lv - 0.8) / 0.4));
    if (kind === 'scream') snd.vocal(Math.random() < 0.7 ? 'severed' : 'stab', { gain: g, priority: 4, force: true });
    else if (kind === 'whimper') snd.vocal('stab', { gain: 0.78 * g, priority: 2 });
    else snd.vocal('stab', { gain: 0.9 * g, priority: 2 });
    return true;
  };

  // ------------------------------------------------------------------ frame / lifecycle
  snd.update = (dt) => {
    void dt;
    if (!snd.ctx) return;
    snd._flushCushion();
    const v = snd._voice;
    if (v && snd.ctx.currentTime > v.end + 0.08) snd._voice = null;
  };

  snd.reset = () => {
    if (snd.ctx) snd._killVoice(0.03);
    snd._voice = null; snd._arm = null; snd._cushion = null;
    snd._voiceCool = {}; snd._lastVoiceStart = -9; snd._lastCushionT = -9;
    snd.log.length = 0;
  };

  snd.summary = () => ({
    ready: snd.ready(), ctx: snd.ctx ? snd.ctx.state : 'none',
    decoded: snd.buffers.size, expected: snd._fileList().length,
    sfx: Object.assign({}, snd.stats.sfx), voices: Object.assign({}, snd.stats.voices),
    impacts: snd.stats.impacts, cushions: snd.stats.cushions, fractures: snd.stats.fractures,
    joints: snd.stats.joints, ribs: snd.stats.ribs, interrupts: snd.stats.interrupts, skipped: snd.stats.skipped,
    currentVoice: snd._voice ? { cat: snd._voice.cat, clip: snd._voice.name } : null,
    log: snd.log.slice(-18), errors: snd._decodeErrors.slice(), loadError: snd._loadError,
  });

  if (ctx) snd.setCtx(ctx);
  return snd;
}
