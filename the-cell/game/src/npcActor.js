// NpcActor: binds the Z-Anatomy NPC (skinned 15-bone body + skinned organ mesh) to the
// FreeBuff Combat Core, and routes every hit through the anatomy database.
//
//   NPC_Body    : 26,506 tris, 699 Z-Anatomy parts (npc_part_tris.bin labels every triangle)
//   NPC_Organs  : 79,937 tris, 1,244 organ structures in 42 organ groups (v3.1 organ layer)
//   NPC_Fascia  : 9,954 tris deep fascia sheets (v3.1, hidden; setFascia(true))
//   NPC_Skin    : optional v4 one-piece solid skin GLB (?skin=solid)
//   physics     : rig = createHitReactionSystem (15 Rapier bodies, 120 Hz, lethal: true)
//   hit routing : knife stab -> surface part + organ ray (vital rules -> injury / death)
//                 hammer     -> blunt core hit through applyHandHit (weapon impulse)
import * as THREE from 'three';
import * as core from '../vendor/freebuff-combat-core/index.js';
import { regionOfIntersection, partFromRegion, regionName, REGION_INFO, WEAPON_SOCKETS } from './bodyMap.js';
import { formatPartLabel, formatOrganLabel, formatCode } from './anatomy.js';
import { SkinFx } from './skinFx.js';
import { BloodFlow } from './bloodFlow.js';
import { classifyFist, classifyHammer, classifyKnife, classifySlash, damageSummary } from './damage.js';
import { CombatResolver } from './combatResolver.js';
import { RagdollCoupling } from './ragdollCoupling.js';
import { TeethSystem } from './teeth.js';
import { CushionImpacts } from './cushionImpacts.js';
import { OrganPull } from './organPull.js';
import { createCombatSound } from './combatSound.js';
import { createNpcBehaviour } from './behaviour/controller.js';
import { bodyGapAt } from './behaviour/impact.js';

export const NPC_HEIGHT_M = 1.701;
export const NPC_STATURE = NPC_HEIGHT_M / core.REFERENCE_HEIGHT_M;   // 0.9556

export function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const V3 = (x = 0, y = 0, z = 0) => ({ x, y, z });
const _cqTmp = new THREE.Quaternion(), _mTmp = new THREE.Matrix4(), _v3tmp = new THREE.Vector3();

// v28: hand roll alignment (see _handRoll). Rest hands: fingers -Y, palm normal -Z.
const _hrP = new THREE.Quaternion(), _hrQ = new THREE.Quaternion(), _hrD = new THREE.Quaternion(), _hrD2 = new THREE.Quaternion();
const _hrFwd = new THREE.Vector3(), _hrPalm = new THREE.Vector3(), _hrT = new THREE.Vector3();
const _hrA = new THREE.Vector3(), _hrB = new THREE.Vector3(), _hrV = new THREE.Vector3();
const _hrPel = new THREE.Vector3(), _hrHead = new THREE.Vector3(), _hrC = new THREE.Vector3();
// Turn a hand bone about its own finger axis so the palm faces the body (the nearest point of
// the spine). The wrist physics body can spin freely, so without this the palm ends up facing
// outward (a flat "stop" hand) instead of a boxing-guard fist. weight 0..1 = step this frame.
function _handRoll(bone, bones, weight) {
  if (!bone || !bone.parent) return;
  bone.parent.updateWorldMatrix(true, false);
  bone.parent.getWorldQuaternion(_hrP);
  _hrQ.copy(_hrP).multiply(bone.quaternion);
  _hrFwd.set(0, -1, 0).applyQuaternion(_hrQ);        // fingers
  _hrPalm.set(0, 0, -1).applyQuaternion(_hrQ);       // palm normal
  bone.getWorldPosition(_hrV);
  bones.pelvis.getWorldPosition(_hrPel); bones.head.getWorldPosition(_hrHead);
  _hrA.subVectors(_hrHead, _hrPel);
  const t = Math.max(0, Math.min(1, _hrB.subVectors(_hrV, _hrPel).dot(_hrA) / Math.max(1e-6, _hrA.lengthSq())));
  _hrC.copy(_hrPel).addScaledVector(_hrA, t);         // nearest point of the spine
  _hrT.subVectors(_hrC, _hrV);
  const dSp = _hrT.length();
  _hrT.addScaledVector(_hrFwd, -_hrT.dot(_hrFwd));
  // fallback only when the fingers point straight at (or straight away from) the spine, e.g. a
  // straight punch: then the spine cannot define the roll -> palm down, a bit in. A guard fist
  // sits ~0.27 m in front of the chest, so the test must be relative to the spine distance.
  if (_hrT.lengthSq() < 0.0625 * dSp * dSp) {
    // arm stretched straight out (a punch): the spine is right behind the fist -> palm down, a bit in
    _hrT.set(_hrC.x - _hrV.x, 0, _hrC.z - _hrV.z);
    const hl = Math.hypot(_hrT.x, _hrT.z) || 1;
    _hrT.set(_hrT.x * 0.35 / hl, -1, _hrT.z * 0.35 / hl);
    _hrT.addScaledVector(_hrFwd, -_hrT.dot(_hrFwd));
  }
  if (_hrT.lengthSq() < 1e-6) return;
  _hrT.normalize();
  // only the roll about the finger axis is corrected: project the palm into the plane that is
  // perpendicular to the fingers first (a flexed wrist tilts the palm toward the fingers, and
  // that tilt made the bare atan2 settle at a wrong fixed point).
  _hrB.copy(_hrPalm).addScaledVector(_hrFwd, -_hrPalm.dot(_hrFwd));
  if (_hrB.lengthSq() < 1e-6) return;
  _hrB.normalize();
  const cs = _hrB.dot(_hrT);
  _hrA.crossVectors(_hrB, _hrT);
  const ang = Math.atan2(_hrA.dot(_hrFwd), cs) * weight;
  if (!Number.isFinite(ang) || Math.abs(ang) < 1e-5) return;
  _hrD.setFromAxisAngle(_hrFwd, ang);
  _hrD2.copy(_hrP).invert().multiply(_hrD).multiply(_hrP);   // world rotation done in parent space
  bone.quaternion.premultiply(_hrD2);
}

