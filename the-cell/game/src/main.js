// THE CELL — Quest 3S VR anatomy combat test.
// Padded cell + Z-Anatomy NPC (skinned 15-bone body + inner organ mesh) + FreeBuff Combat
// Core + two weapons (knife / hammer) + a labelled readout of every strike.
//
// VR : WebXR immersive-vr, local-floor. Hands start as bare fists; hold squeeze near a floor
//      weapon = pick it up (let go = drop). Trigger = aimed strike, real swings also hit,
//      left stick = move, right stick = smooth turn, left Y = reset (NPC + weapons).
// Desktop test: mouse orbit, LMB = stab / pick up, RMB / Shift+LMB = hammer, R = reset.
// v15: the X-ray see-through view is removed; an archive copy lives in xray-legacy/.
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import RAPIER from '@dimforge/rapier3d-compat';
import * as core from '../vendor/freebuff-combat-core/index.js';
import { NpcActor, NPC_STATURE } from './npcActor.js';
import { REGION_INFO } from './bodyMap.js';
import { loadAnatomy, formatPartLabel, formatOrganLabel, formatCode } from './anatomy.js';
import { HandTrauma, HAND_JOINTS, HAND_ATLAS_SIZE, HAND_MASK_SIZE, HAND_TRI_BUDGET, HAND_TELEMETRY_HZ } from './handModel.js';
import { PlayerHand } from './playerHands.js';
import { HeightCalibration, CAL_PASS_S } from './heightCalibration.js';
import { GameSettings } from './settings.js';
import { CELL_WALLS, CELL_ROOM, PLAYER_RADIUS, cellSummary, createCushionColliders, movePlayerXZ, resolveCircle } from './cellCollision.js';
import { CellFloorBlood } from './floorBlood.js';
import { HandCombat } from './handCombat.js';
import { NpcGaze } from './npcGaze.js';
import { NpcFace } from './npcFace.js';
import { createSchoolHands } from './npcHands.js';
import { buildKnife, buildWeaponEnv, dressHammer, weaponGripPose, weaponFloorQuat, weaponPoints, PALM, KNIFE_BLADE, HAMMER_HEAD } from './weaponModels.js';

const FLOOR_Y = 0;
const floorY = () => FLOOR_Y;
const PLAYER_SPAWN = new THREE.Vector3(0, 0, 1.24);
const PARAMS = new URLSearchParams(location.search);
// Skin modes: 'skin' (default) = repaired one-piece NPC_Skin; 'old' = old textured ecorche body (?skin=old).
// Outer skin: the repaired one-piece NPC_Skin (npc_skin_solid.glb) is the DEFAULT look.
// ?skin=old brings back the old textured body for comparison only.
const SKIN_MODE = PARAMS.get('skin') === 'old' ? 'old' : 'skin';
const V3_SKIN = false;                       // rejected v3.1 region skin (holes/spikes): never used
const SOLID_SKIN = SKIN_MODE !== 'old';

// ------------------------------------------------------------------ renderer / scene
const canvas = document.getElementById('view');
const isMobileXR = /OculusBrowser|Quest|Android|iPhone|iPad/i.test(navigator.userAgent);
const renderer = new THREE.WebGLRenderer({ canvas, antialias: !isMobileXR, powerPreference: 'high-performance', alpha: false });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, isMobileXR ? 1.25 : 2));
renderer.setSize(window.innerWidth, window.innerHeight, false);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.xr.enabled = true;
renderer.xr.setReferenceSpaceType('local-floor');
renderer.xr.setFramebufferScaleFactor(1.0);
if (renderer.xr.setFoveation) renderer.xr.setFoveation(1.0);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x06070a);

const camera = new THREE.PerspectiveCamera(64, window.innerWidth / window.innerHeight, 0.03, 30);

// lights: 1 hemisphere + 2 directional + 1 small point light at the cell bulb. No shadows.
// v21: brighter floor bounce from the hemisphere (ground 0x9aa39c, 1.25) so the ceiling reads as
// evenly lit padding instead of black pads around a hot spot.
scene.add(new THREE.HemisphereLight(0xbccbe4, 0x9aa39c, 1.25));
const keyLight = new THREE.DirectionalLight(0xfff1e0, 2.3);
keyLight.position.set(0.8, 2.8, 2.2);
scene.add(keyLight);
const rimLight = new THREE.DirectionalLight(0x8fb4ff, 1.1);
rimLight.position.set(-0.8, 2.4, -1.8);
scene.add(rimLight);
const bulbLight = new THREE.PointLight(0xffd9a8, 1.3, 7.5, 2.0);
bulbLight.position.set(0.0, 2.64, 0.25);
scene.add(bulbLight);

// ------------------------------------------------------------------ DOM
const hudEl = document.getElementById('hud');
const helpEl = document.getElementById('help');
const statusEl = document.getElementById('status');
const overlayEl = document.getElementById('overlay');
const btnVR = document.getElementById('btn-vr');
const btnDesktop = document.getElementById('btn-desktop');
const ovStatus = document.getElementById('ovstatus');
const loadingEl = document.getElementById('loading');
const calibEl = document.getElementById('calib');
const calibBody = document.getElementById('calib-body');
const btnCalibDone = document.getElementById('btn-calib-done');
const menuBtn = document.getElementById('btn-menu');
const settingsEl = document.getElementById('settings');
const btnToggleHandDamage = document.getElementById('toggle-hand-damage');
const btnToggleClothing = document.getElementById('toggle-clothing');
const btnSettingsClose = document.getElementById('btn-settings-close');

let orbit = { yaw: 0.10, pitch: 0.10, radius: 2.50, target: new THREE.Vector3(0, 0.98, 0) };
function applyCamera() {
  const cp = Math.cos(orbit.pitch), sp = Math.sin(orbit.pitch);
  camera.position.set(
    orbit.target.x + orbit.radius * cp * Math.sin(orbit.yaw),
    orbit.target.y + orbit.radius * sp,
    orbit.target.z + orbit.radius * cp * Math.cos(orbit.yaw)
  );
  camera.lookAt(orbit.target);
  camera.updateMatrixWorld();
}

// ------------------------------------------------------------------ state
let world = null;
let anatomy = null;
let actor = null;
let gaze = null;                                  // v16 tracking eyes (iris discs on the Head bone)
let face = null;                                  // v21 pain / terror face overlay (brows + screaming mouth)
let npcHands = null;                              // v18 school hands on the NPC hand bones
let schoolHandGltf = null;                        // v18 school hand.glb (wobble campus)
const v16 = { sweat: 0, near: false, prevW: { L: 'fist', R: 'fist' } };   // v16 sweat + weapon pick-up watch
let started = false;
let xrActive = false;
let desktopActive = false;
let npcGltf = null;
let knifeModel = null, hammerModel = null;
let cellRoot = null;
let cellFloorBlood = null;
let cushionColliders = [];
let vxSupported = false;
let autoStarted = false;
let fps = 0;
let sideToggle = 'R';
let handCombat = null;
// tracked hand sample for HandCombat: knuckle / palm centre in world space + grip orientation
const handRig = {
  L: { pos: new THREE.Vector3(), quat: new THREE.Quaternion(), active: false, weapon: 'fist', synth: null },
  R: { pos: new THREE.Vector3(), quat: new THREE.Quaternion(), active: false, weapon: 'fist', synth: null }
};
const audioRef = { ctx: null };
// Height Calibration & Scale Normalization: one pass at startup, or while paused (key C).
const calibration = new HeightCalibration();
const settings = new GameSettings();
const menuState = { open: false, hover: null, pointer: null, _lastPx: null, _lastPy: null };
let paused = false;          // true while the pause-calibration pass runs (actor is frozen)
let calibPaused = false;     // the active pass was opened by the pause calibration
const _cv = new THREE.Vector3(), _cl = new THREE.Vector3(), _cr = new THREE.Vector3();

// analytic raycast for blood: the padded cell planes (floor, ceiling, 4 cushions, recessed
// door). O(1) per ray, so every blood drop can test the walls each frame without a
// triangle raycast against the 8k-triangle room. Returns { point, normal, distance }.
function cellRaycast(o, d, maxDist) {
  const R = CELL_ROOM, D = R.door, CEIL = 2.92, DOOR_H = 1.97;
  const ox = o.x, oy = o.y, oz = o.z;
  let best = null;
  const add = (t, nx, ny, nz, x, y, z) => {
    if (!(t >= 0 && t <= maxDist)) return;
    if (best && t >= best.t) return;
    best = { t, point: { x, y, z }, normal: { x: nx, y: ny, z: nz }, distance: t };
  };
  // floor
  if (d.y < -1e-6) {
    const t = (FLOOR_Y - oy) / d.y, x = ox + d.x * t, z = oz + d.z * t;
    if (x >= R.xMin && x <= R.xMax && z >= R.zMin && z <= D.zFace) add(t, 0, 1, 0, x, FLOOR_Y, z);
  } else if (d.y > 1e-6) {
    // ceiling
    const t = (CEIL - oy) / d.y, x = ox + d.x * t, z = oz + d.z * t;
    if (x >= R.xMin && x <= R.xMax && z >= R.zMin && z <= D.zFace) add(t, 0, -1, 0, x, CEIL, z);
    // recess lintel (underside of the wall above the door opening) + recess ceiling
    const tl = (DOOR_H - oy) / d.y, lx = ox + d.x * tl, lz = oz + d.z * tl;
    if (lx > D.xMin && lx < D.xMax && lz > R.zMax && lz <= D.zFace) add(tl, 0, -1, 0, lx, DOOR_H, lz);
  }
  // side walls (inside the room and the door recess)
  if (d.x > 1e-6) {
    let t = (R.xMax - ox) / d.x, y = oy + d.y * t, z = oz + d.z * t;
    if (y >= 0 && y <= CEIL && z >= R.zMin && z <= D.zFace) add(t, -1, 0, 0, R.xMax, y, z);
    t = (D.xMax - ox) / d.x; y = oy + d.y * t; z = oz + d.z * t;
    if (z > R.zMax && z <= D.zFace && y >= 0 && y <= DOOR_H) add(t, -1, 0, 0, D.xMax, y, z);
  } else if (d.x < -1e-6) {
    let t = (R.xMin - ox) / d.x, y = oy + d.y * t, z = oz + d.z * t;
    if (y >= 0 && y <= CEIL && z >= R.zMin && z <= D.zFace) add(t, 1, 0, 0, R.xMin, y, z);
    t = (D.xMin - ox) / d.x; y = oy + d.y * t; z = oz + d.z * t;
    if (z > R.zMax && z <= D.zFace && y >= 0 && y <= DOOR_H) add(t, 1, 0, 0, D.xMin, y, z);
  }
  // back wall
  if (d.z < -1e-6) {
    const t = (R.zMin - oz) / d.z, x = ox + d.x * t, y = oy + d.y * t;
    if (x >= R.xMin && x <= R.xMax && y >= 0 && y <= CEIL) add(t, 0, 0, 1, x, y, R.zMin);
  } else if (d.z > 1e-6) {
    // recessed door face
    const td = (D.zFace - oz) / d.z, dxp = ox + d.x * td, dyp = oy + d.y * td;
    if (dxp >= D.xMin && dxp <= D.xMax && dyp >= 0 && dyp <= DOOR_H) add(td, 0, 0, -1, dxp, dyp, D.zFace);
    // front wall around the doorway
    const tw = (R.zMax - oz) / d.z, wxp = ox + d.x * tw, wyp = oy + d.y * tw;
    if (wxp >= R.xMin && wxp <= R.xMax && wyp >= 0 && wyp <= CEIL && !(wxp > D.xMin && wxp < D.xMax && wyp < DOOR_H)) add(tw, 0, 0, -1, wxp, wyp, R.zMax);
  }
  return best ? { point: best.point, normal: best.normal, distance: best.distance } : null;
}

// ------------------------------------------------------------------ XR rig
const player = new THREE.Group();
scene.add(player);
// v18b: THE PLAYER's hands are the wobble campus school hand.glb (src/playerHands.js: same
// rigHand / CURL / applyCurlTo as the school player hands). They are built in boot() when the
// GLB is loaded, then bound into each controller grip (bindHandToSlot). HandTrauma keeps
// the same telemetry / trauma paint API.
const hands = { R: null, L: null };
const handTrauma = new HandTrauma(hands, { bioHours: () => (actor && actor.skinFx ? actor.skinFx.bioTime / 3600 : 0) });
handTrauma.setEnabled(settings.get('handDamage'));
handTrauma.setStrength(settings.get('strengthModifier'));
settings.on((key, value) => {
  if (key === 'handDamage') handTrauma.setEnabled(value);
  if (key === 'clothing' && actor && actor.setClothing) actor.setClothing(value);
  else if (key === 'strengthModifier') { handTrauma.setStrength(value); if (actor) actor.setStrength(value); if (handCombat) handCombat.setStrength(value); }
  renderSettingsMenu();
  updateStatus();
});
function recordHandStrike(rec, side) { if (rec) handTrauma.strike(side === 'L' ? 'L' : 'R', rec); }
function syncHandPoses() {
  for (const s of slots) if (s.handRig) s.handRig.setPose(s.weaponName === 'fist' ? 'fist' : (s.weaponName === 'knife' ? 'knife' : 'grip'));
}

// v21: same hand-to-controller mapping as the wobble school simulator (hands.js rigHand +
// vr.js GRIP_FIX). The WebXR grip space is NOT 'fingers -Z, palm -Y': per the spec -Z runs
// along the handle toward the thumb, +Y points back up the arm and +X is the back of the
// right hand. The school hand model is built fingers -Z, palm -Y, wrist at the origin, so it
// needs this fixed turn on top of the grip pose. Both hands use it, the right hand mirrored.
const GRIP_FIX = {
  R: new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(
    new THREE.Vector3(0, 0, 1), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0))),
  L: new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(
    new THREE.Vector3(0, 0, -1), new THREE.Vector3(-1, 0, 0), new THREE.Vector3(0, 1, 0)))
};
function refreshHandMount(slot) {
  const k = slot.hand === 'left' ? 'L' : 'R';
  if (slot.handMount) slot.handMount.quaternion.copy(GRIP_FIX[k]);
}
function bindHandToSlot(slot) {
  const k = slot.hand === 'left' ? 'L' : 'R';
  const rig = hands[k];
  if (slot.handRig && slot.handRig.group.parent) slot.handRig.group.parent.remove(slot.handRig.group);
  refreshHandMount(slot);
  if (!rig) { slot.handRig = null; slot.handMesh = null; return; }
  slot.handRig = rig; slot.handMesh = rig.group;
  (slot.handMount || slot.grip).add(rig.group);
  rig.group.visible = true;
}

// read the tracked controllers into handRig (knuckle point 6 cm inside the grip front)
function readTrackedHands() {
  for (const k of ['L', 'R']) { const r = handRig[k]; if (!r.synth) r.active = false; }
  if (xrActive) {
    for (const slot of slots) {
      if (!slot.connected || !slot.grip.visible) continue;
      const k = slot.hand === 'left' ? 'L' : 'R';
      const r = handRig[k];
      if (r.synth) continue;
      slot.grip.updateWorldMatrix(true, false);
      // v21: knuckle / palm centre in the grip frame for the school hand mapping: the wrist is
      // at the grip origin, fingers run -Y (grip), the palm faces -X for the right hand and
      // +X for the left, so the closed fist centre sits at (sx*0.018, -0.055, 0).
      // v24: hand-space palm centre through the same GRIP_FIX / grip matrix as the hand model;
      // hand quat = grip rotation * GRIP_FIX, so weaponPoints() (blade / hammer hit test) is the
      // same spot as the drawn weapon child of handMount
      r.pos.set(PALM.x, PALM.y, PALM.z).applyQuaternion(GRIP_FIX[k]).applyMatrix4(slot.grip.matrixWorld);
      r.quat.setFromRotationMatrix(slot.grip.matrixWorld).multiply(GRIP_FIX[k]);
      r.active = true;
      r.weapon = slot.weaponName || 'fist';
    }
  }
  // synthetic hands (test API: __game.setHand)
  for (const k of ['L', 'R']) {
    const r = handRig[k], s = r.synth;
    if (!s) continue;
    r.active = !!s.active; r.weapon = s.weapon || 'fist';
    r.pos.set(s.pos[0], s.pos[1], s.pos[2]);
    if (s.quat) r.quat.set(s.quat[0], s.quat[1], s.quat[2], s.quat[3]); else r.quat.set(0, 0, 0, 1);
  }
}
function getHandPose(k) {
  const r = handRig[k];
  if (!r || !r.active) return null;
  return { active: true, weapon: r.weapon, pos: { x: r.pos.x, y: r.pos.y, z: r.pos.z }, quat: { x: r.quat.x, y: r.quat.y, z: r.quat.z, w: r.quat.w } };
}
function hapticHand(k, a, ms) {
  for (const slot of slots) {
    const sk = slot.hand === 'left' ? 'L' : 'R';
    if (sk === k) haptic(slot, a, ms);
  }
}
// NPC hit head-pop: the play space (VR) or the camera (desktop) shifts by the spring delta
function applyPlayerOffset(dx, dy, dz) {
  if (xrActive) { player.position.x += dx; player.position.y += dy; player.position.z += dz; }
  else { camera.position.x += dx; camera.position.y += dy; camera.position.z += dz; }
}

