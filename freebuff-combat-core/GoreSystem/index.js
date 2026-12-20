// =====================================================================================
// GoreSystem/index.js - one entry point for blood, facial trauma, wicking and audio.
//
//   const gore = createGoreSystem({ scene, floorY, raycast, ctx, surfaces, head });
//   rig = createHitReactionSystem(..., { gore, audio: gore.audio });
//   gore.attachRig(rig);
//
// onHit() turns a hit result into localized blood: facial bruise/cut/nosebleed,
// directional splatter, persistent knuckle blood, cloth soak; update() feeds the
// body model's continuous bleed sites into world-anchored pools.
// =====================================================================================
import { createBloodSystem, BLOOD_LIMITS } from './blood.js';
import { createFacialTrauma, FACE_POINTS, faceUV } from './facial.js';
import { createBloodWicking, SOAK_MASK_SIZE } from './wicking.js';
import { createImpactAudio, AUDIO_LAYERS, IMPACT_AUDIO_LIMITS } from './audio.js';

export { createBloodSystem, BLOOD_LIMITS, createFacialTrauma, FACE_POINTS, faceUV,
  createBloodWicking, SOAK_MASK_SIZE, createImpactAudio, AUDIO_LAYERS, IMPACT_AUDIO_LIMITS };

const V3 = (x, y, z) => ({ x, y, z });
const add = (a, b) => V3(a.x + b.x, a.y + b.y, a.z + b.z);
const rotQ = (q, v) => {
  const { x, y, z, w } = q;
  const tx = 2 * (y * v.z - z * v.y), ty = 2 * (z * v.x - x * v.z), tz = 2 * (x * v.y - y * v.x);
  return V3(v.x + w * tx + (y * tz - z * ty), v.y + w * ty + (z * tx - x * tz), v.z + w * tz + (x * ty - y * tx));
};