export class NpcActor {
  constructor({ RAPIER, world, scene, gltf, floorY = () => 0, raycast = null, seed = 7, lethal = true, ctx = null, anatomy = null, floorBlood = null, cushionWalls = null }) {
    this.RAPIER = RAPIER;
    this.world = world;
    this.scene = scene;
    this.floorY = floorY;
    this.anatomy = anatomy;
    this.floorBlood = floorBlood;
    this.root = gltf.scene;
    scene.add(this.root);

    // --- find the skinned meshes: body + inner organs (+ fascia sheets + outer skin) ---
    this.mesh = null;
    this.organMesh = null;
    this.fasciaMesh = null;
    this.fatMesh = null;           // v17 fat shell derived from the skin SDF (hidden under the skin)
    this.skinMesh = null;          // outer skin (what you see); NPC_Body stays for hits + labels
    this.underMesh = null;         // v3.1 skin-toned body under the v3 skin layer
    this.boneMesh = null;          // v19 dummy skeleton layer (hidden; setLayer('skeleton', true))
    this.clothMesh = null;         // v20 add-on clothing (hoodie + shorts), toggled from the settings menu
    this.eyeMesh = null;           // v20 add-on eyes (sclera + iris) drawn on the skin layer
    this.clothTorn = [];           // v20 torn clothing panels (preset garment seams: 7 panels)
    this.root.traverse((o) => {
      if (!o.isSkinnedMesh) return;
      if (o.name === 'NPC_Organs') this.organMesh = o;
      else if (o.name === 'NPC_Fascia') this.fasciaMesh = o;
      else if (o.name === 'NPC_Fat') this.fatMesh = o;
      else if (o.name === 'NPC_Skin') this.skinMesh = o;
      else if (o.name === 'NPC_Under') this.underMesh = o;
      else if (o.name === 'NPC_Skeleton') this.boneMesh = o;
      else if (o.name.indexOf('NPC_Clothes') === 0) (this._clothKids || (this._clothKids = [])).push(o);   // GLTFLoader: 1 child per panel
      else if (o.name === 'NPC_Eyes') this.eyeMesh = o;
      else this.mesh = o;
    });
    if (this.fasciaMesh) {
      // deep fascia sheets: kept, hidden by default (they cover the muscles); setFascia(true) shows them
      this.fasciaMesh.visible = false;
      this.fasciaMesh.frustumCulled = false;
      if (this.fasciaMesh.material) { this.fasciaMesh.material.vertexColors = true; this.fasciaMesh.material.metalness = 0.0; }
    }
    if (this.fatMesh) {
      // v17 fat layer: hidden by default; vertex-coloured shell 5-24 mm under the skin (never touches it)
      this.fatMesh.visible = false;
      this.fatMesh.frustumCulled = false;
      this.fatMesh.raycast = () => {};
      if (this.fatMesh.material) {
        this.fatMesh.material.vertexColors = true; this.fatMesh.material.metalness = 0.0;
        this.fatMesh.material.roughness = 0.62; this.fatMesh.material.side = THREE.DoubleSide;
      }
      this.fatMesh.geometry.computeBoundingSphere(); this.fatMesh.geometry.boundingSphere.radius *= 2.6;
    }
    if (!this.mesh) throw new Error('NpcActor: no SkinnedMesh in the NPC GLB');
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = false;
    if (this.mesh.material) {
      this.mesh.material.side = THREE.FrontSide;
      this.mesh.material.metalness = 0.0;
      this.mesh.material.vertexColors = true;    // COLOR_0 is white RGB + region alpha: no tint
    }
    // Outer skin layer:
    //  - v4 one-piece solid skin (has TEXCOORD_0 + its own UV atlas): draws instead of NPC_Body;
    //    NPC_Body keeps raycasting for anatomy labels (colorWrite off).
    //  - v3 region skin (inside the GLB, no UV): drawn over the skin-toned body, hits stay on NPC_Body.
    this.solidSkin = !!(this.skinMesh && this.skinMesh.geometry && this.skinMesh.geometry.attributes.uv);
    if (this.underMesh) {
      const um = this.underMesh;
      um.visible = true; um.frustumCulled = false; um.castShadow = false; um.receiveShadow = false;
      um.raycast = () => {};
      if (um.material) { um.material.side = THREE.FrontSide; um.material.metalness = 0.0; um.material.vertexColors = true; um.material.roughness = 0.85; }
      um.geometry.computeBoundingSphere(); um.geometry.boundingSphere.radius *= 2.6;
    }
    if (this.skinMesh) {
      const sm = this.skinMesh;
      sm.visible = true; sm.frustumCulled = false; sm.castShadow = false; sm.receiveShadow = false;
      // v23: the skin mesh stays raycastable: after flaying removes muscle triangles a blade ray falls back to it
      if (sm.material) {
        sm.material.metalness = 0.0; sm.material.vertexColors = true;
        if (this.solidSkin && !this.underMesh) { sm.material.side = THREE.FrontSide; sm.material.roughness = 0.72; }
        else sm.material.side = THREE.DoubleSide;
      }
      sm.geometry.computeBoundingSphere(); sm.geometry.boundingSphere.radius *= 2.6;
    }
    if (this.skinMesh || this.underMesh) {
      // the old hit body is never drawn: the skin layer / skin-toned body is what you see
      this.mesh.material.colorWrite = false; this.mesh.material.depthWrite = false;
      this.mesh.renderOrder = -1;
    }
    this.setFascia = (on) => { if (this.fasciaMesh) this.fasciaMesh.visible = !!on; return !!this.fasciaMesh; };
    this.setFat = (on) => { if (this.fatMesh) this.fatMesh.visible = !!on; return !!this.fatMesh; };
    // v17 peel helper: show / hide one anatomy layer (skin covers the others unless hidden)
    this.setLayer = (name, on) => {
      on = !!on;
      if (name === 'skin' && this.skinMesh) { this.skinMesh.visible = on; return true; }
      if (name === 'fat' && this.fatMesh) { this.fatMesh.visible = on; return true; }
      if (name === 'organs' && this.organMesh) { this.organMesh.visible = on; return true; }
      if (name === 'skeleton' && this.boneMesh) { this.boneMesh.visible = on; return true; }
      if (name === 'clothes' && this.clothMesh) { return this.setClothing(on); }
      if (name === 'fascia' && this.fasciaMesh) { this.fasciaMesh.visible = on; return true; }
      if (name === 'muscles' && this.mesh && this.mesh.material) {
        // NPC_Body is both the hit mesh and the muscle layer: colorWrite draws it when on
        this.mesh.material.colorWrite = on; this.mesh.material.depthWrite = on;
        this.mesh.material.needsUpdate = true; return true;
      }
      return false;
    };
    // the ragdoll can leave the rest bounds: enlarge the raycast bounding sphere
    this.mesh.geometry.computeBoundingSphere();
    this.mesh.geometry.boundingSphere.radius *= 2.6;

    if (this.organMesh) {
      this.organMesh.frustumCulled = false;
      this.organMesh.visible = false;            // hidden: v15 removed the X-ray view (xray-legacy/); the organ mesh is still ray-tested by knife stabs
      this.organMesh.renderOrder = 2;
      const om = this.organMesh.material;
      om.vertexColors = true;
      om.metalness = 0.0;
      om.roughness = 0.55;
      om.side = THREE.DoubleSide;
      this.organMesh.geometry.computeBoundingSphere();
      this.organMesh.geometry.boundingSphere.radius *= 2.6;
    }
    this.xray = false;
    if (this.boneMesh) {
      // v19 dummy NPC: skeleton layer is its own SkinnedMesh (hidden, shown with setLayer('skeleton', true))
      this.boneMesh.frustumCulled = false;
      this.boneMesh.visible = false;
      this.boneMesh.castShadow = false; this.boneMesh.receiveShadow = false;
      this.boneMesh.raycast = () => {};
      const skm = this.boneMesh.material;
      if (skm) { skm.vertexColors = true; skm.metalness = 0.0; skm.roughness = 0.55; skm.side = THREE.DoubleSide; }
      this.boneMesh.geometry.computeBoundingSphere();
      this.boneMesh.geometry.boundingSphere.radius *= 2.6;
    }

    // ---- v20 add-on: eyes on the skin layer + toggleable, tearable clothing ----
    if (this.eyeMesh) {
      // sclera + iris moved out of NPC_Organs into their own mesh so they show on the skin layer
      this.eyeMesh.frustumCulled = false;
      this.eyeMesh.visible = true;
      this.eyeMesh.castShadow = false; this.eyeMesh.receiveShadow = false;
      this.eyeMesh.raycast = () => {};
      const em = this.eyeMesh.material;
      if (em) { em.vertexColors = true; em.metalness = 0.0; em.roughness = 0.28; em.side = THREE.FrontSide; }
      this.eyeMesh.geometry.computeBoundingSphere(); this.eyeMesh.geometry.boundingSphere.radius *= 2.6;
    }
    // clothing: the add-on clothes come as 7 sewn panels (hoodie torso, 2 sleeves, hood, shorts hip, 2 legs).
    // GLTFLoader splits the 7-primitive NPC_Clothes mesh into 7 SkinnedMesh children (NPC_Clothes_1..7).
    this._clothKids = (this._clothKids || []).slice().sort((q, w) => parseInt(q.name.split('_').pop(), 10) - parseInt(w.name.split('_').pop(), 10));
    this.clothMesh = this._clothKids[0] || null;
    this.clothOn = false;
    this._clothPanels = [];
    for (const k of this._clothKids) {
      k.frustumCulled = false; k.castShadow = false; k.receiveShadow = false; k.raycast = () => {};
      k.visible = false;
      const m = k.material;
      // v23: DoubleSide so the inside of the hood, sleeves and shorts shows fabric, not the wall through the back faces
      if (m) { m.vertexColors = true; m.metalness = 0.0; m.roughness = 0.86; m.side = THREE.DoubleSide; }
      const nm = m && m.name ? m.name.replace(/^NPC_Cloth_/, '').replace(/_/g, ' ') : k.name;
      const g = k.geometry;
      const P = { index: this._clothPanels.length, name: nm, mesh: k, torn: false, tris: g.index ? g.index.count / 3 : 0, tris0: g.index ? g.index.count / 3 : 0, removedTris: 0, cutVerts: new Uint8Array(g.attributes.position.count), origIdx: g.index ? g.index.array.slice() : null, center: null };
      // panel centre in bind space (rest pose); used to pick the panel nearest to a hit
      const pos = g.attributes.position, idx = g.index; let cx = 0, cy = 0, cz = 0, n = 0;
      const cnt = idx ? idx.count : pos.count;
      for (let i = 0; i + 2 < cnt; i += 3) { const a0 = idx ? idx.getX(i) : i; cx += pos.getX(a0); cy += pos.getY(a0); cz += pos.getZ(a0); n++; }
      if (n) P.center = new THREE.Vector3(cx / n, cy / n, cz / n);
      this._clothPanels.push(P);
    }
    // anchor each panel centre to its dominant bone: the panel centre then follows the rig pose (ragdoll)
    {
      const csk = this._clothKids.length ? this._clothKids[0].skeleton : null;
      if (csk) for (const P of this._clothPanels) {
        if (!P.center) continue;
        const sattr = P.mesh.geometry.attributes.skinIndex, wattr = P.mesh.geometry.attributes.skinWeight, ix = P.mesh.geometry.index;
        const acc = {};
        if (sattr && wattr && ix) for (let i = 0; i < ix.count; i += 3) { const vi = ix.getX(i); for (let j = 0; j < 4; j++) { const w = wattr.getComponent(vi, j); if (w > 0) { const b = sattr.getComponent(vi, j); acc[b] = (acc[b] || 0) + w; } } }
        let bb = -1, bw = -1; for (const key in acc) if (acc[key] > bw) { bw = acc[key]; bb = +key; }
        if (bb >= 0 && csk.bones[bb] && csk.boneInverses[bb]) {
          P.bone = csk.bones[bb];
          P.anchor = P.center.clone().applyMatrix4(P.mesh.bindMatrix).applyMatrix4(csk.boneInverses[bb]);
        }
      }
    }
    // v21: no skin poking through the hoodie or shorts.
    // 1) weight transfer: v20 cloth panels were weighted to their dominant bone only, so bent
    //    elbows, raised legs and twisted shoulders pushed the skin through the fabric. Every
    //    cloth vertex now copies the skin weights of the nearest BODY skin vertex in rest space
    //    (same 15-bone skeleton), so garment and skin move together in every pose.
    // 2) skin mask: every body skin vertex that lies INSIDE a garment shell (behind the cloth
    //    surface, within 10 cm) is pushed inward along its normal while that panel is worn; it
    //    is restored when that panel tears off or the clothes are off.
    const _clothVerts = (k) => {
      const g = k.geometry, cp = g.attributes.position, ix = g.index, ids = [];
      if (!cp) return ids;
      const seen = new Uint8Array(cp.count);
      if (ix) { for (let i = 0; i < ix.count; i++) { const vi = ix.getX(i); if (!seen[vi]) { seen[vi] = 1; ids.push(vi); } } }
      else for (let i = 0; i < cp.count; i++) ids.push(i);
      return ids;
    };
    // v22: sleeve anti-clip. v20 sleeves were weighted per panel with coarse bake weights, so a
    // bent elbow pushed the bare forearm skin out through the sleeve. Sleeve vertices now copy
    // the skin weights of the nearest ARM skin vertex of the same arm (skin vertices rigidly
    // weighted to that side's upper-arm / forearm / hand bones only), so the sleeve bends with
    // the arm. Torso / hood / shorts keep the bake weights (a free nearest-skin transfer
    // shredded the sleeves and is not used).
    this._transferClothWeights = () => {
      const sm = this.skinMesh;
      if (!sm || !sm.geometry || !this._clothKids.length) return 0;
      const sg = sm.geometry, sp = sg.attributes.position, sI = sg.attributes.skinIndex, sW = sg.attributes.skinWeight;
      if (!sp || !sI || !sW || !sg.attributes.normal) return 0;
      const cs = this._clothKids[0].skeleton;
      if (!sm.skeleton || sm.skeleton !== cs) return 0;
      const BODY = Math.max(0, sp.count - 8760);
      const CELL = 0.04, key = (a, b, c) => a + ',' + b + ',' + c, grids = { '-1': new Map(), '1': new Map() };
      for (let i = 0; i < BODY; i++) {
        // dominant bone of this skin vertex
        let bi = -1, bw = -1;
        for (let j = 0; j < 4; j++) { const w = sW.getComponent(i, j); if (w > bw) { bw = w; bi = sI.getComponent(i, j); } }
        let side = 0;
        if (bi >= 6 && bi <= 8) side = -1;            // RightUpperArm / RightLowerArm / RightHand (x < 0)
        else if (bi >= 3 && bi <= 5) side = 1;         // LeftUpperArm / LeftLowerArm / LeftHand (x > 0)
        if (!side) continue;
        const gx = grids[side], k = key(Math.floor(sp.getX(i) / CELL), Math.floor(sp.getY(i) / CELL), Math.floor(sp.getZ(i) / CELL));
        let arr = gx.get(k); if (!arr) { arr = []; gx.set(k, arr); } arr.push(i);
      }
      let moved = 0;
      for (const P of this._clothPanels) {
        if (!/sleeve/i.test(P.name || '') || !P.center) continue;
        const k = P.mesh, g = k.geometry, cp = g.attributes.position, cI = g.attributes.skinIndex, cW = g.attributes.skinWeight;
        if (!cp || !cI || !cW) continue;
        const side = P.center.x < 0 ? -1 : 1, grid = grids[side], ids = _clothVerts(k);
        for (let ii = 0; ii < ids.length; ii++) {
          const i = ids[ii], x = cp.getX(i), y = cp.getY(i), z = cp.getZ(i);
          const gx = Math.floor(x / CELL), gy = Math.floor(y / CELL), gz = Math.floor(z / CELL);
          let best = -1, bd = 0.16 * 0.16;
          for (let dx = -2; dx <= 2; dx++) for (let dy = -2; dy <= 2; dy++) for (let dz = -2; dz <= 2; dz++) {
            const arr = grid.get(key(gx + dx, gy + dy, gz + dz)); if (!arr) continue;
            for (let q = 0; q < arr.length; q++) {
              const si = arr[q], ex = sp.getX(si) - x, ey = sp.getY(si) - y, ez = sp.getZ(si) - z, d2 = ex * ex + ey * ey + ez * ez;
              if (d2 < bd) { bd = d2; best = si; }
            }
          }
          if (best < 0) continue;
          for (let j = 0; j < 4; j++) { cI.setComponent(i, j, sI.getComponent(best, j)); cW.setComponent(i, j, sW.getComponent(best, j)); }
          moved++;
        }
        cI.needsUpdate = true; cW.needsUpdate = true;
      }
      this._clothWeightMoved = moved;
      return moved;
    };
    // v22a: the authored bake weights already bend the sleeves smoothly; nearest-skin copying
    // (free or arm-only) twisted the tube and let the arm exit the sleeve side, so it is off.
    this._clothWeightMoved = 0;
    this._skinMask = null;
    this._buildSkinMask = () => {
      const sm = this.skinMesh;
      if (!sm || !sm.geometry || !sm.geometry.attributes.position || !this._clothPanels.length) { this._skinMask = null; return null; }
      const sp = sm.geometry.attributes.position, sn = sm.geometry.attributes.normal;
      const BODY = Math.max(0, sp.count - 8760);                          // body skin only (finger parts are never under clothes)
      const CELL = 0.035, grid = new Map(), key = (a, b, c) => a + ',' + b + ',' + c, cverts = [];
      for (const P of this._clothPanels) {
        if (!P || !P.mesh || !P.mesh.geometry) continue;
        const cp = P.mesh.geometry.attributes.position, cn = P.mesh.geometry.attributes.normal;
        const ids = _clothVerts(P.mesh);
        for (let ii = 0; ii < ids.length; ii++) {
          const i = ids[ii];
          const x = cp.getX(i), y = cp.getY(i), z = cp.getZ(i);
          const k = key(Math.floor(x / CELL), Math.floor(y / CELL), Math.floor(z / CELL));
          let a = grid.get(k); if (!a) { a = []; grid.set(k, a); }
          a.push(cverts.length);
          cverts.push({ i, x, y, z, nx: cn ? cn.getX(i) : 0, ny: cn ? cn.getY(i) : 0, nz: cn ? cn.getZ(i) : 0, P });
        }
      }
      if (!cverts.length) { this._skinMask = null; return null; }
      const R = 0.10, R2 = R * R, base = Float32Array.from(sp.array), items = [];
      for (let i = 0; i < BODY; i++) {
        const x = base[i * 3], y = base[i * 3 + 1], z = base[i * 3 + 2];
        const gx = Math.floor(x / CELL), gy = Math.floor(y / CELL), gz = Math.floor(z / CELL);
        let best = null, bd = R2;
        for (let dx = -3; dx <= 3; dx++) for (let dy = -3; dy <= 3; dy++) for (let dz = -3; dz <= 3; dz++) {
          const a = grid.get(key(gx + dx, gy + dy, gz + dz)); if (!a) continue;
          for (let q = 0; q < a.length; q++) {
            const cv = cverts[a[q]], ex = cv.x - x, ey = cv.y - y, ez = cv.z - z, d2 = ex * ex + ey * ey + ez * ez;
            if (d2 < bd) { bd = d2; best = cv; }
          }
        }
        if (!best) continue;
        // inside the garment shell only: the skin vertex sits behind the cloth surface (or just on it)
        const side = (x - best.x) * best.nx + (y - best.y) * best.ny + (z - best.z) * best.nz;
        if (side > 0.012) continue;
        const nm = best.P.name || '';
        // v23: the hood sits behind the head; pushing head/face skin inward for it sank the cheeks behind
        // the fat layer (yellow face once the fat layer is shown), so the hood never masks skin
        if (/ hood$/i.test(nm)) continue;
        // push depth: sleeves and torso the most (bent elbows, twisted shoulders), hood and shorts less
        const depth = /sleeve/i.test(nm) ? 0.030 : /shorts/i.test(nm) ? 0.030 : 0.020;
        let nx = sn ? sn.getX(i) : 0, ny = sn ? sn.getY(i) : 0, nz = sn ? sn.getZ(i) : 0;
        const nl = Math.hypot(nx, ny, nz) || 1; nx /= nl; ny /= nl; nz /= nl;
        items.push({ i, pi: best.P.index, ci: best.i, nx, ny, nz, depth });
      }
      this._skinMask = { base, items, applied: '', count: items.length };
      return this._skinMask;
    };
    this._skinMaskUpdate = (force) => {
      let M = this._skinMask || this._buildSkinMask(); if (!M) return;
      // v23: while the flay layers are open the fat shell (5-24 mm under the skin) must stay under the
      // skin, so the skin mask is clamped to 4 mm; it goes back to full depth when the layers close
      const fl = !!(this._flay && this._flay.active);
      const sig = (this.clothOn ? this._clothPanels.map((P) => (P.torn ? '0' : '1')).join('') + ':' + (this._clothVer || 0) : 'off') + (fl ? 'F' : '');
      if (!force && sig === M.applied) return;
      M.applied = sig;
      const sp = this.skinMesh.geometry.attributes.position, arr = sp.array;
      for (const it of M.items) {
        const P = this._clothPanels[it.pi], i3 = it.i * 3, on = !!(this.clothOn && P && !P.torn && !(P.cutVerts && P.cutVerts[it.ci]));
        if (on) { const d = fl ? Math.min(it.depth, 0.004) : it.depth; arr[i3] = M.base[i3] - it.nx * d; arr[i3 + 1] = M.base[i3 + 1] - it.ny * d; arr[i3 + 2] = M.base[i3 + 2] - it.nz * d; }
        else { arr[i3] = M.base[i3]; arr[i3 + 1] = M.base[i3 + 1]; arr[i3 + 2] = M.base[i3 + 2]; }
      }
      sp.needsUpdate = true;
      try { this.skinMesh.geometry.computeVertexNormals(); } catch (e) { /* ignore */ }
    };
    this.skinMaskSummary = () => { const M = this._skinMask; if (!M) return { verts: 0, by: {}, applied: '', clothWeightVerts: this._clothWeightMoved || 0 }; const by = {}; for (const it of M.items) { const n = this._clothPanels[it.pi].name; by[n] = (by[n] || 0) + 1; } return { verts: M.count, by, applied: M.applied, clothWeightVerts: this._clothWeightMoved || 0 }; };
    this._applyCloth = () => { for (const P of this._clothPanels) P.mesh.visible = !!(this.clothOn && !P.torn); if (this._skinMaskUpdate) this._skinMaskUpdate(); };
    this.setClothing = (on) => { this.clothOn = !!on && this._clothKids.length > 0; this._applyCloth(); return this.clothOn; };
    // v24: cloth is cut and torn PER TRIANGLE, not by whole preset panels.
    //  - _tearPanel(k) is kept as an explicit test helper (takes one whole panel off).
    //  - _clothHit(): a knife makes a slit, a hammer makes a local hole, nothing rips a panel off.
    //  - clothCutAt / clothHoleAt / _clothTearAt / _clothRemoveTris live below (per-triangle removal).
    this._clothVer = 0;
    this._rags = [];
    this._clothLast = null;
    this._tearPanel = (k) => {
      const P = this._clothPanels[k];
      if (!P || P.torn) return null;
      P.torn = true; if (P.cutVerts) P.cutVerts.fill(1);
      if (this.clothTorn.indexOf(P.name) < 0) this.clothTorn.push(P.name);
      if (P.mesh.geometry.index) { P.mesh.geometry.setIndex([]); P.mesh.geometry.index.needsUpdate = true; }
      P.removedTris = P.tris0 || P.tris;
      this._clothVer++;
      this._applyCloth();
      this.hitLog.push({ type: 'cloth-tear', t: this.rig ? +this.rig.clock.time.toFixed(2) : 0, panel: P.name });
      if (this.onEvent) { try { this.onEvent({ type: 'cloth-tear', panel: P.name }); } catch (e) { /* ignore */ } }
      return P.name;
    };
    this._clothHit = (point, force = 0, weapon = 'fist', opts = {}) => {
      if (!this.clothOn || !point || !this._clothPanels.length) return null;
      let out = null;
      if (weapon === 'knife') {
        const len = opts.length != null ? opts.length : 0.03;
        // the hit point is on the muscle mesh; the cloth shell sits ~2-3 cm outside it, so the
        // cloth band is widened by that offset (the slit on the cloth stays about blade width)
        const inner = opts.length != null ? 0.010 + 0.040 * Math.min(0.25, len) : 0.013;
        const dd = opts.dir || { x: 0, y: 0, z: 1 };
        const off = 0.040;
        out = this.clothCutAt({ x: point.x - dd.x * off, y: point.y - dd.y * off, z: point.z - dd.z * off }, dd, { length: len + 0.025, halfWidth: inner, partId: opts.part });
      } else if (weapon === 'hammer') {
        if (force >= 3.0) {
          // the hit point is on the muscle mesh; step back along the blow to the loose cloth shell above it
          const dd = opts.dir || { x: 0, y: 0, z: 1 }, off = 0.040;
          out = this.clothHoleAt({ x: point.x - dd.x * off, y: point.y - dd.y * off, z: point.z - dd.z * off }, 0.028 + 0.004 * Math.min(8, force), { partId: opts.part });
        }
      } else if (force >= 11) {
        out = this.clothHoleAt(point, 0.026, { partId: opts.part });
      }
      return out;
    };
    // v21: shirt pulling physics ported from the wobble school game (character.js `cloth`):
    // grab the hoodie / sleeve fabric and pull. Vertices near the grab point stretch toward
    // the hand as a soft patch (smoothstep falloff), the grab point stays pinned to the held
    // body part, the stretch is capped per part and a small pinch lifts the fabric off the
    // body. ONLY shirt fabric stretches (hoodie torso, hood, sleeves). Shorts, skin, hair,
    // hands and legs are never cloth: a grab there pulls the body, not fabric.
    const _cq = new THREE.Quaternion(), _cv = new THREE.Vector3(), _cw = new THREE.Vector3(), _cf = { inv: new THREE.Quaternion() };
    const SHIRT_RE = /hoodie|sleeve|hood/i;
    for (const P of this._clothPanels) { P.shirt = SHIRT_RE.test(P.name || ''); P.shorts = /shorts/i.test(P.name || ''); P.base = null; P.pv = null; }
    this._clothPull = { list: null, part: null, grab: null, amount: 0, lastD: new THREE.Vector3(), held: false, stretch: 0, verts: 0, panels: [],
      stretchRaw: 0, tearAt: 0.25, tear: null, deadGrab: null, shirt: true };
    const _clothPanelBase = (P) => {
      if (P.base) return;
      const at = P.mesh.geometry.attributes.position;
      P.base = Float32Array.from(at.array);
      const nat = P.mesh.geometry.attributes.normal; P.baseN = nat ? Float32Array.from(nat.array) : null;
      P.pv = [];
      for (let i = 0; i < at.count; i++) P.pv.push({ i, x: at.getX(i), y: at.getY(i), z: at.getZ(i) });
    };
    const _clothFrame = (id) => {
      const b = this.rig.doll.bodies.get(id); if (!b) return null;
      const t = b.rb.translation(), q = b.rb.rotation();
      _cq.set(q.x, q.y, q.z, q.w); _cf.inv.copy(_cq).invert();
      return { t, inv: _cf.inv, c: b.spec.center || [0, 0, 0] };
    };
    const _clothToRest = (id, p, out) => {
      const f = _clothFrame(id); if (!f) return null;
      out.set(p.x - f.t.x, p.y - f.t.y, p.z - f.t.z).applyQuaternion(f.inv);
      out.x += f.c[0]; out.y += f.c[1]; out.z += f.c[2]; return out;
    };
    const _clothToWorld = (id, r, out) => {
      const f = _clothFrame(id); if (!f) return null;
      _cq.set(f.inv.x, -f.inv.y, -f.inv.z, f.inv.w);   // inverse of inv = the part rotation
      out.set(r.x - f.c[0], r.y - f.c[1], r.z - f.c[2]).applyQuaternion(_cq);
      out.x += f.t.x; out.y += f.t.y; out.z += f.t.z; return out;
    };
    const _clothRestore = (st) => {
      if (!st || !st.list) { if (st) { st.list = null; st.part = null; st.grab = null; st.amount = 0; st.stretch = 0; st.verts = 0; st.panels = []; } return; }
      const seen = new Set();
      for (const it of st.list) {
        const P = it.P; if (seen.has(P)) continue; seen.add(P);
        const at = P.mesh.geometry.attributes.position; at.array.set(P.base); at.needsUpdate = true;
        const na = P.mesh.geometry.attributes.normal; if (na && P.baseN) { na.array.set(P.baseN); na.needsUpdate = true; }
      }
      st.list = null; st.part = null; st.grab = null; st.amount = 0; st.stretch = 0; st.verts = 0; st.panels = []; st.lastD.set(0, 0, 0);
    };
    const _clothWrite = (st) => {
      const dx = st.lastD.x, dy = st.lastD.y, dz = st.lastD.z, amt = st.amount, seen = new Set();
      for (const it of st.list) {
        const P = it.P, b = P.base, i3 = it.v.i * 3, k = it.f * amt;
        P.mesh.geometry.attributes.position.setXYZ(it.v.i, b[i3] + dx * k, b[i3 + 1] + dy * k, b[i3 + 2] + dz * k);
        seen.add(P);
      }
      for (const P of seen) P.mesh.geometry.attributes.position.needsUpdate = true;
    };
    // worldGrab = where the hand took hold, worldHand = hand now, partId = held body part
    this.clothPullHold = (worldGrab, worldHand, partId) => {
      const st = this._clothPull;
      if (!this.clothOn || !this._clothPanels.length || !worldGrab || !worldHand) { st.held = false; st.part = null; return false; }
      // v24: shirt (chest, upper arm) and shorts (pelvis, thigh) can be pulled, stretched and torn
      if (!/^(chest|uarm|pelvis|thigh)/.test(partId || '')) { st.held = false; st.part = null; return false; }
      const id = this.rig.doll.bodies.has(partId) ? partId : 'chest';
      const shirtPart = /^(chest|uarm)/.test(id);
      if (!st.list || st.part !== id) {
        if (st.list) _clothRestore(st);
        if (!_clothToRest(id, worldGrab, _cv)) return false;
        const grab = _cv.clone();
        const dg = st.deadGrab;      // the spot just torn off holds no fabric any more
        if (dg && dg.part === id && Math.hypot(grab.x - dg.x, grab.y - dg.y, grab.z - dg.z) < 0.035) { st.list = null; st.part = id; st.held = false; return false; }
        const R = shirtPart ? (/^uarm/.test(id) ? 0.13 : (grab.y > 1.32 ? 0.30 : 0.24)) : 0.19;
        const list = [], panels = new Set();
        for (const P of this._clothPanels) {
          if (P.torn || (shirtPart ? !P.shirt : !P.shorts)) continue;
          _clothPanelBase(P);
          for (const v of P.pv) {
            if (P.cutVerts && P.cutVerts[v.i]) continue;
            const d = Math.hypot(v.x - grab.x, v.y - grab.y, v.z - grab.z);
            if (d > R) continue;
            let f = 1 - d / R; f = f * f * (3 - 2 * f);
            list.push({ P, v, f }); panels.add(P);
          }
        }
        if (!list.length) { st.list = null; st.part = null; return false; }   // not on fabric
        st.list = list; st.part = id; st.grab = grab; st.amount = 0; st.lastD.set(0, 0, 0);
        st.verts = list.length; st.panels = Array.from(panels).map((P) => P.name);
        st.shirt = shirtPart;
        st.tearAt = shirtPart ? (/^uarm/.test(id) ? 0.16 : (grab.y > 1.32 ? 0.30 : 0.25)) : 0.21;
      }
      const gw = _clothToWorld(id, st.grab, _cw); const f = _clothFrame(id); if (!gw || !f) return false;
      _cv.set(worldHand.x - gw.x, worldHand.y - gw.y, worldHand.z - gw.z).applyQuaternion(f.inv);
      const len = _cv.length();
      st.stretchRaw = len;
      // v24: pull hard enough and the piece you are holding rips off him (a ragged patch, not a panel)
      if (len > st.tearAt) {
        const dg = { part: id, x: st.grab.x, y: st.grab.y, z: st.grab.z };
        const res = this._clothTearAt(id, st.grab, Math.min(0.11, 0.055 + 0.6 * (len - st.tearAt)), st.shirt, { grabWorld: { x: worldHand.x, y: worldHand.y, z: worldHand.z } });
        if (st.list) _clothRestore(st);               // un-stretch the rest of the fabric
        st.deadGrab = dg; st.held = false; st.tear = res;
        return false;
      }
      const maxStretch = st.tearAt - 0.02;
      if (len > maxStretch) _cv.multiplyScalar(maxStretch / Math.max(len, 1e-6));
      const ox = st.grab.x - f.c[0], oy = st.grab.y - f.c[1], oz = st.grab.z - f.c[2];
      const ol = Math.hypot(ox, oy, oz) || 1, PINCH = 0.05;
      _cv.x += ox / ol * PINCH; _cv.y += oy / ol * PINCH; _cv.z += oz / ol * PINCH;
      st.lastD.copy(_cv); st.stretch = len;
      st.amount = Math.min(1, st.amount + 0.22);
      _clothWrite(st); st.held = true;
      return true;
    };
    // call every frame while the grip is free; returns true when the fabric is fully back
    this.clothPullRelease = () => {
      const st = this._clothPull;
      st.held = false; st.part = null; st.deadGrab = null;
      if (!st.list) return true;
      st.amount = Math.max(0, st.amount - 0.18);
      _clothWrite(st);
      if (st.amount > 0.001) return false;
      _clothRestore(st); return true;
    };
    this.clothPullReset = () => { const st = this._clothPull; if (st.list) _clothRestore(st); st.held = false; st.part = null; st.deadGrab = null; st.stretchRaw = 0; st.tear = null; };
    this.clothState = () => ({
      visible: !!this.clothOn,
      panels: this._clothPanels.map((q) => ({ index: q.index, name: q.name, shirt: !!q.shirt, shorts: !!q.shorts, torn: q.torn, tris: q.tris, tris0: q.tris0, removedTris: q.removedTris || 0 })),
      torn: this.clothTorn.slice(),
      removedTris: this._clothPanels.reduce((a, q) => a + (q.removedTris || 0), 0),
      rags: (this._rags || []).map((r) => ({ tris: r.tris, resting: !!r.resting, panels: r.panels })),
      last: this._clothLast || null,
      pull: { held: !!this._clothPull.held, part: this._clothPull.part, verts: this._clothPull.verts, panels: this._clothPull.panels.slice(),
        amount: +this._clothPull.amount.toFixed(2), stretchM: +this._clothPull.stretchRaw.toFixed(3), tearAt: +(this._clothPull.tearAt || 0).toFixed(2), tear: this._clothPull.tear || null }
    });

    // v15 item 2: live inner anatomy layers. Skin (outer, visible), muscles (NPC_Body: the
    // écorché muscle layer = the hit / 699-part label mesh, not drawn while the skin covers it),
    // organs + skeleton (NPC_Organs, hidden; organ hit mesh) and fascia (NPC_Fascia, hidden) all
    // live under this.skeleton (ONE THREE.Skeleton + bindMatrix), so one bone pose drives every
    // layer in unison (syncLayers() below). The v15 assets (npc_organs_v4.glb + patched
    // npc_anatomy_quest_full.glb) carry skin-transferred weights and geometry clamped under the
    // outer skin surface, so no inner layer can be seen outside the skin in any pose.
    this.skeleton = this.mesh.skeleton;
    // ---- v23: finger bones (30 joints, children of the hand bones): fists when the guard is up, relaxed otherwise
    this._fingers = null;
    {
      const map = {}, rest = {};
      for (const b of (this.skeleton && this.skeleton.bones) || []) {
        if (b.name && b.name.indexOf('joint_finger_') === 0) { map[b.name] = b; rest[b.name] = b.quaternion.clone(); }
      }
      const names = Object.keys(map);
      if (names.length) this._fingers = { map, names, rest, curl: 0.2, override: null, last: null, force: false };
      this._fingerBones = names.length;
    }
    this._fingerUpdate = (dt) => {
      const F = this._fingers; if (!F) return;
      let tgt = 0.2;
      if (F.override != null) tgt = F.override;
      else if (this.rig && this.rig.doll && this.rig.doll.ctl) {
        const gd = this.rig.doll.ctl.guard == null ? 0 : this.rig.doll.ctl.guard;
        tgt = 0.2 + 0.8 * Math.max(0, Math.min(1, (gd - 0.2) / 0.6));
      }
      F.curl += (tgt - F.curl) * Math.min(1, Math.max(0, dt || 0.016) * 9);
      const settled = !F.force && F.last != null && Math.abs(F.last - F.curl) < 2e-4;
      if (settled) F.curl = F.last;
      else {
        F.last = F.curl; F.force = false;
        const c = F.curl;
        for (const nm of F.names) {
          const b = F.map[nm], p = nm.split('_');       // joint_finger_<finger>_<seg>_<side>
          const finger = p[2], seg = +p[3], sd = p[4] === 'L' ? 1 : -1;
          if (finger === 'thumb') {
            b.rotation.x = (seg === 1 ? 0.50 : seg === 2 ? 0.80 : 0.55) * c;
            b.rotation.z = (seg === 1 ? 0.55 : 0.10) * sd * c;     // v28: thumbs fold inward after the hand mirror
          } else {
            b.rotation.x = (seg === 1 ? 1.15 : seg === 2 ? 1.35 : 0.70) * c;
            b.rotation.z = 0;
          }
        }
      }
      // v28: hand roll (every frame, also when the finger curl has settled).
      // RightHand bone = the dummy's left hand, LeftHand bone = its right hand.
      // binding.sync() resets the wrist from the physics body every frame (that body spins freely),
      // so the roll is aligned fully each frame. The target only depends on smooth inputs (hand
      // position, finger axis, spine), so a full correction is still smooth and never lags.
      const bones = this.binding && this.binding.bones;
      if (bones && bones.handL && bones.handR && bones.pelvis && bones.head) {
        _handRoll(bones.handR, bones, 1);
        _handRoll(bones.handL, bones, 1);
      }
    };
    this.setFingers = (curl) => { if (this._fingers) { this._fingers.override = curl == null ? null : Math.max(0, Math.min(1.3, +curl)); this._fingers.force = true; } return this._fingers ? this._fingers.curl : null; };
    // ---- v23: soft elbow: blend upper-arm / forearm weights over a band at the elbow on the skin,
    // fat and muscle layers so the rigid arm parts no longer meet in a hard corner that pokes out of
    // the sleeve when the arm bends
    {
      const EL = 1.07, HALF = 0.075;   // visual elbow centre (rest)
      let nb = 0;
      for (const [mm, lim] of [[this.skinMesh, 1], [this.fatMesh, 0], [this.mesh, 1]]) {
        if (!mm || !mm.geometry) continue;
        const gp = mm.geometry.attributes.position, gI = mm.geometry.attributes.skinIndex, gW = mm.geometry.attributes.skinWeight;
        if (!gp || !gI || !gW) continue;
        const BODY = lim ? Math.max(0, gp.count - 8760) : gp.count;   // skip appended finger parts
        let n0 = 0;
        for (let i = 0; i < BODY; i++) {
          let bi = -1, bw = -1;
          for (let j = 0; j < 4; j++) { const w = gW.getComponent(i, j); if (w > bw) { bw = w; bi = gI.getComponent(i, j); } }
          let ua, fa;
          if (bi === 3 || bi === 4) { ua = 3; fa = 4; }
          else if (bi === 6 || bi === 7) { ua = 6; fa = 7; }
          else continue;
          const y = gp.getY(i);
          if (y < EL - HALF || y > EL + HALF) continue;
          const t = Math.max(0, Math.min(1, 0.5 + (y - EL) / (2 * HALF)));
          for (let j = 0; j < 4; j++) { gI.setComponent(i, j, 0); gW.setComponent(i, j, 0); }
          gI.setComponent(i, 0, ua); gW.setComponent(i, 0, t);
          gI.setComponent(i, 1, fa); gW.setComponent(i, 1, 1 - t);
          n0++;
        }
        if (n0) { gI.needsUpdate = true; gW.needsUpdate = true; nb += n0; }
      }
      this._elbowBlendVerts = nb;
    }
    this.layers = { skin: this.skinMesh, fat: this.fatMesh, muscles: this.mesh, skeleton: this.boneMesh, organs: this.organMesh, fascia: this.fasciaMesh, clothes: (this._clothKids && this._clothKids[0]) || null };

    const box = new THREE.Box3().setFromObject(this.mesh);
    this.restHeight = box.max.y - box.min.y;
    this.restBounds = { min: box.min.toArray(), max: box.max.toArray() };

    // --- gore + audio (ctx only exists after a user gesture; headless is safe) ---
    // v25: the combat core's synthesized impact audio is replaced by real recordings
    // (src/combatSound.js). The gore system keeps its blood/facial work but makes no sound;
    // the rig talks to our own sound director through rig.audio.
    this.sound = createCombatSound({ ctx: ctx || null, isDead: () => this.dead });
    if (this.sound && ctx) this.sound.load();
    this.gore = core.createGoreSystem({
      scene, floorY, raycast: raycast || undefined, rand: rng(seed + 1), audio: null,
      ...(floorBlood ? { blood: { onSurfacePaint: (info) => floorBlood.paintSurface(info) } } : {})
    });

    // --- hit reaction system: one active ragdoll at NPC stature; lethal this time ---
    this.rig = core.createHitReactionSystem(RAPIER, world, {
      floorY, stature: NPC_STATURE, gore: this.gore, audio: this.sound, rand: rng(seed), lethal: lethal !== false,
      body: { teethManaged: true }        // teeth are owned by src/teeth.js
    });
    this.gore.attachRig(this.rig);

    // --- 15 physics bodies -> 15 bones (names match DEFAULT_BONE_MAP) ---
    this.map = core.createBodyMap({ sockets: { ...WEAPON_SOCKETS } });
    const v = this.map.validate();
    if (!v.ok) throw new Error('NpcActor: body map invalid: ' + v.problems.join('; '));
    this.binding = core.createRigBinding({ doll: this.rig.doll, root: this.root, map: this.map });
    if (this.binding.missing.length) throw new Error('NpcActor: bones missing for bodies: ' + this.binding.missing.join(', '));

    // --- Task 3 (next set): centralized combat + trauma resolver, bone/ragdoll coupling ---
    this.trauma = new CombatResolver(this);
    this._flayInit();
    this.onTrauma = null;
    this.trauma.onEvent((rec, ev) => { if (this.onTrauma) { try { this.onTrauma(rec, ev); } catch (e) { /* UI must not break a hit */ } } });

    // --- realistic skin response: evolving bruises, swelling, blood on skin + blood flow ---
    this.skinFx = new SkinFx({ actor: this });
    this.bloodFlow = new BloodFlow({ actor: this, gore: this.gore, skinFx: this.skinFx, floorY, cellBlood: floorBlood });
    this.strengthModifier = 1.0;         // reserved for the later strength system
    this._hitStopT = 0;                  // v28: brief slow-motion on the NPC after a landed blow
    this.teeth = new TeethSystem({ actor: this });
    // v21: reach into an open deep wound and pull organs out (intestine rope, pain face, sounds)
    this.organPull = new OrganPull(this);
    // v25: organ squelches, pops and pain voices use the real recordings when sound is ready
    if (this.organPull && this.organPull.sound) {
      const snd = this.sound;
      this.organPull.sound.hook = {
        squelch: (sc) => snd.organSquelch(sc),
        pop: () => snd.organPop(),
        voice: (k, l) => snd.organVoice(k, l)
      };
    }
    // Soft padded-cell impacts: damp every wall / door / floor cushion hit, and let hard
    // slams still stun (stagger) or knock out (knockdown).
    this.cushion = new CushionImpacts(this, { walls: cushionWalls || undefined });
    // The combat-core gore keeps its impact splatter, decals and pools, but wound bleeding is
    // owned by BloodFlow (so blood really runs down the skin instead of pooling under the feet).
    // Hide the core's tiny bleed sites from gore.update while keeping them for blood-volume loss.
    {
      const gore = this.gore, origUpdate = gore.update.bind(gore), actorRef = this;
      gore.update = (dt) => {
        let sites = null, B = null;
        try { B = actorRef.rig && actorRef.rig.body ? actorRef.rig.body.B : null; if (B) { sites = B.sites; B.sites = []; } } catch (e) { /* ignore */ }
        try { origUpdate(dt); } finally { if (B && sites) B.sites = sites; }
      };
    }

    // --- state ---
    this.lastHit = null;
    this.hitLog = [];
    this.sideToggle = 'R';
    this.dead = false;
    this.deathCause = null;
    this.deathInfo = null;
    this.fatal = null;            // { organ, name, structure, cause, total, remaining }
    this.organsHit = [];          // every organ struck since the last reset
    this.lastRecord = null;       // last knife / hammer / punch record (for the readout)
    this.onRecord = null;
    this.onDeath = null;
    this.onEvent = null;

    this.rig.on('hit', (e) => {
      this.lastHit = e;
      this.hitLog.push({ type: 'hit', t: e.t, part: e.part, zone: e.zone, ko: e.ko, death: e.death, g: e.g });
      if (this.hitLog.length > 60) this.hitLog.shift();
    });
    this.rig.on('fracture', (e) => { this.hitLog.push({ type: 'fracture', t: e.t, joint: e.joint }); try { this.sound.onFracture(e); } catch (err) { /* sound never breaks physics */ } });
    this.rig.on('joint', (e) => { if (e && e.state === 'dislocated') { this.hitLog.push({ type: 'joint', t: e.t, joint: e.joint, state: e.state }); try { this.sound.onJoint(e); } catch (err) { /* ignore */ } } });
    this.rig.on('ribcrack', (e) => { this.hitLog.push({ type: 'ribcrack', t: e.t, area: e.area, sev: e.sev }); try { this.sound.onRibCrack(e); } catch (err) { /* ignore */ } });
    this.rig.on('knockdown', (e) => this.hitLog.push({ type: 'knockdown', t: e.t, cause: e.cause }));
    this.rig.on('ready', (e) => this.hitLog.push({ type: 'ready', t: e.t, reason: e.reason }));
    this.rig.on('cut', (e) => this.hitLog.push({ type: 'cut', t: e.t, part: e.part, zone: e.zone }));
    this.rig.on('death', (e) => this._coreDeath(e));

    this.spawn = { x: 0, z: 0, yaw: Math.PI };   // yaw PI: model faces +Z (toward the player at +Z)
    this._rest = null;
    this.reset();
    this._captureRest();
    this.coupling = new RagdollCoupling(this);
    // DOPAMINE behaviour layer: the NPC walks, guards, braces, flinches, staggers and
    // punches through the old game's brain. The cell's bleed / bruise / skin / blood /
    // teeth pipeline is untouched - hits still resolve through this.rig / this._punch.
    this.coupling.brainDriven = true;
    this.behaviour = createNpcBehaviour(this, { floorY: this.floorY });
  }