function makeSlot(index, defaultHand) {
  const c = renderer.xr.getController(index);
  const g = renderer.xr.getControllerGrip(index);
  const slot = {
    index, hand: defaultHand, weaponName: 'fist', weaponId: null, gripHold: false,
    controller: c, grip: g, handMount: null, model: null, handMesh: null, handRig: null,
    prev: new THREE.Vector3(), cur: new THREE.Vector3(), guard: new THREE.Vector3(), dir: new THREE.Vector3(),
    lastSwingT: -9, lastAttackT: -9, connected: false, haptic: null, hasPrev: false,
    pickT: 0, seat: null                  // v28: pickup time (anti tap-drop) + seat blend
  };
  g.visible = false;
  // hand mount: school GRIP_FIX turn inside the grip; hands (not weapons) bind here
  const hm = new THREE.Group(); hm.name = 'handMount'; g.add(hm); slot.handMount = hm;
  player.add(c, g);
  bindHandToSlot(slot);
  c.addEventListener('connected', (e) => {
    slot.connected = true;
    const hs = e.data && e.data.handedness;
    if (hs === 'left' || hs === 'right') slot.hand = hs;
    slot.haptic = (e.data && e.data.gamepad && e.data.gamepad.hapticActuators && e.data.gamepad.hapticActuators[0]) || null;
    bindHandToSlot(slot);
    if (!slot.weaponId) slot.weaponName = 'fist';
    attachWeapon(slot);
  });
  c.addEventListener('disconnected', () => { slot.connected = false; slot.hasPrev = false; });
  c.addEventListener('selectstart', () => { if (menuState.open) { handleMenuSelect(slot); return; } triggerAttack(slot); });
  // squeeze (grip) is hold-to-hold, like BONELAB: it is never a toggle. Hold it near a
  // weapon on the floor = pick it up into this hand; let go = drop it. Hold it near the NPC =
  // grab / lift; let go = let him go / throw. An empty squeeze away from both does nothing
  // (v15: the old right-hand X-ray toggle is removed; left grip never toggles anything).
  c.addEventListener('squeezestart', () => {
    if (menuState.open) return;
    const k = slot.hand === 'left' ? 'L' : 'R';
    if (tryOrganOrBodyGrab(k)) return;          // v21: hand at an open wound = reach in for an organ
    if (!slot.weaponId && tryPickupWeapon(slot)) { slot.gripHold = true; return; }
  });
  c.addEventListener('squeezeend', () => {
    const k = slot.hand === 'left' ? 'L' : 'R';
    releaseHandGrip(k);
    if (slot.gripHold) {
      slot.gripHold = false;
      // v28: a grip released within 0.15 s of the pickup is ignored (no accidental tap-drop)
      if (slot.weaponId && performance.now() / 1000 - slot.pickT > 0.15) dropWeapon(slot);
    }
  });
  return slot;
}
const slots = [makeSlot(0, 'right'), makeSlot(1, 'left')];

// ------------------------------------------------------------------ loose weapons (floor pick-ups)
// The knife and the hammer lie on the floor by the door. Either hand can pick one up
// (VR: squeeze near it · desktop: click it) and drop it again. An empty hand is a bare
// fist: trigger = punch, swings = HandCombat punches.
const WEAPON_SPOTS = {
  knife:  { x: 0.72, z: 2.16, yaw:  0.55 },
  hammer: { x: 1.18, z: 2.18, yaw: -0.80 },
};
const weapons = {
  knife:  { id: 'knife',  base: null, inner: null, holder: null, floorPos: new THREE.Vector3(), held: null },
  hammer: { id: 'hammer', base: null, inner: null, holder: null, floorPos: new THREE.Vector3(), held: null },
};
const _wp = new THREE.Vector3();

function initWeapons() {
  for (const id of ['knife', 'hammer']) {
    const src = id === 'knife' ? knifeModel : hammerModel;
    const w = weapons[id];
    if (!src || !w) continue;
    w.base = src;
    w.inner = src.clone(true);
    const fq = weaponFloorQuat(id);
    w.floorQuat = new THREE.Quaternion(fq[0], fq[1], fq[2], fq[3]);   // flat on the floor
    w.inner.quaternion.copy(w.floorQuat);
    w.inner.position.set(0, 0, 0);
    w.inner.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(w.inner);
    const c = box.getCenter(new THREE.Vector3());
    w.floorPos.set(-c.x, -box.min.y + 0.004, -c.z);  // flat on the floor, centred on the holder
    w.holder = new THREE.Group();
    w.holder.name = 'weapon_' + id;
    scene.add(w.holder);
    resetWeapon(id);
  }
}

// put one weapon flat on the floor at (x, z), as close as the room allows
function layWeapon(w, x, z, yaw) {
  const r = resolveCircle(+x || 0, +z || 0, 0.07, CELL_WALLS);
  if (w.inner.parent) w.inner.parent.remove(w.inner);
  w.holder.visible = true;
  w.holder.position.set(r.x, 0, r.z);
  w.holder.rotation.set(0, yaw || 0, 0);
  w.inner.quaternion.copy(w.floorQuat);
  w.inner.position.copy(w.floorPos);
  w.holder.add(w.inner);
  w.held = null;
}

// put one weapon back at its start spot by the door
function resetWeapon(id) {
  const w = weapons[id];
  if (!w || !w.inner) return null;
  if (w.held) {
    const o = w.held; o.weaponId = null; o.weaponName = 'fist'; o.hasPrev = false;
    if (o.model === w.inner) o.model = null;
    w.held = null;
  }
  const s = WEAPON_SPOTS[id];
  layWeapon(w, s.x, s.z, s.yaw);
  return weaponState(w);
}

function resetWeapons() {
  for (const s of slots) { s.weaponId = null; s.weaponName = 'fist'; s.model = null; s.hasPrev = false; s.seat = null; s.pickT = 0; }
  for (const id of ['knife', 'hammer']) { const w = weapons[id]; if (w) { w.glow = 0; w.nearHand = false; } }
  for (const id of ['knife', 'hammer']) {
    const w = weapons[id];
    if (!w || !w.inner) continue;
    if (w.held) w.held = null;
    const s = WEAPON_SPOTS[id];
    layWeapon(w, s.x, s.z, s.yaw);
  }
  syncHandPoses();
  renderReadout();
  updateStatus();
  return weaponsState();
}

// attach a floor weapon to a hand (takes it out of the other hand or off the floor)
function holdWeapon(w, slot) {
  if (!w || !w.inner || !slot) return false;
  if (w.held && w.held !== slot) {
    const o = w.held;
    if (o.model === w.inner) o.model = null;
    o.weaponId = null; o.weaponName = 'fist'; o.hasPrev = false; o.seat = null;
    w.held = null;
  }
  if (slot.weaponId && slot.weaponId !== w.id) dropWeapon(slot);
  // v28: a weapon picked up from the floor eases from where it lay into the fist (0.09 s)
  // instead of teleporting: in XR the seat transform is the floor pose in handMount space.
  let seat = null;
  const hm = slot.handMount || slot.grip;
  const sk = slot.hand === 'left' ? 'L' : 'R';
  const synthHand = !!(handRig[sk] && handRig[sk].synth && handRig[sk].synth.active);   // test hands too
  if (w.holder && w.holder.visible && !w.held && (slot.connected || synthHand) && hm) {
    try {
      w.inner.updateWorldMatrix(true, false);
      const wp = new THREE.Vector3().setFromMatrixPosition(w.inner.matrixWorld);
      const wq = new THREE.Quaternion().setFromRotationMatrix(w.inner.matrixWorld);
      hm.updateWorldMatrix(true, false);
      const hp = new THREE.Vector3(), hq = new THREE.Quaternion();
      hm.getWorldPosition(hp); hm.getWorldQuaternion(hq);
      const invQ = hq.clone().invert();
      seat = { t: 0, dur: SEAT_S, fromPos: wp.sub(hp).applyQuaternion(invQ), fromQuat: invQ.multiply(wq) };
    } catch (e) { seat = null; }
  }
  if (w.inner.parent) w.inner.parent.remove(w.inner);
  w.holder.visible = false;
  // v24: the weapon is a child of the HAND group (handMount, GRIP_FIX) and sits in the closed
  // fingers: the handle is in the palm, the blade continues out past the thumb web. The same
  // grip pose (weaponGripPose) drives the blade / hammer hit test in handCombat.js.
  const side = slot.hand === 'left' ? 'L' : 'R';
  const gp = weaponGripPose(w.id, side);
  w.inner.position.set(gp.pos[0], gp.pos[1], gp.pos[2]);
  w.inner.quaternion.set(gp.quat[0], gp.quat[1], gp.quat[2], gp.quat[3]);
  (slot.handMount || slot.grip).add(w.inner);
  slot.seat = seat;
  if (seat) {
    seat.toPos = w.inner.position.clone(); seat.toQuat = w.inner.quaternion.clone();
    w.inner.position.copy(seat.fromPos); w.inner.quaternion.copy(seat.fromQuat);
  }
  slot.model = w.inner;
  slot.weaponId = w.id;
  slot.weaponName = w.id;
  slot.hasPrev = false;
  w.held = slot;
  return true;
}

// world position of a hand: synthetic test hand position, else the controller grip
function handWorldPos(slot) {
  const k = slot.hand === 'left' ? 'L' : 'R';
  const r = handRig[k];
  if (r && r.synth && r.active) return new THREE.Vector3(r.pos.x, r.pos.y, r.pos.z);
  slot.grip.updateWorldMatrix(true, false);
  return new THREE.Vector3().setFromMatrixPosition(slot.grip.matrixWorld);
}

function nearestFreeWeapon(pos, maxDist) {
  let best = null, bd = maxDist;
  for (const id of ['knife', 'hammer']) {
    const w = weapons[id];
    if (!w || !w.inner || w.held || !w.holder || !w.holder.visible) continue;
    const d = Math.hypot(pos.x - w.holder.position.x, pos.y - 0.06, pos.z - w.holder.position.z);
    if (d < bd) { bd = d; best = w; }
  }
  return best;
}

// VR squeeze near a loose weapon = pick it up into this hand
function tryPickupWeapon(slot, maxDist = 0.5) {
  if (!slot || slot.weaponId || !started) return null;
  const w = nearestFreeWeapon(handWorldPos(slot), maxDist);
  if (!w) return null;
  holdWeapon(w, slot);
  slot.pickT = performance.now() / 1000;
  w.nearHand = false; w.glow = 0;
  haptic(slot, 0.5, 45);                    // v28: a weighty pickup pulse (was 0.35 / 35 ms)
  syncHandPoses();
  renderReadout();
  updateStatus();
  return w.id;
}

// drop the weapon in this hand: it lands on the floor directly below the hand
function dropWeapon(slot) {
  if (!slot || !slot.weaponId) return null;
  const w = weapons[slot.weaponId];
  if (!w || !w.inner) return null;
  const p = handWorldPos(slot);
  const s = WEAPON_SPOTS[w.id];
  // start from the hand's position on the floor; if the hand is outside the room (or in a
  // wall), fall back to the room edge only when the spot is blocked
  layWeapon(w, p.x, p.z, s.yaw);
  if (xrActive) haptic(slot, 0.25, 20);      // v28: light release tick
  slot.weaponId = null; slot.weaponName = 'fist'; slot.model = null; slot.hasPrev = false; slot.seat = null;
  syncHandPoses();
  renderReadout();
  updateStatus();
  return weaponState(w);
}

function weaponState(w) {
  if (!w || !w.holder) return null;
  return { id: w.id, held: w.held ? (w.held.hand === 'left' ? 'L' : 'R') : null,
    pos: w.held ? null : [+w.holder.position.x.toFixed(3), 0, +w.holder.position.z.toFixed(3)],
    yaw: w.held ? null : +w.holder.rotation.y.toFixed(3) };
}
function weaponsState() {
  return { knife: weaponState(weapons.knife), hammer: weaponState(weapons.hammer),
    hands: { R: rightSlot().weaponName, L: (leftSlot() || {}).weaponName || 'fist' } };
}

// re-seat a slot's weapon (controller reconnect). No default weapon: hands start empty.
function attachWeapon(slot) {
  if (slot.model && slot.model.parent) slot.model.parent.remove(slot.model);
  slot.model = null;
  if (slot.weaponId && weapons[slot.weaponId]) holdWeapon(weapons[slot.weaponId], slot);
  else slot.weaponName = slot.weaponId ? slot.weaponName : 'fist';
}

function rightSlot() { return slots.find((q) => q.hand === 'right') || slots[0]; }
function leftSlot() { return slots.find((q) => q.hand === 'left' && q !== rightSlot()); }
function toggleFist() {
  // kept for API compatibility: hands are bare fists whenever they hold nothing. A held
  // weapon is never toggled off from a button — it stays until the grip is released.
  return rightSlot().weaponName;
}
// test API: force a weapon into the right hand ('knife' | 'hammer') or back to bare fist
function setRightWeapon(name) {
  const rs = rightSlot();
  if (!name || name === 'fist') { if (rs.weaponId) dropWeapon(rs); }
  else {
    const w = weapons[name === 'hammer' ? 'hammer' : 'knife'];
    if (w && w.inner) holdWeapon(w, rs);
  }
  rs.hasPrev = false;
  syncHandPoses();
  renderReadout();
  if (typeof updateStatus === 'function') updateStatus();
  return rs.weaponName;
}
// test API: put a floor weapon into a chosen hand ('R' | 'L')
function pickupWeaponToHand(id, hand = 'R') {
  const w = weapons[id === 'hammer' ? 'hammer' : 'knife'];
  const slot = hand === 'L' ? leftSlot() : rightSlot();
  if (!w || !w.inner || !slot) return null;
  holdWeapon(w, slot);
  syncHandPoses();
  renderReadout();
  updateStatus();
  return weaponState(w);
}

function haptic(slot, strength = 0.5, ms = 55) {
  try { if (slot.haptic && slot.haptic.pulse) slot.haptic.pulse(strength, ms); } catch (e) { /* ignore */ }
}

// v21: a bare hand (grip / squeeze) at an open deep wound reaches in and takes an organ; otherwise it grabs the body
function tryOrganOrBodyGrab(k) {
  if (handCombat && handCombat.grip && (handCombat.grip.hand === k)) return false;
  if (actor && actor.organPull && actor.organPull.tryGrab(k)) return true;
  if (handCombat && handCombat.requestGrab) { if (handCombat.requestGrab(k)) return true; return false; }   // v28: 0.18 s late-grab window
  if (handCombat && handCombat.tryGrab && handCombat.tryGrab(k)) return true;
  return false;
}

// ------------------------------------------------------------------ v28: pickup / weapon feel
// Loose-weapon hover: an empty hand within reach of a floor weapon soft-glows it and gives
// one light haptic tick (affordance + "closing" cue). Seat: a picked-up weapon eases from
// where it lay into the closed fist over 0.09 s instead of teleporting.
const PICK_R = 0.5, SEAT_S = 0.09;
function weaponMats(w) {
  if (w.mats) return w.mats;
  w.mats = [];
  w.inner.traverse((o) => {
    if (!o.isMesh || !o.material) return;
    for (const m of (Array.isArray(o.material) ? o.material : [o.material])) {
      if (!m || m.userData.feelBase) continue;
      m.userData.feelBase = m.emissive ? m.emissive.clone() : null;
      w.mats.push(m);
    }
  });
  return w.mats;
}
function updatePickupFeel(dt) {
  const d = Math.max(0, +dt || 0);
  // v28: hand-hover affordance: only the NEAREST free floor weapon glows (and ticks once on entry).
  // Synthetic test hands (__game.setHand) count, so the logic is testable on desktop.
  const nearD = { knife: Infinity, hammer: Infinity }, nearSlotOf = { knife: null, hammer: null };
  if (started) {
    for (const id of ['knife', 'hammer']) {
      const w = weapons[id];
      if (!w || !w.inner || !w.holder || w.held || !w.holder.visible) continue;
      for (const s of slots) {
        if (s.weaponId || s.gripHold) continue;
        const k = s.hand === 'left' ? 'L' : 'R';
        const hr = handRig[k];
        let hp = null;
        if (hr && hr.synth && hr.synth.active) hp = { x: hr.synth.pos[0], y: hr.synth.pos[1], z: hr.synth.pos[2] };
        else if (s.connected) hp = handWorldPos(s);
        if (!hp) continue;
        const dd = Math.hypot(hp.x - w.holder.position.x, hp.y - 0.06, hp.z - w.holder.position.z);
        if (dd < nearD[id]) { nearD[id] = dd; nearSlotOf[id] = s; }
      }
    }
  }
  const pickId = nearD.knife <= nearD.hammer ? 'knife' : 'hammer';
  for (const id of ['knife', 'hammer']) {
    const w = weapons[id];
    if (!w || !w.inner || !w.holder) continue;
    const near = nearD[id] < PICK_R && id === pickId;
    const nearSlot = near ? nearSlotOf[id] : null;
    if (near && !w.nearHand && nearSlot) haptic(nearSlot, 0.18, 14);
    w.nearHand = near;
    const g0 = w.glow || 0;
    const g1 = g0 + ((near ? 1 : 0) - g0) * (1 - Math.exp(-d * (near ? 14 : 6)));
    w.glow = g1 < 0.002 && !near ? 0 : g1;
    if (w.glow !== w.glowShown) {
      w.glowShown = w.glow;
      for (const m of weaponMats(w)) {
        if (!m.emissive) continue;
        const b = m.userData.feelBase;
        const g = w.glow;
        m.emissive.setRGB((b ? b.r : 0) + 0.42 * g, (b ? b.g : 0) + 0.33 * g, (b ? b.b : 0) + 0.13 * g);
      }
    }
  }
  for (const s of slots) {
    const st = s.seat;
    if (!st) continue;
    if (!s.model || !s.weaponId) { s.seat = null; continue; }
    st.t += d;
    const u = Math.min(1, st.t / st.dur), e = 1 - Math.pow(1 - u, 3);
    s.model.position.lerpVectors(st.fromPos, st.toPos, e);
    s.model.quaternion.slerpQuaternions(st.fromQuat, st.toQuat, e);
    if (u >= 1) s.seat = null;
  }
}
// Swing trails: a short additive ribbon behind the knife blade / hammer head during fast swings
// (gated on tip speed, about 100 ms of samples, bright at the tool and fading to the tail).
const TRAIL_N = 12, TRAIL_LIFE = 0.10, TRAIL_MIN_SPEED = 1.8;
const trails = { L: null, R: null };
function makeTrail() {
  const geo = new THREE.BufferGeometry();
  const pos = new Float32Array(TRAIL_N * 2 * 3), col = new Float32Array(TRAIL_N * 2 * 3);
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3).setUsage(THREE.DynamicDrawUsage));
  const idx = [];
  for (let i = 0; i < TRAIL_N - 1; i++) { const a = i * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
  geo.setIndex(idx);
  const mat = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 1, blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false, side: THREE.DoubleSide });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false; mesh.renderOrder = 999; mesh.visible = false;
  mesh.name = 'weapon_trail';
  return { mesh, geo, pos, col, samples: [], lastT: 0, hasLast: false, lx: 0, ly: 0, lz: 0 };
}
function resetWeaponTrails() {
  for (const k of ['L', 'R']) { const tr = trails[k]; if (tr) { tr.samples.length = 0; tr.mesh.visible = false; tr.hasLast = false; } }
}
function updateWeaponTrails(dt) {
  if (!trails.L) { trails.L = makeTrail(); trails.R = makeTrail(); scene.add(trails.L.mesh, trails.R.mesh); }
  const d = Math.max(0, +dt || 0);
  for (const k of ['L', 'R']) {
    const tr = trails[k];
    let slot = null;
    for (const s of slots) if ((s.hand === 'left' ? 'L' : 'R') === k) slot = s;
    const h = handRig[k];
    const kind = (slot && slot.weaponId && h && h.active) ? slot.weaponId : null;
    tr.lastT += d;
    tr.samples = tr.samples.filter((s) => (tr.lastT - s.t) < TRAIL_LIFE);
    if (!kind) { tr.samples.length = 0; tr.mesh.visible = false; tr.hasLast = false; continue; }
    const wp = weaponPoints(kind, k, h.pos, h.quat);
    if (!wp) { tr.samples.length = 0; tr.mesh.visible = false; tr.hasLast = false; continue; }
    const a = kind === 'knife' ? wp.heel : wp.base, b = kind === 'knife' ? wp.tip : wp.head;
    const sp = tr.hasLast ? Math.hypot(b.x - tr.lx, b.y - tr.ly, b.z - tr.lz) / Math.max(d, 1e-3) : 0;
    tr.lx = b.x; tr.ly = b.y; tr.lz = b.z; tr.hasLast = true;
    if (sp > TRAIL_MIN_SPEED) {
      tr.samples.push({ t: tr.lastT, a: { x: a.x, y: a.y, z: a.z }, b: { x: b.x, y: b.y, z: b.z }, hot: Math.min(1, sp / 6) });
      if (tr.samples.length > TRAIL_N) tr.samples.splice(0, tr.samples.length - TRAIL_N);
    }
    const n = tr.samples.length, useN = Math.min(n, TRAIL_N);
    const bc = kind === 'hammer' ? [1.0, 0.82, 0.55] : [0.72, 0.86, 1.0];
    let vi = 0;
    for (let i = 0; i < TRAIL_N; i++) {
      const s = i < useN ? tr.samples[n - useN + i] : null;
      for (let e = 0; e < 2; e++) {
        const p = s ? (e ? s.b : s.a) : null, o = vi * 3;
        tr.pos[o] = p ? p.x : 0; tr.pos[o + 1] = p ? p.y : 0; tr.pos[o + 2] = p ? p.z : 0;
        const f = s ? Math.max(0, 1 - (tr.lastT - s.t) / TRAIL_LIFE) : 0;
        const g = s ? f * Math.max(0.25, s.hot) * 0.55 : 0;
        tr.col[o] = bc[0] * g; tr.col[o + 1] = bc[1] * g; tr.col[o + 2] = bc[2] * g;
        vi++;
      }
    }
    tr.geo.attributes.position.needsUpdate = true;
    tr.geo.attributes.color.needsUpdate = true;
    tr.geo.setDrawRange(0, Math.max(0, useN - 1) * 6);
    tr.mesh.visible = useN >= 2;
  }
}
function releaseHandGrip(k) {
  let r = false;
  if (actor && actor.organPull && actor.organPull.release(k)) r = true;
  if (handCombat) { if (handCombat.releaseGrab(k)) r = true; }
  return r;
}

