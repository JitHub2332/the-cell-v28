// weaponModels.js - v24: a new realistic chef knife built in code, the steel environment for
// the weapons, and ONE mapping from the player's hand to the weapon.
//
// The hand model (playerHands.js, school hand.glb) is mounted in the controller's handMount
// group with GRIP_FIX: wrist at the group origin, fingers along -Z, palm facing -Y. In that
// hand space the closed fist is a tunnel:
//   knuckles   index (-0.025, 0, -0.105)  pinky (+0.036, 0, -0.080)
//   tunnel     centre about (0, -0.026, -0.086), axis across the palm (X)
// v21 put the weapons in the raw grip group (not the hand group) at (0, 0.028, -0.02), so they
// floated at the wrist, pointing along the controller forward axis. v24 puts the handle in the
// closed fingers: the handle axis runs from the heel of the palm (pinky side) out past the
// thumb web, the cutting edge faces the palm side, and the blade is the same line as the handle.
//
// The same grip pose is used for the visual model (main.js: weapon is a child of handMount)
// and for the blade / hammer hit test (handCombat.js: hand pos + quat -> blade base and tip),
// so the hitbox is the blade you see.
import * as THREE from 'three';

// hand-space reference: centre of the closed-fist grip tunnel
export const PALM = { x: 0, y: -0.026, z: -0.086 };
// knife blade in the knife model frame (origin = handle grip centre, +Y to the tip, +Z edge)
export const KNIFE_BLADE = {
  base: [0, 0.072, 0.006], tip: [0, 0.286, -0.004],
  heel: [0, 0.074, 0.032], belly: [0, 0.20, 0.028], length: 0.214, width: 0.05
};
// hammer head centre (hammer_quest.glb: grip at origin, tool +Y, head near the top)
export const HAMMER_HEAD = { center: [0, 0.158, 0], radius: 0.046 };

const _v = new THREE.Vector3();

// pose of a held weapon inside handMount space.
//  kind: 'knife' | 'hammer'   side: 'L' | 'R'   -> { pos:[x,y,z], quat:[x,y,z,w] }
export function weaponGripPose(kind, side) {
  const s = side === 'L' ? 1 : -1;                 // R: thumb web at -X, L: +X
  // handle axis: from the palm heel toward the thumb web, blade continues that line forward
  const u = new THREE.Vector3(s * 0.55, 0, -0.83).normalize();
  let X, Z;
  if (kind === 'hammer') { Z = new THREE.Vector3(0, 1, 0); X = new THREE.Vector3().crossVectors(u, Z); }
  else { Z = new THREE.Vector3(0, -1, 0); X = new THREE.Vector3().crossVectors(u, Z); }   // knife edge faces the palm side
  const m = new THREE.Matrix4().makeBasis(X, u, Z);
  const q = new THREE.Quaternion().setFromRotationMatrix(m);
  const pos = kind === 'hammer' ? [s * 0.001, -0.028, -0.082] : [s * 0.001, -0.026, -0.085];
  return { pos, quat: [q.x, q.y, q.z, q.w] };
}

// floor pose of a loose weapon: flat on the floor.
//  knife: lies on its side (flat of the blade down), blade toward -Z, edge toward -X
//  hammer: head flat, handle along -Z
export function weaponFloorQuat(kind) {
  if (kind === 'knife') {
    const m = new THREE.Matrix4().makeBasis(new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, -1), new THREE.Vector3(-1, 0, 0));
    const q = new THREE.Quaternion().setFromRotationMatrix(m);
    return [q.x, q.y, q.z, q.w];
  }
  const m = new THREE.Matrix4().makeRotationX(-Math.PI / 2);
  const q = new THREE.Quaternion().setFromRotationMatrix(m);
  return [q.x, q.y, q.z, q.w];
}