  _captureRest() {
    this.root.updateMatrixWorld(true);
    this._rest = { rootWorld: this.root.matrixWorld.clone(), bones: {} };
    for (const id of ['head', 'chest', 'pelvis']) {
      const b = this.binding.bones[id];
      if (b) this._rest.bones[id] = b.matrixWorld.clone();
    }
  }

  // ---------------------------------------------------------------- v23 flaying layers
  // Every knife slash / stab and every hammer blow strips the triangles of the outermost layer that
  // still has material at the hit point: skin -> fat -> muscle. The hidden layers under the skin (fat,
  // muscle, organs, skeleton) are switched on at the first peel, so a hole in the skin shows yellow
  // fat, a hole in the fat shows red muscle, and a hole in the muscle shows the organs and bones.
  _flayInit() {
    const idxOf = (o) => (o && o.geometry && o.geometry.index ? o.geometry.index.array.slice() : null);
    const attrOf = (o) => {
      const g = o && o.geometry; if (!g || !g.attributes) return null;
      const snap = {};
      for (const n of Object.keys(g.attributes)) { const a = g.attributes[n]; snap[n] = { Ctor: a.constructor, itemSize: a.itemSize, normalized: !!a.normalized, data: a.array.slice(0, a.count * a.itemSize) }; }
      return snap;
    };
    this._flay = { active: false, removed: { skin: 0, fat: 0, muscles: 0 }, hits: [], triMap: null, cuts: 0,
      orig: { skin: idxOf(this.skinMesh), fat: idxOf(this.fatMesh), muscles: idxOf(this.mesh) },
      origAttr: { skin: attrOf(this.skinMesh), fat: attrOf(this.fatMesh) }, prev: null };
    this._knifeEmbed = null;
    if (!this._rags) this._rags = [];
  }
  _flayReveal() {
    const F = this._flay; if (!F) return; if (F.active) return;
    F.active = true;
    F.prev = { fat: !!(this.fatMesh && this.fatMesh.visible), organs: !!(this.organMesh && this.organMesh.visible), skeleton: !!(this.boneMesh && this.boneMesh.visible), muscle: !!(this.mesh && this.mesh.material && this.mesh.material.colorWrite !== false) };
    if (this.fatMesh) this.fatMesh.visible = true;
    if (this.organMesh) this.organMesh.visible = true;
    if (this.boneMesh) this.boneMesh.visible = true;
    if (this.mesh && this.mesh.material) { this.mesh.material.colorWrite = true; this.mesh.material.depthWrite = true; this.mesh.material.needsUpdate = true; }
    if (this._skinMaskUpdate) this._skinMaskUpdate(true);
  }
  _flayReset() {
    const F = this._flay; if (!F) return;
    const setIdx = (o, arr) => { if (o && o.geometry && arr && arr.length) { o.geometry.setIndex(Array.from(arr)); if (o.geometry.index) o.geometry.index.needsUpdate = true; } };
    setIdx(this.skinMesh, F.orig.skin); setIdx(this.fatMesh, F.orig.fat); setIdx(this.mesh, F.orig.muscles);
    // v27: drop the vertices that local refinement added (back to the original attribute arrays)
    const setAttr = (o, snap) => {
      if (!o || !o.geometry || !snap) return;
      let ch = false;
      for (const n of Object.keys(snap)) { const s = snap[n], a = o.geometry.attributes[n]; if (a && a.array.length === s.data.length) continue; const na = new s.Ctor(s.data.slice(), s.itemSize, s.normalized); na.needsUpdate = true; o.geometry.setAttribute(n, na); ch = true; }
      if (ch) { o.geometry.boundingSphere = null; o.geometry.boundingBox = null; }
    };
    setAttr(this.skinMesh, F.origAttr && F.origAttr.skin); setAttr(this.fatMesh, F.origAttr && F.origAttr.fat);
    F.active = false; F.removed = { skin: 0, fat: 0, muscles: 0 }; F.hits.length = 0; F.triMap = null; F.cuts = 0;
    if (this._knifeEmbed) this._knifeEmbed.active = false;
    const pv = F.prev; if (pv) {
      if (this.fatMesh) this.fatMesh.visible = pv.fat;
      if (this.organMesh) this.organMesh.visible = pv.organs;
      if (this.boneMesh) this.boneMesh.visible = pv.skeleton;
      if (this.mesh && this.mesh.material && !pv.muscle) { this.mesh.material.colorWrite = false; this.mesh.material.depthWrite = false; this.mesh.material.needsUpdate = true; }
      F.prev = null;
    }
    if (this._skinMaskUpdate) this._skinMaskUpdate(true);
  }
  // v27: editor for local triangle refinement around a peel in the skin / fat layer. Midpoint
  // vertices are appended to growable copies of every vertex attribute (rest position, averaged
  // normal / colour / uv, merged skin weights) and installed only by finish(). reset() puts the
  // original index back (F.orig) and the original attribute arrays (F.origAttr).
  _flayEditor(obj) {
    const geo = obj.geometry, pos = geo.attributes.position, sI = geo.attributes.skinIndex, sW = geo.attributes.skinWeight;
    if (!geo || !pos || !sI || !sW) return null;
    const n0 = pos.count, isz = sI.itemSize, wsz = sW.itemSize;
    let cap = Math.max(n0 + 512, Math.ceil(n0 * 1.3));
    let P = new Float32Array(cap * 3); P.set(pos.array.subarray(0, n0 * 3));
    let SI = new (sI.array.constructor)(cap * isz); SI.set(sI.array.subarray(0, n0 * isz));
    let SW = new Float32Array(cap * wsz); SW.set(sW.array.subarray(0, n0 * wsz));
    const rest = [];
    for (const name of Object.keys(geo.attributes)) {
      if (name === 'position' || name === 'skinIndex' || name === 'skinWeight') continue;
      const a = geo.attributes[name]; if (!a || a.count !== n0) continue;
      const buf = new a.array.constructor(cap * a.itemSize); buf.set(a.array.subarray(0, n0 * a.itemSize));
      rest.push({ name, a, k: a.itemSize, buf });
    }
    let n = n0;
    const grow = () => {
      cap = Math.ceil(cap * 1.6) + 256;
      const p2 = new Float32Array(cap * 3); p2.set(P.subarray(0, n * 3)); P = p2;
      const i2 = new (sI.array.constructor)(cap * isz); i2.set(SI.subarray(0, n * isz)); SI = i2;
      const w2 = new Float32Array(cap * wsz); w2.set(SW.subarray(0, n * wsz)); SW = w2;
      for (const r of rest) { const b2 = new r.buf.constructor(cap * r.k); b2.set(r.buf.subarray(0, n * r.k)); r.buf = b2; }
    };
    const mids = new Map();
    const mid = (u, v) => {
      const lo = u < v ? u : v, hi = u < v ? v : u, key = lo * 1048576 + hi;
      const got = mids.get(key); if (got !== undefined) return got;
      if (n >= cap) grow();
      const i = n++, u3 = u * 3, v3 = v * 3, i3 = i * 3;
      P[i3] = 0.5 * (P[u3] + P[v3]); P[i3 + 1] = 0.5 * (P[u3 + 1] + P[v3 + 1]); P[i3 + 2] = 0.5 * (P[u3 + 2] + P[v3 + 2]);
      for (const r of rest) {
        const k = r.k, b = r.buf, uo = u * k, vo = v * k, io = i * k;
        if (r.name === 'normal') {
          const nx = b[uo] + b[vo], ny = b[uo + 1] + b[vo + 1], nz = b[uo + 2] + b[vo + 2];
          const nl = Math.hypot(nx, ny, nz) || 1; b[io] = nx / nl; b[io + 1] = ny / nl; b[io + 2] = nz / nl;
        } else {
          for (let j = 0; j < k; j++) b[io + j] = 0.5 * (b[uo + j] + b[vo + j]);
        }
      }
      const bi = [], bw = [];
      for (let j = 0; j < isz; j++) {
        const wu = SW[u * wsz + j], wv = SW[v * wsz + j];
        if (wu > 0) { bi.push(SI[u * isz + j]); bw.push(wu * 0.5); }
        if (wv > 0) { bi.push(SI[v * isz + j]); bw.push(wv * 0.5); }
      }
      for (let a = 0; a < bi.length; a++) for (let b2 = bi.length - 1; b2 > a; b2--) if (bi[b2] === bi[a]) { bw[a] += bw[b2]; bi.splice(b2, 1); bw.splice(b2, 1); }
      for (let a = 0; a < bi.length; a++) for (let b2 = a + 1; b2 < bi.length; b2++) if (bw[b2] > bw[a]) { const t1 = bi[a]; bi[a] = bi[b2]; bi[b2] = t1; const t2 = bw[a]; bw[a] = bw[b2]; bw[b2] = t2; }
      const cnt = Math.min(4, bi.length); let sum = 0; for (let j = 0; j < cnt; j++) sum += bw[j]; if (!(sum > 0)) sum = 1;
      for (let j = 0; j < wsz; j++) {
        if (j < cnt) { SI[i * isz + j] = bi[j]; SW[i * wsz + j] = bw[j] / sum; }
        else { SI[i * isz + j] = 0; SW[i * wsz + j] = 0; }
      }
      mids.set(key, i); return i;
    };
    const finish = () => {
      if (n === n0) return false;
      const set = (name, Ctor, buf, k, norm) => { const a = new Ctor(buf.slice(0, n * k), k, !!norm); a.needsUpdate = true; geo.setAttribute(name, a); };
      set('position', THREE.Float32BufferAttribute, P, 3, pos.normalized);
      set('skinIndex', sI.constructor, SI, isz, sI.normalized);
      set('skinWeight', THREE.Float32BufferAttribute, SW, wsz, sW.normalized);
      for (const r of rest) set(r.name, r.a.constructor, r.buf, r.k, r.a.normalized);
      geo.boundingSphere = null; geo.boundingBox = null;
      return true;
    };
    return { get P() { return P; }, get SI() { return SI; }, get SW() { return SW; }, n0, isz, wsz, mid, finish };
  }
  // v27: peel pass with local refinement. makeTest(ed) returns { pt(vi) -> {x,y,z}, metric(x,y,z) -> d2 }
  // in the space of the hole (world for hammer holes, rest space for knife bands). A triangle with
  // all three vertices inside is removed; a triangle whose bounding sphere misses the hole stays
  // whole; a triangle that crosses the hole edge is split 1 -> 4 (shared midpoints) until its
  // longest edge is <= 4 mm, then its centroid decides. The hole edge then follows the circle / band
  // at ~4 mm resolution instead of a few large triangle sides.
  _flayRefine(obj, makeTest, r2) {
    const F = this._flay, geo = obj.geometry, idx = geo && geo.index;
    if (!F || !idx) return 0;
    const ed = this._flayEditor(obj); if (!ed) return 0;
    const test = makeTest(ed), pt = test.pt, metric = test.metric;
    const R = Math.sqrt(r2), HMIN2 = 0.004 * 0.004, MAXD = 7, idxArr = idx.array, nt = idx.count / 3;
    const qc = new Map(), dc = new Map(), keep = [], stack = [];
    const qpt = (vi) => { let q = qc.get(vi); if (!q) { q = pt(vi); qc.set(vi, q); } return q; };
    const dist = (vi) => { let d = dc.get(vi); if (d === undefined) { const q = qpt(vi); d = metric(q.x, q.y, q.z); dc.set(vi, d); } return d; };
    let removed = 0;
    for (let t = 0; t < nt; t++) {
      stack.length = 0; stack.push(idxArr[t * 3], idxArr[t * 3 + 1], idxArr[t * 3 + 2], 0);
      while (stack.length) {
        const dep = stack.pop(), c = stack.pop(), b = stack.pop(), a = stack.pop();
        if (dist(a) <= r2 && dist(b) <= r2 && dist(c) <= r2) { removed++; continue; }
        const qa = qpt(a), qb = qpt(b), qcc = qpt(c);
        const gx = (qa.x + qb.x + qcc.x) / 3, gy = (qa.y + qb.y + qcc.y) / 3, gz = (qa.z + qb.z + qcc.z) / 3;
        const dg = metric(gx, gy, gz);
        const rad = Math.max(Math.hypot(qa.x - gx, qa.y - gy, qa.z - gz), Math.hypot(qb.x - gx, qb.y - gy, qb.z - gz), Math.hypot(qcc.x - gx, qcc.y - gy, qcc.z - gz));
        if (Math.sqrt(dg) > R + rad) { keep.push(a, b, c); continue; }
        const P = ed.P;
        const ax = P[a * 3], ay = P[a * 3 + 1], az = P[a * 3 + 2], bx = P[b * 3], by = P[b * 3 + 1], bz = P[b * 3 + 2], cx = P[c * 3], cy = P[c * 3 + 1], cz = P[c * 3 + 2];
        const e1 = (bx - ax) * (bx - ax) + (by - ay) * (by - ay) + (bz - az) * (bz - az);
        const e2 = (cx - bx) * (cx - bx) + (cy - by) * (cy - by) + (cz - bz) * (cz - bz);
        const e3 = (ax - cx) * (ax - cx) + (ay - cy) * (ay - cy) + (az - cz) * (az - cz);
        if (dep >= MAXD || Math.max(e1, e2, e3) <= HMIN2) { if (dg <= r2) { removed++; continue; } keep.push(a, b, c); continue; }
        const ab = ed.mid(a, b), bc = ed.mid(b, c), ca = ed.mid(c, a);
        stack.push(a, ab, ca, dep + 1, ab, b, bc, dep + 1, ca, bc, c, dep + 1, ab, bc, ca, dep + 1);
      }
    }
    if (!removed) return 0;
    geo.setIndex(keep);
    if (geo.index) geo.index.needsUpdate = true;
    ed.finish();
    return removed;
  }
  _flayRemove(layer, p, r) {
    const F = this._flay; if (!F || !F.active) return 0;
    const obj = layer === 'skin' ? this.skinMesh : layer === 'fat' ? this.fatMesh : layer === 'muscles' ? this.mesh : null;
    if (!obj || !obj.visible || !obj.geometry) return 0;
    const geo = obj.geometry, idx = geo.index, sI = geo.attributes.skinIndex, sW = geo.attributes.skinWeight;
    if (!sI || !sW || !idx || !obj.skeleton) return 0;
    this.root.updateMatrixWorld(true);
    const r2 = r * r;
    const sk = obj.skeleton, inv = sk.boneInverses, bones = sk.bones, bm = obj.bindMatrix, bmi = obj.bindMatrixInverse, mw = obj.matrixWorld;
    const _v = new THREE.Vector3(), _m = new THREE.Matrix4();
    if (layer === 'skin' || layer === 'fat') {
      // v27: refine the skin / fat triangles around the hole so the hole is round, not a polygon
      const makeTest = (ed) => {
        const cache = new Map();
        const wpos = (vi) => {
          let wp = cache.get(vi); if (wp) return wp;
          const I = ed.SI, W = ed.SW, Pp = ed.P, isz = ed.isz, wsz = ed.wsz;
          let bi = 0, bw = -1;
          for (let j = 0; j < isz; j++) { const w = W[vi * wsz + j]; if (w > bw) { bw = w; bi = I[vi * isz + j]; } }
          _v.set(Pp[vi * 3], Pp[vi * 3 + 1], Pp[vi * 3 + 2]).applyMatrix4(bm);
          _m.multiplyMatrices(bones[bi].matrixWorld, inv[bi]);
          _v.applyMatrix4(_m).applyMatrix4(bmi).applyMatrix4(mw);
          wp = _v.clone(); cache.set(vi, wp); return wp;
        };
        const metric = (x, y, z) => { const dx = x - p.x, dy = y - p.y, dz = z - p.z; return dx * dx + dy * dy + dz * dz; };
        return { pt: wpos, metric };
      };
      return this._flayRefine(obj, makeTest, r2);
    }
    const pos = geo.attributes.position; if (!pos) return 0;
    const idxArr = idx.array, nt = idx.count / 3, cache = new Map();
    const wpos = (vi) => {
      let wp = cache.get(vi); if (wp) return wp;
      let bi = 0, bw = -1;
      for (let j = 0; j < 4; j++) { const w = sW.getComponent(vi, j); if (w > bw) { bw = w; bi = sI.getComponent(vi, j); } }
      _v.fromBufferAttribute(pos, vi).applyMatrix4(bm);
      _m.multiplyMatrices(bones[bi].matrixWorld, inv[bi]);
      _v.applyMatrix4(_m).applyMatrix4(bmi).applyMatrix4(mw);
      wp = _v.clone(); cache.set(vi, wp); return wp;
    };
    const oldMap = F.triMap, newMap = [], keep = [];
    let removed = 0;
    for (let t = 0; t < nt; t++) {
      const a = idxArr[t * 3], b = idxArr[t * 3 + 1], c = idxArr[t * 3 + 2];
      const pa = wpos(a), pb = wpos(b), pc = wpos(c);
      const cx = (pa.x + pb.x + pc.x) / 3 - p.x, cy = (pa.y + pb.y + pc.y) / 3 - p.y, cz = (pa.z + pb.z + pc.z) / 3 - p.z;
      if (cx * cx + cy * cy + cz * cz < r2) { removed++; continue; }
      keep.push(a, b, c);
      newMap.push(oldMap ? oldMap[t] : t);
    }
    if (!removed) return 0;
    geo.setIndex(keep);
    if (geo.index) geo.index.needsUpdate = true;
    F.triMap = new Uint32Array(newMap);            // remaining muscle triangle -> original part label
    return removed;
  }
  _flayAt(pointWorld, radius = 0.05, opts = {}) {
    if (!this._flay) this._flayInit();
    const F = this._flay;
    const p = pointWorld && pointWorld.isVector3 ? pointWorld.clone() : new THREE.Vector3(pointWorld.x, pointWorld.y, pointWorld.z);
    const r = Math.max(0.012, Math.min(0.14, +radius || 0.05));
    this._flayReveal();
    const out = { layer: null, removedTris: 0, radius: +r.toFixed(3), point: [+p.x.toFixed(3), +p.y.toFixed(3), +p.z.toFixed(3)], hit: F.hits.length };
    for (const L of ['skin', 'fat', 'muscles']) {
      const rr = r * (L === 'skin' ? 1 : L === 'fat' ? 0.94 : 0.86);
      const n = this._flayRemove(L, p, rr);
      if (n > 0) { out.layer = L; out.removedTris = n; F.removed[L] += n; break; }
    }
    out.total = F.removed.skin + F.removed.fat + F.removed.muscles;
    F.hits.push({ layer: out.layer, removedTris: out.removedTris, radius: out.radius, point: out.point, weapon: opts.weapon || null, kind: opts.kind || null });
    if (F.hits.length > 80) F.hits.shift();
    return out;
  }
  flaySummary() {
    const F = this._flay; if (!F) return null;
    const tris = (o) => (o && o.geometry && o.geometry.index ? o.geometry.index.count / 3 : 0);
    return { active: F.active, removed: { ...F.removed }, hits: F.hits.slice(-10), cuts: F.cuts || 0, embed: this.knifeEmbedSummary ? this.knifeEmbedSummary() : null,
      remaining: { skin: tris(this.skinMesh), fat: tris(this.fatMesh), muscles: tris(this.mesh) },
      layers: { fat: !!(this.fatMesh && this.fatMesh.visible), organs: !!(this.organMesh && this.organMesh.visible), skeleton: !!(this.boneMesh && this.boneMesh.visible), muscles: !!(this.mesh.material && this.mesh.material.colorWrite !== false) } };
  }
  // ---- v24: rest-space mapping (world -> body rest space, the same frame as the bind-pose geometry)
  _restOf(id, p, out) {
    const b = this.rig && this.rig.doll && this.rig.doll.bodies.get(id); if (!b) return null;
    const t = b.rb.translation(), q = b.rb.rotation();
    _cqTmp.set(q.x, q.y, q.z, q.w).invert();
    out.set(p.x - t.x, p.y - t.y, p.z - t.z).applyQuaternion(_cqTmp);
    const c = b.spec.center || [0, 0, 0];
    out.x += c[0]; out.y += c[1]; out.z += c[2];
    return out;
  }
  _bodyGap(p, extra = 0) {
    let best = 9;
    for (const b of this.rig.doll.list) {
      const bp = b.rb.translation();
      const d = bodyGapAt(p.x - bp.x, p.y - bp.y, p.z - bp.z, b.rb.rotation(), b.spec, extra);
      if (d < best) best = d;
    }
    return best;
  }
  _skinnedWorld(mesh, vi, out) {
    const g = mesh.geometry, pos = g.attributes.position, sI = g.attributes.skinIndex, sW = g.attributes.skinWeight, sk = mesh.skeleton;
    let bi = 0, bw = -1;
    for (let j = 0; j < 4; j++) { const w = sW.getComponent(vi, j); if (w > bw) { bw = w; bi = sI.getComponent(vi, j); } }
    out.fromBufferAttribute(pos, vi).applyMatrix4(mesh.bindMatrix);
    _mTmp.multiplyMatrices(sk.bones[bi].matrixWorld, sk.boneInverses[bi]);
    out.applyMatrix4(_mTmp).applyMatrix4(mesh.bindMatrixInverse).applyMatrix4(mesh.matrixWorld);
    return out;
  }
  // ---- v24: seam cutting - remove triangles of ONE layer in a band around a rest-space segment
  _flayRemoveBand(layer, ax, ay, az, abx, aby, abz, l2, hw) {
    const F = this._flay; if (!F || !F.active) return 0;
    const obj = layer === 'skin' ? this.skinMesh : layer === 'fat' ? this.fatMesh : layer === 'muscles' ? this.mesh : null;
    if (!obj || !obj.geometry) return 0;
    const geo = obj.geometry, pos = geo.attributes.position, idx = geo.index;
    if (!pos || !idx) return 0;
    if (layer === 'skin' || layer === 'fat') {
      // v27: refine the slit edge along the band so the cut is not a chain of large polygon edges
      const makeTest = (ed) => {
        const pt = (vi) => { const P = ed.P; return { x: P[vi * 3], y: P[vi * 3 + 1], z: P[vi * 3 + 2] }; };
        const metric = (x, y, z) => {
          let u = ((x - ax) * abx + (y - ay) * aby + (z - az) * abz) / l2; u = u < 0 ? 0 : u > 1 ? 1 : u;
          const dx = x - (ax + abx * u), dy = y - (ay + aby * u), dz = z - (az + abz * u);
          return dx * dx + dy * dy + dz * dz;
        };
        return { pt, metric };
      };
      return this._flayRefine(obj, makeTest, hw * hw);
    }
    const idxArr = idx.array, nt = idx.count / 3, hw2 = hw * hw;
    const oldMap = F.triMap, newMap = [], keep = [];
    let removed = 0;
    for (let t = 0; t < nt; t++) {
      const a = idxArr[t * 3], b = idxArr[t * 3 + 1], c = idxArr[t * 3 + 2];
      const mx = (pos.getX(a) + pos.getX(b) + pos.getX(c)) / 3, my = (pos.getY(a) + pos.getY(b) + pos.getY(c)) / 3, mz = (pos.getZ(a) + pos.getZ(b) + pos.getZ(c)) / 3;
      let u = ((mx - ax) * abx + (my - ay) * aby + (mz - az) * abz) / l2; u = u < 0 ? 0 : u > 1 ? 1 : u;
      const dx = mx - (ax + abx * u), dy = my - (ay + aby * u), dz = mz - (az + abz * u);
      if (dx * dx + dy * dy + dz * dz <= hw2) { removed++; continue; }
      keep.push(a, b, c);
      newMap.push(oldMap ? oldMap[t] : t);
    }
    if (!removed) return 0;
    geo.setIndex(keep);
    if (geo.index) geo.index.needsUpdate = true;
    F.triMap = new Uint32Array(newMap);            // remaining muscle triangle -> original part label
    return removed;
  }
  // remove a band along the world segment a-b. opts.layers: list of layers, or omit for auto (the
  // outermost layer that still has triangles in the band). opts.halfWidth or opts.halfWidths[layer].
  _flayCutSegment(aWorld, bWorld, opts = {}) {
    if (!this._flay) this._flayInit();
    const F = this._flay;
    const A = aWorld.isVector3 ? aWorld.clone() : new THREE.Vector3(aWorld.x, aWorld.y, aWorld.z);
    const B = bWorld.isVector3 ? bWorld.clone() : new THREE.Vector3(bWorld.x, bWorld.y, bWorld.z);
    const mid = A.clone().add(B).multiplyScalar(0.5);
    const part = opts.part || partFromRegion(this._regionAtPoint(mid)) || 'chest';
    const pa = this._restOf(part, A, new THREE.Vector3()); if (!pa) return null;
    const pb = this._restOf(part, B, new THREE.Vector3()); if (!pb) return null;
    this._flayReveal();
    const hwBase = Math.max(0.006, Math.min(0.10, opts.halfWidth != null ? opts.halfWidth : 0.010));
    const auto = !opts.layers || !opts.layers.length;
    const layers = auto ? ['skin', 'fat', 'muscles'] : opts.layers;
    const n = Math.hypot(pb.x - pa.x, pb.y - pa.y, pb.z - pa.z) || 1e-6;
    // at least one triangle-row wide: the band is in rest-space metres
    const ax = pa.x, ay = pa.y, az = pa.z, abx = pb.x - pa.x, aby = pb.y - pa.y, abz = pb.z - pa.z, l2 = abx * abx + aby * aby + abz * abz || 1e-9;
    const out = { kind: opts.kind || 'seam', layer: null, removedTris: 0, layers: {}, part, auto, lengthM: +n.toFixed(3), halfWidth: +hwBase.toFixed(3), halfWidths: {} };
    const removed = {};
    for (const L of layers) {
      const tf = L === 'skin' ? 1.0 : L === 'fat' ? 0.86 : 0.76;
      const hw = (opts.halfWidths && opts.halfWidths[L] != null ? opts.halfWidths[L] : hwBase) * (opts.halfWidths && opts.halfWidths[L] != null ? 1 : tf);
      out.halfWidths[L] = +hw.toFixed(3);
      const cnt = this._flayRemoveBand(L, ax, ay, az, abx, aby, abz, l2, hw);
      removed[L] = cnt; out.layers[L] = cnt;
      if (cnt) { out.removedTris += cnt; if (!out.layer) out.layer = L; }
      if (auto && cnt) break;                            // auto: only the outermost layer with material here
    }
    if (!out.removedTris) return out;
    for (const L of ['skin', 'fat', 'muscles']) F.removed[L] += removed[L] || 0;
    out.total = F.removed.skin + F.removed.fat + F.removed.muscles;
    out.point = [+mid.x.toFixed(3), +mid.y.toFixed(3), +mid.z.toFixed(3)];
    F.cuts = (F.cuts || 0) + 1;
    F.hits.push({ layer: out.layer, removedTris: out.removedTris, radius: out.halfWidth, point: out.point, weapon: opts.weapon || 'knife', kind: opts.kind || 'seam', lengthM: out.lengthM });
    if (F.hits.length > 80) F.hits.shift();
    return out;
  }
  // a stab slit: from just above the entry point along the blade, down to `depth` (metres).
  // skin always; fat from 4.5 cm; muscle from 8 cm (a deep stab cuts all three).
  _flayCutLine(entry, dir, depth, opts = {}) {
    const d = dir.isVector3 ? dir.clone() : new THREE.Vector3(dir.x, dir.y, dir.z); d.normalize();
    const e = entry.isVector3 ? entry.clone() : new THREE.Vector3(entry.x, entry.y, entry.z);
    const dep = Math.max(0.012, Math.min(0.25, +depth || 0.05));
    const a = e.clone().addScaledVector(d, -0.055);   // the hit point is on the muscle mesh (inside skin + fat): start above the skin
    const b = e.clone().addScaledVector(d, dep);
    const layers = ['skin']; if (dep >= 0.010) layers.push('fat'); if (dep >= 0.020) layers.push('muscles');
    return this._flayCutSegment(a, b, { ...opts, layers, auto: false });
  }
  // ---- v24: the embedded blade follows a seam. Stick the knife in; as the tip is guided along
  // (dragged sideways / down / deeper) the slit follows the tip, the layer depth follows how deep
  // the blade sits, and a sideways draw opens the cut wider.
  knifeEmbedStart(o = {}) {
    const tip = o.tip || null;
    this._knifeEmbed = { active: true, part: o.part || 'chest', axis: o.axis ? [o.axis.x, o.axis.y, o.axis.z] : [0, 0, 1],
      last: tip ? [tip.x, tip.y, tip.z] : null, depth: o.depth != null ? o.depth : 0.05, halfWidth: o.halfWidth != null ? o.halfWidth : 0.011,
      lateral: 0, seam: 0, cuts: 0, removed: 0, out: 0, hw: o.halfWidth != null ? o.halfWidth : 0.011,
      startedAt: this.rig ? +this.rig.clock.time.toFixed(2) : 0 };
    return this.knifeEmbedSummary();
  }
  knifeEmbedActive() { return !!(this._knifeEmbed && this._knifeEmbed.active); }
  knifeEmbedEnd() { if (this._knifeEmbed) { this._knifeEmbed.active = false; this._knifeEmbed.endedAt = this.rig ? +this.rig.clock.time.toFixed(2) : 0; } }
  knifeEmbedFollow(tipWorld, dt = 1 / 60) {
    const E = this._knifeEmbed; if (!E || !E.active || !tipWorld) return null;
    const tx = tipWorld.x, ty = tipWorld.y, tz = tipWorld.z;
    if (!E.last) { E.last = [tx, ty, tz]; return null; }
    const gap = this._bodyGap({ x: tx, y: ty, z: tz });
    if (gap > 0.075) { E.out += dt; if (E.out > 0.10) this.knifeEmbedEnd(); return null; }
    E.out = 0;
    const dx = tx - E.last[0], dy = ty - E.last[1], dz = tz - E.last[2];
    const dl = Math.hypot(dx, dy, dz);
    if (dl < 0.008) return null;
    const ax = E.axis[0], ay = E.axis[1], az = E.axis[2];
    const AX = new THREE.Vector3(ax, ay, az);
    const along = dx * ax + dy * ay + dz * az;
    const lat = Math.sqrt(Math.max(0, dl * dl - along * along));
    // pushing along the blade goes deeper; a sideways draw only lets the blade slip back a little
    E.depth = Math.max(0.012, Math.min(0.24, E.depth + (along > 0 ? along : along * 0.35)));
    E.lateral += lat;
    const d = E.depth;
    // sideways drag opens the seam wider
    const hw = Math.min(0.040, E.halfWidth + 0.20 * lat + 0.014 * Math.max(0, E.lateral - 0.02));
    const from = new THREE.Vector3(E.last[0], E.last[1], E.last[2]), to = new THREE.Vector3(tx, ty, tz);
    const out = { kind: 'seam', removedTris: 0, layers: {}, layer: null };
    // cut the blade's swept path at one layer: shift the path back along the blade axis to that
    // layer's depth (skin ~3 cm above the muscle hit point, fat ~1.5 cm above, muscle at the tip)
    const cutAt = (layer, shift, w) => {
      const a = from.clone().addScaledVector(AX, -shift), b = to.clone().addScaledVector(AX, -shift);
      const r = this._flayCutSegment(a, b, { part: E.part, layers: [layer], halfWidth: w, weapon: 'knife', kind: 'seam' });
      if (r && r.removedTris) { out.removedTris += r.removedTris; out.layers[layer] = r.removedTris; if (!out.layer) out.layer = layer; }
    };
    const drawing = lat > dl * 0.25;
    cutAt('skin', d + 0.007, hw + lat * 0.30);          // the slit at the skin follows the tip underneath
    if (drawing && d >= 0.005) cutAt('fat', d + 0.004, hw * 0.90);
    if (d >= 0.008) cutAt('muscles', 0, hw * 0.80);
    // cloth above the blade: the deeper the blade, the further the cloth seam sits above the tip
    if (this.clothOn) {
      const innerC = Math.min(0.05, 0.012 + 0.22 * lat + 0.014 * Math.max(0, E.lateral - 0.02));
      const a = from.clone().addScaledVector(AX, -(d + 0.040));
      try { this.clothCutAt({ x: a.x, y: a.y, z: a.z }, { x: dx / dl, y: dy / dl, z: dz / dl }, { length: dl + 0.025, halfWidth: innerC, partId: E.part }); } catch (e) { /* best effort */ }
    }
    E.last = [tx, ty, tz]; E.hw = +hw.toFixed(3); E.seam += dl;
    if (out.removedTris) { E.cuts++; E.removed += out.removedTris; }
    return out;
  }
  knifeEmbedSummary() {
    const E = this._knifeEmbed;
    if (!E) return { active: false, part: null, depth: 0, halfWidth: 0, seamM: 0, cuts: 0, removed: 0, lateral: 0 };
    return { active: !!E.active, part: E.part, depth: +E.depth.toFixed(3), halfWidth: E.hw != null ? E.hw : +E.halfWidth.toFixed(3), seamM: +E.seam.toFixed(3), cuts: E.cuts, removed: E.removed, lateral: +E.lateral.toFixed(3) };
  }
  // ---- v24 cloth: per-triangle cuts, holes, tears and loose rags
  _clothPartNear(p) { return partFromRegion(this._regionAtPoint(p)) || 'chest'; }
  _clothRemoveTris(panelOk, testRest, useBase) {
    let removedTris = 0; const names = new Set(); const removed = [];
    if (!this._clothPanels || !this._clothPanels.length) return { panels: [], removedTris: 0, removed };
    for (const P of this._clothPanels) {
      if (P.torn || (panelOk && !panelOk(P))) continue;
      const g = P.mesh.geometry, idx = g.index, pos = g.attributes.position;
      if (!idx || !pos) continue;
      const base = useBase && P.base ? P.base : null;   // useBase: test against the bind-pose fabric (not the stretched live vertices)
      const arr = idx.array, nt = idx.count / 3, keep = [];
      let n = 0;
      for (let t = 0; t < nt; t++) {
        const a = arr[t * 3], b = arr[t * 3 + 1], c = arr[t * 3 + 2];
        let mx, my, mz;
        if (base) { const a3 = a * 3, b3 = b * 3, c3 = c * 3; mx = (base[a3] + base[b3] + base[c3]) / 3; my = (base[a3 + 1] + base[b3 + 1] + base[c3 + 1]) / 3; mz = (base[a3 + 2] + base[b3 + 2] + base[c3 + 2]) / 3; }
        else { mx = (pos.getX(a) + pos.getX(b) + pos.getX(c)) / 3; my = (pos.getY(a) + pos.getY(b) + pos.getY(c)) / 3; mz = (pos.getZ(a) + pos.getZ(b) + pos.getZ(c)) / 3; }
        if (testRest(mx, my, mz, P)) { removed.push({ P, ids: [a, b, c] }); P.cutVerts[a] = 1; P.cutVerts[b] = 1; P.cutVerts[c] = 1; n++; continue; }
        keep.push(a, b, c);
      }
      if (n) {
        g.setIndex(keep); if (g.index) g.index.needsUpdate = true;
        P.removedTris = (P.removedTris || 0) + n; P.tris = keep.length / 3; removedTris += n;
        if (!keep.length) { P.torn = true; if (this.clothTorn.indexOf(P.name) < 0) this.clothTorn.push(P.name); }
        names.add(P.name);
      }
    }
    if (removedTris) { this._clothVer = (this._clothVer || 0) + 1; this._applyCloth(); }
    return { panels: Array.from(names), removedTris, removed };
  }
  clothCutAt(worldPoint, worldDir, opts = {}) {
    if (!this.clothOn || !this._clothPanels.length || !worldPoint) return null;
    this.clothPullReset();
    const part = opts.partId || this._clothPartNear(worldPoint);
    const b = this.rig.doll.bodies.get(part); if (!b) return null;
    const pr = this._restOf(part, _v3tmp.set(worldPoint.x, worldPoint.y, worldPoint.z), new THREE.Vector3()); if (!pr) return null;
    const q = b.rb.rotation(); _cqTmp.set(q.x, q.y, q.z, q.w).invert();
    const d = new THREE.Vector3(worldDir ? +worldDir.x || 0 : 0, worldDir ? +worldDir.y || 0 : 0, worldDir ? +worldDir.z || 1 : 1).applyQuaternion(_cqTmp);
    if (d.lengthSq() < 1e-8) d.set(0, 0, 1); d.normalize();
    const len = Math.max(0.02, Math.min(0.5, opts.length != null ? +opts.length : 0.09));
    const hw = Math.max(0.006, Math.min(0.12, opts.halfWidth != null ? +opts.halfWidth : 0.008 + 0.05 * len));
    const ax = pr.x - d.x * len * 0.5, ay = pr.y - d.y * len * 0.5, az = pr.z - d.z * len * 0.5;
    const abx = d.x * len, aby = d.y * len, abz = d.z * len, l2 = abx * abx + aby * aby + abz * abz || 1e-9;
    const r = this._clothRemoveTris(opts.filter || null, (mx, my, mz) => {
      let u = ((mx - ax) * abx + (my - ay) * aby + (mz - az) * abz) / l2; u = u < 0 ? 0 : u > 1 ? 1 : u;
      const dx = mx - (ax + abx * u), dy = my - (ay + aby * u), dz = mz - (az + abz * u);
      return dx * dx + dy * dy + dz * dz <= hw * hw;
    });
    if (!r.removedTris) return null;
    const out = { kind: 'cut', part, panels: r.panels, removedTris: r.removedTris, halfWidth: +hw.toFixed(3), length: +len.toFixed(3) };
    this._clothLast = out;
    this.hitLog.push({ type: 'cloth-cut', t: this.rig ? +this.rig.clock.time.toFixed(2) : 0, panel: out.panels.join(','), tris: out.removedTris });
    return out;
  }
  clothHoleAt(worldPoint, radius, opts = {}) {
    if (!this.clothOn || !this._clothPanels.length || !worldPoint) return null;
    this.clothPullReset();
    const part = opts.partId || this._clothPartNear(worldPoint);
    const pr = this._restOf(part, _v3tmp.set(worldPoint.x, worldPoint.y, worldPoint.z), new THREE.Vector3()); if (!pr) return null;
    const R = Math.max(0.012, Math.min(0.12, +radius || 0.03)), R2 = R * R;
    const r = this._clothRemoveTris(opts.filter || null, (mx, my, mz) => {
      const dx = mx - pr.x, dy = my - pr.y, dz = mz - pr.z; return dx * dx + dy * dy + dz * dz <= R2;
    });
    if (!r.removedTris) return null;
    const out = { kind: 'hole', part, panels: r.panels, removedTris: r.removedTris, radius: +R.toFixed(3) };
    this._clothLast = out;
    this.hitLog.push({ type: 'cloth-hole', t: this.rig ? +this.rig.clock.time.toFixed(2) : 0, panel: out.panels.join(','), tris: out.removedTris });
    return out;
  }
  _clothTearAt(partId, grabRest, radius, shirtPart, opts = {}) {
    // the held fabric is stretched, so the test runs on the bind-pose triangles; if the first
    // radius lands between triangle centroids, widen a little until the held patch is gripped
    let R = Math.max(0.02, Math.min(0.14, radius));
    let r = { panels: [], removedTris: 0, removed: [] };
    for (let k = 0; k < 3 && !r.removedTris; k++) {
      const R2 = R * R;
      r = this._clothRemoveTris((P) => (shirtPart ? !!P.shirt : !!P.shorts), (mx, my, mz) => {
        const dx = mx - grabRest.x, dy = my - grabRest.y, dz = mz - grabRest.z; return dx * dx + dy * dy + dz * dz <= R2;
      }, true);
      if (!r.removedTris) R = k === 0 ? Math.max(R * 1.5, 0.08) : 0.14;
    }
    if (!r.removedTris) return null;
    const rag = this._clothMakeRag(r.removed);
    const out = { kind: 'tear', part: partId, panels: r.panels, removedTris: r.removedTris, radius: +R.toFixed(3), rag: rag ? this._rags.length - 1 : null };
    this._clothLast = out;
    this.hitLog.push({ type: 'cloth-tear', t: this.rig ? +this.rig.clock.time.toFixed(2) : 0, panel: r.panels.join(','), tris: r.removedTris, kind: 'tear' });
    if (this.onEvent) { try { this.onEvent({ type: 'cloth-tear', panel: r.panels[0] || '', part: partId, removedTris: r.removedTris, kind: 'tear', rag: out.rag }); } catch (e) { /* ignore */ } }
    return out;
  }
  _clothMakeRag(removed) {
    if (!removed || !removed.length || !this.scene) return null;
    this.root.updateMatrixWorld(true);
    const pos = [], col = [], v = new THREE.Vector3();
    let cx = 0, cy = 0, cz = 0, n = 0;
    const mats = new Map();
    for (const it of removed) {
      const P = it.P, ca = P.mesh.geometry.attributes.color, mc = P.mesh.material.color || { r: 0.55, g: 0.58, b: 0.64 };
      for (const vi of it.ids) {
        this._skinnedWorld(P.mesh, vi, v); pos.push(v.x, v.y, v.z); cx += v.x; cy += v.y; cz += v.z; n++;
        if (ca) col.push(ca.getX(vi), ca.getY(vi), ca.getZ(vi)); else col.push(mc.r, mc.g, mc.b);
      }
      if (!mats.has(P)) mats.set(P, P.mesh.material);
    }
    if (!n) return null;
    cx /= n; cy /= n; cz /= n;
    for (let i = 0; i < pos.length; i += 3) { pos[i] -= cx; pos[i + 1] -= cy; pos[i + 2] -= cz; }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    geo.computeVertexNormals();
    const mat0 = mats.values().next().value;
    const mat = mat0 ? mat0.clone() : new THREE.MeshStandardMaterial({ color: 0x2b3440, roughness: 0.86, side: THREE.DoubleSide });
    if (mat) { mat.side = THREE.DoubleSide; mat.vertexColors = true; }
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = 'cloth_rag'; mesh.frustumCulled = false;
    mesh.position.set(cx, cy, cz);
    this.scene.add(mesh);
    const rag = { mesh, tris: n / 3, panels: Array.from(new Set(removed.map((it) => it.P.name))), vy: 0, t: 0, resting: false };
    this._rags.push(rag);
    if (this._rags.length > 24) { const old = this._rags.shift(); if (old.mesh.parent) old.mesh.parent.remove(old.mesh); }
    return rag;
  }
  _clothRagUpdate(dt) {
    if (!this._rags || !this._rags.length) return;
    const fy = (this.floorY ? this.floorY() : 0) + 0.008;
    for (const r of this._rags) {
      if (r.resting) continue;
      r.t += dt;
      if (r.t < 0.10) continue;                  // a short beat where the hand let go
      r.vy -= 9.81 * dt; r.mesh.position.y += r.vy * dt;
      if (r.mesh.position.y <= fy) {
        r.mesh.position.y = fy; r.resting = true;
        r.mesh.quaternion.setFromEuler(new THREE.Euler(-Math.PI / 2, r.mesh.rotation.y, 0, 'YXZ'));
      }
    }
  }
  _clothReset() {
    for (const P of this._clothPanels) {
      const g = P.mesh.geometry;
      if (P.origIdx) { g.setIndex(Array.from(P.origIdx)); if (g.index) g.index.needsUpdate = true; }
      if (P.base) { const at = g.attributes.position; at.array.set(P.base); at.needsUpdate = true; if (P.baseN && g.attributes.normal) { g.attributes.normal.array.set(P.baseN); g.attributes.normal.needsUpdate = true; } }
      P.torn = false; P.removedTris = 0; P.tris = P.tris0 || P.tris; if (P.cutVerts) P.cutVerts.fill(0);
    }
    this.clothTorn.length = 0;
    if (this._rags && this.scene) { for (const r of this._rags) { if (r.mesh.parent) r.mesh.parent.remove(r.mesh); } }
    this._rags = [];
    if (this.clothPullReset) this.clothPullReset();
    this._clothLast = null;
    this._clothVer = (this._clothVer || 0) + 1;
    if (this._applyCloth) this._applyCloth();
  }
  // ray hits on the body: the muscle mesh, or (once flayed) the skin mesh where muscle triangles are gone
  _bodyHits(rc) {
    let hits = rc.intersectObject(this.mesh, false);
    if (!hits.length && this._flay && this._flay.active && this.skinMesh && this.skinMesh.visible) {
      const sh = rc.intersectObject(this.skinMesh, false);
      if (sh.length) { sh[0]._skinHit = true; hits = sh; }
    }
    return hits;
  }
  _regionAtPoint(p) {
    const RB = { chest: 2, pelvis: 3, head: 0, uarmL: 4, uarmR: 5, farmL: 6, farmR: 7, handL: 8, handR: 9, thighL: 10, thighR: 11, shinL: 12, shinR: 13, footL: 14, footR: 15 };
    let best = 2, bd = 1e9; const v = new THREE.Vector3();
    for (const id in RB) {
      const b = this.binding && this.binding.bones && this.binding.bones[id]; if (!b) continue;
      b.getWorldPosition(v); const d = v.distanceToSquared(p);
      if (d < bd) { bd = d; best = RB[id]; }
    }
    return best;
  }