function triggerAttack(slot) {
  if (!actor || !xrActive || menuState.open) return;
  const now = performance.now() / 1000;
  if (now - slot.lastAttackT < 0.22) return;
  slot.lastAttackT = now;
  const hs = slot.hand === 'right' ? 'R' : 'L';
  let rec = null;
  if (slot.weaponName === 'knife' || slot.weaponName === 'hammer') {
    // v24: a trigger strike starts at the weapon itself (blade tip / hammer head) in the tracked hand
    const r = handRig[hs];
    const wp = r && r.active ? weaponPoints(slot.weaponName, hs, r.pos, r.quat) : null;
    if (wp && slot.weaponName === 'knife') {
      const ax = wp.dir, o = new THREE.Vector3(wp.tip.x - ax.x * 0.05, wp.tip.y - ax.y * 0.05, wp.tip.z - ax.z * 0.05);
      rec = actor.stabRay(o, new THREE.Vector3(ax.x, ax.y, ax.z), { reach: 0.12, bladeLength: KNIFE_BLADE.length, speed: 4.6, handSide: hs, penetration: 0.18 });
    } else if (wp) {
      const ax = wp.dir, o = new THREE.Vector3(wp.head.x - ax.x * 0.22, wp.head.y - ax.y * 0.22, wp.head.z - ax.z * 0.22);
      rec = actor.hammerRay(o, new THREE.Vector3(ax.x, ax.y, ax.z), { reach: 0.44, speed: 6.8, handSide: hs, handOrigin: wp.head });
    }
  } else {
    slot.controller.updateWorldMatrix(true, false);
    const p = new THREE.Vector3().setFromMatrixPosition(slot.controller.matrixWorld);
    const q = new THREE.Quaternion().setFromRotationMatrix(slot.controller.matrixWorld);
    const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(q).normalize();
    rec = actor.punchRay(p, dir, { reach: calibration.reach.fist, speed: 7.0, handSide: hs });
  }
  if (rec) {
    recordHandStrike(rec, hs);
    haptic(slot, slot.weaponName === 'hammer' ? 0.75 : 0.55, slot.weaponName === 'hammer' ? 70 : 50);
    if (actor.hitStop) actor.hitStop(slot.weaponName === 'hammer' ? 0.075 : (slot.weaponName === 'knife' ? 0.05 : 0.055));
  }
}

// VR swings: HandCombat._strikesAndPush owns every tracked-hand strike from any angle —
// bare fists (straight, hook, uppercut, backhand, sideways) and held weapons (knife slash /
// thrust, hammer chop from any direction), with swept contact, reach and cooldown.
function updateHands(dt, frame) { /* HandCombat owns tracked-hand strikes (see handCombat.js) */ }

// ------------------------------------------------------------------ smooth locomotion (VR)
// Turning and movement are smooth, never stepped: the stick sets a target velocity, and the
// rig's velocity chases it with an exponential approach (frame-rate independent via dt), so
// there is no snap turn and no jump when the stick is touched or released.
const moveVel = { x: 0, z: 0 };        // world-space walking velocity (m/s)
let yawVel = 0;                        // smooth turning rate (rad/s)
let menuLatch = false;
let resetLatch = false;                 // left Y button (edge-triggered: one reset per press)
const STICK_DEAD = 0.16;               // stick dead zone
const MOVE_WALK_K = 11.0;              // acceleration approach rate (1/s)
const MOVE_STOP_K = 15.0;              // deceleration approach rate (1/s)
const TURN_RATE_MAX = 2.6;             // rad/s at full stick (~149 deg/s)
const TURN_ACCEL_K = 12.0;             // turning approach rate (1/s)
function smoothStick(v) {              // dead zone + gentle curve for fine control near centre
  const a = Math.abs(v);
  if (a < STICK_DEAD) return 0;
  const t = (a - STICK_DEAD) / (1 - STICK_DEAD);
  return Math.sign(v) * t * t * (3 - 2 * t);   // smoothstep: soft start, full speed at the edge
}
function resetLocomotionVelocities() { moveVel.x = 0; moveVel.z = 0; yawVel = 0; }
// Controller buttons on the xr-standard gamepad map (Quest 3S Touch Plus):
//   buttons[7] on the LEFT controller = Menu (three lines) -> settings menu
//   buttons[5] on the LEFT controller = Y -> reset (NPC + weapons back to the start)
// Both are edge-triggered with a latch: hold = one action, release = re-arm.
function handleXRInput(hand, gp) {
  if (!gp) return;
  const down = (i) => !!(gp.buttons && gp.buttons[i] && gp.buttons[i].pressed);
  if (hand !== 'left') return;
  const menuPressed = down(7);
  if (menuPressed && !menuLatch) { menuLatch = true; toggleSettingsMenu(); }
  else if (!menuPressed) menuLatch = false;
  const yPressed = down(5);
  if (yPressed && !resetLatch) { resetLatch = true; if (!menuState.open) resetAll('Y'); }
  else if (!yPressed) resetLatch = false;
}
function updateLocomotion(dt) {
  const session = renderer.xr.getSession();
  if (!session) return;
  let mx = 0, mz = 0, turn = 0;
  for (let i = 0; i < session.inputSources.length; i++) {
    const src = session.inputSources[i];
    const gp = src.gamepad;
    if (!gp) continue;
    const hand = (src.handedness === 'left' || src.handedness === 'right') ? src.handedness : (i === 0 ? 'right' : 'left');
    handleXRInput(hand, gp);
    if (!gp.axes || gp.axes.length < 2) continue;
    const ax = gp.axes;
    const x = ax.length >= 4 ? ax[2] : ax[0];
    const y = ax.length >= 4 ? ax[3] : ax[1];
    if (hand === 'right') turn = smoothStick(x);
    else { mx = smoothStick(x); mz = smoothStick(y); }
  }
  stepLocomotion(mx, mz, turn, dt);
}

// one smooth locomotion step: stick values in -1..1 (mx = right, mz = forward, turn = right).
// Frame-rate independent: velocities use an exponential approach toward the stick target.
function stepLocomotion(mx, mz, turn, dt) {
  // walking: stick direction in the head's yaw frame -> target world velocity -> smoothed
  const d = Math.min(Math.max(dt || 0, 0), 0.1);
  if (d <= 0) return null;
  let tx = 0, tz = 0;
  const mag = Math.min(1, Math.hypot(mx, mz));
  if (mag > 0) {
    const fwd = new THREE.Vector3();
    camera.getWorldDirection(fwd); fwd.y = 0;
    if (fwd.lengthSq() < 1e-6) fwd.set(0, 0, -1);
    fwd.normalize();
    const right = new THREE.Vector3().crossVectors(fwd, new THREE.Vector3(0, 1, 0)).normalize();
    const sp = calibration.moveSpeedMps * mag;
    const inv = 1 / (Math.hypot(mx, mz) || 1);
    tx = (fwd.x * -mz * inv + right.x * mx * inv) * sp;
    tz = (fwd.z * -mz * inv + right.z * mx * inv) * sp;
  }
  const kMove = 1 - Math.exp(-(mag > 0 ? MOVE_WALK_K : MOVE_STOP_K) * d);
  moveVel.x += (tx - moveVel.x) * kMove;
  moveVel.z += (tz - moveVel.z) * kMove;
  if (Math.abs(moveVel.x) < 0.002 && !mag) moveVel.x = 0;
  if (Math.abs(moveVel.z) < 0.002 && !mag) moveVel.z = 0;
  if (moveVel.x !== 0 || moveVel.z !== 0) movePlayerBy(moveVel.x * d, moveVel.z * d);
  // smooth turning: right stick deflection -> target yaw rate -> smoothed yaw rate
  const yawTarget = -turn * TURN_RATE_MAX;
  yawVel += (yawTarget - yawVel) * (1 - Math.exp(-TURN_ACCEL_K * d));
  if (Math.abs(yawVel) < 0.0015 && turn === 0) yawVel = 0;
  if (yawVel !== 0) player.rotation.y += yawVel * d;
  return { x: +player.position.x.toFixed(4), z: +player.position.z.toFixed(4), yaw: +player.rotation.y.toFixed(4),
    vx: +moveVel.x.toFixed(4), vz: +moveVel.z.toFixed(4), yawVel: +yawVel.toFixed(4) };
}

// Move the VR floor rig with real room collision: wall cushions, door recess and closed door.
function movePlayerBy(dx, dz) {
  const cur = movePlayerXZ(player.position.x, player.position.z, dx, dz, PLAYER_RADIUS, CELL_WALLS);
  player.position.x = cur.x; player.position.z = cur.z;
  // keep the stand-off from the NPC (wherever he is now), not from the cell origin
  const pel = actor && actor.rig ? actor.rig.doll.bodies.get('pelvis').rb.translation() : null;
  const nx = pel ? pel.x : 0, nz = pel ? pel.z : 0;
  let ux = player.position.x - nx, uz = player.position.z - nz;
  const d = Math.hypot(ux, uz);
  const npcDist = calibration.npcDistM;
  if (d < npcDist) {
    if (d < 1e-3) { ux = 0; uz = 1; } else { ux /= d; uz /= d; }
    player.position.x = nx + ux * npcDist;
    player.position.z = nz + uz * npcDist;
    const fixed = resolveCircle(player.position.x, player.position.z, PLAYER_RADIUS, CELL_WALLS);
    player.position.x = fixed.x; player.position.z = fixed.z;
  }
  return cur;
}

// Room-scale guard: if the headset tracking carries the head into a cushion, push
// the whole floor rig back inside. This runs every XR frame, also while paused.
function constrainXRPlayer() {
  if (!xrActive) return;
  player.updateMatrixWorld(true);
  camera.getWorldPosition(_cv);
  const res = resolveCircle(_cv.x, _cv.z, PLAYER_RADIUS, CELL_WALLS);
  if (!res.contact) return;
  player.position.x += res.x - _cv.x;
  player.position.z += res.z - _cv.z;
  player.updateMatrixWorld(true);
}

// ------------------------------------------------------------------ in-world panels
function makePanel(w, h) {
  const cv = document.createElement('canvas');
  cv.width = 768; cv.height = 432;
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: tex, toneMapped: false }));
  mesh.renderOrder = 5;
  return { cv, c: cv.getContext('2d'), tex, mesh };
}
const readout = makePanel(0.78, 0.439);
readout.mesh.position.set(1.04, 1.50, 0.42);
readout.mesh.lookAt(0.1, 1.42, PLAYER_SPAWN.z);
scene.add(readout.mesh);
const helpPanel = makePanel(0.66, 0.371);
helpPanel.mesh.position.set(-1.06, 1.53, 0.42);
helpPanel.mesh.lookAt(-0.1, 1.45, PLAYER_SPAWN.z);
scene.add(helpPanel.mesh);

// VR settings menu panel: opens with the Quest 3S left controller Menu button (three lines).
// Attached to the camera so it stays in front of the player. Choose with a controller ray + trigger.
const settingsPanel = makePanel(0.64, 0.40);
settingsPanel.mesh.position.set(0, -0.04, -0.95);
settingsPanel.mesh.visible = false;
settingsPanel.mesh.renderOrder = 8;
camera.add(settingsPanel.mesh);
const SETTINGS_RECTS = {
  clothing: { x: 30, y: 74, w: 708, h: 92 },
  handDamage: { x: 30, y: 172, w: 708, h: 92 },
  close: { x: 220, y: 300, w: 328, h: 52 }
};
const _menuRay = new THREE.Raycaster();
const menuLaser = new THREE.Line(
  new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]),
  new THREE.LineBasicMaterial({ color: 0xffb38a, transparent: true, opacity: 0.85, depthTest: false })
);
menuLaser.visible = false; menuLaser.renderOrder = 9; menuLaser.frustumCulled = false; scene.add(menuLaser);

function wrapLines(c, text, maxW, maxLines = 2) {
  const words = String(text || '').split(/\s+/);
  const lines = [];
  let cur = '';
  for (const w of words) {
    const t = cur ? cur + ' ' + w : w;
    if (c.measureText(t).width > maxW && cur) { lines.push(cur); cur = w; if (lines.length === maxLines - 1) break; }
    else cur = t;
  }
  if (cur && lines.length < maxLines) lines.push(cur);
  return lines;
}

function panelFrame(p, title, sub) {
  const c = p.c, W = p.cv.width, H = p.cv.height;
  c.fillStyle = '#07090d'; c.fillRect(0, 0, W, H);
  c.strokeStyle = '#ff9a5a'; c.lineWidth = 4; c.strokeRect(10, 10, W - 20, H - 20);
  c.fillStyle = '#ffb38a'; c.font = '700 28px sans-serif'; c.textBaseline = 'top';
  c.fillText(title, 30, 26);
  c.fillStyle = '#6f7a8f'; c.font = '500 16px sans-serif'; c.textAlign = 'right';
  c.fillText(sub, W - 30, 36); c.textAlign = 'left';
  c.strokeStyle = 'rgba(255,255,255,0.12)'; c.lineWidth = 1;
  c.beginPath(); c.moveTo(28, 68); c.lineTo(W - 28, 68); c.stroke();
}

function drawKV(p, y, label, value, valueColor, small, maxLines = 2) {
  const c = p.c, W = p.cv.width;
  c.fillStyle = '#7f8aa0'; c.font = '700 17px sans-serif'; c.textBaseline = 'top';
  c.fillText(label, 30, y + 4);
  c.fillStyle = valueColor || '#f2efe9'; c.font = '700 24px sans-serif';
  const lines = wrapLines(c, value, W - 205, maxLines);
  for (const ln of lines) { c.fillText(ln, 168, y); y += 29; }
  if (small) {
    c.fillStyle = '#8b93a5'; c.font = '500 15px sans-serif';
    const sl = wrapLines(c, small, W - 205, 1);
    if (sl[0]) { c.fillText(sl[0], 168, y - 2); y += 20; }
  }
  return y + 12;
}

function stateText(s) {
  if (s.dead) return 'DEAD — ' + (s.deathCause || 'fatal injury');
  if (s.fatal) return 'ALIVE — fatal: ' + s.fatal.cause + ' (death in ' + s.fatal.remaining.toFixed(1) + ' s)';
  return 'ALIVE — ' + s.state + ' · blood ' + s.blood.toFixed(1) + ' L';
}