// world points of the weapon in a hand: hand = { pos:{x,y,z}, quat:{x,y,z,w}, side:'L'|'R', weapon }
// returns { base:{x,y,z}, tip:{x,y,z}, dir:{x,y,z}, head:{x,y,z} } - used for the hit test.
export function weaponPoints(kind, side, pos, quat) {
  const gp = weaponGripPose(kind, side);
  const hq = new THREE.Quaternion(quat.x, quat.y, quat.z, quat.w);
  const gq = new THREE.Quaternion(gp.quat[0], gp.quat[1], gp.quat[2], gp.quat[3]);
  const world = (px, py, pz) => {
    _v.set(px - PALM.x, py - PALM.y, pz - PALM.z).applyQuaternion(hq);
    _v.x += pos.x; _v.y += pos.y; _v.z += pos.z;
    return { x: _v.x, y: _v.y, z: _v.z };
  };
  const model = (mx, my, mz) => {
    _v.set(mx, my, mz).applyQuaternion(gq);
    return world(gp.pos[0] + _v.x, gp.pos[1] + _v.y, gp.pos[2] + _v.z);
  };
  const out = { kind };
  if (kind === 'knife') {
    out.base = model(KNIFE_BLADE.base[0], KNIFE_BLADE.base[1], KNIFE_BLADE.base[2]);
    out.tip = model(KNIFE_BLADE.tip[0], KNIFE_BLADE.tip[1], KNIFE_BLADE.tip[2]);
    out.heel = model(KNIFE_BLADE.heel[0], KNIFE_BLADE.heel[1], KNIFE_BLADE.heel[2]);
    out.dir = norm3(out.tip.x - out.base.x, out.tip.y - out.base.y, out.tip.z - out.base.z);
  } else {
    out.head = model(HAMMER_HEAD.center[0], HAMMER_HEAD.center[1], HAMMER_HEAD.center[2]);
    out.base = model(0, 0.08, 0); out.tip = out.head;
    out.dir = norm3(out.head.x - out.base.x, out.head.y - out.base.y, out.head.z - out.base.z);
  }
  return out;
}
function norm3(x, y, z) { const l = Math.hypot(x, y, z) || 1; return { x: x / l, y: y / l, z: z / l }; }

// ---------------------------------------------------------------- steel environment
// A small studio environment so metal (the knife blade, the hammer head) reflects something.
// Only the weapon materials get it, so the cell lighting does not change.
export function buildWeaponEnv(renderer) {
  try {
    const pmrem = new THREE.PMREMGenerator(renderer);
    const env = pmrem.fromScene(new RoomEnvironmentLite(), 0.04);
    pmrem.dispose();
    return env.texture;
  } catch (e) { return null; }
}
// tiny bright studio box (dark floor, white ceiling strip, two soft side panels)
class RoomEnvironmentLite extends THREE.Scene {
  constructor() {
    super();
    const geo = new THREE.BoxGeometry(1, 1, 1);
    geo.deleteAttribute('uv'); geo.deleteAttribute('normal');
    const add = (color, x, y, z, sx, sy, sz) => {
      const m = new THREE.MeshBasicMaterial({ color, side: THREE.BackSide });
      const mesh = new THREE.Mesh(geo, m);
      mesh.scale.set(sx, sy, sz); mesh.position.set(x, y, z);
      this.add(mesh);
    };
    add(0x3a3f45, 0, 0, 0, 12, 12, 12);                  // room shell
    const panel = (color, x, y, z, sx, sy, sz) => {
      const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide }));
      mesh.scale.set(sx, sy, sz); mesh.position.set(x, y, z); this.add(mesh);
    };
    panel(0xfff6e8, 0, 5.6, 0, 5.0, 0.2, 5.0);            // ceiling lamp panel
    panel(0xdfe9ff, 5.6, 1.5, 0.8, 0.2, 4.0, 5.0);        // right soft box
    panel(0xffe8d0, -5.6, 2.2, -0.6, 0.2, 3.4, 4.0);      // left warm fill
    panel(0x9fb6c8, 0, 2.0, -5.6, 5.0, 3.6, 0.2);         // back wall bounce
  }
}