  // ---------------------------------------------------------------- lifecycle
  reset(x = this.spawn.x, z = this.spawn.z, yaw = this.spawn.yaw) {
    this.rig.reset({ x, z, yaw, floorY: this.floorY() });
    this.binding.sync();
    if (this.npcHands) this.npcHands.update();
    this.dead = false;
    this.deathCause = null;
    this.deathInfo = null;
    this.fatal = null;
    this.organsHit = [];
    this.lastRecord = null;
    this.hitLog.length = 0;
    this.lastHit = null;
    if (this.trauma) this.trauma.reset();
    if (this.skinFx) this.skinFx.reset();
    if (this.bloodFlow) this.bloodFlow.reset();
    if (this.floorBlood) this.floorBlood.reset();
    if (this.cushion) this.cushion.reset();
    if (this.teeth) this.teeth.reset();
    if (this.organPull) this.organPull.reset();
    if (this.clothPullReset) this.clothPullReset();
    if (this._clothReset) this._clothReset();
    if (this._flayReset) this._flayReset();
    if (this._fingers) { this._fingers.curl = 0.2; this._fingers.last = null; this._fingers.force = true; }
    this._hitStopT = 0;
    if (this._skinMaskUpdate) this._skinMaskUpdate(true);
    if (this.behaviour) this.behaviour.reset();
    if (this.coupling) this.coupling.reset();
    if (this.sound) this.sound.reset();
    if (this.onEvent) this.onEvent({ type: 'reset' });
    return this.snapshot();
  }