function fmtForce(n) { return n >= 1000 ? (n / 1000).toFixed(1) + ' kN' : Math.round(n) + ' N'; }
function drawDamageLines(p, y, dmg) {
  if (!dmg) return y;
  const c = p.c;
  c.fillStyle = 'rgba(255,255,255,0.10)'; c.fillRect(30, y - 12, 708, 1); y += 8;
  const lines = [];
  lines.push(['#ffb38a', dmg.weaponName + ' · ' + dmg.energyJ + ' J · ' + fmtForce(dmg.peakForceN) + ' peak · ' + dmg.contactMs + ' ms · ' + dmg.site]);
  if (dmg.bruise) {
    lines.push(['#c9a6ff', 'Bruise ' + dmg.grade + ' · ' + Math.round(dmg.bruise.radiusM * 2000) + ' mm ' + dmg.bruise.shape +
      (dmg.bruise.swellingM > 0.0005 ? ' · swell ' + (dmg.bruise.swellingM * 1000).toFixed(0) + ' mm' : '') +
      (dmg.bruise.depressionM > 0.0005 ? ' · dent ' + (dmg.bruise.depressionM * 1000).toFixed(0) + ' mm' : '')]);
  } else if (dmg.eyeSpared) {
    lines.push(['#9fb3c8', 'Eye area — no bruise, no swelling']);
  }
  if (dmg.laceration) lines.push(['#ff9a8a', (dmg.laceration.shape === 'slit' ? 'Slit cut ' : 'Split cut ') + Math.round(dmg.laceration.lengthM * 1000) + ' mm']);
  if (dmg.bleeding) {
    lines.push(['#ff5a52', dmg.bleeding.vessel + ' · ' + dmg.bleeding.rateMLs + ' mL/s' +
      ((dmg.bleeding.kind === 'arterial' || dmg.bleeding.kind === 'cardiac') ? ' · spurting, no clot' : (dmg.bleeding.clotsAtS ? ' · clots ~' + Math.round(dmg.bleeding.clotsAtS) + ' s' : ''))]);
  } else if (dmg.weapon === 'knife') {
    lines.push(['#9fb3c8', 'No bleeding']);
  }
  c.font = '600 17px sans-serif';
  for (const [col, txt] of lines) { c.fillStyle = col; const l = wrapLines(c, txt, 708, 1); if (l[0]) { c.fillText(l[0], 30, y); y += 22; } }
  return y + 6;
}

function renderReadout() {
  const p = readout;
  panelFrame(p, 'ANATOMY READOUT', 'FreeBuff Combat Core × Z-Anatomy');
  if (!actor) {
    p.c.fillStyle = '#c9d1de'; p.c.font = '600 22px sans-serif';
    p.c.fillText('Loading…', 30, 86);
    p.tex.needsUpdate = true;
    return;
  }
  const s = actor.snapshot();
  const rec = actor.lastRecord;
  let y = 84;
  const c = p.c;
  if (!rec) {
    c.fillStyle = '#c9d1de'; c.font = '600 22px sans-serif';
    for (const ln of ['No strike yet.', 'Right trigger: knife stab where you aim.', 'Left trigger: hammer blow. Real swings hit too.', 'Aim at the chest for the heart. Left Y: reset.']) {
      c.fillText(ln, 30, y); y += 31;
    }
  } else {
    y = drawKV(p, y, 'SURFACE', rec.surfaceLabel, '#f2efe9', formatCode(rec.surface));
    if (rec.organ) {
      y = drawKV(p, y, 'ORGAN', rec.organLabel + ' — ' + rec.organName, '#ffd166', formatCode(rec.organ));
      const rule = rec.organRule;
      if (rule) {
        if (rule.fatal != null) y = drawKV(p, y, 'EFFECT', 'FATAL — ' + rule.cause, '#ff5a52', 'death in ' + rule.fatal.toFixed(1) + ' s after the hit');
        else y = drawKV(p, y, 'EFFECT', 'INJURY — not fatal', '#7fe0a0', rule.note);
      }
      if (rec.otherOrgans && rec.otherOrgans.length) {
        c.fillStyle = '#9fb3c8'; c.font = '500 16px sans-serif';
        const txt = 'also cut: ' + rec.otherOrgans.map((o) => o.label + ' (' + o.organName + ')').join(', ');
        for (const ln of wrapLines(c, txt, 708, 2)) { c.fillText(ln, 30, y - 4); y += 19; }
        y += 6;
      }
    } else if (rec.zoneRule) {
      y = drawKV(p, y, 'ORGAN', rec.zoneRule.name, '#ffd166', 'no organ mesh in the blade path');
      y = drawKV(p, y, 'EFFECT', 'FATAL — ' + rec.zoneRule.cause, '#ff5a52', 'death in ' + rec.zoneRule.fatal + ' s; ' + rec.zoneRule.note);
    } else if (rec.type === 'hammer') {
      const o = rec.out || {};
      const tags = [rec.fracture ? 'FRACTURE ' + rec.fracture : '', rec.ko ? 'KNOCKOUT' : '', o.death ? 'DEATH' : ''].filter(Boolean).join(' · ');
      y = drawKV(p, y, 'IMPACT', 'Blunt hammer blow · ' + (o.impulse != null ? o.impulse.toFixed(0) : '?') + ' N·s', '#ffd166', tags || ('contact ' + (o.contactVelocity != null ? o.contactVelocity : rec.speed) + ' m/s · surface part only'));
    } else if (rec.type === 'stab') {
      y = drawKV(p, y, 'ORGAN', 'No organ reached', '#9fb3c8', 'the 30 cm blade stopped in muscle, bone or fat');
    } else {
      y = drawKV(p, y, 'IMPACT', 'Close-fist punch · ' + (rec.out && rec.out.impulse != null ? rec.out.impulse.toFixed(0) : '?') + ' N·s', '#9fb3c8', rec.ko ? 'KNOCKOUT' : '');
    }
    y = drawDamageLines(p, y, rec.damage);
    if (rec.teeth && rec.teeth.changed && rec.teeth.changed.length) {
      c.fillStyle = 'rgba(255,255,255,0.10)'; c.fillRect(30, y - 5, 708, 1); y += 10;
      c.fillStyle = '#ffe4c4'; c.font = '700 17px sans-serif';
      for (const ln of wrapLines(c, 'TEETH · ' + rec.teeth.text, 708, 2)) { c.fillText(ln, 30, y); y += 21; }
      y += 4;
    }
  }
  const col = s.dead ? '#ff5a52' : (s.fatal ? '#ffb020' : '#7fe0a0');
  y = drawKV(p, y, 'STATE', s.dead ? 'DEAD' : (s.fatal ? 'FATAL WOUND' : 'ALIVE'), col,
    s.dead ? ('cause: ' + (s.deathCause || 'fatal injury') + ' · ' + s.organsHit.length + ' organ wound(s)')
           : ('blood ' + s.blood.toFixed(1) + ' L · ' + s.state + (s.fatal ? ' · death in ' + s.fatal.remaining.toFixed(1) + ' s' : '') + (s.fractures.length ? ' · fracture ' + s.fractures.join(',') : '')));
  p.tex.needsUpdate = true;
}

function drawHelpPanel() {
  const p = helpPanel;
  panelFrame(p, 'CONTROLS', 'Z-Anatomy · Quest 3S');
  const c = p.c;
  const rows = [
    ['R TRIGGER', 'stab (knife in hand) · else punch'],
    ['L TRIGGER', 'hammer blow (hammer in hand)'],
    ['SWING', 'swings hit from any angle'],
    ['SQUEEZE', 'hold near a weapon: pick up · near him: grab'],
    ['', 'let go: drop / release him'],
    ['L Y', 'reset: him + weapons back to the start'],
    ['L MENU ≡', 'settings: hand damage on / off'],
    ['STICKS', 'L walk · R turn (smooth)'],
  ];
  let y = 82;
  for (const [k, v] of rows) {
    c.fillStyle = '#ffb38a'; c.font = '700 18px sans-serif'; c.fillText(k, 30, y);
    c.fillStyle = '#e8e6e1'; c.font = '500 19px sans-serif'; c.fillText(v, 190, y);
    y += 36;
  }
  c.fillStyle = '#8b93a5'; c.font = '500 16px sans-serif';
  c.fillText('Heart, brain, great vessels: fatal. Lungs, liver,', 30, y + 8);
  c.fillText('spleen, airway: fatal after a delay. Eyes: blind.', 30, y + 30);
  p.tex.needsUpdate = true;
}

// ------------------------------------------------------------------ settings menu (desktop DOM + VR world panel)
function drawSettingsPanel() {
  const p = settingsPanel, c = p.c, W = p.cv.width, H = p.cv.height;
  const on = !!settings.get('handDamage');
  panelFrame(p, 'SETTINGS', 'L MENU ≡  ·  quest 3s');
  const rHD = SETTINGS_RECTS.handDamage, rCL = SETTINGS_RECTS.clothing, rClose = SETTINGS_RECTS.close;
  const hoverClose = menuState.hover === 'close';
  const card = (r, id, title, l1, l2, state) => {
    const hov = menuState.hover === id;
    c.fillStyle = hov ? 'rgba(255, 179, 138, 0.16)' : 'rgba(255,255,255,0.045)';
    c.fillRect(r.x, r.y, r.w, r.h);
    c.strokeStyle = hov ? '#ffd166' : 'rgba(255,255,255,0.16)'; c.lineWidth = hov ? 3 : 1;
    c.strokeRect(r.x, r.y, r.w, r.h);
    c.textAlign = 'left'; c.textBaseline = 'top';
    c.fillStyle = '#f2efe9'; c.font = '700 26px sans-serif'; c.fillText(title, r.x + 24, r.y + 12);
    c.fillStyle = '#aab3c2'; c.font = '500 15px sans-serif';
    c.fillText(l1, r.x + 24, r.y + 46);
    c.fillText(l2, r.x + 24, r.y + 66);
    const px = r.x + r.w - 146, py = r.y + 14, pw = 122, ph = 68;
    c.fillStyle = state ? 'rgba(54, 132, 88, 0.92)' : 'rgba(128, 50, 44, 0.92)';
    c.fillRect(px, py, pw, ph);
    c.strokeStyle = state ? '#7fe0a0' : '#ff7a6a'; c.lineWidth = 2; c.strokeRect(px, py, pw, ph);
    c.fillStyle = state ? '#d8ffe6' : '#ffd0c8'; c.font = '800 32px sans-serif';
    c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText(state ? 'ON' : 'OFF', px + pw / 2, py + ph / 2 + 1);
    c.textAlign = 'left'; c.textBaseline = 'top';
  };
  card(rCL, 'clothing', 'CLOTHING', 'ON: hoodie + shorts on the NPC (they tear at the seams).', 'OFF: no clothes.', !!settings.get('clothing'));
  card(rHD, 'handDamage', 'HAND DAMAGE', 'ON: your hands take damage from strikes.', 'OFF: your hands take no damage.', on);
  // close button
  c.fillStyle = hoverClose ? 'rgba(255, 179, 138, 0.22)' : 'rgba(255,255,255,0.06)';
  c.fillRect(rClose.x, rClose.y, rClose.w, rClose.h);
  c.strokeStyle = hoverClose ? '#ffd166' : 'rgba(255,255,255,0.20)'; c.lineWidth = hoverClose ? 3 : 1;
  c.strokeRect(rClose.x, rClose.y, rClose.w, rClose.h);
  c.fillStyle = '#f2efe9'; c.font = '700 26px sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle';
  c.fillText('CLOSE', rClose.x + rClose.w / 2, rClose.y + rClose.h / 2 + 1);
  c.fillStyle = '#8b93a5'; c.font = '500 15px sans-serif';
  c.fillText('Aim with a controller. Press trigger to select.', W / 2, H - 24);
  c.textAlign = 'left'; c.textBaseline = 'top';
  // VR pointer dot
  if (menuState.pointer && Number.isFinite(menuState.pointer.px)) {
    c.beginPath(); c.arc(menuState.pointer.px, menuState.pointer.py, 11, 0, Math.PI * 2);
    c.fillStyle = 'rgba(255, 209, 102, 0.28)'; c.fill();
    c.strokeStyle = '#ffd166'; c.lineWidth = 2.5; c.stroke();
    c.beginPath(); c.arc(menuState.pointer.px, menuState.pointer.py, 3.5, 0, Math.PI * 2); c.fillStyle = '#fff'; c.fill();
  }
  p.tex.needsUpdate = true;
}

function renderSettingsMenu() {
  const on = !!settings.get('handDamage');
  if (settingsEl) settingsEl.classList.toggle('hidden', !(menuState.open && !xrActive));
  if (btnToggleHandDamage) {
    btnToggleHandDamage.textContent = on ? 'ON' : 'OFF';
    btnToggleHandDamage.classList.toggle('off', !on);
    btnToggleHandDamage.setAttribute('aria-pressed', String(on));
  }
  const cloth = !!settings.get('clothing');
  if (btnToggleClothing) {
    btnToggleClothing.textContent = cloth ? 'ON' : 'OFF';
    btnToggleClothing.classList.toggle('off', !cloth);
    btnToggleClothing.setAttribute('aria-pressed', String(cloth));
  }
  if (menuBtn) menuBtn.setAttribute('aria-expanded', String(menuState.open));
  if (settingsPanel) settingsPanel.mesh.visible = !!(menuState.open && xrActive);
  drawSettingsPanel();
}

function openSettingsMenu() {
  menuState.open = true; menuState.hover = null; menuState.pointer = null; menuState._lastPx = null; menuState._lastPy = null;
  renderSettingsMenu();
  flash('settings menu open');
  return menuState.open;
}
function closeSettingsMenu() {
  menuState.open = false; menuState.hover = null; menuState.pointer = null;
  if (menuLaser) menuLaser.visible = false;
  renderSettingsMenu();
  flash('settings menu closed');
  return menuState.open;
}
function toggleSettingsMenu() { return menuState.open ? closeSettingsMenu() : openSettingsMenu(); }

function setHandDamage(on) {
  settings.set('handDamage', !!on);
  renderSettingsMenu();
  updateStatus();
  flash('hand damage: ' + (settings.get('handDamage') ? 'ON' : 'OFF'));
  return settings.get('handDamage');
}
// v20 add-on clothing toggle (settings menu): hoodie + shorts on / off
function setClothing(on) {
  settings.set('clothing', !!on);
  if (actor && actor.setClothing) actor.setClothing(settings.get('clothing'));
  renderSettingsMenu();
  updateStatus();
  flash('clothing: ' + (settings.get('clothing') ? 'ON' : 'OFF'));
  return settings.get('clothing');
}
function setStrength(x) {
  settings.set('strengthModifier', x);
  handTrauma.setStrength(settings.get('strengthModifier'));
  if (actor) actor.setStrength(settings.get('strengthModifier'));
  if (handCombat) handCombat.setStrength(settings.get('strengthModifier'));
  renderSettingsMenu();
  updateStatus();
  return settings.get('strengthModifier');
}

function settingsPanelPoint(slot) {
  if (!slot || !slot.controller || !settingsPanel.mesh.visible) return null;
  settingsPanel.mesh.updateWorldMatrix(true, false);
  slot.controller.updateWorldMatrix(true, false);
  const o = new THREE.Vector3().setFromMatrixPosition(slot.controller.matrixWorld);
  const q = new THREE.Quaternion().setFromRotationMatrix(slot.controller.matrixWorld);
  const d = new THREE.Vector3(0, 0, -1).applyQuaternion(q).normalize();
  _menuRay.set(o, d); _menuRay.far = 8;
  const hit = _menuRay.intersectObject(settingsPanel.mesh, false)[0];
  if (!hit) return null;
  const local = settingsPanel.mesh.worldToLocal(hit.point.clone());
  const u = THREE.MathUtils.clamp(local.x / 0.64 + 0.5, 0, 1);
  const v = THREE.MathUtils.clamp(local.y / 0.40 + 0.5, 0, 1);
  const px = u * settingsPanel.cv.width, py = (1 - v) * settingsPanel.cv.height;
  let action = null;
  for (const [id, r] of Object.entries(SETTINGS_RECTS)) {
    if (px >= r.x && px <= r.x + r.w && py >= r.y && py <= r.y + r.h) { action = id; break; }
  }
  return { action, px, py, origin: o, point: hit.point.clone() };
}

function updateSettingsMenuPointer() {
  if (!menuState.open || !xrActive) {
    if (menuLaser) menuLaser.visible = false;
    return;
  }
  let best = null;
  for (const s of slots) {
    if (!s.connected) continue;
    const p = settingsPanelPoint(s);
    if (p) { best = p; if (p.action) break; }
  }
  if (menuLaser) {
    if (best) {
      const pos = menuLaser.geometry.attributes.position;
      pos.setXYZ(0, best.origin.x, best.origin.y, best.origin.z);
      pos.setXYZ(1, best.point.x, best.point.y, best.point.z);
      pos.needsUpdate = true; menuLaser.visible = true;
    } else menuLaser.visible = false;
  }
  const prev = menuState.pointer;
  const next = best ? { px: +best.px.toFixed(1), py: +best.py.toFixed(1), action: best.action } : null;
  const changed = (!prev) !== (!next) || (prev && next && (prev.action !== next.action || Math.abs(prev.px - next.px) > 1.5 || Math.abs(prev.py - next.py) > 1.5));
  if (changed) {
    menuState.pointer = next;
    menuState.hover = next && next.action ? next.action : null;
    drawSettingsPanel();
  }
}

function handleMenuSelect(slot) {
  if (!menuState.open) return false;
  const hit = settingsPanelPoint(slot);
  const action = hit && hit.action ? hit.action : null;
  if (action === 'clothing') setClothing(!settings.get('clothing'));
  else if (action === 'handDamage') setHandDamage(!settings.get('handDamage'));
  else if (action === 'close') closeSettingsMenu();
  return true;
}