export function createGoreSystem(opts = {}) {
  const blood = opts.blood === null ? null : createBloodSystem(Object.assign({
    scene: opts.scene, raycast: opts.raycast, floorY: opts.floorY, rand: opts.rand
  }, opts.blood || {}));
  const facial = opts.facial === null ? null : createFacialTrauma(Object.assign({
    head: opts.head, rand: opts.rand
  }, opts.facial || {}));
  const wicking = (opts.wicking === null || !opts.surfaces) ? null
    : createBloodWicking(Object.assign({ surfaces: opts.surfaces, mapPoint: opts.mapPoint }, opts.wicking || {}));
  const audio = opts.audio === null ? null : createImpactAudio(Object.assign({
    ctx: opts.ctx, destination: opts.destination, buffers: opts.audioBuffers, rand: opts.rand, volume: opts.volume
  }, typeof opts.audio === 'object' ? opts.audio : {}));
  let rig = null;
  const knuckleSideHint = { L: false, R: false };

  function attachRig(r) { rig = r || null; return rig; }
  function frame(part) {
    if (!rig || !rig.doll) return null;
    const b = rig.doll.bodies.get(part);
    if (!b) return null;
    return { p: b.rb.translation(), q: b.rb.rotation() };
  }
  function localToWorld(part, local) {
    const f = frame(part);
    if (!f) return null;
    const st = rig.doll.stature || 1;
    return add(f.p, rotQ(f.q, V3(local.x * st, local.y * st, local.z * st)));
  }

  // Turn a hit result (from reaction.js) into localized gore.
  function onHit(out, bodyEvent, B) {
    const part = out.part || 'head';
    const point = out.point || V3(0, 1.5, 0);
    const dir = out.dir || V3(0, 0, 1);
    const g = out.g || 0, omega = out.omega || 0;
    const surface = out.surface || 'knuckle';
    const boxing = bodyEvent && bodyEvent.boxing != null ? bodyEvent.boxing : false;
    // 1. facial / body hit-zone trauma
    if (facial) {
      const fh = facial.hit({
        part, headLocal: out.coords && out.coords.headLocal, local: out.coords && out.coords.partLocal,
        g, omega, surface, boxing, zone: out.zone || null
      });
      // nosebleed / cut points -> droplets and splatter at the hit
      const hp = frame('head');
      if (fh.nosebleed && hp) {
        const origin = localToWorld('head', FACE_POINTS.noseTip) || point;
        if (blood) {
          blood.spurt(origin.x, origin.y, origin.z, { x: dir.x * 0.8, y: 0.4, z: dir.z * 0.8 }, 5);
          blood.splatter({ origin, dir: { x: dir.x, y: Math.min(-0.15, dir.y - 0.2), z: dir.z }, amount: 0.7 });
        }
      }
      if (fh.cut && blood) {
        const origin = localToWorld('head', out.coords && out.coords.headLocal) || point;
        blood.splatter({ origin, dir, amount: 1.0 });
      }
      if (fh.points) {
        for (const pt of fh.points) {
          if (pt.kind !== 'eye') continue;
          const origin = localToWorld('head', pt.local);
          if (origin && blood) blood.burst(origin, { x: dir.x, y: 0.2, z: dir.z }, { n: 4, speed: 1.4 });
        }
      }
    }
    // 2. body cut / heavy impact splatter
    if (blood) {
      if (g > 90 || out.impulse > 70) {
        blood.splatter({ origin: point, dir, amount: Math.min(1.4, 0.5 + g / 260 + out.impulse / 220) });
      } else if (bodyEvent && (bodyEvent.teeth || bodyEvent.split)) {
        blood.burst(point, dir, { n: 14, speed: 2.8 });
        blood.splatter({ origin: point, dir, amount: 1.2 });
        if (bodyEvent.teeth) blood.teeth(point.x, point.y, point.z, dir, bodyEvent.teeth);
      } else if (g > 55 || out.impulse > 40) {
        blood.spurt(point.x, point.y, point.z, { x: dir.x * 0.6, y: 0.25, z: dir.z * 0.6 }, 4);
      }
    }
    // 3. persistent knuckle blood on the striking hand
    const handKey = out.handSide || (facial && facial.state.faceBlood > 0.2 ? 'R' : null);
    if (handKey && B && (B.faceBlood > 0.2 || (B.sites && B.sites.length))) {
      const knSurface = /knuckle|palm|glove/.test(surface);
      if (knSurface) {
        if (blood) blood.smear(handKey, point, dir, 0.24);
        if (facial) facial.paintKnuckle(handKey, point, dir, 0.24);
        knuckleSideHint[handKey] = true;
      }
    }
    // 4. cloth / body soak at the hit location
    if (wicking) {
      // host hook: map a hit part/event to a cloth surface index (default: surface 0)
      const raw = typeof opts.surfaceFor === 'function' ? opts.surfaceFor(part, out, wicking.surfaces) : 0;
      const si = raw == null ? -1 : Math.max(0, Math.min(wicking.surfaces.length - 1, raw | 0));
      if (raw != null && si >= 0 && wicking.surfaces.length) wicking.paint(si, point, 0.28);
    }
    // 5. impact audio (4 layers, 16-source ring)
    if (audio) audio.playImpact(Object.assign({}, out, { bodyEvent }));
  }

  function update(dt = 1 / 60) {
    if (blood) blood.update(dt);
    if (facial) facial.update(dt);
    if (wicking) wicking.update(dt);
    if (audio) audio.update(dt);
    // continuous bleeding: body model sites -> world-anchored bleed sources
    if (blood && rig && rig.body && rig.body.B) {
      const B = rig.body.B;
      const active = new Set();
      for (let i = 0; i < B.sites.length; i++) {
        const s = B.sites[i];
        const id = 'site:' + i;
        const pos = localToWorld(s.part || 'head', s.local || { x: 0, y: 0, z: 0 });
        if (!pos) continue;
        const rate = s.rateNow != null ? s.rateNow : (s.rate || 0);
        if (rate > 0) { blood.setBleedSource(id, { pos, rate, dir: V3(0, -1, 0) }); active.add(id); }
      }
      // drop sources whose wound has clotted / closed (slots 0..31, same budget as B.sites)
      for (let i = 0; i < 32; i++) { const id = 'site:' + i; if (!active.has(id)) blood.removeBleedSource(id); }
    }
  }

  function reset() {
    if (blood) blood.reset();
    if (facial) facial.reset();
    if (wicking) wicking.reset();
    if (audio) audio.reset();
  }

  function stats() {
    return { blood: blood ? blood.stats() : null, facial: facial ? { marks: facial.state.marks.length, knuckles: facial.knuckles() } : null, wicking: wicking ? wicking.stats() : null, audio: audio ? audio.stats() : null };
  }

  return { blood, facial, wicking, audio, attachRig, onHit, update, reset, stats };
}