  update(dt) {
    // v28 hit-stop: a landed blow slows the NPC's simulation (never the player's hands or
    // camera) for 40-100 ms at 0.15x, then snap back to full speed. Weight without lag.
    let sdt = dt;
    if (this._hitStopT > 0) {
      this._hitStopT = Math.max(0, this._hitStopT - dt);
      sdt = dt * 0.15;
    }
    if (this.behaviour) this.behaviour.preUpdate(sdt);
    this.rig.update(sdt);
    this.binding.sync();
    if (this.coupling) this.coupling.update(sdt);
    if (this.behaviour) this.behaviour.postUpdate(sdt);
    if (this._fingerUpdate) this._fingerUpdate(dt);
    this.syncLayers();
    if (this.fatal && !this.dead) {
      this.fatal.remaining -= dt;
      if (this.fatal.remaining <= 0) {
        const f = this.fatal;
        this.die(f.cause, { organ: f.organ, name: f.name, structure: f.structure, scheduled: true });
      }
    } else if (this.fatal && this.dead) {
      this.fatal = null;
    }
    if (this.skinFx) this.skinFx.update(dt);
    if (this.bloodFlow) this.bloodFlow.update(dt);
    if (this.floorBlood) this.floorBlood.update(dt);
    if (this.teeth) this.teeth.update(dt);
    if (this.organPull) this.organPull.update(dt);
    if (this._clothRagUpdate) this._clothRagUpdate(dt);
  }