// ------------------------------------------------------------------ HUD (desktop DOM)
function escapeHtml(s) {
  return String(s).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
}
function renderHud() {
  if (!actor) { hudEl.innerHTML = 'loading…'; return; }
  const s = actor.snapshot();
  const rec = actor.lastRecord;
  let html = '';
  if (rec) {
    html += `<div class="lbl">SURFACE · <span class="dim">${escapeHtml(rec.regionName || '')}</span></div><div class="val">${escapeHtml(rec.surfaceLabel)}</div>`;
    const code = formatCode(rec.surface);
    if (code) html += `<div class="code">${escapeHtml(code)}</div>`;
    if (rec.organ) {
      html += `<div class="lbl">ORGAN</div><div class="val hi">${escapeHtml(rec.organLabel)} — ${escapeHtml(rec.organName)}</div>`;
      const oc = formatCode(rec.organ); if (oc) html += `<div class="code">${escapeHtml(oc)}</div>`;
      const rule = rec.organRule;
      if (rule) html += `<div class="eff ${rule.fatal != null ? 'bad' : 'ok'}">${rule.fatal != null ? 'FATAL — ' + escapeHtml(rule.cause) + ' (death in ' + rule.fatal.toFixed(1) + ' s)' : 'INJURY — ' + escapeHtml(rule.note)}</div>`;
      if (rec.otherOrgans && rec.otherOrgans.length) html += `<div class="code">also cut: ${escapeHtml(rec.otherOrgans.map((o) => o.label + ' (' + o.organName + ')').join(', '))}</div>`;
    } else if (rec.zoneRule) {
      html += `<div class="lbl">ORGAN</div><div class="val hi">${escapeHtml(rec.zoneRule.name)}</div><div class="eff bad">FATAL — ${escapeHtml(rec.zoneRule.cause)} (death in ${rec.zoneRule.fatal} s)</div>`;
    } else if (rec.type === 'hammer') {
      const o = rec.out || {};
      html += `<div class="lbl">HAMMER IMPACT</div><div class="val">${(o.impulse != null ? o.impulse.toFixed(0) : '?')} N·s · contact ${o.contactVelocity != null ? o.contactVelocity : rec.speed} m/s${rec.ko ? ' · <b>KNOCKOUT</b>' : ''}${rec.fracture ? ' · <b>FRACTURE ' + escapeHtml(rec.fracture) + '</b>' : ''}${o.death ? ' · <b>DEATH</b>' : ''}</div>`;
    } else if (rec.type === 'stab') {
      html += `<div class="lbl">ORGAN</div><div class="val dim">No organ reached — the blade stopped in tissue</div>`;
    } else {
      html += `<div class="lbl">PUNCH</div><div class="val">${rec.out && rec.out.impulse != null ? rec.out.impulse.toFixed(0) : '?'} N·s${rec.ko ? ' · KNOCKOUT' : ''}</div>`;
    }
    if (rec.damage) {
      const d = rec.damage;
      html += `<div class="lbl">TRAUMA</div><div class="val">${escapeHtml(d.weaponName)} · ${d.energyJ} J · ${fmtForce(d.peakForceN)} · ${d.contactMs} ms</div>`;
      if (d.bruise) {
        html += `<div class="val" style="color:#c9a6ff">Bruise ${escapeHtml(d.grade)} · ${Math.round(d.bruise.radiusM * 2000)} mm ${escapeHtml(d.bruise.shape)}` +
          (d.bruise.swellingM > 0.0005 ? ` · swell ${(d.bruise.swellingM * 1000).toFixed(0)} mm` : '') +
          (d.bruise.depressionM > 0.0005 ? ` · dent ${(d.bruise.depressionM * 1000).toFixed(0)} mm` : '') + `</div>`;
      } else if (d.eyeSpared) {
        html += `<div class="val dim">Eye area — no bruise, no swelling</div>`;
      }
      if (d.laceration) html += `<div class="val" style="color:#ff9a8a">${d.laceration.shape === 'slit' ? 'Slit cut' : 'Split cut'} ${Math.round(d.laceration.lengthM * 1000)} mm</div>`;
      if (d.bleeding) {
        html += `<div class="val" style="color:#ff5a52">${escapeHtml(d.bleeding.vessel)} · ${d.bleeding.rateMLs} mL/s` +
          ((d.bleeding.kind === 'arterial' || d.bleeding.kind === 'cardiac') ? ' · spurting, no clot' : (d.bleeding.clotsAtS ? ` · clots ~${Math.round(d.bleeding.clotsAtS)} s` : '')) + `</div>`;
      }
    }
    if (rec.teeth && rec.teeth.changed && rec.teeth.changed.length) {
      html += `<div class="lbl">TEETH</div><div class="val" style="color:#ffe4c4">${escapeHtml(rec.teeth.text)}</div>`;
    }
  } else {
    const rw0 = rightSlot().weaponName, lw0 = (leftSlot() || {}).weaponName || 'fist';
    html += `<div class="lbl">READOUT</div><div class="val dim">No strike yet. Hands: R ${rw0 === 'fist' ? 'bare fist' : rw0} · L ${lw0 === 'fist' ? 'bare fist' : lw0}. The knife and hammer lie on the floor by the door &mdash; click them to pick them up.</div>`;
  }
  html += `<div class="state ${s.dead ? 'bad' : (s.fatal ? 'warn' : 'ok')}">${s.dead ? 'DEAD — ' + escapeHtml(s.deathCause || 'fatal injury') : (s.fatal ? 'FATAL WOUND — ' + escapeHtml(s.fatal.cause) + ' · death in ' + s.fatal.remaining.toFixed(1) + ' s' : 'ALIVE · ' + s.state + ' · blood ' + s.blood.toFixed(1) + ' L')}</div>`;
  if (s.teethDetail) html += `<div class="code">teeth ${s.teethDetail.present}/${s.teethDetail.total} present · ${s.teethDetail.missing} knocked out · ${s.teethDetail.shattered} shattered</div>`;
  if (s.organsHit.length) html += `<div class="code">organs hit: ${escapeHtml(s.organsHit.join(' · '))}</div>`;
  if (s.bruises.length || (s.wounds && s.wounds.wounds.length)) {
    const parts = [];
    if (s.bruises.length) parts.push(s.bruises.length + ' bruise' + (s.bruises.length > 1 ? 's' : '') + ' (' + s.bruises.map((b) => b.stage).join(', ') + ')');
    if (s.wounds && s.wounds.wounds.length) parts.push('blood out ' + s.wounds.emittedML.toFixed(1) + ' mL');
    html += `<div class="code">${escapeHtml(parts.join(' · '))}</div>`;
  }
  hudEl.innerHTML = html;
}

function updateHelpDom() {
  helpEl.innerHTML =
    `<kbd>Click</kbd> weapon on the floor: pick up · else: stab with R-hand knife / punch<br>` +
    `<kbd>Shift</kbd>+<kbd>Click</kbd> / <kbd>Right-click</kbd> L hand: hammer blow / stab / punch<br>` +
    `<kbd>Middle-click</kbd> / <kbd>F</kbd> bare-fist punch<br>` +
    `<kbd>R</kbd> reset (NPC + weapons back to the start)<br>` +
    `<kbd>K</kbd> knockdown · <kbd>H</kbd> head → concrete<br>` +
    `<kbd>T</kbd> grab chest &amp; toss him across the cell<br>` +
    `<span class="dim">VR grip is hold-to-hold (like BONELAB): hold it near a floor weapon = pick it up, let go = drop it · hold it near him = grab / lift / slam / throw, let go = release · swings and weapon swings hit from any angle · an empty hand is a bare fist · <b>left controller Y = reset</b> · no X-ray toggle</span><br>` +
    `<kbd>G</kbd> knife grip: forward / reverse · <kbd>C</kbd> height calibration<br>` +
    `<kbd>M</kbd> / <kbd>≡</kbd> settings menu — hand damage ${settings.get('handDamage') ? '<b>(ON)</b>' : '(OFF)'}<br>` +
    `<span class="dim">drag: orbit · wheel: zoom</span>`;
}

function updateStatus() {
  if (!actor) { statusEl.textContent = 'loading…'; return; }
  const s = actor.snapshot();
  statusEl.textContent =
    `${s.dead ? 'DEAD' : s.state.toUpperCase()} · phase ${s.phase} · pain ${s.pain} · conc ${s.conc} · blood ${s.blood} L · organs ${s.organsHit.length}` +
    (s.fatal ? ` · fatal ${s.fatal.cause} in ${s.fatal.remaining.toFixed(1)} s` : '') +
    (s.fractures.length ? ` · fractures [${s.fractures.join(',')}]` : '') +
    (s.wounds ? ` · bleed ${s.wounds.totalRateMLs} mL/s · lost ${s.wounds.emittedML} mL` : '') +
    (s.bruises.length ? ` · bruises ${s.bruises.length}` : '') +
    (s.teethDetail ? ` · teeth ${s.teethDetail.present}/${s.teethDetail.total}` : '') +
    ` · hand dmg ${settings.get('handDamage') ? 'ON' : 'off'}` +
    ` · hands R:${rightSlot().weaponName} L:${(leftSlot() || {}).weaponName || 'fist'}` +
    ` · ${s.grip || 'forward'} grip · eye ${calibration.eyeHeightM.toFixed(2)} m (x${calibration.scale.toFixed(2)})` +
    ` · ${fps} fps` + (xrActive ? ' · VR' : '') + (paused ? ' · PAUSED (calibration)' : '');
}

// ------------------------------------------------------------------ start / audio
function makeAudio() {
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    if (!audioRef.ctx) audioRef.ctx = new AC();
    if (audioRef.ctx.state === 'suspended') audioRef.ctx.resume();
    if (actor && actor.organPull) actor.organPull.setCtx(audioRef.ctx);
    // v25: real-recording combat sound director (voices + sfx) shares this context
    if (actor && actor.sound) { actor.sound.setCtx(audioRef.ctx); actor.sound.load(); }
    return audioRef.ctx;
  } catch (e) { return null; }
}

function ensureStarted(ctx = null) {
  if (started) return actor;
  if (!npcGltf || !anatomy) throw new Error('assets are not loaded yet');
  started = true;
  try {
    actor = new NpcActor({
      RAPIER, world, scene, gltf: npcGltf, floorY, raycast: cellRaycast,
      ctx, anatomy, lethal: true, floorBlood: cellFloorBlood, cushionWalls: CELL_WALLS
    });
  } catch (e) { started = false; window.__bootError = String(e && e.stack || e); throw e; }
  actor.setStrength(settings.get('strengthModifier'));
  // v25: load the recorded impacts + vocal reactions (manifest + decode) as soon as the actor exists
  if (actor.sound) { actor.sound.setCtx(ctx || audioRef.ctx || null); actor.sound.load(); }
  if (actor.setClothing) actor.setClothing(settings.get('clothing'));
  handTrauma.setEnabled(settings.get('handDamage'));
  handTrauma.setStrength(settings.get('strengthModifier'));
  actor.onRecord = () => { renderReadout(); renderHud(); updateStatus(); };
  actor.onDeath = () => { renderReadout(); renderHud(); updateStatus(); };
  // v16: iris discs bound to the Head bone (look at the viewer, glance at a picked-up weapon)
  gaze = new NpcGaze(actor); scene.add(gaze.group);
  // v21: pain / terror face overlay (raised brows + screaming mouth), read by actor.organPull terror/pain
  face = new NpcFace(actor); scene.add(face.group);
  // v18: the wobble campus school hands, attached to the NPC's own hand bones
  // v20: the NPC now wears the add-on's own (breakable) fingers, so the school hands stay only
  // on the PLAYER. npcHands stays null; the NPC finger parts are handled by actor._fingerHit / fingerState.
  // if (schoolHandGltf) { npcHands = createSchoolHands(THREE, actor, schoolHandGltf); actor.npcHands = npcHands; }
  // player's hands: any-angle fist strikes, pushes and the grab / pick-up / throw physics
  handCombat = new HandCombat({
    actor, world, RAPIER, camera,
    getHand: getHandPose,
    isXR: () => xrActive,
    getPlayerYaw: () => player.rotation.y,
    onHaptic: hapticHand,
    onFlash: (m) => flash(m),
    onStrike: (rec, k) => recordHandStrike(rec, k),
    applyOffset: applyPlayerOffset
  });
  handCombat.setStrength(settings.get('strengthModifier'));
  // v21: organ pulling reads the tracked hand positions from HandCombat and uses the audio context
  actor.organPull.getHand = (k) => { const h = handCombat && handCombat.h[k]; return h && h.active ? { pos: { x: h.pos.x, y: h.pos.y, z: h.pos.z }, weapon: h.weapon } : null; };
  actor.organPull.setCtx(ctx || audioRef.ctx || null);
  actor.organPull.onEvent = (ev) => { if (ev.type === 'organ-out' && typeof flash === 'function') flash((ev.name || ev.organ || 'organ') + ' PULLED OUT'); renderReadout(); updateStatus(); };
  if (actor.behaviour) {
    actor.behaviour.setPlayerSource(() => handCombat.playerInfo());
    actor.behaviour.setOnPlayerHit((h) => {
      if (!h) return;
      if (h.blocked) { handCombat.playerBlocked(h.power || 1); flash('BLOCKED'); return; }
      handCombat.playerHit(h.at, h.power || 1);
      flash('HIT: ' + String(h.type || 'punch').toUpperCase());
    });
  }
  actor.onEvent = (ev) => {
    if (ev.type === 'reset') { if (handCombat) handCombat.reset(); handTrauma.clearAll(); if (gaze) { gaze.reset(); gaze.setWide(0); } if (face) { face.terror = 0; face.pain = 0; face.open = 0; } v16.sweat = 0; v16.prevW.L = 'fist'; v16.prevW.R = 'fist'; renderReadout(); renderHud(); updateStatus(); }
  };
  drawHelpPanel();
  updateHelpDom();
  renderReadout();
  renderHud();
  updateStatus();
  window.__ready = true;
  window.dispatchEvent(new Event('game-ready'));
  return actor;
}

function hideOverlay() { overlayEl.classList.add('hidden'); }
function showOverlay() { overlayEl.classList.remove('hidden'); }

function onDesktopStart() {
  const ctx = makeAudio();
  ensureStarted(ctx);
  desktopActive = true;
  hideOverlay();
  applyCamera();
  renderReadout();
  calibration.beginPass({ mode: 'desktop', durationS: 0.8 });   // background pass: desktop uses the defaults
}

async function onVRStart() {
  if (!navigator.xr) { ovStatus.textContent = 'WebXR is not available in this browser.'; return; }
  let session;
  try {
    // requestSession must be called directly from the click gesture
    session = await navigator.xr.requestSession('immersive-vr', {
      optionalFeatures: ['local-floor', 'bounded-floor', 'hand-tracking']
    });
  } catch (err) {
    ovStatus.textContent = 'VR could not start: ' + (err && err.message ? err.message : err);
    return;
  }
  const ctx = makeAudio();
  ensureStarted(ctx);
  hideOverlay();
  desktopActive = false;
  // move the camera + controllers under the player rig (feet at PLAYER_SPAWN)
  player.position.set(PLAYER_SPAWN.x, 0, PLAYER_SPAWN.z);
  player.rotation.set(0, 0, 0);
  player.add(camera);
  camera.position.set(0, 0, 0);
  camera.rotation.set(0, 0, 0);
  xrActive = true;
  renderSettingsMenu();
  for (const s of slots) s.grip.visible = true;
  player.updateMatrixWorld(true);
  for (const s of slots) { s.prev.set(0, 0, 0); }
  try {
    await renderer.xr.setSession(session);
  } catch (err) {
    ovStatus.textContent = 'VR session failed: ' + (err && err.message ? err.message : err);
    xrActive = false;
    return;
  }
  // startup calibration pass: measures eye height + arm span over CAL_PASS_S seconds
  calibration.beginPass({ mode: 'xr', durationS: CAL_PASS_S });
  session.addEventListener('end', () => {
    xrActive = false;
    player.remove(camera);
    scene.add(camera);
    player.position.set(0, 0, 0);
    player.rotation.set(0, 0, 0);
    for (const s of slots) { s.grip.visible = false; s.connected = false; s.gripHold = false; }
    resetLocomotionVelocities();
    desktopActive = true;
    orbit.yaw = 0.10; orbit.pitch = 0.10; orbit.radius = 2.50; applyCamera();
    renderSettingsMenu();
    showOverlay();
    btnVR.textContent = 'RE-ENTER VR';
    ovStatus.textContent = 'VR session ended.';
  });
}

// ------------------------------------------------------------------ desktop input
const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
let drag = null;
const canvasActive = () => started && !xrActive && !overlayEl.classList.contains('hidden') === false;

function screenRay(clientX, clientY) {
  const r = canvas.getBoundingClientRect();
  pointer.x = ((clientX - r.left) / r.width) * 2 - 1;
  pointer.y = -((clientY - r.top) / r.height) * 2 + 1;
  raycaster.setFromCamera(pointer, camera);
  return raycaster;
}

function stabAtScreen(clientX, clientY, { speed = 4.6, bladeLength = 0.30 } = {}) {
  if (!actor || actor.dead) return null;
  const rc = screenRay(clientX, clientY);
  const o = rc.ray.origin.clone(); const d = rc.ray.direction.clone();
  sideToggle = sideToggle === 'R' ? 'L' : 'R';
  const rec = actor.stabRay(o, d, { reach: 9, bladeLength, speed, handSide: sideToggle });
  recordHandStrike(rec, sideToggle);
  return rec;
}

function hammerAtScreen(clientX, clientY, { speed = 7.5 } = {}) {
  if (!actor) return null;
  const rc = screenRay(clientX, clientY);
  const o = rc.ray.origin.clone(); const d = rc.ray.direction.clone();
  const rec = actor.hammerRay(o, d, { reach: 9, speed, handSide: 'L' });
  recordHandStrike(rec, 'L');
  return rec;
}

function punchAtScreen(clientX, clientY, { speed = 7.0 } = {}) {
  if (!actor || actor.dead) return null;
  const rc = screenRay(clientX, clientY);
  const o = rc.ray.origin.clone(); const d = rc.ray.direction.clone();
  sideToggle = sideToggle === 'R' ? 'L' : 'R';
  const rec = actor.punchRay(o, d, { reach: 9, speed, handSide: sideToggle });
  recordHandStrike(rec, sideToggle);
  return rec;
}