// ---------------------------------------------------------------- loft helpers
function loftGeometry(sections, { uv = false } = {}) {
  const N = sections[0].length, M = sections.length;
  const pos = [], uvArr = [], idx = [];
  for (let i = 0; i < M; i++) {
    const s = sections[i];
    for (let k = 0; k < N; k++) { pos.push(s[k][0], s[k][1], s[k][2]); if (uv) uvArr.push(k / N, i / (M - 1)); }
  }
  for (let i = 0; i < M - 1; i++) for (let k = 0; k < N; k++) {
    const k2 = (k + 1) % N, a = i * N + k, b = i * N + k2, c = (i + 1) * N + k2, d = (i + 1) * N + k;
    idx.push(a, b, c, a, c, d);
  }
  const cap = (ring) => {
    let cx = 0, cy = 0, cz = 0;
    for (let k = 0; k < N; k++) { const p = pos.slice((ring * N + k) * 3, (ring * N + k) * 3 + 3); cx += p[0]; cy += p[1]; cz += p[2]; }
    cx /= N; cy /= N; cz /= N;
    const ci = pos.length / 3; pos.push(cx, cy, cz); if (uv) uvArr.push(0.5, ring ? 1 : 0);
    for (let k = 0; k < N; k++) { const a = ring * N + k, b = ring * N + ((k + 1) % N); idx.push(ci, a, b); }
  };
  cap(0); cap(M - 1);
  // make the winding outward: signed volume > 0
  let vol = 0;
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
    vol += pos[a] * (pos[b + 1] * pos[c + 2] - pos[b + 2] * pos[c + 1])
         + pos[a + 1] * (pos[b + 2] * pos[c] - pos[b] * pos[c + 2])
         + pos[a + 2] * (pos[b] * pos[c + 1] - pos[b + 1] * pos[c]);
  }
  if (vol < 0) for (let t = 0; t < idx.length; t += 3) { const tmp = idx[t + 1]; idx[t + 1] = idx[t + 2]; idx[t + 2] = tmp; }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  if (uv) g.setAttribute('uv', new THREE.Float32BufferAttribute(uvArr, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}
function superRing(y, a, b, e = 3.0, n = 16) {
  const out = [];
  for (let k = 0; k < n; k++) {
    const t = (k / n) * Math.PI * 2, c = Math.cos(t), s = Math.sin(t);
    const x = a * Math.sign(c) * Math.pow(Math.abs(c), 2 / e);
    const z = b * Math.sign(s) * Math.pow(Math.abs(s), 2 / e);
    out.push([x, y, z]);
  }
  return out;
}

// wood grain texture for the handle (small, generated once)
function woodTexture() {
  try {
    const c = document.createElement('canvas'); c.width = 64; c.height = 256;
    const g = c.getContext('2d');
    g.fillStyle = '#3a2416'; g.fillRect(0, 0, 64, 256);
    let seed = 7;
    const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
    for (let i = 0; i < 90; i++) {
      const x = rnd() * 64, w = 1 + rnd() * 4, dark = rnd() < 0.6;
      g.strokeStyle = dark ? 'rgba(20,10,5,' + (0.18 + rnd() * 0.3).toFixed(2) + ')' : 'rgba(120,78,44,' + (0.10 + rnd() * 0.2).toFixed(2) + ')';
      g.lineWidth = w;
      g.beginPath();
      g.moveTo(x, 0);
      g.bezierCurveTo(x + (rnd() - 0.5) * 10, 85, x + (rnd() - 0.5) * 10, 170, x + (rnd() - 0.5) * 6, 256);
      g.stroke();
    }
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    return tex;
  } catch (e) { return null; }
}

// ---------------------------------------------------------------- the new chef knife
// Local frame: origin = grip centre of the handle; +Y along the handle to the blade tip;
// +Z the cutting edge; +-X the flat sides of the blade.
export function buildKnife({ env = null, scale = 1 } = {}) {
  const group = new THREE.Group();
  group.name = 'ChefKnife_v24';
  const steel = new THREE.MeshStandardMaterial({ color: 0xe4e8ec, metalness: 0.96, roughness: 0.16, envMap: env || null, envMapIntensity: 1.25 });
  const steelDark = new THREE.MeshStandardMaterial({ color: 0x9aa1a9, metalness: 0.92, roughness: 0.30, envMap: env || null, envMapIntensity: 1.0 });
  const wood = new THREE.MeshStandardMaterial({ color: 0xffffff, map: woodTexture(), roughness: 0.46, metalness: 0.0 });
  wood.map && (wood.map.repeat.set(1, 1));

  // --- handle: contoured pakkawood grip, y -0.068 .. +0.060
  {
    const secs = [], H0 = -0.068, H1 = 0.060, M = 22;
    for (let i = 0; i < M; i++) {
      const u = i / (M - 1), y = H0 + (H1 - H0) * u;
      const end = Math.min(1, Math.min(u, 1 - u) / 0.07);
      const rf = Math.pow(Math.sin(Math.min(1, Math.max(0, end)) * Math.PI / 2), 0.55);
      const swell = 0.88 + 0.12 * Math.sin(Math.PI * u);
      secs.push(superRing(y, 0.0106 * swell * rf, 0.0156 * swell * rf, 2.7, 16));
    }
    const mesh = new THREE.Mesh(loftGeometry(secs, { uv: true }), wood);
    mesh.name = 'knife_handle';
    group.add(mesh);
  }
  // --- steel bolster between handle and blade
  {
    const secs = [], M = 8;
    for (let i = 0; i < M; i++) {
      const u = i / (M - 1), y = 0.056 + 0.016 * u;
      const rf = 0.92 + 0.08 * Math.sin(Math.PI * u);
      secs.push(superRing(y, 0.0112 * rf, 0.0166 * rf, 3.4, 16));
    }
    const mesh = new THREE.Mesh(loftGeometry(secs), steelDark);
    mesh.name = 'knife_bolster';
    group.add(mesh);
  }
  // --- three rivets through the handle
  for (const ry of [-0.042, -0.004, 0.032]) {
    const g = new THREE.CylinderGeometry(0.0042, 0.0042, 0.0238, 16);
    const mesh = new THREE.Mesh(g, steelDark);
    mesh.rotation.z = Math.PI / 2;
    mesh.position.set(0, ry, -0.002);
    mesh.name = 'knife_rivet';
    group.add(mesh);
  }
  // --- blade: 21.4 cm chef blade, full flat with a bevel toward the edge
  {
    const EDGE = [[0, 0.0350], [0.12, 0.0352], [0.28, 0.0344], [0.44, 0.0322], [0.58, 0.0280], [0.70, 0.0224],
      [0.80, 0.0160], [0.88, 0.0100], [0.94, 0.0040], [1, -0.0040]];
    const SPINE = [[0, -0.0175], [0.5, -0.0175], [0.70, -0.0170], [0.82, -0.0156], [0.91, -0.0126], [0.97, -0.0078], [1, -0.0040]];
    const lerpTable = (tb, t) => {
      for (let i = 1; i < tb.length; i++) if (t <= tb[i][0]) {
        const a = tb[i - 1], b = tb[i], u = (t - a[0]) / Math.max(1e-6, b[0] - a[0]);
        const s = u * u * (3 - 2 * u);
        return a[1] + (b[1] - a[1]) * s;
      }
      return tb[tb.length - 1][1];
    };
    const Y0 = 0.070, LEN = 0.216, M = 34, secs = [];
    for (let i = 0; i < M; i++) {
      const t = i / (M - 1), y = Y0 + LEN * t;
      const zS = lerpTable(SPINE, t), zE = lerpTable(EDGE, t);
      const zG = zS + 0.42 * (zE - zS), zB = zE - 0.0065;
      const w = Math.max(0.00035, (0.00165 - 0.00085 * t) * (i === M - 1 ? 0.25 : 1));
      secs.push([
        [0, y, zS], [w, y, zS - 0.0011], [w * 0.94, y, zG], [w * 0.34, y, zB],
        [0, y, zE], [-w * 0.34, y, zB], [-w * 0.94, y, zG], [-w, y, zS - 0.0011]
      ]);
    }
    const mesh = new THREE.Mesh(loftGeometry(secs), steel);
    mesh.name = 'knife_blade';
    group.add(mesh);
  }
  group.scale.setScalar(scale);
  group.userData = { weapon: 'knife', model: 'ChefKnife_v24 (procedural)', blade: KNIFE_BLADE, handle: { y0: -0.068, y1: 0.060 }, length: 0.354 };
  group.traverse((o) => { if (o.isMesh) { o.castShadow = false; o.receiveShadow = false; o.frustumCulled = false; } });
  return group;
}

// give the GLB hammer a bright steel look (its atlas is metal-rough; an env map makes it read as steel)
export function dressHammer(root, env) {
  if (!root) return;
  root.traverse((o) => {
    if (!o.isMesh) return;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    for (const m of mats) {
      if (!m) continue;
      if (env) { m.envMap = env; m.envMapIntensity = 0.9; }
      m.metalness = Math.min(1, m.metalness == null ? 0.85 : m.metalness);
      m.roughness = 0.42;
      m.needsUpdate = true;
    }
  });
}