  setStrength(x) { this.strengthModifier = clamp(+x || 1, 0.25, 5); return this.strengthModifier; }
  hitStop(sec) { this._hitStopT = Math.max(this._hitStopT || 0, clamp(+sec || 0, 0, 0.10)); return this._hitStopT; }
  // bone-break swelling hook (bone breaks themselves are not built yet)
  onBoneBreak(part, severity = 0.6, opts = {}) { return this.skinFx ? this.skinFx.onBoneBreak(part, severity, opts) : null; }
  teethSummary() { return this.teeth ? this.teeth.summary() : null; }
  cushionSummary() { return this.cushion ? this.cushion.summary() : null; }
  floorBloodSummary() { return this.floorBlood ? this.floorBlood.summary() : null; }

  // v15: the see-through X-ray view is removed. A saved copy of the old implementation lives in
  // the-cell/xray-legacy/ (xrayMode.js + README). The organ mesh stays loaded and hidden: knife
  // stabs still ray-test it. Both methods stay as stubs so old callers get a clean false.
  setXray() { return false; }
  toggleXray() { return false; }

  // v15 item 2: drive the shared skeleton once per frame so skin, muscles, organs + skeleton and
  // fascia (and the organ hit raycast) all use the same fresh bone matrices, whichever layers
  // are visible.
  syncLayers() {
    if (!this.skeleton) return;
    this.root.updateMatrixWorld(true);
    this.skeleton.update();
    if (this.npcHands) this.npcHands.update();   // v18 school hands follow the hand bones
  }

  layerSummary() {
    const sk = this.skeleton;
    const tri = (m) => (m && m.geometry && m.geometry.index ? m.geometry.index.count / 3 : 0);
    const info = (m, drawn) => (m ? {
      mesh: m.name, tris: tri(m), verts: m.geometry.attributes.position.count, visible: !!m.visible, drawn: !!drawn,
      skinned: !!m.isSkinnedMesh, skeletonShared: m.skeleton === sk,
      bindShared: !!(m.bindMatrix && this.mesh.bindMatrix && m.bindMatrix.equals(this.mesh.bindMatrix)),
      renderOrder: m.renderOrder, colorWrite: m.material ? m.material.colorWrite !== false : false
    } : null);
    return {
      skeletonBones: sk ? sk.bones.length : 0,
      allShareSkeleton: !!(sk && this.skinMesh && this.skinMesh.skeleton === sk && this.fatMesh && this.fatMesh.skeleton === sk && this.organMesh && this.organMesh.skeleton === sk && this.fasciaMesh && this.fasciaMesh.skeleton === sk && this.mesh.skeleton === sk),
      skinSolid: !!this.solidSkin,
      skin: info(this.skinMesh, true),
      fat: info(this.fatMesh, !!(this.fatMesh && this.fatMesh.visible)),
      muscles: info(this.mesh, !!(this.mesh && this.mesh.material && this.mesh.material.colorWrite !== false)),
      organs: info(this.organMesh, !!(this.organMesh && this.organMesh.visible)),
      skeleton: info(this.boneMesh, !!(this.boneMesh && this.boneMesh.visible)),
      fascia: info(this.fasciaMesh, !!(this.fasciaMesh && this.fasciaMesh.visible)),
      clothes: this.clothMesh ? { ...info(this.clothMesh, !!this.clothOn), kids: this._clothKids.length, panels: this._clothPanels.map((q) => ({ name: q.name, tris: q.tris, torn: q.torn, visible: q.mesh.visible })), torn: (this.clothTorn || []).slice() } : null,
      eyes: info(this.eyeMesh, !!(this.eyeMesh && this.eyeMesh.visible && (!this.skinMesh || this.skinMesh.visible))),
      fingersBroken: this.fingersBroken ? this.fingersBroken.map((f) => f.raw) : []
    };
  }

  snapshot() {
    const B = this.rig.body.B;
    return {
      state: this.dead ? 'dead' : this.rig.state,
      dead: !!(this.dead || this.rig.dead),
      rigDead: !!this.rig.dead,
      deathCause: this.deathCause,
      fatal: this.fatal ? { organ: this.fatal.organ, name: this.fatal.name, cause: this.fatal.cause,
                            total: this.fatal.total, remaining: +Math.max(0, this.fatal.remaining).toFixed(2) } : null,
      organsHit: this.organsHit.map((o) => `${o.organName}${o.structure ? ' / ' + o.structure : ''}`),
      blood: +B.blood.toFixed(2),
      phase: this.rig.doll.S.phase,
      pain: +B.pain.toFixed(2),
      conc: +B.conc.toFixed(2),
      wear: +B.wear.toFixed(2),
      faceBlood: +(B.faceBlood || 0).toFixed(2),
      teeth: B.teeth,
      clothing: !!this.clothOn,
      clothTorn: this.clothTorn ? this.clothTorn.slice() : [],
      organPull: this.organPull ? this.organPull.summary() : null,
      fingersBroken: this.fingersBroken ? this.fingersBroken.map((f) => f.raw) : [],
      teethDetail: this.teeth ? this.teeth.summary() : null,
      strength: this.strengthModifier || 1,
      eye: { L: +B.eye.L.toFixed(2), R: +B.eye.R.toFixed(2) },
      fractures: Array.from(this.rig.fractures.keys()),
      sites: B.sites.length,
      internal: +(B.internal || 0).toFixed(4),
      xray: false,                  // v15: X-ray view removed (see xray-legacy/)
      grip: this.trauma ? this.trauma.knifeGrip : 'forward',
      trauma: this.trauma ? { total: this.trauma.state.total, duplicates: this.trauma.stats.duplicates, lastStagger: this.trauma.state.last ? this.trauma.state.last.stagger : 0 } : null,
      coupling: this.coupling ? { mode: this.coupling.mode, weight: +this.coupling.w.toFixed(2), overLimit: this.coupling.overLimit.length } : null,
      clock: { ...this.rig.clock },
      bruises: this.skinFx ? this.skinFx.bruiseList() : [],
      wounds: this.bloodFlow ? this.bloodFlow.summary() : null,
      bleedingMLs: this.bloodFlow ? +this.bloodFlow.rateSum().toFixed(3) : 0,
      externalLossML: this.bloodFlow ? +this.bloodFlow.stats.landedML.toFixed(2) : 0,
      cushion: this.cushion ? this.cushion.summary() : null,
      floorBlood: this.floorBlood ? this.floorBlood.summary() : null,
      behaviour: this.behaviour ? this.behaviour.summary() : null
    };
  }

  // ---------------------------------------------------------------- anatomy helpers
  regionAtHit(hit) {
    if (hit && hit._skinHit) return this._regionAtPoint(hit.point);
    return regionOfIntersection(this.mesh, hit);
  }

  surfaceAtHit(hit) {
    if (!hit || hit.faceIndex == null || hit._skinHit) return null;
    const fi = this._flay && this._flay.triMap ? this._flay.triMap[hit.faceIndex] : hit.faceIndex;
    return this.anatomy ? this.anatomy.surfaceByIdx(fi) : null;
  }

  organAtHit(hit) {
    if (!hit || hit.faceIndex == null) return null;
    const rec = this.anatomy ? this.anatomy.organByIdx(hit.faceIndex) : null;
    if (rec && this.organPull && this.organPull.isRemoved(rec.id)) return null;   // v21: already pulled out
    return rec;
  }

  _ray(origin, dir, far = 10) {
    const o = origin.isVector3 ? origin : Array.isArray(origin) ? new THREE.Vector3(origin[0], origin[1], origin[2]) : new THREE.Vector3(origin.x, origin.y, origin.z);
    const d = dir.isVector3 ? dir.clone() : Array.isArray(dir) ? new THREE.Vector3(dir[0], dir[1], dir[2]) : new THREE.Vector3(dir.x, dir.y, dir.z);
    d.normalize();
    return new THREE.Raycaster(o, d, 0, far);
  }

  // v20 add-on breakable fingers: a hit on a finger part breaks it (knife always; hammer >= 3.2; fist >= 7.2).
  // Breaking a segment also breaks the segments further out on the same finger (base -> middle -> tip).
  _fingerHit(surf, force, weapon = 'fist') {
    const raw = surf && surf.raw;
    if (!raw || raw.indexOf('skin_finger_') !== 0) return null;
    const need = weapon === 'knife' ? 0 : (weapon === 'hammer' ? 3.2 : 7.2);
    if (!(force >= need)) return null;
    if (!this.fingersBroken) this.fingersBroken = [];
    const m = /^skin_finger_([a-z]+)_(\d)_([LR])$/.exec(raw);
    if (!m) return null;
    const finger = m[1], seg = parseInt(m[2], 10), side = m[3];
    const out = [];
    for (let q = seg; q <= 3; q++) {
      const r = 'skin_finger_' + finger + '_' + q + '_' + side;
      if (this.fingersBroken.some((f) => f.raw === r)) continue;
      const rec = { raw: r, finger, segment: q, side, name: (surf.name || 'Finger').replace(/, .*$/, '') };
      this.fingersBroken.push(rec); out.push(r);
    }
    if (!out.length) return null;
    this.hitLog.push({ type: 'finger-break', t: this.rig ? +this.rig.clock.time.toFixed(2) : 0, raw: out.join(',') });
    if (this.onEvent) { try { this.onEvent({ type: 'finger-break', side, finger, segment: seg, broken: out }); } catch (e) { /* ignore */ } }
    const rec = { raw, side, finger, segment: seg, name: surf.name, broken: out };
    if (this.fingersBroken.length > 60) this.fingersBroken.shift();
    return rec;
  }
  fingerState() {
    const all = (this.anatomy && this.anatomy.parts ? this.anatomy.parts : []).filter((q) => q.category === 'finger');
    const broken = this.fingersBroken || [];
    const isBroken = (raw) => broken.some((f) => f.raw === raw);
    return { total: all.length, brokenCount: broken.length, intact: all.filter((q) => !isBroken(q.raw)).length,
      parts: all.map((q) => ({ raw: q.raw, name: q.name, side: q.side, broken: isBroken(q.raw) })), broken: broken.map((f) => f.raw) };
  }
  _surfaceLabel(rec) { return rec ? formatPartLabel(rec) : 'Unknown structure'; }
  _organLabel(rec) { return rec ? formatOrganLabel(rec) : 'Unknown organ'; }