// desktop pick-up: click a loose weapon on the floor. Knife goes to the right hand, hammer
// to the left hand (if that hand is busy, the other free hand, else the same hand).
function desktopPickupAtScreen(clientX, clientY) {
  const rc = screenRay(clientX, clientY);
  let best = null;
  for (const id of ['knife', 'hammer']) {
    const w = weapons[id];
    if (!w || !w.inner || w.held || !w.holder || !w.holder.visible) continue;
    const hits = rc.intersectObject(w.holder, true);
    if (hits.length && (!best || hits[0].distance < best.d)) best = { w, d: hits[0].distance };
  }
  if (!best) return null;
  const want = best.w.id === 'knife' ? rightSlot() : leftSlot();
  const slot = (want && !want.weaponId) ? want : (slots.find((s) => !s.weaponId) || want || rightSlot());
  holdWeapon(best.w, slot);
  haptic(slot, 0.35, 35);
  syncHandPoses();
  renderReadout();
  updateStatus();
  return best.w.id;
}
// desktop left click: stab if the right hand holds the knife, hammer blow if it holds the
// hammer, else a bare-fist punch
function desktopPrimaryAtScreen(x, y) {
  const rw = rightSlot().weaponName;
  if (rw === 'knife') return stabAtScreen(x, y);
  if (rw === 'hammer') return hammerAtScreen(x, y);
  return punchAtScreen(x, y);
}
// desktop shift / right click: the left hand: hammer blow, knife stab, else bare fist
function desktopSecondaryAtScreen(x, y) {
  const ls = leftSlot();
  const lw = ls ? ls.weaponName : 'fist';
  if (lw === 'hammer') return hammerAtScreen(x, y);
  if (lw === 'knife') return stabAtScreen(x, y);
  return punchAtScreen(x, y);
}

// Grab the NPC by the chest, lift him and throw him across the cell (DOPAMINE throw physics).
// Direction: toward the room centre (so the far wall cushion stops him); if he is already
// near the centre, toward the door wall (-Z is the back wall at spawn).
function tossNpc(opts = {}) {
  if (!actor || actor.dead) return null;
  const rig = actor.rig, doll = rig.doll, B = doll.bodies;
  const pel = B.get('pelvis').rb.translation();
  let dx = -pel.x, dz = -pel.z;
  const dl = Math.hypot(dx, dz);
  if (dl < 0.35) { dx = 0; dz = -1; } else { dx /= dl; dz /= dl; }
  const speed = clampNum(+opts.speed || 5.4, 2.5, 7.0);
  const strength = clampNum(+opts.strength || 3.0, 1.0, 3.0);
  const chest0 = B.get('chest').rb.translation();
  const dur = Math.max(0.12, +opts.liftS || 0.36), steps = 15;
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    rig.grab('chest', {
      x: chest0.x + dx * 0.3 * t, y: chest0.y + 0.34 * t, z: chest0.z + dz * 0.3 * t
    }, { strength, vel: { x: dx * 1.2 * t, y: 1.4 * t, z: dz * 1.2 * t } });
    actor.update(dur / steps);
  }
  const preRel = { grabbed: !!doll.S.grabbed, held: !!doll.S.held, lifted: !!doll.S.lifted, y: +B.get('pelvis').rb.translation().y.toFixed(2) };
  const released = rig.release('chest', { x: dx * speed, y: 1.15, z: dz * speed });
  updateStatus();
  return { released, dir: { x: +dx.toFixed(2), z: +dz.toFixed(2) }, speed, preRel, state: rig.state, phase: doll.S.phase, mode: 'grab + toss' };
}

// Sustained chest shove toward the room centre (DOPAMINE shove physics: balance loss + steps).
function shoveNpc(opts = {}) {
  if (!actor || actor.dead) return null;
  const rig = actor.rig, doll = rig.doll;
  const pel = doll.bodies.get('pelvis').rb.translation();
  let dx = -pel.x, dz = -pel.z;
  const dl = Math.hypot(dx, dz);
  if (dl < 0.35) { dx = 0; dz = -1; } else { dx /= dl; dz /= dl; }
  const forceN = clampNum(+opts.forceN || 480, 60, 900);
  const sec = clampNum(+opts.sec || 0.8, 0.05, 3.0);
  const h = 0.02, n = Math.max(1, Math.round(sec / h));
  let J = 0;
  for (let i = 0; i < n; i++) {
    J += rig.shove({ part: 'chest', dir: { x: dx, y: 0, z: dz }, forceN });
    actor.update(h);
  }
  updateStatus();
  return { impulse: +J.toFixed(1), forceN, dir: { x: +dx.toFixed(2), z: +dz.toFixed(2) }, state: rig.state, phase: doll.S.phase, balance: +(doll.S.balance || 0).toFixed(2), tilt: +(doll.S.tilt || 0).toFixed(2) };
}
function clampNum(v, a, b) { return v < a ? a : v > b ? b : v; }

const lastPointer = { x: window.innerWidth / 2, y: window.innerHeight / 2 };
canvas.addEventListener('contextmenu', (e) => e.preventDefault());
canvas.addEventListener('pointerdown', (e) => {
  if (!started || xrActive) return;
  lastPointer.x = e.clientX; lastPointer.y = e.clientY;
  drag = { x: e.clientX, y: e.clientY, moved: 0, button: e.button, shift: e.shiftKey };
  try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
});
canvas.addEventListener('pointermove', (e) => {
  lastPointer.x = e.clientX; lastPointer.y = e.clientY;
  if (!drag || xrActive) return;
  const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
  drag.x = e.clientX; drag.y = e.clientY;
  drag.moved += Math.abs(dx) + Math.abs(dy);
  if (drag.moved > 5) {
    orbit.yaw -= dx * 0.006;
    orbit.pitch = Math.max(-0.35, Math.min(1.05, orbit.pitch + dy * 0.005));
    applyCamera();
  }
});
canvas.addEventListener('pointerup', (e) => {
  if (!drag) return;
  const d = drag; drag = null;
  if (xrActive || d.moved > 5 || !started) return;
  // a click on a loose weapon on the floor picks it up
  if (d.button === 0 || d.button === 2) { if (desktopPickupAtScreen(e.clientX, e.clientY)) return; }
  if (d.button === 1) punchAtScreen(e.clientX, e.clientY);
  else if (d.button === 0 && !d.shift) desktopPrimaryAtScreen(e.clientX, e.clientY);
  else if (d.button === 0 || d.button === 2) desktopSecondaryAtScreen(e.clientX, e.clientY);
});
canvas.addEventListener('wheel', (e) => {
  if (xrActive) return;
  orbit.radius = Math.max(0.9, Math.min(4.2, orbit.radius + e.deltaY * 0.0016));
  applyCamera();
  e.preventDefault();
}, { passive: false });

window.addEventListener('keydown', (e) => {
  if (!started) return;
  const k = e.key.toLowerCase();
  if (k === 'm') { toggleSettingsMenu(); return; }
  if (k === 'escape') { if (menuState.open) closeSettingsMenu(); else if (calibPaused) closePauseCalibration(); return; }
  if (menuState.open) return;
  if (k === 'r') { resetAll('R'); }
  else if (k === 'f') { punchAtScreen(lastPointer.x, lastPointer.y); }
  else if (k === 'k') { actor.rig.knockdown(4.0, { cause: 'test' }); flash('knockdown 4 s'); }
  else if (k === 'h') { actor.rig.applySurfaceImpact({ part: 'head', speedDrop: 4.6, surface: 'concrete', dir: { x: 0, y: 1, z: 0 } }); flash('head → concrete 4.6 m/s'); }
  else if (k === 't') { const r = tossNpc(); flash(r ? ('tossed ' + (r.mode || 'across the cell')) : 'toss failed'); updateStatus(); }
  else if (k === 'g') { const g = actor.toggleKnifeGrip(); flash('knife grip: ' + g.knife + ' (' + g.label + ')'); updateStatus(); }
  else if (k === 'c') { if (calibPaused) closePauseCalibration(); else openPauseCalibration(); }
  else if (k === 'enter' && calibPaused) { closePauseCalibration(); }
});
function flash(msg) { statusEl.dataset.flash = msg; }
// Full scene reset: NPC back to his spawn (alive, unhurt), weapons back on the floor by the door,
// loose hands released. Used by the desktop R key, the VR left-controller Y button and the API.
function resetAll(source) {
  if (handCombat) handCombat.reset();
  if (actor) actor.reset();
  if (gaze) { gaze.reset(); gaze.setWide(0); }
  if (face) { face.terror = 0; face.pain = 0; face.open = 0; }
  v16.sweat = 0; v16.near = false; v16.prevW.L = 'fist'; v16.prevW.R = 'fist';
  if (weapons.knife && weapons.knife.inner) resetWeapons();
  resetWeaponTrails();
  resetLocomotionVelocities();
  resetLatch = true;            // if called from the Y button, wait for the button release
  renderReadout(); renderHud(); updateStatus(); drawHelpPanel();
  if (source) flash('reset');
  return { ok: true, source: source || 'api', weapons: weaponsState() };
}

// ------------------------------------------------------------------ height calibration pass
function updateCalibOverlay() {
  if (!calibBody) return;
  const s = calibration.summary(), p = s.pass;
  const live = p ? (p.liveEyeM != null ? p.liveEyeM.toFixed(2) + ' m' : '—') : s.eyeHeightM.toFixed(2) + ' m';
  const span = p ? (p.maxSpanM != null ? p.maxSpanM.toFixed(2) + ' m' : '—') : s.armSpanM.toFixed(2) + ' m';
  calibBody.innerHTML =
    `<div class="calib-row"><span>${p ? 'STATUS' : 'RESULT'}</span><b>${p ? 'measuring… ' + p.t.toFixed(1) + ' / ' + p.durationS.toFixed(1) + ' s' : (s.source === 'measured' ? 'measured' : s.source)}</b></div>` +
    `<div class="calib-row"><span>EYE HEIGHT</span><b>${live}</b></div>` +
    `<div class="calib-row"><span>ARM SPAN</span><b>${span}</b></div>` +
    `<div class="calib-row"><span>SCALE</span><b>${s.scale.toFixed(2)}× (stature ${s.statureM.toFixed(2)} m)</b></div>` +
    `<div class="calib-row"><span>REACH</span><b>knife ${s.reach.knife.toFixed(2)} m · fist ${s.reach.fist.toFixed(2)} m · hammer ${s.reach.hammer.toFixed(2)} m</b></div>` +
    `<div class="calib-row"><span>GRAB / MOVE</span><b>${s.grabDistanceM.toFixed(2)} m · ${s.moveSpeedMps.toFixed(2)} m/s · NPC stand-off ${s.npcDistM.toFixed(2)} m</b></div>` +
    `<div class="calib-row"><span>NPC</span><b>${s.npc.heightM.toFixed(2)} m fixed · ${(s.npc.grabToNpcHeight * 100).toFixed(0)} % of NPC height</b></div>` +
    `<p class="fine">${p ? (xrActive ? 'Stand straight and extend both arms. The pass ends by itself.' : 'No headset in desktop mode: defaults are used. Press C or Done to close.') : 'Calibration stored. Press C to run it again.'}</p>`;
}

function openPauseCalibration() {
  paused = true; calibPaused = true;
  calibration.beginPass({ mode: xrActive ? 'xr' : 'desktop', durationS: xrActive ? CAL_PASS_S : 0.8 });
  if (calibEl) calibEl.classList.remove('hidden');
  updateCalibOverlay();
  updateStatus();
}
function closePauseCalibration() {
  if (calibration.pass) calibration.endPass();
  paused = false; calibPaused = false;
  if (calibEl) calibEl.classList.add('hidden');
  updateCalibOverlay();
  updateStatus();
  flash('calibration: ' + calibration.text());
}

// Feed one frame into the active calibration pass. `data` lets tests inject samples.
function sampleCalibration(dt, data = null) {
  const p = calibration.pass;
  if (!p) return calibration.summary();
  let eye = null, left = null, right = null;
  if (data) {
    eye = data.eyeHeightM != null ? +data.eyeHeightM : null;
    left = data.left || null; right = data.right || null;
  } else if (xrActive) {
    camera.getWorldPosition(_cv); eye = _cv.y;                      // local-floor: head height above the floor
    const a = slots[0], b = slots[1];
    if (a && b && a.connected && b.connected) {
      a.grip.getWorldPosition(_cl); b.grip.getWorldPosition(_cr);
      left = _cl; right = _cr;
    }
  }
  const res = calibration.samplePass(dt, { eyeHeightM: eye, left, right });
  if (res) {
    if (calibPaused) {
      calibPaused = false; paused = false;
      if (calibEl) calibEl.classList.add('hidden');
    }
    updateCalibOverlay();
    updateStatus();
    flash('calibrated: ' + calibration.text());
  } else updateCalibOverlay();
  return calibration.summary();
}

function updateCalibrationPass(dt) {
  if (!calibration.pass) return;
  if (xrActive || calibPaused || (calibration.pass && calibration.pass.mode === 'desktop')) sampleCalibration(dt, null);
}

if (btnCalibDone) btnCalibDone.addEventListener('click', () => closePauseCalibration());
if (menuBtn) menuBtn.addEventListener('click', () => toggleSettingsMenu());
if (btnToggleHandDamage) btnToggleHandDamage.addEventListener('click', () => setHandDamage(!settings.get('handDamage')));
if (btnToggleClothing) btnToggleClothing.addEventListener('click', () => setClothing(!settings.get('clothing')));
if (btnSettingsClose) btnSettingsClose.addEventListener('click', () => closeSettingsMenu());

// ------------------------------------------------------------------ boot
const loader = new GLTFLoader();
async function boot() {
  await RAPIER.init();
  world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  world.timestep = core.FIXED_DT;
  const groundBody = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, -0.05, 0));
  world.createCollider(RAPIER.ColliderDesc.cuboid(30, 0.05, 30).setFriction(0.94).setRestitution(0.01), groundBody);

  const A = './assets/';
  // v19: the NPC is the new rigged, multi-layer anatomy dummy (npc_dummy.glb, baked by
  // work/v19_bake_dummy.py from anatomy_dummy_rig_ready.glb): NPC_Skin (skin), NPC_Fat (fat),
  // NPC_Body (muscles, hit mesh), NPC_Skeleton (skeleton) and NPC_Organs (organs), all on the
  // same 15-bone combat-core skeleton, with their own anatomy tables (npc_dummy_*.json/bin).
  const [cellGltf, nGltf, hGltf, sGltf, anat, rigMeta] = await Promise.all([
    loader.loadAsync(A + 'padded_cell_quest.glb'),
    loader.loadAsync(A + 'npc_dummy.glb'),
    loader.loadAsync(A + 'hammer_quest.glb'),
    loader.loadAsync(A + 'school_hand.glb'),
    loadAnatomy(A, 'npc_dummy_'),
    fetch(A + 'npc_rig_meta.json').then((r) => r.json())
  ]);
  schoolHandGltf = sGltf;
  // v18b: the same school hand.glb is THE PLAYER's hands too: one PlayerHand per controller
  // grip (rigHand mount, school CURL / applyCurlTo). Bound to the grips now; the grips stay
  // hidden until a controller connects in VR.
  hands.R = new PlayerHand(THREE, sGltf, 'R');
  hands.L = new PlayerHand(THREE, sGltf, 'L');
  handTrauma.hands = hands;
  for (const s of slots) bindHandToSlot(s);
  // v19: the dummy GLB already carries all five layers on one shared skeleton; the old
  // Z-Anatomy merge + separate solid-skin GLB steps are not used any more (the old assets stay in
  // assets/ for reference).
  npcGltf = nGltf;
  anatomy = anat;
  window.__anatomy = anat;

  // cell
  cellRoot = cellGltf.scene;
  cellRoot.traverse((o) => {
    if (!o.isMesh) return;
    o.castShadow = false; o.receiveShadow = false;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    for (const m of mats) {
      if (!m) continue;
      if (m.map) m.map.anisotropy = 4;
      if (m.metalnessMap) m.metalnessMap.anisotropy = 4;
      if (m.normalMap) m.normalMap.anisotropy = 4;
      // v21: the cell looked broken under the lamp. With metallic 1.0 x ORM and roughness 0.55 the
      // gloss blew out into a white halo and the pad corners went black. Matte padded vinyl now:
      // no ORM roughness / AO map, metalness 0, roughness 0.92, gentler normal map (0.55).
      if (m.name === 'Cell_Atlas') {
        m.roughnessMap = null; m.aoMap = null; m.metalnessMap = null;
        m.roughness = 0.92; m.metalness = 0.0;
        if (m.normalScale) m.normalScale.set(0.55, 0.55);
        m.needsUpdate = true;
      }
    }
  });
  // v21: the old LightBulb mesh stays hidden. The ceiling lamp is now a clean pendant: dark
  // ceiling rose + short stem + dark rim around a frosted white glass dome that glows warm.
  {
    let oldBulb = null;
    cellRoot.traverse((o) => { if (o && o.isMesh && /lightbulb/i.test(o.name || '')) oldBulb = o; });
    if (oldBulb) {
      oldBulb.updateWorldMatrix(true, false);
      oldBulb.geometry.computeBoundingBox();
      const c = oldBulb.geometry.boundingBox.getCenter(new THREE.Vector3()).applyMatrix4(oldBulb.matrixWorld);
      oldBulb.visible = false; oldBulb.raycast = () => {};
      const lamp = new THREE.Group(); lamp.name = 'CellLamp';
      const metal = new THREE.MeshStandardMaterial({ color: 0x2a2c30, roughness: 0.5, metalness: 0.55 });
      const rose = new THREE.Mesh(new THREE.CylinderGeometry(0.105, 0.092, 0.050, 32), metal);
      rose.position.set(c.x, c.y + 0.036, c.z);
      const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.040, 16), metal);
      stem.position.set(c.x, c.y + 0.006, c.z);
      const rim = new THREE.Mesh(new THREE.TorusGeometry(0.074, 0.0075, 12, 36), metal);
      rim.rotation.x = Math.PI / 2; rim.position.set(c.x, c.y + 0.002, c.z);
      const glass = new THREE.Mesh(new THREE.SphereGeometry(0.072, 32, 18, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2),
        new THREE.MeshStandardMaterial({ color: 0xfff8ec, emissive: 0xffedcc, emissiveIntensity: 1.55, roughness: 0.4, metalness: 0.0 }));
      glass.position.set(c.x, c.y + 0.002, c.z);
      lamp.add(rose, stem, rim, glass);
      cellRoot.add(lamp);
      bulbLight.position.set(c.x, c.y - 0.26, c.z);
      bulbLight.intensity = 1.3; bulbLight.distance = 7.5;
    }
  }
  scene.add(cellRoot);
  // blood paint layer: clones the real bumpy triangles of the floor, walls, ceiling and
  // door so blood follows every bump and seam of the cell mesh
  cellFloorBlood = new CellFloorBlood({ cellRoot });
  scene.add(cellFloorBlood.group);
  // padded cushion colliders for the NPC ragdoll (fixed cuboids, same faces as the player collider)
  cushionColliders = createCushionColliders(RAPIER, world, CELL_WALLS);

  // v24: new realistic chef knife (forged steel blade, bolster, riveted pakkawood handle) built
  // in weaponModels.js, plus a small studio env map so the steel reads as steel.
  const weaponEnv = buildWeaponEnv(renderer);
  knifeModel = buildKnife({ env: weaponEnv });
  hammerModel = hGltf.scene;
  dressHammer(hammerModel, weaponEnv);
  window.__weaponModels = { knife: knifeModel.userData, hammer: { head: HAMMER_HEAD } };
  for (const m of [knifeModel, hammerModel]) {
    m.traverse((o) => {
      if (o.isMesh) {
        o.castShadow = false; o.receiveShadow = false;
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        for (const mat of mats) { if (mat && mat.map) mat.map.anisotropy = 4; }
      }
    });
  }
  initWeapons();

  drawHelpPanel();
  renderReadout();
  loadingEl.style.display = 'none';
  ovStatus.textContent = 'Ready. ' + anat.counts.parts + ' surface parts · ' + anat.counts.organs + ' organ structures in ' + anat.counts.groups + ' organs.';
  window.__assetsReady = true;
  window.__rigMeta = rigMeta;

  // WebXR availability
  if (navigator.xr && navigator.xr.isSessionSupported) {
    navigator.xr.isSessionSupported('immersive-vr').then((ok) => {
      vxSupported = !!ok;
      btnVR.disabled = !ok || autoStarted;
      btnVR.textContent = ok ? 'ENTER VR' : 'VR NOT AVAILABLE ON THIS DEVICE';
      btnVR.classList.toggle('primary', !!ok);
      btnDesktop.classList.toggle('primary', !ok);
      btnDesktop.disabled = autoStarted;
    }).catch(() => {
      btnVR.disabled = true; btnVR.textContent = 'VR NOT AVAILABLE ON THIS DEVICE';
      btnDesktop.classList.add('primary'); btnDesktop.disabled = autoStarted;
    });
  } else {
    btnVR.disabled = true; btnVR.textContent = 'VR NOT AVAILABLE ON THIS DEVICE';
    btnDesktop.classList.add('primary'); btnDesktop.disabled = autoStarted;
  }

  // optional auto-start for desktop tests: ?autostart=1
  if (PARAMS.has('autostart') || PARAMS.has('test')) {
    autoStarted = true;
    ensureStarted(null);
    desktopActive = true;
    hideOverlay();
    applyCamera();
    calibration.beginPass({ mode: 'desktop', durationS: 0.8 });
    btnVR.disabled = true; btnDesktop.disabled = true;
  }

  renderer.setAnimationLoop(loop);
}

