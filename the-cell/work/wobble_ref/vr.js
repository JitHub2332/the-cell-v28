// =====================================================================================
// vr.js - the headset build.
//
// Three arenas from the same body simulation:
//   ?arena=yard (default)  schoolyard lot, basketball, two fighters
//   ?arena=ring            dirty fight club, boxing ring, one fighter
//   ?arena=bay             plain grey test bay, one fighter
//   ?mode=final            no debug panel (a small hit count only)
//
// Your fists are dynamic bodies that follow the tracked controllers, so a punch is your
// speed and your angle. The ball is a real rigid body you can pick up and throw at them.
// The trigger also grips a body: pull, lift, slam, take him down.
//
// body.js decides what a hit does to the man (brain, blood, eye). doll.js moves him.
// =====================================================================================
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { createDoll, FIXED, statureForEye, massScaleForBuild } from './doll.js';
import { loadCharacter, makeProceduralCharacter } from './character.js';
import { loadPlayer, createPlayerCalibController, createHitFeedback,
  solveElbow } from './player.js';
import { createAudio } from './audio.js';
import { createBall, createFootballBody } from './ball.js';
import { buildYard } from './yard.js';
import { buildSchool } from './school.js';
import { createSocial, ROSTER } from './social.js';
import { studentUrl, modelsTestUrl, statureFor, routineSpot, pathPoints, crowdSpot, tierFor, offenseKind, blockerDepth, detourWaypoint, seatApproach } from './studentlife.js';
import { buildRing } from './ring.js';
import { createBodyModel, arenaSurface } from './body.js';
import { dampSpin, hairCapFor, playerTorso, judoCheck, PLAYER_TORSO,
  punchPlan, punchPose, guardHand, createArmSwing, armSwingSpeed } from './combat.js';
import { createDopamine } from './dopamine.js';
import { classifyStaticSurface, headOnScenery, coreTwist, punchCommit, punchScale } from './impact.js';
import { standingYank, carried } from './yank.js';
import { createSfx } from './sfx.js';
import { createSound } from './sound.js';
import { createTalk } from './talk.js';
import { boardUV } from './chalk.js';
import { makeSkyTexture, SKY_HORIZON } from './sky.js';
import { createBlood } from './blood.js';
import { backpackUrl, backpackLoot, backpackDetachAllowed, phoneOut,
  phoneSlap, phoneStep, createVoicePack, isSeatedActivity,
  backpackContents, zipperPull, shakeRattle, spillLoot,
  backpackPickup, backpackReleaseAction,
  createFood, biteFood, foodSlap, foodScale, FOODS } from './props.js';
import { AUTHORITY, authoritySpot, createPursuit, createDetention,
  createPrincipalVisit, OFFICE_LOCK, CLASSROOM_LOCK, clampToRoom,
  doorBlocked, BUST_SPOTS, createEscort } from './authority.js';
import { makeGlove } from './glove.js';
import { createGestureTracker, createDemand, shirtGrabSpot, twoHandsHold,
  shoveCancelsGrab, wallSlam, wristGrabDrive, armBehindHold, thrownImpact,
  jumpPunch, friendlyGate, friendlyPose, kissTimeline,
  gripMomentum, gripServoForce, HOODIE_BALANCE } from './gesture.js';
import { scheduleForDay, classAt, watchState, makeMathProblem, checkMathAnswer,
  traceScore, mixPotion, makeWordScramble, createRepCounter, gymScore,
  createReportCard, createMenu } from './classes.js';
import { hideState, sightBroken, punishmentFor, createLeafCutting, surfaceAt,
  createStepper, fallSound, surfaceImpact, createStrapSpring, wearOffset,
  tiltSpill, createLockerTrap, onMat, comfortVignetteAlpha, smoothAccelStep, takedownDefense } from './world.js';
import { accessoryFor, accessoryKnockOff, createAccessoryState,
  knockAccessoryOff, stepAccessory, lockerStuffReady, tryStuffInLocker,
  nearestLocker, pursuitSeesPlayer, losClear, createLetterPick,
  artGuidePoints, artShapeForDay, guideWorldPoints, ingredientBottles,
  addIngredient, nearestBed, createSleepHold, createFootball, throwBall,
  stepFootball, catchCheck, ballSpeed, offerFor, createShopState, buyItem,
  restockShop, hatFit } from './extras.js';
import { createAlarm, createCameras, ALARM_STATIONS, INSIDE_ZONES,
  musterSpot, lunchBackpack, rollForgotten, forgottenReturnTime,
  GUM_SPOTS } from './schoollife.js';

// helper for turning a world point into the head's own frame
function qConj(q) { return { x: -q.x, y: -q.y, z: -q.z, w: q.w }; }
function rotV(q, v) {
  const { x, y, z, w } = q;
  const tx = 2 * (y * v.z - z * v.y), ty = 2 * (z * v.x - x * v.z), tz = 2 * (x * v.y - y * v.x);
  return { x: v.x + w * tx + (y * tz - z * ty), y: v.y + w * ty + (z * tx - x * tz), z: v.z + w * tz + (x * ty - y * tx) };
}

const CHAR_URL = 'assets/mint-realistic-young-man-in-hoodie.glb';
const STAND_GAP = 1.25;
const HEAD_HIT = 0.34;         // his fist this close to your head lands
const HAND_GROUP = 0xFFFFFFFF;
const DOLL_GROUP = (0x0002 << 16) | 0x0005;   // ground + player torso (handoff I: never collide doll with itself)

const params = new URLSearchParams(location.search);
const MODE = params.get('mode') === 'final' ? 'final' : 'test';
const TEST = MODE === 'test';
// school is the game (15 students, gestures, classes): it is the DEFAULT entry.
// yard/ring/bay are explicit test arenas only (?arena=yard etc). Defaulting to
// yard shipped a 2-fighter schoolyard with no students and no gestures.
const ARENA = params.get('arena') === 'ring' ? 'ring'
  : params.get('arena') === 'bay' ? 'bay'
  : params.get('arena') === 'models' ? 'models'
  : params.get('arena') === 'yard' ? 'yard' : 'school';
// the school map is the yard grown up: same sky, fighters and ball, plus the
// connected hallway/classroom/cafeteria/dorms (school.js)
const OUTDOOR = ARENA === 'yard' || ARENA === 'school' || ARENA === 'models';
const GROUND_SURFACE = arenaSurface(ARENA);

// the ring is a gloved fight: a bigger, heavier, softer fist than the bare hand in the
// yard. Everything gloved is gated on this, so the yard is untouched.
const GLOVES = ARENA === 'ring';
const FIST_MASS = GLOVES ? 3.0 : 2.2;
// OWNER: a punch landed before the knuckles looked like they touched. The bare fist body
// was a 12 cm ball, which is bigger than the closed hand, so the hit sphere stuck out past
// the skin. It is now the size of the knuckle ridge (10.4 cm), and the contact test is
// taken at the front of that ball, not at its centre.
const FIST_R = GLOVES ? 0.075 : 0.052;

const audio = createAudio();
const sfx = createSfx();   // pass 3: grunts, breathing, steps, falls, grabs, bone snaps
// the recorded sounds: his voice, the impacts, the yard. One context for all of it.
const snd = createSound({ base: 'assets/audio/', volume: 1.0 });

// the recorded clips, by category. playClip() picks one at random so a fast exchange
// never repeats the same sample twice in a row.
const CLIPS = {
  punch_soft: ['punch_soft_1', 'punch_soft_2', 'punch_soft_3'],
  punch_hard: ['punch_hard_1', 'punch_hard_2'],
  slam_free: ['slam_free'], slam_grip: ['slam_grip'],
  ground_head: ['ground_head'], ground_body: ['ground_body'],
  smacked: ['smacked_1', 'smacked_2', 'smacked_3'],
  shove: ['shove_1', 'shove_2'], shove_hard: ['shove_hard_1', 'shove_hard_2'],
  bone_break: ['bone_break_1', 'bone_break_2', 'bone_break_3'],
  dislocation: ['dislocation_1', 'dislocation_2'],
  nose_break: ['nose_break_1', 'nose_break_2'],
  concrete: ['concrete_impact_1', 'concrete_impact_2'],
  bounce: ['basketball_bounce_1', 'basketball_bounce_2'],
  net: ['basketball_net_1'], rim: ['basketball_hit_1'], squeak: ['basketball_squeak_1']
};
function pickClip(cat) {
  const l = CLIPS[cat];
  return l ? l[Math.floor(Math.random() * l.length)] : cat;
}
function playClip(cat, vol = 1, pos = null, o = null) {
  return snd.play(pickClip(cat), Object.assign({ vol, pos }, o || {}));
}
// voice line in THIS fighter's own voice: roster/authority fighters carry
// a per-student pack (props.js VOICE_ASSIGN); the black-hoodie yard
// fighter has no pack and keeps Jameson's assets/audio clips. A pack
// with no clip for the category stays quiet instead of borrowing a voice.
function sayAs(f, cat, o = {}) {
  const pack = f && f.voicePack;
  if (!pack) return snd.say(cat, o);
  const pick = pack.next(cat);
  if (!pick) return null;
  return snd.say(cat, Object.assign({}, o, { pick, rate: pack.rate, speech: true }));
}
const statusEl = document.getElementById('status');
const overlay = document.getElementById('overlay');
const startBtn = document.getElementById('start');
const titleEl = document.getElementById('title');
const hintEl = document.getElementById('hint');

const setStatus = (t) => { if (statusEl) statusEl.textContent = t; };

let hits = 0, blocks = 0, taken = 0, baskets = 0, shots = 0, slapped = 0;
let lastEvent = '', lastEventT = 0;
let fps = 0, fpsN = 0, fpsT = 0;

RAPIER.init().then(main).catch((e) => {
  console.error(e);
  setStatus('Physics failed to load: ' + e.message);
});

function main() {
  const canvas = document.getElementById('view');
  // Quest 3S: no MSAA (the tile GPU pays for it), fixed foveated rendering on, and a
  // slightly smaller framebuffer than the 1.0 default
  const hasXR = !!(navigator.xr && navigator.xr.isSessionSupported);
  // FPS: stencil off (nothing uses it; tile memory), NO shadow map ever
  // (blob/baked shadows only - castShadow flags elsewhere are inert), and
  // framebuffer 0.86 (was 0.92: ~13% fewer pixels/eye; foveation stays max).
  // Scale factor only applies at session start, so no dynamic res in XR.
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: !hasXR, stencil: false, powerPreference: 'high-performance' });
  renderer.setPixelRatio(1);
  renderer.shadowMap.enabled = false;
  // LIGHTING ROOT: one tone curve for every arena. NoToneMapping clipped
  // sunlit whites outdoors and crushed the ring to black in the same build;
  // ACES + a touch of exposure keeps faces/hoodies readable in both.
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = ARENA === 'ring' ? 1.25 : 1.12;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.xr.setFoveation(1);
  renderer.xr.setFramebufferScaleFactor(0.86);
  renderer.setClearColor(OUTDOOR ? 0x8fb4d8 : ARENA === 'ring' ? 0x11141a : 0x0d1117, 1);
  renderer.xr.enabled = true;
  renderer.xr.setReferenceSpaceType('local-floor');

  const scene = new THREE.Scene();
  if (OUTDOOR) {
    // procedural sky (gradient + sun + clouds, sky.js) instead of flat
    // blue through the windows / over the courtyard; fog matches horizon
    scene.background = makeSkyTexture(THREE) || new THREE.Color(SKY_HORIZON);
    scene.fog = new THREE.Fog(SKY_HORIZON, 34, 95);   // aerial perspective: distance dissolves into sky, not a gamified wall
  } else if (ARENA === 'ring') {
    // not pure black: crowd/fence silhouettes need a backdrop to read
    // against, and fog starting at 5 m ate the far ropes/crowd whole
    scene.background = new THREE.Color(0x11141a);
    scene.fog = new THREE.Fog(0x11141a, 9, 26);
  } else {
    scene.background = new THREE.Color(0x0d1117);
    scene.fog = new THREE.Fog(0x0d1117, 7, 18);
  }

  const camera = new THREE.PerspectiveCamera(72, 1, 0.03, 135); // fog ends 95, horizon ring ~99: 240 only hurt depth precision
  camera.position.set(0, 1.62, -STAND_GAP);

  const dim = ARENA === 'ring';
  // ground bounce is warm/light enough that black hoodies keep a readable
  // underside outdoors; ring fill is ring.js's spot+ambient, this is base
  // ONE directional light (the sun) + hemisphere fill: every extra light
  // is paid per-fragment on every standard material, both eyes, on the
  // Quest 3S tile GPU. The old blue rim directional is gone; hemisphere
  // sky colour carries the cool fill. (Ring arena adds its own spot/rim
  // in ring.js; this base stays hemi + sun everywhere.)
  scene.add(new THREE.HemisphereLight(OUTDOOR ? 0xeaf3ff : 0xdfe8ff, 0x6a6f66,
    dim ? 0.7 : OUTDOOR ? 1.65 : 1.4));
  const key = new THREE.DirectionalLight(0xfff3e0, dim ? 0.55 : OUTDOOR ? 1.9 : 1.5);
  key.position.set(14, 22, 7);   // matches painted sun (sky.js u=0.574)
  scene.add(key);

  // ---------------------------------------------------------------- world and arena
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  world.timestep = FIXED;

  let yard = null;
  let school = null;
  let social = null;
  let alarm = null, cameras = null, gumCount = 0, camOffense = false;
  const gumMeshes = [], camMeshes = new Map();
  let ringArena = null;
  let ARENA_Y = 0;            // the fighters' floor height
  if (ARENA === 'school') {
    // Trees are school-owned now (layered instanced canopy + limbs + baked
    // ground shadow in school.js). The Kenney Nature Kit GLBs that used to
    // load here read as flat toys ("hot ass", Dec 15) and their castShadow
    // did nothing — this renderer runs no shadow map. assets/trees/ files
    // are left on disk, just no longer loaded.
    school = buildSchool(THREE, RAPIER, scene, world);
    yard = school;   // hoop/props handles share the yard shape
    // student life + Bully social systems on the school metadata (social.js);
    // logic/events only until the 15 student bodies are integrated
    social = createSocial({ seats: school.seats, beds: school.beds, hiding: school.hiding });
    buildSchoolLife();
  } else if (ARENA === 'yard' || ARENA === 'models') {
    yard = buildYard(THREE, RAPIER, scene, world);
  } else if (ARENA === 'ring') {
    ringArena = buildRing(THREE, RAPIER, scene, world, { spawn: { x: 0, z: -1.3 } });
    // the ring canvas is 1 m up, too high for a man standing on the room floor: drop
    // the whole ring (mesh and colliders together) so the canvas sits just above a kerb
    const drop = 0.62;
    try {
      world.bodies.forEach((rb) => {
        if (!rb.isFixed || !rb.isFixed()) return;
        const t = rb.translation();
        rb.setTranslation({ x: t.x, y: t.y - drop, z: t.z }, true);
      });
    } catch (e) { console.warn('ring colliders not shifted', e); }
    ringArena.group.position.y -= drop;
    ARENA_Y = ringArena.ring.canvasY - drop;
  } else {
    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(16, 16),
      new THREE.MeshStandardMaterial({ color: 0x2b303a, roughness: 0.95 })
    );
    floor.rotation.x = -Math.PI / 2;
    scene.add(floor);
    const grid = new THREE.GridHelper(16, 32, 0x4a5666, 0x353c47);
    grid.position.y = 0.002;
    grid.material.opacity = 0.55;
    grid.material.transparent = true;
    scene.add(grid);
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(2.35, 2.5, 64),
      new THREE.MeshBasicMaterial({ color: 0x3f6ad8, transparent: true, opacity: 0.5, side: THREE.DoubleSide })
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.004;
    scene.add(ring);
  }

  // DOPAMINE G6: name every fixed collider in the arena once, so a head that hits a post,
  // a rope, a wall or a prop is hurt like that surface instead of being ignored. The deck
  // is left out: checkFloor() already owns every head-into-floor impact.
  const staticSurfaces = new Map();       // collider handle -> { arena, shape, half, y, floorY }
  const ShapeT = RAPIER.ShapeType || { Ball: 0, Cuboid: 1, Capsule: 2, Cylinder: 10 };
  function registerStatics() {
    staticSurfaces.clear();
    try {
      world.forEachCollider((c) => {
        const rb = c.parent();
        if (!rb || typeof rb.isFixed !== 'function' || !rb.isFixed()) return;
        const t = c.translation();
        const st = c.shapeType();
        const shape = st === ShapeT.Cylinder ? 'cylinder'
          : st === ShapeT.Ball ? 'ball'
            : st === ShapeT.Capsule ? 'capsule'
              : st === ShapeT.Cuboid ? 'cuboid' : 'other';
        // keep the whole description: checkHeadImpacts() names the surface again from it,
        // through the same function the headless test calls
        const desc = { arena: ARENA, shape, half: c.halfExtents(), y: t.y, floorY: ARENA_Y };
        if (classifyStaticSurface(desc)) staticSurfaces.set(c.handle, desc);
      });
    } catch (e) { console.warn('static surfaces not named', e); }
  }
  registerStatics();

  const shadowTex = (() => {
    const cv = document.createElement('canvas');
    cv.width = cv.height = 128;
    const c = cv.getContext('2d');
    const g = c.createRadialGradient(64, 64, 4, 64, 64, 62);
    g.addColorStop(0, 'rgba(0,0,0,0.5)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    c.fillStyle = g;
    c.fillRect(0, 0, 128, 128);
    return new THREE.CanvasTexture(cv);
  })();

  // ---------------------------------------------------------------- blood on the ground
  const blood = createBlood(THREE, scene, { stains: ARENA === 'ring' ? 140 : 110 });
  const handBlood = { L: 0, R: 0 };   // blood on your own fists, 0..1
  // PART 3: flying blood sticks to people, not only to the floor. blood.js offers every
  // drop to this test first; it is a sphere test against the fighters' bodies and your
  // hands, so it stays cheap, and it paints the mark on the skin or the cloth.
  blood.setStick(bloodStick);
  function bloodStick(x, y, z) {
    const R = 0.02;
    for (const f of fighters) {
      const ch = f.character;
      if (!ch) continue;
      for (const b of f.doll.list) {
        const spec = b.spec;
        const p = b.rb.translation();
        const rad = (spec.r || 0.06) + R;
        const reach = rad + (spec.hh || 0);
        if (Math.abs(p.y - y) > reach) continue;
        if (Math.hypot(p.x - x, p.y - y, p.z - z) > reach) continue;
        const id = spec.id;
        // the character wears a hoodie on the trunk, upper arms and forearms, jeans on
        // the hips and legs, and bare skin on the head and the hands
        if (id === 'head') {
          if (!ch.face || !ch.face.splat) continue;
          const q = b.rb.rotation();
          const local = rotV(qConj(q), { x: x - p.x, y: y - p.y, z: z - p.z });
          // 3 cm: the drop lands on the head collider (13 cm), the skin is a little
          // inside it, and the decal must catch the nearest vertices of the real mesh
          ch.face.splat(local, 0.75, 0.03);
        } else if (id === 'handL' || id === 'handR') {
          if (ch.limbs && ch.limbs.bloody) ch.limbs.bloody(id, 0.24);
        } else if (ch.stain) {
          ch.stain(id, { x, y, z }, 0.12);
        } else continue;
        return true;
      }
    }
    // your own fists take blood too
    for (const k of ['L', 'R']) {
      const hb = hands[k] && hands[k].rb;
      if (!hb) continue;
      const p = hb.translation();
      if (Math.hypot(p.x - x, p.y - y, p.z - z) > 0.075) continue;
      handBlood[k] = Math.min(1, (handBlood[k] || 0) + 0.12);
      blood.smear(k, { x, y, z }, { x: 0, y: -1, z: 0 }, handBlood[k]);
      return true;
    }
    return false;
  }

  // ---------------------------------------------------------------- the fighters
  // OWNER: a third, much tougher test bully stands in the schoolyard, away from the two
  // main fighters, next to the basketball goal (hoop at 0, 4.2). He is for testing punch
  // feel, facial damage and blood pools over a long fight, so his damage is scaled down.
  const SOLO = params.get('solo') === '1';
  const BULLY = ARENA === 'yard' && !SOLO;   // school arena: the 15 roster students instead
  const BULLY_SPOT = { x: 2.35, z: 3.2 };
  const BULLY_ARMOR = HOODIE_BALANCE.purpleArmor;   // purple hoodie: DO NOT CHANGE        // he takes 40% of every hit: about 2.5x the punches
  const BULLY_LOOK = {
    hoodie: 0x6a2fa0, shorts: 0xb0282e, hair: 0xc2531f, graphic: 0xe8d36a,
    sleeve: 0x5a2590
  };
  const FIGHTERS = ARENA === 'school' ? 15 + AUTHORITY.length : ARENA === 'models' ? 15 : OUTDOOR ? (SOLO ? 1 : 3) : 1;  // 15 students + teacher + 2 prefects
  const fighters = [];

  // DOPAMINE height match: enemies stand with their eyes level with yours. Your standing
  // eye height is measured by the VR calibration (calibStep) and remembered; ?eye=1.62
  // on the URL overrides it. With nothing measured yet he is built a little shorter
  // than the old 1.78 m rig, which read as towering over most players.
  const DEFAULT_STATURE = 0.96;
  function savedEye() {
    const q = parseFloat(params.get('eye'));
    if (q > 1.2 && q < 2.1) return q;
    try { const v = parseFloat(localStorage.getItem('wobble.eyeH')); if (v > 1.2 && v < 2.1) return v; } catch (e) { /* no storage */ }
    return 0;
  }
  let enemyStature = savedEye() ? statureForEye(savedEye()) : DEFAULT_STATURE;
  // BONELAB CALIBRATION: height/size/chest/waist/hips/wingspan/inseam +
  // hit-feedback toggle, persisted (player.js). Seeded from the measured
  // eye height; calibStep keeps height honest until set by hand in menu.
  const playerCalib = createPlayerCalibController({ eyeHeight: savedEye() || undefined });
  const hitFx = createHitFeedback({ enabled: playerCalib.calib.hitFeedback });
  function applyCalib() { // after any menu/calibration change
    hitFx.setEnabled(playerCalib.calib.hitFeedback);
    const eye = playerCalib.proportions().eyeHeight;
    try { localStorage.setItem('wobble.eyeH', eye.toFixed(3)); } catch (e) { /* no storage */ }
    const st = statureForEye(eye);
    if (Math.abs(st - enemyStature) > 0.015) rebuildFighters(st);
  }
  let groundMade = false;

  // OWNER: the opponents' hands were placeholder boxes. The sculpted hand the player wears
  // is loaded once here and cloned onto every opponent's hand body (see makeLimbs), so all
  // of them get the same real hand with no per-model exception.
  let handModelP = null;
  function handModelFor() {
    if (!handModelP) {
      // FPS: opponents wear the decimated fist (hand-opp.glb ~3.2k tris,
      // tools/decimate_perf.py); the player's own hands keep full hand.glb
      // (12.7k) because they sit 30 cm from the eyes. Every yard/ring
      // fighter carried 25k tris of fist alone at full res.
      handModelP = new GLTFLoader().loadAsync('assets/hand-opp.glb')
        .then((g) => g.scene)
        .catch(() => new GLTFLoader().loadAsync('assets/hand.glb')
          .then((g) => g.scene)
          .catch((e) => { console.warn('hand model failed', e); return null; }));
    }
    return handModelP;
  }

  const backpackCache = new Map();
  function backpackModelFor(url) {
    if (!backpackCache.has(url))
      backpackCache.set(url, new GLTFLoader().loadAsync(url)
        .then((g) => {
          // FPS merge static prims by material: 5 draws/backpack -> 2
          // (x15 students = 45 draws/eye saved; geometry shared by clones)
          try {
            g.scene.updateMatrixWorld(true);
            const byMat = new Map();
            g.scene.traverse((o) => {
              if (!o.isMesh) return;
              if (!byMat.has(o.material)) byMat.set(o.material, []);
              byMat.get(o.material).push(o.geometry.clone().applyMatrix4(o.matrixWorld));
            });
            const merged = new THREE.Group();
            for (const [mat, geos] of byMat) {
              const geo = geos.length > 1 ? mergeGeometries(geos, false) : geos[0];
              merged.add(new THREE.Mesh(geo || geos[0], mat));
            }
            return merged.children.length ? merged : g.scene;
          } catch (e) { return g.scene; }
        }).catch(() => null));
    return backpackCache.get(url);
  }
  const SKIN_TONE = { black: 0x6b4632, hispanic: 0xa9744f, indian: 0x8a5a3b, white: 0xc89f82 };
  const SLEEVE = { nerd: 0x3a5a8a, jock: 0xb0282e, bully: 0x2a2c31, regular: 0x4a7a4f, popular: 0xd86a9a };
  function makeFighter(i) {
    // OWNER: the third yard fighter is the test bully: same rig, same ragdoll, a tougher
    // body and his own look (ginger hair, purple hoodie, red shorts)
    const bully = BULLY && i === 2;
    // school arena: fighter i IS roster student i (social.js), own GLB + height
    const student = (ARENA === 'school' && social && i < 15) ? social.students[i] : null;
    // models test arena: roster data for height/skin only, Quaternius GLB,
    // no social/backpack/phone systems (student stays null on purpose)
    const modelStudent = ARENA === 'models' ? ROSTER[i] : null;
    const authority = (ARENA === 'school' && i >= 15) ? AUTHORITY[i - 15] : null;
    // FIX: every createDoll() used to add its own 30 m floor, so with two fighters
    // there were two floors in the same place. Only the first fighter brings one.
    const doll = createDoll(RAPIER, world, { ground: i === 0 && !groundMade, stature: student ? statureFor(student.h) : modelStudent ? statureFor(modelStudent.h) : authority ? statureFor(authority.h) : enemyStature, massScale: massScaleForBuild((student||authority||modelStudent||{}).build) });
    if (i === 0) groundMade = true;
    for (const b of doll.list) {
      try {
        const col = b.rb.collider(0);
        if (col) col.setCollisionGroups(DOLL_GROUP);
      } catch (e) { /* not critical */ }
    }
    const shadow = new THREE.Mesh(
      new THREE.PlaneGeometry(1.5, 1.5),
      new THREE.MeshBasicMaterial({ map: shadowTex, transparent: true, depthWrite: false })
    );
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.y = 0.006;
    scene.add(shadow);

    const f = {
      i, doll, character: null, shadow, bully, student, modelStudent, authority,
      // student-life state (school arena): routine walk, aggro, NPC fight, crowd
      mode: 'routine', path: [], spot: null, frozen: false, aggro: false,
      fightWith: null, crowdOf: null, foldT: 0, offenseCool: 0, helpedFight: null,
      // black hoodies balanced toward purple (0.62, was 1.0: one body punch
      // dropped them); purple himself stays 0.40 untouched
      armor: bully ? BULLY_ARMOR : authority ? (authority.role === 'teacher' ? 0.7 : 0.85) : student
        ? (student.build === 'muscular' ? 0.8 : student.build === 'athletic' ? 0.9
          : student.build === 'scrawny' ? 1.15 : 1) : HOODIE_BALANCE.blackArmor,
      body: createBodyModel({ surface: GROUND_SURFACE, boxing: GLOVES }),
      wound: [], dripAcc: 0, poolAcc: 0, soakT: 0,
      opp: { next: 1.8 + i * 1.1, punch: null },
      prevY: { pelvis: 0.95, chest: 1.27, head: 1.6 },
      floorCool: 0, ballCool: 0, braceCool: 0,
      headSpd: 0, headCool: 0, lastFistHit: -1e9,   // G6: head into scenery
      // spoken lines: each roster student/authority gets their own
      // recorded voice (props.js VOICE_ASSIGN); the black-hoodie yard
      // fighter keeps Jameson's clips (pack null)
      // authority: silent pack - soldier/fighter lines removed; orders are
      // HUD text + whistle, pain does not borrow a student voice
      voicePack: student ? createVoicePack(student)
        : authority ? createVoicePack(authority) : null,
      talk: null,   // wired just below, once voicePack exists
      backpack: student ? { state: 'worn', mesh: null, t: 0,
        x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, rot: 0, spin: 0,
        loot: backpackLoot(i), contents: backpackContents(i),
        rattleCool: 0, zipHand: null } : null,
      food: student ? Object.assign(createFood(i % 2 ? 'sandwich' : 'apple'),
        { mesh: null, eatT: (i % 5) * 0.7 }) : null,
      pursuit: authority ? createPursuit() : null, wpIdx: i % 3, teachT: 0,
      phone: student ? { state: 'held', mesh: null, t: 0,
        x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, rot: 0, spin: 0 } : null
    };
    f.talk = createTalk({ snd, pack: f.voicePack,
      posFn: () => doll.bodies.get('head').rb.translation() });
    if (student) {
      // phone: small dark slab, screen lit — procedural, no asset needed
      const ph = new THREE.Group();
      const bodyM = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.155, 0.012),
        new THREE.MeshStandardMaterial({ color: 0x14161c, roughness: 0.4 }));
      const scr = new THREE.Mesh(new THREE.PlaneGeometry(0.065, 0.14),
        new THREE.MeshBasicMaterial({ color: 0x9fd4ff }));
      scr.position.z = -0.007; scr.rotation.y = Math.PI;
      ph.add(bodyM, scr); ph.visible = false; scene.add(ph);
      f.phone.mesh = ph;
      // food in hand for lunch (dynamic eating): apple / sandwich, procedural
      const fm = new THREE.Group();
      const fb = new THREE.Mesh(
        f.food.kind === 'apple' ? new THREE.SphereGeometry(0.045, 10, 8)
          : new THREE.BoxGeometry(0.13, 0.045, 0.10),
        new THREE.MeshStandardMaterial({ color: FOODS[f.food.kind].color, roughness: 0.8 }));
      fm.add(fb); fm.visible = false; scene.add(fm);
      f.food.mesh = fm;
      // backpack: decimated CG Lads variant, shared cache per colour
      backpackModelFor(backpackUrl(i)).then((m) => {
        if (!m || f.dead) return;
        const c = m.clone(true);
        c.scale.setScalar(statureFor(student.h));
        scene.add(c); f.backpack.mesh = c;
      }).catch(() => {});
    }
    attachBrain(f);
    const charOpts = bully ? { look: BULLY_LOOK, height: 1.78 * enemyStature }
      : (student || modelStudent || authority) ? { height: (student || modelStudent || authority).h,
        // roster identity for secondary body physics (muscle amp fallback
        // until GLBs carry wobbleMuscle; 'Body physics' toggle covers all)
        student: (student || modelStudent)
          ? { id: (student || modelStudent).id, sex: (student || modelStudent).sex,
              clique: (student || modelStudent).clique, build: (student || modelStudent).build }
          : null,
        skin: SKIN_TONE[(student || modelStudent || authority).skin],
        sleeveColor: (student || modelStudent) ? SLEEVE[(student || modelStudent).clique] : authority.sleeve,
        aligned: true, keepMeshArms: true, noLimbs: true, // winding fixed + inner shell in GLBs; DoubleSide via wobbleRigged
        armCut: { upperY: 1.08 * (student || modelStudent || authority).h / 1.78,
          lowY: 0.80 * (student || modelStudent || authority).h / 1.78,
          chestHalf: 0.20 * (student || modelStudent || authority).h / 1.78,
          hipHalf: 0.21 * (student || modelStudent || authority).h / 1.78 } }
      : { height: 1.78 * enemyStature };
    // FIX invisible guys (only blob shadows in the yard): the mesh was gated on
    // the hand-model promise AND the GLB load, so until both landed there was
    // literally nothing to draw. A procedural man stands in from frame one and
    // is swapped out when the real mesh arrives; the hand model gets a short
    // grace period, then the body loads without it rather than never.
    try {
      f.character = makeProceduralCharacter(THREE, doll, charOpts);
      f.character.update();
      scene.add(f.character.group);
      f.meshSynced = false;
    } catch (e) { console.warn('placeholder mesh failed', e); }
    Promise.race([handModelFor(),
        new Promise((res) => setTimeout(() => res(null), 1500))])
      .then((hm) => loadCharacter(THREE, GLTFLoader,
        modelStudent ? modelsTestUrl(modelStudent.id)
          : student ? studentUrl(student.id)
          : authority ? 'assets/students/' + authority.glb : CHAR_URL, doll,
        Object.assign({ handModel: hm }, charOpts)))
      .then((c) => {
        if (f.dead) return;
        if (f.character && f.character.group) scene.remove(f.character.group);
        f.character = c; c.update(); scene.add(c.group); f.meshSynced = false;
      })
      .catch((e) => { console.warn('opponent mesh failed', e); });
    // OWNER: he stands with his hands down until the fight starts. The doll holds the
    // relaxed arm pose at ctl.guard = 0 and blends to the guard pose at 1 (see RELAX in
    // doll.js); the ramp lives in the frame loop and follows how near you are.
    f.doll.ctl.guard = 0;
    f.guardRaised = false;
    fighters.push(f);
    if (GLOVES) {
      f.gloves = {
        L: makeGlove(THREE, { color: 0x4a1018, side: 1 }),
        R: makeGlove(THREE, { color: 0x4a1018, side: -1 })
      };
      scene.add(f.gloves.L, f.gloves.R);
    }
    return f;
  }
  for (let i = 0; i < FIGHTERS; i++) makeFighter(i);

  // DOPAMINE height match: rebuild the enemies at a new height (after calibration).
  function rebuildFighters(stature) {
    if (ARENA === 'school' || ARENA === 'models') return;   // students keep their own heights
    enemyStature = stature;
    grip = null;
    clothOn = null;
    const n = fighters.length;
    for (const f of fighters) {
      for (const b of f.doll.list) { try { world.removeRigidBody(b.rb); } catch (e) { /* gone */ } }
      if (f.character && f.character.group) scene.remove(f.character.group);
      f.character = null;
      f.dead = true;                               // a mesh still loading is dropped
      if (f.shadow) scene.remove(f.shadow);
      if (f.gloves) { scene.remove(f.gloves.L); scene.remove(f.gloves.R); }
    }
    fighters.length = 0;
    for (let i = 0; i < n; i++) makeFighter(i);
    needPlace = true;
  }

  // ---------------------------------------------------------------- your fists
  function makeFist() {
    const rb = world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(0, 1.3, 0)
        .setGravityScale(0)
        .setLinearDamping(0.15)
        .setAngularDamping(3)
        .setCcdEnabled(true)
        .setCanSleep(false)
    );
    world.createCollider(
      RAPIER.ColliderDesc.ball(FIST_R).setMass(FIST_MASS)
        .setFriction(GLOVES ? 0.85 : 0.7).setRestitution(GLOVES ? 0.3 : 0.02)
        .setCollisionGroups(HAND_GROUP),
      rb
    );
    return {
      rb, prev: new THREE.Vector3(), vel: new THREE.Vector3(),
      // POLISH swept contact: where the fist body was on the last contact check, so a fast
      // jab is tested along the whole path it covered and not only where it stopped.
      rbPrev: new THREE.Vector3(), rbHave: false, whooshCool: 0, whiffs: 0,
      havePose: false, cool: 0, hold: 0, target: new THREE.Vector3(),
      quat: new THREE.Quaternion(), grip: new THREE.Quaternion(), closed: false,
      // OWNER: the hand is a fist when the TRIGGER or the GRIP is held, so the hand keeps
      // three numbers: the trigger pull, the grip pull and how closed it is (0 open .. 1 fist)
      trigger: 0, gripAmt: 0, gripClosed: false, close: 0,
      ghost: 0, wasGrip: false
    };
  }

  const hands = { L: makeFist(), R: makeFist() };
  const sources = { L: null, R: null };

  // ---------------------------------------------------------------- the fist
  // OWNER BUG (repeated): the GRIP must close the hand. Hold the trigger OR the grip and
  // the hand is a fist; let both go and it opens. Read from the xr-standard gamepad:
  // buttons[0] is the trigger and buttons[1] is the grip, both analog 0..1 (WebXR Gamepads
  // Module, section 3.3). The Quest Browser also fires squeezestart/squeezeend for the
  // grip but never select, so the squeeze events are kept as a fallback for a pad that
  // reports no button 1. A 30% pull is a fist, not a half curl.
  const CLOSE_ON = 0.3;
  const squeezeLatch = { L: false, R: false };
  // test only: a fake trigger/grip value that goes through the same code path, so a
  // headless browser can prove all four cases without a headset
  const fistTest = { L: null, R: null };

  // A pull of 0.3 or more is a FULL fist, not a half curl: the visible close ramps from
  // 0.12 to 0.3 and is 1 from there on. Both inputs are kept for the debug readout.
  function setClose(key, trigger, grip) {
    const h = hands[key];
    if (!h) return null;
    h.trigger = Math.max(0, Math.min(1, +trigger || 0));
    h.gripAmt = Math.max(0, Math.min(1, +grip || 0));
    const pull = Math.max(h.trigger, h.gripAmt);
    h.pull = pull;
    h.close = Math.max(0, Math.min(1, (pull - 0.12) / (CLOSE_ON - 0.12)));
    h.closed = pull >= CLOSE_ON;
    // HANDOFF H: grip-only state for ball/football pickup, catch, hold and release
    h.gripClosed = h.gripAmt >= CLOSE_ON;
    return h;
  }

  // one path for the visible hand: whatever setClose() decided this frame
  function closeOf(key) {
    const h = hands[key];
    if (!h) return 0;
    return h.closed ? 1 : h.close;   // a real fist is exactly 1, below the line it ramps
  }

  // the squeeze events: the grip fires them on the Quest, select does not. A browser that
  // reports no grip button still gets a fist from these.
  function hookSqueeze(session) {
    const latch = (on) => (ev) => {
      const src = ev.inputSource;
      if (!src || (src.handedness !== 'left' && src.handedness !== 'right')) return;
      const k = src.handedness === 'left' ? 'L' : 'R';
      squeezeLatch[k] = on;
      if (fistTest[k]) return;
      const pad = src.gamepad;
      const hasGripButton = !!(pad && pad.buttons && pad.buttons[1] !== undefined);
      // a pad that reports the grip value is the truth; the latch is only for pads that do not
      if (!hasGripButton) setClose(k, hands[k].trigger, on ? 1 : 0);
    };
    session.addEventListener('squeezestart', latch(true));
    session.addEventListener('squeezeend', latch(false));
  }

  let arms = null;
  loadPlayer(THREE, GLTFLoader, { handUrl: 'assets/hand.glb', calibController: playerCalib })
    .then((rig) => {
      arms = rig;
      scene.add(rig.group);
      if (GLOVES) rig.setGloves(true);
      flatHands();
    })
    .catch((e) => console.warn('hands failed', e));

  // ---------------------------------------------------------------- the ball
  const ball = OUTDOOR ? createBall(THREE, RAPIER, world, scene) : null;
  let ballHeld = null;          // 'L' | 'R' | null
  let ballIdle = 0;
  let prevBallY = 0;

  // ---------------------------------------------------------------- viewer state
  const head = new THREE.Vector3(0, 1.62, -STAND_GAP);
  const earPos = head;   // pass 3: where you hear from (bodyStep shadows 'head')
  const headQ = new THREE.Quaternion();
  const fwd = new THREE.Vector3(0, 0, 1);
  const rightV = new THREE.Vector3(1, 0, 0);
  let xrSession = null;
  let refSpace = null;
  let needPlace = true;

  function headForward(out) {
    out.set(0, 0, -1).applyQuaternion(headQ);
    out.y = 0;
    if (out.lengthSq() < 1e-6) out.set(0, 0, 1);
    return out.normalize();
  }
  // PLAYER RIG WEIGHT: a kinematic torso capsule under the headset. Bodies no
  // longer pass through the player - dragging a hoodie over the back/shoulder
  // drapes him on this capsule (the judo fulcrum, gripStep). Membership 4,
  // filter 2: collides with dolls only, never ground/hands/ball/props.
  const playerTorsoRb = world.createRigidBody(
    RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(head.x, head.y - PLAYER_TORSO.drop, head.z));
  world.createCollider(
    RAPIER.ColliderDesc.capsule(PLAYER_TORSO.halfHeight, PLAYER_TORSO.radius)
      .setCollisionGroups((0x0004 << 16) | 0x0002)
      .setFriction(0.9).setRestitution(0),
    playerTorsoRb);
  let playerYawRate = 0, prevPlayerYaw = 0;
  function stepPlayerTorso(dt) {
    headForward(fwd);
    const t = playerTorso(head, fwd);
    playerTorsoRb.setNextKinematicTranslation(t.center);
    playerTorsoRb.setNextKinematicRotation({ x: 0, y: Math.sin(t.yaw / 2), z: 0, w: Math.cos(t.yaw / 2) });
    let dy = t.yaw - prevPlayerYaw;
    while (dy > Math.PI) dy -= Math.PI * 2;
    while (dy < -Math.PI) dy += Math.PI * 2;
    playerYawRate = dt > 0 ? dy / dt : 0;
    prevPlayerYaw = t.yaw;
    return t;
  }
  const _up = new THREE.Vector3(0, 1, 0);
  // FIX: up x forward is your LEFT (for forward -Z it gives -X). That put the left
  // fist on your right after a reset and the ball on the wrong side. forward x up is right.
  function headRight(out) { return out.crossVectors(fwd, _up).normalize(); }

  function placeFighter(f, bx, bz) {
    if (f.frozen) setFrozen(f, false); f.meshSynced = false;
    const yaw = Math.atan2(-(head.x - bx), -(head.z - bz));
    const c = Math.cos(yaw), s = Math.sin(yaw);
    f.doll.reset();
    for (const b of f.doll.list) {
      const sp = b.spec.center;
      b.rb.setTranslation({ x: sp[0] * c + sp[2] * s + bx, y: sp[1] + ARENA_Y, z: -sp[0] * s + sp[2] * c + bz }, true);
      b.rb.setRotation({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) }, true);
      b.rb.setLinvel({ x: 0, y: 0, z: 0 }, true);
      b.rb.setAngvel({ x: 0, y: 0, z: 0 }, true);
    }
    f.doll.setPose(bx, bz, yaw, ARENA_Y);   // placing him at the start is a real teleport
    f.doll.S.phase = 'stance';
    f.doll.S.hitT = 0;
    f.doll.S.downT = 0;
    f.doll.S.dead = false;
    f.opp.next = 1.6 + Math.random() * 1.6;
    f.opp.punch = null;
    f.braceCool = 0;
    f.ballCool = 0;
    f.slamCool = 0; f.tdCool = 0; f.wasLifted = 0; f.downCalled = false;
    f.noseBroke = false;
    f.wound = []; f.dripAcc = 0; f.poolAcc = 0; f.soakT = 0;
    f.body = createBodyModel({ surface: GROUND_SURFACE, boxing: GLOVES });
    attachBrain(f);
    if (f.character && f.character.mesh && f.character.mesh.userData.baseColor) {
      f.character.mesh.material.color.copy(f.character.mesh.userData.baseColor);
      f.character.mesh.material.roughness = 0.9;
    }
    if (f.character && f.character.face) f.character.face.reset();
    if (f.character && f.character.syncBodyBruises) f.character.syncBodyBruises([]);
    f.bruisePainted = false; f.brokenTries = { L: 0, R: 0 }; f.judoCool = 0;
    if (f.character && f.character.clearStains) f.character.clearStains();
    handBlood.L = handBlood.R = 0;
    blood.clearHands && blood.clearHands();
  }

  function placeFighters() {
    if (ARENA === 'school' && social) {
      fighters.forEach((f, i) => {
        if (f.authority) {
          const spot = authoritySpot(f.authority, social.peek().phase, f.wpIdx, 0);
          placeFighter(f, spot.x, spot.z);
          f.spot = spot; f.path = []; f.mode = 'patrol'; f.aggro = false;
          return;
        }
        const spot = routineSpot(f.student, i);
        placeFighter(f, spot.x, spot.z);
        if (spot.yaw != null) f.doll.setPose(spot.x, spot.z, spot.yaw, ARENA_Y);
        f.doll.ctl.sit = spot.seated ? 1 : 0;
        if (spot.seated) f.doll.S.sit = 1;   // placed already seated
        f.spot = spot; f.path = []; f.mode = 'routine'; f.aggro = false;
        f.fightWith = null; f.crowdOf = null;
        f.student.x = spot.x; f.student.z = spot.z;
      });
      resetHands();
      hits = 0; blocks = 0; taken = 0;
      needPlace = false;
      placeHud(head, fwd);
      return;
    }
    headRight(rightV);
    if (ARENA === 'models') {
      // two rows facing the player so all 15 can be judged at a glance
      fighters.forEach((f, i) => {
        const row = i < 8 ? 0 : 1, j = row ? i - 8 : i, nRow = row ? 7 : 8;
        const lateral = (j - (nRow - 1) / 2) * 1.05;
        const dist = 3.1 + row * 1.7;
        placeFighter(f, head.x + fwd.x * dist + rightV.x * lateral,
          head.z + fwd.z * dist + rightV.z * lateral);
      });
      resetHands(); hits = 0; blocks = 0; taken = 0; needPlace = false;
      placeHud(head, fwd);
      return;
    }
    const n = fighters.length;
    fighters.forEach((f, i) => {
      // the bully keeps his own spot by the hoop, so he is not in the fight line
      if (f.bully) { placeFighter(f, BULLY_SPOT.x, BULLY_SPOT.z); return; }
      const main = fighters.filter((x) => !x.bully).length;
      const j = fighters.filter((x) => !x.bully).indexOf(f);
      const lateral = main > 1 ? (j - (main - 1) / 2) * 1.15 : 0;
      const bx = head.x + fwd.x * STAND_GAP + rightV.x * lateral;
      const bz = head.z + fwd.z * STAND_GAP + rightV.z * lateral;
      placeFighter(f, bx, bz);
    });
    resetHands();
    if (ball) {
      // the ball sits on the court, one step in front of you and to the right
      ball.setHeld(false);
      ballHeld = null;
      ball.place(head.x + fwd.x * 0.75 + rightV.x * 0.45, ball.radius + 0.02,
        head.z + fwd.z * 0.75 + rightV.z * 0.45);
      prevBallY = ball.rb.translation().y;
    }
    hits = 0; blocks = 0; taken = 0; baskets = 0; shots = 0;
    needPlace = false;
    placeHud(head, fwd);
  }


  // ---------------------------------------------------------------- student life
  // school arena only: the 15 roster students as real dolls. social.js runs the
  // day (routines, respect, trouble, fights, couples); here bodies walk to their
  // routine spots through the real doors, gather round NPC fights, defend girls,
  // and only swing at the player when aggroed. Far idle dolls freeze (bodies
  // disabled) so 15 dolls stay playable on Quest; they teleport between routine
  // spots while frozen and wake as the player approaches.
  const studentById = (id) => fighters.find((f) => f.student && f.student.id === id);
  function setFrozen(f, on) {
    if (f.frozen === on) return;
    f.frozen = on;
    for (const b of f.doll.list) { try { b.rb.setEnabled(!on); } catch (e) { /* older rapier */ } }
  }
  function teleportStudent(f, x, z, spot) {   // light place: no body/talk reset
    const yaw = (spot && spot.yaw != null) ? spot.yaw : f.doll.pose.yaw;
    const c = Math.cos(yaw), sn = Math.sin(yaw);
    const seated = !!(spot && spot.seated);
    const st = f.doll.stature || 1;
    f.doll.reset();
    for (const b of f.doll.list) {
      const sp = b.spec.center;
      // seated teleport: trunk at chair height, feet forward, so the frozen
      // mesh already reads as sitting (servo maintains it on wake)
      let ly = sp[1], lz = sp[2];
      if (seated) {
        if (/^(pelvis|chest|head|uarm|farm|hand)/.test(b.spec.id)) ly -= 0.42 * st;
        if (/^foot/.test(b.spec.id)) lz -= 0.40 * st;
        if (/^thigh/.test(b.spec.id)) { ly -= 0.30 * st; lz -= 0.20 * st; }
        if (/^shin/.test(b.spec.id)) { ly -= 0.12 * st; lz -= 0.38 * st; }
      }
      b.rb.setTranslation({ x: sp[0] * c + lz * sn + x, y: ly + ARENA_Y, z: -sp[0] * sn + lz * c + z }, true);
      b.rb.setRotation({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) }, true);
      b.rb.setLinvel({ x: 0, y: 0, z: 0 }, true);
      b.rb.setAngvel({ x: 0, y: 0, z: 0 }, true);
    }
    f.doll.setPose(x, z, yaw, ARENA_Y);
    f.doll.ctl.sit = seated ? 1 : 0; f.doll.S.sit = seated ? 1 : 0;
    f.doll.S.phase = 'stance'; f.doll.S.dead = false; f.meshSynced = false;
    if (f.dopamine && f.dopamine.reset) f.dopamine.reset();  // brain feet/getup must not stay at the old spot
    f.student.x = x; f.student.z = z;
  }
  function studentTarget(f) {
    // where this body wants to be right now, by mode
    if (f.mode === 'fight' && f.fightWith) {
      const o = studentById(f.fightWith);
      if (o) { const p = o.doll.bodies.get('pelvis').rb.translation(); return { x: p.x, z: p.z, stop: 0.92 }; }
    }
    if (f.mode === 'crowd' && f.crowdSpot) return { ...f.crowdSpot, stop: 0.15 };
    if (f.fleeT > 0) {  // scream-and-run: straight away from the player
      const pel = f.doll.bodies.get('pelvis').rb.translation();
      let dx = pel.x - head.x, dz = pel.z - head.z; const d = Math.hypot(dx, dz) || 1;
      return { x: pel.x + dx / d * 9, z: pel.z + dz / d * 9, stop: 0.2 };
    }
    if (f.aggro) return { x: head.x, z: head.z, stop: 1.05 };
    if (f.mode === 'fold') return f.foldSpot || f.spot;
    if (social && social.cliqueStance(f.student.clique) === 'friendly-hireable'
        && Math.hypot(f.doll.pose.x - head.x, f.doll.pose.z - head.z) < 6)
      return { x: head.x + 1.4, z: head.z + 0.6, stop: 0.4 };   // hired muscle follows
    return f.spot;
  }
  function walkStudent(f, dt) {
    if (f.mode === 'locker') return;   // stuffed: trap timer owns him
    if (f.doll.S.phase !== 'stance' || f.doll.S.dead || f.doll.S.held) return;
    // a kneeling / doubled-over student is not walked or turned
    if ((f.doll.S.kneel || 0) > 0.05 || (f.doll.ctl.kneel || 0) > 0.05) return;
    // sitting: only routine seats, never while aggro/fighting/crowd. Stand
    // first (sit eases out), then walk — no sliding off the chair sideways.
    const wantSit = f.mode === 'routine' && !f.aggro && f.spot && f.spot.seated
      && Math.hypot(f.doll.pose.x - f.spot.x, f.doll.pose.z - f.spot.z) < 0.35;
    f.doll.ctl.sit = wantSit ? 1 : 0;
    if (f.doll.S.sit > 0.35 && !wantSit) return;      // still getting up
    if (wantSit) {
      if (f.spot.yaw != null) facePoint(f, { x: f.spot.x - Math.sin(f.spot.yaw),
        z: f.spot.z - Math.cos(f.spot.yaw) }, dt);
      return;                                          // seated: stay put
    }
    if (f.fleeT > 0) f.fleeT -= dt;
    const tgt = studentTarget(f);
    if (!tgt) return;
    // GAIT: 1.7 m/s broke the stepping solver (feet dragged, falls); cap at a
    // fast human walk the gait can actually step at
    const speed = f.fleeT > 0 ? 1.35 : f.mode === 'fight' || f.aggro ? 1.18
      : f.student.clique === 'jock' ? 1.12 : 1.0;
    walkTo(f, tgt, dt, speed);
  }
  const hostileWalk = (f) => f.aggro || f.mode === 'fight' || (escort && escort.f === f);
  function walkTo(f, tgt, dt, speed) {
    const pel = f.doll.bodies.get('pelvis').rb.translation();
    // rebuild door path when the destination zone changes
    const key = tgt.x.toFixed(1) + ',' + tgt.z.toFixed(1);
    f.pathT = (f.pathT || 0) - dt;
    if (f.pathKey !== key && (f.pathT <= 0 || !f.path.length)) {
      f.pathT = 0.5;
      f.pathKey = key;
      f.path = pathPoints(school.zoneAt(pel.x, pel.z), school.zoneAt(tgt.x, tgt.z), tgt);
    }
    let wp = f.path[0] || tgt;
    // furniture detour: straight lines through cafeteria tables put the
    // jock INSIDE the table (hands glitching on its collider). Route via
    // the blocker corner; seated targets approach from behind the bench.
    if (school && f.path.length <= 1 && !hostileWalk(f)) {
      const ap = tgt.seated ? seatApproach(tgt) : null;
      const goal = ap && Math.hypot(pel.x - tgt.x, pel.z - tgt.z) > 0.55 ? ap : tgt;
      const det = detourWaypoint(school.blockers, pel.x, pel.z, goal.x, goal.z);
      if (det) wp = det;
      else if (goal !== tgt) wp = goal;
    }
    // door lane: students used to single-file onto the exact door point and
    // form a pushing line through the player. Each kid takes a lane offset.
    if (f.path.length > 1) {
      const lane = ((fighters.indexOf(f) % 5) - 2) * 0.16;
      wp = { x: wp.x + lane, z: wp.z };
    }
    let dx = wp.x - pel.x, dz = wp.z - pel.z;
    let d = Math.hypot(dx, dz);
    const stop = f.path.length > 1 ? 0.3 : (tgt.stop ?? 0.18);
    if (d < stop && f.path.length > 1) { f.path.shift(); wp = f.path[0]; dx = wp.x - pel.x; dz = wp.z - pel.z; d = Math.hypot(dx, dz); }
    // arrived only at the real target, never at a detour/approach corner
    if (d < stop && Math.hypot(tgt.x - pel.x, tgt.z - pel.z) < Math.max(stop, 0.3)) {
      f.doll.ctl.runAmp = Math.max(0, (f.doll.ctl.runAmp || 0) - dt * 3);
      if (f.mode === 'fight' && f.fightWith) facePoint(f, tgt, dt);
      else if (f.mode === 'crowd' && f.crowdMid) facePoint(f, f.crowdMid, dt);
      else if (f.aggro) facePlayer(f, dt);
      else if (tgt.face) facePoint(f, tgt.face, dt);
      return true;
    }
    // SEPARATION (Quest: line of students pushing the player): personal space
    // from other students and, unless he means to fight/pursue, from the
    // player. Steering repulsion, plus a full stop if the player is right in
    // front of a routine student - he waits / sidesteps, never shoves through.
    let vx = dx / d, vz = dz / d;
    const hostile = f.aggro || f.mode === 'fight' || (escort && escort.f === f);
    if (!hostile) {
      const pdx = pel.x - head.x, pdz = pel.z - head.z;
      const pd = Math.hypot(pdx, pdz);
      if (pd < 0.95 && pd > 1e-4) {
        const w = (0.95 - pd) * 2.6;
        vx += (pdx / pd) * w; vz += (pdz / pd) * w;
        const ahead = -(pdx / pd) * (dx / d) - (pdz / pd) * (dz / d);
        if (pd < 0.58 && ahead > 0.55) return false;   // player in his path: wait
      }
    }
    for (const o of fighters) {
      if (o === f || o.frozen || !o.doll) continue;
      const op = o.doll.pose;
      const odx = pel.x - op.x, odz = pel.z - op.z;
      const od = Math.hypot(odx, odz);
      if (od < 0.72 && od > 1e-4) {
        const w = (0.72 - od) * 1.9;
        vx += (odx / od) * w; vz += (odz / od) * w;
      }
    }
    const vl = Math.hypot(vx, vz) || 1;
    vx /= vl; vz /= vl;
    // ease into the target instead of railing at full speed then stopping dead
    // (torso glide + leg scramble); gait speed follows commanded speed
    const ease = f.path.length > 1 ? 1 : Math.max(0.22, Math.min(1, d / 0.9));
    const step = Math.min(d, speed * ease * dt);
    let nx = f.doll.pose.x + vx * step, nz = f.doll.pose.z + vz * step;
    if (school.blocked(nx, nz, 0.18)) {
      const depthNow = blockerDepth(school.blockers, f.doll.pose.x, f.doll.pose.z, 0.18);
      if (depthNow > 0) {
        // started inside furniture (bench seat): only allow steps that
        // get LESS deep -- the old code disabled collision entirely here
        // and he walked through the table. Try axis slides too.
        const tries = [[nx, nz], [nx, f.doll.pose.z], [f.doll.pose.x, nz]];
        const okTry = tries.find(([tx2, tz2]) =>
          blockerDepth(school.blockers, tx2, tz2, 0.18) < depthNow - 1e-5);
        if (!okTry) return false;
        [nx, nz] = okTry;
      } else {
        // slide along walls/furniture - same pad as the player
        if (!school.blocked(nx, f.doll.pose.z, 0.18)) nz = f.doll.pose.z;
        else if (!school.blocked(f.doll.pose.x, nz, 0.18)) nx = f.doll.pose.x;
        else return false;
      }
    }
    const wantYaw = Math.atan2(-vx, -vz);
    let dy = wantYaw - f.doll.pose.yaw;
    while (dy > Math.PI) dy -= Math.PI * 2;
    while (dy < -Math.PI) dy += Math.PI * 2;
    const yaw = f.doll.pose.yaw + Math.max(-2.0 * dt, Math.min(2.0 * dt, dy));
    f.doll.setPose(nx, nz, yaw, ARENA_Y, true);   // railed root = walking, feet step
    // running read: arm swing amplitude from real commanded speed
    // (prefect pursuit 3.0 m/s = full swing; routine 1.1 = none)
    const spdNow = step / Math.max(dt, 1e-4);
    const ampWant = Math.max(0, Math.min(1, (spdNow - 1.5) / 1.4));
    f.doll.ctl.runAmp = (f.doll.ctl.runAmp || 0) +
      (ampWant - (f.doll.ctl.runAmp || 0)) * Math.min(1, dt * 5);
    return false;
  }
  function facePoint(f, pt, dt) {
    const pel = f.doll.bodies.get('pelvis').rb.translation();
    const want = Math.atan2(-(pt.x - pel.x), -(pt.z - pel.z));
    let d = want - f.doll.pose.yaw;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    if (Math.abs(d) > 0.02)
      f.doll.setPose(f.doll.pose.x, f.doll.pose.z,
        f.doll.pose.yaw + Math.max(-1.7 * dt, Math.min(1.7 * dt, d)), ARENA_Y, true);
  }
  // ---- authority (prefects + teacher), detention, loot, player cash/food
  let playerCash = 0, detention = null, playerFood = null;
  let principalVisit = null;   // locked-in lecture (authority.js), or null
  let escort = null;
  let chaseWanted = false, chaseOn = false;           // {f, outcome, spot, machine} physical drag, no teleport
  const lootProps = [];   // spilled backpack loot on the ground, pickable
  function spawnLoot(x, y, z, spilled) {
    for (const item of spilled) {
      const mesh = new THREE.Mesh(
        item.kind === 'cash' ? new THREE.BoxGeometry(0.16, 0.02, 0.08)
          : new THREE.BoxGeometry(0.10, 0.06, 0.07),
        new THREE.MeshStandardMaterial({
          color: item.kind === 'cash' ? 0x4a9a4f : item.kind === 'snack' ? 0x3a7ab0 : 0xd8d0b8,
          roughness: 0.85 }));
      mesh.position.set(x, y, z); scene.add(mesh);
      lootProps.push({ ...item, mesh, x, y, z,
        vx: (Math.random() - 0.5) * 0.8, vy: 0.6, vz: (Math.random() - 0.5) * 0.8,
        state: 'falling' });
    }
  }
  function lootTick(dt) {
    for (let i = lootProps.length - 1; i >= 0; i--) {
      const l = lootProps[i];
      if (l.state === 'falling') {
        l.vy -= 9.81 * dt; l.x += l.vx * dt; l.y += l.vy * dt; l.z += l.vz * dt;
        if (l.y <= ARENA_Y + 0.04) { l.y = ARENA_Y + 0.04; l.state = 'ground'; }
        l.mesh.position.set(l.x, l.y, l.z);
      }
      for (const k of ['L', 'R']) {   // touch it with a hand = pick it up
        const hp = hands[k].rb.translation();
        if (Math.hypot(hp.x - l.x, hp.y - l.y, hp.z - l.z) < 0.22) {
          if (l.kind === 'cash') {
            playerCash += l.amount;
            lastEvent = '+$' + l.amount + '  (CASH $' + playerCash + ')';
          } else if (l.kind === 'snack' && !playerFood) {
            playerFood = createFood('snack'); playerFood.hand = k;
            lastEvent = 'SNACK IN HAND - BRING IT TO YOUR MOUTH';
          } else lastEvent = 'PICKED UP ' + l.kind.toUpperCase();
          lastEventT = performance.now();
          scene.remove(l.mesh); lootProps.splice(i, 1);
          break;
        }
      }
    }
    // player eating: bite only when the food reaches your mouth
    if (playerFood) {
      const hp = hands[playerFood.hand].rb.translation();
      const r = biteFood(playerFood, hp, head, dt);
      if (r === 'bite') { lastEvent = 'BITE (' + playerFood.bites + ' LEFT)'; lastEventT = performance.now(); }
      if (r === 'finished') { playerFood = null; lastEvent = 'ALL GONE'; lastEventT = performance.now(); }
    }
    // detention: scribble 3 lines on the classroom chalkboard
    if (detention) {
      for (const k of ['L', 'R']) {
        const r = detention.stroke(hands[k].rb.translation());
        if (r === 'line') {
          announce('DETENTION LINE ' + detention.D.done + '/3 - DOOR LOCKED',
            null, null, 4);
        } else if (r === 'released') {
          detention = null;
          announce('DETENTION DONE - YOU ARE FREE', 'idle',
            { x: -7, y: 1.6, z: 17.5 }, 4);
          break;
        }
      }
    }
  }
  // ---- gestures/cash, combat depth, classes/menu, hiding, sounds, backpack wear
  // Pure rules in gesture.js / classes.js / world.js (tested headless); this layer
  // feeds them real hands/bodies and applies outcomes. NOT headset-verified.
  const gestureTracker = createGestureTracker();
  const reportCard = createReportCard({ hitFeedback: playerCalib.calib.hitFeedback });
  const reportMenu = createMenu(reportCard, playerCalib);
  let daySchedule = scheduleForDay(1);
  let classTrack = { slot: null, subject: null, attended: false, score: 0, problem: null, strokes: [], stroke: null, potion: [], reps: createRepCounter() };
  const stepper = createStepper();
  const strapSpring = createStrapSpring();
  let demand = null;              // { f, machine }
  let friendly = null;            // { f, kind, phase, t } bump/hug/kiss
  let friendlyHold = { kind: null, t: 0 };
  const friendlyCool = {};        // studentId+kind -> clock when retry ok
  let playerHealth = 100;         // kiss bonus overheals to 125
  let wornBag = null;             // fighter whose backpack the player wears
  let heldBag = null;             // fighter whose backpack is in a hand
  let leafCut = null;
  let jump = { air: false, vy: 0, y: 0, baseY: 0 };
  // PLAYER HEIGHT (school jump): the old 3.4 m/s launch lifted the whole play space
  // 0.59 m for 0.69 s - higher than a standing human jump and floaty in the headset.
  // 2.6 m/s gives 0.34 m at the top for 0.53 s (a real standing vertical jump).
  const JUMP_V = 2.6;
  // A reset or a VR session change must cancel a jump in progress: the jump is a
  // play-space Y offset (_offM). If _offM is cleared while jump.y > 0, the rest of
  // the fall is applied to the fresh space and the player stays below the floor.
  function cancelJump() { jump.air = false; jump.vy = 0; jump.y = 0; }
  let playerVel = { x: 0, z: 0 }, prevHead = { x: head.x, z: head.z };
  let hideNow = { hidden: false, kind: null, spot: null };
  const throwProps = [];          // grabbable book/chair (thrown-impact rules)
  function spawnThrowProps() {
    if (!school || throwProps.length) return;
    const defs = [
      { kind: 'book', x: -6.2, y: 0.82, z: 16.5, s: [0.22, 0.05, 0.16], c: 0x7a3a2a },
      { kind: 'book', x: -5.4, y: 0.82, z: 17.8, s: [0.22, 0.05, 0.16], c: 0x2a4a7a },
      { kind: 'chair', x: 6.5, y: 0.45, z: -2.0, s: [0.42, 0.85, 0.42], c: 0x8a6a3a },
      { kind: 'rock', x: 3.0, y: 0.12, z: 8.0, s: [0.16, 0.13, 0.15], c: 0x777777 },
      { kind: 'brick', x: -9.5, y: 0.08, z: 6.0, s: [0.22, 0.07, 0.11], c: 0x9a4a38 },
    ];
    for (const d of defs) {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(...d.s),
        new THREE.MeshStandardMaterial({ color: d.c, roughness: 0.85 }));
      mesh.position.set(d.x, d.y, d.z); scene.add(mesh);
      throwProps.push({ ...d, mesh, vx: 0, vy: 0, vz: 0, held: null, flying: false, home: { x: d.x, y: d.y, z: d.z } });
    }
  }
  spawnThrowProps();
  const evt = (t) => { lastEvent = t; lastEventT = performance.now(); };
  function nearestStudent(maxD) {
    let best = null, bd = maxD;
    for (const f of fighters) {
      if (!f.student || f.frozen || f.body.B.dead) continue;
      const p = f.doll.bodies.get('pelvis').rb.translation();
      const d = Math.hypot(p.x - head.x, p.z - head.z);
      if (d < bd) { bd = d; best = f; }
    }
    return best;
  }
  // ---- extras (extras.js): hats/glasses/beanie, locker stuffing, english
  // letter tiles, art guide, science bottles, dorm sleep, jock football,
  // students selling. Pure rules tested in test/extras_test.mjs; this layer
  // owns meshes/hands. NOT headset-verified.
  let extrasInit = false;
  const sleepHold = createSleepHold(2.5);
  const shopState = createShopState();
  let letterPick = null, letterTiles = [], artGuide = null, bottles = [];
  let football = null, footballBody = null, fbThrowT = 3, fbPrevVy = 0, fbBounceCool = 0, fbHitCool = 0, fbCatchCool = 0;
  const edge = { L: { trig: false, grip: false }, R: { trig: false, grip: false } };
  let shopSel = 0, shopCool = 0, classHintT = 0, bottleCool = 0;
  function accessoryMesh(def) {
    const g = new THREE.Group();
    const mat = new THREE.MeshStandardMaterial({ color: def.color, roughness: 0.85 });
    if (def.kind === 'cap') {
      const dome = new THREE.Mesh(new THREE.SphereGeometry(0.115, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2), mat);
      dome.scale.y = 0.78;
      const brim = new THREE.Mesh(new THREE.CylinderGeometry(0.105, 0.115, 0.018, 14, 1, false, -0.9, 1.8), mat);
      brim.position.set(0, 0.005, def.backwards ? 0.10 : -0.10);
      brim.rotation.y = def.backwards ? Math.PI : 0;
      g.add(dome, brim);
    } else if (def.kind === 'beanie') {
      const dome = new THREE.Mesh(new THREE.SphereGeometry(0.12, 14, 9, 0, Math.PI * 2, 0, Math.PI * 0.62), mat);
      dome.scale.y = 0.9;
      const band = new THREE.Mesh(new THREE.CylinderGeometry(0.122, 0.125, 0.055, 14, 1, true), mat);
      band.position.y = -0.01;
      g.add(dome, band);
    } else { // glasses: two rims + bridge + temples, worn on the face (-Z front)
      const rimG = new THREE.TorusGeometry(0.037, 0.006, 6, 18);
      for (const sx of [-1, 1]) {
        const rim = new THREE.Mesh(rimG, mat);
        rim.position.set(sx * 0.045, 0, 0);
        const temple = new THREE.Mesh(new THREE.BoxGeometry(0.008, 0.008, 0.11), mat);
        temple.position.set(sx * 0.085, 0.012, 0.055);
        g.add(rim, temple);
      }
      const bridge = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.007, 0.007), mat);
      g.add(bridge);
    }
    g.traverse((o) => { if (o.isMesh) o.castShadow = true; });
    // real CC0 asset replaces the procedural mesh when it loads.
    // Cap/beanie GLBs are baked to head size (0.205 wide, band-bottom
    // origin, asset_work3/process_assets.py) -- the old scales made the
    // cap 0.24x0.38m and the fisherman hat a 0.25m "beanie": huge hats.
    // Grey texture x student colour = tinted hat.
    const real = def.kind === 'glasses' ? ['assets/props/glasses.glb', 0.082, 0, 0]
      : def.kind === 'cap' ? ['assets/props/cap.glb', 1, 0, def.backwards ? 0 : Math.PI]
      : ['assets/props/beanie.glb', 1, 0, 0];
    new GLTFLoader().loadAsync(real[0]).then((gl) => {
      const m = gl.scene;
      m.scale.setScalar(real[1]); m.position.y = real[2]; m.rotation.y = real[3];
      if (def.kind !== 'glasses') m.traverse((o) => {
        if (o.isMesh && o.material) { o.material = o.material.clone();
          o.material.color = new THREE.Color(def.color); }
      });
      g.clear(); g.add(m);
    }).catch(() => {});
    return g;
  }
  function extrasSetup() {
    extrasInit = true;
    for (const f of fighters) {
      if (!f.student) continue;
      const def = accessoryFor(f.student.id);
      if (!def) continue;
      f.accessory = createAccessoryState(def.kind);
      f.accessory.def = def;
      f.accessory.mesh = accessoryMesh(def);
      // hat/glasses scale with the student's stature (was fixed size on
      // every head, so it sank into taller students' crowns)
      f.accessory.stature = statureFor(f.student.h);
      f.accessory.scale = f.accessory.stature * (def.hatScale || 1);
      f.accessory.mesh.scale.set(f.accessory.scale, f.accessory.scale * (def.hatScaleY || 1), f.accessory.scale);
      scene.add(f.accessory.mesh);
    }
    // science bottles on the teacher desk (pick your ingredient)
    for (const b of ingredientBottles()) {
      const m = new THREE.Group();
      const body = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.05, 0.17, 10),
        new THREE.MeshStandardMaterial({ color: b.color, roughness: 0.35 }));
      const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.032, 0.06, 8),
        new THREE.MeshStandardMaterial({ color: 0x333a44, roughness: 0.5 }));
      neck.position.y = 0.115;
      m.add(body, neck); m.position.set(b.x, b.y, b.z); scene.add(m);
      bottles.push({ ...b, mesh: m });
    }
    // football for the jocks (courtyard): REAL rigid body (ball.js). The old
    // kinematic state machine snapped to the grip, floated in the hand, passed
    // through walls/students and bounced with a footstep sound.
    football = createFootball(5.5, ARENA_Y + 0.1, -2);
    giSetup();
    shoeSetup();
    footballBody = createFootballBody(THREE, RAPIER, world, scene,
      { x: 5.5, y: ARENA_Y + 0.1, z: -2 });
  }
  function knockAccessoryCheck(f, part, j, dir) {
    const a = f.accessory;
    if (!a || a.state !== 'worn') return;
    const ko = f.body && f.body.B.state === 'ko';
    if (!accessoryKnockOff(a.kind, part, j, ko)) return;
    const hp = f.doll.bodies.get('head').rb.translation();
    const d = dir && (dir.x || dir.z) ? dir
      : { x: hp.x - head.x, z: hp.z - head.z };
    if (knockAccessoryOff(a, { x: hp.x, y: hp.y + 0.1, z: hp.z }, d,
        Math.min(2, 0.7 + j / 60)))
      evt(f.student.name.toUpperCase() + "'S " + a.kind.toUpperCase() + ' FLIES OFF');
  }
  function accessoryTick(dt) {
    for (const f of fighters) {
      const a = f.accessory;
      if (!a || !a.mesh) continue;
      // KO'd on the ground: it shakes loose even without a head hit
      if (a.state === 'worn' && f.body.B.state === 'ko')
        knockAccessoryCheck(f, 'head', 99, null);
      if (a.state === 'worn') {
        const hb = f.doll.bodies.get('head').rb;
        const hp = hb.translation(), hq = hb.rotation();
        // seat from measured head geometry (extras.hatFit): cap band
        // just above the brow, beanie pulled down to it, natural tilt.
        const sc = a.stature || a.scale || 1;
        const fit = hatFit(a.kind, f.student && f.student.id);
        const off = { x: 0, y: fit.y * sc, z: fit.z * sc };
        const w = rotV(hq, off);
        a.x = hp.x + w.x; a.y = hp.y + w.y; a.z = hp.z + w.z;
        a.mesh.position.set(a.x, a.y, a.z);
        a.mesh.quaternion.set(hq.x, hq.y, hq.z, hq.w);
        if (fit.tilt) a.mesh.rotateX(fit.tilt);
        a.mesh.visible = f.mode !== 'locker';
      } else if (a.state === 'player-worn') {
        headForward(fwd);
        a.x = head.x + fwd.x * 0.02; a.y = head.y + 0.13; a.z = head.z + fwd.z * 0.02;
        a.mesh.position.set(a.x, a.y, a.z);
        a.mesh.quaternion.copy(headQ);
        a.mesh.visible = true;
        for (const k of ['L', 'R']) {   // grip it off your own head
          const hp = hands[k].rb.translation();
          if (hands[k].closed && Math.hypot(hp.x - a.x, hp.y - a.y, hp.z - a.z) < 0.3) {
            a.state = 'held'; a.holder = k; evt(a.kind.toUpperCase() + ' OFF YOUR HEAD');
            break;
          }
        }
      } else if (a.state === 'held') {
        const hp = hands[a.holder].rb.translation();
        a.x = hp.x; a.y = hp.y - 0.04; a.z = hp.z;
        a.mesh.position.set(a.x, a.y, a.z);
        a.mesh.rotation.x += dt * 2;
        if (!hands[a.holder].closed) {
          const v = hands[a.holder].vel;
          a.holder = null;
          if (Math.hypot(hp.x - head.x, hp.y - head.y, hp.z - head.z) < 0.42
              && Math.hypot(v.x, v.y, v.z) < 1.0) {
            a.state = 'player-worn'; evt('YOU WEAR THE ' + a.kind.toUpperCase());
          } else {
            a.state = 'flying';
            a.vx = v.x * 1.05; a.vy = v.y * 1.05 + 0.3; a.vz = v.z * 1.05;
            a.spin = 5; a.groundT = 0;
          }
        }
      } else { // flying / ground: physical pickup with a closed hand
        const ev = stepAccessory(a, dt, ARENA_Y);
        if (ev === 'reclaimed') evt(f.student.name.toUpperCase() + ' TAKES HIS '
          + a.kind.toUpperCase() + ' BACK');
        a.mesh.position.set(a.x, a.y, a.z);
        a.mesh.rotation.set(a.rot, a.rot * 0.7, 0);
        a.mesh.visible = true;
        for (const k of ['L', 'R']) {
          if (!hands[k].closed) continue;
          const hp = hands[k].rb.translation();
          if (Math.hypot(hp.x - a.x, hp.y - a.y, hp.z - a.z) < 0.3) {
            a.state = 'held'; a.holder = k;
            evt(a.kind.toUpperCase() + ' IN HAND - let go by your head to wear it');
            break;
          }
        }
      }
    }
  }

  // Parody sneakers (Amine GND Nike Shoes, Sketchfab CC-BY; swoosh geometry
  // removed, red accents recoloured per outfit). Slides wearers keep baked
  // slides. One merged vertex-coloured mesh per foot, follows foot body.
  const SHOE_COLORS = { marcus:[0xf2f2f5,0x2a4a8a], dre:[0x1a1d24,0xd81f26],
    arjun:[0xf2f2f5,0x3a6ab0], russ:[0x22242a,0xb81c22], cole:[0xf2f2f5,0xe08a1e],
    billy:[0xf5f1d7,0xa6232a], charlie:[0xe8ecf2,0x4a6a9a], sam:[0xd8dce2,0x2a4a8a],
    keisha:[0xf2f2f5,0x8a2a9a], valeria:[0xf7d9e0,0xd84a72], riley:[0x22242a,0xd81f26] };
  function shoeSetup() {
    new GLTFLoader().loadAsync('assets/props/shoe-parody.glb').then((gl) => {
      let src = null; gl.scene.traverse((o) => { if (o.isMesh) src = o; });
      if (!src) return;
      for (const f of fighters) {
        if (!f.student || !SHOE_COLORS[f.student.id]) continue;
        const [upper, accent] = SHOE_COLORS[f.student.id].map((c) => new THREE.Color(c));
        f.shoes = {};
        for (const side of ['L', 'R']) {
          const geo = src.geometry.clone();
          const col = geo.attributes.color;
          if (col) for (let i = 0; i < col.count; i++) {
            const r = col.getX(i), g = col.getY(i);
            const c = (r > 0.3 && g < 0.25) ? accent : upper;
            col.setXYZ(i, c.r, c.g, c.b);
          }
          const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({
            vertexColors: true, roughness: 0.65, side: THREE.DoubleSide }));
          mesh.scale.setScalar(statureFor(f.student.h) * (side === 'R' ? -1 : 1));
          mesh.scale.y = Math.abs(mesh.scale.y); mesh.scale.z = Math.abs(mesh.scale.z);
          scene.add(mesh); f.shoes[side] = mesh;
        }
      }
    }).catch(() => {});
  }
  const _shoeQ = new THREE.Quaternion(), _shoeFlip = new THREE.Quaternion()
    .setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI);
  function shoeTick() {
    for (const f of fighters) {
      if (!f.shoes) continue;
      for (const side of ['L', 'R']) {
        const mesh = f.shoes[side]; if (!mesh) continue;
        const b = f.doll.bodies.get('foot' + side); if (!b) continue;
        const t = b.rb.translation(), q = b.rb.rotation();
        const sc = statureFor(f.student.h);
        mesh.position.set(t.x, t.y - 0.044 * sc, t.z);
        _shoeQ.set(q.x, q.y, q.z, q.w).multiply(_shoeFlip); // toe +Z -> doll front -Z
        mesh.quaternion.copy(_shoeQ);
        mesh.visible = f.mode !== 'locker';
      }
    }
  }

  // detachable BJJ-gi/sweatshirt (cream f5f1d7, NOT black belt): worn by
  // Billy the wrestler, grip-pull his chest to take it off, let go near
  // another fighter to fit it on them, near yourself to wear it.
  let giTop = null;
  function giSetup() {
    const g = new THREE.Group();
    // Billy's gi is the agreed real asset: Tulio Portela BJJ Gi character
    // (Sketchfab CC-BY) jacket+lapels+sleeves+brown belt extracted, body
    // removed (asset_work_sketchfab/bjj-gi-top.glb), not homemade.
    // Procedural below is only the load-failure fallback.
    new GLTFLoader().loadAsync('assets/props/gi-top.glb').then((gl) => {
      gl.scene.rotation.y = Math.PI;   // lapels (+Z in GLB) to doll front (-Z)
      g.clear(); g.add(gl.scene);
    }).catch(() => {});
    // Worn fit eye-checked front/3-4/back (gi-variants2.png): at scale 1
    // centred chest-0.05 the shirt shoulders poked ~8 cm above the gi
    // shoulder slope (student shoulder top 1.527 vs gi edge 1.445 at
    // |x|=0.15) and chest poked through the lapel V. Scale 1.15 centred
    // chest+0.01 covers shoulders, lapels clean, no collar turtleneck
    // (1.10-1.13 ringed the neck). Group scale also sizes the fallback.
    g.scale.setScalar(1.15);
    const cloth = new THREE.MeshStandardMaterial({ color: 0xf5f1d7, roughness: 0.95, side: THREE.DoubleSide });
    const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.21, 0.24, 0.52, 14, 1, true), cloth);
    torso.scale.z = 0.72; g.add(torso);
    const lapel = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.5, 0.02),
      new THREE.MeshStandardMaterial({ color: 0xe2dcc0, roughness: 0.95 }));
    lapel.position.set(0.06, 0, -0.155); lapel.rotation.z = 0.35; g.add(lapel);
    const lapel2 = lapel.clone(); lapel2.position.x = -0.06; lapel2.rotation.z = -0.35; g.add(lapel2);
    for (const sx of [-1, 1]) {
      const sleeve = new THREE.Mesh(new THREE.CylinderGeometry(0.085, 0.075, 0.42, 10, 1, true), cloth);
      sleeve.position.set(sx * 0.27, -0.08, 0); sleeve.rotation.z = sx * 0.35; g.add(sleeve);
    }
    const belt = new THREE.Mesh(new THREE.CylinderGeometry(0.245, 0.245, 0.07, 14, 1, true),
      new THREE.MeshStandardMaterial({ color: 0x8a6a3a, roughness: 0.9, side: THREE.DoubleSide }));
    belt.scale.z = 0.72; belt.position.y = -0.24; g.add(belt);
    scene.add(g);
    giTop = { mesh: g, state: 'worn', wearer: 'billy', holder: null, x: 22, y: 1.2, z: 6, vy: 0 };
  }
  function giTick(dt) {
    if (!giTop) return;
    const a = giTop;
    if (a.state === 'worn') {
      const f = fighters.find((x) => x.student && x.student.id === a.wearer);
      if (!f) { a.state = 'ground'; return; }
      const ch = f.doll.bodies.get('chest').rb.translation();
      const cq = f.doll.bodies.get('chest').rb.rotation();
      a.x = ch.x; a.y = ch.y + 0.01; a.z = ch.z;   // gi centre: see giSetup fit note
      a.mesh.position.set(a.x, a.y, a.z);
      a.mesh.quaternion.set(cq.x, cq.y, cq.z, cq.w);
      a.mesh.visible = f.mode !== 'locker';
      for (const k of ['L', 'R']) {  // grip-pull it off him
        if (!hands[k].closed) continue;
        const hp = hands[k].rb.translation();
        if (Math.hypot(hp.x - a.x, hp.y - a.y, hp.z - a.z) < 0.34) {
          a.state = 'held'; a.holder = k;
          evt('GI TOP OFF ' + f.student.name.toUpperCase() + ' - let go on a fighter to fit it');
          break;
        }
      }
    } else if (a.state === 'held') {
      const hp = hands[a.holder].rb.translation();
      a.x = hp.x; a.y = hp.y - 0.15; a.z = hp.z;
      a.mesh.position.set(a.x, a.y, a.z);
      a.mesh.rotation.y += dt * 1.5;
      if (!hands[a.holder].closed) {
        a.holder = null;
        let best = null, bd = 0.85;
        for (const f of fighters) {
          if (!f.student) continue;
          const ch = f.doll.bodies.get('chest').rb.translation();
          const d = Math.hypot(ch.x - a.x, ch.z - a.z);
          if (d < bd) { bd = d; best = f; }
        }
        if (best) {
          a.state = 'worn'; a.wearer = best.student.id;
          evt('GI TOP FITS ' + best.student.name.toUpperCase());
        } else { a.state = 'ground'; a.vy = 0; }
      }
    } else {  // ground: falls, grip to pick up
      a.vy -= 9.8 * dt; a.y = Math.max(ARENA_Y + 0.12, a.y + a.vy * dt);
      a.mesh.position.set(a.x, a.y, a.z);
      a.mesh.rotation.x = Math.PI / 2.4;
      for (const k of ['L', 'R']) {
        if (!hands[k].closed) continue;
        const hp = hands[k].rb.translation();
        if (Math.hypot(hp.x - a.x, hp.y - a.y, hp.z - a.z) < 0.32) {
          a.state = 'held'; a.holder = k; evt('GI TOP IN HAND'); break;
        }
      }
    }
  }
  function lockerTick(dt) {
    // stuff a beaten/gripped student into a locker: hold him at the locker
    if (grip && grip.f && grip.f.student && grip.f.mode !== 'locker') {
      const f = grip.f;
      const pel = f.doll.bodies.get('pelvis').rb.translation();
      const locker = nearestLocker(school.hiding, pel, 1.15);
      const ctx = demandCtx(f);
      const ready = lockerStuffReady({ ko: f.body.B.state === 'ko',
        folded: f.mode === 'fold', gripped: true, health: ctx.health });
      if (locker && ready.ok) {
        f.lockerHold = (f.lockerHold || 0) + dt;
        if (f.lockerHold > 0.15 && f.lockerHold < 0.3)
          evt('SHOVING ' + f.student.name.toUpperCase() + ' IN THE LOCKER...');
        if (f.lockerHold >= 1.0) {
          const r = tryStuffInLocker({ ko: f.body.B.state === 'ko',
            folded: f.mode === 'fold', gripped: true, health: ctx.health }, true);
          f.lockerHold = 0; grip = null;
          f.mode = 'locker'; f.lockerSpot = locker;
          f.lockerTrap = createLockerTrap(14);
          teleportStudent(f, locker.x, locker.z, { yaw: f.doll.pose.yaw });
          setFrozen(f, true);
          if (f.character && f.character.group) f.character.group.visible = false;
          evt(f.student.name.toUpperCase() + ' STUFFED IN A LOCKER');
          playClip('slam_free', 0.9, { x: locker.x, y: 1.2, z: locker.z });
          const witnessed = fighters.some((o) => o.authority && !o.frozen
            && Math.hypot(o.doll.pose.x - head.x, o.doll.pose.z - head.z) < 10
            && losClear((x, z) => school.blocked(x, z, 0.05),
              o.doll.pose.x, o.doll.pose.z, head.x, head.z));
          if (witnessed && r.ok) social.offense('locker', { targetId: f.student.id });
          camOffense = true;
        }
      } else f.lockerHold = 0;
    }
    for (const f of fighters) {
      if (f.mode !== 'locker' || !f.lockerTrap) continue;
      const heldShut = ['L', 'R'].some((k) => {
        const hp = hands[k].rb.translation();
        return hands[k].closed && Math.hypot(hp.x - f.lockerSpot.x,
          hp.z - f.lockerSpot.z) < 0.7;
      });
      const ev = f.lockerTrap.update(dt, heldShut);
      if (ev === 'bang') {
        playClip('slam_free', 0.45, { x: f.lockerSpot.x, y: 1.2, z: f.lockerSpot.z });
        if (Math.hypot(head.x - f.lockerSpot.x, head.z - f.lockerSpot.z) < 4)
          evt('BANG BANG - ' + f.student.name.toUpperCase() + ' WANTS OUT');
      } else if (ev === 'escaped') {
        const dx = head.x - f.lockerSpot.x, dz = head.z - f.lockerSpot.z;
        const d = Math.hypot(dx, dz) || 1;
        f.mode = 'routine'; f.lockerTrap = null;
        setFrozen(f, false);
        if (f.character && f.character.group) f.character.group.visible = true;
        teleportStudent(f, f.lockerSpot.x + (dx / d) * 0.85,
          f.lockerSpot.z + (dz / d) * 0.85, {});
        f.aggro = f.student.temp !== 'timid';
        if (f.talk) f.talk.event('angry');
        evt(f.student.name.toUpperCase() + ' BURSTS OUT OF THE LOCKER');
      }
    }
  }
  function classExtrasTick(dt) {
    const subject = classTrack.subject;
    const inClass = school.zoneAt(head.x, head.z) === 'classroom';
    classHintT -= dt; bottleCool -= dt;
    // art: guide shape drawn on the board, same points that get scored
    if (subject === 'art') {
      if (!artGuide) {
        const pts = guideWorldPoints(
          artGuidePoints(artShapeForDay(classTrack.day || 1)),
          school.chalkboard.rect);
        const geo = new THREE.BufferGeometry().setFromPoints(
          pts.map((p) => new THREE.Vector3(p.x, p.y, p.z)));
        artGuide = new THREE.Line(geo, new THREE.LineBasicMaterial({
          color: 0xffd24a, transparent: true, opacity: 0.9 }));
        scene.add(artGuide);
        evt('ART: TRACE THE ' + artShapeForDay(classTrack.day || 1).toUpperCase()
          + ' ON THE BOARD (grip = pencil)');
      }
      artGuide.visible = true;
    } else if (artGuide) { scene.remove(artGuide); artGuide = null; }
    if (subject !== 'english' && letterTiles.length) {
      for (const t of letterTiles) scene.remove(t.mesh);
      letterTiles = []; letterPick = null;
    }
    if (!inClass || !subject) return;
    classTrack.attended = true;
    if (subject === 'english' && classTrack.scramble) {
      if (!letterPick || letterPick.L.word !== classTrack.scramble.word) {
        for (const t of letterTiles) scene.remove(t.mesh);
        letterTiles = [];
        letterPick = createLetterPick(classTrack.scramble);
        letterPick.L.tiles.forEach((tile, i) => {
          const cv = document.createElement('canvas'); cv.width = cv.height = 96;
          const c = cv.getContext('2d');
          c.fillStyle = '#e8dcc0'; c.fillRect(0, 0, 96, 96);
          c.fillStyle = '#2a2c31'; c.font = 'bold 64px sans-serif';
          c.textAlign = 'center'; c.textBaseline = 'middle';
          c.fillText(tile.ch.toUpperCase(), 48, 52);
          const tex = new THREE.CanvasTexture(cv);
          const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.24, 0.04),
            new THREE.MeshStandardMaterial({ map: tex, roughness: 0.85 }));
          mesh.position.set(-8.5 + i * 0.32, 1.25, 18.35);
          mesh.rotation.y = Math.PI;
          scene.add(mesh);
          letterTiles.push({ tile, mesh });
        });
        evt('ENGLISH: UNSCRAMBLE "' + classTrack.scramble.scrambled.toUpperCase()
          + '" - trigger a letter tile in order');
      }
      if (classHintT <= 0) {
        classHintT = 7;
        evt('UNSCRAMBLE ' + classTrack.scramble.scrambled.toUpperCase()
          + '  ->  ' + (letterPick.L.guess.toUpperCase() || '_')
          + '  (' + classTrack.scramble.hint + ')');
      }
      for (const { tile, mesh } of letterTiles) {
        mesh.material.color.setHex(tile.used ? 0x8a9a7a : 0xffffff);
        mesh.position.y = tile.used ? 1.05 : 1.25;
        for (const k of ['L', 'R']) {
          const hp = hands[k].rb.translation();
          const trig = hands[k].trigger > 0.55;
          if (trig && !edge[k].trig
              && Math.hypot(hp.x - mesh.position.x, hp.y - mesh.position.y,
                hp.z - mesh.position.z) < 0.34) {
            const r = letterPick.pick(tile.id);
            if (r.event === 'correct') {
              classTrack.score = Math.max(classTrack.score, r.score);
              evt('ENGLISH CORRECT: ' + r.guess.toUpperCase());
              classTrack.scramble = makeWordScramble(); letterPick = null;
            } else if (r.event === 'wrong') {
              evt('NOT "' + r.guess.toUpperCase() + '" - TRY AGAIN');
            } else evt('SPELLING: ' + (r.guess.toUpperCase() || '_'));
          }
        }
      }
    }
    if (subject === 'science' && bottleCool <= 0) {
      for (const b of bottles) for (const k of ['L', 'R']) {
        if (!hands[k].closed) continue;
        const hp = hands[k].rb.translation();
        if (Math.hypot(hp.x - b.x, hp.y - b.y, hp.z - b.z) >= 0.3) continue;
        bottleCool = 0.9;
        const r = addIngredient(classTrack.potion, b.ingredient);
        classTrack.potion = r.potion;
        classTrack.score = Math.max(classTrack.score, r.score);
        evt('ADDED ' + b.ingredient.toUpperCase() + ': ' + r.result.toUpperCase()
          + (r.reason ? ' (' + r.reason + ')' : '')
          + '  [' + (classTrack.potion.join('+') || 'empty beaker') + ']');
        if (r.result === 'explode') audio.slam(1);
        break;
      }
      if (classHintT <= 0) {
        classHintT = 9;
        evt('SCIENCE: grab ingredient bottles on the teacher desk - order matters');
      }
    }
  }
  function sleepTick(dt) {
    const bed = nearestBed(school.beds, head, 'boys', 1.7);
    const held = hands.L.trigger > 0.55 || hands.R.trigger > 0.55;
    const r = sleepHold.update(dt, !!bed, held);
    if (bed && held && r.progress > 0 && !r.slept && classHintT <= 0) {
      classHintT = 0.8;
      evt('SLEEPING... ' + Math.round(r.progress * 100) + '% (hold trigger)');
    } else if (bed && !held && sleepHold.S.progress === 0 && classHintT <= 0
        && school.zoneAt(head.x, head.z) === 'dorm-boys') {
      classHintT = 8;
      evt('YOUR BED - hold trigger to sleep until tomorrow');
    }
    if (r.slept) {
      social.update(601, { player: { x: head.x, z: head.z }, playerHidden: false });
      const day = social.peek().day;
      restockShop(shopState, day);
      announce('DAY ' + day + ' - YOU SLEPT IT OFF', 'idle',
        { x: head.x, y: 1.6, z: head.z }, 5);
    }
  }
  function footballTick(dt) {
    if (!football || !footballBody) return;
    const rb = footballBody.rb;
    const jocks = fighters.filter((f) => f.student && f.student.clique === 'jock'
      && !f.aggro && f.mode === 'routine' && f.student.activity === 'football'
      && f.doll.S.phase === 'stance');
    fbThrowT -= dt; fbBounceCool -= dt; fbHitCool -= dt; fbCatchCool -= dt;
    // sync the plain state from the rigid body (rules read x/y/z/vx/vy/vz)
    const syncFb = () => {
      const p = footballBody.sync(), v = rb.linvel();
      football.x = p.x; football.y = p.y; football.z = p.z;
      football.vx = v.x; football.vy = v.y; football.vz = v.z;
      return v;
    };
    let vel = syncFb();
    const speed = Math.hypot(vel.x, vel.y, vel.z);
    const held = football.state === 'held-jock' || football.state === 'held-player';
    if (!held) {
      // bounce sound: real impact (was falling fast, now rebounding near floor),
      // leather thump with steep distance falloff, silent past ~14 m
      if (fbBounceCool <= 0 && fbPrevVy < -1.3 && vel.y > fbPrevVy + 1.0
          && football.y < ARENA_Y + 0.22) {
        const dEar = Math.hypot(football.x - earPos.x, football.y - earPos.y, football.z - earPos.z);
        const vol = dEar > 14 ? 0 : Math.min(1, -fbPrevVy / 6) / Math.pow(1 + Math.max(0, dEar - 1) * 0.5, 2);
        if (audio.ballBounce) audio.ballBounce(vol);
        fbBounceCool = 0.18;
      }
      football.state = (speed > 1.1 || football.y > ARENA_Y + 0.3) ? 'flying' : 'ground';
    }
    fbPrevVy = vel.y;

    if (football.state === 'held-jock' && football.holder
        && !jocks.includes(football.holder)) {
      football.state = 'ground'; football.holder = null;   // he got in a fight: drop it
      footballBody.setHeld(false);
    }
    if (football.state === 'held-jock' && football.holder) {
      const h = football.holder;
      const hand = h.doll.bodies.get('handR').rb.translation();
      footballBody.follow(hand.x, hand.y + 0.02, hand.z, dt);
      syncFb();
      const other = jocks.find((f) => f !== h);
      if (other && fbThrowT <= 0) {
        const op = other.doll.bodies.get('chest').rb.translation();
        const d = Math.hypot(op.x - football.x, op.z - football.z);
        if (d > 2.5 && d < 11) {
          const t = Math.max(0.55, d / 9);
          footballBody.throwWith({
            x: (op.x - football.x) / t,
            y: (op.y + 0.15 - football.y) / t + 0.5 * 9.81 * t,
            z: (op.z - football.z) / t }, 7);
          football.state = 'flying'; football.target = other; football.holder = null;
          fbCatchCool = 0.15;
          fbThrowT = 2.4 + Math.random() * 1.8;
        } else fbThrowT = 0.8;
      } else if (!other) {
        football.state = 'ground'; football.holder = null; footballBody.setHeld(false);
      }
    } else if (football.state === 'held-player') {
      const h = hands[football.holder];
      const ht = handTrack(football.holder);
      // HANDOFF H: palm offset from the tracked hand target and grip orientation
      const palm = _ballOff.set(football.holder === 'R' ? -1 : 1, 0, 0)
        .applyQuaternion(h.grip).multiplyScalar(0.1);
      footballBody.follow(ht.x + palm.x, ht.y + palm.y - 0.02, ht.z + palm.z, dt, h.quat);
      syncFb();
      if (!h.gripClosed) {
        // release: tracked-hand window velocity + hand angular term at the palm,
        // out of held mode first; grip only (trigger does not throw)
        const tv = trackedHandVel(football.holder, 0.09);
        const wv = trackedHandAngVel(football.holder, 0.09);
        const v = { x: tv.x + (wv.y * palm.z - wv.z * palm.y),
          y: tv.y + (wv.z * palm.x - wv.x * palm.z),
          z: tv.z + (wv.x * palm.y - wv.y * palm.x) };
        footballBody.setHeld(false);
        footballBody.throwWith(v, { x: wv.x, y: wv.y, z: wv.z });
        const sp = Math.hypot(v.x, v.y, v.z);
        fbCatchCool = 0.15;
        football.state = 'flying'; football.target = null; football.holder = null;
        if (sp > 1.6) evt('YOU THROW THE FOOTBALL');
      }
    } else if (football.state === 'flying') {
      // jock catch (targeted throw only)
      const t = football.target;
      if (t && catchCheck(football,
          (() => { const cp = t.doll.bodies.get('chest').rb.translation();
            return { x: cp.x, y: cp.y + 0.15, z: cp.z }; })(), t.student.skill)) {
        football.state = 'held-jock'; football.holder = t; football.target = null;
        footballBody.setHeld(true);
      }
      // player catch: grip closed, hand-to-capsule surface gap < FIST_R + 0.07,
      // with a short cooldown after any throw so it cannot re-catch on release
      if (football.state === 'flying' && fbCatchCool <= 0) {
        const q = rb.rotation();
        const axX = 2 * (q.x * q.y + q.w * q.z), axY = 1 - 2 * (q.x * q.x + q.z * q.z),
          axZ = 2 * (q.y * q.z - q.w * q.x);
        for (const k of ['L', 'R']) {
          if (!hands[k].gripClosed) continue;
          const ht = handTrack(k);
          const rx = ht.x - football.x, ry = ht.y - football.y, rz = ht.z - football.z;
          const tt = Math.max(-0.045, Math.min(0.045, rx * axX + ry * axY + rz * axZ));
          const cx = football.x + axX * tt, cy = football.y + axY * tt, cz = football.z + axZ * tt;
          const surf = Math.hypot(ht.x - cx, ht.y - cy, ht.z - cz) - (footballBody.radius || 0.088);
          if (surf < FIST_R + 0.07) {
            football.state = 'held-player'; football.holder = k; football.target = null;
            footballBody.setHeld(true);
            evt('YOU CATCH THE FOOTBALL - throw it back');
            break;
          }
        }
      }
      // smacks the player / a student: Rapier already bounced it off them;
      // this only adds the damage + callout, once per impact
      if (football.state === 'flying' && fbHitCool <= 0 && speed > 3.2
          && Math.hypot(head.x - football.x, head.y - football.y, head.z - football.z) < 0.34) {
        evt('FOOTBALL SMACKS YOU IN THE FACE');
        playerHit(football, Math.min(1.4, speed / 8));
        playClip('smacked', 0.9, { x: football.x, y: football.y, z: football.z });
        football.target = null; fbHitCool = 0.6;
      } else if (football.state === 'flying' && !football.target && fbHitCool <= 0
          && speed > 2.5) {
        for (const f of fighters) {
          if (!f.student || f.frozen || f.body.B.dead) continue;
          const hp2 = f.doll.bodies.get('head').rb.translation();
          if (Math.hypot(football.x - hp2.x, football.y - hp2.y, football.z - hp2.z) < 0.32) {
            const hit = thrownImpact('football', speed, false, f.student.skill);
            damage(f, 'head', Math.max(6, hit.damage), { x: football.x, y: football.y, z: football.z },
              'ball', { x: football.vx, y: 0, z: football.vz });
            knockAccessoryCheck(f, 'head', 30, { x: football.vx, z: football.vz });
            evt('FOOTBALL TO ' + f.student.name.toUpperCase() + "'S FACE");
            fbHitCool = 0.6;
            break;
          }
        }
      }
    } else { // ground: a jock picks it up, or the player does (hand on the ball)
      if (fbCatchCool <= 0) {
        const q = rb.rotation();
        const axX = 2 * (q.x * q.y + q.w * q.z), axY = 1 - 2 * (q.x * q.x + q.z * q.z),
          axZ = 2 * (q.y * q.z - q.w * q.x);
        for (const k of ['L', 'R']) {
          if (!hands[k].gripClosed) continue;
          const ht = handTrack(k);
          const rx = ht.x - football.x, ry = ht.y - football.y, rz = ht.z - football.z;
          const tt = Math.max(-0.045, Math.min(0.045, rx * axX + ry * axY + rz * axZ));
          const cx = football.x + axX * tt, cy = football.y + axY * tt, cz = football.z + axZ * tt;
          const surf = Math.hypot(ht.x - cx, ht.y - cy, ht.z - cz) - (footballBody.radius || 0.088);
          if (surf < 0.10) {
            football.state = 'held-player'; football.holder = k;
            footballBody.setHeld(true);
            evt('FOOTBALL IN HAND'); break;
          }
        }
      }
      if (football.state === 'ground' && jocks.length) {
        const near = jocks.find((f) => Math.hypot(f.doll.pose.x - football.x,
          f.doll.pose.z - football.z) < 1.1);
        if (near) {
          football.state = 'held-jock'; football.holder = near; fbThrowT = 1.2;
          footballBody.setHeld(true);
        }
      }
    }
    syncFb();
  }
  function shopTick(dt) {
    shopCool -= dt;
    restockShop(shopState, social.peek().day);
    const seller = nearestStudent(1.7);
    if (!seller || seller.aggro || seller.mode === 'fight') return;
    const offers = offerFor(seller.student.id);
    if (!offers.length) return;
    shopSel = ((shopSel % offers.length) + offers.length) % offers.length;
    if (shopCool <= 0) {
      shopCool = 6;
      evt(seller.student.name.toUpperCase() + ' SELLS: '
        + offers.map((o, i) => (i === shopSel ? '>' : '') + o.label + ' $' + o.price).join('  ')
        + '  (grip=cycle, trigger=buy, cash $' + playerCash + ')');
    }
    for (const k of ['L', 'R']) {
      const gripNow = hands[k].gripAmt > 0.6, trigNow = hands[k].trigger > 0.55;
      if (gripNow && !edge[k].grip) { shopSel++; shopCool = 0; }
      if (trigNow && !edge[k].trig) {
        const o = offers[shopSel % offers.length];
        const r = buyItem(shopState, seller.student.id, o.id, playerCash);
        if (r.ok) {
          playerCash = r.cash;
          if (o.id === 'snack' || o.id === 'soda') {
            if (!playerFood) { playerFood = createFood('snack'); playerFood.hand = k; }
          } else if (o.id === 'gum') gumCount++;
          evt('BOUGHT ' + o.label + ' FROM ' + seller.student.name.toUpperCase()
            + ' -$' + r.price + ' (cash $' + playerCash + ')');
          if (seller.talk) seller.talk.event('idle');
        } else evt(r.reason === 'no-cash' ? 'NOT ENOUGH CASH ($' + playerCash + ')'
          : o.label + ' SOLD OUT');
        shopCool = 0;
      }
    }
  }
  function extrasTick(dt) {
    if (!social || !school) return;
    if (!extrasInit) extrasSetup();
    accessoryTick(dt);
    shoeTick();
    giTick(dt);
    lockerTick(dt);
    classExtrasTick(dt);
    sleepTick(dt);
    shopTick(dt);
    for (const k of ['L', 'R']) {
      edge[k].trig = hands[k].trigger > 0.55;
      edge[k].grip = hands[k].gripAmt > 0.6;
    }
  }
  function demandCtx(f) {
    const B = f.body.B;
    const health = Math.max(0, Math.min(1, 1 - (1 - B.blood / 5.2) * 0.5 - B.pain * 0.35));
    return {
      beaten: f.mode === 'fold' || B.state === 'ko' || health < 0.45,
      threatened: !!(grip && grip.f === f && /chest|head/.test(grip.part || '')),
      grabbed: !!(grip && grip.f === f),
      health,
    };
  }
  function onGesture(g) {
    if (g === 'shoo') {
      if (demand) { demand.machine.update(0, { gesture: 'shoo' }); evt('LET HIM GO'); demand = null; }
      if (grip && grip.f && grip.f.student) { grip = null; evt('SHOO - RELEASED'); }
      const f = nearestStudent(3.5);
      if (f && f.mode === 'fold') { f.foldT = Math.min(f.foldT, 0.5); if (f.talk) f.talk.event('sorry'); }
      return;
    }
    if (g !== 'come-here' || demand) return;
    const f = nearestStudent(4.5);
    if (!f) return;
    f.student.cash = f.backpack ? f.backpack.loot.cash : 5;
    f.student.hasBackpack = !!(f.backpack && f.backpack.state === 'worn');
    demand = { f, machine: createDemand(f.student) };
    const ctx = demandCtx(f);
    f.student.health = ctx.health;
    const out = demand.machine.update(0, { gesture: 'come-here', ctx });
    if (out.includes('refused')) { evt(f.student.name.toUpperCase() + ' IS NOT SCARED OF YOU'); demand = null; }
    else evt('COME HERE, ' + f.student.name.toUpperCase());
  }
  function friendlyCtx(f) {
    return { trust: social.relations.get(f.student.id, 'player'),
      attraction: social.bonds.attractionOf(f.student.id),
      partner: social.bonds.isPartner(f.student.id),
      fear: f.student.memory.fear, aggro: f.aggro,
      fighting: f.mode === 'fight' || !!f.fightWith,
      ko: f.body.B.state === 'ko', dead: f.body.B.dead };
  }
  function endFriendly() {
    if (friendly) friendly.f.doll.ctl.friendly = null;
    friendly = null; friendlyHold = { kind: null, t: 0 };
  }
  function friendlyTick(dt) {
    if (!social) return;
    headForward(fwd);
    const chest = { x: head.x, y: head.y - 0.35, z: head.z };
    if (friendly) {
      const f = friendly.f, pel = f.doll.bodies.get('pelvis').rb.translation();
      const dist = Math.hypot(pel.x - head.x, pel.z - head.z);
      friendly.t += dt;
      facePlayer(f, dt);
      if (friendly.phase === 'reject') {
        f.doll.ctl.friendly = 'reject';
        if (friendly.t > 0.9) endFriendly();
        return;
      }
      if (friendly.kind === 'fist-bump') {
        f.doll.ctl.friendly = 'bump';
        if (friendly.t > 0.75) {
          haptic('L', 0.5, 40); haptic('R', 0.5, 40);
          social.interactPlayer(f.student.id, 'hangout');
          evt('FIST BUMP - ' + f.student.name.toUpperCase());
          if (f.talk) f.talk.event('idle');
          endFriendly();
        }
        return;
      }
      if (friendly.kind === 'hug' && friendly.phase === 'approach') {
        f.doll.ctl.friendly = 'hug';
        if (dist > 0.72) {  // step in, arms open
          const dx = head.x - pel.x, dz = head.z - pel.z, dl = Math.hypot(dx, dz) || 1;
          f.doll.setPose(f.doll.pose.x + dx / dl * dt * 0.9,
            f.doll.pose.z + dz / dl * dt * 0.9, f.doll.pose.yaw, ARENA_Y, true);
        } else { friendly.phase = 'close'; friendly.t = 0;
          haptic('L', 0.4, 80); haptic('R', 0.4, 80); }
        if (friendly.t > 3) endFriendly();
        return;
      }
      if (friendly.kind === 'hug' && friendly.phase === 'close') {
        f.doll.ctl.friendly = 'hugclose';
        if (friendly.t > 1.2) {
          social.interactPlayer(f.student.id, 'hangout');
          evt('HUG - ' + f.student.name.toUpperCase());
          // persistent liking? she/he leans in first (consent) - kiss offer
          const gate = friendlyGate('kiss', f.student,
            { ...friendlyCtx(f), consentLean: true });
          if (gate.accept) {
            friendly = { f, kind: 'kiss', phase: 'lean', t: 0 };
            f.doll.ctl.friendly = 'lean';
            evt(f.student.name.toUpperCase() + ' LEANS IN - LEAN IN TO KISS');
          } else endFriendly();
        }
        return;
      }
      if (friendly.kind === 'kiss' && friendly.phase === 'lean') {
        f.doll.ctl.friendly = 'lean';   // consent lean, held, no grab
        if (dist < 0.62) { friendly.phase = 'kiss'; friendly.t = 0; }
        else if (friendly.t > 4 || dist > 1.6) { evt('MOMENT PASSED'); endFriendly(); }
        return;
      }
      if (friendly.kind === 'kiss' && friendly.phase === 'kiss') {
        const tl = kissTimeline(friendly.t);
        f.doll.ctl.friendly = 'lean';
        comfortVig.fade = Math.max(comfortVig.fade, tl.fade * 0.92);
        if (tl.done) {
          playerHealth = Math.min(125, playerHealth + tl.bonus);
          social.interactPlayer(f.student.id, 'compliment');
          haptic('L', 0.3, 60); haptic('R', 0.3, 60);
          evt('KISS - ' + f.student.name.toUpperCase() +
            '  HEALTH +' + tl.bonus + ' (' + Math.round(playerHealth) + ')');
          if (f.talk) f.talk.event('idle');
          endFriendly();
        }
        return;
      }
      endFriendly(); return;
    }
    // detect offer pose, held steady (a punch is fast, an offer is held)
    const pose = friendlyPose({
      L: { pos: hands.L.rb.translation(), close: hands.L.close },
      R: { pos: hands.R.rb.translation(), close: hands.R.close } },
      chest, { x: fwd.x, z: fwd.z });
    if (!pose || grip || demand) { friendlyHold = { kind: null, t: 0 }; return; }
    if (friendlyHold.kind !== pose) friendlyHold = { kind: pose, t: 0 };
    friendlyHold.t += dt;
    if (friendlyHold.t < 0.35) return;
    const f = nearestStudent(1.9);
    friendlyHold = { kind: null, t: 0 };
    if (!f) return;
    const key = f.student.id + pose;
    if ((friendlyCool[key] || 0) > clock) return;
    const gate = friendlyGate(pose, f.student, friendlyCtx(f));
    friendlyCool[key] = clock + (gate.accept ? 2.5 : 5);
    if (gate.accept) {
      friendly = { f, kind: pose, phase: pose === 'hug' ? 'approach' : 'meet', t: 0 };
      evt((pose === 'hug' ? 'HUG? ' : 'FIST BUMP? ') + f.student.name.toUpperCase());
    } else {
      friendly = { f, kind: pose, phase: 'reject', t: 0 };
      evt(f.student.name.toUpperCase() + (pose === 'hug'
        ? ' STEPS BACK - NOT CLOSE ENOUGH' : ' LEAVES YOU HANGING'));
      if (f.talk) f.talk.event('angry');
    }
  }
  function gestureTick(dt) {
    if (!social) return;
    headForward(fwd);
    const chest = { x: head.x, y: head.y - 0.35, z: head.z };
    for (const k of ['L', 'R']) {
      const hp = hands[k].rb.translation();
      const g = gestureTracker.feed(k, hp,
        { close: hands[k].close, chest, forward: { x: fwd.x, z: fwd.z } }, clock);
      if (g) onGesture(g);
    }
    friendlyTick(dt);
    if (demand) {
      const f = demand.f, ctx = demandCtx(f);
      f.student.health = ctx.health;
      const out = demand.machine.update(dt, { ctx });
      for (const e of out) {
        if (e === 'begging' && f.talk) f.talk.event('beg');
        if (e === 'refused') { evt(f.student.name.toUpperCase() + ' PULLS AWAY'); demand = null; }
        if (e === 'handed-over') {
          const give = demand.machine.D.lastGive, cash = demand.machine.D.lastCash || 0;
          if (cash > 0) { playerCash += cash; }
          if ((give === 'backpack' || give === 'both-small') && f.backpack) {
            const pel = f.doll.bodies.get('pelvis').rb.translation();
            detachBackpack(f, 'handover', (head.x - pel.x) * 0.4, (head.z - pel.z) * 0.4);
          }
          evt(f.student.name.toUpperCase() + ' HANDS IT OVER' + (cash ? ' +$' + cash : ''));
          if (f.talk) f.talk.event('sorry');
          demand = null;
        }
      }
    }
  }
  // combat depth tick: wall slam, wrist drive, arm-behind hold, thrown props
  function combatTick(dt) {
    if (grip && grip.f && grip.f.student) {
      const f = grip.f, ch = f.doll.bodies.get('chest').rb;
      const cp = ch.translation(), cv = ch.linvel();
      // wall slam: driven into a school wall fast, close to it
      if (school && (f.wallCool || 0) <= 0) {
        const sp = Math.hypot(cv.x, cv.z);
        const ahead = school.blocked(cp.x + (cv.x / (sp || 1)) * 0.35, cp.z + (cv.z / (sp || 1)) * 0.35);
        const ws = wallSlam(sp, ahead ? 0.2 : 2);
        if (ws.slam) {
          f.wallCool = 1.2;
          damage(f, 'chest', ws.damage, cp, 'wall', { x: cv.x / (sp || 1), y: 0, z: cv.z / (sp || 1) });
          evt('WALL SLAM'); playClip('slam_free', 1, cp);
        }
      }
      f.wallCool = Math.max(0, (f.wallCool || 0) - dt);
      // wrist-grab drive: holding his hand/wrist, walking drives him; big guys resist
      if (/^(hand|farm)/.test(grip.part || '')) {
        const drive = wristGrabDrive(playerVel, f.student);
        const pel = f.doll.bodies.get('pelvis').rb;
        pel.applyImpulse({ x: drive.fx * dt, y: 0, z: drive.fz * dt }, true);
        if (!f.aggro && Math.random() < dt * 0.5 && f.talk) f.talk.event('angry');
      }
      // arm bent behind his back: steady = begging, jerk = dislocation/break
      if (/^(farm|hand)/.test(grip.part || '')) {
        const hp = handTrack(grip.hand);
        const back = { x: cp.x - fwd.x * 0, z: cp.z }; // chest centre reference
        const behind = (hp.x - back.x) * Math.sin(f.doll.pose.yaw) + (hp.z - back.z) * Math.cos(f.doll.pose.yaw);
        const angle = behind > 0.12 ? 55 + Math.min(35, behind * 90) : 20;
        const hv = trackedHandVel(grip.hand, 0.08);
        const jerk = Math.hypot(hv.x, hv.y, hv.z);
        const hold = armBehindHold(angle, hands[grip.hand].gripAmt, jerk > 1.8 ? jerk : 0);
        if (hold.state === 'beg' && (f.begCool || 0) <= 0) {
          f.begCool = 2.5; if (f.talk) f.talk.event('beg'); evt('PLEASE DONT BREAK MY ARM');
        } else if ((hold.state === 'dislocate' || hold.state === 'break') && !f.armBroke) {
          f.armBroke = true;
          damage(f, grip.part, hold.state === 'break' ? 60 : 40, hp, 'joint', null);
          playClip('bone_break', 1.1, hp);
          evt(hold.state === 'break' ? 'ARM BROKEN' : 'SHOULDER DISLOCATED');
          grip = null;
        }
        f.begCool = Math.max(0, (f.begCool || 0) - dt);
      }
    }
    // SHIRT GRAB: grabbed student sinks toward his knees (ctl.kneel in
    // bodyStep) and grabs YOUR arm with both hands, struggling - hands
    // driven to your forearm, pulling down/out, not flailing
    if (grip && grip.f && grip.f.student && /chest|head/.test(grip.part || '') &&
        grip.f.doll.S.phase === 'stance') {
      const f = grip.f;
      const hp = handTrack(grip.hand);
      for (const side of ['L', 'R']) {
        const hand = f.doll.bodies.get('hand' + side);
        if (!hand) continue;
        const p = hand.rb.translation(), v = hand.rb.linvel();
        const tx = hp.x + (side === 'L' ? 0.05 : -0.05), ty = hp.y - 0.06, tz = hp.z;
        const dx = tx - p.x, dy = ty - p.y, dz = tz - p.z;
        const d = Math.hypot(dx, dy, dz) || 1;
        const want = Math.min(2.2, d * 9);
        hand.rb.setLinvel({ x: v.x + (dx / d * want - v.x) * 0.55,
          y: v.y + (dy / d * want - v.y) * 0.55,
          z: v.z + (dz / d * want - v.z) * 0.55 }, true);
        hand.weaken = Math.min(hand.weaken, 0.5);
      }
      // struggle: he hauls down on your arm in pulses, knees buckling
      if (Math.sin(grip.t * 5.2) > 0.55) {
        const pel = f.doll.bodies.get('pelvis').rb;
        pel.applyImpulse({ x: 0, y: -26 * dt * 8, z: 0 }, true);
      }
    }
    if (grip && grip.f && grip.f.student && grip.f.aggro && grip.t > 1.2) {
      const f = grip.f;
      f.shoveT = (f.shoveT || 2.5) - dt;
      if (f.shoveT <= 0) {
        f.shoveT = 2.5;
        const impulse = 20 + (f.student.skill || 0.4) * 55;
        const strength = grip.second ? 0.95 : 0.45;
        if (shoveCancelsGrab(impulse, strength)) {
          grip = null; evt(f.student.name.toUpperCase() + ' SHOVES YOU OFF');
          if (f.talk) f.talk.event('angry');
        } else evt(f.student.name.toUpperCase() + ' SHOVES - YOU HOLD ON');
      }
    }
  }
  // HANDOFF H: prop/bag pickup is scored, not first-hit. Returns the best candidate
  // (or null) without committing, so tryGrab can compare it with ball and body parts.
  function tryGrabProp(k, bodyGap) {
    const hp = handTrack(k);
    let best = null;
    for (const p of throwProps) {
      if (p.held) continue;
      const half = p.half != null ? p.half : 0.07;
      const gap = Math.hypot(hp.x - p.x, hp.y - p.y, hp.z - p.z) - half;
      if (gap > 0.10) continue;
      if (!best || gap < best.score) best = { type: 'prop', p, gap, score: gap };
    }
    // backpack: grip a loose bag = IN YOUR HAND, visible and grabbable. A ground bag
    // never steals a grab from a body part closer than 0.12 m unless the hand reaches
    // behind the player (own bag on the back).
    headForward(fwd);
    for (const f of fighters) {
      if (!f.backpack) continue;
      const bp = f.backpack;
      const act = backpackPickup(bp.state);
      if (!act) continue;
      const gap = Math.hypot(hp.x - bp.x, hp.y - bp.y, hp.z - bp.z) - 0.12;
      if (gap > 0.13) continue;
      const behind = ((hp.x - head.x) * fwd.x + (hp.z - head.z) * fwd.z) < -0.05;
      if (bodyGap != null && bodyGap < 0.12 && !behind) continue;
      const score = gap + 0.04;   // body has a -0.03 bias, so a bag must be clearly closer
      if (!best || score < best.score) best = { type: 'bag', f, bp, gap, score, act, behind };
    }
    return best;
  }
  function grabThrowProp(k, p) {
    p.held = k; p.flying = false; evt(p.kind.toUpperCase() + ' IN HAND'); return true;
  }
  function grabBag(k, f, act) {
    const bp = f.backpack;
    if (wornBag === f) wornBag = null;
    if (heldBag && heldBag !== f) {   // one bag at a time: drop the other
      heldBag.backpack.state = 'thrown'; heldBag.backpack.t = 25;
      heldBag.backpack.vx = heldBag.backpack.vz = 0; heldBag.backpack.vy = 0.2;
    }
    heldBag = f;
    bp.state = 'player-held'; bp.holder = k; bp.t = 999;
    bp.vx = bp.vy = bp.vz = 0; bp.zipHand = null;
    bp.fvx = bp.fvy = bp.fvz = 0; bp.haveF = false;
    evt(act === 'take-off' ? 'BACKPACK OFF - IN YOUR HAND'
      : 'BACKPACK IN HAND - shake it, unzip it, or let go behind your back to wear it');
    return true;
  }
  function releaseProp(k) {
    const tv = trackedHandVel(k, 0.09);
    if (heldBag && heldBag.backpack.holder === k) {
      const f = heldBag, bp = f.backpack, hp = hands[k].rb.translation();
      const v = tv, speed = Math.hypot(v.x, v.y, v.z);
      headForward(fwd);
      const behind = -((hp.x - head.x) * fwd.x + (hp.z - head.z) * fwd.z);
      heldBag = null; bp.holder = null;
      if (backpackReleaseAction(behind, speed) === 'wear') {
        wornBag = f; bp.state = 'player-worn';
        evt('BACKPACK ON YOUR BACK - squeeze it behind you to take it off');
      } else {
        bp.state = 'thrown'; bp.t = 25; bp.spin = 4;
        bp.vx = v.x; bp.vy = v.y + 0.2; bp.vz = v.z;
        evt(speed > 1.6 ? 'THREW THE BACKPACK' : 'DROPPED THE BACKPACK');
      }
      return true;
    }
    for (const p of throwProps) {
      if (p.held !== k) continue;
      p.held = null;
      const v = tv;
      p.vx = v.x; p.vy = v.y; p.vz = v.z;
      p.flying = Math.hypot(p.vx, p.vy, p.vz) > 1.2;
      if (p.flying) evt('THREW ' + p.kind.toUpperCase());
      return true;
    }
    return false;
  }
  // drawable chalkboard: index/trigger hand at the board draws chalk,
  // grip hand wipes (eraser). Either hand, independent strokes; state is
  // school.chalkboard.serialize() (multiplayer-ready, chalk.js). During
  // detention scribbling, touching the board draws without the trigger.
  const chalkHands = { L: false, R: false };
  function chalkTick() {
    if (!school || !school.chalkboard) return;
    const cb = school.chalkboard;
    let dirty = false;
    for (const k of ['L', 'R']) {
      const hp = hands[k].rb.translation();
      const uv = boardUV(hp, cb.rect, 0.06);
      const atBoard = uv && uv.dist > -0.05 && uv.dist < 0.42;
      const drawing = atBoard && hands[k].trigger > 0.3;
      const erasing = atBoard && !drawing && hands[k].gripAmt > 0.3;
      const detentionDraw = atBoard && !!detention && !erasing;
      if (drawing || erasing || detentionDraw) {
        if (cb.state.draw(k, uv, { erase: erasing })) dirty = true;
        chalkHands[k] = true;
      } else if (chalkHands[k]) {
        cb.state.endStroke(k);
        chalkHands[k] = false;
      }
    }
    if (dirty) cb.refresh();
  }
  // classes / watch / menu / hiding / footsteps / worn backpack / punishments
  function systemsTick(dt) {
    if (!social || !school) return;
    if (chaseWanted !== chaseOn) { chaseOn = chaseWanted; if (audio.chase) audio.chase(chaseOn); }
    chaseWanted = !!escort;
    chalkTick();
    schoolLifeTick(dt);
    const st = social.peek();
    const frac = st.frac != null ? st.frac : 0;
    if (classTrack.day !== st.day) { classTrack.day = st.day; daySchedule = scheduleForDay(st.day); }
    const cur = classAt(frac, daySchedule);
    const slot = cur ? cur.slot : null;
    if (slot !== classTrack.slot) {
      if (classTrack.slot && classTrack.subject) {
        const letter = reportCard.record(classTrack.subject, classTrack.attended, classTrack.score);
        evt(classTrack.subject.toUpperCase() + ' GRADE ' + letter + (classTrack.attended ? '' : ' (SKIPPED)'));
        reportCard.addPortfolio(classTrack.subject + ' day ' + st.day + ': ' + letter);
      }
      classTrack = { day: st.day, slot, subject: cur ? cur.subject : null, attended: false,
        score: 0, problem: cur && cur.subject === 'math' ? makeMathProblem() : null,
        scramble: cur && cur.subject === 'english' ? makeWordScramble() : null,
        strokes: [], stroke: null, potion: [], reps: createRepCounter(), artPts: [] };
      if (cur) evt('CLASS: ' + cur.subject.toUpperCase() + (classTrack.problem ? '  ' + classTrack.problem.text + ' = ?' : '')
        + (classTrack.scramble ? '  UNSCRAMBLE: ' + classTrack.scramble.scrambled.toUpperCase() : ''));
    }
    if (cur) {
      const zone = school.zoneAt(head.x, head.z);
      const inClass = zone === 'classroom' || (cur.subject === 'gym' && zone === 'courtyard');
      if (inClass) classTrack.attended = true;
      // physical class work with the right hand while in the room
      if (inClass) {
        const hp = hands.R.rb.translation();
        if (cur.subject === 'gym') {
          const before = classTrack.reps.reps;
          classTrack.reps.update(hp.y);
          if (classTrack.reps.reps > before) evt('REP ' + classTrack.reps.reps);
          classTrack.score = Math.max(classTrack.score, gymScore(classTrack.reps.reps));
        } else if (hands.R.gripAmt > 0.6) {
          // pencil down: stroke in board plane (classroom chalkboard at z~18.85)
          const pt = { x: (hp.x + 7) / 2.4, y: (hp.y - 0.9) / 1.2 };
          if (!classTrack.stroke) classTrack.stroke = [];
          classTrack.stroke.push(pt);
          classTrack.artPts.push(pt);
        } else if (classTrack.stroke && classTrack.stroke.length > 2) {
          classTrack.strokes.push(classTrack.stroke); classTrack.stroke = null;
          if (cur.subject === 'math' && classTrack.problem) {
            const r = checkMathAnswer(classTrack.problem, classTrack.strokes);
            if (r.recognized != null) {
              classTrack.score = r.correct ? 1 : 0.2;
              evt(r.correct ? 'MATH CORRECT' : 'MATH WRONG - YOU WROTE ' + r.recognized);
              classTrack.problem = makeMathProblem(); classTrack.strokes = [];
            }
          } else if (cur.subject === 'art') {
            const target = artGuidePoints(artShapeForDay(classTrack.day || 1));
            classTrack.score = Math.max(classTrack.score, traceScore(target, classTrack.artPts));
          }
        }
        // science: ingredient CHOICE via bottles on the teacher desk
        // (classExtrasTick) — wrong order fizzles, acid+soda explodes
      }
    }
    // hiding: locker/trash still, bush crouch (head low), tree elevated.
    // A jump lifts the play space, not the body: measure height with it removed,
    // so a jump cannot count as crouching or as up a tree.
    const bodyY = head.y - (jump.air ? jump.y : 0);
    const crouching = bodyY < 1.25;
    hideNow = hideState({ x: head.x, z: head.z, y: bodyY, speed: Math.hypot(playerVel.x, playerVel.z) },
      school.hiding, { crouching, inTree: bodyY > 2.2 });
    // player footsteps: quiet immersive surface variation (stepper is
    // speed-gated, silent standing still). Outdoor wind/leaf ambience too.
    const pZone = school.zoneAt(head.x, head.z);
    const playerOnMat = onMat(head.x, head.z);
    if (playerOnMat && !stepPlayer.wasOnMat) {
      const billy = fighters.find((w) => w.student && w.student.id === 'billy');
      if (billy && performance.now() - (billy.matStepT || 0) > 6000) {
        billy.matStepT = performance.now();
        sayAs(billy, 'mat_step', { pos: head, vol: 1, priority: 2 });
      }
    }
    stepPlayer.wasOnMat = playerOnMat;
    for (const st of stepper.update(dt, walk.speed, playerOnMat ? 'mat' : surfaceAt(pZone), jump.air))
      if (st.play && audio.step) audio.step(st.volume, st.surface);
    if (audio.ambient) audio.ambient(pZone === 'courtyard' || pZone === 'outside');
    confineTick(dt);
    extrasTick(dt);
    // held backpack: hangs from the gripping hand, in plain sight; the
    // other hand can unzip it and shaking the holding hand rattles it
    // (backpackGroundTick handles both for player-held too)
    if (heldBag && heldBag.backpack) {
      // HANDOFF H: damped follow to the tracked hand + palm offset in grip orientation
      const bp = heldBag.backpack, kH = bp.holder || 'R', h = hands[kH], ht = handTrack(kH);
      const sign = kH === 'R' ? -1 : 1;
      const off = _ballOff.set(sign * 0.04, -0.20, -0.02).applyQuaternion(h.grip);
      const tx = ht.x + off.x, ty = ht.y + off.y, tz = ht.z + off.z;
      const om = 16, d = Math.min(0.05, Math.max(0, dt || 1 / 72));
      if (!bp.haveF) { bp.haveF = true; bp.fvx = bp.fvy = bp.fvz = 0; }
      const stepAxis = (x, v, target) => {
        const ex = x - target;
        const e = Math.exp(-om * d);
        const c = v + om * ex;
        const nx = target + (ex + c * d) * e;
        const nv = (v - om * c * d) * e;
        return [nx, nv];
      };
      [bp.x, bp.fvx] = stepAxis(bp.x, bp.fvx, tx);
      [bp.y, bp.fvy] = stepAxis(bp.y, bp.fvy, ty);
      [bp.z, bp.fvz] = stepAxis(bp.z, bp.fvz, tz);
      const sp = Math.hypot(bp.fvx, bp.fvy, bp.fvz);
      if (sp > 6) { const sc = 6 / sp; bp.fvx *= sc; bp.fvy *= sc; bp.fvz *= sc; }
      if (bp.mesh) {
        bp.mesh.visible = true;
        bp.mesh.position.set(bp.x, bp.y, bp.z);
        if (h.quat) bp.mesh.quaternion.copy(h.quat);
        else { headForward(fwd); bp.mesh.rotation.set(0, Math.atan2(-fwd.x, -fwd.z), 0); }
      }
    }
    // worn backpack: stretchy straps lag behind your back, tilt spills loot
    if (wornBag && wornBag.backpack && wornBag.backpack.mesh) {
      headForward(fwd);
      const yaw = Math.atan2(-fwd.x, -fwd.z);
      const off = wearOffset(yaw);
      const anchor = { x: head.x + off.x, y: head.y - 0.55, z: head.z + off.z };
      const bp = wornBag.backpack;
      const force = strapSpring.step(dt, anchor, bp, bp);
      bp.vx = (bp.vx || 0) + (force.x / 3 - 2.2 * (bp.vx || 0)) * dt;
      bp.vy = (bp.vy || 0) + (force.y / 3 - 9.81 * 0.25 - 2.2 * (bp.vy || 0)) * dt;
      bp.vz = (bp.vz || 0) + (force.z / 3 - 2.2 * (bp.vz || 0)) * dt;
      bp.x += bp.vx * dt; bp.y += bp.vy * dt; bp.z += bp.vz * dt;
      if (force.correction) { bp.x += force.correction.x; bp.y += force.correction.y; bp.z += force.correction.z; }
      bp.mesh.visible = true;
      bp.mesh.position.set(bp.x, bp.y, bp.z);
      bp.mesh.rotation.y = yaw;
      const tilt = Math.min(180, Math.abs(headQ.x) * 220);
      const spilled = tiltSpill(bp.contents, tilt, bp.contents.zip || 0, dt);
      if (spilled && spilled.length) spawnLoot(bp.x, bp.y, bp.z, spilled);
    }
    // leaf-cutting punishment (alternate to detention lines)
    if (leafCut) {
      for (const k of ['L', 'R']) {
        const hp = hands[k].rb.translation();
        const near = Math.hypot(hp.x - head.x, hp.z - head.z) < 0.7 && hp.y < 1.1;
        const r = leafCut.snip(near, hands[k].gripAmt);
        if (r === 'leaf') evt('LEAF CUT ' + leafCut.L.done + '/' + leafCut.L.leaves);
        if (r === 'done') { leafCut = null; evt('PUNISHMENT DONE - YOU ARE FREE'); break; }
      }
    }
  }
  function startPunishment(bustCount, phase) {
    const kind = punishmentFor(bustCount, phase);
    if (kind === 'leaves') { leafCut = createLeafCutting(4); evt('PUNISHMENT: CUT 4 DEAD LEAVES'); return kind; }
    return kind;
  }
  // ---- confinement: principal's office lecture + detention lines ----
  // FIX: a bust teleported you to the principal with no voice line and you
  // could walk straight back out. Now the lecture is served line by line
  // (HUD announcement in front of you + a deep voice clip per line), the
  // door is blocked in applyStick, and confineTick clamps you inside the
  // room (roomscale walking included) until the last line is served.
  // Detention gets the same lock on the classroom until its lines are done.
  let confineHudT = 0;
  function announce(text, voice, pos, holdSec) {
    evt(text);
    // voice arg kept for callers; soldier/principal lines removed, HUD only
    hudShowT = Math.max(hudShowT, holdSec || 4);
    headForward(fwd); placeHud(head, fwd);   // announcement in front of you
  }
  function startPrincipalVisit() {
    principalVisit = createPrincipalVisit();
    for (const e of principalVisit.update(0))   // first line, right now
      if (e.type === 'line')
        announce(e.text + '  (DOOR LOCKED)', e.voice, { x: 0, y: 1.5, z: 16.8 },
          principalVisit.remaining() + 2);
  }
  function confinementRoom() {
    if (principalVisit && principalVisit.locked()) return OFFICE_LOCK;
    if (detention) return CLASSROOM_LOCK;
    return null;
  }
  function confineTick(dt) {
    if (principalVisit) {
      for (const e of principalVisit.update(dt)) {
        if (e.type === 'line')
          announce(e.text + '  (DOOR LOCKED)', e.voice, { x: 0, y: 1.5, z: 16.8 },
            principalVisit.remaining() + 2);
        else if (e.type === 'released') {
          announce('PRINCIPAL: GET OUT. STAY OUT OF TROUBLE.', 'idle',
            { x: 0, y: 1.5, z: 16.8 }, 4);
          principalVisit = null;
        }
      }
    }
    const room = confinementRoom();
    if (!room) return;
    hudShowT = Math.max(hudShowT, 1.2);        // announcement stays up
    confineHudT -= dt;
    if (confineHudT <= 0) {                    // keep it in front of you
      confineHudT = 1;
      headForward(fwd); placeHud(head, fwd);
    }
    const c = clampToRoom(room, head.x, head.z);
    if (c.clamped) stepPlayer(c.x - head.x, c.z - head.z);
  }

  // ---- fire alarm heist + cameras/gum + lunch backpacks (schoollife.js)
  function buildSchoolLife() {
    alarm = createAlarm(); cameras = createCameras();
    // pull stations are the real fire-alarm GLB in school.js at true size;
    // no vr.js red box on top of it (was three stacked alarm visuals).
    // Hand-pull checks below still use ALARM_STATIONS points.
    for (const c of cameras.cams) {              // camera + translucent cone
      const g = new THREE.Group();
      const body = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.12, 0.28),
        new THREE.MeshStandardMaterial({ color: 0x22262e, roughness: 0.4 }));
      const lens = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.045, 0.06, 10),
        new THREE.MeshBasicMaterial({ color: 0xff3040 }));
      lens.rotation.x = Math.PI / 2; lens.position.z = -0.16;
      const cone = new THREE.Mesh(new THREE.ConeGeometry(3.4, 9, 20, 1, true),
        new THREE.MeshBasicMaterial({ color: 0xffd24a, transparent: true,
          opacity: 0.07, depthWrite: false, side: THREE.DoubleSide }));
      cone.rotation.x = -Math.PI / 2 - 0.32; cone.position.set(0, -1.35, -4.2);
      const gumBlob = new THREE.Mesh(new THREE.SphereGeometry(0.055, 8, 6),
        new THREE.MeshStandardMaterial({ color: 0xff7ac0, roughness: 0.9 }));
      gumBlob.position.copy(lens.position); gumBlob.visible = false;
      g.add(body, lens, cone, gumBlob);
      g.position.set(c.x, c.y, c.z); g.rotation.y = c.yaw;
      scene.add(g); camMeshes.set(c.id, { g, cone, gumBlob, lens });
    }
    for (const s of GUM_SPOTS) {                 // pink gum wads to pocket
      const m = new THREE.Mesh(new THREE.SphereGeometry(0.032, 8, 6),
        new THREE.MeshStandardMaterial({ color: 0xd86aa8, roughness: 0.95 }));
      m.scale.set(1, 0.35, 1);   // a chewed wad stuck to the surface, not a ball
      m.position.set(s.x, s.y, s.z); scene.add(m); gumMeshes.push(m);
    }
  }
  let alarmSndT = 0, lunchPhase = null, underGymCool = 0;
  function schoolLifeTick(dt) {
    if (!alarm || !social) return;
    const st = social.peek();
    const playerZone = school.zoneAt(head.x, head.z);
    // gym stairwell door (parking lot, left of boys' dorm). There is no separate
    // underground room: it now honestly leads to the surface gym annex, with a
    // short cooldown + comfort fade so it cannot bounce back. Arrival (15.6, 6)
    // is on the clear gym floor near the west door.
    if (underGymCool > 0) underGymCool -= dt;
    if (school.underGymDoor && underGymCool <= 0
        && Math.hypot(head.x - school.underGymDoor.x, head.z - school.underGymDoor.z) < 1.1) {
      stepPlayer(15.6 - head.x, 6 - head.z);
      if (comfortVig) comfortVig.fade = Math.max(comfortVig.fade || 0, 0.55);
      underGymCool = 2.0;
      evt('GYM - MAT SPARRING, NO TROUBLE');
    }
    // pull a station: closed hand on it
    for (const s of ALARM_STATIONS) for (const k of ['L', 'R']) {
      if (!hands[k].closed) continue;
      const hp = hands[k].rb.translation();
      if (Math.hypot(hp.x - s.x, hp.y - s.y, hp.z - s.z) < 0.38
          && alarm.pull(s.id, 15)) {
        evt('FIRE ALARM - EVERYBODY OUT');
        for (const f of fighters) {              // bags left where they were
          if (!f.student || !f.backpack || f.backpack.state !== 'worn') continue;
          const pel = f.doll.bodies.get('pelvis').rb.translation();
          if (!INSIDE_ZONES.has(school.zoneAt(pel.x, pel.z))) continue;
          Object.assign(f.backpack, { state: 'ground', x: pel.x, y: ARENA_Y + 0.16,
            z: pel.z, vx: 0, vy: 0, vz: 0, t: 999, alarmLeft: true });
        }
      }
    }
    if (alarm.active()) {
      alarmSndT -= dt;
      if (alarmSndT <= 0) { alarmSndT = 0.95; if (audio.alarm) audio.alarm(1); }
      // everyone musters in the courtyard (authority sweeps, then musters)
      fighters.forEach((f, i) => {
        if (f.student && f.mode === 'routine') { f.spot = musterSpot(i); f.pathKey = null; }
        if (f.authority) f.evacSpot = musterSpot(15 + i % 3);
      });
    }
    const studentsOut = fighters.filter((f) => f.student
      && school.zoneAt(f.doll.pose.x, f.doll.pose.z) === 'courtyard').length;
    const authoritySeesPlayer = fighters.some((f) => f.authority && !f.frozen
      && INSIDE_ZONES.has(school.zoneAt(f.doll.pose.x, f.doll.pose.z))
      && Math.hypot(f.doll.pose.x - head.x, f.doll.pose.z - head.z) < 10);
    alarm.update(dt, { playerZone, authoritySeesPlayer, studentsOut });
    for (const e of alarm.drainEvents()) {
      if (e.type === 'headcount') evt('HEADCOUNT ' + e.counted + '/' + e.expected);
      else if (e.type === 'all-clear') evt('ALL CLEAR - NO FIRE');
      else if (e.type === 'drag-out') {
        evt('TEACHER DRAGGED YOU OUTSIDE');
        social.offense('truant', {});
        stepPlayer(0 - head.x, -2 - head.z);
      } else if (e.type === 'return-inside') {
        evt('BACK INSIDE');
        for (const f of fighters) {              // reclaim left bags
          if (f.backpack && f.backpack.alarmLeft && f.backpack.state === 'ground') {
            f.backpack.state = 'worn'; f.backpack.alarmLeft = false;
          }
          if (f.student) { f.spot = routineSpot(f.student, fighters.indexOf(f)); f.pathKey = null; }
        }
      }
    }
    // lunch backpacks beside seats; occasionally forgotten after lunch
    if (st.phase !== lunchPhase) {
      const wasLunch = lunchPhase === 'lunch'; lunchPhase = st.phase;
      if (wasLunch) for (const f of fighters) {
        if (!f.backpack || !f.backpack.lunchBag || f.backpack.state !== 'ground') continue;
        f.backpack.lunchBag = false;
        if (rollForgotten()) {
          f.backpack.forgotten = true;
          f.backpack.t = forgottenReturnTime();
          evt(f.student.name.toUpperCase() + ' FORGOT HIS BACKPACK');
        } else f.backpack.state = 'worn';
      }
    }
    if (st.phase === 'lunch') for (const f of fighters) {
      if (!f.student || !f.backpack || f.backpack.state !== 'worn') continue;
      if (lunchBackpack(st.phase, f.student.activity) !== 'beside-seat') continue;
      const pel = f.doll.bodies.get('pelvis').rb.translation();
      Object.assign(f.backpack, { state: 'ground', x: pel.x + 0.45,
        y: ARENA_Y + 0.16, z: pel.z, vx: 0, vy: 0, vz: 0, t: 999, lunchBag: true });
    }
    // forgotten bag: owner remembers and takes it back when timer runs out
    for (const f of fighters) {
      if (f.backpack && f.backpack.forgotten && f.backpack.state === 'ground') {
        f.backpack.t -= dt;
        if (f.backpack.t <= 0) { f.backpack.state = 'worn'; f.backpack.forgotten = false; }
      }
    }
    // gum: pocket wads, stick on a camera lens to blind it
    for (const m of gumMeshes) {
      if (!m.visible) continue;
      for (const k of ['L', 'R']) {
        const hp = hands[k].rb.translation();
        if (Math.hypot(hp.x - m.position.x, hp.y - m.position.y, hp.z - m.position.z) < 0.22) {
          m.visible = false; gumCount++; evt('GUM POCKETED x' + gumCount); break;
        }
      }
    }
    if (gumCount > 0) for (const c of cameras.cams) {
      if (c.gumT > 0) continue;
      for (const k of ['L', 'R']) {
        const hp = hands[k].rb.translation();
        if (Math.hypot(hp.x - c.x, hp.y - c.y, hp.z - c.z) < 0.45
            && cameras.stickGum(c.id)) {
          gumCount--; evt('GUM ON CAMERA - IT IS BLIND'); break;
        }
      }
    }
    const camEvts = cameras.update(dt, { x: head.x, z: head.z },
      { hidden: hideNow.hidden, offenseNow: camOffense,
        blocked: (x, z) => school.blocked(x, z, 0.05) }); // walls occlude cones
    camOffense = false;
    for (const e of camEvts) {
      if (e.type === 'camera-offense') {
        evt('CAMERA CAUGHT YOU');
        social.offense('steal', {});
      } else if (e.type === 'gum-fell') evt('GUM FELL OFF A CAMERA');
    }
    for (const c of cameras.cams) {
      const m = camMeshes.get(c.id); if (!m) continue;
      m.cone.visible = c.gumT <= 0;
      m.gumBlob.visible = c.gumT > 0;
      m.lens.material.color.setHex(c.gumT > 0 ? 0x555555 : c.seesPlayer ? 0xffd24a : 0xff3040);
    }
  }
  function authorityTick(f, dt) {
    const a = f.authority;
    const pel = f.doll.bodies.get('pelvis').rb.translation();
    const dist = Math.hypot(pel.x - head.x, pel.z - head.z);
    const st = social.peek();
    const los = losClear((x, z) => school.blocked(x, z, 0.05),
      pel.x, pel.z, head.x, head.z);
    const hidden = !pursuitSeesPlayer(hideNow, dist, los); // sightBroken wired
    const shake = Math.max(...['L', 'R'].map((k) => {
      const v = hands[k].rb.linvel(); return Math.hypot(v.x, v.y, v.z);
    }));
    const down = f.doll.S.phase === 'limp' || f.doll.S.phase === 'recover' ||
      f.doll.S.phase === 'falling' || f.body.B.dead || f.body.B.state === 'ko';
    const ev = f.pursuit.update(dt, { dist, trouble: st.trouble, hidden,
      aggro: f.aggro, shakeSpeed: shake, pursueAt: a.pursueAt, down });
    if (down) {
      f.aggro = false; f.wasPursuing = false; f.doll.ctl.runAmp = 0;
      if (escort && escort.f === f) {
        escort = null;
        lastEvent = a.name.toUpperCase() + ' IS DOWN - RUN!';
        lastEventT = performance.now();
      } else if (ev === 'down') {
        lastEvent = a.name.toUpperCase() + ' IS DOWN - YOU CAN RUN';
        lastEventT = performance.now();
      }
      if (f.frozen) setFrozen(f, false);   // his fall/get-up stays physical
      return;
    }
    const pursuing = f.pursuit.P.state === 'pursue' || f.pursuit.P.state === 'grabbed';
    if (pursuing && !f.wasPursuing && audio.whistle) audio.whistle(0.7);
    f.wasPursuing = pursuing;
    chaseWanted = chaseWanted || pursuing || !!escort;
    const tier = tierFor(dist, pursuing || f.aggro || f.doll.S.phase !== 'stance');
    if (tier === 'frozen') {
      if (escort && escort.f === f) escort = null;   // C4b: a frozen catcher cannot hold you
      if (!f.frozen) setFrozen(f, true);
      return;
    }
    if (f.frozen) setFrozen(f, false);
    if (ev === 'grabbed') {
      lastEvent = a.name.toUpperCase() + ' GRABBED YOUR COLLAR - SHAKE FREE!';
      lastEventT = performance.now();
      if (f.talk) f.talk.event('angry');
    } else if (ev === 'escaped') {
      f.aggro = false;
      lastEvent = 'YOU TORE FREE OF ' + a.name.toUpperCase();
      lastEventT = performance.now();
    } else if (ev === 'busted' && !escort) {
      // NO snap/teleport: the catcher drags you there by the collar.
      f.aggro = false;
      const outcome = social.busted();
      const spot = BUST_SPOTS[outcome] || { x: 0, z: 15.2 };
      escort = { f, outcome, spot, machine: createEscort(outcome, spot) };
      f.pathKey = null; f.path = [];
      if (audio.whistle) audio.whistle(1);
      announce('CAUGHT: ' + a.name.toUpperCase() + ' IS DRAGGING YOU TO ' +
        outcome.replace(/-/g, ' ').toUpperCase(), 'angry',
        { x: pel.x, y: 1.6, z: pel.z }, 5);
      if (f.talk) f.talk.event('angry');
    }
    // prefect breaks up NPC fights he walks into
    if (a.role === 'prefect' && social.breakUpFightsNear(pel.x, pel.z, 3.2) > 0) {
      lastEvent = a.name.toUpperCase() + ' BROKE UP THE FIGHT';
      lastEventT = performance.now();
    }
    if (f.doll.S.phase !== 'stance' || f.doll.S.dead) return;
    if (escort && escort.f === f) {
      const r = escort.machine.update(dt, {
        escort: { x: pel.x, z: pel.z }, player: { x: head.x, z: head.z }, shake, down });
      if (r.escaped) { escort = null; return; }
      if (r.arrived) {
        const outcome = escort.outcome; escort = null;
        if (outcome === 'principal-office') startPrincipalVisit();
        else if (outcome === 'detention'
            && startPunishment(social.peek().busts, social.peek().phase) !== 'leaves') {
          detention = createDetention(3);
          announce('DETENTION: SCRIBBLE 3 LINES ON THE BOARD - DOOR LOCKED',
            'angry', { x: -7, y: 1.6, z: 17.5 }, 6);
        } else announce('BUSTED: ' + outcome.replace(/-/g, ' ').toUpperCase(),
          'angry', { x: pel.x, y: 1.6, z: pel.z }, 4);
        return;
      }
      walkTo(f, { ...escort.spot, stop: 0.55 }, dt, Math.max(0.01, r.escortSpeed));
      // drag the player beside him, capped pace, through door gaps
      const dx = r.dragTo.x - head.x, dz = r.dragTo.z - head.z;
      const d = Math.hypot(dx, dz);
      if (d > 0.05) {
        const step = Math.min(d, r.dragSpeed * dt);
        stepPlayer(dx / d * step, dz / d * step);
      }
      facePlayer(f, dt);
      return;
    }
    if (pursuing) {
      walkTo(f, { x: head.x, z: head.z, stop: 0.8 }, dt, a.speed);
      return;
    }
    if (alarm && alarm.active() && f.evacSpot) {
      // sweep inside during evac, then muster with everyone else
      const sweep = alarm.A.state === 'evac'
        ? [{ x: -7, z: 14 }, { x: 7, z: 14 }, { x: 0, z: 9.5 }][f.wpIdx % 3]
        : f.evacSpot;
      if (walkTo(f, { ...sweep, stop: 0.3 }, dt, a.speed) && alarm.A.state === 'evac') f.wpIdx++;
      return;
    }
    const inClass = social.students.filter((s) => s.zone === 'classroom').length;
    const spot = authoritySpot(a, st.phase, f.wpIdx, inClass);
    if (spot.teaching) {
      f.teachT -= dt;
      if (f.teachT <= 0) { f.teachT = 14; if (f.talk) f.talk.event('idle'); }
    }
    if (walkTo(f, { ...spot, stop: 0.25 }, dt, a.speed * 0.62) && !spot.teaching)
      f.wpIdx++;
  }
  // dynamic eating: seated at lunch, food cycles tray->mouth; the bite fires
  // on food-at-mouth contact. Slap it or grab his arm and he protests.
  function eatingTick(f, dt) {
    const food = f.food;
    if (!food) return;
    const eating = f.student.activity === 'eating' && f.mode === 'routine' && !f.aggro;
    if (food.state === 'flying' || food.state === 'ground' || food.state === 'gone') {
      f.doll.ctl.eat = 0;
      if (food.state === 'flying') {
        food.vy -= 9.81 * dt;
        food.x += food.vx * dt; food.y += food.vy * dt; food.z += food.vz * dt;
        food.rot += food.spin * dt;
        if (food.y <= ARENA_Y + 0.04) { food.y = ARENA_Y + 0.04; food.state = 'gone'; food.t = 18; }
      } else { food.t -= dt; if (food.t <= 0) { Object.assign(food, createFood(food.kind), { mesh: food.mesh, eatT: 0 }); } }
      return;
    }
    if (!eating) { f.doll.ctl.eat = 0; return; }
    // grabbed eating arm = interrupted, he protests
    if (grip && grip.f === f && /^(farm|hand)R$/.test(grip.part || '')) {
      f.doll.ctl.eat = 0;
      if (!f.eatProtest || performance.now() - f.eatProtest > 4000) {
        f.eatProtest = performance.now();
        if (f.talk) f.talk.event('angry');
        lastEvent = f.student.name.toUpperCase() + ': LET GO OF MY ARM';
        lastEventT = performance.now();
      }
      return;
    }
    food.eatT += dt;
    const cyc = food.eatT % 3.4;
    f.doll.ctl.eat = cyc < 1.5 ? 1 : 2;      // raise to mouth, rest on tray
    const hand = f.doll.bodies.get('handR').rb.translation();
    const headP = f.doll.bodies.get('head').rb.translation();
    food.x = hand.x; food.y = hand.y + 0.04; food.z = hand.z;
    const r = biteFood(food, food, { x: headP.x, y: headP.y - 0.06, z: headP.z }, dt);
    if (r === 'finished') f.doll.ctl.eat = 0;
    // slap the food out of his hand
    for (const k of ['L', 'R']) {
      const hp = hands[k].rb.translation(), hv = hands[k].rb.linvel();
      const launch = foodSlap(food, hp, hv);
      if (launch) {
        Object.assign(food, launch, { state: 'flying' });
        if (f.talk) f.talk.event('angry');
        if (social) social.offense('shove', { targetId: f.student.id });
        f.aggro = f.student.temp !== 'timid';
        lastEvent = f.student.name.toUpperCase() + "'S FOOD SLAPPED";
        lastEventT = performance.now();
        break;
      }
    }
  }
  let fullSetNow = new Set();       // active full-physics students (handoff B/I)
  function propBusy(f) {
    const bp = f && f.backpack;
    if (!bp) return false;
    return heldBag === f || bp.holder != null || bp.zipHand != null
      || bp.state === 'player-held' || bp.state === 'thrown' || bp.state === 'flying';
  }
  function studentTick(dt) {
    if (!social) return;
    lootTick(dt);
    // PHYSICS BUDGET: every involved student keeps full physics. Cap only the
    // non-involved nearby students at 3 (involved first, then nearest). The
    // rest idle canned/kinematic until touched, aggroed or in a fight.
    const ranked = fighters.filter((f) => f.student).map((f) => {
      const p = f.doll.bodies.get('pelvis').rb.translation();
      const involved = f.aggro || f.mode === 'fight' || f.mode === 'crowd' ||
        f.mode === 'locker' || f.doll.S.phase !== 'stance' || (grip && grip.f === f)
        || (f.wasLifted || 0) > 0 || !!f.doll.S.lifted || propBusy(f);
      return { f, involved, dist: Math.hypot(p.x - head.x, p.z - head.z) };
    }).filter((x) => x.involved || x.dist < 7)
      .sort((a, b) => (b.involved - a.involved) || (a.dist - b.dist));
    const fullSet = new Set();
    let nonInvolved = 0;
    for (const x of ranked) {
      if (x.involved) fullSet.add(x.f);
      else if (nonInvolved < 3) { fullSet.add(x.f); nonInvolved++; }
    }
    fullSetNow = fullSet;
    for (const f of fighters) f._full = fullSet.has(f);
    for (const f of fighters) {
      if (f.authority) { authorityTick(f, dt); continue; }
      if (!f.student) continue;
      if (f.offenseCool > 0) f.offenseCool -= dt;
      const pel = f.doll.bodies.get('pelvis').rb.translation();
      f.student.x = pel.x; f.student.z = pel.z;   // social distances stay true
      const dist = Math.hypot(pel.x - head.x, pel.z - head.z);
      const involved = f.aggro || f.mode === 'fight' || f.mode === 'crowd' || f.mode === 'locker'
        || f.doll.S.phase !== 'stance' || (!!grip && grip.f === f)
        || (f.wasLifted || 0) > 0 || !!f.doll.S.lifted || propBusy(f);
      let tier = tierFor(dist, involved);
      if (tier === 'full' && !fullSet.has(f)) tier = 'canned';
      if (tier === 'canned') {
        // canned idle: bodies off, kinematic routine drift only (no group
        // bob/sway: rigs stay anchored to the ground). Wakes on touch (nearestBody unfreeze),
        // aggro/fight (involved) or entering the top-3 budget.
        f.canned = true;
        if (!f.frozen) setFrozen(f, true);
        if (f.mode === 'routine' && f.spot) {
          const dx = f.spot.x - pel.x, dz = f.spot.z - pel.z;
          const d = Math.hypot(dx, dz);
          if (d > 0.35) {
            const step = Math.min(d, 1.05 * dt);
            const mx = dx / d * step, mz = dz / d * step;
            if (!school.blocked(pel.x + mx, pel.z + mz, 0.18)) {
              for (const b of f.doll.list) {
                const p = b.rb.translation();
                b.rb.setTranslation({ x: p.x + mx, y: p.y, z: p.z + mz }, true);
              }
              f.doll.setPose(f.doll.pose.x + mx, f.doll.pose.z + mz,
                Math.atan2(-mx, -mz), ARENA_Y, true);
              f.cannedMove = 1;
            }
          } else f.cannedMove = 0;
        }
        f.meshSynced = false;
        continue;
      }
      f.canned = false;
      if (tier === 'frozen') {
        if (!f.frozen) {
          // settle at the routine spot while nobody is near enough to watch
          if (f.mode === 'routine' && f.spot && !propBusy(f)
              && Math.hypot(pel.x - f.spot.x, pel.z - f.spot.z) > 0.4)
            teleportStudent(f, f.spot.x, f.spot.z, f.spot);
          setFrozen(f, true);
        }
        continue;
      }
      if (f.frozen) setFrozen(f, false);
      // attack-on-sight clique: he comes for you when you are close
      if (!f.aggro && f.mode === 'routine' && dist < 5
          && social.cliqueStance(f.student.clique) === 'attack-on-sight') f.aggro = true;
      if (f.mode === 'fold') {
        f.foldT -= dt;
        if (f.foldT <= 0) { f.mode = 'routine'; f.aggro = false; }
      }
      // phone in hand: nerds two-hand text, jocks one hand, crowd films
      const phoneOn = phoneOut(f.student.activity, f.mode) && !f.aggro
        && f.mode !== 'fight' && f.phone && f.phone.state === 'held';
      f.doll.ctl.phone = !phoneOn ? 0 : f.mode === 'crowd' ? 3
        : f.student.clique === 'nerd' ? 2 : 1;
      propInteract(f, dt);
      eatingTick(f, dt);
      walkStudent(f, dt);
    }
  }
  // Props integrate and loose bags interact for EVERY student, independent of
  // the student physics tier (handoff B): a distant/canned owner's thrown bag
  // still falls, lands and can be unzipped or picked up.
  function propsTick(dt) {
    for (const f of fighters) {
      if (!f.backpack && !f.phone) continue;
      for (const p of [f.backpack, f.phone]) {
        if (!p || p.state === 'worn' || p.state === 'held'
          || p.state === 'player-held' || p.state === 'player-worn') continue;
        if (p.state === 'thrown' || p.state === 'flying') {
          p.vy -= 9.81 * dt;
          p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
          p.rot += p.spin * dt;
          const restY = ARENA_Y + (p === f.backpack ? 0.16 : 0.02);
          if (p.y <= restY) {
            p.y = restY;
            if (Math.abs(p.vy) > 1.2) { p.vy = -p.vy * 0.3; p.vx *= 0.6; p.vz *= 0.6; }
            else { p.state = 'ground'; p.vx = p.vy = p.vz = 0; }
          }
        } else if (p.state === 'ground' || p.state === 'gone') {
          p.t -= dt;
          if (p.t <= 0 && f.mode === 'routine' && !f.aggro)
            p.state = p === f.backpack ? 'worn' : 'held';
        }
      }
      backpackGroundTick(f, dt);
    }
    // thrown props: held follows hand, released flies, hits use thrownImpact
    for (const p of throwProps) {
      if (p.held) {
        const hp = hands[p.held].rb.translation();
        p.x = hp.x; p.y = hp.y - 0.05; p.z = hp.z;
      } else if (p.flying) {
        p.vy -= 9.81 * dt; p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
        const speed = Math.hypot(p.vx, p.vy, p.vz);
        for (const f of fighters) {
          if (f.frozen || f.body.B.dead) continue;
          const hp2 = f.doll.bodies.get('head').rb.translation();
          const cp2 = f.doll.bodies.get('chest').rb.translation();
          const nearHead = Math.hypot(p.x - hp2.x, p.y - hp2.y, p.z - hp2.z) < 0.28;
          const nearChest = Math.hypot(p.x - cp2.x, p.y - cp2.y, p.z - cp2.z) < 0.34;
          if (!nearHead && !nearChest) continue;
          const skill = f.student ? f.student.skill : 0.4;
          const blocked = (f.doll.ctl.guard || 0) > 0.6 && f.aggro;
          const hit = thrownImpact(p.kind, speed, blocked, skill);
          if (hit.caught) {
            evt((f.student ? f.student.name.toUpperCase() : 'HE') + ' CATCHES THE ' + p.kind.toUpperCase());
            p.flying = false; p.x = cp2.x; p.y = cp2.y - 0.1; p.z = cp2.z;
            if (f.talk) f.talk.event('angry');
          } else {
            damage(f, nearHead ? 'head' : 'chest', hit.damage, { x: p.x, y: p.y, z: p.z },
              p.kind, { x: p.vx / (speed || 1), y: 0, z: p.vz / (speed || 1) });
            if (hit.ko) { f.doll.knockout(6); evt('THROWN ' + p.kind.toUpperCase() + ' KO'); }
            p.flying = false; p.vx *= -0.2; p.vz *= -0.2; p.vy = 0.5;
          }
          break;
        }
        if (p.y <= ARENA_Y + 0.08) { p.y = ARENA_Y + 0.08; p.flying = false; }
      }
      p.mesh.position.set(p.x, p.y, p.z);
      if (p.flying) p.mesh.rotation.x += dt * 7;
    }
  }
  // ---- backpacks + phones as physical props (props.js rules)
  function detachBackpack(f, cause, vx, vz) {
    const bp = f.backpack;
    if (!bp || !backpackDetachAllowed(bp.state, cause)) return false;
    const ch = f.doll.bodies.get('chest').rb.translation();
    bp.state = 'thrown'; bp.t = 25;
    bp.x = ch.x; bp.y = ch.y; bp.z = ch.z;
    bp.vx = vx; bp.vy = 1.6; bp.vz = vz; bp.spin = 5;
    return true;
  }
  function propInteract(f, dt) {
    // owner-only interaction: needs the owner's live hand/body (full tier)
    // player hand through the phone = slap it flying, he gets mad
    if (f.phone && f.phone.state === 'held' && phoneOut(f.student.activity, f.mode)
        && !f.aggro && f.mode !== 'fight') {
      const hand = f.doll.bodies.get('handR').rb.translation();
      f.phone.x = hand.x; f.phone.y = hand.y; f.phone.z = hand.z;
      for (const k of ['L', 'R']) {
        const hp = hands[k].rb.translation(), hv = hands[k].rb.linvel();
        const launch = phoneSlap(f.phone, hp, hv);
        if (launch) {
          Object.assign(f.phone, launch, { state: 'flying', t: 18 });
          if (f.talk) f.talk.event('phone-slap');
          if (social) social.offense('shove', { targetId: f.student.id });
          f.aggro = f.student.temp !== 'timid';
          lastEvent = f.student.name.toUpperCase() + "'S PHONE SLAPPED";
          lastEventT = performance.now();
          break;
        }
      }
    }
    // steal: grip-squeeze a hand onto his backpack and it comes off
    if (f.backpack && f.backpack.state === 'worn' && f.mode !== 'fight') {
      const ch = f.doll.bodies.get('chest').rb.translation();
      const yaw = f.doll.pose.yaw;
      const bx = ch.x + Math.sin(yaw) * 0.28, bz = ch.z + Math.cos(yaw) * 0.28;
      for (const k of ['L', 'R']) {
        if (!hands[k].closed) continue;
        const hp = hands[k].rb.translation();
        if (Math.hypot(hp.x - bx, hp.y - ch.y, hp.z - bz) < 0.26) {
          const hv = hands[k].rb.linvel();
          if (detachBackpack(f, 'steal', hv.x * 0.6, hv.z * 0.6)) {
            if (social) social.offense('steal', { targetId: f.student.id });
            if (f.talk) f.talk.event('phone-slap');
            f.aggro = true;
            lastEvent = 'BACKPACK STOLEN: $' + f.backpack.loot.cash + ' INSIDE';
            lastEventT = performance.now();
          }
          break;
        }
      }
    }
  }
  // ground backpack: shake it (rattle if loot inside, silent if empty),
  // grip the zipper and pull to unzip, loot spills out to pick up. Doing
  // this where a prefect can see you is your problem (trouble on spill).
  function backpackGroundTick(f, dt) {
    const bp = f.backpack;
    if (!bp || (bp.state !== 'ground' && bp.state !== 'player-held')
      || !bp.contents) return;
    if (bp.rattleCool > 0) bp.rattleCool -= dt;
    for (const k of ['L', 'R']) {
      const hp = hands[k].rb.translation(), hv = hands[k].rb.linvel();
      const d = Math.hypot(hp.x - bp.x, hp.y - (bp.y + 0.12), hp.z - bp.z);
      if (d > 0.34) { if (bp.zipHand === k) bp.zipHand = null; continue; }
      const speed = Math.hypot(hv.x, hv.y, hv.z);
      // holding hand: shaking it rattles, but it is not the zipper hand
      if (bp.state === 'player-held' && bp.holder === k) {
        const vol = shakeRattle(bp.contents, speed * 7);
        if (vol > 0 && bp.rattleCool <= 0) {
          bp.rattleCool = 0.7;
          lastEvent = 'RATTLE - SOMETHING IS INSIDE';
          lastEventT = performance.now();
        }
        continue;
      }
      if (!hands[k].closed) {           // open hand shaking it = rattle test
        const vol = shakeRattle(bp.contents, speed * 7);
        if (vol > 0 && bp.rattleCool <= 0) {
          bp.rattleCool = 0.7;
          lastEvent = 'RATTLE - SOMETHING IS INSIDE';
          lastEventT = performance.now();
          if (f.talk && Math.random() < 0.4) f.talk.event('angry');
        }
        continue;
      }
      // closed hand on the bag: hand travel pulls the zipper
      if (bp.zipHand !== k) { bp.zipHand = k; bp.zipLast = { ...hp }; continue; }
      const pull = Math.hypot(hp.x - bp.zipLast.x, hp.y - bp.zipLast.y, hp.z - bp.zipLast.z);
      bp.zipLast = { ...hp };
      if (pull > 0.002 && bp.contents.zip < 1) {
        zipperPull(bp.contents, pull);
        bp.t = Math.max(bp.t, 20);      // owner waits while you loot it
        lastEvent = 'UNZIPPING ' + Math.round(bp.contents.zip * 100) + '%';
        lastEventT = performance.now();
      }
    }
    const spilled = spillLoot(bp.contents, 0);
    if (spilled) {
      spawnLoot(bp.x, bp.y + 0.25, bp.z, spilled);
      lastEvent = 'LOOT SPILLED - GRAB IT';
      lastEventT = performance.now();
      // looting in sight of authority = trouble
      const seen = fighters.some((o) => o.authority && !o.frozen
        && Math.hypot(o.doll.pose.x - head.x, o.doll.pose.z - head.z) < 9);
      camOffense = true;
      if (seen && social) social.offense('steal', {});
    }
  }
  // social events -> bodies. Called from the frame loop after social.update.
  function applySocialEvents(evts) {
    for (const e of evts) {
      if (e.type === 'routine' || e.type === 'phase') {
        fighters.forEach((f, i) => {
          if (!f.student || f.mode === 'fight' || f.mode === 'crowd') return;
          f.spot = routineSpot(f.student, i); f.pathKey = null;
          if (f.frozen && !propBusy(f)) teleportStudent(f, f.spot.x, f.spot.z, f.spot);
        });
      } else if (e.type === 'fight-start') {
        const a = studentById(e.a), b = studentById(e.b);
        if (a && b) {
          const pa = a.doll.bodies.get('pelvis').rb.translation();
          const pb = b.doll.bodies.get('pelvis').rb.translation();
          const mid = { x: (pa.x + pb.x) / 2, z: (pa.z + pb.z) / 2 };
          for (const [f, o] of [[a, b], [b, a]]) {
            f.mode = 'fight'; f.fightWith = o.student.id; f.aggro = false; f.pathKey = null;
            f.doll.ctl.sit = 0;
            setFrozen(f, false);
            // first move of a school fight: backpack off and thrown aside
            const fp = f.doll.bodies.get('pelvis').rb.translation();
            const op = o.doll.bodies.get('pelvis').rb.translation();
            const dx = fp.x - op.x, dz = fp.z - op.z, dl = Math.hypot(dx, dz) || 1;
            detachBackpack(f, 'fight-throw', (dx / dl) * 1.8 - dz / dl, (dz / dl) * 1.8 + dx / dl);
          }
          (e.crowd || []).forEach((id, i) => {
            const c = studentById(id);
            if (!c || c.mode === 'fight') return;
            c.mode = 'crowd'; c.crowdOf = e.a + ':' + e.b; c.crowdMid = mid;
            c.crowdSpot = crowdSpot(mid, i, e.crowd.length); c.pathKey = null;
            if (c.talk) c.talk.event('crowd');
          });
          lastEvent = a.student.name.toUpperCase() + ' vs ' + b.student.name.toUpperCase();
          lastEventT = performance.now();
        }
      } else if (e.type === 'fight-exchange') {
        // same damage path as a player punch, thrown by the stronger exchange
        const a = studentById(e.a), b = studentById(e.b);
        if (a && b && a.mode === 'fight' && b.mode === 'fight') {
          const [atk, def] = Math.random() < 0.5 + (a.student.skill - b.student.skill) ? [a, b] : [b, a];
          const hp = def.doll.bodies.get('head').rb.translation();
          const ap = atk.doll.bodies.get('pelvis').rb.translation();
          const d = Math.hypot(hp.x - ap.x, hp.z - ap.z);
          if (d < 1.35 && def.doll.S.phase === 'stance') {
            const dir = { x: (hp.x - ap.x) / (d || 1), y: 0.08, z: (hp.z - ap.z) / (d || 1) };
            const j = 16 + atk.student.skill * 42;
            def.doll.hitAt('head', dir, j, hp, { conc: def.body.B.conc });
            damage(def, 'head', j, hp, 'knuckle', dir, 'npc');
            // swing the real arm at him so the exchange reads in the headset
            const hand = atk.doll.bodies.get(Math.random() < 0.5 ? 'handL' : 'handR');
            if (hand) hand.rb.setLinvel({ x: dir.x * 5, y: 0.6, z: dir.z * 5 }, true);
          }
        }
      } else if (e.type === 'fight-end') {
        const w = studentById(e.winner), l = studentById(e.loser);
        for (const f of fighters) {
          if (f.mode === 'crowd' && f.crowdOf === e.winner + ':' + e.loser
              || f.mode === 'crowd' && f.crowdOf === e.loser + ':' + e.winner) {
            f.mode = 'routine'; f.crowdOf = null; f.pathKey = null;
          }
        }
        if (w) { w.mode = 'routine'; w.fightWith = null; w.pathKey = null; }
        if (l) {
          l.mode = 'routine'; l.fightWith = null; l.pathKey = null;
          if (e.how === 'ko' && l.doll.S.phase === 'stance') l.doll.knockout(6);
          else if (e.how === 'surrender' && l.talk) l.talk.event('beg');
        }
      } else if (e.type === 'defend') {
        const d = studentById(e.defender);
        if (d && e.attacker === 'player') { d.aggro = true; setFrozen(d, false); }
        // NPC attacker: social already queues defender vs attacker fight
      } else if (e.type === 'quirk') {
        const f = studentById(e.id);
        if (f) { f.aggro = true; f.opp.next = Math.min(f.opp.next, 0.7); }
      } else if (e.type === 'busted') {
        lastEvent = 'BUSTED: ' + e.outcome.replace(/-/g, ' ').toUpperCase();
        lastEventT = performance.now();
      }
    }
  }

  function resetHands() {
    for (const k of ['L', 'R']) {
      const side = k === 'L' ? -1 : 1;
      hands[k].rb.setTranslation({
        x: head.x + fwd.x * 0.32 + rightV.x * 0.16 * side,
        y: head.y - 0.34,
        z: head.z + fwd.z * 0.32 + rightV.z * 0.16 * side
      }, true);
      hands[k].rb.setLinvel({ x: 0, y: 0, z: 0 }, true);
      hands[k].havePose = false;
      hands[k].cool = 0;
      setClose(k, 0, 0);
      squeezeLatch[k] = false;
      fistTest[k] = null;
    }
  }

  // ---------------------------------------------------------------- hud
  // OWNER: the stats panel sat in front of the fighters through every test. It starts
  // hidden now; the menu button toggles it, and a reset shows it for 4 s.
  let hudOn = false, hudShowT = 0;
  const hud = (() => {
    const cv = document.createElement('canvas');
    cv.width = 768; cv.height = 384;
    const ctx = cv.getContext('2d');
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
      map: tex, transparent: true, depthTest: false, depthWrite: false
    }));
    sprite.scale.set(0.72, 0.36, 1);
    sprite.renderOrder = 999;
    sprite.visible = false;
    scene.add(sprite);
    return { cv, ctx, tex, sprite, t: 0 };
  })();

  // PLAYER HIT FEEDBACK: dark spot toward the blow + head pop back.
  // A plane just in front of the eyes (head pose is known every frame, no
  // camera rig to parent to), canvas radial gradient offset to the hit
  // direction; the pop shifts the play space on a decaying spring in loop().
  const hitVig = (() => {
    const cv = document.createElement('canvas');
    cv.width = 256; cv.height = 256;
    const ctx = cv.getContext('2d');
    const tex = new THREE.CanvasTexture(cv);
    // Circle, not a square plane: the old 0.62x0.62 plane at 0.34 m put
    // straight edges + darkest corners inside the FOV — the "random cube
    // around vision" (Dec 15). Rim alpha is masked to zero in stepHitFx.
    const mesh = new THREE.Mesh(new THREE.CircleGeometry(0.55, 40),
      new THREE.MeshBasicMaterial({ map: tex, transparent: true,
        depthTest: false, depthWrite: false }));
    mesh.renderOrder = 1000;
    mesh.visible = false;
    mesh.frustumCulled = false;
    scene.add(mesh);
    return { cv, ctx, tex, mesh };
  })();
  const comfortVig = (() => {
    const cv = document.createElement('canvas'); cv.width = 256; cv.height = 256;
    const ctx = cv.getContext('2d'); const tex = new THREE.CanvasTexture(cv);
    const mesh = new THREE.Mesh(new THREE.CircleGeometry(0.55, 40),
      new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false }));
    mesh.renderOrder = 999; mesh.visible = false; mesh.frustumCulled = false; scene.add(mesh);
    return { cv, ctx, tex, mesh, alpha: 0, fade: 0 };
  })();
  let walkVelSmooth = 0;
  function stepComfortVig(dt) {
    comfortVig.fade = Math.max(0, comfortVig.fade - dt * 1.4);
    const target = comfortVignetteAlpha({ speed: walk.speed, turnRate,
      fade: comfortVig.fade, intensity: reportCard.settings.comfortIntensity });
      globalThis.WOBBLE_SECONDARY_MOTION = reportCard.settings.secondaryMotion !== false;
    comfortVig.alpha += (target - comfortVig.alpha) * Math.min(1, dt * 8);
    if (comfortVig.alpha <= 0.02) { comfortVig.mesh.visible = false; return; }
    const c = comfortVig.ctx, W = 256; c.clearRect(0, 0, W, W);
    const g = c.createRadialGradient(W/2, W/2, W * 0.26, W/2, W/2, W * 0.5);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(0.78, `rgba(0,0,0,${comfortVig.alpha.toFixed(3)})`);
    g.addColorStop(1, 'rgba(0,0,0,0)');   // no hard rim inside the FOV
    c.fillStyle = g; c.fillRect(0, 0, W, W); comfortVig.tex.needsUpdate = true;
    _hitF.set(0, 0, -1).applyQuaternion(headQ);
    comfortVig.mesh.position.copy(head).addScaledVector(_hitF, 0.35);
    comfortVig.mesh.quaternion.copy(headQ); // follows head, never overrides rotation
    comfortVig.mesh.visible = true;
  }
  const _hitR = new THREE.Vector3(), _hitU = new THREE.Vector3(),
    _hitF = new THREE.Vector3(), _popPrev = new THREE.Vector3(),
    _popNow = new THREE.Vector3();
  function playerHit(source, power) {
    if (!source || !hitFx.enabled) return;
    _hitR.set(1, 0, 0).applyQuaternion(headQ);
    _hitU.set(0, 1, 0).applyQuaternion(headQ);
    _hitF.set(0, 0, -1).applyQuaternion(headQ);
    const dx = source.x - head.x, dy = source.y - head.y, dz = source.z - head.z;
    hitFx.hit({ x: dx * _hitR.x + dy * _hitR.y + dz * _hitR.z,
      y: dx * _hitU.x + dy * _hitU.y + dz * _hitU.z,
      z: dx * _hitF.x + dy * _hitF.y + dz * _hitF.z }, power);
  }
  function stepHitFx(dt) {
    const st = hitFx.step(dt);
    // head pop: shift the whole play space by the spring offset delta
    // (world appears to knock back; hands/head move together, net zero
    // as it decays). Desk page moves the camera instead.
    _hitR.set(1, 0, 0).applyQuaternion(headQ);
    _hitU.set(0, 1, 0).applyQuaternion(headQ);
    _hitF.set(0, 0, -1).applyQuaternion(headQ);
    _popNow.set(0, 0, 0)
      .addScaledVector(_hitR, st.offset.x)
      .addScaledVector(_hitU, st.offset.y)
      .addScaledVector(_hitF, st.offset.z);
    const ddx = _popNow.x - _popPrev.x, ddy = _popNow.y - _popPrev.y,
      ddz = _popNow.z - _popPrev.z;
    if (ddx || ddy || ddz) {
      if (xrSession) { _mat.makeTranslation(ddx, ddy, ddz); _offM.premultiply(_mat); pushOffset(); }
      else camera.position.x += ddx, camera.position.y += ddy, camera.position.z += ddz;
    }
    _popPrev.copy(_popNow);
    if (st.alpha <= 0.01) { hitVig.mesh.visible = false; return; }
    const c = hitVig.ctx, W = 256;
    c.clearRect(0, 0, W, W);
    const cx = W / 2 + st.spotX * W * 0.34, cy = W / 2 - st.spotY * W * 0.34;
    const g = c.createRadialGradient(cx, cy, 10, cx, cy, W * 0.62);
    g.addColorStop(0, `rgba(5,0,0,${(st.alpha * 0.85).toFixed(3)})`);
    g.addColorStop(0.55, `rgba(5,0,0,${(st.alpha * 0.45).toFixed(3)})`);
    g.addColorStop(1, 'rgba(5,0,0,0)');
    c.fillStyle = g;
    c.fillRect(0, 0, W, W);
    // vignette ring so even a centre hit darkens the edges
    const g2 = c.createRadialGradient(W/2, W/2, W * 0.26, W/2, W/2, W * 0.5);
    g2.addColorStop(0, 'rgba(0,0,0,0)');
    g2.addColorStop(0.78, `rgba(0,0,0,${(st.alpha * 0.55).toFixed(3)})`);
    g2.addColorStop(1, 'rgba(0,0,0,0)');
    c.fillStyle = g2;
    c.fillRect(0, 0, W, W);
    // rim mask: whatever the offset spot drew, alpha dies before the disc
    // edge so no circular/square border ever shows in the headset
    const g3 = c.createRadialGradient(W/2, W/2, W * 0.4, W/2, W/2, W * 0.5);
    g3.addColorStop(0, 'rgba(0,0,0,0)');
    g3.addColorStop(1, 'rgba(0,0,0,1)');
    c.globalCompositeOperation = 'destination-out';
    c.fillStyle = g3;
    c.fillRect(0, 0, W, W);
    c.globalCompositeOperation = 'source-over';
    hitVig.tex.needsUpdate = true;
    hitVig.mesh.visible = true;
    hitVig.mesh.position.copy(head).addScaledVector(_hitF, 0.34);
    hitVig.mesh.quaternion.copy(headQ);
  }

  function placeHud(pos, forward) {
    hud.sprite.position.copy(pos).addScaledVector(forward, 0.95);
    hud.sprite.position.y = pos.y - 0.26;
    hud.sprite.visible = hudOn || hudShowT > 0;
    drawHud(true);
  }

  function drawHud(force) {
    const now = performance.now();
    if (!force && now - hud.t < 150) return;
    hud.t = now;
    const c = hud.ctx, W = hud.cv.width, H = hud.cv.height;
    // hidden by default: clear once, then draw nothing at all
    const show = hudOn || hudShowT > 0;
    hud.sprite.visible = show;
    if (!show) {
      if (hud.drawn) { c.clearRect(0, 0, W, H); hud.tex.needsUpdate = true; hud.drawn = false; }
      return;
    }
    hud.drawn = true;
    c.clearRect(0, 0, W, H);
    if (!TEST) {
      c.font = '600 92px ui-sans-serif, system-ui, sans-serif';
      c.fillStyle = 'rgba(255,255,255,0.92)';
      c.textAlign = 'center';
      c.fillText(String(hits), W / 2 - 90, H / 2 + 10);
      c.fillText(String(baskets), W / 2 + 90, H / 2 + 10);
      c.font = '500 34px ui-sans-serif, system-ui, sans-serif';
      c.fillStyle = 'rgba(255,255,255,0.55)';
      c.fillText('hits', W / 2 - 90, H / 2 + 58);
      c.fillText('baskets', W / 2 + 90, H / 2 + 58);
      // announcement (principal/detention/bust) shows in final mode too
      if (lastEvent && (now - lastEventT < 4000 || confinementRoom())) {
        c.font = '600 30px ui-sans-serif, system-ui, sans-serif';
        c.fillStyle = 'rgba(255,220,140,0.95)';
        c.fillText(lastEvent, W / 2, H - 64);
        if (confinementRoom()) {
          c.fillStyle = 'rgba(255,150,120,0.95)';
          c.fillText(principalVisit
            ? 'DOOR LOCKED - ' + Math.ceil(principalVisit.remaining()) + 's'
            : 'DOOR LOCKED - LINES ' + detention.D.done + '/' + detention.D.lines,
            W / 2, H - 24);
        }
      }
      hud.tex.needsUpdate = true;
      return;
    }
    const near = fighters.length ? focusFighter() : null;
    const s = near ? near.doll.state() : null;
    const parts = [
      ['HITS', String(hits)],
      ['BLOCKED', String(blocks)],
      ['TOOK', String(taken)],
      ['BASKETS', String(baskets)],
      ['FPS', String(fps)]
    ];
    c.fillStyle = 'rgba(8,12,18,0.82)';
    c.beginPath();
    c.roundRect(8, 8, W - 16, 186, 22);
    c.fill();
    const colW = (W - 40) / parts.length;
    c.textAlign = 'center';
    parts.forEach(([label, val], i) => {
      const x = 20 + colW * i + colW / 2;
      c.font = '500 26px ui-sans-serif, system-ui, sans-serif';
      c.fillStyle = 'rgba(160,178,200,0.9)';
      c.fillText(label, x, 58);
      c.font = '700 62px ui-sans-serif, system-ui, sans-serif';
      c.fillStyle = '#ffffff';
      c.fillText(val, x, 126);
    });
    c.textAlign = 'left';
    c.font = '500 26px ui-sans-serif, system-ui, sans-serif';
    c.fillStyle = 'rgba(150,175,210,0.95)';
    if (s) {
      const bs = near.body.state();
      c.fillText((bs.dead ? 'DEAD  ' : bs.state.toUpperCase() + '  ') + s.phase + ' / ' + s.reaction +
        '   tilt ' + Math.round(s.tiltDeg) + '\u00b0', 24, 220);
      c.fillStyle = 'rgba(120,140,170,0.9)';
      // the brain readout is the one shaken-brain display there is: conc (index) and coup
      // (the worst single blow) both come from B, the model damage() feeds
      c.fillText('brain ' + bs.conc.toFixed(2) + ' coup ' + bs.coup + '  blood ' + bs.blood.toFixed(1) + ' L  cuts ' + bs.sites +
        '  fatigue ' + s.fatigue.toFixed(2) + (ballHeld ? '  ball held' : ''), 24, 256);
    }
    c.fillStyle = 'rgba(120,140,170,0.9)';
    if (reportMenu.isOpen) {
      const st2 = social ? social.state() : null;
      const w = watchState(st2 && st2.frac != null ? st2.frac : 0, daySchedule);
      c.fillStyle = 'rgba(255,220,140,0.95)';
      c.fillText((w.body === 'sun' ? 'SUN' : 'MOON') + ' ' + Math.round(w.angleDeg) + 'deg  '
        + (w.currentClass ? w.currentClass.subject.toUpperCase() + ' NOW'
          : w.nextClass ? 'NEXT ' + w.nextClass.subject.toUpperCase() : 'FREE TIME')
        + '   CASH $' + playerCash, 24, 220);
      c.fillStyle = 'rgba(220,235,255,0.95)';
      const menuLines = reportMenu.lines();
      const showLines = reportMenu.page === 'report' ? menuLines.slice(0, 4) : menuLines;
      c.font = '500 23px ui-sans-serif, system-ui, sans-serif';
      showLines.forEach((ln, i) => c.fillText(ln, 24, 246 + i * 24));
    } else c.fillText('grip = grab, throw    trigger = fist    open hand = slap, shove', 24, 292);
    c.fillText('menu = stats    X or Y = reset    sim ' + Math.round(1 / simStep) + ' Hz    ' + (xrSession ? 'headset' : 'desk'), 24, 324);
    const locked = confinementRoom();
    if (lastEvent && (now - lastEventT < 4000 || locked)) {
      c.font = '600 32px ui-sans-serif, system-ui, sans-serif';
      c.fillStyle = 'rgba(255,220,140,0.95)';
      c.fillText(lastEvent, 24, 340);
    }
    if (locked) {   // confinement countdown, always on the announcement HUD
      c.font = '600 30px ui-sans-serif, system-ui, sans-serif';
      c.fillStyle = 'rgba(255,150,120,0.95)';
      c.fillText(principalVisit
        ? 'DOOR LOCKED - ' + Math.ceil(principalVisit.remaining()) + 's'
        : 'DOOR LOCKED - LINES ' + detention.D.done + '/' + detention.D.lines,
        24, 374);
    }
    hud.tex.needsUpdate = true;
  }

  // ---------------------------------------------------------------- fist drive
  const _tmp = new THREE.Vector3();

  // HANDOFF D: grip intent uses the real tracked controller hand, copied (never aliased).
  function handTrack(k) {
    const t = hands[k].target;
    return { x: t.x, y: t.y, z: t.z };
  }
  // HANDOFF G: per-hand ring buffer of tracked hand positions, sampled at fixed steps.
  // trackedHandVel returns the average velocity over a short window (default 0.09 s)
  // so a single noisy frame cannot decide a throw.
  const handTrackBuf = { L: [], R: [] };
  const handQuatBuf = { L: [], R: [] };
  function sampleTrackedHands() {
    for (const k of ['L', 'R']) {
      const t = hands[k].target, buf = handTrackBuf[k], q = hands[k].quat, qb = handQuatBuf[k];
      buf.push({ t: clock, x: t.x, y: t.y, z: t.z });
      while (buf.length && buf[0].t < clock - 0.25) buf.shift();
      if (q) {
        qb.push({ t: clock, x: q.x, y: q.y, z: q.z, w: q.w });
        while (qb.length && qb[0].t < clock - 0.25) qb.shift();
      }
    }
  }
  // HANDOFF H: tracked hand angular velocity over the same short window, used for
  // the palm lever term on release and for spin.
  function trackedHandAngVel(k, window = 0.09) {
    const buf = handQuatBuf[k];
    if (!buf || buf.length < 2) return { x: 0, y: 0, z: 0 };
    const newest = buf[buf.length - 1];
    let oldest = buf[0];
    for (let i = buf.length - 1; i >= 0; i--) {
      if (buf[i].t <= newest.t - window) { oldest = buf[i]; break; }
    }
    const dt = newest.t - oldest.t;
    if (dt < 1e-4) return { x: 0, y: 0, z: 0 };
    // dq = newest * conj(oldest): world-frame rotation over the window
    const ax = newest.x, ay = newest.y, az = newest.z, aw = newest.w;
    const bx = -oldest.x, by = -oldest.y, bz = -oldest.z, bw = oldest.w;
    let rx = aw * bx + ax * bw + ay * bz - az * by;
    let ry = aw * by - ax * bz + ay * bw + az * bx;
    let rz = aw * bz + ax * by - ay * bx + az * bw;
    let rw = aw * bw - ax * bx - ay * by - az * bz;
    if (rw < 0) { rx = -rx; ry = -ry; rz = -rz; rw = -rw; }
    const wcl = Math.max(-1, Math.min(1, rw));
    const ang = 2 * Math.acos(wcl);
    const s = Math.sqrt(Math.max(0, 1 - wcl * wcl));
    if (ang < 1e-4 || s < 1e-5) return { x: 0, y: 0, z: 0 };
    const f = ang / (s * dt), cap = 25;
    let wx = rx * f, wy = ry * f, wz = rz * f;
    const mag = Math.hypot(wx, wy, wz);
    if (mag > cap) { const sc = cap / mag; wx *= sc; wy *= sc; wz *= sc; }
    return { x: wx, y: wy, z: wz };
  }
  function trackedHandVel(k, window = 0.09) {
    const buf = handTrackBuf[k];
    if (!buf || buf.length < 2) return { x: 0, y: 0, z: 0 };
    const newest = buf[buf.length - 1];
    let oldest = buf[0];
    for (let i = buf.length - 1; i >= 0; i--) {
      if (buf[i].t <= newest.t - window) { oldest = buf[i]; break; }
    }
    const dt = newest.t - oldest.t;
    if (dt < 1e-4) return { x: 0, y: 0, z: 0 };
    const v = { x: (newest.x - oldest.x) / dt, y: (newest.y - oldest.y) / dt, z: (newest.z - oldest.z) / dt };
    const sp = Math.hypot(v.x, v.y, v.z);
    if (sp > 25) { const s = 25 / sp; v.x *= s; v.y *= s; v.z *= s; }
    return v;
  }

  function trackPose(h, pos, dt) {
    if (!h.havePose) {
      h.prev.copy(pos);
      h.vel.set(0, 0, 0);
      h.havePose = true;
      return;
    }
    if (dt > 0) {
      _tmp.copy(pos).sub(h.prev).divideScalar(dt);
      if (_tmp.length() < 25) h.vel.lerp(_tmp, 0.55);
    }
    h.prev.copy(pos);
  }

  function driveFist(h, dt, k) {
    // G10: the last six frames of the real hand's speed, for the follow-through test
    if (!h.hist) h.hist = [];
    h.hist.push(Math.hypot(h.vel.x, h.vel.y, h.vel.z));
    if (h.hist.length > 6) h.hist.shift();
    if (h.cool > 0) h.cool = Math.max(0, h.cool - dt);
    // HANDOFF D: while this hand holds a body part the fist body must not be
    // slowed by load, must not ghost, and must not collide with the held body.
    // Restore the solid hand when the grip ends.
    const gripping = holdingHand(k);
    if (gripping) {
      setFistSolid(h, false); h.ghost = 0; h.wasGrip = true;
    } else if (h.wasGrip) {
      h.wasGrip = false; setFistSolid(h, true); h.ghost = 0;
    }
    if (h.hold > 0) {
      h.hold = Math.max(0, h.hold - dt);
      h.speed = 0;
      const v = h.rb.linvel();
      h.rb.setLinvel({ x: v.x * 0.55, y: v.y * 0.55, z: v.z * 0.55 }, true);
      return;
    }
    const p = h.rb.translation();
    const dx = h.target.x - p.x, dy = h.target.y - p.y, dz = h.target.z - p.z;
    const d = Math.hypot(dx, dy, dz);
    // FIX launch: a fist teleported (d > 0.55) or held far from your real hand while it
    // presses on him used to be pushed at up to 15 m/s into the body, and the solver
    // threw the leg/body across the yard. Now the fist goes 'ghost' (collides with
    // nothing) until it is clear of every body, and a fist pressing on him is driven gently.
    if (!gripping && h.ghost > 0) {
      h.ghost = Math.max(0, h.ghost - dt);
      if (h.ghost === 0 && nearestBody(p.x, p.y, p.z, FIST_R)) h.ghost = 0.05;
      if (h.ghost === 0) setFistSolid(h, true);
    }
    if (!gripping && d > 0.55) {
      h.rb.setTranslation({ x: h.target.x, y: h.target.y, z: h.target.z }, true);
      h.rb.setLinvel({ x: 0, y: 0, z: 0 }, true);
      h.vel.set(0, 0, 0);
      h.speed = 0;
      setFistSolid(h, false); h.ghost = 0.12;
      return;
    }
    const touching = !gripping && h.ghost === 0 && nearestBody(p.x, p.y, p.z, FIST_R);
    if (!gripping && touching && d > 0.28 && !h.closed) {
      // your real OPEN hand is deep inside him: let it pass through instead of
      // shoving. A closed fist never ghosts on touch (owner: hands passed
      // through some guys, unpunchable) — the touching speed cap + hit check
      // own a punch pressed into him.
      setFistSolid(h, false); h.ghost = 0.12;
    }
    let vx, vy, vz, cap;
    if (gripping) {
      // HANDOFF D: holding intent uses the tracked hand; no load slowdown. The fist
      // body chases handTrack at gain 60, cap 8 m/s, and is non-solid while gripping.
      vx = h.vel.x + dx * 60; vy = h.vel.y + dy * 60; vz = h.vel.z + dz * 60;
      cap = 8;
    } else {
      // DOPAMINE weight: a hand carrying a man is slower to follow your real hand
      const carry = 1 - (h.load || 0);
      vx = (h.vel.x + dx * 42 * carry) * (0.6 + 0.4 * carry);
      vy = (h.vel.y + dy * 42 * carry) * (0.6 + 0.4 * carry);
      vz = (h.vel.z + dz * 42 * carry) * (0.6 + 0.4 * carry);
      cap = touching ? 2.5 : 15;
    }
    const sp = Math.hypot(vx, vy, vz);
    if (sp > cap) { const kk = cap / sp; vx *= kk; vy *= kk; vz *= kk; }
    h.rb.setLinvel({ x: vx, y: vy, z: vz }, true);
    // the speed the hand is driven at, before the contact starts slowing it down: this
    // is the speed the impact is judged on, a step later
    h.speed = Math.hypot(vx, vy, vz);
  }

  function setFistSolid(h, on) {
    try {
      const col = h.rb.collider(0);
      if (col) col.setCollisionGroups(on ? HAND_GROUP : 0);
    } catch (e) { /* not critical */ }
  }

  // ---------------------------------------------------------------- contacts
  const bodyRadius = (s) => (s.box ? Math.max(s.box[0], s.box[2]) : s.r);
  const bodyHH = (s) => (s.box ? s.box[1] : s.hh);

  function nearestBody(px, py, pz, extra) {
    let best = null, bestF = null, bestD = 9;
    for (const f of fighters) {
      for (const b of f.doll.list) {
        const bp = b.rb.translation();
        const hh = bodyHH(b.spec), r = bodyRadius(b.spec);
        const y = Math.max(bp.y - hh, Math.min(bp.y + hh, py));
        const d = Math.hypot(px - bp.x, py - y, pz - bp.z) - r - extra;
        if (d < 0.02 && d < bestD) { bestD = d; best = b; bestF = f; }
      }
    }
    // FIX unpunchable frozen guys: a hand geometrically on a frozen (bodies
    // disabled) student wakes him at once, so the contact/punch that follows
    // lands on a real body instead of passing through the mesh.
    if (bestF && bestF.frozen) setFrozen(bestF, false);
    return best ? { body: best, fighter: bestF, d: bestD } : null;
  }

  // ---------------------------------------------------------------- dopamine
  // the behaviour layer (dopamine.js): stepping, bracing, grabbing rails or your shirt,
  // crawling away, holding injuries. It reads where you are from here.
  function attachBrain(f) {
    f.dopamine = createDopamine(RAPIER, world, f.doll, f.body, {
      fighterId: f.student ? f.student.id : null,   // Billy -> wrestler footwork persona
      getupScale: f.bully ? HOODIE_BALANCE.purpleGetup : (!f.student && !f.authority) ? HOODIE_BALANCE.blackGetup : 0.9,
      sprawlEvent: () => { const v = !!f.sprawlEvent; f.sprawlEvent = false; return v; },
      floorY: () => ARENA_Y,
      busy: () => !!(f.opp && f.opp.punch),
      player: () => { try {
        const hp = (k) => { const h = hands[k]; return h && h.rb ? h.rb.translation() : null; };
        const gripped = grip && grip.f === f;
        let gp = null;
        if (gripped) {
          const b = f.doll.bodies.get(grip.part);
          if (b) {
            const p0 = b.rb.translation(), o = rotV(b.rb.rotation(), grip.local || { x: 0, y: 0, z: 0 });
            gp = { x: p0.x + o.x, y: p0.y + o.y, z: p0.z + o.z };
          }
        }
        const ht = (k) => (hands[k] && hands[k].target) ? hands[k].target : hp(k);
        return {
          chest: { x: head.x, y: head.y - 0.35, z: head.z },
          hands: { L: ht('L'), R: ht('R') },
          grip: gripped ? grip.part : null,
          gripHand: gripped ? grip.hand : null,
          gripPoint: gp,
          feetSupport: feetSupportFor(f),
          give: gripped ? 0.35 : null
        };
      } catch (err) { return null; } }
    });
    f.doll.setBrain(f.dopamine);
  }

  // ---------------------------------------------------------------- damage
  // every hit in the game comes through here: the fist, the ball, the ground.
  // body.js says what it did to him; doll.js plays it.
  // which of your hands is at this point (for blood on the knuckles)
  function handKeyNear(pt) {
    let best = null, bd = 0.25;
    for (const k of ['L', 'R']) {
      if (!hands[k] || !hands[k].rb) continue;
      const h = hands[k].rb.translation();
      const d = Math.hypot(h.x - pt.x, h.y - pt.y, h.z - pt.z);
      if (d < bd) { bd = d; best = k; }
    }
    return best;
  }

  function damage(f, part, j, point, surfName, dir, src) {
    if (f.body.B.dead) return null;
    // the test bully's durability: every hit counts as a fraction of itself, so the same
    // punch hurts him less and he takes many more of them before he goes down
    if (f.armor && f.armor !== 1) j *= f.armor;
    const billyOnMat = f.student && f.student.id === 'billy' && onMat(point.x, point.z);
    if (billyOnMat) j *= 0.42;   // Billy high health ON mat; off mat full damage. Blood/cuts/deformation still run below.
    const head = f.doll.bodies.get('head');
    const hp = head.rb.translation();
    const hq = head.rb.rotation();
    const local = rotV(qConj(hq), { x: point.x - hp.x, y: point.y - hp.y, z: point.z - hp.z });
    // bruise sits where the hit landed: part-local contact point for body marks
    const pb = f.doll.bodies.get(part);
    const partLocal = pb ? (() => { const pp = pb.rb.translation(); return rotV(qConj(pb.rb.rotation()), { x: point.x - pp.x, y: point.y - pp.y, z: point.z - pp.z }); })() : local;
    const e = f.body.hit(part, j, point, local, surfName, { dir, local: partLocal, side: (() => { const c = f.doll.bodies.get('chest').rb; const cp = c.translation(); return rotV(qConj(c.rotation()), { x: point.x - cp.x, y: 0, z: point.z - cp.z }).x > 0 ? 1 : -1; })() });
    if (!e) return null;
    if (f.student) knockAccessoryCheck(f, part, j, dir);
    if (f.dopamine) f.dopamine.onHit(e, part, dir, j);
    const B = f.body.B;

    // ---- recorded sounds: the contact, then his voice -------------------------
    // A hand or the ball landed. A ground impact is voiced in checkFloor, where the
    // surface and the speed are known.
    if (/knuckle|palm|glove|ball|elbow|foot/.test(surfName)) {
      // G6: a head that was just hit by a hand or the ball is the damage() path already,
      // so the scenery check skips it
      if (/knuckle|palm|glove|ball/.test(surfName)) f.lastFistHit = performance.now();
      const heavy = j > 55;
      // the recorded clip is mastered harder (tools/audio_harden.py) and every punch
      // gets its weight and crack layered under it, so a hit lands with pain in it
      if (surfName === 'ball') playClip('smacked', Math.min(1.1, 0.7 + j / 90), point, { weight: 0.5 });
      else playClip(heavy ? 'punch_hard' : 'punch_soft', Math.min(1.45, 0.8 + j / 95), point,
        { weight: heavy ? 1.15 : 0.55 });
      if (f.talk) f.talk.event('hit', { zone: part, g: j });
      if (!B.dead) {
        if (f.student && f.student.id === 'billy') {
          // Jameson-recorded Billy lines, deepened in props.js (rateMul 0.78)
          if (j < 16) sayAs(f, 'weak_shove', { pos: point, vol: 1, priority: 2 });
          else if (j > 55) sayAs(f, 'hard_hit', { pos: point, vol: 1, priority: 3 });
          else if (part === 'head') sayAs(f, 'head', { pos: point, vol: 1, priority: 2 });
          else sayAs(f, 'body', { pos: point, vol: 1, priority: 2 });
          // jocks watching the mat comment
          if (billyOnMat && j > 25 && performance.now() - (f.jockCommentT || 0) > 4000) {
            f.jockCommentT = performance.now();
            const watcher = fighters.find((w) => w !== f && w.student && w.student.clique === 'jock'
              && school && school.zoneAt(w.doll.pose.x, w.doll.pose.z) === 'gym');
            if (watcher) sayAs(watcher, 'cheer', { pos: point, vol: 0.8, priority: 1 });
          }
        }
        else if (part === 'head') sayAs(f, heavy ? 'face_hard' : 'face_soft', { pos: point, vol: 0.95 });
        else if (j > 18) sayAs(f, 'body', { pos: point, vol: 0.9 });
      }
    }
    // a cut opens on the skin, and a broken nose bends the mesh itself
    if (part === 'head' && f.character && f.character.face) {
      const F = f.character.face;
      if (e.cut && F.cut) {
        const nose = Math.abs(local.x) < 0.032 && local.z < -0.085;
        // a glancing blow scrapes the skin instead of splitting it, and every cut is
        // turned across the line of the punch
        const kind = nose ? 'nose' : local.y < -0.035 ? 'lip' : e.g < 70 ? 'graze' : 'gash';
        F.cut(local, kind, dir || null);
      }
      // FIX nose loop: trauma stays over the limit once it is over it, so every later nose
      // hit reported a fresh crack and the nose broke again and again in one fight.
      if (e.crack && F.breakNose && !f.noseBroke) {
        f.noseBroke = true;
        F.breakNose(dir || { x: 0, y: -0.3, z: -1 });
        playClip('nose_break', 1.1, point);
        sayAs(f, 'pain_soft', { pos: point, priority: 2 });
        lastEvent = 'HIS NOSE IS BROKEN';
        lastEventT = performance.now();
      }
    }

    if (e.cut || e.eye) audio.hit(1.0);
    if (e.death) {
      f.doll.kill();
      slowMo(1.1);
      lastEvent = B.state === 'dead' && B.blood < 2 ? 'HE IS DEAD' : 'HE IS DEAD';
      lastEventT = performance.now();
      audio.slam(1);
      playClip('slam_free', 1.1, point);
      sayAs(f, 'ko', { priority: 3, pos: point });
      if (f.talk) f.talk.event('ko');
      haptic('R', 1, 80);
    } else if (B.state === 'ko' && e.ko) {
      f.doll.knockout(B.koT);
      if (src !== 'npc') reportCard.recordKO(true);
      slowMo(0.8);
      lastEvent = (e.bodyDrop ? 'BODY SHOT - DOWN  ' : 'KNOCKOUT  ') + Math.round(B.koT) + ' s';
      lastEventT = performance.now();
      sayAs(f, 'ko', { priority: 3, pos: point });
      if (f.talk) f.talk.event('ko');
    } else if (e.eye && f.doll.S.phase === 'stance') {
      f.doll.guardEye(e.eye === 'L' ? 1 : -1);
    } else if (dir) {
      const kind = f.doll.react(part, dir, j);
      if (e.wind) lastEvent = 'WINDED - SOLAR PLEXUS';
      else if (e.liver) lastEvent = 'LIVER SHOT...';
      else if (e.knee) lastEvent = 'BODY SHOT - TOOK A KNEE';
      else if (kind === 'gut') lastEvent = 'BODY SHOT';
      // Boxing-Underdog body impact: slight forward fold SYNCED with the
      // oof, shirt dent (cloth pulled in, no skin ripple), haptic thud
      if ((part === 'chest' || part === 'pelvis') && j > 18) {
        f.doll.S.foldT = Math.max(f.doll.S.foldT || 0, 0.45 + Math.min(0.7, j / 90));
        if (audio.oof) audio.oof(Math.min(1.2, 0.4 + j / 70));
        const hk = handKeyNear(point);
        if (hk) haptic(hk, Math.min(1, 0.35 + j / 110), 45);
        if (f.character && f.character.cloth && dir && !(grip && grip.f === f)) {
          const depth = 0.035 + Math.min(0.05, j / 1400);
          f.character.cloth.hold(point,
            { x: point.x + dir.x * depth, y: point.y + dir.y * depth - 0.01,
              z: point.z + dir.z * depth }, part);
          clothOn = f; f.dentT = 0.55;
        }
      }
    }
    // NEW: gore placeholders. A swollen bruise split open pours; teeth fly out of a
    // smashed mouth; a cracked skull opens the scalp. Blood comes off on the fist that
    // hit a bleeding face and smears along the line of the punch.
    if (e.split || e.teeth || e.skullCrack) {
      lastEvent = e.skullCrack ? 'HIS SKULL CRACKED' : e.split ? 'THE SWELLING SPLIT OPEN' : 'TEETH OUT';
      lastEventT = performance.now();
      if (e.split) blood.burst(point.x, point.y, point.z, dir || { x: 0, y: 0, z: 0 }, 14, ARENA_Y);
      if (e.teeth) blood.teeth(point.x, point.y, point.z, dir || { x: 0, y: 0, z: 0 }, e.teeth, ARENA_Y);
    }
    if (part === 'head' && (B.sites.length || B.faceBlood > 0.2) && /knuckle|palm|glove/.test(surfName)) {
      const hk = handKeyNear(point);
      if (hk) {
        handBlood[hk] = Math.min(1, (handBlood[hk] || 0) + 0.18);
        blood.smear(hk, point, dir, handBlood[hk]);
      }
    }
    // the mark shows on the mesh: the same spot hit again and again bruises and swells
    if (e.mark && f.character && f.character.syncBodyBruises) f.character.syncBodyBruises(B.marks);
    if (part === 'head' && e.bruise && f.character && f.character.face) {
      f.character.face.sync(B.bruise);
      if (e.swell && !B.dead) {
        lastEvent = 'HIS FACE IS SWELLING';
        lastEventT = performance.now();
      }
    }
    // school: a real player hit on a roster student feeds the social layer —
    // trouble meter, clique respect, memory/fold, defenders, quirk reveal.
    // NPC-vs-NPC exchange damage passes src 'npc' and never counts as yours.
    if (social && f.student && src !== 'npc') {
      const kind = offenseKind(surfName, j, !!(e.ko || e.death));
      if (kind && (kind === 'ko' || f.offenseCool <= 0)) {
        f.offenseCool = 0.8;
        social.offense(kind, { targetId: f.student.id, sparring: school && school.zoneAt(head.x, head.z) === 'gym' }); camOffense = f.student.id !== 'billy' && !(school && school.zoneAt(head.x, head.z) === 'gym');  // Billy tutorial: consequence-free, prefects/cameras ignore it
        if (f.frozen) setFrozen(f, false);
        const resp = social.responseToThreat(f.student);
        if (resp === 'fold' && f.mode !== 'fight') {
          f.mode = 'fold'; f.foldT = 5; f.aggro = false;
          const pel = f.doll.bodies.get('pelvis').rb.translation();
          const dx = pel.x - head.x, dz = pel.z - head.z, dl = Math.hypot(dx, dz) || 1;
          f.foldSpot = { x: pel.x + (dx / dl) * 2.2, z: pel.z + (dz / dl) * 2.2 };
          f.pathKey = null;
          if (f.talk) f.talk.event('beg');
          // he gives it up: backpack handed over, cash inside is yours
          if (detachBackpack(f, 'handover', -dx / dl * 0.8, -dz / dl * 0.8)) {
            lastEvent = f.student.name.toUpperCase() + ' GAVE UP HIS BACKPACK: $'
              + f.backpack.loot.cash;
            lastEventT = performance.now();
          }
        } else if (f.mode !== 'fight') {
          f.aggro = true;   // he fights back (secret boxer/MMA reveal in social)
          if (resp === 'snap-back') f.opp.next = Math.min(f.opp.next, 0.5);
        }
        // hitting one side of an NPC fight saves the other: respect earned
        if (f.mode === 'fight' && f.fightWith && f.helpedFight !== f.fightWith) {
          f.helpedFight = f.fightWith;
          social.helpStudent(f.fightWith);
        }
      }
    }
    if (social && f.authority && src !== 'npc') {
      const kind = offenseKind(surfName, j, !!(e.ko || e.death));
      if (kind && (kind === 'ko' || f.offenseCool <= 0)) {
        f.offenseCool = 0.8;
        social.offense(kind, { authority: true });
        f.aggro = true;
        if (f.frozen) setFrozen(f, false);
        lastEvent = 'YOU HIT ' + f.authority.name.toUpperCase();
        lastEventT = performance.now();
      }
    }
    drawHud(true);
    return e;
  }

  // bleed: drops leave the wound, stains stay where they land
  function bodyStep(f, dt) {
    const B = f.body.B;
    const evts = f.body.update(dt);
    // pass 3: play the Dopamine layer's moments, quieter the farther he is from you
    if (f.dopamine) {
      try {
        const hp0 = f.doll.bodies.get('head').rb.translation();
        const d = Math.hypot(hp0.x - earPos.x, hp0.y - earPos.y, hp0.z - earPos.z);
        const vol = 1 / (1 + Math.max(0, d - 0.8) * 0.6);
        const pelV = f.doll.bodies.get('pelvis').rb.linvel();
        const pelSpd = Math.hypot(pelV.x, pelV.z);
        for (const ev of f.dopamine.drain()) {
          // footsteps (Quest: loud everywhere + stepping standing still):
          // silent past 7 m, steep quadratic falloff inside it, and NO step
          // sound at all from a student who is not actually travelling
          // (idle shuffle / turn step / balance catch at ~0 speed)
          const v2 = ev.t === 'step'
            ? (d > 6 || pelSpd < 0.35 ? 0 : Math.pow((6 - d) / 6, 2.5) * 0.35)
            : ev.t === 'land' ? 0 : vol;
          sfx.play(ev, v2);
          if (ev.t === 'knockdown' && ev.n >= 3) { lastEvent = 'KNOCKDOWN ' + ev.n; lastEventT = performance.now(); }
        }
      } catch (err) { /* sound must never stop the game */ }
    }
    if (evts) {
      for (const ev of evts) {
        if (ev.t === 'wake') {
          lastEvent = 'HE IS COMING ROUND';
          lastEventT = performance.now();
        } else if (ev.t === 'death') {
          f.doll.kill();
          lastEvent = 'HE IS DEAD';
          lastEventT = performance.now();
        } else if (ev.t === 'recovered') {
          lastEvent = 'HE IS BACK ON HIS FEET';
          lastEventT = performance.now();
        } else if (ev.t === 'injury') {
          // a recorded crack for the break itself, and his voice over it
          const p2 = f.doll.bodies.get('head').rb.translation();
          // PART 3: a rib is voiced from the ribcrack event below, which fires once on
          // the break itself. body.js reports the same area on every later hit, and that
          // is a bruise, not a second crack.
          if (ev.kind === 'neck') {
            playClip('bone_break', 0.9, p2);
            sayAs(f, 'pain_soft', { pos: p2, priority: 2 });
          }
        } else if (ev.t === 'ribcrack') {
          // a real broken rib: one sharp crack with some snap in it, and he holds that
          // side (dopamine gets the same side through the hit's e.ribSide)
          const p2 = f.doll.bodies.get('chest').rb.translation();
          playClip('bone_break', 1.0, p2);
          playClip('smacked', 0.5, p2, { weight: 0.35 });
          sayAs(f, 'pain_hard', { pos: p2, priority: 3 });
          lastEvent = 'HIS RIB CRACKED';
          lastEventT = performance.now();
        } else if (ev.t === 'liverdrop') {
          // delayed liver shutdown: fold + knee + gasp, guard gone
          const p2 = f.doll.bodies.get('chest').rb.translation();
          f.doll.S.foldT = Math.max(f.doll.S.foldT || 0, 1.6);
          for (const id of ['thighL', 'thighR', 'shinL', 'shinR']) {
            const leg = f.doll.bodies.get(id); if (leg) leg.weaken = Math.min(leg.weaken, 0.25);
          }
          if (audio.gasp) audio.gasp(1);
          sayAs(f, 'pain_hard', { pos: p2, priority: 3 });
          lastEvent = 'LIVER SHOT - HE FOLDS';
          lastEventT = performance.now();
        } else if (ev.t === 'joint') {
          const p2 = f.doll.bodies.get('head').rb.translation();
          if (ev.state === 'dislocated') {
            playClip('dislocation', 1.0, p2);
            sayAs(f, 'pain_hard', { pos: p2, priority: 3 });
          } else if (ev.state === 'broken') {
            playClip('bone_break', 1.1, p2);
            sayAs(f, 'pain_hard', { pos: p2, priority: 3 });
          }
        }
      }
    }
    const head = f.doll.bodies.get('head');
    const hp = head.rb.translation();
    const hq = head.rb.rotation();
    for (const s of B.sites) {
      const lp = s.local || { x: 0, y: 0.02, z: 0.1 };
      const off = rotV(hq, lp);
      const wx = hp.x + off.x, wy = hp.y + off.y, wz = hp.z + off.z;
      const rate = s.rateNow || 0;
      if (rate <= 0) continue;
      f.dripAcc += rate * dt * 3200;          // drops per litre
      let guard = 0;
      while (f.dripAcc >= 1 && guard++ < 6) {
        f.dripAcc -= 1;
        blood.drip(wx, wy, wz, (Math.random() - 0.5) * 0.25, -0.4 - Math.random() * 0.6,
          (Math.random() - 0.5) * 0.25, ARENA_Y);
      }
      // a heavy bleed leaves a pool under him
      if (rate > 0.0018) {
        f.poolAcc += rate * dt;
        if (f.poolAcc > 0.004) {
          f.poolAcc = 0;
          blood.splash(hp.x + (Math.random() - 0.5) * 0.25, hp.z + (Math.random() - 0.5) * 0.25,
            ARENA_Y, 0.13 + Math.random() * 0.1);
        }
      }
    }
    f.soakT += dt;
    if (f.soakT > 0.3) {
      f.soakT = 0;
      if (f.character && f.character.stain) {
        // NEW: blood running off the face soaks into the hoodie under it (dark, spreading
        // and wicking down), instead of tinting the whole mesh
        for (const s of B.sites) {
          const rate = s.rateNow || 0;
          if (rate <= 0) continue;
          const lp = s.local || { x: 0, y: 0.02, z: 0.1 };
          const off = rotV(hq, lp);
          const c = f.doll.bodies.get('chest').rb.translation();
          // where the drops land: on his chest below the wound when he is upright
          f.character.stain('chest', { x: hp.x + off.x, y: Math.min(hp.y + off.y - 0.22, c.y + 0.17), z: hp.z + off.z },
            Math.min(0.35, rate * 60));
        }
      } else if (f.character) blood.soak(f.character.mesh, B.soaked);
    }
    // the marks age on the skin: red, then purple, then yellow-green, then fade
    if (f.character && (B.bruise.length || (B.marks && B.marks.length) || f.bruisePainted)) {
      f.faceT = (f.faceT || 0) + dt;
      if (f.faceT > 0.5) {
        f.faceT = 0;
        if (f.character.face) f.character.face.sync(B.bruise);
        if (f.character.syncBodyBruises) f.character.syncBodyBruises(B.marks || []);
        f.bruisePainted = B.bruise.length > 0 || (B.marks && B.marks.length > 0);
      }
    }
    // BODY-SHOT STATE -> doll: clutch side, kneel, guard drop, wheeze.
    // Liver/wind/knee all drop the guard (head open); clutch pins a hand.
    {
      const bodyDown = B.liverDropT > 0 || B.windT > 0 || B.kneeT > 0;
      f.doll.ctl.clutch = B.clutch;
      // hunker, not instant cripple: dopamine owns the gradual body-shot
      // sink/hands-up; liver drop is already delayed seconds in body.js
      const dop = f.dopamine && f.dopamine.E;
      const dopKneel = dop && (dop.bodyShot || dop.kneelT > 0) ? (f.doll.ctl.kneel || 0) : 0;
      f.doll.ctl.kneel = Math.max(dopKneel,
        B.liverDropT > 0 ? 0.55 : B.kneeT > 0 ? 0.32
        : (grip && grip.f === f && /chest|head/.test(grip.part || '')) ? 0.7 : 0);
      if (bodyDown) {
        f.doll.ctl.guard = Math.min(f.doll.ctl.guard ?? 1, 0.65);
        f.doll.S.foldT = Math.max(f.doll.S.foldT || 0, 0.35);
        f.wheezeT = (f.wheezeT || 0) - dt;
        if (B.windT > 0 && f.wheezeT <= 0) {
          f.wheezeT = 1.4;
          const hp2 = f.doll.bodies.get('head').rb.translation();
          const dd = Math.hypot(hp2.x - head.x, hp2.z - head.z);
          if (audio.wheeze && dd < 6) audio.wheeze(Math.max(0.2, 1 - dd / 6));
        }
      }
      // shirt dent release (cloth pulled in at impact, settles back)
      if (f.dentT > 0) { f.dentT -= dt;
        if (f.dentT <= 0 && clothOn === f && f.character && f.character.cloth) {
          if (f.character.cloth.release()) clothOn = null;
        } }
    }
    // a hurt eye is squinted shut and he keeps a hand near it
    if (B.eye.L > 0.35 || B.eye.R > 0.35) {
      f.blink = (f.blink || 0) + dt;
      if (f.blink > 1.6 && f.doll.S.phase === 'stance') {
        f.blink = 0;
        if (Math.random() < 0.5) f.doll.guardEye(B.eye.L > B.eye.R ? 1 : -1);
      }
    }
  }

  // ---------------------------------------------------------------- grip and takedown
  let grip = null;                 // { f, hand, part, t }
  let lastGripPart = null;

  // FIX grip: the hold is a target-speed servo now, not a spring. GRIP_MAX_SPEED caps how
  // fast the man can be dragged, GRIP_RATE how hard he chases your hand, GRIP_GAIN the
  // mass-scaled force. A capped speed cannot overshoot, so he settles on your hand
  // instead of bouncing up and down.
  const GRIP_MAX_SPEED = 3.6;      // m/s your hand can drag him at
  const GRIP_RATE = 9;             // 1/s, how quickly he is brought up to that speed
  const GRIP_GAIN = 16;            // 1/s, force per kg per m/s of speed error
  const GRIP_FMAX = 1600;          // N, the most one hand can pull with (a man weighs ~700 N)
  // DOPAMINE: total lift, x his body weight. One hand cannot hoist a grown man: it pulls
  // him off balance, it does not lift him. TODO (outline): a two-hand hold raises this to
  // 1.05, and a hip twist while both hands pull throws him (see DOPAMINE_OUTLINE.md).
  const GRIP_LIFT_K = 0.45;
  const GRIP_LIFT_K_BOTH = 1.05;   // DOPAMINE G9: two hands can raise him, one cannot
  const GRIP_SIDE_K = 0.9;         // DOPAMINE: hip drag sideways, x his body weight
  const GRIP_SLACK = 0.08;         // m of loose cloth before the grip goes taut
  const GRIP_REACH = 1.35;         // m: further than this and the hand has lost him

  // Coherent grip application (gesture.js owns the budgets): total force /
  // momentum is the same from hips, chest or hand. Most of it is distributed
  // mass-proportionally so the whole man travels together; a bounded lead
  // share lands at the grab point so the held part still leads the motion.
  function gripBodyMass(f) {
    return f.doll.list.reduce((a, x) => a + (x.spec.mass || 0), 0) || 70;
  }
  function gripComVel(f) {
    let m = 0, x = 0, y = 0, z = 0;
    for (const b of f.doll.list) {
      const mm = b.spec.mass || 0, v = b.rb.linvel();
      m += mm; x += v.x * mm; y += v.y * mm; z += v.z * mm;
    }
    return m ? { x: x / m, y: y / m, z: z / m } : { x: 0, y: 0, z: 0 };
  }
  // HANDOFF E: real foot support under the grip. 1 = both feet on the floor, 0 = airborne.
  // Lowered when he is off balance or already lifted.
  function feetSupportFor(f) {
    const st = f.doll.stature || 1;
    const gy = f.doll.pose.y;
    let s = 0;
    for (const side of ['L', 'R']) {
      const b = f.doll.bodies.get('foot' + side);
      if (!b) { s += 1; continue; }
      const y = b.rb.translation().y;
      s += Math.max(0, Math.min(1, 1 - Math.max(0, y - gy - 0.05) / 0.10));
    }
    s = s / 2;
    const bal = f.doll.S.balance == null ? 1 : f.doll.S.balance;
    const off = Math.max(0, 1 - bal);
    s *= Math.max(0.15, 1 - off * 0.75);
    if (f.doll.S.lifted) s = Math.min(s, 0.1);
    return Math.max(0, Math.min(1, s * (st > 0 ? 1 : 1)));
  }
  // HANDOFF E: pure point forces at the real grip points. Joints transfer the pull to
  // the rest of the body, and an off-centre grip naturally turns him.
  function applyGripForce(f, grips, dt) {
    if (!grips || !grips.length) return;
    let Fx = 0, Fy = 0, Fz = 0;
    let m = 0, cx = 0, cy = 0, cz = 0;
    for (const b of f.doll.list) { const mm = b.spec.mass || 0, p = b.rb.translation(); m += mm; cx += p.x * mm; cy += p.y * mm; cz += p.z * mm; }
    if (m <= 0) return;
    cx /= m; cy /= m; cz /= m;
    const chestB = f.doll.bodies.get('chest');
    const pelB = f.doll.bodies.get('pelvis');
    let tx = 0, ty = 0, tz = 0, limb = false;
    let heldPart = null, heldBody = null;
    for (const g of grips) {
      if (!g || !g.force) continue;
      const b = f.doll.bodies.get(g.part) || chestB;
      if (!b) continue;
      const pt = g.point || b.rb.translation();
      const isLimb = /^(uarm|farm|hand|shin|thigh|foot)/.test(g.part || '');
      if (isLimb && chestB && b !== chestB) {
        // HANDOFF E deviation: the doll's shoulder joint absorbs too much of a sleeve
        // pull, so 25% stays at the grip point and 75% enters the torso; total linear
        // impulse is still exactly F_total * dt.
        b.rb.applyImpulseAtPoint({ x: g.force.x * dt * 0.20, y: g.force.y * dt * 0.20, z: g.force.z * dt * 0.20 }, pt, true);
        chestB.rb.applyImpulse({ x: g.force.x * dt * 0.80, y: g.force.y * dt * 0.80, z: g.force.z * dt * 0.80 }, true);
        limb = true;
      } else {
        b.rb.applyImpulseAtPoint({ x: g.force.x * dt, y: g.force.y * dt, z: g.force.z * dt }, pt, true);
      }
      Fx += g.force.x; Fy += g.force.y; Fz += g.force.z;
      // torque about the body COM from this off-centre grip (for limb grabs)
      const rx = pt.x - cx, ry = pt.y - cy, rz = pt.z - cz;
      tx += ry * g.force.z - rz * g.force.y;
      ty += rz * g.force.x - rx * g.force.z;
      tz += rx * g.force.y - ry * g.force.x;
      if (!heldBody) { heldPart = g.part; heldBody = b; }
    }
    // HANDOFF E: a sleeve/limb grab rotates the torso toward the hand. Pure point
    // forces are tried first; the joint chain absorbs too much rotation, so add a
    // bounded corrective torque from the same force couple (k=1.2, split chest/pelvis,
    // capped angular impulse). Linear impulse is unchanged: only torque is added.
    if (limb) {
      const k = 1.4 * dt;
      let ax = tx * k, ay = ty * k, az = tz * k;
      const mag = Math.hypot(ax, ay, az);
      const cap = 1.5 * dt * 120;   // bounded angular impulse per step
      if (mag > cap) { const s = cap / mag; ax *= s; ay *= s; az *= s; }
      if (chestB) chestB.rb.applyTorqueImpulse({ x: ax * 0.5, y: ay * 0.5, z: az * 0.5 }, true);
      if (pelB) pelB.rb.applyTorqueImpulse({ x: ax * 0.5, y: ay * 0.5, z: az * 0.5 }, true);
    }
    return { F: { x: Fx, y: Fy, z: Fz }, com: { x: cx, y: cy, z: cz }, heldPart, limb };
  }
  function applyGripMomentum(f, part, point, mom, scale = 1) {
    for (const b of f.doll.list) {
      const mm = b.spec.mass || 0;
      b.rb.applyImpulse({ x: mom.baseDv.x * mm * scale, y: mom.baseDv.y * mm * scale,
        z: mom.baseDv.z * mm * scale }, true);
    }
    const held = f.doll.bodies.get(part);
    if (held) held.rb.applyImpulseAtPoint(
      { x: mom.leadDv.x * (held.spec.mass || 0) * scale,
        y: mom.leadDv.y * (held.spec.mass || 0) * scale,
        z: mom.leadDv.z * (held.spec.mass || 0) * scale }, point, true);
    // trunk tips with the slam so the head carries down (gesture angularLead)
    if (mom.angularLead && (mom.angularLead.x || mom.angularLead.z)) {
      for (const id of ['pelvis', 'chest', 'head']) {
        const b = f.doll.bodies.get(id); if (!b) continue;
        const w = b.rb.angvel();
        b.rb.setAngvel({ x: w.x + mom.angularLead.x * scale, y: w.y,
          z: w.z + mom.angularLead.z * scale }, true);
      }
    }
  }

  // PART 3 grab anywhere: the clothes, the jeans, the hair, the hands and the shins. The
  // exact grab point is still kept (grip.local), so the pull starts where your hand took
  // hold. The label is only for the HUD and the sound layer; the physics uses the id.
  const GRAB_IDS = ['chest', 'pelvis', 'uarmL', 'uarmR', 'farmL', 'farmR', 'thighL', 'thighR',
    'head', 'handL', 'handR', 'shinL', 'shinR'];
  function grabLabel(id, local) {
    if (id === 'chest' && local) return shirtGrabSpot(local) || 'shirt';
    if (id === 'head') return 'hair';
    if (id === 'pelvis' || id === 'thighL' || id === 'thighR') return 'jeans';
    if (id === 'shinL' || id === 'shinR') return 'trouser leg';
    if (id === 'handL' || id === 'handR') return 'hand';
    return id;
  }

  // HANDOFF D: part-specific acquisition shapes. gap = distance(handTrack, shape) - radius,
  // compared against the part's own acquire gap. Arms/legs are capsules along the bone
  // (joint to child body centre), not single-centre spheres.
  function segDist(a, b, p) {
    const abx = b.x - a.x, aby = b.y - a.y, abz = b.z - a.z;
    const l2 = abx * abx + aby * aby + abz * abz || 1e-9;
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * abx + (p.y - a.y) * aby + (p.z - a.z) * abz) / l2));
    return Math.hypot(p.x - (a.x + abx * t), p.y - (a.y + aby * t), p.z - (a.z + abz * t));
  }
  function partShapeGap(f, id, hand) {
    const b = f.doll.bodies.get(id);
    if (!b) return null;
    const c = b.rb.translation();
    const B = (n) => { const x = f.doll.bodies.get(n); return x ? x.rb.translation() : c; };
    let radius, maxGap, d;
    if (id === 'chest') { radius = 0.20; maxGap = 0.12; d = Math.hypot(hand.x - c.x, hand.y - c.y, hand.z - c.z); }
    else if (id === 'pelvis') { radius = 0.18; maxGap = 0.12; d = Math.hypot(hand.x - c.x, hand.y - c.y, hand.z - c.z); }
    else if (id === 'head') {
      const up = rotV(b.rb.rotation(), { x: 0, y: 0.06, z: 0 });
      const hc = { x: c.x + up.x, y: c.y + up.y, z: c.z + up.z };
      radius = 0.22; maxGap = 0.12; d = Math.hypot(hand.x - hc.x, hand.y - hc.y, hand.z - hc.z);
    }
    else if (/^uarm[LR]$/.test(id)) { radius = 0.085; maxGap = 0.09; d = segDist(c, B('farm' + id.slice(-1)), hand); }
    else if (/^farm[LR]$/.test(id)) { radius = 0.085; maxGap = 0.09; d = segDist(c, B('hand' + id.slice(-1)), hand); }
    else if (/^hand[LR]$/.test(id)) { radius = 0.075; maxGap = 0.09; d = segDist(B('farm' + id.slice(-1)), c, hand); }
    else if (/^thigh[LR]$/.test(id)) { radius = 0.11; maxGap = 0.10; d = segDist(c, B('shin' + id.slice(-1)), hand); }
    else if (/^shin[LR]$/.test(id)) { radius = 0.10; maxGap = 0.10; d = segDist(c, B('foot' + id.slice(-1)), hand); }
    else return null;
    return { gap: d - radius, maxGap, dist: d, radius };
  }
  function grabLocal(f, id, hand) {
    const b = f.doll.bodies.get(id); if (!b) return { x: 0, y: 0, z: 0 };
    const p = b.rb.translation(), q = b.rb.rotation();
    return rotV(qConj(q), { x: hand.x - p.x, y: hand.y - p.y, z: hand.z - p.z });
  }

  // HANDOFF G: world position of a grip's local anchor on its body.
  function gripPointOf(g) {
    if (!g || !grip) return null;
    const b = grip.f.doll.bodies.get(g.part);
    if (!b) return null;
    const bt = b.rb.translation(), off = rotV(b.rb.rotation(), g.local || { x: 0, y: 0, z: 0 });
    return { x: bt.x + off.x, y: bt.y + off.y, z: bt.z + off.z };
  }
  // HANDOFF G: momentum-preserving release. Uses the tracked-hand window velocity
  // (never the smoothed/lagging fist), preserves existing linear/angular momentum
  // and never round-trips through baseDv/setAngvel caps or capSpin. The grip point
  // gives the total linear impulse J_i and angular impulse (p_i - com) x J_i; to keep
  // a 22 kg chest body from whipping at 50 rad/s from a point push, J_i is applied
  // linearly mass-proportionally and its torque as a rigid whole-body angular impulse
  // (the rigid-body equivalent of applyImpulseAtPoint), added to existing velocities.
  function releaseMomentum(f, grips, windowVel, give = 0.72) {
    if (!f || !grips || !grips.length) return null;
    const before = f.doll.momentum ? f.doll.momentum() : null;
    const bm = gripBodyMass(f);
    const n = grips.length;
    const list = f.doll.list;
    let cx = 0, cy = 0, cz = 0;
    for (const b of list) {
      const mm = b.spec.mass || 0, t = b.rb.translation();
      cx += t.x * mm; cy += t.y * mm; cz += t.z * mm;
    }
    cx /= bm; cy /= bm; cz /= bm;
    const out = [];
    let linX = 0, linY = 0, linZ = 0, Lx = 0, Ly = 0, Lz = 0;
    for (const g of grips) {
      if (!g) continue;
      const b = f.doll.bodies.get(g.part);
      if (!b) continue;
      const p = g.point || b.rb.translation();
      let hv = windowVel ? windowVel(g.k) : (g.vel || { x: 0, y: 0, z: 0 });
      if (!hv) hv = { x: 0, y: 0, z: 0 };
      let hs = Math.hypot(hv.x, hv.y, hv.z);
      if (!Number.isFinite(hs)) { hv = { x: 0, y: 0, z: 0 }; hs = 0; }
      if (hs > 9) { const s = 9 / hs; hv = { x: hv.x * s, y: hv.y * s, z: hv.z * s }; }
      const bt = b.rb.translation(), bv = b.rb.linvel(), bw = b.rb.angvel();
      const rx = p.x - bt.x, ry = p.y - bt.y, rz = p.z - bt.z;
      const vpx = bv.x + bw.y * rz - bw.z * ry;
      const vpy = bv.y + bw.z * rx - bw.x * rz;
      const vpz = bv.z + bw.x * ry - bw.y * rx;
      let dvx = hv.x - vpx, dvy = hv.y - vpy, dvz = hv.z - vpz;
      const dvs = Math.hypot(dvx, dvy, dvz);
      if (dvs > 5.5) { const s = 5.5 / dvs; dvx *= s; dvy *= s; dvz *= s; }
      if (dvs < 0.05) continue;
      const k = (bm / n) * give;
      const J = { x: dvx * k, y: dvy * k, z: dvz * k };
      linX += J.x; linY += J.y; linZ += J.z;
      const ex = p.x - cx, ey = p.y - cy, ez = p.z - cz;
      // 0.35 channelled into whole-body spin (a limp ragdoll's limbs soak up part
      // of a surface torque). Keeps a 4 m/s lateral sling at 1-3 rad/s and a hard
      // sling at 3-6 rad/s while preserving the released spin in flight.
      Lx += 0.35 * (ey * J.z - ez * J.y);
      Ly += 0.35 * (ez * J.x - ex * J.z);
      Lz += 0.35 * (ex * J.y - ey * J.x);
      out.push(J);
    }
    if (!out.length) return { before, impulses: out };
    // linear impulse: mass-proportional so every body shares the same dv (no rocket part)
    for (const b of list) {
      const mm = b.spec.mass || 0;
      if (mm <= 0) continue;
      b.rb.applyImpulse({ x: linX * mm / bm, y: linY * mm / bm, z: linZ * mm / bm }, true);
    }
    // whole-body inertia about COM (sphere + parallel axis), then rigid angular impulse
    let Ixx = 0, Iyy = 0, Izz = 0;
    for (const b of list) {
      const mm = b.spec.mass || 0, t = b.rb.translation();
      const rx = t.x - cx, ry = t.y - cy, rz = t.z - cz;
      const sb = 0.4 * mm * Math.pow(b.spec.r || 0.12 * (f.doll.stature || 1), 2);
      Ixx += sb + mm * (ry * ry + rz * rz);
      Iyy += sb + mm * (rx * rx + rz * rz);
      Izz += sb + mm * (rx * rx + ry * ry);
    }
    let wx = Lx / Math.max(0.2, Ixx), wy = Ly / Math.max(0.2, Iyy), wz = Lz / Math.max(0.2, Izz);
    const wsp = Math.hypot(wx, wy, wz);
    // natural spin ceiling only (rails still apply later); hard sling can reach 3-6 rad/s
    if (wsp > 5.5) { const s = 5.5 / wsp; wx *= s; wy *= s; wz *= s; }
    for (const b of list) {
      const t = b.rb.translation(), rx = t.x - cx, ry = t.y - cy, rz = t.z - cz;
      const v = b.rb.linvel(), w = b.rb.angvel();
      b.rb.setLinvel({ x: v.x + wy * rz - wz * ry, y: v.y + wz * rx - wx * rz, z: v.z + wx * ry - wy * rx }, true);
      b.rb.setAngvel({ x: w.x + wx, y: w.y + wy, z: w.z + wz }, true);
    }
    return { before, impulses: out, domega: { x: wx, y: wy, z: wz } };
  }

  // HANDOFF G: two-hand / hip pivot. Turns the victim about the vertical axis through
  // the player's hips with tangential impulses at both grips and support-based lift.
  function startPivot(name, opt = {}) {
    if (!grip || !grip.second) return false;
    const f = grip.f;
    const torso = playerTorso(head, fwd);
    const yRate = Math.abs(playerYawRate || 0) > Math.abs(yawRate || 0) ? playerYawRate : yawRate;
    const side = Math.sign(opt.side || yRate || 1) || 1;
    const rate = Math.max(1.8, Math.min(4.5, opt.rate || Math.abs(yRate || 0) || 2.2));
    const gpA = gripPointOf(grip), gpB = gripPointOf(grip.second);
    const hY = ((gpA ? gpA.y : 0) + (gpB ? gpB.y : 0)) * 0.5;
    const high = /over/i.test(name || '') || hY > head.y - 0.22;
    grip.pivot = { t: 0, side, omega: Math.max(2.2, Math.min(6.0, rate * 1.1)),
      name: name || 'PIVOT', high, arc: high ? 1.28 : 1.0,
      center: { x: torso.center.x, y: torso.center.y - 0.18, z: torso.center.z } };
    // committed throw: marks the throw window; legs trail/carried for the pivot
    f.doll.S.pivotYaw = true;
    f.wasLifted = Math.max(f.wasLifted || 0, 0.8);
    lastEvent = grip.pivot.name;
    lastEventT = performance.now();
    haptic(grip.hand, 0.7, 50);
    if (grip.second) haptic(grip.second.hand, 0.7, 50);
    playClip('slam_grip', 0.9, { x: torso.center.x, y: torso.center.y, z: torso.center.z });
    return true;
  }

  function pivotStep(dt) {
    if (!grip || !grip.second) return false;
    const f = grip.f;
    const p1 = gripPointOf(grip), p2 = gripPointOf(grip.second);
    if (!p1 || !p2) return false;
    if (!grip.pivot) {
      // track the pair's rotation around the player vertical over 0.2 s
      if (!grip.rotHist) grip.rotHist = [];
      const mx = (p1.x + p2.x) / 2, mz = (p1.z + p2.z) / 2;
      const ang = Math.atan2(mx - head.x, mz - head.z);
      grip.rotHist.push({ t: grip.t, a: ang });
      while (grip.rotHist.length > 2 && grip.rotHist[1].t <= grip.t - 0.2) grip.rotHist.shift();
      let rotRate = 0;
      const h0 = grip.rotHist[0];
      if (h0 && grip.t - h0.t >= 0.12) {
        let da = ang - h0.a;
        while (da > Math.PI) da -= Math.PI * 2;
        while (da < -Math.PI) da += Math.PI * 2;
        rotRate = da / Math.max(0.05, grip.t - h0.t);
      }
      const fs = feetSupportFor(f), bal = f.doll.S.balance == null ? 1 : f.doll.S.balance;
      const partsOk = /^(chest|pelvis|uarm)/.test(grip.part || '') || /^(chest|pelvis|uarm)/.test(grip.second.part || '');
      const yRate = Math.abs(playerYawRate || 0) > Math.abs(yawRate || 0) ? playerYawRate : yawRate;
      const rate = Math.max(Math.abs(yRate || 0), Math.abs(rotRate));
      if (partsOk && (fs < 0.6 || bal < 0.6) && rate > 1.6) {
        startPivot('PIVOT', { rate, side: (yRate || rotRate || 1) });
      } else return false;
    }
    const pv = grip.pivot;
    if (!pv) return false;
    pv.t += dt;
    const torso = playerTorso(head, fwd);
    pv.center = { x: torso.center.x, y: torso.center.y - 0.18, z: torso.center.z };
    const bodyMass = gripBodyMass(f), W = bodyMass * 9.81;
    const fs = feetSupportFor(f);
    const omega = pv.omega * pv.side;
    // modest net lift: feet clear the floor during the turn without launching him overhead;
    // high hands (over the shoulder) carry a higher arc than a low hip throw
    const liftTotal = W * (1.04 + 0.12 * (1 - fs)) * (pv.arc || 1);
    const list = [{ g: grip, p: p1, k: grip.hand }, { g: grip.second, p: p2, k: grip.second.hand }];
    for (const it of list) {
      const b = f.doll.bodies.get(it.g.part);
      if (!b) continue;
      const rx = it.p.x - pv.center.x, rz = it.p.z - pv.center.z;
      const rl = Math.hypot(rx, rz) || 0.1;
      const tx = rz / rl, tz = -rx / rl;          // tangent around +Y
      const vdx = tx * omega * rl, vdz = tz * omega * rl;
      const bt = b.rb.translation(), bv = b.rb.linvel(), bw = b.rb.angvel();
      const ex = it.p.x - bt.x, ey = it.p.y - bt.y, ez = it.p.z - bt.z;
      const vpx = bv.x + bw.y * ez - bw.z * ey, vpz = bv.z + bw.x * ey - bw.y * ex;
      let dvT = (vdx - vpx) * tx + (vdz - vpz) * tz;
      dvT = Math.max(-4, Math.min(4, dvT));
      const jT = (bodyMass / 2) * dvT * Math.min(1, dt * 5);
      b.rb.applyImpulseAtPoint({ x: tx * jT, y: 0, z: tz * jT }, it.p, true);
    }
    // Coherent throw about the player vertical: tangential velocity impulses on every
    // body toward omega x (p - pivotCenter) (the same tangent the two grips use), so
    // the whole victim turns instead of one limb whipping around the chest.
    const blRigid = Math.min(1, dt * 12);
    for (const b of f.doll.list) {
      const m = b.spec.mass || 0;
      if (m <= 0) continue;
      const t = b.rb.translation(), v = b.rb.linvel();
      const vx = (t.z - pv.center.z) * omega;
      const vz = -(t.x - pv.center.x) * omega;
      b.rb.applyImpulse({ x: m * (vx - v.x) * blRigid, y: 0, z: m * (vz - v.z) * blRigid }, true);
    }
    // upward lift through the trunk axis (not at one off-centre grip) so he clears
    // the floor without rolling over
    const jUp = liftTotal * dt;
    for (const [id, sh] of [['pelvis', 0.5], ['chest', 0.5]]) {
      const b = f.doll.bodies.get(id);
      if (b) b.rb.applyImpulse({ x: 0, y: jUp * sh, z: 0 }, true);
    }
    // bounded angular servo toward the vertical axis (blend, cap 6 rad/s): chest/pelvis
    // lead the turn, limbs follow with light yaw damping while roll/pitch is calmed so
    // the carried body stays upright instead of tumbling off the pivot.
    const blA = Math.min(0.5, dt * 100), blLim = Math.min(0.35, dt * 20);
    const dampTilt = Math.min(0.8, dt * 24);
    for (const b of f.doll.list) {
      const w = b.rb.angvel();
      const lead = b.spec.id === 'pelvis' || b.spec.id === 'chest';
      const nx = w.x * (1 - dampTilt), nz = w.z * (1 - dampTilt);   // calm roll/pitch
      let ny = lead ? w.y + (omega - w.y) * blA : w.y + (omega - w.y) * blLim;
      ny = Math.max(-6, Math.min(6, ny));                          // yaw servo cap 6 rad/s
      b.rb.setAngvel({ x: nx, y: ny, z: nz }, true);
    }
    if (pv.t >= 0.8 || (pv.t > 0.25 && !grip.second)) {
      // high hands arc up and over the shoulder; low hands release flat at hip height
      if (pv.high) {
        for (const b of f.doll.list) {
          const m = b.spec.mass || 0;
          if (m > 0) b.rb.applyImpulse({ x: 0, y: m * 1.8, z: 0 }, true);
        }
      }
      const release = list.map(it => ({ part: it.g.part, point: gripPointOf(it.g) || it.p, k: it.k }));
      grip = null;
      hands.L.load = 0; hands.R.load = 0;
      f.doll.S.pivotYaw = false;
      releaseMomentum(f, release, (key) => trackedHandVel(key, 0.09), 0.9);
      f.wasLifted = Math.max(f.wasLifted || 0, 1.0);
      lastEventT = performance.now();
      return true;
    }
    return false;
  }

  function grabBody(k) {
    const h = handTrack(k);
    // DOPAMINE G9: a second hand on the same man. HANDOFF D: more forgiving 0.22 m gap,
    // part shapes, and still different shirt spots for a two-handed chest grab.
    if (grip && grip.hand !== k) {
      if (grip.second || !grip.f || grip.f.body.B.dead) return false;
      const f2 = grip.f;
      const cands = [];
      for (const id of GRAB_IDS) {
        const s = partShapeGap(f2, id, h);
        if (!s) continue;
        const lim = Math.max(s.maxGap, 0.22);
        if (s.gap > lim) continue;
        if (grip.part === 'chest' && id === 'chest') {
          const loc2 = grabLocal(f2, id, h);
          if (!twoHandsHold(shirtGrabSpot(grip.local), shirtGrabSpot(loc2))) continue;
        }
        cands.push({ id, gap: s.gap });
      }
      if (!cands.length) {
        // if the only/nearest candidate was the same chest spot, keep the old callout
        const sc = partShapeGap(f2, 'chest', h);
        if (grip.part === 'chest' && sc && sc.gap <= 0.22) {
          lastEvent = 'SAME SHIRT SPOT - GRAB ELSEWHERE'; lastEventT = performance.now();
        }
        return false;
      }
      cands.sort((a, b) => a.gap - b.gap);
      const best2 = cands[0];
      const b2 = f2.doll.bodies.get(best2.id);
      const p2 = b2.rb.translation();
      const local2 = grabLocal(f2, best2.id, h);
      grip.second = { hand: k, part: best2.id, label: grabLabel(best2.id, local2), local: local2, t: 0,
        start: { x: h.x, y: h.y, z: h.z }, y0: p2.y, prevY: h.y, slamY: h.y, armed: false };
      lastGripPart = best2.id;
      lastEvent = 'TWO HANDS ' + grip.second.label.toUpperCase();
      lastEventT = performance.now();
      haptic(k, 0.8, 70);
      return true;
    }
    if (grip) return false;
    // FIX: grab ANY part of his clothes (hoodie chest, collar, belly, sleeves, hips,
    // jeans), standing, rocked or lying on the floor, and the grab point is kept where
    // the hand took hold. HANDOFF D: pick the smallest true surface gap from handTrack
    // across part-specific shapes; no candidate over its acquire gap is accepted.
    let best = null;
    for (const f of fighters) {
      if (f.body.B.dead) continue;
      for (const id of GRAB_IDS) {
        const s = partShapeGap(f, id, h);
        if (!s || s.gap > s.maxGap) continue;
        if (!best || s.gap < best.gap) best = { f, id, gap: s.gap };
      }
    }
    if (!best) return false;
    const b = best.f.doll.bodies.get(best.id);
    const p = b.rb.translation();
    const local = grabLocal(best.f, best.id, h);
    grip = { f: best.f, hand: k, part: best.id, label: grabLabel(best.id, local), t: 0, local,
      start: { x: h.x, y: h.y, z: h.z }, y0: p.y, prevY: h.y,
      slamY: h.y, armed: false, second: null };
    lastGripPart = best.id;
    lastEvent = 'GRIP ' + grip.label.toUpperCase();
    lastEventT = performance.now();
    haptic(k, 0.5, 40);
    return true;
  }

  let clothOn = null;               // the fighter whose hoodie is being pulled

  // DOPAMINE G9: your torso twist. A headset turn is a real turn of the shoulders, so the
  // yaw rate of the headset is the rate your core twists at: unwrapped, then smoothed
  // over about half a second so a turn past the seam does not read as a spin.
  const _yawF = new THREE.Vector3();
  let yawPrev = null, yawRate = 0;
  function trackYaw(dt) {
    if (!(dt > 0)) return;
    headForward(_yawF);
    const y = Math.atan2(_yawF.x, _yawF.z);
    if (yawPrev === null) { yawPrev = y; return; }
    let d = y - yawPrev;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    yawPrev = y;
    yawRate += (d / dt - yawRate) * 0.5;
  }

  // DOPAMINE G9: the second hand pulls at its own grab point with the same servo as the
  // first, and it shares the lift budget, so both hands together can raise him.
  function pullSecond(dt) {
    const g2 = grip.second;
    if (!g2) return;
    const f = grip.f;
    const h = handTrack(g2.hand);
    g2.prevY = h.y;
    const b = f.doll.bodies.get(g2.part);
    if (!b) { grip.second = null; return; }
    const bq = b.rb.rotation(), bt = b.rb.translation();
    const off = rotV(bq, g2.local || { x: 0, y: 0, z: 0 });
    const p = { x: bt.x + off.x, y: bt.y + off.y, z: bt.z + off.z };
    const dx = h.x - p.x, dy = h.y - p.y, dz = h.z - p.z;
    const d = Math.hypot(dx, dy, dz) || 1;
    const sg2 = partShapeGap(f, g2.part, h);
    if (d > GRIP_REACH || (sg2 && sg2.gap > 0.25)) {
      grip.second = null;
      hands[g2.hand].load = 0;
      lastEvent = 'SECOND HAND LOST';
      lastEventT = performance.now();
      return;
    }
    const pull = Math.max(0, d - GRIP_SLACK);
    if (pull <= 0) { hands[g2.hand].load = 0; return; }
    const bodyMass = gripBodyMass(f);
    // half of the shared two-hand budget; same total from any grabbed part
    const servo = gripServoForce({ handPos: h, grabPos: p, comVel: gripComVel(f),
      bodyMass, part: g2.part, both: true, share: 0.5,
      feetSupport: feetSupportFor(f), liftCapN: null, partMass: b.spec.mass || 15,
      limp: !!f.doll.S.lifted, give: 0.8 });
    applyGripForce(f, [{ part: g2.part, point: p, force: servo.force }], dt);
    b.weaken = Math.min(b.weaken, 0.5);
    hands[g2.hand].load = Math.min(0.75, (bodyMass / 70) * 0.3);
  }

  // DOPAMINE G9: the hip toss. Both hands pull, your core whips round, his feet are
  // planted: the pelvis goes up and round, and he is over. Both hands going up past your
  // eyes and then pulled down hard does the same over your shoulder. One hand never can.
  let tossCool = 0;
  function hipToss(dt) {
    if (tossCool > 0) tossCool = Math.max(0, tossCool - dt);
    if (tossCool > 0 || !grip || !grip.second) return false;
    const f = grip.f;
    if (!f || f.body.B.dead) return false;
    if (f.doll.S.phase !== 'stance') return false;      // his feet must be under him
    const hl = hands[grip.hand], hr = hands[grip.second.hand];
    const pl = hl.rb.translation(), pr = hr.rb.translation();
    const vl = hl.rb.linvel(), vr = hr.rb.linvel();
    const hvx = (vl.x + vr.x) / 2, hvz = (vl.z + vr.z) / 2;
    const handSp = Math.hypot(hvx, hvz);
    const meanY = (pl.y + pr.y) / 2;
    const twist = Math.abs(yawRate) > 2.5 && handSp > 1.5;
    const over = meanY > head.y - 0.2 && (vl.y + vr.y) / 2 < -2.5;
    if (!twist && !over) return false;
    // HANDOFF G: naming event only; the committed throw uses the pivot's tangent +
    // support-based lift (no fixed pelvis impulses, no set wasLifted).
    if (!grip.pivot) {
      startPivot(over ? 'OVER THE SHOULDER' : 'HIP TOSS', {
        side: Math.sign(yawRate || hvx || 1) || 1,
        rate: Math.max(Math.abs(yawRate || 0), Math.abs(over ? -1 : handSp))
      });
    }
    tossCool = 1.2;
    return true;
  }

  function holdingHand(k) {
    return !!grip && (grip.hand === k || !!(grip.second && grip.second.hand === k));
  }

  function gripStep(dt) {
    if (!grip) {
      hands.L.load = 0; hands.R.load = 0;   // DOPAMINE: nothing carried, hands are light again
      // let the pulled cloth settle back over a few frames instead of snapping
      if (clothOn && clothOn.character && clothOn.character.cloth &&
          clothOn.character.cloth.release()) clothOn = null;
      return;
    }
    const f = grip.f;
    if (f.body.B.dead) { grip = null; return; }
    grip.t += dt;
    const B = f.body.B;
    // HANDOFF D: grip intent uses the tracked controller hand, never the lagging fist.
    const h = handTrack(grip.hand);
    const tv = trackedHandVel(grip.hand, 0.09);
    const hv = tv;
    const handVy = tv.y;
    grip.prevY = h.y;
    const handVel = { x: tv.x, y: Math.min(tv.y, handVy), z: tv.z };
    const b = f.doll.bodies.get(grip.part);
    const limp = f.doll.S.phase !== 'stance';
    // the grab point, pinned to the part where the hand took hold
    const bq = b.rb.rotation(), bt = b.rb.translation();
    const off = rotV(bq, grip.local || { x: 0, y: 0, z: 0 });
    const p = { x: bt.x + off.x, y: bt.y + off.y, z: bt.z + off.z };
    // a fresh man with his feet under him is hard to move; a tired, rocked man is easy
    const steady = Math.max(0, 1 - f.doll.S.tilt * 1.4) * (1 - 0.5 * B.fatigue) * (1 - 0.6 * B.pain);
    const resist = 0.18 + 0.72 * steady;
    const give = 1 - resist;
    // clothing has slack: nothing happens until the grip is taut
    const dx = h.x - p.x, dy = h.y - p.y, dz = h.z - p.z;
    const d = Math.hypot(dx, dy, dz) || 1;
    // FIX grip: was a force that grew with distance and was applied every step with no
    // damping. He overshot your hand, the force flipped, and he swung up and down in the
    // same loop while you held him (the slam replayed with it). A push that stops when he
    // is already at your hand cannot do that. HANDOFF D: retention uses the real shape
    // gap (hold while < 0.25 m and < GRIP_REACH), not a momentary 0.17 m separation.
    const sg = partShapeGap(f, grip.part, h);
    if (d > GRIP_REACH || (sg && sg.gap > 0.25)) {
      grip = null;
      lastEvent = 'GRIP LOST';
      lastEventT = performance.now();
      return;
    }
    const pull = Math.max(0, d - GRIP_SLACK);
    const ux = dx / d, uz = dz / d;
    const bv = b.rb.linvel();
    const bodyMass = gripBodyMass(f);
    const pel = f.doll.bodies.get('pelvis');
    const both = !!(grip.second && grip.second.hand !== grip.hand);
    // ONE total force budget (gesture.gripServoForce): grabbing the hips no
    // longer stacks part+pelvis forces on the pelvis, and the lift cap applies
    // to the whole upward force once. Impulse = force x dt, never addForce.
    const feetSupport = feetSupportFor(f);
    const servo = gripServoForce({ handPos: h, grabPos: p, comVel: gripComVel(f),
      bodyMass, part: grip.part, both, share: both ? 0.5 : 1,
      feetSupport, liftCapN: null, partMass: b.spec.mass || 15,
      limp: !!f.doll.S.lifted, give });
    if (pull > 0) applyGripForce(f, [{ part: grip.part, point: p, force: servo.force }], dt);
    const px = servo.force.x, pz = servo.force.z;
    // DOPAMINE update 2, FAILURE 2: a standing man you drag is YANKED, not carried. Every
    // step of pull takes balance in proportion to how much it moved him, so a yank breaks
    // his stance and his legs have to save it. Only a lifted or already-down man is held
    // limp (see the S.held line in physics()).
    if (f.doll.S.phase === 'stance' && !f.doll.S.lifted && !(f.wasLifted > 0)) {
      standingYank({
        S: f.doll.S, impulse: { x: px * dt, z: pz * dt }, bodyMass, give, ux, uz
      });
      // FAILURE 1 at the moment of a yank: the spot he defends comes with the body you
      // are dragging. Without this the stance servo reads the drag as a mistake and pulls
      // him straight back to where he stood (the robot spring). Only the part of the gap
      // past 3 cm is taken, so his own stance still owns the small sway.
      const pp2 = pel.rb.translation(), po = f.doll.pose;
      const gx = pp2.x - po.x, gz = pp2.z - po.z;
      if (Math.hypot(gx, gz) > 0.03) {
        const k = Math.min(1, dt * 4);
        po.x += gx * k;
        po.z += gz * k;
      }
    }
    // you feel his weight: the hand holding him lags your real hand in proportion to the
    // load (off his feet = all of him, on his feet = some), and the controller hums with it
    // HANDOFF E: carried/lifted is only a real lift off the floor, never just being down.
    const lifted = !!f.doll.S.lifted || f.wasLifted > 0;
    if (lifted && !f.wasLiftedVoice && f.student && f.student.id === 'billy'
        && performance.now() - (f.pickedUpT || 0) > 5000) {
      f.pickedUpT = performance.now();
      sayAs(f, 'picked_up', { pos: f.doll.bodies.get('head').rb.translation(), vol: 1, priority: 2 });
    }
    f.wasLiftedVoice = lifted;
    const hh = hands[grip.hand];
    const liftFrac = 1 - feetSupport;
    hh.load = Math.min(0.75, (bodyMass / 70) * (0.25 + 0.35 * liftFrac) * (pull > 0 ? 1 : 0.4) * (lifted ? 1.5 : 1));
    if (lifted && Math.random() < dt * 20) haptic(grip.hand, 0.12 + hh.load * 0.3, 12);
    // a body that is already flying is not pulled harder: stop the runaway
    const bs = Math.hypot(bv.x, bv.y, bv.z);
    if (bs > 12) b.rb.setLinvel({ x: bv.x * 0.5, y: bv.y * 0.5, z: bv.z * 0.5 }, true);
    if (f.slamCool > 0) f.slamCool = Math.max(0, f.slamCool - dt);
    f.tdCool = Math.max(0, (f.tdCool || 0) - dt);
    // the muscles of the held part give way
    b.weaken = Math.min(b.weaken, 0.35 + 0.5 * give);
    // the hoodie itself comes with your hand, at the point you took hold of
    if (f.character && f.character.cloth) {
      f.character.cloth.hold(grip.t <= dt + 1e-6 ? grip.start : p, h, grip.part);
      clothOn = f;
    }

    // he defends: a fresh, balanced fighter breaks the grip or drags back
    // FIX grip break: with the hold now firm he broke it almost every time, even while
    // hanging off the floor. Only a steady, balanced, standing man gets to fight out of a
    // hold, and not while you have him off his feet.
    if (steady > 0.85 && !(f.wasLifted > 0) && f.doll.S.phase === 'stance' &&
        grip.t > 1.8 && Math.random() < dt * 0.16) {
      grip = null;
      lastEvent = 'HE BREAKS THE GRIP';
      lastEventT = performance.now();
      f.doll.cover();
      return;
    }
    // takedown: the hold is dragged down and he has no balance to stop it
    if (f.tdCool <= 0 && handVy < -1.2 && h.y < p.y - 0.05) {
      const mom = gripMomentum({ handVel, bodyMass, part: grip.part,
        partMass: b.spec.mass || 15, mode: 'takedown' });
      applyGripMomentum(f, grip.part, p, mom, give);
      for (const id of ['shinL', 'shinR', 'thighL', 'thighR']) {
        const leg = f.doll.bodies.get(id);
        if (leg) leg.weaken = Math.min(leg.weaken, 0.3);
      }
      f.tdCool = 0.45;
      if (!f.downCalled && give > 0.35) {
        f.downCalled = true;
        lastEvent = 'TAKEDOWN';
        lastEventT = performance.now();
      }
    }
    // slam: he is lifted off his feet and driven down
    // FIX lift test: it compared his chest to 1.15 above the canvas, which is above a
    // standing man, so it could never be true and the slam never fired. It is measured
    // from where you took hold now.
    // HANDOFF G: wasLifted only for a real lift: feet off the floor for 0.08 s, or the
    // pelvis 0.12 m above its standing height. Raising a hand while he stands is not a lift.
    const pelYnow = pel.rb.translation().y;
    const pelStand = f.doll.pose.y + 1.02 * (f.doll.stature || 1);
    if ((f.lowFeetT || 0) >= 0.08 || pelYnow > pelStand + 0.12) f.wasLifted = Math.max(f.wasLifted, 1.2);
    if (f.wasLifted > 0) f.wasLifted -= dt;
    // FIX slam loop: a slam is ONE down swing. The old test only asked whether he was
    // above where you grabbed him, so every bounce at the bottom of the swing armed the
    // next slam and the same slam replayed over and over. Now the hand itself has to come
    // back up 12 cm after a slam before the next one can fire.
    if (h.y > grip.slamY + 0.12) grip.armed = true;
    if (f.slamCool <= 0 && grip.armed && f.wasLifted > 0 && handVy < -2.0 && h.y < p.y - 0.10) {
      // Whole-body momentum from the tracked hand trajectory. The grabbed
      // part leads a little, paid from the same budget, so a hip slam and a
      // chest slam drive the head down the same way instead of the pelvis
      // taking 9 m/s while the trunk/head lagged or whipped.
      const mom = gripMomentum({ handVel, bodyMass, part: grip.part,
        partMass: b.spec.mass || 15, mode: 'slam' });
      applyGripMomentum(f, grip.part, p, mom, 1);
      f.wasLifted = 0;
      f.slamCool = 0.9;
      grip.armed = false;
      grip.slamY = h.y;
      audio.slam(1);
      playClip('slam_grip', 1.1, p);
      lastEvent = 'SLAM ' + (grip.part || '');
      lastEventT = performance.now();
    }
    // HAIR GRAB: legs helicoptered because nothing capped spin while held by the
    // head. Angular damping per body (legs tightest) while hair-held - he can
    // still be dragged/thrown, he just cannot windmill.
    if (grip.part === 'head' || (grip.second && grip.second.part === 'head')) {
      for (const bb of f.doll.list) {
        const w = bb.rb.angvel();
        const dmp = dampSpin(w, dt, hairCapFor(bb.spec.id));
        bb.rb.setAngvel({ x: dmp.x, y: dmp.y, z: dmp.z }, true);
      }
    }
    // JUDO SLAM: hoodie dragged over the back/shoulder (torso capsule contact,
    // high) + drive down/forward or core turn = he goes over the shoulder,
    // head toward the concrete. One hand is enough; contact alone never fires.
    f.judoCool = Math.max(0, (f.judoCool || 0) - dt);
    if (grip.part === 'chest' && f.judoCool <= 0) {
      headForward(fwd);
      const torso = playerTorso(head, fwd);
      const chestB = f.doll.bodies.get('chest');
      const judo = judoCheck({
        torso,
        chest: chestB.rb.translation(),
        pelvis: pel.rb.translation(),
        gripPart: grip.part,
        handVel: { x: hv.x, y: handVy, z: hv.z },
        yawRate: playerYawRate,
        cool: f.judoCool
      });
      if (judo) {
        // HANDOFF G: scale with real foot support; impulses at the chest grip point plus
        // a pelvis torque consistent with the pivot. Do not fake wasLifted here.
        const pw = judo.power * (0.5 + 0.5 * (1 - feetSupport));
        pel.rb.applyImpulse({ x: judo.dir.x * bodyMass * 1.3 * pw, y: bodyMass * 0.45 * pw, z: judo.dir.z * bodyMass * 1.3 * pw }, true);
        chestB.rb.applyImpulseAtPoint({ x: judo.dir.x * bodyMass * 1.2 * pw, y: -bodyMass * 1.3 * pw, z: judo.dir.z * bodyMass * 1.2 * pw }, p, true);
        const spin = Math.sign(playerYawRate || yawRate || 1) * bodyMass * 0.35 * pw;
        pel.rb.applyTorqueImpulse({ x: 0, y: spin, z: 0 }, true);
        const headB = f.doll.bodies.get('head');
        if (headB) {
          const hp3 = headB.rb.translation();
          headB.rb.applyImpulseAtPoint({ x: judo.dir.x * 12 * pw, y: -20 * pw, z: judo.dir.z * 12 * pw }, hp3, true);
        }
        f.doll.react('pelvis', { x: judo.dir.x, y: 0, z: judo.dir.z }, 24);
        f.judoCool = 1.4;
        playClip('slam_grip', 1.25, p);
        haptic(grip.hand, 0.9, 70);
        lastEvent = 'JUDO SLAM';
        lastEventT = performance.now();
      }
    }
    // DOPAMINE G9: the second hand pulls at its own point, and both hands together can
    // throw him. One hand never reaches the toss thresholds on its own.
    if (grip.second) pullSecond(dt);
    // HANDOFF G: committed vertical pivot (auto on turn/off-balance, or hipToss).
    if (!pivotStep(dt)) hipToss(dt);
  }

  // IMPACT: what a landed punch does to the man and to your hand. A short hold on the
  // struck body, a fist that stops dead and kicks back, a haptic transient with a tail,
  // and a low thud under the crack. This is what makes a punch feel like it hit something.
  const hapticQ = [];
  let comboN = 0, comboT = 0;     // POLISH: landed punches in a row, and the window left
  function stepHaptics(dt) {
    if (comboT > 0) {
      comboT -= dt;
      if (comboT <= 0) { comboT = 0; comboN = 0; }
    }
    for (let i = hapticQ.length - 1; i >= 0; i--) {
      const q = hapticQ[i];
      q.t -= dt;
      if (q.t <= 0) { haptic(q.key, q.a, q.ms); hapticQ.splice(i, 1); }
    }
  }
  function impactFeel(f, k, jj, dir, speed, guarded, twist = 0, commit = 1) {
    // G10: a committed, turning punch holds a touch longer and buzzes harder, always
    // inside the 0.09 s cap (a longer freeze reads as lag in VR)
    const body = 0.9 + 0.1 * Math.min(1, twist * Math.max(0.4, commit));
    const heavy = Math.min(1, (jj / 95) * body);
    f.doll.freeze(Math.min(0.09, 0.035 + heavy * 0.055));
    const h = hands[k];
    h.hold = Math.max(h.hold, 0.05 + heavy * 0.05);
    const back = speed * (0.12 + heavy * 0.2);
    h.rb.setLinvel({ x: -dir.x * back, y: -dir.y * back + 0.2, z: -dir.z * back }, true);
    const a = Math.min(1, 0.3 + heavy * 0.7) * (guarded ? 0.7 : 1);
    haptic(k, a, 16);
    hapticQ.push({ key: k, a: a * 0.5, ms: 24, t: 0.022 });
    audio.thud(0.45 + heavy * 0.75);
    // POLISH cloth: the quiet layer under the thud, so a punch on a shirt is not a drum
    audio.cloth(0.5 + heavy * 0.6);
  }

  // A hand that lands. Closed hand = a punch with the knuckles. Open hand = a slap with
  // the palm, or a shove if it is not moving fast enough to hurt him.
  // DOPAMINE push vs slap. A real shove starts with the hand already on him: it is a
  // push, a force held over time, not a hit. A slap arrives from far away, fast. So
  // every open hand keeps a dwell clock: how long it has been resting on his body.
  //  - dwell >= PUSH_DWELL: a sustained push. Force follows how hard you drive into
  //    him, applied exactly where your palm is, so a push on the chest tips him back,
  //    on the hip moves him bodily, on one shoulder turns him. His feet do the rest
  //    (the Dopamine capture-point stepping), so he stumbles back like a person.
  //  - arrived fast (>= SLAP_SPEED) without dwelling: a slap, a palm hit with damage.
  //  - arrived slow without dwelling: the old quick shove impulse.
  const PUSH_DWELL = 0.08, SLAP_SPEED = 1.8;
  const PUSH_N_MAX = 340;            // about what a braced adult can shove with, N
  function pushStep(k, h, b, f, dt) {
    const p = h.rb.translation();
    const bp = b.rb.translation();
    let tx = bp.x - p.x, ty = (bp.y - p.y) * 0.5, tz = bp.z - p.z;  // mostly horizontal
    const tl = Math.hypot(tx, ty, tz) || 1;
    tx /= tl; ty /= tl; tz /= tl;
    const hv = h.vel;
    const into = hv.x * tx + hv.y * ty + hv.z * tz;
    if (into < 0.12) { h.pushOn = Math.max(0, h.pushOn - dt * 3); return; }
    // Girls are harder to accidentally push: a slow incidental contact
    // barely moves her; only a committed drive (into > 1.1) pushes full.
    const isGirl = f.student && f.student.sex === 'f';
    const girlScale = isGirl ? (into < 0.55 ? 0.18 : into < 1.1 ? 0.45 : 1) : 1;
    // Intimate-zone touch consent (college adults): chest/pelvis contact
    // checks relationship; close = allowed + body physics reacts,
    // not close = scream, run, trouble (once per contact).
    const zone = b.spec.id === 'chest' ? 'chest' : b.spec.id === 'pelvis' ? 'butt' : null;
    if (isGirl && zone && social && h.pushOn <= 0) {
      const r = social.consentTouch(f.student.id, zone);
      if (f.character && f.character.touchSecondary) f.character.touchSecondary(zone, Math.min(1.5, into));
      if (!r.allowed) {
        if (f.talk) f.talk.event('scream', {});
        f.fleeT = 4; f.aggro = null; lastEvent = 'SCREAM RUN ' + f.student.id;
        h.pushOn = 0.6; return;
      }
    } else if (!isGirl && zone && h.pushOn <= 0
        && f.character && f.character.touchSecondary) {
      // strong men: chest/butt shove rings the slight muscle spring
      // (no-op for nerds/regulars - they have no secondary verts)
      f.character.touchSecondary(zone, Math.min(1.5, into));
    }
    // force ramps with how fast you keep driving through him
    const F = Math.min(PUSH_N_MAX, 60 + 300 * into) * girlScale;
    const legPart = /^(thigh|shin|foot)/.test(b.spec.id);
    const imp = F * dt * (legPart ? 0.6 : 1);
    // mostly along your push, a little along the line to his centre: no sideways skate
    const hl = Math.hypot(hv.x, hv.z) || 1;
    const dx = (hv.x / hl) * 0.7 + tx * 0.3, dz = (hv.z / hl) * 0.7 + tz * 0.3;
    const dl = Math.hypot(dx, dz) || 1;
    const dir = { x: dx / dl, y: Math.max(-0.2, Math.min(0.2, hv.y / (Math.hypot(hv.x, hv.y, hv.z) || 1))), z: dz / dl };
    b.rb.applyImpulseAtPoint({ x: dir.x * imp, y: dir.y * imp, z: dir.z * imp }, { x: p.x, y: p.y, z: p.z }, true);
    if (h.pushOn <= 0) {
      // the first instant of a push: tell his body it is being shoved so he steps
      f.doll.react(b.spec.id, dir, Math.min(12, 4 + into * 6));
      playClip(into > 1.4 ? 'shove_hard' : 'shove', Math.min(1.1, 0.5 + into * 0.3), p);
      if (f.talk) f.talk.event('shove', { hard: into > 1.4 });
      lastEvent = 'PUSH ' + b.spec.id;
      lastEventT = performance.now();
    }
    h.pushOn = 0.25;
    // you feel him as a weight on your palm: the hand is slowed, not frozen
    const v = h.rb.linvel();
    h.rb.setLinvel({ x: v.x * 0.85, y: v.y, z: v.z * 0.85 }, true);
    haptic(k, Math.min(0.5, 0.12 + into * 0.15), 18);
  }

  function checkFistHits(dt) {
    stepHaptics(dt);
    for (const k of ['L', 'R']) {
      const h = hands[k];
      if (h.touch === undefined) { h.touch = 0; h.pushOn = 0; h.whooshCool = 0; h.whiffs = 0; }
      const p = h.rb.translation();
      // POLISH where the fist was last step, taken before any early exit below returns
      const wasP = h.rbHave ? { x: h.rbPrev.x, y: h.rbPrev.y, z: h.rbPrev.z } : null;
      h.rbPrev.set(p.x, p.y, p.z);
      h.rbHave = true;
      if (h.whooshCool > 0) h.whooshCool = Math.max(0, h.whooshCool - dt);
      const open = !h.closed;
      // DOPAMINE: the dwell clock runs whatever the cooldowns say
      const touching = open && h.ghost <= 0 && !holdingHand(k) ? nearestBody(p.x, p.y, p.z, FIST_R + 0.03) : null;
      if (touching) h.touch += dt; else { h.touch = 0; h.pushOn = 0; }
      if (touching && h.touch >= PUSH_DWELL && !touching.fighter.body.B.dead) {
        pushStep(k, h, touching.body, touching.fighter, dt);
        continue;
      }
      if (h.cool > 0) continue;
      if (h.ghost > 0) continue;
      if (!open && holdingHand(k)) continue;   // a hand holding cloth is not a fist
      let found = nearestBody(p.x, p.y, p.z, FIST_R);
      let at = null;
      // POLISH swept fist: a fast hand covers up to 12 cm in one fixed step, and a jaw is
      // about 12 cm wide. Testing only where the fist stopped is why a hard jab sometimes
      // went straight through him and did nothing (the top complaint about every physics
      // VR fighter). The path from last step to this one is now sampled at 3 cm; the first
      // sample that touches is the contact point, so the hit lands where it arrived.
      if (!found && wasP) {
        const len = Math.hypot(p.x - wasP.x, p.y - wasP.y, p.z - wasP.z);
        if (len > 0.03) {
          const n = Math.min(6, Math.ceil(len / 0.03));
          for (let i = 1; i < n && !found; i++) {
            const t = i / n;
            const qx = wasP.x + (p.x - wasP.x) * t, qy = wasP.y + (p.y - wasP.y) * t, qz = wasP.z + (p.z - wasP.z) * t;
            const q = nearestBody(qx, qy, qz, FIST_R);
            if (q) { found = q; at = { x: qx, y: qy, z: qz }; }
          }
        }
      }
      if (!found) {
        // POLISH whiff: air, but only for a real swing. A closed hand at 3 m/s or more
        // that touched nothing you can hear, once per 0.18 s. Below that speed the hand
        // is silent, so moving your hands around never makes a sound.
        // the sound follows the FIST's speed, not the smoothed hand: the fist is what moves
        const lv = h.rb.linvel();
        const spd = Math.hypot(lv.x, lv.y, lv.z);
        if (!open && spd >= 3.2 && h.whooshCool <= 0 && h.ghost <= 0 && h.cool <= 0) {
          audio.whoosh(Math.min(1, spd / 9));
          h.whooshCool = 0.18;
          h.whiffs++;
        }
        continue;
      }
      const b = found.body, f = found.fighter;
      // FIX launch: the impact speed used to be the speed the fist was DRIVEN at,
      // which is 42 x (how far your real hand is past the fist). Resting your hand on
      // his leg read as a 4+ m/s punch every 0.13 s and he flew. Now it is how fast your
      // real hand is closing on that body part, scaled to match the old feel of a swing.
      const bp = b.rb.translation();
      let tx = bp.x - p.x, ty = bp.y - p.y, tz = bp.z - p.z;
      const tl = Math.hypot(tx, ty, tz) || 1;
      tx /= tl; ty /= tl; tz /= tl;
      const hv = h.vel;
      const closing = Math.max(0, hv.x * tx + hv.y * ty + hv.z * tz);
      const speed = closing * 1.5;
      if (speed < 0.9) continue;
      // OWNER: a slow hand that only rests on him must not register a hit. The fist body
      // itself has to be moving as well as the real hand.
      const lv0 = h.rb.linvel();
      if (Math.hypot(lv0.x, lv0.y, lv0.z) < 1.2) continue;
      const hl = Math.hypot(hv.x, hv.y, hv.z) || 1;
      const dir = { x: hv.x / hl, y: hv.y / hl, z: hv.z / hl };
      const v = { x: dir.x * speed, y: dir.y * speed, z: dir.z * speed };
      const point = at || { x: p.x, y: p.y, z: p.z };
      const guarded = /^(uarm|farm|hand)/.test(b.spec.id);

      // DOPAMINE: an open hand that arrived slowly is a quick shove; one that came in
      // fast from away is a slap (falls through to the palm hit below)
      if (open && speed < SLAP_SPEED) {
        // FIX launch: was 10 + 5 x speed, so even a 0.9 m/s touch gave 14.5 N*s, about
        // 4 m/s on a 3.6 kg shin. Now it is the hand's momentum, legs a bit less.
        const legPart = /^(thigh|shin|foot)/.test(b.spec.id);
        const jp = Math.min(24, FIST_MASS * speed * 2.2) * (legPart ? 0.6 : 1);
        f.doll.hitAt(b.spec.id, dir, jp, point);
        f.doll.react(b.spec.id, dir, Math.min(18, jp * 0.5));
        h.cool = 0.16;
        h.hold = 0.05;
        audio.block(0.7);
        playClip(jp > 14 ? 'shove_hard' : 'shove', Math.min(1.1, 0.5 + jp / 22), point);
        if (f.talk) f.talk.event('shove', { hard: jp > 14 });
        haptic(k, 0.3, 25);
        lastEvent = 'SHOVE ' + b.spec.id;
        lastEventT = performance.now();
        drawHud(true);
        continue;
      }

      // DOPAMINE G10: your core twist and the follow-through go into the punch, so a blow
      // driven by the body and not pulled lands harder. Open hands are left as they were.
      const commit = punchCommit(h.hist);
      const twist = open ? 0 : coreTwist({ head, fist: point, dir, yawRate });
      let scale = open ? 1 : punchScale({ twist, commit }) * jumpPunch(jump.air, speed, jump.y);
      // POLISH combo: a punch that lands inside 0.7 s of your last one carries a little
      // more, up to 15%. RDR2 runs fistfights on a two-or-three-punch beat inside one
      // block commitment; this is that beat, as a bonus you can feel and not a stack.
      if (!open && comboT > 0) scale *= 1 + Math.min(0.15, comboN * 0.05);
      // a glove is bigger and softer: more momentum over a wider pad, less peak
      const j = Math.min(GLOVES ? 110 : 95,
        FIST_MASS * speed * (GLOVES ? 1.45 : open ? 1.45 : 1.7) * scale);
      // DOPAMINE G3: the jaw snap dips his knees by how rattled his brain already is
      const jj = f.doll.hitAt(b.spec.id, dir, j, point, { conc: f.body.B.conc });
      damage(f, b.spec.id, jj, point, GLOVES ? 'glove' : open ? 'palm' : 'knuckle', dir);
      if (!open) impactFeel(f, k, jj, dir, speed, guarded, twist, commit);
      if (!f.body.B.dead && f.doll.S.phase === 'stance' && f.body.B.pain > 0.55 && Math.random() < 0.4) f.doll.cover();
      h.cool = GLOVES ? 0.17 : open ? 0.2 : 0.13;
      h.hold = 0.07;
      if (GLOVES) {
        // the pad bounces off what it lands on
        h.rb.setLinvel({ x: -dir.x * speed * 0.4, y: -dir.y * speed * 0.4 + 0.45, z: -dir.z * speed * 0.4 }, true);
        audio[guarded ? 'gloveBlock' : 'glove'](Math.min(1.4, 0.6 + jj / 50));
        haptic(k, 0.9, 55);
        if (guarded) blocks++; else hits++;
        lastEvent = (guarded ? 'GLOVE BLOCK ' : 'GLOVE ') + b.spec.id + '  ' + Math.round(jj) + ' N\u00b7s';
        lastEventT = performance.now();
        drawHud(true);
        continue;
      }
      // POLISH rebound: before, the fist was only slowed, so it kept sliding through him.
      // Now it stops dead and kicks back off what it hit, scaled by the swing.
      const kick = Math.min(1.4, speed * 0.12);
      h.rb.setLinvel({ x: v.x * 0.1 - dir.x * kick, y: v.y * 0.1 - dir.y * kick + 0.12, z: v.z * 0.1 - dir.z * kick }, true);
      if (!open) { comboN = comboT > 0 ? comboN + 1 : 1; comboT = 0.7; }
      if (open) {
        audio.slap(Math.min(1.3, 0.6 + jj / 55));
        haptic(k, 0.5, 30);
        if (!guarded) slapped++;
        lastEvent = (guarded ? 'PARRY ' : 'SLAP ') + b.spec.id + '  ' + Math.round(jj) + ' N\u00b7s';
      } else {
        // POLISH zone: a jaw and a chest no longer play the same sound
        const zone = /^(chest|pelvis|thigh|shin)/.test(b.spec.id) ? 'body' : 'head';
        audio[guarded ? 'block' : 'hit'](Math.min(1.35, 0.5 + jj / 45), 0.95 + Math.random() * 0.1, zone);
        if (guarded) blocks++; else hits++;
        lastEvent = (guarded ? 'BLOCK ' : 'HIT ') + b.spec.id + '  ' + Math.round(jj) + ' N\u00b7s';
      }
      lastEventT = performance.now();
      drawHud(true);
    }
  }

  function haptic(key, strength, ms) {
    const src = sources[key];
    const gp = src && src.gamepad;
    try {
      const act = gp && gp.hapticActuators && gp.hapticActuators[0];
      if (act && act.pulse) act.pulse(strength, ms);
    } catch (e) { /* a controller without haptics */ }
  }

  // ---------------------------------------------------------------- he swings
  const _hp = new THREE.Vector3();

  // OWNER: an NPC punched sideways past his own shoulder at a player standing at his
  // side. He has to SQUARE UP first: the attack only fires inside a 55 degree cone in
  // front of his chest, and outside that he turns his stance toward you instead.
  const PUNCH_CONE = Math.cos(55 * Math.PI / 180);
  function facePlayer(f, dt) {
    if (f.doll.S.phase !== 'stance') return 0;
    const pel = f.doll.bodies.get('pelvis').rb.translation();
    const want = Math.atan2(-(head.x - pel.x), -(head.z - pel.z));
    let d = want - f.doll.pose.yaw;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    if (Math.abs(d) > 0.02) {
      const step = Math.max(-2.4 * dt, Math.min(2.4 * dt, d));
      f.doll.setPose(f.doll.pose.x, f.doll.pose.z, f.doll.pose.yaw + step, ARENA_Y, true);
      // the muscles alone turn him slowly, so the pelvis is steered round too, capped at
      // a walking turn rate so his feet keep up with it
      if (Math.abs(d) > 0.2) {
        const pv = f.doll.bodies.get('pelvis').rb.angvel();
        const wantW = Math.max(-2.2, Math.min(2.2, d * 4));
        f.doll.bodies.get('pelvis').rb.setAngvel({ x: pv.x, y: pv.y + (wantW - pv.y) * Math.min(1, dt * 6), z: pv.z }, true);
      }
    }
    return d;
  }

  function facingCone(f) {
    const c = f.doll.bodies.get('chest').rb.translation();
    const q = f.doll.bodies.get('chest').rb.rotation();
    const fw = rotV(q, { x: 0, y: 0, z: -1 });
    let dx = head.x - c.x, dz = head.z - c.z;
    const dl = Math.hypot(dx, dz) || 1;
    dx /= dl; dz /= dl;
    const fl = Math.hypot(fw.x, fw.z) || 1;
    return (fw.x / fl) * dx + (fw.z / fl) * dz;
  }

  function startOppPunch(f) {
    if (f.doll.state().phase !== 'stance') return false;
    // he must face you before he throws: outside the cone he only turns
    if (facingCone(f) < PUNCH_CONE) { facePlayer(f, 0.4); return false; }
    // POLISH reaction lock: a man who just took a hit finishes the hit before he starts
    // his own. Without this he snapped from a hit reaction straight into an attack, which
    // is the single thing that makes a physics fighter look wrong (the Haymaker dev names
    // exactly this). 60 ms is the tail of the reaction, not a stun.
    if (f.doll.S.lockT > 0) return false;
    const c = f.doll.bodies.get('chest').rb.translation();
    _hp.set(c.x, c.y, c.z);
    if (_hp.distanceTo(head) > 1.9) return false;
    // BOXING FORM (combat.js punchPlan): jab/cross/hook/uppercut with guard,
    // hip turn, shoulder rotation and retract - not one random straight.
    // BROKEN ARM: he tries it a couple of times (it flops, no power), then
    // realises and stops using that arm; both broken = no punches.
    const armBroken = (letter) => {
      const J = f.body.B.joints || {};
      return ['sh', 'el', 'wr'].some((j) => J[j + letter] && J[j + letter].state !== 'sprain');
    };
    f.brokenTries = f.brokenTries || { L: 0, R: 0 };
    let plan = punchPlan();
    let flop = false;
    const letterOf = (pl) => pl.side > 0 ? 'L' : 'R';
    if (armBroken(letterOf(plan))) {
      if (f.brokenTries[letterOf(plan)] >= 2) {
        const other = letterOf(plan) === 'L' ? 'R' : 'L';
        if (armBroken(other)) return false;
        plan = punchPlan(Math.random, other === 'L' ? (Math.random() < 0.6 ? 'jab' : 'hook')
          : (Math.random() < 0.6 ? 'cross' : 'uppercut'));
      } else {
        f.brokenTries[letterOf(plan)]++;
        flop = true;
      }
    }
    f.opp.punch = {
      plan, side: plan.side, type: plan.type, flop, t: 0, landed: false,
      wind: plan.wind, swing: plan.swing, retract: plan.retract,
      aim: plan.aim, arc: plan.arc
    };
    // he steps in with the punch. Without the step his arm cannot reach you, because
    // the arm is a real jointed arm now and no longer stretches to the target.
    const dx = head.x - c.x, dz = head.z - c.z;
    const dl = Math.hypot(dx, dz) || 1;
    const reach = Math.max(0, dl - 0.95);
    if (reach > 0.02) {
      // step in, but NPCs obey the same walls the player does (no passing through
      // yard blockers the player cannot pass)
      let nx = f.doll.pose.x + (dx / dl) * Math.min(0.45, reach);
      let nz = f.doll.pose.z + (dz / dl) * Math.min(0.45, reach);
      if (school && school.blocked(nx, nz, 0.18)) {
        if (!school.blocked(nx, f.doll.pose.z, 0.18)) nz = f.doll.pose.z;
        else if (!school.blocked(f.doll.pose.x, nz, 0.18)) nx = f.doll.pose.x;
        else { nx = f.doll.pose.x; nz = f.doll.pose.z; }
      }
      f.doll.setPose(nx, nz, f.doll.pose.yaw, ARENA_Y, true);
    }
    return true;
  }

  function updateOppPunch(f, dt) {
    const p = f.opp.punch;
    if (!p) {
      f.opp.next -= dt;
      facePlayer(f, dt);
      // BILLY TAKEDOWN TEST (mat only): telegraphed leg shoot. Stop it by
      // posting a hand on his head or grabbing arm/shirt; else he picks
      // you up and slams you (fade + haptics, horizon level, head rotation
      // NEVER overridden — translation only, predictable arc).
      if (f.student && f.student.id === 'billy' && f.aggro && onMat(head.x, head.z)) {
        f.shootT = (f.shootT ?? 3.5) - dt;
        const bp = f.doll.bodies.get('pelvis').rb.translation();
        const bd = Math.hypot(head.x - bp.x, head.z - bp.z);
        if (f.shootT <= 0.7 && f.shootT > 0) { // telegraph: crouch + drive in
          f.doll.ctl.sit = Math.max(f.doll.ctl.sit || 0, 0.55);
          if (bd > 0.85) {
            const nx = f.doll.pose.x + (head.x - bp.x) / (bd || 1) * dt * 2.6;
            const nz = f.doll.pose.z + (head.z - bp.z) / (bd || 1) * dt * 2.6;
            f.doll.setPose(nx, nz, f.doll.pose.yaw, ARENA_Y, true);
          }
        } else if (f.shootT <= 0) {
          f.shootT = 5 + Math.random() * 3; f.doll.ctl.sit = 0;
          const bh = f.doll.bodies.get('head').rb.translation();
          const postingHead = ['L', 'R'].some((k) => {
            const hp = hands[k].rb.translation();
            return Math.hypot(hp.x - bh.x, hp.y - bh.y, hp.z - bh.z) < 0.34;
          });
          const def = takedownDefense({ postingHead,
            grabPart: grip && grip.f === f ? grip.part : null });
          if (def.stopped) {
            f.sprawlEvent = true;   // Billy sprawl-recovery footwork off the stopped shot
            lastEvent = def.how === 'post-head' ? 'POSTED HIS HEAD - SHOT STOPPED' : 'GRABBED HIM - SHOT STOPPED';
            lastEventT = performance.now(); haptic('L', 0.6, 50); haptic('R', 0.6, 50);
            f.opp.next = Math.max(f.opp.next, 1.6);
          } else if (bd < 1.5) {
            lastEvent = 'BILLY TAKEDOWN - SLAMMED ON THE MAT';
            lastEventT = performance.now();
            comfortVig.fade = 0.85;               // fade impact, no camera shake
            haptic('L', 1, 140); haptic('R', 1, 140);
            if (audio.bodyMat) audio.bodyMat(1.2);
            playerHit(bp, 1.1);
            // predictable translation only: back + down arc, horizon level
            headForward(_mv);
            stepPlayer(-_mv.x * 0.55, -_mv.z * 0.55);
          }
        }
      }
      if (f.opp.next <= 0) {
        if (startOppPunch(f)) f.opp.next = 2.2 + Math.random() * 2.2;
        else f.opp.next = 0.8;
      }
      return;
    }
    p.t += dt;
    const plan = p.plan;
    const pose = punchPose(plan, p.t);
    p.phase = pose.phase;
    const ids = p.side > 0 ? ['uarmL', 'farmL', 'handL'] : ['uarmR', 'farmR', 'handR'];
    const hand = f.doll.bodies.get(p.side > 0 ? 'handL' : 'handR');
    const guardHandB = f.doll.bodies.get(p.side > 0 ? 'handR' : 'handL');
    if (!hand) { f.opp.punch = null; return; }
    for (const id of ids) {
      const b = f.doll.bodies.get(id);
      if (b) b.weaken = Math.min(b.weaken, p.flop ? 0.12 : 0.5);
    }
    // anchors: guard point at his cheek, target at your head (uppercut under chin)
    const chestB = f.doll.bodies.get('chest');
    const cp = chestB.rb.translation(), cq = chestB.rb.rotation();
    const fw = rotV(cq, { x: 0, y: 0, z: -1 });
    const lf = rotV(cq, { x: 1, y: 0, z: 0 });
    const headB = f.doll.bodies.get('head').rb.translation();
    const g = guardHand(p.side);
    const guardPt = {
      x: headB.x + lf.x * g.lat + fw.x * g.fwd,
      y: headB.y + g.up,
      z: headB.z + lf.z * g.lat + fw.z * g.fwd
    };
    if (!p.from) {
      const h0 = hand.rb.translation();
      p.from = { x: h0.x, y: h0.y, z: h0.z };
      p.to = { x: head.x + p.aim.x, y: head.y - 0.02 + p.aim.y, z: head.z + p.aim.z };
      const dx = p.to.x - p.from.x, dy = p.to.y - p.from.y, dz = p.to.z - p.from.z;
      const dl = Math.hypot(dx, dy, dz) || 1;
      p.dir3 = { x: dx / dl, y: dy / dl, z: dz / dl };
      p.across = { x: p.dir3.z, y: 0, z: -p.dir3.x };
      const al = Math.hypot(p.across.x, p.across.z) || 1;
      p.across.x /= al; p.across.z /= al;
      p.baseYaw = f.doll.pose.yaw;
    }
    // hip leads, shoulder follows: steer pelvis/chest yaw toward pose angles
    if (!p.flop) {
      const pel = f.doll.bodies.get('pelvis');
      for (const [b, yaw] of [[pel, pose.hipYaw], [chestB, pose.shoulderYaw]]) {
        const w = b.rb.angvel();
        const want = yaw * 6;                    // rad/s toward the turned pose
        b.rb.setAngvel({ x: w.x, y: w.y + (want - w.y) * Math.min(1, dt * 10), z: w.z }, true);
      }
    }
    // non-punching hand stays glued to the chin (guard discipline)
    if (guardHandB && !p.flop) {
      const gg = guardHand(-p.side);
      const gp = {
        x: headB.x + lf.x * gg.lat + fw.x * gg.fwd,
        y: headB.y + gg.up,
        z: headB.z + lf.z * gg.lat + fw.z * gg.fwd
      };
      const hp0 = guardHandB.rb.translation(), gv = guardHandB.rb.linvel();
      guardHandB.rb.setLinvel({
        x: gv.x + ((gp.x - hp0.x) * 9 - gv.x) * 0.4,
        y: gv.y + ((gp.y - hp0.y) * 9 - gv.y) * 0.4,
        z: gv.z + ((gp.z - hp0.z) * 9 - gv.z) * 0.4
      }, true);
    }
    // fist path: guard -> target by ext, hook arc sideways, uppercut lift,
    // broken arm flops: extension sags, speed and power die
    const ext = p.flop ? pose.ext * 0.45 : pose.ext;
    const sag = p.flop ? 0.22 * Math.max(0, pose.ext) : 0;
    const anchor = pose.phase === 'wind' || pose.phase === 'retract' ? guardPt : p.from;
    const at = {
      x: anchor.x + (p.to.x - anchor.x) * Math.max(0, ext) + p.across.x * pose.arcOff * p.side,
      y: anchor.y + (p.to.y - anchor.y) * Math.max(0, ext) + pose.lift - sag,
      z: anchor.z + (p.to.z - anchor.z) * Math.max(0, ext) + p.across.z * pose.arcOff * p.side
    };
    const hw = hand.rb.translation(), hv = hand.rb.linvel();
    const gain = p.flop ? 3.5 : 16;
    const maxV = p.flop ? 1.6 : 7.5 * plan.power;
    let vx = (at.x - hw.x) * gain, vy = (at.y - hw.y) * gain, vz = (at.z - hw.z) * gain;
    const vl = Math.hypot(vx, vy, vz);
    if (vl > maxV) { vx *= maxV / vl; vy *= maxV / vl; vz *= maxV / vl; }
    hand.rb.setLinvel({
      x: hv.x + (vx - hv.x) * 0.65,
      y: hv.y + (vy - hv.y) * 0.65 - (p.flop ? 1.8 * dt * 8 : 0),
      z: hv.z + (vz - hv.z) * 0.65
    }, true);
    if (pose.phase === 'swing' && !p.whooshed) { p.whooshed = true; audio.whoosh(0.85); }
    // hit/block check during swing extension only, once
    if (pose.phase === 'swing' && pose.ext > 0.55 && !p.landed) {
      const hp = hand.rb.translation();
      const d = Math.hypot(hp.x - head.x, hp.y - head.y, hp.z - head.z);
      if (d < HEAD_HIT) {
        p.landed = true;
        let blocked = false;
        const s0 = p.from;
        const lx = head.x - s0.x, ly = head.y - s0.y, lz = head.z - s0.z;
        const ll = lx * lx + ly * ly + lz * lz || 1;
        for (const k of ['L', 'R']) {
          const fp2 = hands[k].rb.translation();
          let t2 = ((fp2.x - s0.x) * lx + (fp2.y - s0.y) * ly + (fp2.z - s0.z) * lz) / ll;
          if (t2 < 0.12) continue;
          t2 = Math.min(0.97, t2);
          const cx = s0.x + lx * t2, cy = s0.y + ly * t2, cz = s0.z + lz * t2;
          if (Math.hypot(fp2.x - cx, fp2.y - cy, fp2.z - cz) < 0.32) blocked = true;
          if (Math.hypot(fp2.x - hp.x, fp2.y - hp.y, fp2.z - hp.z) < 0.2) blocked = true;
        }
        if (p.flop) {
          lastEvent = 'BROKEN ARM FLOPS';
          lastEventT = performance.now();
        } else if (blocked) {
          blocks++;
          audio[GLOVES ? 'gloveBlock' : 'block'](1.1);
          hand.rb.setLinvel({ x: -p.dir3.x * 2.3, y: 0.5, z: -p.dir3.z * 2.3 }, true);
          haptic('L', 0.55, 35); haptic('R', 0.55, 35);
          lastEvent = 'BLOCKED';
          lastEventT = performance.now();
        } else {
          taken++;
          playerHit(hp, plan.power);
          audio[GLOVES ? 'glove' : 'hit'](1.2 * plan.power);
          haptic('L', 1.0, 90); haptic('R', 1.0, 90);
          lastEvent = 'YOU GOT HIT (' + plan.type.toUpperCase() + ')';
          lastEventT = performance.now();
        }
        drawHud(true);
      }
    }
    if (pose.phase === 'done') {
      if (!p.landed && !p.flop) audio.whoosh(0.7);
      f.opp.punch = null;
    }
  }

  // ---------------------------------------------------------------- the ball
  const _ballOff = new THREE.Vector3();
  let ballHitCool = 0;      // so one bounce is not six samples
  function ballStep(dt) {
    if (!ball) return;

    // hold: the ball rides the palm with a critically-damped kinematic follow toward
    // the tracked hand target + palm offset (no raw teleport, no ball collider shock)
    if (ballHeld) {
      const h = hands[ballHeld], ht = handTrack(ballHeld);
      const palm = _ballOff.set(ballHeld === 'R' ? -1 : 1, 0, 0).applyQuaternion(h.grip)
        .multiplyScalar((ball.radius || 0.12) + FIST_R * 0.6);
      const tx = ht.x + palm.x, ty = ht.y + palm.y, tz = ht.z + palm.z;
      const bp0 = ball.rb.translation();
      const kf = 1 - Math.exp(-Math.max(0, dt) * 20);
      let nx = bp0.x + (tx - bp0.x) * kf, ny = bp0.y + (ty - bp0.y) * kf, nz = bp0.z + (tz - bp0.z) * kf;
      const dx = nx - bp0.x, dy = ny - bp0.y, dz = nz - bp0.z, dl = Math.hypot(dx, dy, dz);
      const maxD = 6 * Math.max(dt, 1 / 240);
      if (dl > maxD && dl > 1e-6) { const s = maxD / dl; nx = bp0.x + dx * s; ny = bp0.y + dy * s; nz = bp0.z + dz * s; }
      ball.rb.setNextKinematicTranslation({ x: nx, y: ny, z: nz });
      if (h.quat) ball.rb.setNextKinematicRotation(h.quat);
    }

    const p = ball.rb.translation();
    const v = ball.rb.linvel();
    const sp = Math.hypot(v.x, v.y, v.z);

    // is a fast ball coming at one of them? then he braces, hands up
    if (!ballHeld && sp > 4.5) {
      for (const f of fighters) {
        if (f.braceCool > 0) continue;
        const c = f.doll.bodies.get('chest').rb.translation();
        const dx = c.x - p.x, dy = c.y - p.y, dz = c.z - p.z;
        const d = Math.hypot(dx, dy, dz) || 1;
        const dot = (v.x * dx + v.y * dy + v.z * dz) / (sp * d);
        if (d < 2.6 && dot > 0.78 && f.doll.state().phase === 'stance') {
          f.doll.brace({ x: v.x / sp, y: 0, z: v.z / sp });
          f.braceCool = 0.9;
          lastEvent = 'HE BRACES';
          lastEventT = performance.now();
        }
      }
    }

    // ball against a body: momentum goes into him, he reacts to the region
    if (!ballHeld && sp > 2.5) {
      for (const f of fighters) {
        if (f.ballCool > 0) continue;
        const found = nearestBody(p.x, p.y, p.z, ball.radius);
        if (!found || found.fighter !== f) continue;
        const dir = { x: v.x / sp, y: v.y / sp, z: v.z / sp };
        const j = Math.min(26, ball.mass * sp * 1.6);
        const jj = f.doll.hitAt(found.body.spec.id, dir, j, { x: p.x, y: p.y, z: p.z },
          { conc: f.body.B.conc });
        damage(f, found.body.spec.id, jj * 1.35, { x: p.x, y: p.y, z: p.z }, 'ball', dir);
        audio.hit(0.6 + jj / 30);
        f.ballCool = 0.45;
        lastEvent = 'BALL \u2192 ' + found.body.spec.id;
        lastEventT = performance.now();
      }
    }

    // basket: the ball falls through the rim ring
    if (yard && yard.hoop) {
      const h = yard.hoop;
      const dxz = Math.hypot(p.x - h.x, p.z - h.z);
      if (prevBallY > h.rimY && p.y <= h.rimY && v.y < 0 && dxz < h.rimR - 0.01) {
        baskets++;
        audio.basket(1);
        playClip('net', 1, p);
        lastEvent = 'BASKET';
        lastEventT = performance.now();
      }
    }
    // the ball on the ground: a real bounce, and the rim ring on a near miss
    if (!ballHeld && ballHitCool <= 0) {
      const floorY = ARENA_Y + ball.radius;
      if (p.y < floorY + 0.07 && v.y > 0.5 && sp > 0.9) {
        playClip('bounce', Math.min(1.1, 0.3 + sp / 9), p);
        ballHitCool = 0.1;
      } else if (yard && yard.hoop) {
        const h = yard.hoop;
        if (sp > 1.6 && Math.abs(p.y - h.rimY) < 0.11 &&
          Math.hypot(p.x - h.x, p.z - h.z) < h.rimR + 0.10) {
          playClip('rim', Math.min(1, 0.4 + sp / 10), p);
          ballHitCool = 0.2;
        }
      }
    } else if (ballHitCool > 0) ballHitCool -= dt;
    prevBallY = p.y;

    // a ball that stops far away comes back to your feet
    if (!ballHeld && sp < 0.4) {
      ballIdle += dt;
      if (ballIdle > 4 && Math.hypot(p.x - head.x, p.z - head.z) > 3.5) {
        ball.place(head.x + fwd.x * 0.8, ball.radius + 0.02, head.z + fwd.z * 0.8);
        ballIdle = 0;
      }
    } else {
      ballIdle = 0;
    }
  }

  // HANDOFF D: nearest thing a grab latch can still reach (used only to cancel retries early).
  function nearGrabCandidate(k, r = 0.9) {
    const t = handTrack(k);
    let best = null, bestD = 1e9;
    for (const f of fighters) for (const b of f.doll.list) {
      const p = b.rb.translation();
      const d = Math.hypot(t.x - p.x, t.y - p.y, t.z - p.z);
      if (d < bestD) { bestD = d; best = { x: p.x, y: p.y, z: p.z }; }
    }
    for (const p of throwProps) if (!p.held) {
      const d = Math.hypot(t.x - p.x, t.y - p.y, t.z - p.z);
      if (d < bestD) { bestD = d; best = { x: p.x, y: p.y, z: p.z }; }
    }
    for (const f of fighters) if (f.backpack) {
      const bp = f.backpack;
      if (!backpackPickup(bp.state)) continue;
      const d = Math.hypot(t.x - bp.x, t.y - bp.y, t.z - bp.z);
      if (d < bestD) { bestD = d; best = { x: bp.x, y: bp.y, z: bp.z }; }
    }
    if (ball && !ballHeld) {
      const b = ball.rb.translation();
      const d = Math.hypot(t.x - b.x, t.y - b.y, t.z - b.z);
      if (d < bestD) { bestD = d; best = { x: b.x, y: b.y, z: b.z }; }
    }
    return best && bestD < r ? best : null;
  }

  // HANDOFF H: body part candidate using the same shapes as grabBody (raw gap only).
  function grabBodyBest(k) {
    const h = handTrack(k);
    if (grip && grip.hand !== k) {
      if (grip.second || !grip.f || grip.f.body.B.dead) return null;
      const f2 = grip.f;
      let best = null;
      for (const id of GRAB_IDS) {
        const s = partShapeGap(f2, id, h);
        if (!s) continue;
        const lim = Math.max(s.maxGap, 0.22);
        if (s.gap > lim) continue;
        if (grip.part === 'chest' && id === 'chest') {
          const loc2 = grabLocal(f2, id, h);
          if (!twoHandsHold(shirtGrabSpot(grip.local), shirtGrabSpot(loc2))) continue;
        }
        if (!best || s.gap < best.gap) best = { f: f2, id, gap: s.gap, second: true };
      }
      return best;
    }
    if (grip) return null;
    let best = null;
    for (const f of fighters) {
      if (f.body.B.dead) continue;
      for (const id of GRAB_IDS) {
        const s = partShapeGap(f, id, h);
        if (!s || s.gap > s.maxGap) continue;
        if (!best || s.gap < best.gap) best = { f, id, gap: s.gap };
      }
    }
    return best;
  }
  let lastGrabCandidate = null;

  function tryGrab(k) {
    if (grip && grip.hand === k) return false;
    const h = handTrack(k);
    const body = grabBodyBest(k);
    let best = null;
    if (body) best = { type: 'body', data: body, gap: body.gap, score: body.gap - 0.03 };
    // basketball: surface gap <= 0.10 m; allowed even when the other hand holds a body
    if (ball && !ballHeld) {
      const b = ball.rb.translation();
      const gap = Math.hypot(h.x - b.x, h.y - b.y, h.z - b.z) - (ball.radius || 0.121);
      if (gap <= 0.10 && (!best || gap < best.score)) best = { type: 'ball', gap, score: gap };
    }
    const pr = tryGrabProp(k, body ? body.gap : null);
    if (pr && (!best || pr.score < best.score)) best = pr;
    if (!best) return false;
    lastGrabCandidate = { type: best.type, gap: +best.gap.toFixed(3), part: best.data ? best.data.id : null };
    if (best.type === 'body') return grabBody(k);
    if (best.type === 'ball') return grabBall(k);
    if (best.type === 'prop') return grabThrowProp(k, best.p);
    if (best.type === 'bag') return grabBag(k, best.f, best.act);
    return false;
  }

  function grabBall(k) {
    ballHeld = k;
    ball.setHeld(true);
    shots++;
    lastEvent = 'BALL IN HAND';
    lastEventT = performance.now();
    return true;
  }

  // let go of a man while your hand is moving: he goes where you slung him
  function slingGrip(k) {
    if (!grip) return false;
    // DOPAMINE G9: each hand lets go on its own. The second hand going first leaves the
    // first still holding him; the first going first hands the hold to the second.
    if (grip.second && grip.second.hand === k) {
      grip.second = null;
      hands[k].load = 0;
      lastEvent = 'ONE HAND LET GO';
      lastEventT = performance.now();
      return true;
    }
    if (grip.hand !== k) return false;
    if (grip.second) {
      const g2 = grip.second, old = grip;
      grip = { f: old.f, hand: g2.hand, part: g2.part, label: g2.label, t: old.t, local: g2.local,
        start: g2.start, y0: g2.y0, prevY: g2.prevY, slamY: g2.slamY, armed: old.armed,
        second: null };
      hands[k].load = 0;
      lastEvent = 'ONE HAND HOLDS';
      lastEventT = performance.now();
      return true;
    }
    const f = grip.f, part = grip.part, local = grip.local;
    const gp = gripPointOf(grip);
    grip = null;
    // HANDOFF G: release velocity comes from the tracked-hand window only (no lagging
    // fist, no 1-frame spikes). Point impulses at the real grip point conserve the
    // body's existing momentum and produce natural translation + rotation; no capSpin.
    const tv = trackedHandVel(k, 0.09);
    const sp = Math.hypot(tv.x, tv.y, tv.z);
    const b = f.doll.bodies.get(part);
    const pel = f.doll.bodies.get('pelvis');
    if (!b) return false;
    const kk = Math.min(1.4, sp / 5);
    if (sp > 0.35) {
      const nx = tv.x / sp, nz = tv.z / sp;
      const give = f.doll.S.lifted ? 0.85 : 0.72;
      releaseMomentum(f, [{ part, point: gp || b.rb.translation(), k }], (key) => trackedHandVel(key, 0.09), give);
      b.weaken = Math.min(b.weaken, 0.25);
      if (pel) pel.weaken = Math.min(pel.weaken, 0.6);
      f.doll.react(part, { x: nx, y: 0, z: nz }, 8 + 10 * kk);
    }
    lastEvent = sp > 2.2 ? 'SLING ' + Math.round(sp) + ' m/s' : 'LET GO';
    lastEventT = performance.now();
    haptic(k, 0.35, 30);
    return true;
  }

  function releaseBall(k) {
    if (releaseProp(k)) return true;
    const slung = slingGrip(k);
    if (!ball || ballHeld !== k) return slung;
    // HANDOFF H: tracked-hand window velocity + hand angular term at the palm; no
    // arbitrary upward pop, no x1.05 fudge. Out of held mode first.
    const tv = trackedHandVel(k, 0.09);
    const wv = trackedHandAngVel(k, 0.09);
    const r = _ballOff.set(k === 'R' ? -1 : 1, 0, 0).applyQuaternion(hands[k].grip)
      .multiplyScalar((ball.radius || 0.12) + FIST_R * 0.6);
    const v = { x: tv.x + (wv.y * r.z - wv.z * r.y),
      y: tv.y + (wv.z * r.x - wv.x * r.z),
      z: tv.z + (wv.x * r.y - wv.y * r.x) };
    const m = Math.hypot(v.x, v.y, v.z);
    ballHeld = null;
    ball.setHeld(false);
    ball.throwWith(v, { x: wv.x, y: wv.y, z: wv.z });
    lastEvent = m > 1.2 ? 'THROW ' + Math.round(m) + ' m/s' : 'DROP BALL';
    lastEventT = performance.now();
    return true;
  }

  // ---------------------------------------------------------------- floor thuds
  // FIX slam weight: whatever hits the floor first takes the impact. Before, only the
  // head could be hurt by the floor, so a man slammed hips first took no damage and the
  // slam felt like nothing. Now every body is checked and the hardest contact is the one
  // that counts, scaled by that body's mass and speed.
  const FLOOR_IDS = ['head', 'chest', 'pelvis', 'thighL', 'thighR', 'shinL', 'shinR',
    'footL', 'footR', 'uarmL', 'uarmR', 'farmL', 'farmR', 'handL', 'handR'];
  // DOPAMINE G6: a head into anything that is not the floor. The floor pass sends its own
  // impacts, so this one ignores the deck, and a head a fist just hit is already in
  // damage(). Everything else is a real speed drop with the head touching fixed scenery:
  // a post, a rope, a wall, a backboard, a bench.
  const HEAD_R = 0.13;
  function surfaceTouchingHead(hb) {
    const col = hb.rb.collider(0);
    if (!col) return null;
    let found = null;
    try {
      world.contactPairsWith(col, (other) => {
        if (found || !other) return;
        const s = staticSurfaces.get(other.handle);
        if (s) found = s;
      });
    } catch (e) { /* no contact API: no wall damage */ }
    return found;
  }

  function checkHeadImpacts(f) {
    f.headCool = Math.max(0, (f.headCool || 0) - FIXED);
    const hb = f.doll.bodies.get('head');
    if (!hb) return;
    const p = hb.rb.translation();
    const v = hb.rb.linvel();
    const sp = Math.hypot(v.x, v.y, v.z);
    const prev = f.headSpd;
    f.headSpd = sp;
    if (prev === undefined || f.headCool > 0) return;
    const scenery = surfaceTouchingHead(hb);
    if (!scenery) return;
    const nearFloor = p.y < ARENA_Y + HEAD_R + 0.2;
    const fistHit = performance.now() - (f.lastFistHit || -1e9) < 180;
    const hit = headOnScenery({ collider: scenery, prevSpeed: prev, speed: sp, nearFloor, fistHit });
    if (!hit) return;
    f.headCool = 0.3;
    damage(f, 'head', hit.j, { x: p.x, y: p.y, z: p.z }, hit.surf, null);
    playClip('concrete', Math.min(1.2, 0.5 + hit.drop / 6), { x: p.x, y: p.y, z: p.z });
    audio.floor(Math.min(1.1, 0.5 + hit.drop / 8));
    lastEvent = 'HEAD ON ' + hit.surf.toUpperCase();
    lastEventT = performance.now();
  }

  function checkFloor(f, dt) {
    f.floorCool -= dt;
    let hit = null, hitV = 0;
    for (const id of FLOOR_IDS) {
      const b = f.doll.bodies.get(id);
      if (!b) continue;
      const y = b.rb.translation().y;
      const vy = (y - (f.prevY[id] === undefined ? y : f.prevY[id])) / FIXED;
      f.prevY[id] = y;
      const near = ARENA_Y + (b.spec.r || 0.1) + 0.08;
      if (y < near && vy < -1.6 && -vy > hitV) { hitV = -vy; hit = { id, b }; }
    }
    if (!hit || f.floorCool > 0) return;
    const fPos0 = hit.b.rb.translation();
    const surf = onMat(fPos0.x, fPos0.z) ? 'mat' : surfaceAt(school ? school.zoneAt(fPos0.x, fPos0.z) : 'courtyard');
    const impact = surfaceImpact(surf, hitV);
    { const fs = fallSound(surf, hitV, 0.4);
      if (fs.play && surf !== 'grass') playClip(fs.clip === 'slide-indoor' ? 'shove' : 'slam_free', fs.volume, null, { rate: fs.rate }); }
    if (surf === 'mat') { if (audio.bodyMat) audio.bodyMat(Math.min(1.2, 0.35 + hitV / 6)); }
    else if (surf === 'grass') { if (audio.bodyGrass) audio.bodyGrass(Math.min(1.2, 0.4 + hitV / 6)); }
    else if (hitV > 4.2) audio.slam(Math.min(1.4, hitV / 4));
    else audio.floor(Math.min(1.2, 0.45 + hitV / 3));
    // concrete keeps him down much longer than grass
    if (impact.downBonus > 0 && hitV > 2.4) {
      f.body.B.downT = Math.max(f.body.B.downT || 0, impact.downBonus);
      f.doll.S.downT = Math.max(f.doll.S.downT || 0, impact.downBonus * 0.7);
    }
    f.floorCool = 0.4;
    const p = hit.b.rb.translation();
    // the recorded floor sound. Slammed while you still have hold of him is a different
    // sound from going down on his own, and the head and the body are different again.
    const held = !!(grip && grip.f === f);
    if (surf !== 'mat' && hitV > 4.2) playClip(held ? 'slam_grip' : 'slam_free', Math.min(1.3, hitV / 5), p);
    else if (surf !== 'mat' && hitV > 2.4) playClip(hit.id === 'head' ? 'ground_head' : 'ground_body',
      Math.min(1.1, 0.5 + hitV / 6), p);
    if (hit.id === 'head') {
      if (hitV > 2.2) damage(f, 'head', 5 * hitV * 0.9 * impact.damageScale, { x: p.x, y: p.y, z: p.z }, surf, null);
      return;
    }
    // the trunk takes the weight of the fall; a limb only adds sound
    if (hit.id === 'chest' || hit.id === 'pelvis') {
      const j = Math.min(70, hitV * (hit.b.spec.mass || 10) * 0.5);
      if (j * impact.damageScale > 6) damage(f, hit.id, j * impact.damageScale, { x: p.x, y: p.y, z: p.z }, surf, null);
    }
  }

  // ---------------------------------------------------------------- move him around
  function focusFighter() {
    let best = fighters[0], bestD = 1e9;
    for (const f of fighters) {
      const c = f.doll.bodies.get('pelvis').rb.translation();
      const d = Math.hypot(c.x - head.x, c.z - head.z);
      if (d < bestD) { bestD = d; best = f; }
    }
    return best;
  }

  function turnFighter(f, angle) {
    const c = Math.cos(angle), s = Math.sin(angle);
    const rq = new THREE.Quaternion().setFromAxisAngle(_up, angle);
    for (const b of f.doll.list) {
      const p = b.rb.translation();
      const q = b.rb.rotation();
      const dx = p.x - head.x, dz = p.z - head.z;
      const nq = new THREE.Quaternion(q.x, q.y, q.z, q.w).premultiply(rq);
      b.rb.setTranslation({ x: head.x + dx * c + dz * s, y: p.y, z: head.z - dx * s + dz * c }, true);
      b.rb.setRotation({ x: nq.x, y: nq.y, z: nq.z, w: nq.w }, true);
      b.rb.setLinvel({ x: 0, y: 0, z: 0 }, true);
      b.rb.setAngvel({ x: 0, y: 0, z: 0 }, true);
    }
    const px = f.doll.pose.x, pz = f.doll.pose.z;
    const dx = px - head.x, dz = pz - head.z;
    f.doll.setPose(head.x + dx * c + dz * s, head.z - dx * s + dz * c, f.doll.pose.yaw + angle, ARENA_Y);
  }

  function slideFighter(f, delta) {
    const pel = f.doll.bodies.get('pelvis').rb.translation();
    let dx = head.x - pel.x, dz = head.z - pel.z;
    const l = Math.hypot(dx, dz) || 1;
    dx /= l; dz /= l;
    const want = Math.max(0.8, Math.min(2.2, l + delta));
    const step = want - l;
    if (Math.abs(step) < 1e-4) return;
    for (const b of f.doll.list) {
      const p = b.rb.translation();
      b.rb.setTranslation({ x: p.x + dx * step, y: p.y, z: p.z + dz * step }, true);
      b.rb.setLinvel({ x: 0, y: 0, z: 0 }, true);
      b.rb.setAngvel({ x: 0, y: 0, z: 0 }, true);
    }
    f.doll.setPose(f.doll.pose.x + dx * step, f.doll.pose.z + dz * step, f.doll.pose.yaw, ARENA_Y);
  }

  // ---------------------------------------------------------------- input from XR
  const _v3 = new THREE.Vector3();
  const stick = { R: { x: 0, y: 0 }, L: { x: 0, y: 0 } };
  // FIX reset: one 'previous' flag was shared by both controllers, so holding a reset
  // button fired it every frame and the left/right states overwrote each other.
  const btnPrev = { reset: { L: false, R: false }, glove: { L: false, R: false }, grab: { L: false, R: false }, menu: { L: false, R: false } };
  const grabLatch = { L: null, R: null };   // HANDOFF D: grab press latch/retry (0.08 s retries, 0.40 s total)
  let menuNavT = 0;   // menu stick repeat delay
  // FIX hand pose: WebXR grip space is NOT 'fingers -Z, back of hand +Y'. Per the spec,
  // -Z runs along the controller handle toward your thumb, +Y points back up your arm,
  // and +X is the back of the right hand (-X the back of the left). The hand model is
  // built fingers -Z, palm -Y, so it needs this fixed turn on top of the grip pose.
  const GRIP_FIX = {
    R: new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(
      new THREE.Vector3(0, 0, 1), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0))),
    L: new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(
      new THREE.Vector3(0, 0, -1), new THREE.Vector3(-1, 0, 0), new THREE.Vector3(0, 1, 0)))
  };
  const STICK_DEAD = 0.18;

  function readXR(frame, dt) {
    const vp = frame.getViewerPose(refSpace);
    if (vp) {
      const t = vp.transform;
      head.set(t.position.x, t.position.y, t.position.z);
      headQ.set(t.orientation.x, t.orientation.y, t.orientation.z, t.orientation.w);
      headForward(fwd);
      calibStep(dt || FIXED);
      if (needPlace && !calib.on) placeFighters();
    }
    if (!xrSession) { stick.L.x = stick.L.y = stick.R.x = stick.R.y = 0; return; }
    // JOYSTICK-STUCK FIX: sticks are rebuilt from scratch every frame. A
    // source that vanished / lost its gamepad (tracking loss, hand switch)
    // used to leave its last deflection latched forever.
    stick.L.x = stick.L.y = stick.R.x = stick.R.y = 0;
    for (const src of xrSession.inputSources) {
      // FIX: a source with handedness 'none' (or a hand-tracking glitch) used to be
      // taken as the right hand and could fight the real right controller
      if (src.handedness !== 'left' && src.handedness !== 'right') continue;
      const key = src.handedness === 'left' ? 'L' : 'R';
      sources[key] = src;
      if (src.gripSpace) {
        const pose = frame.getPose(src.gripSpace, refSpace);
        if (pose) {
          const p = pose.transform.position;
          _v3.set(p.x, p.y, p.z);
          hands[key].target.copy(_v3);
          trackPose(hands[key], _v3, dt);
          const o = pose.transform.orientation;
          hands[key].grip.set(o.x, o.y, o.z, o.w);
          hands[key].quat.copy(hands[key].grip).multiply(GRIP_FIX[key]);
        }
      }
      const gp = src.gamepad;
      if (!gp) {
        // hand tracking or a pad the browser did not expose: the squeeze events still count
        if (!fistTest[key]) setClose(key, 0, squeezeLatch[key] ? 1 : 0);
        continue;
      }
      const ax = gp.axes || [];
      const stickX = ax[2] || 0, stickY = ax[3] || 0;
      // FIX: the stick was ignored until pushed 60% of the way and then jumped to that
      // speed. Now a normal radial dead zone, rescaled so movement starts smoothly.
      const sm = Math.hypot(stickX, stickY);
      if (sm > STICK_DEAD) {
        const k = Math.min(1, (sm - STICK_DEAD) / (1 - STICK_DEAD)) / sm;
        stick[key].x = stickX * k; stick[key].y = stickY * k;
      } else { stick[key].x = 0; stick[key].y = 0; }
      const pressed = (i) => !!(gp.buttons && gp.buttons[i] && gp.buttons[i].pressed);
      // an analog button: its value, or 1/0 when the browser only reports pressed
      const bval = (i) => {
        const b = gp.buttons && gp.buttons[i];
        if (!b) return 0;
        if (typeof b.value === 'number' && b.value > 0) return Math.min(1, b.value);
        return b.pressed ? 1 : 0;
      };

      // OWNER: hold EITHER the trigger (button 0) or the grip (button 1) -> fist. Both are
      // read every frame. The squeeze latch is only used when the pad has no grip button,
      // so a stale event can never lock the hand shut.
      if (!fistTest[key]) {
        const hasGripButton = gp.buttons && gp.buttons[1] !== undefined;
        const gripV = hasGripButton ? bval(1) : (squeezeLatch[key] ? 1 : 0);
        setClose(key, bval(0), gripV);
      }
      // OWNER: grabbing was on the index trigger, which is uncomfortable and wrong.
      // The GRIP (hand trigger, button 1) now does every grab: a man, his clothes or his
      // hair, and the ball. Letting the grip go lets him go or throws the ball. The index
      // trigger only makes a fist, so a punch never grabs by accident.
      const grabOn = hands[key].gripAmt >= CLOSE_ON ||
        (!(gp.buttons && gp.buttons[1] !== undefined) && squeezeLatch[key]);
      if (grabOn && !btnPrev.grab[key]) {
        grabLatch[key] = { t: 0, nextTry: 0 };
        if (tryGrab(key)) grabLatch[key] = null;   // immediate try on press
      } else if (grabOn && grabLatch[key] && !holdingHand(key)) {
        // HANDOFF D: retry every 0.08 s up to 0.40 s while the press is held. Cancel
        // early if the hand is moving fast away or nothing is within 0.9 m.
        const L = grabLatch[key], dtl = dt || 1 / 72;
        L.t += dtl;
        if (L.t > 0.40) grabLatch[key] = null;
        else if (L.t >= L.nextTry) {
          L.nextTry += 0.08;
          const near = nearGrabCandidate(key, 0.9);
          const tr = handTrack(key);
          const tv = trackedHandVel(key, 0.08);
          const sp = Math.hypot(tv.x, tv.y, tv.z);
          let away = false;
          if (near && sp > 4) {
            const dx = near.x - tr.x, dy = near.y - tr.y, dz = near.z - tr.z;
            const dl = Math.hypot(dx, dy, dz) || 1;
            if ((tv.x * dx + tv.y * dy + tv.z * dz) / dl < 0) away = true;
          }
          if (!near || away) grabLatch[key] = null;
          else if (tryGrab(key)) grabLatch[key] = null;
        }
      }
      if (!grabOn && btnPrev.grab[key]) { releaseBall(key); grabLatch[key] = null; }
      if (holdingHand(key)) grabLatch[key] = null;
      btnPrev.grab[key] = grabOn;

      // OWNER: hide the debug stats during play. The menu button (button 6 where the pad
      // reports it) shows and hides them, and a reset shows them for 4 s.
      const menu = pressed(6);
      if (menu && !btnPrev.menu[key]) {
        if (!reportMenu.isOpen) { reportMenu.show(); hudOn = true; }
        else if (reportMenu.page !== reportMenu.pages[reportMenu.pages.length - 1])
          reportMenu.cyclePage();
        else { reportMenu.hide(); hudOn = false; }
        hudShowT = 0;
        lastEvent = reportMenu.isOpen
          ? reportMenu.page.toUpperCase() : 'MENU OFF';
        lastEventT = performance.now();
        drawHud(true);
      }
      btnPrev.menu[key] = menu;
      if (reportMenu.isOpen && key === 'R') {
        menuNavT -= dt || 0;
        const sx = stick.R.x, sy = stick.R.y;
        if (menuNavT <= 0 && (Math.abs(sx) > 0.6 || Math.abs(sy) > 0.6)) {
          if (Math.abs(sy) >= Math.abs(sx)) reportMenu.move(sy > 0 ? 1 : -1);
          else { reportMenu.adjustSelected(sx > 0 ? 1 : -1); applyCalib(); }
          menuNavT = 0.22;
          headForward(fwd); placeHud(head, fwd);
          drawHud(true);
        }
      }

      // FIX reset: A/B (right) or X/Y (left) only. The thumbstick click (3) also reset,
      // so clicking the stick while walking reset the round by accident.
      const reset = pressed(4) || pressed(5);
      if (reset && !btnPrev.reset[key]) fullReset();
      btnPrev.reset[key] = reset;
      // thumbstick click: gloves on / off in the ring
      const gl = pressed(3);
      if (gl && !btnPrev.glove[key] && ARENA === 'school' && !jump.air && !reportMenu.isOpen) {
        jump.air = true; jump.vy = JUMP_V; jump.y = 0; // realistic standing jump
        lastEvent = 'JUMP'; lastEventT = performance.now();
      }
      if (gl && !btnPrev.glove[key] && GLOVES && arms) {
        glovesOn = !glovesOn;
        arms.setGloves(glovesOn);
        lastEvent = glovesOn ? 'GLOVES ON' : 'GLOVES OFF';
        lastEventT = performance.now();
      }
      btnPrev.glove[key] = gl;
    }
  }

  // FIX reset: a real reset. Before, it only re-placed the fighters (and anyone more
  // than 6 m from the world centre was then thrown back to it by doll.js). Now: you go
  // back to where you started, grips and the ball are dropped, the fighters stand up
  // fresh in front of you on the next frame.
  let glovesOn = GLOVES;
  function fullReset() {
    if (grip) grip = null;
    if (ball && ballHeld) { ball.setHeld(false); ballHeld = null; }
    escort = null;                                   // C4a: no collar drag survives a reset
    for (const f of fighters) {                      // C4a: no catcher stays mid-grab
      if (f.pursuit && f.pursuit.reset) f.pursuit.reset();
    }
    _offM.identity(); startCalib();
    cancelJump();                                    // no leftover fall offset
    hitFx.clear(); _popPrev.set(0, 0, 0);            // no leftover head-pop offset
    pushOffset();
    for (const k of ['L', 'R']) { hands[k].ghost = 0; setFistSolid(hands[k], true); }
    if (xrSession) needPlace = true;     // placed after the next head pose is read
    else placeFighters();
    // OWNER: show the stats for a few seconds on a reset, then hide them again
    hudShowT = 4;
    lastEvent = 'RESET';
    lastEventT = performance.now();
  }

  // ---------------------------------------------------------------- you walk
  // The sticks are yours. Before, the left stick dragged the man in front of you and
  // the right stick turned him, which is why you could not walk. The world now holds
  // still and you move through it: the player is carried by an offset reference
  // space, so the headset keeps its true room pose and head look is untouched.
  const WALK_SPEED = 1.9;              // metres per second, a walking pace
  const walk = { speed: 0, phase: 0, vx: 0, vz: 0 };  // vx/vz: real locomotion dir for the leg rig
  let baseSpace = null;
  const _offM = new THREE.Matrix4();
  const _mat = new THREE.Matrix4();
  const _mv = new THREE.Vector3(0, 0, -1);
  const roomR = ARENA === 'ring' ? 2.1 : 8.5;

  // FIX walking / turning: _offM is kept as "where your play space sits in the world"
  // and every move/turn is premultiplied onto it in world space. WebXR's
  // getOffsetReferenceSpace wants the opposite transform (the new origin expressed in
  // the old space), and poses come back multiplied by its INVERSE. Passing _offM
  // straight in made the left stick walk you backwards, made it flip depending on
  // which way you faced after turning, and made the right stick orbit you around a
  // far-away point instead of turning on the spot. Pass the inverse.
  const _offInv = new THREE.Matrix4();
  // FIX player height: in the ring the canvas (the fighters' floor) sits ARENA_Y above
  // the room floor, but the play space was left on the room floor, so you stood with
  // your eyes ~1.2 m above the canvas, "barely off the floor" next to the fighters. And
  // if the headset falls back to a 'local' space (no floor) or its floor is set wrong,
  // your head reads near 0. Now the play space is lifted onto the fighters' floor, and
  // if your standing head height reads under 1.15 m it is raised to 1.62 m. It is
  // measured for 0.4 s after entering VR and again on every reset (A/B/X/Y), so
  // standing up straight and pressing reset recalibrates.
  let liftY = 0;
  const calib = { on: true, t: 0, maxY: -1 };
  function startCalib() { liftY = 0; calib.on = true; calib.t = 0; calib.maxY = -1; }
  function setLift(v) {
    _mat.makeTranslation(0, v - liftY, 0);
    _offM.premultiply(_mat);
    liftY = v;
    pushOffset();
  }
  function calibStep(dt) {
    if (!calib.on || !xrSession) return;
    // the jump moves the play space up; never count its lift as the player's height
    const standY = head.y - liftY - (jump.air ? jump.y : 0);
    calib.maxY = Math.max(calib.maxY, standY);
    calib.t += dt;
    if (calib.t < 0.4) return;
    calib.on = false;
    let want = ARENA_Y;
    if (calib.maxY < 1.15) want += 1.62 - Math.max(0, calib.maxY);
    setLift(want);
    needPlace = true;
    // DOPAMINE height match: your measured standing eye height sets the enemies' height
    const eye = calib.maxY < 1.15 ? 1.62 : calib.maxY;
    playerCalib.setFromEye(eye);   // body height follows measured eyes
    if (eye > 1.2 && eye < 2.1 && !(parseFloat(params.get('eye')) > 1.2)) {
      try { localStorage.setItem('wobble.eyeH', eye.toFixed(3)); } catch (e) { /* no storage */ }
      const st = statureForEye(eye);
      if (Math.abs(st - enemyStature) > 0.015) {
        rebuildFighters(st);
        lastEvent = 'HEIGHT MATCHED ' + eye.toFixed(2) + ' m eyes';
        lastEventT = performance.now();
      }
    }
  }
  // Coalesced: walking + smooth-turning + jumping each called this in the
  // same frame, and every call allocated 3 temp objects and built a new
  // XR reference space. Now callers just mark it dirty and the loop
  // flushes once per frame with reused temps (poses only update next
  // frame either way, so nothing observable changes).
  let offsetDirty = false;
  const _offP = new THREE.Vector3(), _offQ = new THREE.Quaternion(),
    _offS = new THREE.Vector3();
  function pushOffset() { offsetDirty = true; }
  function flushOffset() {
    if (!offsetDirty || !xrSession || !baseSpace) return;
    offsetDirty = false;
    _offInv.copy(_offM).invert();
    _offInv.decompose(_offP, _offQ, _offS);
    try {
      refSpace = baseSpace.getOffsetReferenceSpace(new XRRigidTransform(
        { x: _offP.x, y: _offP.y, z: _offP.z },
        { x: _offQ.x, y: _offQ.y, z: _offQ.z, w: _offQ.w }));
      renderer.xr.setReferenceSpace(refSpace);
    } catch (e) { /* no offset support: the head look still works */ }
  }

  function turnPlayer(a) {
    if (!xrSession) return;
    // turn about your own head, so the world swings around you instead of sliding
    _mat.makeTranslation(-head.x, 0, -head.z);
    _offM.premultiply(_mat);
    _mat.makeRotationY(a);
    _offM.premultiply(_mat);
    _mat.makeTranslation(head.x, 0, head.z);
    _offM.premultiply(_mat);
    pushOffset();
  }

  function stepPlayer(dx, dz) {
    if (!dx && !dz) return;
    if (!xrSession) {
      // the desk page has no headset to move, so the camera walks
      head.x += dx; head.z += dz;
      camera.position.x += dx; camera.position.z += dz;
      return;
    }
    _mat.makeTranslation(dx, 0, dz);
    _offM.premultiply(_mat);
    pushOffset();
  }

  // smooth turn: dead zone, top rate (rad/s) and how fast the rate follows the stick
  const TURN_DEAD = 0.18, TURN_RATE = 1.9, TURN_SMOOTH = 14;
  let turnRate = 0;

  const armSwing = createArmSwing();
  let runScore = 0;
  function applyStick(dt) {
    walk.speed = 0; walk.vx = 0; walk.vz = 0;
    if (reportMenu.isOpen) { runScore = 0; return; }  // sticks drive the menu
    if (escort) { runScore = 0; return; }   // collar drag owns your feet
    // ARM-SWING RUN: alternating fore-aft hand swing (combat.js) drives
    // run speed on top of stick walk; swinging with no stick still runs
    // forward. One-hand punching scores ~0 (anti-phase required).
    headForward(_mv);
    const fwdOff = (k) => { const p = hands[k].rb.translation();
      return (p.x - head.x) * _mv.x + (p.z - head.z) * _mv.z; };
    runScore = (xrSession && !grip) ? armSwing.update(fwdOff('L'), fwdOff('R'), dt) : 0;
    const m = Math.hypot(stick.L.x, stick.L.y);
    if (m > 0.15) {
      headForward(_mv);
      const rx = -_mv.z, rz = _mv.x;               // your right hand side
      let dx = _mv.x * (-stick.L.y) + rx * stick.L.x;
      let dz = _mv.z * (-stick.L.y) + rz * stick.L.x;
      const l = Math.hypot(dx, dz) || 1;
      dx /= l; dz /= l;
      const wantSpeed = armSwingSpeed(runScore, WALK_SPEED * Math.min(1, m));  // swing faster = run faster, ~5.2 cap
      walkVelSmooth = smoothAccelStep(walkVelSmooth, wantSpeed, dt, 6); // predictable ramp, no jerk
      const speed = walkVelSmooth;
      // the arena edge stops you instead of letting you walk off the world
      const nx = head.x + dx * speed * dt, nz = head.z + dz * speed * dt;
      // FIX: a step back toward the middle is always allowed, so you can never get
      // pinned at the edge and have to wiggle free
      // school map: rectangular bounds + wall/furniture AABBs (doors are gaps).
      // Axis-separated so you slide along a wall instead of sticking to it.
      if (school) {
        const b = school.bounds;
        const lockRoom = confinementRoom();   // principal/detention door lock
        const lockedDoor = (x, z) => lockRoom && doorBlocked(lockRoom, x, z);
        let mx = dx * speed * dt, mz = dz * speed * dt;
        // FIX invisible walls: pad 0.24 made furniture/fences block a quarter
        // metre of empty air, and if you ended up inside an expanded blocker
        // (roomscale step, teleport) every axis stayed blocked - an invisible
        // wall trap. Same 0.18 pad NPCs use, and inside a blocker you can
        // always walk out.
        const inside = school.blocked(head.x, head.z, 0.18);
        if (!inside) {
          if (nx < b.x1 || nx > b.x2 || school.blocked(nx, head.z, 0.18) || lockedDoor(nx, head.z)) mx = 0;
          if (nz < b.z1 || nz > b.z2 || school.blocked(head.x + mx, nz, 0.18) || lockedDoor(head.x + mx, nz)) mz = 0;
        } else {
          // inside a blocker (roomscale step/teleport): only steps that get
          // LESS deep, so you can always walk out but never through a wall
          // (was: collision fully off here = walk through walls/furniture)
          const depthNow = blockerDepth(school.blockers, head.x, head.z, 0.18);
          const tries = [[mx, mz], [mx, 0], [0, mz]];
          const okTry = tries.find(([tx, tz]) =>
            blockerDepth(school.blockers, head.x + tx, head.z + tz, 0.18) < depthNow - 1e-5
            && !lockedDoor(head.x + tx, head.z + tz));
          if (okTry) { [mx, mz] = okTry; } else { mx = 0; mz = 0; }
        }
        if (mx || mz) {
          stepPlayer(mx, mz);
          walk.speed = Math.hypot(mx, mz) / Math.max(dt, 1e-4);
          walk.vx = mx / Math.max(dt, 1e-4); walk.vz = mz / Math.max(dt, 1e-4);
          walk.phase += dt * walk.speed * 1.55;
        }
      } else if (Math.hypot(nx, nz) < roomR || Math.hypot(nx, nz) < Math.hypot(head.x, head.z)) {
        stepPlayer(dx * speed * dt, dz * speed * dt);
        walk.speed = speed; walk.vx = dx * speed; walk.vz = dz * speed;
        walk.phase += dt * speed * 1.55;
      }
    }
    // OWNER: smooth turning was choppy. It jumped from still to full speed the moment the
    // stick passed 28% and stopped dead when it came back, so every turn started and ended
    // with a step. Now the stick is rescaled past its dead zone (fine control near the
    // middle), curved so small pushes turn slowly, and the turn rate itself is smoothed:
    // it ramps up over about a tenth of a second and coasts to a stop instead of cutting.
    if (m <= 0.15 && runScore > 0.16 && xrSession) {
      // pure arm-swing run: forward at YOUR swing pace (combat.js
      // armSwingSpeed: jog ~2, hard pump ~5.2 m/s), smoothed, same wall rules
      headForward(_mv);
      walkVelSmooth = smoothAccelStep(walkVelSmooth, armSwingSpeed(runScore), dt, 5);
      const speed = walkVelSmooth;
      let mx = _mv.x * speed * dt, mz = _mv.z * speed * dt;
      if (school) {
        const lockRoom = confinementRoom();
        const lockedDoor = (x, z) => lockRoom && doorBlocked(lockRoom, x, z);
        if (!school.blocked(head.x, head.z, 0.18)) {
          if (school.blocked(head.x + mx, head.z, 0.18) || lockedDoor(head.x + mx, head.z)) mx = 0;
          if (school.blocked(head.x + mx, head.z + mz, 0.18) || lockedDoor(head.x + mx, head.z + mz)) mz = 0;
        } else {
          const depthNow = blockerDepth(school.blockers, head.x, head.z, 0.18);
          const tries = [[mx, mz], [mx, 0], [0, mz]];
          const okTry = tries.find(([tx, tz]) =>
            blockerDepth(school.blockers, head.x + tx, head.z + tz, 0.18) < depthNow - 1e-5
            && !lockedDoor(head.x + tx, head.z + tz));
          if (okTry) { [mx, mz] = okTry; } else { mx = 0; mz = 0; }
        }
      }
      if (mx || mz) { stepPlayer(mx, mz);
        walk.speed = Math.hypot(mx, mz) / Math.max(dt, 1e-4);
        walk.vx = mx / Math.max(dt, 1e-4); walk.vz = mz / Math.max(dt, 1e-4);
        walk.phase += dt * walk.speed * 1.55; }
    }
    if (m <= 0.15 && runScore <= 0.16) walkVelSmooth = smoothAccelStep(walkVelSmooth, 0, dt, 7);
    const rx2 = Math.abs(stick.R.x);
    let want = 0;
    if (xrSession && rx2 > TURN_DEAD) {
      const t = Math.min(1, (rx2 - TURN_DEAD) / (1 - TURN_DEAD));
      want = -Math.sign(stick.R.x) * TURN_RATE * Math.pow(t, 1.4);
    }
    turnRate += (want - turnRate) * Math.min(1, dt * TURN_SMOOTH);
    if (Math.abs(turnRate) > 1e-4) turnPlayer(turnRate * dt);
  }

  // ---------------------------------------------------------------- flat preview
  const fake = { on: true, L: new THREE.Vector3(), R: new THREE.Vector3() };

  function flatPlace() {
    head.set(0, 1.62 + ARENA_Y, -STAND_GAP);
    headQ.setFromAxisAngle(_up, Math.PI);
    headForward(fwd);
    camera.position.set(0, 1.62 + ARENA_Y, -STAND_GAP);
    camera.lookAt(0, 1.25, 0);
    needPlace = false;
    placeFighters();
    // the flat camera faces +Z, so world +X is on the left of the screen
    fake.L.set(0.34, 1.26, -0.98);
    fake.R.set(-0.34, 1.26, -0.98);
    for (const k of ['L', 'R']) hands[k].target.copy(fake[k]);
    flatHands();
  }

  // desk preview: hands point away from you, palm down, like they would in the headset
  function flatHands() {
    const q = new THREE.Quaternion().setFromAxisAngle(_up, Math.PI);
    for (const k of ['L', 'R']) hands[k].quat.copy(q);
  }

  function readFlat(dt) {
    for (const k of ['L', 'R']) {
      hands[k].target.copy(fake[k]);
      trackPose(hands[k], fake[k], dt);
    }
  }

  // ---------------------------------------------------------------- loop
  let last = performance.now(), acc = 0, clock = 0;
  const _q = new THREE.Quaternion();

  const _gdir = new THREE.Vector3();
  const _gz = new THREE.Vector3(0, 0, -1);
  const _armSh = new THREE.Vector3(), _armB = new THREE.Vector3(),
    _armC = new THREE.Vector3(), _armW = new THREE.Vector3(),
    _armW2 = new THREE.Vector3(), _zeroV = new THREE.Vector3(0, 0, -1);

  let syncFrame = 0;
  function syncVisuals(dt) {
    syncFrame++;
    fighters.forEach((f, fi) => {
      // FPS LOD by head distance: body (24-30k tris) hidden + skinning
      // skipped past 34 m (fog/walls own it there), mm-scale eye/cut detail
      // past 7 m, worn accessory past 20 m. Locker mode stays hidden.
      const pel0 = f.doll.bodies.get('pelvis').rb.translation();
      const lodD = Math.hypot(pel0.x - head.x, pel0.z - head.z);
      f.lodD = lodD;
      if (f.character && f.character.group)
        f.character.group.visible = f.mode !== 'locker' && lodD < 34;
      if (f.character && f.character.setFarDetail) f.character.setFarDetail(lodD > 7);
      if (f.accessory && f.accessory.mesh && f.accessory.state === 'worn' && lodD > 20)
        f.accessory.mesh.visible = false;
      // FPS: canned tier character update half-rate, alternate by index
      if (f.character && lodD < 34 && (!f.frozen || !f.meshSynced) && !(f.canned && ((syncFrame + fi) & 1))) { f.character.update(); f.meshSynced = true; }
      else if (lodD >= 34) f.meshSynced = false;
      if (f.character && f.character.group) {
        // FAR-TIER FIX: the skinned rig lives in world space (bones/mesh at
        // absolute coordinates, group at the origin). A bob on group.position.y
        // or a sway on group.rotation.z rotates the whole far body about the
        // world origin: at x=+-22 m a 0.012 rad roll moves it up/down 26 cm and
        // the old negative breathing offset pushed rigs under the floor when
        // the player was out of physics range. Keep the mesh anchored to its
        // bodies: zero these two transforms every frame for every tier.
        f.character.group.position.y = 0;
        f.character.group.rotation.z = 0;
      }
      const pel = f.doll.bodies.get('pelvis').rb.translation();
      f.shadow.position.set(pel.x, ARENA_Y + 0.006, pel.z);
      f.shadow.visible = Math.hypot(pel.x - head.x, pel.z - head.z) < 20;
      // his gloves ride his hands
      if (GLOVES && f.gloves) {
        for (const sideKey of ['L', 'R']) {
          const hand = f.doll.bodies.get('hand' + sideKey).rb.translation();
          const farm = f.doll.bodies.get('farm' + sideKey).rb.translation();
          _gdir.set(hand.x - farm.x, hand.y - farm.y, hand.z - farm.z);
          if (_gdir.lengthSq() < 1e-6) _gdir.set(0, 0, 1);
          _gdir.normalize();
          const gl = f.gloves[sideKey];
          gl.position.set(hand.x - _gdir.x * 0.095, hand.y - _gdir.y * 0.095, hand.z - _gdir.z * 0.095);
          gl.quaternion.setFromUnitVectors(_gz, _gdir);
        }
      }
    });
    for (const f of fighters) {
      if (!f.student) continue;
      const bp = f.backpack;
      if (bp && bp.mesh) {
        if (bp.state === 'worn') {
          const ch = f.doll.bodies.get('chest');
          const cp = ch.rb.translation(), cq = ch.rb.rotation();
          _q.set(cq.x, cq.y, cq.z, cq.w);
          _gdir.set(0, -0.07, 0.26).applyQuaternion(_q);
          bp.mesh.position.set(cp.x + _gdir.x, cp.y + _gdir.y, cp.z + _gdir.z);
          bp.mesh.quaternion.copy(_q);
          // far kids: skip drawing 9.6k-tri backpacks across the map
          bp.mesh.visible = Math.hypot(cp.x - head.x, cp.z - head.z) < 18;
        } else if (bp.state === 'player-held' || bp.state === 'player-worn') {
          bp.mesh.visible = true;   // systemsTick owns the transform
        } else {
          bp.mesh.position.set(bp.x, bp.y, bp.z);
          bp.mesh.rotation.set(bp.state === 'ground' ? -Math.PI / 2.3 : bp.rot,
            f.doll.pose.yaw, 0);
          bp.mesh.visible = Math.hypot(bp.x - head.x, bp.z - head.z) < 20;
        }
      }
      const ph = f.phone;
      if (ph && ph.mesh) {
        const out = phoneOut(f.student.activity, f.mode) && !f.aggro
          && f.mode !== 'fight';
        if (ph.state === 'held' && out) {
          const hand = f.doll.bodies.get('handR').rb.translation();
          const farm = f.doll.bodies.get('farmR').rb.translation();
          ph.mesh.position.set(hand.x, hand.y + 0.03, hand.z);
          ph.mesh.lookAt(hand.x + (hand.x - farm.x), hand.y + 0.35,
            hand.z + (hand.z - farm.z));
          ph.mesh.visible = !f.frozen;
        } else if (ph.state === 'flying' || ph.state === 'ground') {
          ph.mesh.position.set(ph.x, ph.y, ph.z);
          ph.mesh.rotation.set(ph.rot, 0, ph.rot * 0.7);
          ph.mesh.visible = true;
        } else ph.mesh.visible = false;
      }
    }
    for (const f of fighters) {
      if (!f.student || !f.food || !f.food.mesh) continue;
      const food = f.food;
      const show = (f.student.activity === 'eating' && food.state === 'held' && !f.aggro)
        || food.state === 'flying' || food.state === 'gone';
      food.mesh.visible = show && !f.frozen;
      if (show) {
        if (food.state === 'held') {
          const hand = f.doll.bodies.get('handR').rb.translation();
          food.mesh.position.set(hand.x, hand.y + 0.05, hand.z);
          food.mesh.rotation.set(0, f.doll.pose.yaw, 0);
        } else {
          food.mesh.position.set(food.x, food.y, food.z);
          food.mesh.rotation.set(food.rot, 0, food.rot * 0.6);
        }
        const sc = foodScale(food);
        food.mesh.scale.setScalar(sc);
      }
    }
    if (giTop && giTop.mesh && giTop.state === 'worn' &&
        Math.hypot(giTop.x - head.x, giTop.z - head.z) > 26) giTop.mesh.visible = false;
    if (ball) ball.sync();
    if (footballBody) footballBody.sync();
    if (!arms) return;
    if (!headQ || headQ.lengthSq() < 1e-6) headQ.identity();
    // CALIBRATED ARMS + LEGS, NO TORSO: shoulders/elbows from this player's
    // measurements; NPC-style IK legs step under the hips (player.js). The
    // hollow stiff body stays deleted - looking down shows arms and legs.
    headForward(fwd);
    const props = arms.setBody({ head, forward: fwd,
      groundY: ARENA_Y,
      walkPhase: walk.phase, walkSpeed: walk.speed,
      vel: { x: walk.vx, z: walk.vz }, dt: dt || 0.016,
      airborne: !!(jump && jump.air) });
    headRight(rightV);
    for (const k of ['L', 'R']) {
      const side = k === 'L' ? -1 : 1;   // left shoulder at -right
      _armSh.copy(head)
        .addScaledVector(rightV, props.shoulderHalf * side)
        .addScaledVector(fwd, -0.02);
      _armSh.y = head.y - props.shoulderDrop;
      // walking: the shoulders rise and swing, so your arms show the step you take
      if (walk.speed > 0.05) {
        const bob = Math.sin(walk.phase * Math.PI * 2);
        _armSh.y += Math.abs(bob) * 0.012;
        _armSh.x += fwd.x * bob * 0.03 * side;
        _armSh.z += fwd.z * bob * 0.03 * side;
      }
      if (holdingHand(k)) {
        // HANDOFF D: while gripping, the visible arm follows the tracked hand exactly so the
        // visible hand never trails behind the grabbed point.
        const t = hands[k].target;
        _armC.set(t.x, t.y, t.z);
      } else {
        const f = hands[k].rb.translation();
        _armC.set(f.x, f.y, f.z);
      }
      // elbow by two-bone IK to the WRIST (fist centre - 9.5 cm along hand
      // forward), not the fist: solving to the fist made the visible forearm
      // segment stretch/shrink by up to 9.5 cm as the hand rotated.
      _armW.copy(_zeroV).applyQuaternion(hands[k].quat);
      _armW2.copy(_armC).addScaledVector(_armW, -0.095);
      const el = solveElbow(_armSh, _armW2, props.upperArm, props.forearm, {
        x: rightV.x * side * 0.45 - fwd.x * 0.35,
        y: -1,
        z: rightV.z * side * 0.45 - fwd.z * 0.35 });
      _armB.set(el.x, el.y, el.z);
      // the visible hand follows the same close amount: trigger or grip, 0 open .. 1 fist
      arms.setArm(k, _armSh, _armB, _armC, hands[k].quat, closeOf(k), dt || 0.016);
    }
  }

  let simStep = FIXED;       // lowered on a slow frame; the world and the loop share it
  let studentLogicT = 0;     // 60 Hz student-logic accumulator (see physics)
  let simSlowT = 0, simFastT = 0;

  // POLISH knock-out slow motion. GTA 6 slows time on a dodge and cuts to a slow cinematic
  // on a finisher; that held beat is what makes the last punch read as the last punch.
  // In VR a global time slip is uncomfortable, so the step stays fixed and every other
  // step is skipped instead: the world runs at half speed, the headset and your hands do
  // not. 0.8 s of half speed on a knockout, 1.1 s on a kill.
  let slowT = 0, slowPar = 0;
  function slowMo(t) { slowT = Math.max(slowT, t || 0); }

  // C3c: while a student is gripped, his colliders stop colliding with the player's
  // torso capsule (membership 0x0004), never with the hands (0xFFFFFFFF). The normal
  // group is put back as soon as the grip ends (or moves to another fighter).
  let gripCollisionF = null;
  function syncGripGroups() {
    const f = grip && grip.f;
    if (f === gripCollisionF) return;
    if (gripCollisionF) {
      for (const b of gripCollisionF.doll.list) {
        const col = b.rb.collider(0); if (col) col.setCollisionGroups(DOLL_GROUP);
      }
    }
    gripCollisionF = f || null;
    if (f) {
      for (const b of f.doll.list) {
        const col = b.rb.collider(0); if (col) col.setCollisionGroups((0x0002 << 16) | 0x0003);
      }
    }
  }

  // HANDOFF I: cheap deterministic doll<->doll push-apart. Each active doll is a
  // vertical capsule (pelvis to chest, r = 0.17 * stature). One pass after world.step;
  // normal impulse is split 60/40 onto pelvis/chest plus bounded positional impulse.
  // Does not touch DOLL_GROUP, so same-doll bodies still never self-collide.
  function _closestSegSeg(p1, q1, p2, q2) {
    const d1x = q1.x - p1.x, d1y = q1.y - p1.y, d1z = q1.z - p1.z;
    const d2x = q2.x - p2.x, d2y = q2.y - p2.y, d2z = q2.z - p2.z;
    const rx = p1.x - p2.x, ry = p1.y - p2.y, rz = p1.z - p2.z;
    const a = d1x * d1x + d1y * d1y + d1z * d1z;
    const e = d2x * d2x + d2y * d2y + d2z * d2z;
    const f = d2x * rx + d2y * ry + d2z * rz;
    const cl = (v) => Math.max(0, Math.min(1, v));
    let s = 0, t = 0;
    if (a <= 1e-9 && e <= 1e-9) { s = t = 0; }
    else if (a <= 1e-9) { s = 0; t = cl(f / e); }
    else {
      const c = d1x * rx + d1y * ry + d1z * rz;
      if (e <= 1e-9) { t = 0; s = cl(-c / a); }
      else {
        const b = d1x * d2x + d1y * d2y + d1z * d2z;
        const den = a * e - b * b;
        s = den > 1e-9 ? cl((b * f - c * e) / den) : 0;
        t = (b * s + f) / e;
        if (t < 0) { t = 0; s = cl(-c / a); }
        else if (t > 1) { t = 1; s = cl((b - c) / a); }
      }
    }
    return { ax: p1.x + d1x * s, ay: p1.y + d1y * s, az: p1.z + d1z * s,
      bx: p2.x + d2x * t, by: p2.y + d2y * t, bz: p2.z + d2z * t, s, t };
  }
  function dollCollisions(dt) {
    if (!(dt > 0)) return;
    const active = [];
    for (const f of fighters) {
      if (!f || !f.doll || f.frozen) continue;
      const full = f._full || fullSetNow.has(f);
      const near = f.student ? true : Math.hypot(f.doll.pose.x - head.x, f.doll.pose.z - head.z) < 7;
      if (!(full || (!f.student && !f.authority && near)) && !(!f.student && f.authority && near)) continue;
      const pel = f.doll.bodies.get('pelvis'), ch = f.doll.bodies.get('chest');
      if (!pel || !ch) continue;
      if (pel.rb.isSleeping && pel.rb.isSleeping() && ch.rb.isSleeping && ch.rb.isSleeping()) continue;
      active.push(f);
    }
    if (active.length < 2) return;
    for (let i = 0; i < active.length; i++) {
      const A = active[i], pA = A.doll.bodies.get('pelvis'), cA = A.doll.bodies.get('chest');
      const rA = 0.17 * (A.doll.stature || 1);
      for (let jj = i + 1; jj < active.length; jj++) {
        const B = active[jj];
        const pB = B.doll.bodies.get('pelvis'), cB = B.doll.bodies.get('chest');
        const rB = 0.17 * (B.doll.stature || 1);
        const sumR = rA + rB;
        const pa = pA.rb.translation(), ca = cA.rb.translation();
        const pb = pB.rb.translation(), cb = cB.rb.translation();
        // cheap reject on root distance
        if (Math.abs(pa.x - pb.x) > sumR + 0.5 || Math.abs(pa.z - pb.z) > sumR + 0.5) continue;
        const q = _closestSegSeg(pa, ca, pb, cb);
        const ddx = q.bx - q.ax, ddy = q.by - q.ay, ddz = q.bz - q.az;
        const dist = Math.hypot(ddx, ddy, ddz);
        if (dist >= sumR) continue;
        const pen = sumR - dist;
        let nx = ddx, nz = ddz, nh = Math.hypot(nx, nz);
        if (nh < 1e-5) {
          const va = pA.rb.linvel(), vb = pB.rb.linvel();
          nx = vb.x - va.x; nz = vb.z - va.z; nh = Math.hypot(nx, nz);
          if (nh < 1e-5) { nx = 1; nz = 0; nh = 1; }
        }
        nx /= nh; nz /= nh;
        const cx = (q.ax + q.bx) * 0.5, cy = (q.ay + q.by) * 0.5, cz = (q.az + q.bz) * 0.5;
        const wP = 0.6, wC = 0.4;
        const invOf = (p, c) => {
          const mp = Math.max(0.5, p.rb.mass ? p.rb.mass() : 10);
          const mc = Math.max(0.5, c.rb.mass ? c.rb.mass() : 10);
          return wP * wP / mp + wC * wC / mc;
        };
        const invA = invOf(pA, cA), invB = invOf(pB, cB), invS = invA + invB;
        const vAt = (part, rb) => {
          const v = rb.linvel(), w = rb.angvel(), p = rb.translation();
          const rx = cx - p.x, ry = cy - p.y, rz = cz - p.z;
          return (v.x + (w.y * rz - w.z * ry)) * nx + (v.z + (w.x * ry - w.y * rx)) * nz;
        };
        const vA = wP * vAt(pA, pA.rb) + wC * vAt(cA, cA.rb);
        const vB = wP * vAt(pB, pB.rb) + wC * vAt(cB, cB.rb);
        const vrel = vB - vA;
        const soft = (A.doll.S.held || A.doll.S.lifted || A.doll.S.yanked || B.doll.S.held || B.doll.S.lifted || B.doll.S.yanked) ? 0.5 : 1;
        let j = Math.max(0, -(1 + 0.1) * vrel) / invS;
        const corr = Math.min(5, 0.35 * pen / dt) / invS;
        j = (j + corr) * soft;
        if (j <= 0) continue;
        const ixp = nx * j * wP, izp = nz * j * wP, ixc = nx * j * wC, izc = nz * j * wC;
        // A gets -j*n, B gets +j*n at the contact midpoint
        if (pA.rb.applyImpulseAtPoint) {
          pA.rb.applyImpulseAtPoint({ x: -ixp, y: 0, z: -izp }, { x: cx, y: cy, z: cz }, true);
          cA.rb.applyImpulseAtPoint({ x: -ixc, y: 0, z: -izc }, { x: cx, y: cy, z: cz }, true);
          pB.rb.applyImpulseAtPoint({ x: ixp, y: 0, z: izp }, { x: cx, y: cy, z: cz }, true);
          cB.rb.applyImpulseAtPoint({ x: ixc, y: 0, z: izc }, { x: cx, y: cy, z: cz }, true);
        }
      }
    }
  }

  function physics(dt) {
    world.timestep = dt;
    sampleTrackedHands();   // HANDOFF H: fixed-step ring buffer for throw/release velocity
    for (const k of ['L', 'R']) driveFist(hands[k], dt, k);
    // every doll writes its muscle targets, then the world takes one step for all of
    // them (stepping the world per doll made two fighters twice as fast as one)
    // a held man goes limp: his muscles stop fighting the hold, so the body deforms and
    // whips instead of staying stiff like a plank
    // OWNER: the bully is a test dummy by the hoop, not a third fighter in the line. The
    // style layer's small random steps would walk him across the yard over a long fight,
    // so his spot is leashed to where he was placed (railed: his feet follow, no slide).
    for (const f of fighters) {
      if (!f.bully || f.doll.S.phase !== 'stance' || f.doll.S.held || f.doll.S.hitT > 0) continue;
      const dx = f.doll.pose.x - BULLY_SPOT.x, dz = f.doll.pose.z - BULLY_SPOT.z;
      const d = Math.hypot(dx, dz);
      // his spot is his own: the small style steps may move him inside 0.7 m of it, no
      // further. The ROOT is clamped, not the body, so he walks back instead of sliding.
      if (d > 0.7) {
        const k = 0.7 / d;
        f.doll.setPose(BULLY_SPOT.x + dx * k, BULLY_SPOT.z + dz * k, f.doll.pose.yaw, ARENA_Y);
      }
    }
    for (const f of fighters) {
      const g = !!(grip && grip.f === f);
      // HANDOFF E: explicit carried/lifted state. A man is carried only when his feet
      // really left the floor, not when he is standing, fallen or recovering. S.grabbed
      // marks any hold for the behaviour layer.
      f.doll.S.grabbed = g;
      f.doll.S.grabLimb = g && (/^(uarm|farm|hand|shin|thigh|foot)/.test(grip.part || '')
        || !!(grip.second && /^(uarm|farm|hand|shin|thigh|foot)/.test(grip.second.part || '')));
      if (g) {
        const fs = feetSupportFor(f);
        if (fs < 0.35) f.lowFeetT = (f.lowFeetT || 0) + dt; else f.lowFeetT = 0;
        if ((f.wasLifted || 0) > 0 || f.lowFeetT >= 0.08) f.doll.S.lifted = true;
        else if (fs > 0.75) f.doll.S.lifted = false;
      } else {
        f.lowFeetT = 0;
        f.doll.S.lifted = false;
        f.doll.S.pivotYaw = false;
      }
      f.doll.S.held = g && carried(f.doll.S, f.wasLifted);
      if (!g && f.doll.S.yanked) { f.doll.S.yanked = false; f.doll.S.yankDir = null; }
    }
    // the guard comes up when you are close enough to hit him, and goes down again when
    // you step away. 1.9 m is inside his own reach plus one step.
    for (const f of fighters) {
      const p = f.doll.bodies.get('pelvis').rb.translation();
      const near = Math.hypot(p.x - head.x, p.z - head.z) < 1.9;
      const want = (f.doll.S.phase === 'stance' && !f.doll.S.dead && near
        && ARENA !== 'models'
        && ((!f.student && !f.authority) || f.aggro || f.mode === 'fight')) ? 1 : 0;
      const g = f.doll.ctl.guard == null ? 0 : f.doll.ctl.guard;
      const bodyDown = f.body.B.liverDropT > 0 || f.body.B.windT > 0 || f.body.B.kneeT > 0;
      f.doll.ctl.guard = g + ((bodyDown ? 0.65 : want) - g) * Math.min(1, dt * 2.2);
      // GUARD TRADE-OFF: guard height follows YOUR hand height with lag -
      // hands low, elbows drop to ribs and the head opens; hands high,
      // guard rises and the body opens. He cannot cover both.
      if (want && near) {
        const hy = Math.max(hands.L.rb.translation().y, hands.R.rb.translation().y);
        const ghWant = Math.max(0.55, Math.min(1.25, 0.55 + (hy - 1.05) * 0.9));
        f.guardH = (f.guardH ?? 1) + (ghWant - (f.guardH ?? 1)) * Math.min(1, dt * 2.6);
        f.doll.ctl.styleHands = { ...(f.doll.ctl.styleHands || {}), guardH: f.guardH };
      }
    }
    // student/authority/loot logic at 60 Hz, not every 120 Hz physics
    // step: routines, pursuit timers and prop integration are dt-scaled,
    // so halving the rate halves that CPU with no behaviour change.
    studentLogicT += dt;
    if (studentLogicT >= 1 / 60) { studentTick(studentLogicT); studentLogicT = 0; }
    propsTick(dt);
    for (const f of fighters) if (!f.frozen) f.doll.prepare(dt);
    stepPlayerTorso(dt);
    syncGripGroups();
    world.step();
    for (const f of fighters) {
      if (f.frozen) continue;
      f.doll.finish(dt);
      if (f.braceCool > 0) f.braceCool -= dt;
      if (f.ballCool > 0) f.ballCool -= dt;
    }
    dollCollisions(dt);
    for (const f of fighters) if (!f.frozen) bodyStep(f, dt);
    // his mood: how near you stand, how hurt he is, whether you walked away
    for (const f of fighters) {
      if (!f.talk || f.frozen) continue;
      const B = f.body.B;
      const c = f.doll.bodies.get('pelvis').rb.translation();
      const health = Math.max(0, Math.min(1, 1 - (1 - B.blood / 5.2) * 0.5 - B.pain * 0.35));
      f.talk.update(dt, {
        phase: f.doll.S.phase, pain: B.pain, health,
        dist: Math.hypot(c.x - head.x, c.z - head.z), dead: !!B.dead
      });
    }
    gripStep(dt);
    blood.update(dt);
    blood.followHands({ L: hands.L.rb && { p: hands.L.rb.translation(), q: hands.L.quat }, R: hands.R.rb && { p: hands.R.rb.translation(), q: hands.R.quat } });
    checkFistHits(dt);
    for (const f of fighters) {
      if (f.frozen) continue;
      // students/authority only swing at the player when aggroed
      if (ARENA !== 'models' && ((!f.student && !f.authority) || f.aggro)) updateOppPunch(f, dt);
      checkHeadImpacts(f);
      checkFloor(f, dt);
    }
    footballTick(dt);
    ballStep(dt);
  }

  function loop(time, frame) {
    const now = typeof time === 'number' ? time : performance.now();
    let raw = (now - last) / 1000;
    last = now;
    if (!isFinite(raw) || raw < 0) raw = 0;
    raw = Math.min(0.1, raw);
    acc += raw;

    if (xrSession && frame && refSpace) readXR(frame, raw);
    else if (!xrSession) readFlat(raw);
    applyStick(raw);
    trackYaw(raw);

    // max 3 catch-up steps (25 ms of sim): 6 let one slow frame replay
    // 50 ms of physics, making the next frame slower still — the spiral
    // that made smooth turning lag and judder. At 72 fps only ~1.7 steps
    // are owed, so the cap only bites on a hitch, which then drops time
    // (brief slow-motion) instead of spiralling.
    let n = 0;
    while (acc >= simStep && n < 3) {
      acc -= simStep;
      n++;
      if (slowT > 0) {
        slowPar = 1 - slowPar;
        if (slowPar) continue;      // every other step is dropped: half speed, same step
      }
      clock += simStep;
      physics(simStep);
    }
    if (slowT > 0) slowT = Math.max(0, slowT - raw);
    // FIX time warp: a stalled frame used to leave up to two steps of backlog which were
    // then replayed, so the world jumped backwards for a moment (a small time loop). Rapier
    // asks for one constant step and no replay: drop what is left over.
    if (acc > simStep * 2) acc = simStep * 2;   // bound input latency too

    playerVel.x = raw > 0 ? (head.x - prevHead.x) / raw : 0;
    playerVel.z = raw > 0 ? (head.z - prevHead.z) / raw : 0;
    prevHead.x = head.x; prevHead.z = head.z;
    if (jump.air) {
      let dy = jump.vy * raw; jump.vy -= 9.81 * raw; jump.y += dy;
      if (jump.y <= 0) { dy -= jump.y; jump.y = 0; jump.air = false; }  // land exactly on the floor, never sink through it
      _mat.makeTranslation(0, dy, 0); _offM.premultiply(_mat); pushOffset();
    }
    stepHitFx(raw); stepComfortVig(raw);
    gestureTick(raw); combatTick(raw); systemsTick(raw);
    if (school) { school.update(raw);
      if (school.updateLOD && (syncFrame & 15) === 0) school.updateLOD(head.x, head.z);
      // tree rustle events + alarm strobes (map polish wiring)
      for (const e of school.drainEvents ? school.drainEvents() : [])
        if (e.type === 'tree-rustle' && audio.bodyGrass) audio.bodyGrass(Math.min(0.5, 0.15 + (e.force || 1) * 0.1));
      if (school.setAlarmVisual && typeof alarm !== 'undefined' && alarm && alarm.signal) {
        const sig = alarm.signal(); school.setAlarmVisual(sig.sounding, performance.now() / 1000);
      }
      // kid slammed into a trunk shakes the tree
      for (const f of fighters) {
        if (f.frozen || !school.shakeTree) continue;
        const pel = f.doll.bodies.get('pelvis'); if (!pel) continue;
        const pp = pel.rb.translation(), pv = pel.rb.linvel();
        const spd = Math.hypot(pv.x, pv.z);
        if (spd > 2.2) school.shakeTree(pp.x, pp.z, Math.min(2, spd / 2));
      }
    }
    if (social) {
      social.update(raw, { player: { x: head.x, z: head.z }, playerHidden: hideNow.hidden });
      applySocialEvents(social.drainEvents());
    }
    flushOffset();   // one reference-space update per frame, after all moves
    syncVisuals(raw);
    snd.update(raw, earPos);
    // the stats that a reset asked for fade out again by themselves
    if (hudShowT > 0) hudShowT = Math.max(0, hudShowT - raw);

    fpsN++; fpsT += raw;
    if (fpsT > 0.5) {
      fps = Math.round(fpsN / fpsT);
      fpsN = 0; fpsT = 0;
      // Quest 3S: if the headset cannot hold the frame rate, step the physics less
      // often before the frame rate falls further. It goes back up when there is room.
      // FIX physics rate: the step used to change to 90 or 60 Hz when the headset slowed
      // down. A changing step makes the same punch land differently and lets a fast fist
      // cover 10 cm between contacts. One fixed step, always.
      if (xrSession && fps > 0 && fps < 50) simSlowT += 0.5; else simSlowT = 0;
      drawHud(false);
    }

    renderer.render(scene, camera);
  }

  // ---------------------------------------------------------------- session
  // One tap starts the sound, in the headset or on the desk page: the browser only lets
  // audio play after a real gesture. The recorded sounds share one context and one
  // compressor with the procedural layers, so nothing is mixed twice.
  let audioOn = false;
  function unlockAudio() {
    if (audioOn) return;
    audioOn = true;
    audio.unlock();
    sfx.unlock();
    snd.unlock();
    if (snd.ctx) {
      audio.attach(snd.ctx, snd.dest);
      sfx.attach(snd.ctx, snd.dest);
    }
    snd.load().then(() => {
      snd.amb(ARENA === 'ring' ? 'ambience_street' : 'ambience_playground',
        ARENA === 'ring' ? 0.7 : 0.9);
    });
  }
  window.addEventListener('pointerdown', unlockAudio, { once: true });
  window.addEventListener('keydown', unlockAudio, { once: true });

  async function enterVR() {
    unlockAudio();
    if (!navigator.xr) {
      setStatus('This browser has no WebXR. Open the page in the Meta Quest Browser.');
      return;
    }
    let session;
    try {
      session = await navigator.xr.requestSession('immersive-vr', {
        optionalFeatures: ['local-floor', 'bounded-floor', 'hand-tracking', 'layers']
      });
    } catch (e) {
      setStatus('VR did not start: ' + (e.message || e.name));
      return;
    }
    xrSession = session;
    sources.L = null; sources.R = null;
    squeezeLatch.L = squeezeLatch.R = false;
    hookSqueeze(session);
    try { refSpace = await session.requestReferenceSpace('local-floor'); }
    catch (e) { refSpace = await session.requestReferenceSpace('local'); }
    baseSpace = refSpace;
    _offM.identity(); startCalib();
    cancelJump(); hitFx.clear(); _popPrev.set(0, 0, 0);
    await renderer.xr.setSession(session);
    // OWNER: sound went silent in the headset. Starting an immersive session suspends the
    // page's audio, and nothing resumed it, so the first hit after entering VR was silent.
    // Resume the shared context when the session starts and on the first controller press.
    const resumeAudio = () => {
      try { if (snd.ctx && snd.ctx.state === 'suspended') snd.ctx.resume(); } catch (e) { /* no ctx */ }
    };
    unlockAudio();
    resumeAudio();
    session.addEventListener('select', resumeAudio);
    session.addEventListener('squeezestart', resumeAudio);
    needPlace = true;
    last = performance.now();
    acc = 0;
    if (overlay) overlay.classList.add('hidden');
    session.addEventListener('end', () => {
      xrSession = null;
      refSpace = null;
      baseSpace = null;
      _offM.identity(); startCalib();
      cancelJump();
      if (overlay) overlay.classList.remove('hidden');
      flatPlace();
      setStatus('Session ended. Tap Enter VR to go back in.');
    });
  }

  let drag = null;
  canvas.addEventListener('pointerdown', (e) => {
    if (xrSession) return;
    drag = { x: e.clientX, y: e.clientY };
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag || xrSession) return;
    const dx = e.clientX - drag.x;
    drag = { x: e.clientX, y: e.clientY };
    camera.position.applyAxisAngle(_up, -dx * 0.004);
    camera.lookAt(0, 1.25, 0);
  });
  canvas.addEventListener('pointerup', () => { drag = null; });

  if (startBtn) startBtn.addEventListener('click', enterVR);
  if (titleEl) titleEl.textContent = (TEST ? 'Wobble - test build' : 'Wobble') +
    (ARENA === 'school' ? ' - school' : ARENA === 'yard' ? ' - schoolyard' : ARENA === 'ring' ? ' - fight club' : '');

  if (navigator.xr && navigator.xr.isSessionSupported) {
    navigator.xr.isSessionSupported('immersive-vr').then((ok) => {
      if (!ok) {
        setStatus('This browser cannot start VR. Use the Meta Quest Browser.');
        if (startBtn) startBtn.disabled = true;
      } else if (hintEl) {
        hintEl.textContent = 'Headset found. Put it on, then tap Enter VR.';
      }
    }).catch(() => {});
  } else {
    setStatus('No WebXR here. Open the page in the Meta Quest Browser.');
  }

  renderer.setAnimationLoop(loop);
  flatPlace();
  drawHud(true);

  // ---------------------------------------------------------------- test hooks
  window.__vr = {
    // test hooks for the new work
    grabAt: (k) => grabBody(k),
    drop: () => { grip = null; },
    gripLocal: () => grip && { part: grip.part, local: grip.local },
    clothState: (i) => { const c = fighters[i || 0].character; return c && c.cloth ? c.cloth.state() : null; },
    character: (i) => { const c = fighters[i || 0].character; return c && { procedural: !!c.procedural, arms: c.arms, limbs: c.limbs ? c.limbs.count : 0, soak: c.soakState ? c.soakState() : null }; },
    gore: () => ({ pools: blood.pools(), stains: blood.count(), teeth: blood.teethOut(), smears: blood.smears(), handBlood: Object.assign({}, handBlood), stuck: blood.stuck() }),
    hitAt: (i, j, local, surf) => {
      const f = fighters[i || 0];
      const hb = f.doll.bodies.get('head').rb, h = hb.translation();
      const o = rotV(hb.rotation(), local);       // a spot on HIS face, wherever he turns
      return damage(f, 'head', j, { x: h.x + o.x, y: h.y + o.y, z: h.z + o.z }, surf || 'knuckle', rotV(hb.rotation(), { x: 0, y: 0, z: 1 }));
    },
    mode: MODE,
    arena: ARENA,
    school: () => school && { stats: school.stats, zones: Object.keys(school.zones),
      seats: school.seats.length, beds: school.beds.length, hiding: school.hiding.length,
      zoneAt: (x, z) => school.zoneAt(x, z), blocked: (x, z) => !!school.blocked(x, z) },
    social: () => social && social.state(),
    authority: () => fighters.filter((f) => f.authority).map((f) => ({
      id: f.authority.id, role: f.authority.role, aggro: f.aggro,
      frozen: f.frozen, pursuit: f.pursuit.P.state, catches: f.pursuit.P.catches,
      x: +f.doll.pose.x.toFixed(2), z: +f.doll.pose.z.toFixed(2),
      zone: school ? school.zoneAt(f.doll.pose.x, f.doll.pose.z) : null })),
    cash: () => playerCash,
    systems: () => ({ menu: reportMenu.isOpen, page: reportMenu.page,
      lines: reportMenu.lines(), schedule: daySchedule,
      watch: watchState(social && social.state().frac != null ? social.state().frac : 0, daySchedule),
      hidden: hideNow, demand: demand ? demand.f.student.id : null,
      wornBag: wornBag ? wornBag.student.id : null,
      heldBag: heldBag ? heldBag.student.id : null, jump: jump.air,
      props: throwProps.map((p) => ({ kind: p.kind, held: p.held, flying: p.flying })) }),
    detention: () => detention && { done: detention.D.done, lines: detention.D.lines },
    chalkboard: () => school && school.chalkboard && school.chalkboard.serialize(),
    voices: () => fighters.map((f) => ({
      id: f.student ? f.student.id : f.authority ? f.authority.id : 'black-hoodie',
      voice: f.voicePack ? f.voicePack.voice : 'jameson-assets-audio',
      rate: f.voicePack ? f.voicePack.rate : 1 })),
    principal: () => principalVisit && { locked: principalVisit.locked(),
      remaining: +principalVisit.remaining().toFixed(1), line: principalVisit.D.idx },
    loot: () => lootProps.map((l) => ({ kind: l.kind, amount: l.amount })),
    students: () => fighters.filter((f) => f.student).map((f) => ({
      id: f.student.id, mode: f.mode, aggro: f.aggro, frozen: f.frozen,
      x: +f.doll.pose.x.toFixed(2), z: +f.doll.pose.z.toFixed(2),
      zone: school ? school.zoneAt(f.doll.pose.x, f.doll.pose.z) : null,
      activity: f.student.activity, mesh: !!f.character,
      sit: +(f.doll.S.sit || 0).toFixed(2),
      backpack: f.backpack && f.backpack.state,
      phone: f.phone && f.phone.state })),
    gloves: () => GLOVES,
    playerCalib: () => ({ calib: { ...playerCalib.calib },
      proportions: playerCalib.proportions(),
      body: arms ? arms.bodyState() : null,
      hitFx: hitFx.state() }),
    playerAdjust: (field, dir) => {
      const r = reportMenu.adjust(field, dir || 1); applyCalib(); return r; },
    playerHitTest: (x, y, z, power) => {
      playerHit({ x: head.x + (x || 0), y: head.y + (y || 0), z: head.z + (z || 0) }, power || 1);
      return hitFx.state(); },
    state: () => ({
      xr: !!xrSession,
      head: [+head.x.toFixed(2), +head.y.toFixed(2), +head.z.toFixed(2)],
      hits, blocks, taken, baskets, shots, slapped, fps, simHz: Math.round(1 / simStep), render: renderer.info ? { calls: renderer.info.render.calls, tris: renderer.info.render.triangles } : null,
      fighters: fighters.map((f) => Object.assign(f.doll.state(), { body: f.body.state() })),
      ball: ball ? { pos: ball.rb.translation(), held: ballHeld } : null,
      whiffs: (hands.L.whiffs || 0) + (hands.R.whiffs || 0),
      combo: comboT > 0 ? comboN : 0,
      slow: +slowT.toFixed(2),
      grip: grip ? { part: grip.part, t: +grip.t.toFixed(2) } : null,
      grabCandidate: lastGrabCandidate,
      blood: { stains: blood.count(), landed: blood.landed() },
      last: lastEvent
    }),
    body: (i) => fighters[i || 0].body.state(),
    face: (i) => {
      const f = fighters[i || 0];
      return {
        spots: f.body.B.bruise.map((b) => ({
          zone: b.zone, amount: +b.amount.toFixed(2), deform: +b.deform.toFixed(2), hits: b.hits
        })),
        mesh: f.character && f.character.face ? f.character.face.state() : null
      };
    },
    // test hook: hit the same face spot `n` times
    faceHits: (i, n, zone) => {
      const f = fighters[i || 0];
      const h = f.doll.bodies.get('head').rb.translation();
      const at = {
        nose: { x: 0, y: 0.005, z: -0.10 }, cheek: { x: -0.06, y: -0.01, z: -0.08 },
        jaw: { x: 0.03, y: -0.06, z: -0.085 }, eyeR: { x: 0.045, y: 0.015, z: -0.095 }
      }[zone || 'cheek'];
      let last = null;
      for (let k = 0; k < (n || 4); k++) {
        last = damage(f, 'head', 24, { x: h.x + at.x, y: h.y + at.y, z: h.z + at.z },
          GLOVES ? 'glove' : 'knuckle', null);
      }
      return last;
    },
    sites: (i) => fighters[i || 0].body.B.sites.map((s) => ({ zone: s.zone, kind: s.kind, rate: +s.rate.toFixed(4), poured: +s.poured.toFixed(3) })),
    headHit: (i, g, surf) => {
      // test hook: a head impact that would read as `g` effective g on a surface
      const f = fighters[i || 0];
      const h = f.doll.bodies.get('head').rb.translation();
      const s = surf || 'concrete';
      const hardness = s === 'concrete' || s === 'asphalt' ? 2.6 : s === 'canvas' ? 0.35 : 1;
      const j = (g * 9.81 * 0.012 * 5) / hardness;
      return damage(f, 'head', j, { x: h.x - 0.02, y: h.y - 0.06, z: h.z - 0.09 }, s, null);
    },
    coat: (i, zone, depth) => fighters[i || 0].body.cut('head', zone || 'cheek', depth || 0.7),
    gripInfo: () => (grip ? { part: grip.part, label: grip.label, hand: grip.hand, second: grip.second ? grip.second.part : null } : null),
    // G6 / G9 / G10 probes: the named scenery, your twist rate, and the toss
    statics: () => ({ count: staticSurfaces.size, names: [...new Set([...staticSurfaces.values()].map(classifyStaticSurface))] }),
    yawRate: () => +yawRate.toFixed(2),
    twist: (i) => { const f = fighters[i || 0]; const hb = f.doll.bodies.get('head').rb; const hp = hb.translation(); return +coreTwist({ head, fist: hp, dir: { x: 0, y: 0, z: 1 }, yawRate }).toFixed(2); },
    toss: () => hipToss(0.016),
    setYawRate: (v) => { yawRate = +v || 0; return yawRate; },
    headSpd: (i) => +(fighters[i || 0].headSpd || 0).toFixed(2),
    // G6 probe: does the contact query work, and which surfaces does the head touch?
    headContacts: (i) => {
      const hb = fighters[i || 0].doll.bodies.get('head');
      const col = hb.rb.collider(0);
      let pairs = 0, named = [];
      if (!col) return { pairs, named, col: false };
      try {
        world.contactPairsWith(col, (other) => {
          pairs++;
          const s = other && staticSurfaces.get(other.handle);
          const n = s && classifyStaticSurface(s);
          if (n) named.push(n);
        });
      } catch (e) { return { pairs, named, col: true, err: String(e && e.message || e) }; }
      return { pairs, named, col: true };
    },
    // test only: throw the head at a wall, to prove a scenery impact reaches the brain
    headVel: (i, x, y, z) => {
      const hb = fighters[i || 0].doll.bodies.get('head').rb;
      hb.setLinvel({ x: +x || 0, y: +y || 0, z: +z || 0 }, true);
      return true;
    },
    hands: () => ['L', 'R'].map((k) => {
      const p = hands[k].rb.translation();
      const v = hands[k].rb.linvel();
      return { k, x: +p.x.toFixed(2), y: +p.y.toFixed(2), z: +p.z.toFixed(2), sp: +Math.hypot(v.x, v.y, v.z).toFixed(1) };
    }),
    setHand: (k, x, y, z) => {
      fake[k] = new THREE.Vector3(x, y, z);
      hands[k].target.copy(fake[k]);
    },
    headPos: (i) => fighters[i || 0].doll.bodies.get('head').rb.translation(),
    his: (id, i) => fighters[i || 0].doll.bodies.get(id).rb.translation(),
    place: () => { if (xrSession) placeFighters(); else flatPlace(); },
    swing: (i) => { const f = fighters[i || 0]; f.opp.next = 0; return startOppPunch(f); },
    turn: (a) => turnFighter(focusFighter(), a),
    slide: (d) => slideFighter(focusFighter(), d),
    grab: (k) => tryGrab(k || 'R'),
    release: (k) => releaseBall(k || 'R'),
    enterVR,
    ball: () => {
      if (!ball) return null;
      const p = ball.rb.translation(), v = ball.rb.linvel();
      return { x: +p.x.toFixed(2), y: +p.y.toFixed(2), z: +p.z.toFixed(2), sp: +Math.hypot(v.x, v.y, v.z).toFixed(2), held: ballHeld };
    },
    shootAt: (i, speed) => {
      if (!ball) return false;
      const f = fighters[i || 0];
      const c = f.doll.bodies.get('chest').rb.translation();
      const p = ball.rb.translation();
      const d = Math.hypot(c.x - p.x, c.y - p.y, c.z - p.z) || 1;
      ball.setHeld(false);
      ballHeld = null;
      const s = speed || 12;
      ball.rb.setLinvel({ x: (c.x - p.x) / d * s, y: (c.y - p.y) / d * s, z: (c.z - p.z) / d * s }, true);
      return true;
    },
    placeBallAt: (x, y, z) => { if (ball) { ball.setHeld(false); ballHeld = null; ball.place(x, y, z); } },
    placeAt: (i, x, z) => placeFighter(fighters[i || 0], x, z),
    bodies: (i) => fighters[i || 0].doll.list.map((b) => {
      const p = b.rb.translation(), v = b.rb.linvel();
      return {
        id: b.spec.id,
        p: [+p.x.toFixed(2), +p.y.toFixed(2), +p.z.toFixed(2)],
        v: [+v.x.toFixed(2), +v.y.toFixed(2), +v.z.toFixed(2)]
      };
    }),
    pose: (i) => ({ ...fighters[i || 0].doll.pose }),
    tick: (sec) => {
      const steps = Math.max(1, Math.round((sec || 0.1) / FIXED));
      for (let i = 0; i < steps; i++) {
        clock += FIXED;
        physics(FIXED);
      }
      syncVisuals(FIXED);
      drawHud(true);
      renderer.render(scene, camera);
    },
    setClosed: (k, v) => { setClose(k || 'R', v ? 1 : 0, 0); return hands[k || 'R'].closed; },
    // OWNER: prove the grip closes the hand without a headset. Feeds a fake trigger/grip
    // value through the same setClose() path the XR frame uses. Call with no args to clear.
    setFistTest: (k, trigger, grip) => {
      const key = k || 'R';
      if (trigger === undefined) { fistTest[key] = null; setClose(key, 0, 0); return hands[key].close; }
      fistTest[key] = { trigger: +trigger || 0, grip: +grip || 0 };
      setClose(key, fistTest[key].trigger, fistTest[key].grip);
      return { trigger: hands[key].trigger, grip: hands[key].gripAmt, gripClosed: hands[key].gripClosed, close: hands[key].close, closed: hands[key].closed };
    },
    handsDebug: () => ['L', 'R'].map((k) => {
      const h = hands[k];
      const src = sources[k];
      const gp = src && src.gamepad;
      const b = (i) => (gp && gp.buttons && gp.buttons[i] ? { pressed: !!gp.buttons[i].pressed, value: +(gp.buttons[i].value || 0).toFixed(2) } : null);
      return {
        k, trigger: +h.trigger.toFixed(2), grip: +h.gripAmt.toFixed(2), close: +h.close.toFixed(2),
        closed: h.closed, squeezeLatch: squeezeLatch[k], fake: fistTest[k],
        pad: gp ? { mapping: gp.mapping, buttons: (gp.buttons || []).length, b0: b(0), b1: b(1) } : null
      };
    }),
    handBones: (k) => (arms ? arms.boneInfo(k || 'R') : null),
    stretch: (i) => fighters[i || 0].doll.stretch(),
    cloth: (i) => (fighters[i || 0].character && fighters[i || 0].character.cloth
      ? fighters[i || 0].character.cloth.state() : null),
    walkInfo: () => ({ speed: +walk.speed.toFixed(2), phase: +walk.phase.toFixed(2) }),
    setHandQuat: (k, x, y, z, w) => { hands[k || 'R'].quat.set(x, y, z, w); },
    hud: (v) => { hudOn = !!v; hudShowT = 0; drawHud(true); return hudOn; },
    hudState: () => ({ on: hudOn, flash: +hudShowT.toFixed(2), visible: hud.sprite.visible }),
    // OWNER probes: the test bully and his forward attack cone
    bully: () => {
      const f = fighters.find((x) => x.bully);
      if (!f) return null;
      return {
        armor: f.armor, look: f.character && f.character.look, phase: f.doll.S.phase,
        pos: (() => { const p = f.doll.bodies.get('pelvis').rb.translation(); return [+p.x.toFixed(2), +p.y.toFixed(2), +p.z.toFixed(2)]; })(),
        body: f.body.state()
      };
    },
    cone: (i) => +facingCone(fighters[i || 0]).toFixed(3),
    facePlayer: (i, dt) => +facePlayer(fighters[i || 0], dt || 0.016).toFixed(2),
    hudToggle: () => { hudOn = !hudOn; hudShowT = 0; drawHud(true); return hudOn; },
    // test only: put the flat camera in front of his face, so a bruise can be seen
    faceCam: (i, dist, dy, side) => {
      const f = fighters[i || 0];
      const D = dist || 0.42, DY = dy || 0, SD = side || 0;
      const h = f.doll.bodies.get('head').rb.translation();
      const q = f.doll.bodies.get('head').rb.rotation();
      const fw = rotV(q, { x: 0, y: 0, z: -1 });
      camera.position.set(h.x + fw.x * D - fw.z * SD, h.y + 0.01 + DY, h.z + fw.z * D + fw.x * SD);
      camera.lookAt(h.x, h.y + DY, h.z);
      hud.sprite.visible = false;
      renderer.render(scene, camera);
      return { x: +h.x.toFixed(2), y: +h.y.toFixed(2), z: +h.z.toFixed(2) };
    },
    setCurl: (k, v) => { if (arms) arms.setHandCurl(k || 'R', v); return true; },
    // test only: put the flat camera anywhere, to look at a hand or a face
    cam: (x, y, z, tx, ty, tz) => {
      camera.position.set(x, y, z);
      camera.lookAt(tx, ty, tz);
      hud.sprite.visible = false;
      renderer.render(scene, camera);
      return true;
    },
    handInfo: () => ['L', 'R'].map((k) => {
      const h = hands[k];
      const p = h.rb.translation();
      const c = arms ? 1 : 0;
      return { k, closed: h.closed, close: +h.close.toFixed(2), trigger: +h.trigger.toFixed(2), grip: +h.gripAmt.toFixed(2), quat: [h.quat.x, h.quat.y, h.quat.z, h.quat.w],
        x: +p.x.toFixed(2), y: +p.y.toFixed(2), z: +p.z.toFixed(2), arms: c };
    }),
    slapped: () => slapped,
    sndStats: () => snd.stats(),
    talkState: (i) => (fighters[i || 0].talk ? fighters[i || 0].talk.state() : null),
    faceState: (i) => (fighters[i || 0].character && fighters[i || 0].character.face
      ? fighters[i || 0].character.face.state() : null)
  };
}