  _record(rec) {
    this.lastRecord = rec;
    const entry = { type: rec.type, t: +this.rig.clock.time.toFixed(2), surface: rec.surfaceLabel,
                    organ: rec.organ ? (rec.organ.organName + ' — ' + this._organLabel(rec.organ)) : null,
                    fatal: rec.fatal ? rec.fatal.cause : null };
    this.hitLog.push(entry);
    if (this.hitLog.length > 60) this.hitLog.shift();
    if (this.onRecord) { try { this.onRecord(rec); } catch (e) { /* UI must not break the game */ } }
    return rec;
  }

  // ---------------------------------------------------------------- organ effects
  _applyOrgan(organRec, rule, { part, dir, point, speed = 0 }) {
    const B = this.rig.body.B;
    if (this.dead) return;
    const internal = (rule.internal || 0) + (rule.bleed || 0) * 0.6;
    B.internal = Math.min(0.14, (B.internal || 0) + internal);
    B.pain = clamp(B.pain + (rule.pain != null ? rule.pain : 0.6), 0, 1);
    // an external knife cut for the gore system (face zones for head, neck for torso)
    try {
      let zone = 'neck';
      if (organRec.bone === 'head') {
        if (rule.blind) zone = organRec.side === 'right' ? 'eyeR' : 'eyeL';
        else zone = 'forehead';
      }
      const depth = clamp((rule.bleed || 0.006) / 0.012, 0.3, 1);
      this.rig.body.cut(part, zone, depth);
    } catch (e) { /* best effort */ }
    if (rule.blind) {
      const side = organRec.side === 'left' ? 'L' : 'R';
      B.eye[side] = 1;
      this.rig.stagger(0.5, { x: 0, y: 0, z: 1 }, { cause: 'eye' });
    }
    if (rule.ko) { try { this.rig.knockdown(rule.ko, { cause: 'organ' }); } catch (e) { /* ignore */ } }
    if (rule.fatal != null) {
      // the most severe wound sets the clock; a second equal wound does not delay it
      if (!this.fatal || rule.fatal < this.fatal.total) {
        this.fatal = { organ: organRec.organ, name: rule.name, structure: this._organLabel(organRec),
                       cause: rule.cause, total: rule.fatal, remaining: rule.fatal };
      }
    }
    this.organsHit.push({ organ: organRec.organ, organName: rule.name, structure: this._organLabel(organRec),
                          raw: organRec.name, side: organRec.side, t: +this.rig.clock.time.toFixed(2) });
    if (this.onEvent) this.onEvent({ type: 'organ', organ: organRec.organ, rule, structure: organRec });
  }

  die(cause, info = {}) {
    if (this.dead) return;
    this.dead = true;
    this.deathCause = cause || 'fatal injury';
    this.deathInfo = info;
    this.fatal = null;
    const B = this.rig.body.B;
    try { this.rig.knockdown(1e6, { cause: 'organ' }); } catch (e) { /* ignore */ }
    try { this.rig.doll.kill(); } catch (e) { /* ignore */ }
    B.dead = true; B.state = 'dead'; B.koT = Infinity; B.downT = Infinity;
    const ev = { cause: this.deathCause, organ: info.organ || null, name: info.name || null,
                 structure: info.structure || null, t: +this.rig.clock.time.toFixed(2) };
    this.hitLog.push({ type: 'death', ...ev });
    if (this.onDeath) { try { this.onDeath(ev); } catch (e) { /* ignore */ } }
    if (this.onEvent) { try { this.onEvent({ type: 'death', ...ev }); } catch (e) { /* ignore */ } }
  }

  _coreDeath(e) {
    // the core already killed the ragdoll (head trauma or blood loss)
    this.dead = true;
    this.deathCause = e.cause || 'fatal injury';
    this.deathInfo = { cause: this.deathCause, core: true };
    this.fatal = null;
    const B = this.rig.body.B;
    B.dead = true; B.state = 'dead';
    const ev = { cause: this.deathCause, organ: null, t: +this.rig.clock.time.toFixed(2) };
    this.hitLog.push({ type: 'death', ...ev });
    if (this.onDeath) { try { this.onDeath(ev); } catch (err) { /* ignore */ } }
    if (this.onEvent) { try { this.onEvent({ type: 'death', ...ev }); } catch (err) { /* ignore */ } }
  }

  // ---------------------------------------------------------------- knife stab
  // Public front door: every strike goes through the CombatResolver (hit detection,
  // dedupe, grip-state modifiers, directional stagger, one trauma event per contact).
  stabRay(origin, dir, opts = {}) { return this.trauma.strike('knife', origin, dir, opts); }
  setKnifeGrip(g) { return this.trauma.setKnifeGrip(g); }
  toggleKnifeGrip() { return this.trauma.toggleKnifeGrip(); }
  traumaSummary() { return this.trauma.summary(); }
  couplingSummary() { return this.coupling ? this.coupling.summary() : null; }

  // Ray from `origin` along `dir`: first body-surface hit, then the blade inside the body
  // (up to bladeLength) is tested against the organ mesh.
  _strike_knife(origin, dir, { reach = 2.0, bladeLength = 0.30, speed = 4.5, impulse = 14, handSide = 'R', grip = 'forward', penetration = null } = {}, ctx = null) {
    /* v20: dead bodies can still be cut */
    const rc = this._ray(origin, dir, reach);
    const hits = this._bodyHits(rc);
    if (!hits.length) return null;
    const hit = hits[0];
    const d = rc.ray.direction;
    const regionId = this.regionAtHit(hit);
    const part = partFromRegion(regionId);
    if (!part) return null;
    const surf = this.surfaceAtHit(hit);

    // organ ray: starts just inside the skin, follows the blade, stops at blade length.
    // Every organ the blade crosses is wounded (e.g. lung first, then heart deeper in).
    const organHits = [];
    if (this.organMesh && bladeLength > 0.01) {
      const start = hit.point.clone().addScaledVector(d, -0.006);
      const orc = new THREE.Raycaster(start, d, 0, Math.max(0.01, bladeLength - 0.006));
      const wasVisible = this.organMesh.visible;
      const ohits = orc.intersectObject(this.organMesh, false);
      if (!wasVisible) this.organMesh.visible = false;
      const seen = new Set();
      for (const oh of ohits) {
        const rec = this.organAtHit(oh);
        if (!rec || seen.has(rec.organ)) continue;
        seen.add(rec.organ);
        organHits.push(rec);
        if (organHits.length >= 5) break;
      }
    }

    // physical stab wound on the combat core
    this.sound.arm({ kind: 'stab', speed, bladeLength, penetration });
    const out = this.rig.applyHit({
      part, point: { x: hit.point.x, y: hit.point.y, z: hit.point.z },
      dir: { x: d.x, y: d.y, z: d.z }, impulse, surface: 'weapon',
      contactVelocity: speed, torque: 0, handSide
    });

    // trauma model: clean slit, hilt bruise on full insertion, bleeding by vessel / organ
    const regionKey = (surf && surf.region) || regionName(regionId);
    const frame = this.skinFx.hitFrame(hit, part, d);
    // v3.1 organ layer: every bone, nerve, lymph node and small gland is a labelled organ too.
    // A deep stab that only crosses those (no fatal / blinding / KO organ) still cuts the great
    // vessels of the neck or the femoral artery, exactly as when the blade missed the organ mesh.
    const majorOrgan = organHits.some((o) => {
      const r = this.anatomy.groups[o.organ];
      return r && (r.fatal != null || r.blind || r.ko);
    });
    const stabZone = (!majorOrgan && regionId === 1 && bladeLength >= 0.04) ? 'neck'
      : (!majorOrgan && bladeLength >= 0.06 && /^thigh/.test(part) ? 'thigh' : null);
    const dmg = classifyKnife({ speed, bladeLength, region: regionKey, surface: surf, restLocal: frame.restLocal,
      organIds: organHits.map((o) => o.organ), zone: stabZone, grip });
    const crit = this._applyDamage(dmg, frame, { part, hit });
    const fingerBreak = this._fingerHit(surf, speed, 'knife');
    const clothTear = this._clothHit(hit.point, speed, 'knife', { dir: d, length: 0.03, part });
    // v24: a stab is a slit along the blade, not a round bite. The deeper it goes, the more layers
    // it cuts (skin 0+, fat 4.5 cm+, muscle 8 cm+). The blade stays embedded as a live seam.
    let flay = null;
    const pen = clamp(penetration != null ? +penetration : Math.max(0.03, bladeLength * 0.85), 0.02, 0.24);
    try {
      flay = this._flayCutLine(hit.point, d, pen, { part, halfWidth: 0.030 + 0.006 * Math.min(2, speed), weapon: 'knife', kind: 'stab' });
      this.knifeEmbedStart({ part, axis: d, tip: hit.point.clone().addScaledVector(d, pen), depth: pen, halfWidth: 0.026 + 0.006 * Math.min(2, speed) });
    } catch (e) { flay = null; }

    let organRule = null, zoneRule = null;
    const organList = [];
    for (const orec of organHits) {
      const orule = this.anatomy.groups[orec.organ];
      organList.push({ rec: orec, rule: orule, label: this._organLabel(orec) });
    }
    // apply the least fatal first so the most severe wound sets the death clock
    const sorted = organList.slice().sort((a, b) => {
      const fa = a.rule.fatal == null ? 1e9 : a.rule.fatal, fb = b.rule.fatal == null ? 1e9 : b.rule.fatal;
      return fa - fb;
    });
    for (const o of sorted) this._applyOrgan(o.rec, o.rule, { part, dir: d, point: hit.point, speed });
    // v21: a blade >= 11 cm deep (or one that touched an organ) opens a wound cavity you can reach into
    let opening = null;
    if (this.organPull) { try { opening = this.organPull.fromStab({ part, point: hit.point, dir: d, bladeLength, organHits, frame }); } catch (e) { opening = null; } }
    // primary organ shown first = the most severe wound in the blade path
    const primary = sorted.length ? sorted[0] : null;
    if (stabZone) {
      // deep stab that cut no major organ: great vessels of the neck / femoral artery
      zoneRule = this.anatomy.zoneRule(stabZone);
      if (zoneRule) this._applyZone(stabZone, zoneRule, { part, zoneName: stabZone });
      organRule = zoneRule || (primary ? primary.rule : null);
    } else if (primary) {
      organRule = primary.rule;
    }
    const others = sorted.slice(1).map((o) => ({ organ: o.rec.organ, organName: o.rec.organName, label: o.label, side: o.rec.side,
      fatal: o.rule.fatal, cause: o.rule.cause, note: o.rule.note, ta2: o.rec.ta2, latin: o.rec.latin }));

    const rec = {
      type: 'stab', weapon: 'knife', t: +this.rig.clock.time.toFixed(3),
      part, region: regionId, regionName: regionName(regionId),
      surface: surf, surfaceLabel: this._surfaceLabel(surf),
      organ: primary ? primary.rec : null, organLabel: primary ? primary.label : null,
      organName: primary ? primary.rec.organName : null, organId: primary ? primary.rec.organ : null,
      organRule: organRule || null, organs: organList.map((o) => ({ organ: o.rec.organ, organName: o.rec.organName, label: o.label,
        side: o.rec.side, fatal: o.rule.fatal, cause: o.rule.cause, note: o.rule.note, ta2: o.rec.ta2, latin: o.rec.latin, latinAll: o.rec.latin })),
      otherOrgans: others, zoneRule: zoneRule || null,
      fatal: this.fatal ? { organ: this.fatal.organ, name: this.fatal.name, cause: this.fatal.cause,
                            total: this.fatal.total, remaining: +this.fatal.remaining.toFixed(2) } : null,
      entry: hit.point.toArray(), dir: d.toArray(), bladeLength, speed, out,
      damage: damageSummary(dmg), fingerBreak, clothTear,
      opening: opening ? { id: opening.id, kind: 'stab', radiusM: +opening.radius.toFixed(3), depthM: +opening.depthM.toFixed(3) } : null,
      trauma: { bruiseId: crit.bruise ? crit.bruise.id : null, eyeBlocked: crit.eyeBlocked, cut: !!crit.cut, woundId: crit.wound ? crit.wound.id : null },
      flay,
      fatalNow: this.dead
    };
    return rec;
  }

  // v18: knife slash. `contact` is the hand / blade contact point, `dir` the swing direction.
  // A swing that crosses the skin at an angle (|dir . n| <= 0.62) draws a long shallow
  // incised cut aligned with the swing direction. Returns null when nothing is touched or the
  // blow is head-on, so the caller falls back to the normal thrust stab.
  slashRay(contact, dir, { reach = 0.46, speed = 5, handSide = 'R', grip = 'forward' } = {}) {
    /* v20: dead bodies can still be cut */
    const vec = (v) => (v && v.isVector3) ? v.clone() : Array.isArray(v) ? new THREE.Vector3(v[0], v[1], v[2]) : new THREE.Vector3(v.x, v.y, v.z);
    const dv = vec(dir);
    if (dv.lengthSq() < 1e-10) return null;
    dv.normalize();
    const c = vec(contact);
    // 1) the swing line: from 24 cm behind the contact point along the swing (a cut that
    //    runs THROUGH the body edge). 2) a swing that passes beside him (hand 5-15 cm off
    //    the skin, moving parallel to it): probe from the contact point to the nearest bone
    //    to find the skin under the blade.
    let hit = null;
    {
      const rc = new THREE.Raycaster(c.clone().addScaledVector(dv, -0.24), dv, 0, reach);
      const hs = this._bodyHits(rc);
      if (hs.length) hit = hs[0];
    }
    if (!hit) {
      let best = null, bd = 1e9;
      for (const id of ['chest', 'pelvis', 'head', 'uarmL', 'uarmR', 'farmL', 'farmR', 'thighL', 'thighR', 'shinL', 'shinR']) {
        const b = this.binding && this.binding.bones && this.binding.bones[id];
        if (!b) continue;
        const p = b.getWorldPosition(new THREE.Vector3());
        const d = p.distanceTo(c);
        if (d < bd) { bd = d; best = p; }
      }
      if (best && bd < 0.75 && bd > 1e-4) {
        const pb = best.clone().sub(c).divideScalar(bd);
        const rc = new THREE.Raycaster(c, pb, 0, bd + 0.16);
        const hs = this._bodyHits(rc);
        if (hs.length) hit = hs[0];
      }
    }
    if (!hit) return null;
    const regionId = this.regionAtHit(hit);
    const part = partFromRegion(regionId);
    if (!part) return null;
    const surf = this.surfaceAtHit(hit);
    const frame = this.skinFx.hitFrame(hit, part, dv);
    // head-on blow: this is a thrust, let the stab path handle it
    if (Math.abs(dv.dot(frame.normalWorld)) > 0.62) return null;
    if (!frame.dirRest) return null;
    // cut direction = swing direction projected on the skin surface, in bone rest space
    const cutRest = frame.dirRest.clone().addScaledVector(frame.restNormal, -frame.dirRest.dot(frame.restNormal));
    if (cutRest.lengthSq() < 1e-6) return null;
    cutRest.normalize();
    const cutAngle = this.skinFx.restDirToUvAngle(cutRest, frame.Tu, frame.Tv);
    const cutLengthM = Math.min(0.32, Math.max(0.05, 0.08 + 0.045 * speed));
    // light shove from the flat of the blade
    this.sound.arm({ kind: 'slash', speed, cutLengthM });
    const out = this.rig.applyHit({
      part, point: { x: hit.point.x, y: hit.point.y, z: hit.point.z },
      dir: { x: dv.x, y: dv.y, z: dv.z }, impulse: 5 + 0.9 * speed, surface: 'weapon',
      contactVelocity: speed, torque: 0, handSide
    });
    const regionKey = (surf && surf.region) || regionName(regionId);
    const zone = regionId === 1 ? 'neck' : (/^thigh/.test(part) ? 'thigh' : null);
    const dmg = classifySlash({ speed, cutLengthM, region: regionKey, surface: surf, restLocal: frame.restLocal, zone, grip });
    const crit = this._applyDamage(dmg, frame, { part, hit, kind: 'cut', cutAngle });
    // v21: a knife line across the head / chest / belly opens a gaping wound cavity
    let opening = null;
    if (this.organPull) { try { opening = this.organPull.fromSlash({ part, point: hit.point, cutLengthM, frame }); } catch (e) { opening = null; } }
    const fingerBreak = this._fingerHit(surf, speed, 'knife');
    const clothTear = this._clothHit(hit.point, speed, 'knife', { dir: dv, length: cutLengthM, part });
    // v24: a slash cuts a seam along the swing. Auto: the outermost layer that still has material
    // along the line is cut (skin, then fat, then muscle on repeated passes over the same line).
    let flay = null;
    try {
      const a = hit.point.clone().addScaledVector(dv, -cutLengthM * 0.5), b = hit.point.clone().addScaledVector(dv, cutLengthM * 0.5);
      flay = this._flayCutSegment(a, b, { part, halfWidth: 0.024 + 0.050 * cutLengthM, auto: true, weapon: 'knife', kind: 'slash' });
    } catch (e) { flay = null; }
    // v21: the blade flings blood along the swing; an upward slash throws it up to the ceiling
    let sprayN = 0;
    try {
      if (this.bloodFlow && this.bloodFlow.spray) {
        const arterial = !!(crit.wound && /arterial|cardiac/.test(crit.wound.bleedKind || '')) || !!(dmg && dmg.cut && dmg.cut.deep);
        const upK = Math.max(0, dv.y);
        sprayN = this.bloodFlow.spray(hit.point, dv, { count: arterial ? 9 : 7, speed: 5.0 + 3.2 * upK, spread: 0.34, volML: arterial ? 0.045 : 0.032,
          tone: arterial ? 'arterial' : 'venous', up: 0.28 + 0.75 * upK, grace: 0.015 });
      }
    } catch (e) { sprayN = 0; }
    const rec = {
      type: 'slash', weapon: 'knife', t: +this.rig.clock.time.toFixed(3),
      part, region: regionId, regionName: regionName(regionId),
      surface: surf, surfaceLabel: this._surfaceLabel(surf),
      organ: null, organLabel: null, organName: null, organId: null, organRule: null, organs: [], otherOrgans: [], zoneRule: null,
      fatal: this.fatal ? { organ: this.fatal.organ, name: this.fatal.name, cause: this.fatal.cause,
                            total: this.fatal.total, remaining: +this.fatal.remaining.toFixed(2) } : null,
      entry: hit.point.toArray(), dir: dv.toArray(), cutDir: cutRest.toArray(), cutLengthM: +cutLengthM.toFixed(3), speed, out,
      damage: damageSummary(dmg), fingerBreak, clothTear, flay,
      opening: opening ? { id: opening.id, kind: 'slash', radiusM: +opening.radius.toFixed(3), torn: opening.torn } : null,
      sprayN,
      trauma: { bruiseId: crit.bruise ? crit.bruise.id : null, eyeBlocked: crit.eyeBlocked, cut: !!crit.cut, woundId: crit.wound ? crit.wound.id : null },
      fatalNow: this.dead
    };
    this.hitLog.push(rec);
    if (this.hitLog.length > 400) this.hitLog.shift();
    if (this.onEvent) { try { this.onEvent({ type: 'slash', rec }); } catch (err) { /* ignore */ } }
    return rec;
  }