// ------------------------------------------------------------------ v16 eyes + sweat
const _v16cam = new THREE.Vector3();
function updateV16(dt) {
  if (!actor || !gaze) return;
  // weapon pick-up watch: a knife / hammer that just appeared in a hand makes him glance at it
  if (handCombat && handCombat.h) {
    for (const k of ['L', 'R']) {
      const h = handCombat.h[k]; const w = h.weapon || 'fist';
      if (w !== v16.prevW[k]) {
        if ((w === 'knife' || w === 'hammer') && h.active !== false) gaze.glanceAt(new THREE.Vector3(h.pos.x, h.pos.y, h.pos.z), 1.7);
        v16.prevW[k] = w;
      }
      if (gaze.glanceT > 0 && (w === 'knife' || w === 'hammer')) gaze.glancePos.set(h.pos.x, h.pos.y, h.pos.z);
    }
  }
  camera.getWorldPosition(_v16cam);
  gaze.update(dt, _v16cam);
  // v21: face shows terror / pain while organs are pulled out
  if (face) {
    if (actor.organPull) { face.pain = actor.organPull.pain; face.terror = Math.max(actor.organPull.terror, actor.organPull.active ? 0.85 : 0); }
    face.update(dt, gaze);
  }
  // sweat: a knife / hammer held within 1.55 m of the NPC chest
  let near = false;
  if (handCombat && handCombat.h && !actor.fatal) {
    const pel = actor.rig.doll.bodies.get('pelvis').rb.translation();
    for (const k of ['L', 'R']) {
      const h = handCombat.h[k]; const w = h.weapon;
      if ((w === 'knife' || w === 'hammer') && h.active !== false) {
        const d = Math.hypot(h.pos.x - pel.x, h.pos.y - (pel.y + 0.30), h.pos.z - pel.z);
        if (d < 1.55) near = true;
      }
    }
  }
  v16.near = near;
  const target = near ? 1 : 0;
  const step = (near ? 0.42 : 0.16) * Math.max(0, dt);
  v16.sweat += Math.max(-step, Math.min(step, target - v16.sweat));
  v16.sweat = Math.max(0, Math.min(1, v16.sweat));
  if (actor.skinFx && actor.skinFx.u && actor.skinFx.u.uSweat) actor.skinFx.u.uSweat.value = v16.sweat;
}

// ------------------------------------------------------------------ loop
const clock = new THREE.Clock();
let frames = 0, fpsT = 0, frameNo = 0, lastFatalPanelT = 0;
function loop() {
  frameNo++;
  const dt = Math.min(clock.getDelta(), core.MAX_DELTA_TIME);
  if (calibration.pass) updateCalibrationPass(dt);
  if (actor && !paused) {
    // desktop: the orbit follows the NPC so the fight stays in view (observer camera;
    // the desktop player is a virtual body at the VR spawn inside HandCombat)
    if (!xrActive && desktopActive && actor.behaviour) {
      const pel = actor.rig.doll.bodies.get('pelvis').rb.translation();
      const k = Math.min(1, dt * 1.6);
      orbit.target.x += (pel.x - orbit.target.x) * k;
      orbit.target.z += (pel.z - orbit.target.z) * k;
      orbit.target.y += ((pel.y + 0.12) - orbit.target.y) * k;
      applyCamera();
    }
    // hands first (tracked samples, grip forces, S flags, player torso), then the NPC
    // (brain step inside actor.update), then the fists' contact test on the new poses
    readTrackedHands();
    updatePickupFeel(dt); updateWeaponTrails(dt);
    if (handCombat) handCombat.preUpdate(dt);
    actor.update(dt);
    if (handCombat) handCombat.postUpdate(dt);
    updateV16(dt);
    syncHandPoses();
    for (const s of slots) if (s.handRig) s.handRig.update(dt);
    handTrauma.update(dt);
    if (xrActive) {
      updateHands(dt, frameNo);
      updateLocomotion(dt);
    }
    if (actor.fatal) {
      const now = performance.now() / 1000;
      if (now - lastFatalPanelT > 0.1) { lastFatalPanelT = now; renderReadout(); renderHud(); }
    }
  }
  if (xrActive && menuState.open) updateSettingsMenuPointer();
  else if (menuLaser.visible) menuLaser.visible = false;
  if (xrActive) constrainXRPlayer();
  renderer.render(scene, camera);
  frames++; fpsT += dt;
  if (fpsT >= 0.5) {
    fps = Math.round(frames / fpsT); frames = 0; fpsT = 0;
    updateStatus();
  }
}

window.addEventListener('resize', () => {
  if (xrActive) return;
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight, false);
});

btnDesktop.addEventListener('click', onDesktopStart);
btnVR.addEventListener('click', onVRStart);

// ------------------------------------------------------------------ debug / test API
function serializeRecord(rec) {
  if (!rec) return null;
  const o = rec.out || {};
  return {
    type: rec.type, weapon: rec.weapon, t: rec.t, part: rec.part, region: rec.region, regionName: rec.regionName,
    surfaceLabel: rec.surfaceLabel, surface: rec.surface ? { id: rec.surface.id, name: rec.surface.name, side: rec.surface.side,
      latin: rec.surface.latin, ta2: rec.surface.ta2, bone: rec.surface.bone, region: rec.surface.region, category: rec.surface.category } : null,
    organLabel: rec.organLabel, organName: rec.organName, organId: rec.organId, organRule: rec.organRule || null,
    organs: (rec.organs || []).map((o) => ({ organ: o.organ, organName: o.organName, label: o.label, fatal: o.fatal, cause: o.cause })),
    otherOrgans: (rec.otherOrgans || []).map((o) => ({ organ: o.organ, organName: o.organName, label: o.label, fatal: o.fatal, cause: o.cause })),
    zoneRule: rec.zoneRule || null, fatal: rec.fatal || null, fatalNow: !!rec.fatalNow,
    entry: rec.entry || null, speed: rec.speed, impulse: o.impulse != null ? o.impulse : null,
    contactVelocity: o.contactVelocity != null ? o.contactVelocity : null, ko: !!rec.ko, fracture: rec.fracture || null,
    outDeath: !!o.death, damage: rec.damage || null, trauma: rec.trauma || null, teeth: rec.teeth || null,
    strikeId: rec.strikeId ?? null, grip: rec.grip || null, direction: rec.direction || null,
    cutLengthM: rec.cutLengthM ?? null, cutDir: rec.cutDir || null,
    impulseNs: rec.impulseNs != null ? rec.impulseNs : (o.impulse != null ? o.impulse : null),
    stagger: rec.stagger != null ? rec.stagger : null, staggerApplied: !!rec.staggerApplied, duplicate: !!rec.duplicate, duplicateOf: rec.duplicateOf ?? null
  };
}

