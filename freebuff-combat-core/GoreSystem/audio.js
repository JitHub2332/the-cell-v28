// =====================================================================================
// GoreSystem/audio.js - 4-layer spatialized impact audio with a 16-source ring buffer.
//
// Every impact is a composite of four layers, all routed through one spatial panner:
//   body  - low thump (body mass / impulse)
//   flesh - mid smack (skin contact, speed)
//   bone  - high crack (hardness: bone, hard surface, edges)
//   cloth - short high rustle (clothing / secondary)
//
// 16 reusable spatial sources (PannerNode + per-layer gains) are used in a ring: when
// all 16 are busy the oldest voice is recycled. Procedural synthesis by default (no
// audio files); a host can provide its own AudioBuffers per layer in opts.buffers.
// Works headless: with no AudioContext the ring, gains and spatial data are still
// computed and recorded so tests and servers can drive it.
// =====================================================================================

export const IMPACT_AUDIO_LIMITS = { SOURCES: 16, LAYERS: 4 };
export const AUDIO_LAYERS = ['body', 'flesh', 'bone', 'cloth'];

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

export function createImpactAudio(opts = {}) {
  const ctx = opts.ctx || null;
  const destination = opts.destination || (ctx && ctx.destination) || null;
  const rand = typeof opts.rand === 'function' ? opts.rand : Math.random;
  const buffers = opts.buffers || null;          // { body: AudioBuffer[], flesh: [...], bone: [...], cloth: [...] }
  const volume = opts.volume != null ? opts.volume : 0.9;
  const sources = IMPACT_AUDIO_LIMITS.SOURCES;

  let master = null, noise = null;
  if (ctx) {
    try {
      master = ctx.createGain();
      master.gain.value = volume;
      master.connect(destination);
    } catch (e) { master = null; }
  }

  // 16-source ring buffer
  const voices = [];
  for (let i = 0; i < sources; i++) {
    const v = { slot: i, active: false, everUsed: false, startedAt: 0, layerGains: null, panner: null, nodes: [], point: { x: 0, y: 0, z: 0 } };
    if (ctx && master) {
      try {
        const panner = ctx.createPanner ? ctx.createPanner() : null;
        if (panner) {
          panner.panningModel = 'HRTF';
          panner.distanceModel = 'inverse';
          panner.refDistance = 1.0;
          panner.maxDistance = 24;
          panner.rolloffFactor = 1.2;
          panner.connect(master);
        }
        v.panner = panner;
        v.layerGains = {};
        for (const layer of AUDIO_LAYERS) {
          const g = ctx.createGain();
          g.gain.value = 0;
          if (panner) g.connect(panner); else g.connect(master);
          v.layerGains[layer] = g;
        }
      } catch (e) { /* headless-safe */ }
    }
    voices.push(v);
  }
  let ringNext = 0, plays = 0, dropped = 0, time = 0;
  const history = [];

  function ensureNoise() {
    if (noise || !ctx) return;
    try {
      const len = Math.floor(ctx.sampleRate * 0.5);
      noise = ctx.createBuffer(1, len, ctx.sampleRate);
      const d = noise.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = rand() * 2 - 1;
    } catch (e) { noise = null; }
  }

  function stopVoice(v) {
    if (!ctx) { v.active = false; return; }
    for (const n of v.nodes) { try { n.stop ? n.stop(0) : n.disconnect(); } catch (e) { /* ignore */ } try { n.disconnect(); } catch (e) { /* ignore */ } }
    v.nodes.length = 0;
    v.active = false;
  }

  // per-layer gains from the impact description
  function layerGainsFor(impact = {}) {
    const speed = clamp(impact.speed != null ? impact.speed : (impact.contactVelocity || 0), 0, 14);
    const impulse = clamp(impact.impulse != null ? impact.impulse : 0, 0, 160);
    const hardness = impact.hardness != null ? impact.hardness : (impact.surface === 'edge' ? 3.4 : impact.surface === 'concrete' || impact.surface === 'steel' ? 3.0 : 1.0);
    const zone = impact.zone || impact.part || 'body';
    const sizeK = zone === 'chest' || zone === 'pelvis' ? 1.25 : zone === 'head' ? 0.9 : 0.7;
    const power = clamp(0.25 + impulse / 90 + speed / 22, 0.2, 1.4);
    return {
      body: clamp((0.35 + 0.65 * clamp(impulse / 85, 0, 1)) * sizeK * power, 0, 1.5),
      flesh: clamp((0.25 + 0.75 * clamp(speed / 7, 0, 1)) * (zone === 'head' ? 1.1 : 0.95) * power, 0, 1.5),
      bone: clamp((hardness - 0.9) * 0.35 + (zone === 'head' ? 0.25 : 0.05) + clamp((speed - 3) / 12, 0, 0.5), 0, 1.5),
      cloth: clamp(0.18 + 0.22 * power + (zone !== 'head' ? 0.12 : 0), 0, 1.0)
    };
  }

  function spatialFor(point, listener) {
    const l = listener || { position: { x: 0, y: 1.6, z: 0 }, forward: { x: 0, y: 0, z: -1 }, up: { x: 0, y: 1, z: 0 } };
    const p = point || { x: 0, y: 1.2, z: 0 };
    const dx = p.x - l.position.x, dy = p.y - l.position.y, dz = p.z - l.position.z;
    const dist = Math.hypot(dx, dy, dz);
    return {
      position: { x: p.x, y: p.y, z: p.z }, distance: +dist.toFixed(3),
      gain: +(1 / (1 + Math.max(0, dist - 1) * 1.2)).toFixed(3) * volume,
      pan: dist > 1e-4 ? { x: +(dx / dist).toFixed(3), y: +(dy / dist).toFixed(3), z: +(dz / dist).toFixed(3) } : { x: 0, y: 0, z: 0 }
    };
  }

  let listenerRef = { position: { x: 0, y: 1.6, z: 0 }, forward: { x: 0, y: 0, z: -1 }, up: { x: 0, y: 1, z: 0 } };

  // Synthesize one layer into the voice's layer gain node.
  function synthLayer(v, layer, gain, when, variant) {
    if (!ctx || !v.layerGains) return;
    const gOut = v.layerGains[layer];
    gOut.gain.setValueAtTime(Math.max(0.0001, gain), when);
    ensureNoise();
    const addNoise = (freq, type, dur, peak, q = 0.8, rate = 1) => {
      if (!noise) return;
      const src = ctx.createBufferSource(); src.buffer = noise; src.playbackRate.value = rate;
      const f = ctx.createBiquadFilter(); f.type = type; f.frequency.setValueAtTime(freq * variant, when); f.Q.value = q;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, when);
      g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), when + 0.004);
      g.gain.exponentialRampToValueAtTime(0.0001, when + dur);
      src.connect(f); f.connect(g); g.connect(gOut);
      src.start(when); src.stop(when + dur + 0.02);
      v.nodes.push(src);
      return f;
    };
    const addTone = (freq, freqTo, dur, peak) => {
      const o = ctx.createOscillator(); o.type = 'sine';
      o.frequency.setValueAtTime(freq * variant, when);
      if (freqTo) o.frequency.exponentialRampToValueAtTime(freqTo * variant, when + dur);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, when);
      g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), when + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0001, when + dur);
      o.connect(g); g.connect(gOut);
      o.start(when); o.stop(when + dur + 0.02);
      v.nodes.push(o);
    };
    if (layer === 'body') { addTone(92, 46, 0.16, gain * 0.55); addNoise(240, 'lowpass', 0.13, gain * 0.32, 0.7); }
    else if (layer === 'flesh') { addNoise(1300, 'bandpass', 0.06, gain * 0.42, 1.0, 1.05); addNoise(420, 'lowpass', 0.09, gain * 0.28, 0.7); }
    else if (layer === 'bone') { addNoise(2600, 'bandpass', 0.04, gain * 0.34, 2.0, 1.2); addNoise(3800, 'highpass', 0.025, gain * 0.18, 1.0, 1.3); }
    else if (layer === 'cloth') { addNoise(3000, 'highpass', 0.07, gain * 0.10, 0.8, 1.1); }
  }

  function playImpact(impact = {}, extra = null) {
    const point = impact.point || (extra && extra.point) || { x: 0, y: 1.2, z: 0 };
    const gains = layerGainsFor(Object.assign({}, impact, extra || {}));
    const spatial = spatialFor(point, listenerRef);
    const slot = ringNext;
    ringNext = (ringNext + 1) % sources;
    const v = voices[slot];
    const now = ctx ? (ctx.currentTime + 0.002) : time;
    if (v.everUsed) dropped++;               // recycled oldest / next in ring
    stopVoice(v);
    v.active = true; v.everUsed = true; v.startedAt = now; v.point = spatial.position;
    v.gains = gains; v.spatial = spatial; v.layerOrder = AUDIO_LAYERS.slice();
    const variant = 0.94 + rand() * 0.12;
    plays++;
    if (ctx && v.layerGains) {
      try {
        if (v.panner) {
          if (v.panner.positionX) {
            v.panner.positionX.setValueAtTime(point.x, now);
            v.panner.positionY.setValueAtTime(point.y, now);
            v.panner.positionZ.setValueAtTime(point.z, now);
          } else if (v.panner.setPosition) v.panner.setPosition(point.x, point.y, point.z);
        }
        for (const layer of AUDIO_LAYERS) {
          const bufList = buffers && buffers[layer];
          if (bufList && bufList.length) {
            const src = ctx.createBufferSource();
            src.buffer = bufList[Math.floor(rand() * bufList.length)];
            const g = ctx.createGain(); g.gain.value = gains[layer];
            src.connect(g); g.connect(v.layerGains[layer]);
            src.start(now);
            v.nodes.push(src);
            v.layerGains[layer].gain.setValueAtTime(1, now);
          } else {
            synthLayer(v, layer, gains[layer], now, variant);
          }
        }
      } catch (e) { /* audio must never break the game */ }
    }
    const rec = { t: +time.toFixed(3), slot, point: spatial.position, gains, spatial, layers: AUDIO_LAYERS.slice() };
    history.push(rec);
    if (history.length > 64) history.shift();
    // a voice auto-frees after its longest layer (0.5 s is enough for all layers)
    if (!ctx) v.active = false;              // headless: no playback tail to track
    return rec;
  }

  function setListener(pos = { x: 0, y: 1.6, z: 0 }, forward = { x: 0, y: 0, z: -1 }, up = { x: 0, y: 1, z: 0 }) {
    listenerRef = { position: { ...pos }, forward: { ...forward }, up: { ...up } };
    if (ctx && ctx.listener) {
      try {
        const L = ctx.listener;
        if (L.positionX) {
          L.positionX.setValueAtTime(pos.x, ctx.currentTime);
          L.positionY.setValueAtTime(pos.y, ctx.currentTime);
          L.positionZ.setValueAtTime(pos.z, ctx.currentTime);
          L.forwardX.setValueAtTime(forward.x, ctx.currentTime);
          L.forwardY.setValueAtTime(forward.y, ctx.currentTime);
          L.forwardZ.setValueAtTime(forward.z, ctx.currentTime);
          L.upX.setValueAtTime(up.x, ctx.currentTime);
          L.upY.setValueAtTime(up.y, ctx.currentTime);
          L.upZ.setValueAtTime(up.z, ctx.currentTime);
        } else {
          L.setPosition(pos.x, pos.y, pos.z);
          L.setOrientation(forward.x, forward.y, forward.z, up.x, up.y, up.z);
        }
      } catch (e) { /* ignore */ }
    }
    return listenerRef;
  }

  function update(dt = 0) {
    time += Math.max(0, dt);
    if (!ctx) return;
    const now = ctx.currentTime;
    for (const v of voices) {
      if (v.active && now - v.startedAt > 0.75) stopVoice(v);
    }
  }

  function reset() {
    for (const v of voices) stopVoice(v);
    ringNext = 0; plays = 0; dropped = 0; time = 0; history.length = 0;
  }

  function stats() {
    return {
      sources, layers: AUDIO_LAYERS.slice(),
      voiceRing: sources, nextSlot: ringNext,
      active: voices.filter((v) => v.active).length,
      plays, recycled: dropped,
      history: history.length, live: !!ctx
    };
  }

  return {
    layers: AUDIO_LAYERS.slice(), sourceRingSize: sources, layerCount: IMPACT_AUDIO_LIMITS.LAYERS,
    playImpact, play: playImpact, setListener, update, reset, stats,
    voices, history,
    layerGainsFor, spatialFor,
    setVolume: (v) => { if (master) try { master.gain.value = v; } catch (e) { /* ignore */ } }
  };
}