  // Applies the trauma model to the skin + blood flow: bruise (eye rule enforced in SkinFx),
  // cut / laceration on the blood layer, and a bleeding wound for BloodFlow.
  _applyDamage(dmg, frame, { part, hit, kind = null, cutAngle = null } = {}) {
    const out = { bruise: null, cut: null, wound: null, eyeBlocked: false };
    if (!dmg) return out;
    // face: every blunt blow builds swelling (eyes included, which never bruise); colour comes later
    if (dmg.weapon !== 'knife' && frame && frame.restLocal) {
      const r = frame.restLocal;
      const inten = dmg.bruise ? dmg.bruise.intensity : Math.min(1.2, (dmg.absorbedJ || 0) / 40);
      this._lastFaceRest = [r.x, r.y, r.z];
      out.face = this.skinFx.faceHit([r.x, r.y, r.z], { intensity: inten, weapon: dmg.weapon, dirRest: frame.dirRest || null });
    }
    if (dmg.bruise) {
      const b = this.skinFx.addBruise({
        restLocal: frame.restLocal, uv: frame.uv, mPerUv: frame.mPerUv, surface: { name: dmg.surfaceName, category: dmg.eyeSpared ? 'eye' : '' },
        radiusM: dmg.bruise.radiusM, aspect: dmg.bruise.aspect, intensity: dmg.bruise.intensity,
        swellingM: dmg.bruise.swellingM, depressionM: dmg.bruise.depressionM, shape: dmg.bruise.shape,
        deep: dmg.bruise.deep, delayH: dmg.bruise.delayH, weapon: dmg.weapon, site: dmg.site, part: dmg.surfaceName || '',
        angle: (Math.random() - 0.5) * 1.0, faceDone: !!out.face
      });
      if (b) out.bruise = b; else out.eyeBlocked = true;
    } else if (dmg.eyeSpared) out.eyeBlocked = true;
    if (dmg.laceration) {
      out.cut = this.skinFx.addCut({
        uv: frame.uv, mPerUv: frame.mPerUv, lengthM: dmg.laceration.lengthM, widthM: dmg.laceration.widthM,
        shape: dmg.laceration.shape, angle: cutAngle != null ? cutAngle : (Math.random() - 0.5) * 1.4 + (dmg.weapon === 'knife' ? 0 : (Math.random() - 0.5) * 0.6)
      });
    }
    if (dmg.bleeding && hit && hit.point) {
      out.wound = this.bloodFlow.addWound({
        kind: kind || (dmg.weapon === 'knife' ? (frame.dirWorld && Math.hypot(frame.dirWorld.x, frame.dirWorld.y, frame.dirWorld.z) < 0.5 ? 'cut' : 'stab') : 'laceration'),
        part, restLocal: frame.restLocal, uv: frame.uv, mPerUv: frame.mPerUv,
        entryWorld: hit.point, outwardWorld: frame.normalWorld, weaponDirWorld: frame.dirWorld,
        bleeding: dmg.bleeding, surfaceName: dmg.surfaceName || ''
      });
    }
    return out;
  }

  _applyZone(zone, rule, { part }) {
    const B = this.rig.body.B;
    if (this.dead) return;
    B.internal = Math.min(0.14, (B.internal || 0) + (rule.internal || 0) + (rule.bleed || 0) * 0.6);
    B.pain = clamp(B.pain + (rule.pain || 0.5), 0, 1);
    try { this.rig.body.cut(part, zone, 1.0); } catch (e) { /* ignore */ }
    if (rule.fatal != null && (!this.fatal || rule.fatal < this.fatal.total)) {
      this.fatal = { organ: zone, name: rule.name, structure: rule.name, cause: rule.cause, total: rule.fatal, remaining: rule.fatal };
    }
    this.organsHit.push({ organ: zone, organName: rule.name, structure: rule.name, zone: true, t: +this.rig.clock.time.toFixed(2) });
    if (this.onEvent) this.onEvent({ type: 'organ', organ: zone, rule, structure: null });
  }

  // v24 hit test for the drawn blade / hammer head: one ray from a to b, extended by r at both
  // ends (a sphere of radius r swept along the line). Returns { point, skin } or null.
  bladeSweep(a, b, r = 0.012) {
    const ax = a.x, ay = a.y, az = a.z;
    let dx = b.x - ax, dy = b.y - ay, dz = b.z - az;
    const len = Math.hypot(dx, dy, dz);
    if (len < 1e-6) return null;
    dx /= len; dy /= len; dz /= len;
    const rc = new THREE.Raycaster(new THREE.Vector3(ax - dx * r, ay - dy * r, az - dz * r), new THREE.Vector3(dx, dy, dz), 0, len + 2 * r);
    const hits = this._bodyHits(rc);
    if (!hits.length) return null;
    return { point: hits[0].point.clone(), distance: hits[0].distance, skin: !!hits[0]._skinHit, hit: hits[0] };
  }
  // ---------------------------------------------------------------- hammer blow
  // Ray from `origin` along `dir`; first body-surface hit takes a held-weapon blunt impact.
  hammerRay(origin, dir, opts = {}) { return this.trauma.strike('hammer', origin, dir, opts); }
  _strike_hammer(origin, dir, { reach = 2.0, speed = 6.5, handSide = 'L', handOrigin = null } = {}, ctx = null) {
    /* v20: dead bodies can still be cut */
    const rc = this._ray(origin, dir, reach);
    const hits = this._bodyHits(rc);
    if (!hits.length) return null;
    const hit = hits[0];
    const d = rc.ray.direction;
    const regionId = this.regionAtHit(hit);
    const part = partFromRegion(regionId);
    if (!part) return null;
    const surf = this.surfaceAtHit(hit);
    const hp = handOrigin || { x: hit.point.x - d.x * 0.19, y: hit.point.y - d.y * 0.19, z: hit.point.z - d.z * 0.19 };
    const weapon = { mass: 1.1, hardness: 2.8, maxImpulse: 160 };
    this.sound.arm({ kind: 'hammer', speed });
    const out = this.rig.applyHandHit({
      handPose: { p: { x: hp.x, y: hp.y, z: hp.z }, q: { x: 0, y: 0, z: 0, w: 1 } },
      handVel: { x: d.x * speed, y: d.y * speed, z: d.z * speed },
      handOmega: { x: 0, y: 0, z: 0 },
      handSide, part, point: { x: hit.point.x, y: hit.point.y, z: hit.point.z },
      surface: 'weapon', weapon, closed: true
    });
    // v21: bones shatter under hammer blows. The rig's own thresholds (arm 7 m/s, leg 9.5 m/s)
    // were out of reach for a tracked swing (speed capped at 9) and had no skull or ribs, so a
    // heavy hammer blow breaks the bone of the part it lands on: arm joints from 5 m/s, leg
    // joints from 6.5 m/s, skull from 6.5 m/s and ribs from 7.5 m/s.
    if (out && !out.fracture) {
      const JT = { uarmL: 'shL', uarmR: 'shR', farmL: 'elL', farmR: 'elR', handL: 'wrL', handR: 'wrR', thighL: 'hipL', thighR: 'hipR', shinL: 'knL', shinR: 'knR', footL: 'anL', footR: 'anR' };
      let joint = JT[part] || null, th = 5.0;
      if (!joint && part === 'head' && speed >= 6.5) { joint = 'skull'; th = 6.5; }
      else if (!joint && part === 'chest' && speed >= 7.5) { joint = 'ribs'; th = 7.5; }
      if (!joint && /^(thigh|shin|foot)/.test(part) && speed >= 6.5) { joint = part === 'thighL' ? 'hipL' : part === 'thighR' ? 'hipR' : part === 'shinL' ? 'knL' : 'knR'; th = 6.5; }
      if (joint && speed >= th) {
        try {
          const fr = this.rig.fractureJoint(joint, { dir: { x: d.x, y: d.y, z: d.z }, sev: Math.min(1, 0.5 + (speed - th) * 0.15), impulse: 90, velocity: speed });
          if (fr) out.fracture = fr;
        } catch (e) { /* fracture is best effort */ }
      }
    }
    const regionKey = (surf && surf.region) || regionName(regionId);
    const frame = this.skinFx.hitFrame(hit, part, d);
    const dmg = classifyHammer({ speed, region: regionKey, surface: surf, restLocal: frame.restLocal, fracture: !!(out && out.fracture) });
    const crit = this._applyDamage(dmg, frame, { part, hit });
    const fingerBreak = this._fingerHit(surf, speed, 'hammer');
    const clothTear = this._clothHit(hit.point, speed, 'hammer', { part, dir: d });
    // v23 flaying: a hammer blow tears a wider hole through the outer layer (skin -> fat -> muscle)
    let flay = null;
    try { flay = this._flayAt(hit.point, 0.055 + 0.004 * speed, { weapon: 'hammer', kind: 'blow' }); } catch (e) { flay = null; }
    // v21: a hammer blow throws blood spatter off the skin (along the blow and outward + up)
    let sprayN = 0;
    try {
      if (this.bloodFlow && this.bloodFlow.spray) {
        const fw = frame.normalWorld || d;
        const sd = { x: d.x * 0.55 + fw.x * 0.6, y: d.y * 0.55 + fw.y * 0.6 + 0.42, z: d.z * 0.55 + fw.z * 0.6 };
        sprayN = this.bloodFlow.spray(hit.point, sd, { count: 5, speed: 3.6 + Math.min(2.2, speed * 0.25), spread: 0.5, volML: 0.026, tone: 'venous', up: 0.3 });
      }
    } catch (e) { sprayN = 0; }
    const teethHit = this.teeth ? this.teeth.impact('hammer', { restLocal: frame.restLocal, speed, dir: d, point: hit.point }) : null;
    const rec = {
      type: 'hammer', weapon: 'hammer', t: +this.rig.clock.time.toFixed(3),
      part, region: regionId, regionName: regionName(regionId),
      surface: surf, surfaceLabel: this._surfaceLabel(surf),
      organ: null, organLabel: null, organName: null, organId: null, organRule: null, zoneRule: null,
      fatal: this.fatal ? { ...this.fatal } : null,
      entry: hit.point.toArray(), dir: d.toArray(), speed, out,
      damage: damageSummary(dmg),
      trauma: { bruiseId: crit.bruise ? crit.bruise.id : null, eyeBlocked: crit.eyeBlocked, cut: !!crit.cut, woundId: crit.wound ? crit.wound.id : null },
      teeth: teethHit, fingerBreak, clothTear, sprayN, flay,
      ko: !!(out && out.ko), fracture: out && out.fracture ? out.fracture.joint : null,
      fatalNow: this.dead
    };
    return rec;
  }

  // ---------------------------------------------------------------- punch (close fist, no weapon)
  _handPose(point, dir) {
    const d = dir.clone().normalize();
    const p = point.clone().addScaledVector(d, -0.055);
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d);
    return { handPose: { p: { x: p.x, y: p.y, z: p.z }, q: { x: q.x, y: q.y, z: q.z, w: q.w } }, dir: d };
  }

  _punch(hit, { dir = null, speed = 7.0, side = null, gloved = false, quiet = true } = {}) {
    if (!hit || !hit.point) return null;
    const regionId = this.regionAtHit(hit);
    const part = partFromRegion(regionId);
    if (!part) return null;
    const point = hit.point.clone();
    const d = (dir ? (dir.isVector3 ? dir.clone() : new THREE.Vector3(dir.x, dir.y, dir.z)) : new THREE.Vector3(0, 0, -1)).normalize();
    const handSide = side || (this.sideToggle = this.sideToggle === 'R' ? 'L' : 'R');
    const { handPose } = this._handPose(point, d);
    const v = speed;
    const strength = clamp(this.strengthModifier || 1, 0.25, 5);
    this.sound.arm({ kind: 'punch', speed: v * strength, gloved });
    const out = this.rig.applyHandHit({
      handPose, handVel: { x: d.x * v, y: d.y * v, z: d.z * v }, handOmega: { x: 0, y: 0, z: 0 },
      handSide, part, point: { x: point.x, y: point.y, z: point.z }, gloved, scale: strength
    });
    if (!out) return null;
    out.region = regionId;
    out.regionName = regionName(regionId);
    const surf = this.surfaceAtHit(hit);
    const regionKey = (surf && surf.region) || regionName(regionId);
    const frame = this.skinFx.hitFrame(hit, part, d);
    const dmg = classifyFist({ speed: v * strength, region: regionKey, surface: surf, restLocal: frame.restLocal });
    const crit = this._applyDamage(dmg, frame, { part, hit });
    const fingerBreak = this._fingerHit(surf, v * strength, 'fist');
    const clothTear = this._clothHit(point, v * strength, 'fist');
    const teethHit = this.teeth ? this.teeth.impact('fist', { restLocal: frame.restLocal, speed: v, dir: d, point, strength }) : null;
    const rec = { type: 'punch', weapon: 'fist', t: +this.rig.clock.time.toFixed(3), part, region: regionId,
      regionName: regionName(regionId), surface: surf, surfaceLabel: this._surfaceLabel(surf),
      organ: null, organLabel: null, organName: null, organId: null, organRule: null, zoneRule: null,
      fatal: this.fatal ? { ...this.fatal } : null, entry: point.toArray(), dir: d.toArray(), speed: v, out,
      damage: damageSummary(dmg),
      trauma: { bruiseId: crit.bruise ? crit.bruise.id : null, eyeBlocked: crit.eyeBlocked, cut: !!crit.cut, woundId: crit.wound ? crit.wound.id : null },
      teeth: teethHit, fingerBreak, clothTear,
      ko: !!out.ko, fracture: out.fracture ? out.fracture.joint : null, fatalNow: this.dead };
    if (!quiet) this._record(rec);
    return rec;
  }

  punchAtHit(hit, opts = {}) { const rec = this._punch(hit, opts); return rec ? rec.out : null; }

  // bare-fist punch along a ray (VR fist mode / desktop middle-click)
  punchRay(origin, dir, opts = {}) { return this.trauma.strike('fist', origin, dir, opts); }
  _strike_fist(origin, dir, { reach = 1.3, speed = 7.0, handSide = 'R' } = {}, ctx = null) {
    /* v20: dead bodies can still be cut */
    const rc = this._ray(origin, dir, reach);
    const hits = rc.intersectObject(this.mesh, false);
    if (!hits.length) return null;
    return this._punch(hits[0], { dir: rc.ray.direction, speed, side: handSide, quiet: true });
  }

  // Direct impulse hit on the physics body centre (no mesh raycast).
  hitPart(part, { dir = { x: 0, y: 0, z: -1 }, impulse = 45, surface = 'knuckle', contactVelocity = null } = {}) {
    const b = this.rig.doll.bodies.get(part);
    if (!b) return null;
    const p = b.rb.translation();
    return this.rig.applyHit({ part, point: { x: p.x, y: p.y, z: p.z }, dir, impulse, surface, contactVelocity });
  }

  // ---------------------------------------------------------------- organ helpers for tools / tests
  // Skinning transform of a rigid organ vertex: world = bone.matrixWorld * boneInverse * p.
  // (The combat-core bones are written in world space; the GLB root stays at identity.)
  _organPointWorld(v, organMesh, boneId) {
    const bone = this.binding.bones[boneId];
    const sk = organMesh && organMesh.skeleton;
    if (!bone || !sk) return v;
    this.root.updateMatrixWorld(true);
    let i = sk.bones.indexOf(bone);
    if (i < 0) i = sk.bones.findIndex((b) => b.name === bone.name);
    if (i < 0) return v;
    return v.applyMatrix4(sk.boneInverses[i]).applyMatrix4(bone.matrixWorld);
  }

  // World-space centre of an organ structure in the current pose (rest pose is exact;
  // after a knock-down the organ proxy follows its bone).
  organWorldCenter(organQuery, structureQuery = null) {
    const res = this.anatomy ? this.anatomy.resolveOrgan(organQuery, structureQuery) : null;
    if (!res || !res.parts.length) return null;
    const o = res.parts[0];
    const v = new THREE.Vector3(o.centroid[0], o.centroid[1], o.centroid[2]);
    return this._organPointWorld(v, this.organMesh, o.bone);
  }

  // World-space centre of an organ group (for tests: cast from in front of it).
  organGroupCenter(organQuery, structureQuery = null) {
    const res = this.anatomy ? this.anatomy.resolveOrgan(organQuery, structureQuery) : null;
    if (!res || !res.parts.length) return null;
    const c = new THREE.Vector3();
    for (const o of res.parts) c.add(new THREE.Vector3(o.centroid[0], o.centroid[1], o.centroid[2]));
    c.multiplyScalar(1 / res.parts.length);
    return this._organPointWorld(c, this.organMesh, res.parts[0].bone);
  }

  weaponWorldPose(side = 'R') {
    return this.binding.getSocket(side === 'R' ? 'weaponR' : 'weaponL');
  }
}