window.__game = {
  THREE, core,
  get anatomy() { return anatomy; },
  get RAPIER() { return RAPIER; },
  get actor() { return actor; },
  get world() { return world; },
  get scene() { return scene; },
  get camera() { return camera; },
  get renderer() { return renderer; },
  get xrActive() { return xrActive; },
  orbit, applyCamera, NPC_STATURE, REGION_INFO, slots,
  // --- padded cell collision, cushion impacts and floor blood paint
  cell() {
    return {
      ...cellSummary(player.position),
      wallColliders3D: cushionColliders.length,
      floorBlood: cellFloorBlood ? cellFloorBlood.summary() : null,
      cushion: actor ? actor.cushionSummary() : null
    };
  },
  playerPosition() { return { x: +player.position.x.toFixed(4), z: +player.position.z.toFixed(4) }; },
  setPlayerPos(x, z) {
    const r = resolveCircle(+x || 0, +z || 0, PLAYER_RADIUS, CELL_WALLS);
    player.position.x = r.x; player.position.z = r.z;
    return { x: +r.x.toFixed(4), z: +r.z.toFixed(4), contact: r.contact };
  },
  walk(dx, dz, steps = 1) {
    let r = null;
    for (let i = 0; i < Math.max(1, steps | 0); i++) r = movePlayerBy(+dx || 0, +dz || 0);
    return { x: +player.position.x.toFixed(4), z: +player.position.z.toFixed(4), contact: !!(r && r.contact), contacts: r ? r.contacts : [] };
  },
  cushion() { return actor ? actor.cushionSummary() : null; },
  floorPaint() { return cellFloorBlood ? cellFloorBlood.summary() : null; },
  // v21: test hook - throw a blood burst from a point in a direction (hits walls / door / ceiling)
  sprayBlood(origin, dir, opts = {}) { if (!actor || !actor.bloodFlow) return 0; const o = Array.isArray(origin) ? { x: origin[0], y: origin[1], z: origin[2] } : origin; const d = Array.isArray(dir) ? { x: dir[0], y: dir[1], z: dir[2] } : dir; return actor.bloodFlow.spray(o, d, opts); },
  skinMask() { return actor && actor.skinMaskSummary ? actor.skinMaskSummary() : null; },
  flay(point, radius = 0.05) { if (!actor || !actor._flayAt) return null; const p = Array.isArray(point) ? new THREE.Vector3(point[0], point[1], point[2]) : point; return actor._flayAt(p, radius); },
  flayState() { return actor && actor.flaySummary ? actor.flaySummary() : null; },
  fingerCurl(curl) { if (!actor || !actor.setFingers) return null; const v = actor.setFingers(curl); return { curl: v, bones: actor._fingerBones || 0, elbowBlendVerts: actor._elbowBlendVerts || 0 }; },
  // v24: weapon grip mapping + seam cutting + cloth state (tests)
  weaponGrip(kind = 'knife', side = 'R') {
    const id = kind === 'hammer' ? 'hammer' : 'knife', sd = side === 'L' ? 'L' : 'R';
    const slot = sd === 'L' ? (leftSlot() || slots[1]) : rightSlot();
    const h = handCombat && handCombat.h[sd];
    const gp = weaponGripPose(id, sd), gq = new THREE.Quaternion(gp.quat[0], gp.quat[1], gp.quat[2], gp.quat[3]);
    const local = (p) => { const v = new THREE.Vector3(p[0], p[1], p[2]).applyQuaternion(gq); return [+(gp.pos[0] + v.x).toFixed(4), +(gp.pos[1] + v.y).toFixed(4), +(gp.pos[2] + v.z).toFixed(4)]; };
    return { kind: id, side: sd, held: slot ? slot.weaponName : null, mountParent: slot && slot.model ? (slot.model.parent === slot.handMount ? 'handMount' : (slot.model.parent === slot.grip ? 'grip' : 'other')) : null,
      gripPos: gp.pos, gripQuat: gp.quat.map((x) => +x.toFixed(4)), palm: PALM,
      bladeLocal: id === 'knife' ? { base: local(KNIFE_BLADE.base), tip: local(KNIFE_BLADE.tip), heel: local(KNIFE_BLADE.heel) } : null,
      headLocal: id === 'hammer' ? local(HAMMER_HEAD.center) : null, world: h ? weaponPoints(id, sd, h.pos, h.quat) : null };
  },
  flayCut(a, b, opts = {}) { if (!actor || !actor._flayCutSegment) return null; const A = Array.isArray(a) ? new THREE.Vector3(a[0], a[1], a[2]) : a; const B = Array.isArray(b) ? new THREE.Vector3(b[0], b[1], b[2]) : b; return actor._flayCutSegment(A, B, opts); },
  knifeEmbed() { return actor && actor.knifeEmbedSummary ? actor.knifeEmbedSummary() : null; },
  knifeFollow(point) { if (!actor || !actor.knifeEmbedFollow) return null; const v = Array.isArray(point) ? new THREE.Vector3(point[0], point[1], point[2]) : new THREE.Vector3(point.x, point.y, point.z); return actor.knifeEmbedFollow(v, 1 / 60); },
  knifeEmbedEnd() { if (actor && actor.knifeEmbedEnd) actor.knifeEmbedEnd(); return this.knifeEmbed(); },
  clothCut(point, dir, opts = {}) { if (!actor || !actor.clothCutAt) return null; const p = Array.isArray(point) ? { x: point[0], y: point[1], z: point[2] } : point; const d = Array.isArray(dir) ? { x: dir[0], y: dir[1], z: dir[2] } : dir; return actor.clothCutAt(p, d, opts); },
  rags() { return actor && actor._rags ? actor._rags.map((r) => ({ tris: r.tris, y: +r.mesh.position.y.toFixed(3), resting: !!r.resting, panels: r.panels })) : []; },
  // --- DOPAMINE physics confirmation: hit reactions, wobble, shove, grab / throw ---
  physics() {
    if (!actor) return null;
    const rig = actor.rig, doll = rig.doll, S = doll.S;
    return {
      dopamine: {
        ragdoll: doll.list.length === 15 && core.JOINT_HIERARCHY.length === 15,
        hitReactions: typeof doll.hitAt === 'function' && typeof rig.applyHit === 'function' && typeof rig.applyHandHit === 'function' && typeof rig.applySurfaceImpact === 'function',
        hitStop: typeof doll.freeze === 'function',
        wobbleBalance: typeof doll.react === 'function' && typeof doll.shove === 'function',
        grabAndThrow: typeof rig.grab === 'function' && typeof rig.release === 'function' && typeof doll.grip === 'function' && typeof doll.releaseGrip === 'function',
        tossReaction: true,
        staggerKnockdown: typeof rig.stagger === 'function' && typeof rig.knockdown === 'function'
      },
      state: rig.state, phase: S.phase,
      balance: +(S.balance || 0).toFixed(3), tilt: +(S.tilt || 0).toFixed(3), hitT: +(S.hitT || 0).toFixed(3),
      grabbed: !!S.grabbed, held: !!S.held, lifted: !!S.lifted, grips: doll.gripState(),
      bodies: doll.list.length, joints: core.JOINT_HIERARCHY.length - 1,
      coupling: actor.coupling ? actor.coupling.summary() : null,
      cushion: actor.cushionSummary(), hitLog: actor.hitLog.slice(-10)
    };
  },
  // --- DOPAMINE behaviour layer + VR hand combat (any-angle fists, grab / pick-up / throw)
  behaviour() { return actor && actor.behaviour ? actor.behaviour.summary() : null; },
  combatHands() { return handCombat ? handCombat.summary() : null; },
  npcHands() { return npcHands ? npcHands.summary() : null; },
  slashRay(origin, dir, opts = {}) { const rec = actor ? actor.slashRay(origin, dir, opts) : null; if (rec) recordHandStrike(rec, opts.handSide || 'R'); return serializeRecord(rec); },
  // --- v16: tracking eyes + sweat
  gaze() { return gaze ? gaze.summary() : null; },
  sweat() { return { level: +v16.sweat.toFixed(3), weaponNear: v16.near, glanceT: gaze ? +gaze.glanceT.toFixed(2) : 0, zone: actor && actor.skinFx ? actor.skinFx.u.uSweat.value : 0 }; },
  glance(sec = 1.7) { if (gaze && handCombat && handCombat.h) { let best = handCombat.h.R; for (const k of ['L', 'R']) { const h = handCombat.h[k]; if (h.weapon === 'knife' || h.weapon === 'hammer') best = h; } gaze.glanceAt(new THREE.Vector3(best.pos.x, best.pos.y, best.pos.z), sec); } return this.gaze(); },
  grabHand(kind = 'R') { return tryOrganOrBodyGrab(String(kind).toUpperCase()); },
  releaseHand(kind = 'R') { return releaseHandGrip(String(kind).toUpperCase()); },
  // v21 organ pulling: open deep wounds, pull organs, state / face / sounds for tests
  organOpenings() { return actor && actor.organPull ? actor.organPull.openingsSummary() : null; },
  organPull() { return actor && actor.organPull ? actor.organPull.summary() : null; },
  faceState() { return face ? face.summary() : null; },
  // synthetic tracked hand for tests: setHand('R', [x,y,z], { weapon: 'fist' | 'knife' | 'hammer', quat }) ; setHand('R', null) clears it
  setHand(kind, pos, opts = {}) {
    const k = String(kind).toUpperCase(), r = handRig[k];
    if (!r) return null;
    if (pos == null) { r.synth = null; return null; }
    r.synth = { pos: [+pos[0] || 0, +pos[1] || 0, +pos[2] || 0], quat: opts.quat || null,
      weapon: opts.weapon || 'fist', active: opts.active !== false };
    return { k, pos: r.synth.pos, weapon: r.synth.weapon };
  },
  clearHands() { handRig.L.synth = null; handRig.R.synth = null; return true; },
  toss(opts = {}) { return tossNpc(opts); },
  shoveNpc(opts = {}) { return shoveNpc(opts); },
  grabNpc(part, target, opts = {}) { return actor ? actor.rig.grab(part, target, opts) : false; },
  releaseNpc(part, vel) { return actor ? actor.rig.release(part, vel) : 0; },
  get started() { return started; },
  get xrSupported() { return vxSupported; },
  start() { const ctx = audioRef.ctx || makeAudio(); ensureStarted(ctx); return actor; },
  // v25: real-recording sound director (combatSound.js) test / debug hooks
  unlockAudio() { const ctx = makeAudio(); return ctx ? { state: ctx.state, soundReady: !!(actor && actor.sound && actor.sound.ready()) } : null; },
  soundReady() { if (!actor || !actor.sound) return Promise.resolve(false); const ctx = makeAudio(); if (ctx) actor.sound.setCtx(ctx); return actor.sound.load(); },
  sound() { return actor && actor.sound ? actor.sound.summary() : null; },
  soundLog(n = 24) { return actor && actor.sound ? actor.sound.log.slice(-Math.max(1, n | 0)) : []; },
  voice(cat, opts = {}) { return actor && actor.sound ? actor.sound.vocal(cat, Object.assign({ force: true }, opts)) : null; },
  sfx(recipe, opts = {}) { return actor && actor.sound ? actor.sound.sfx(recipe, opts) : null; },
  // desktop cursor attacks (same code the mouse uses)
  stabScreen(x, y, opts = {}) { return serializeRecord(stabAtScreen(x, y, opts)); },
  hammerScreen(x, y, opts = {}) { return serializeRecord(hammerAtScreen(x, y, opts)); },
  hitScreen(x, y, { heavy = false } = {}) {
    return heavy ? serializeRecord(hammerAtScreen(x, y)) : serializeRecord(stabAtScreen(x, y));
  },
  // direct world-space attacks
  stabRay(origin, dir, opts = {}) { const rec = actor.stabRay(origin, dir, opts); recordHandStrike(rec, opts.handSide || 'R'); return serializeRecord(rec); },
  hammerRay(origin, dir, opts = {}) { const rec = actor.hammerRay(origin, dir, opts); recordHandStrike(rec, opts.handSide || 'L'); return serializeRecord(rec); },
  punchScreen(x, y, opts = {}) { return serializeRecord(punchAtScreen(x, y, opts)); },
  punchRay(origin, dir, opts = {}) { if (!actor) return null; const rec = actor.punchRay(origin, dir, opts); recordHandStrike(rec, opts.handSide || 'R'); return serializeRecord(rec); },
  // --- Task 3: 26-bone OpenXR hand models + persistent hand trauma ---
  hands() { return { model: 'school hand.glb (wobble campus player hands)', joints: HAND_JOINTS.slice(), jointCount: HAND_JOINTS.length, triBudget: HAND_TRI_BUDGET, telemetryHz: HAND_TELEMETRY_HZ, atlasSize: HAND_ATLAS_SIZE, maskSize: HAND_MASK_SIZE, R: hands.R ? hands.R.summary() : null, L: hands.L ? hands.L.summary() : null, trauma: handTrauma.summary() }; },
  // --- Height Calibration & Scale Normalization
  calibration() { return calibration.summary(); },
  setPlayerMetrics(m) { const s = calibration.setMetrics(m || {}); updateStatus(); return s; },
  calibrate(opts = {}) {
    if (opts.eyeHeightM != null || opts.armSpanM != null) return this.setPlayerMetrics(opts);
    if (opts.cancel) { if (calibPaused) closePauseCalibration(); else { calibration.cancelPass(); if (calibEl) calibEl.classList.add('hidden'); } return calibration.summary(); }
    const dur = opts.durationS != null ? +opts.durationS : (xrActive ? CAL_PASS_S : 0.8);
    calibration.beginPass({ mode: opts.mode || (xrActive ? 'xr' : 'desktop'), durationS: dur });
    if (opts.pause) { paused = true; calibPaused = true; if (calibEl) calibEl.classList.remove('hidden'); }
    updateCalibOverlay();
    return calibration.summary();
  },
  calibrationSample(dt, data = {}) { return sampleCalibration(dt, data); },
  pause(on) { paused = on == null ? !paused : !!on; if (!paused) { calibPaused = false; if (calibEl) calibEl.classList.add('hidden'); } updateStatus(); return paused; },
  get paused() { return paused; },
  // --- Combat Core & Trauma Resolution
  trauma() { return actor ? actor.traumaSummary() : null; },
  coupling() { return actor ? actor.couplingSummary() : null; },
  setKnifeGrip(g) { const r = actor ? actor.setKnifeGrip(g) : null; updateStatus(); return r; },
  toggleKnifeGrip() { const r = actor ? actor.toggleKnifeGrip() : null; updateStatus(); return r; },
  get knifeGrip() { return actor ? actor.trauma.knifeGrip : 'forward'; },
  // --- bruising / blood flow / damage model ---
  bruises() { return actor && actor.skinFx ? actor.skinFx.bruiseList() : []; },
  wounds() { return actor && actor.bloodFlow ? actor.bloodFlow.summary() : null; },
  bloodStats() { return actor ? { flow: actor.bloodFlow.summary(), skin: actor.skinFx.summary(), gore: actor.gore.stats() } : null; },
  inner() { return actor && actor.layerSummary ? actor.layerSummary() : null; },
  setFascia(on) { return actor && actor.setFascia ? actor.setFascia(on) : false; },
  fascia() { return !!(actor && actor.fasciaMesh && actor.fasciaMesh.visible); },
  setFat(on) { return actor && actor.setFat ? actor.setFat(on) : false; },
  fat() { return !!(actor && actor.fatMesh && actor.fatMesh.visible); },
  // v17 anatomy peel: show/hide one layer at a time ('skin' | 'fat' | 'muscles' | 'organs' | 'fascia')
  setLayer(name, on) { return actor && actor.setLayer ? actor.setLayer(name, on) : false; },
  onBoneBreak(part, severity, opts) { return actor ? actor.onBoneBreak(part, severity, opts) : null; },
  face() { return actor && actor.skinFx ? actor.skinFx.faceSummary() : []; },
  skinInfo() { return actor ? { solid: !!actor.solidSkin, mode: actor.solidSkin ? 'skin' : 'old', under: false, mesh: actor.skinMesh ? actor.skinMesh.name : null, hasUV: !!(actor.skinMesh && actor.skinMesh.geometry.attributes.uv), fascia: !!(actor.fasciaMesh), tris: { body: actor.mesh.geometry.index ? actor.mesh.geometry.index.count / 3 : 0, organs: actor.organMesh && actor.organMesh.geometry.index ? actor.organMesh.geometry.index.count / 3 : 0, skin: actor.skinMesh && actor.skinMesh.geometry.index ? actor.skinMesh.geometry.index.count / 3 : 0 } } : null; },
  advanceBio(sec) { if (actor) actor.skinFx.advanceBio(sec); return this.bruises(); },
  advance(sec) { if (actor) { syncHandPoses(); let t = Math.max(0, +sec || 0); while (t > 1e-6) { const h = Math.min(0.05, t); readTrackedHands(); updatePickupFeel(h); updateWeaponTrails(h); if (handCombat) handCombat.preUpdate(h); actor.update(h); if (handCombat) handCombat.postUpdate(h); updateV16(h); handTrauma.update(h); for (const s of slots) if (s.handRig) s.handRig.update(h); t -= h; } } return this.snapshot(); },
  // v28: test hook - pickup hover / seat / swing trail / hit-stop state
  feel() {
    const ls = leftSlot();
    return {
      hitStop: actor ? +(actor._hitStopT || 0).toFixed(3) : 0,
      hover: { knife: +(weapons.knife.glow || 0).toFixed(2), hammer: +(weapons.hammer.glow || 0).toFixed(2) },
      near: { knife: !!weapons.knife.nearHand, hammer: !!weapons.hammer.nearHand },
      seat: { R: rightSlot().seat ? +rightSlot().seat.t.toFixed(3) : null, L: (ls && ls.seat) ? +ls.seat.t.toFixed(3) : null },
      trail: { L: trails.L ? trails.L.samples.length : 0, R: trails.R ? trails.R.samples.length : 0,
        visible: !!((trails.L && trails.L.mesh.visible) || (trails.R && trails.R.mesh.visible)) },
      grabRetry: handCombat ? { L: +(handCombat.h.L.grabRetry || 0).toFixed(2), R: +(handCombat.h.R.grabRetry || 0).toFixed(2) } : null
    };
  },
  setRightWeapon(name) { return setRightWeapon(name); },
  get rightWeapon() { return rightSlot().weaponName; },
  toggleFist() { return toggleFist(); },
  // --- smooth VR locomotion: steps the same code that updateLocomotion uses (test API)
  driveStick(opts = {}) {
    if (opts.pos) { player.position.x = +opts.pos[0] || 0; player.position.z = +opts.pos[1] || 0; }
    if (opts.yaw != null) player.rotation.y = +opts.yaw || 0;
    if (opts.reset) resetLocomotionVelocities();
    const steps = Math.max(1, (opts.steps | 0) || 1), dt = +opts.dt || 1 / 72;
    let r = null;
    for (let i = 0; i < steps; i++) r = stepLocomotion(+opts.mx || 0, +opts.mz || 0, +opts.turn || 0, dt);
    return r;
  },
  // --- loose weapons on the floor by the door: pick up / drop / state
  weapons() { return weaponsState(); },
  pickupWeapon(id, hand = 'R') { return pickupWeaponToHand(id, hand); },
  dropWeapon(hand = 'R') { const s = hand === 'L' ? leftSlot() : rightSlot(); return dropWeapon(s); },
  resetWeapons() { return resetWeapons(); },
  // --- settings menu (Quest Menu button / desktop M / burger) + hand damage + teeth
  menu() {
    return {
      open: menuState.open, handDamage: settings.get('handDamage'), clothing: settings.get('clothing'), strengthModifier: settings.get('strengthModifier'),
      domVisible: settingsEl ? !settingsEl.classList.contains('hidden') : false,
      vrPanelBuilt: !!settingsPanel, vrPanelVisible: !!(settingsPanel && settingsPanel.mesh.visible),
      rects: { clothing: { ...SETTINGS_RECTS.clothing }, handDamage: { ...SETTINGS_RECTS.handDamage }, close: { ...SETTINGS_RECTS.close } },
      xrMenuButtonIndex: 7,        // Quest Touch Plus left controller Menu button (three lines)
      hover: menuState.hover, pointer: menuState.pointer
    };
  },
  openMenu() { return openSettingsMenu(); },
  closeMenu() { return closeSettingsMenu(); },
  toggleMenu() { return toggleSettingsMenu(); },
  menuButton() { return toggleSettingsMenu(); },
  setHandDamage(on) { return setHandDamage(on); },
  toggleHandDamage() { return setHandDamage(!settings.get('handDamage')); },
  setClothing(on) { return setClothing(on); },
  toggleClothing() { return setClothing(!settings.get('clothing')); },
  clothing() { return !!(actor && actor.clothOn); },
  cloth() { return actor && actor.clothState ? actor.clothState() : null; },
  fingers() { return actor && actor.fingerState ? actor.fingerState() : null; },
  setStrength(x) { return setStrength(x); },
  settings() { return settings.summary(); },
  teeth() { return actor ? actor.teethSummary() : null; },
  // stab an organ by name from a chosen direction: from=[0,0,1] (front), [1,0,0] (NPC's left), ...
  stabOrgan(organ, structure = null, { from = [0, 0, 1], dist = 0.75, bladeLength = 0.30, speed = 4.6, offset = [0, 0, 0] } = {}) {
    if (!actor) return null;
    const c = structure ? actor.organWorldCenter(organ, structure) : actor.organGroupCenter(organ, null);
    if (!c) return null;
    const f = new THREE.Vector3(from[0], from[1], from[2]).normalize();
    const origin = new THREE.Vector3(c.x + offset[0], c.y + offset[1], c.z + offset[2]).addScaledVector(f, dist);
    const dir = f.clone().negate();
    const rec = actor.stabRay(origin, dir, { reach: dist + 0.45, bladeLength, speed, handSide: 'R' });
    return serializeRecord(rec);
  },
  organCenter(organ, structure = null) {
    if (!actor) return null;
    const c = structure ? actor.organWorldCenter(organ, structure) : actor.organGroupCenter(organ, null);
    return c ? c.toArray() : null;
  },
  find(q, limit) { return anatomy ? anatomy.find(q, limit) : []; },
  reset() { resetAll(null); return this.snapshot(); },
  // v15: see-through X-ray view removed (archive copy: the-cell/xray-legacy/). Stub kept so old
  // callers get a clean false instead of an error.
  toggleXray() { return false; },
  xrayLegacy: false,
  // --- VR controller buttons (same handler the XR loop uses; for tests with no headset)
  //   __game.xrButton('left', 5, true)  = press Y on the left controller (reset)
  //   __game.xrButton('left', 7, true)  = press Menu on the left controller (settings)
  xrButton(hand, index, pressed) {
    const btn = (i) => ({ pressed: i === index ? !!pressed : false });
    const gp = { buttons: { 5: btn(5), 7: btn(7) } };
    handleXRInput(hand === 'right' ? 'right' : 'left', gp);
    return { hand: hand === 'right' ? 'right' : 'left', index, pressed: !!pressed, menuOpen: menuState.open, latch: { menu: menuLatch, reset: resetLatch } };
  },
  resetButtons() { menuLatch = false; resetLatch = false; return true; },
  snapshot() {
    if (!actor) return null;
    return {
      actor: actor.snapshot(), lastRecord: serializeRecord(actor.lastRecord), lastHit: actor.lastHit,
      hitLog: actor.hitLog.slice(), gore: actor.gore.stats(), fps, xray: false, xrActive, paused,
      grip: actor.trauma.knifeGrip, calib: { eyeHeightM: calibration.eyeHeightM, armSpanM: calibration.armSpanM, scale: calibration.scale, source: calibration.metrics.source },
      menu: { open: menuState.open, handDamage: settings.get('handDamage'), clothing: settings.get('clothing'), strengthModifier: settings.get('strengthModifier') },
      teeth: actor.teethSummary ? actor.teethSummary() : null,
      events: { trauma: actor.trauma.state.total, duplicates: actor.trauma.stats.duplicates, coupling: actor.coupling ? actor.coupling.mode : null },
      anatomy: anatomy.counts, weapons: { knife: !!knifeModel, hammer: !!hammerModel, right: rightSlot().weaponName, hands: { R: rightSlot().weaponName, L: (leftSlot() || {}).weaponName || 'fist' }, ground: { knife: weaponState(weapons.knife), hammer: weaponState(weapons.hammer) } }
    };
  },
  labelsAtScreen(x, y) {
    if (!actor) return null;
    const rc = screenRay(x, y);
    const o = rc.ray.origin.clone(), d = rc.ray.direction.clone();
    const hits = new THREE.Raycaster(o, d, 0, 9).intersectObject(actor.mesh, false);
    if (!hits.length) return null;
    const surf = actor.surfaceAtHit(hits[0]);
    const start = hits[0].point.clone().addScaledVector(d, 0.30);
    return { surfaceLabel: surf ? formatPartLabel(surf) : null, surface: surf, point: hits[0].point.toArray() };
  },
  projectWorld(v) {
    const p = new THREE.Vector3(v[0] ?? v.x, v[1] ?? v.y, v[2] ?? v.z).project(camera);
    return { x: (p.x * 0.5 + 0.5) * window.innerWidth, y: (-p.y * 0.5 + 0.5) * window.innerHeight };
  }
};

boot().catch((err) => {
  console.error(err);
  window.__error = String(err && err.stack ? err.stack : err);
  loadingEl.style.display = 'flex';
  loadingEl.textContent = 'Load error: ' + (err && err.message ? err.message : err);
  loadingEl.style.color = '#ff6a6a';
});
