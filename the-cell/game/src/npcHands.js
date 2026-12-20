// npcHands.js - the wobble campus SCHOOL hands on THE CELL's NPC (v18).
//
// v17 merged the school hand mesh into the skin as a rigid blob lying along the forearm
// (100 % forearm weight, fingers pointing at the elbow) - the "giant flipper" hands.
// v18 strips those triangles from npc_skin_solid.glb (work/v18_strip_skin_hands.py) and
// attaches the real school hand.glb here at runtime:
//   * same 16-bone hand model, same rigHand() / applyCurlTo() from the school game
//     (game/sandbox/phys/hands.js), same closed-fist curl, same 0.86 * stature scale,
//     same character.js hand-to-arm mount (ql -90 about X, yaw -/+90 about Y);
//   * mounted on the NPC's own hand bones (binding.bones.handL / handR), so the hands follow
//     the physics arms in stance, guard, punches, grabs and the ragdoll, and follow the
//     same bones the skin gives birth to;
//   * colour matched to the NPC skin tone (v17 paint.S = 0.80, 0.60, 0.478 sRGB).
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';

const FINGERS = ['index', 'middle', 'ring', 'pinky'];
// school boxing-fist curl (hands.js CURL) - the closed fist the school students wear
const CURL = {
  index: [1.27, 1.62, 0.22],
  middle: [1.22, 1.64, 0.22],
  ring: [1.16, 1.64, 0.22],
  pinky: [1.08, 1.64, 0.22]
};
const THUMB_FOLD = [0, 0, 0];
const THUMB_AIM = 1.0;
const HAND_SCALE = 0.9;          // rigHand's own trim (school hands.js)
const SCHOOL_SCALE = 0.95;       // school character.js uses 0.86 on its slim 0.9-stature students; the NPC is 0.9556 stature with thicker arms, so 0.95 gives a 17.9 cm adult hand
// NPC rest skin tone (the-cell/work/v17_paint.py S) - sRGB 0..1
const NPC_SKIN_SRGB = [0.80, 0.60, 0.4784];

const V = (THREE, x, y, z) => new THREE.Vector3(x, y, z);
const qTmp = () => new THREE.Quaternion();

function ownAxis(THREE, bone, axisWorld) {
  bone.updateWorldMatrix(true, false);
  const m = new THREE.Matrix3().setFromMatrix4(bone.matrixWorld);
  const det = m.determinant();
  const axis = axisWorld.clone().applyMatrix3(m.invert()).normalize();
  if (det < 0) axis.negate();
  return axis;
}

// school hands.js rigHand(): pivot at the wrist, fingers -Z, palm -Y, +X thumb side on the
// left hand; the right hand is the left model mirrored about its width axis.
function rigHand(THREE, model, side) {
  const root = new THREE.Group();
  const flip = new THREE.Group();
  const pivot = new THREE.Group();
  pivot.add(model);
  flip.add(pivot);
  root.add(flip);
  model.updateMatrixWorld(true);
  const bone = (n) => model.getObjectByName(n);
  const at = (n) => { const b = bone(n); return b ? b.getWorldPosition(new THREE.Vector3()) : null; };
  const wrist = at('hand_r');
  const fwd = at('middle_01_r').sub(wrist).normalize();
  const wide = at('index_01_r').sub(at('pinky_01_r')).normalize();
  const palm = new THREE.Vector3().crossVectors(fwd, wide).normalize();
  const edge = new THREE.Vector3().crossVectors(fwd, palm).normalize();
  const E = new THREE.Matrix4().makeBasis(fwd, palm, edge);
  const T = new THREE.Matrix4().makeBasis(V(THREE, 0, 0, -1), V(THREE, 0, -1, 0), V(THREE, -1, 0, 0));
  const pivotQ = new THREE.Quaternion().setFromRotationMatrix(
    new THREE.Matrix4().multiplyMatrices(T, E.transpose()));

  function chain(names) {
    const out = [];
    for (let i = 0; i < names.length; i++) {
      const b = bone(names[i]);
      if (!b) continue;
      const p0 = b.getWorldPosition(new THREE.Vector3());
      const next = names[i + 1] && bone(names[i + 1]);
      let p1;
      if (next) p1 = next.getWorldPosition(new THREE.Vector3());
      else if (i > 0) p1 = p0.clone().multiplyScalar(2).sub(bone(names[i - 1]).getWorldPosition(new THREE.Vector3()));
      else continue;
      const d = p1.sub(p0).normalize();
      const axisWorld = new THREE.Vector3().crossVectors(d, palm).normalize();
      out.push({ bone: b, rest: b.quaternion.clone(), axis: ownAxis(THREE, b, axisWorld) });
    }
    return out;
  }
  const chains = { thumb: chain(['thumb_01_r', 'thumb_02_r', 'thumb_03_r']) };
  for (const f of FINGERS) chains[f] = chain([f + '_01_r', f + '_02_r', f + '_03_r']);

  if (chains.thumb[0]) {
    const q = new THREE.Quaternion();
    for (const f of FINGERS) {
      const c = chains[f], a = CURL[f];
      for (let i = 0; i < c.length; i++)
        c[i].bone.quaternion.copy(c[i].rest).multiply(q.setFromAxisAngle(c[i].axis, a[i]));
    }
    model.updateMatrixWorld(true);
    const iMid = at('index_02_r').lerp(at('index_03_r'), 0.5);
    const mMid = at('middle_02_r').lerp(at('middle_03_r'), 0.5);
    const targets = [
      iMid.clone().addScaledVector(palm, 0.018).addScaledVector(wide, 0.026),
      iMid.clone().lerp(mMid, 0.55).addScaledVector(palm, 0.013),
      mMid.clone().addScaledVector(palm, 0.013).addScaledVector(wide, -0.006),
    ];
    const thumbNames = ['thumb_01_r', 'thumb_02_r', 'thumb_03_r'];
    for (let i = 0; i < chains.thumb.length && i < 3; i++) {
      const joint = chains.thumb[i];
      model.updateMatrixWorld(true);
      const p0 = joint.bone.getWorldPosition(new THREE.Vector3());
      let p1;
      if (i < 2) p1 = bone(thumbNames[i + 1]).getWorldPosition(new THREE.Vector3());
      else {
        const prev = bone(thumbNames[i - 1]).getWorldPosition(new THREE.Vector3());
        p1 = p0.clone().add(p0.clone().sub(prev));
      }
      const d0 = p1.sub(p0).normalize();
      const want = targets[i].sub(p0).normalize();
      const axisWorld = new THREE.Vector3().crossVectors(d0, want);
      const sin = axisWorld.length();
      if (sin < 1e-6) continue;
      axisWorld.divideScalar(sin);
      const angle = Math.atan2(sin, d0.dot(want)) * THUMB_AIM;
      joint.aim = { axis: ownAxis(THREE, joint.bone, axisWorld), angle };
      joint.bone.quaternion.copy(joint.rest).multiply(q.setFromAxisAngle(joint.aim.axis, joint.aim.angle));
    }
    for (const f of FINGERS) for (const c of chains[f]) c.bone.quaternion.copy(c.rest);
    for (const c of chains.thumb) c.bone.quaternion.copy(c.rest);
    model.updateMatrixWorld(true);
  }

  pivot.quaternion.copy(pivotQ);
  pivot.scale.setScalar(HAND_SCALE);
  pivot.position.copy(wrist).applyMatrix4(
    new THREE.Matrix4().compose(new THREE.Vector3(), pivot.quaternion, pivot.scale)).negate();
  if (side === 'R') flip.scale.x = -1;
  root.updateMatrixWorld(true);
  return { root, flip, pivot, chains };
}

function applyCurlTo(THREE, chains, curl) {
  const q = new THREE.Quaternion();
  for (const f of FINGERS) {
    const c = chains[f], a = CURL[f];
    for (let i = 0; i < c.length; i++)
      c[i].bone.quaternion.copy(c[i].rest).multiply(q.setFromAxisAngle(c[i].axis, a[i] * curl));
  }
  const t = chains.thumb;
  for (let i = 0; i < t.length; i++) {
    t[i].bone.quaternion.copy(t[i].rest);
    if (t[i].aim) t[i].bone.quaternion.multiply(q.setFromAxisAngle(t[i].aim.axis, t[i].aim.angle * curl));
    if (THUMB_FOLD[i]) t[i].bone.quaternion.multiply(q.setFromAxisAngle(t[i].axis, THUMB_FOLD[i] * curl));
  }
}

// Create the two school hands and mount them on the NPC hand bones.
//   actor  : NpcActor (binding.bones.handL / handR / farmL / farmR / chest)
//   gltf   : loaded school_hand.glb (hand.glb from the school game)
export function createSchoolHands(THREE, actor, gltf, opts = {}) {
  const curl = opts.curl == null ? 1 : opts.curl;
  const scale = (opts.scale || SCHOOL_SCALE) * (actor.rig.doll.stature || 0.9556);
  const parent = actor.root && actor.root.parent ? actor.root.parent : actor.scene;
  const group = new THREE.Group();
  group.name = 'NPC_SchoolHands';
  const skin = new THREE.Color().setRGB(NPC_SKIN_SRGB[0], NPC_SKIN_SRGB[1], NPC_SKIN_SRGB[2], THREE.SRGBColorSpace);
  const hands = {};
  for (const side of ['L', 'R']) {
    const model = cloneSkinned(gltf.scene);
    model.traverse((o) => {
      if (!o.isMesh) return;
      o.frustumCulled = false; o.castShadow = false; o.receiveShadow = false;
      const one = () => new THREE.MeshStandardMaterial({
        color: skin, roughness: 0.72, metalness: 0.0, side: THREE.DoubleSide
      });
      o.material = Array.isArray(o.material) ? o.material.map(one) : one(o.material);
    });
    // the NPC rig names its hand bones by its own side; the visible body has Left* at -X
    // (the viewer's left when he faces you), which is his anatomical right - the school
    // character.js does the same side swap: its asset is one left hand, the other is mirrored.
    const rig = rigHand(THREE, model, side === 'L' ? 'R' : 'L');
    applyCurlTo(THREE, rig.chains, curl);
    rig.root.scale.setScalar(scale);
    group.add(rig.root);
    hands[side] = rig;
  }
  parent.add(group);

  const _wrist = new THREE.Vector3(), _elbow = new THREE.Vector3(), _chest = new THREE.Vector3();
  const _D = new THREE.Vector3(), _P = new THREE.Vector3(), _X = new THREE.Vector3();
  const _Y = new THREE.Vector3(), _Z = new THREE.Vector3(), _M = new THREE.Matrix4();
  const _BQ = new THREE.Quaternion(), _BP = new THREE.Vector3(), _BS = new THREE.Vector3();
  // v19 dummy NPC: the dummy forearm joint is 25.3 cm long and sits in an A-pose, not on the
  // 16.7 cm combat-core farm bone. The hand mounts on the DUMMY wrist: the dummy rest joints
  // (baked coords: face -Z, anatomical left -X) are carried by the farm bone's physics delta.
  const DUMMY_ELBOW = { L: [-0.2408, 1.0729, 0.0], R: [0.2408, 1.0729, 0.0] };
  const DUMMY_WRIST = { L: [-0.2722, 0.8217, -0.0105], R: [0.2722, 0.8217, 0.0105] };
  const FARM_REST = { L: [0.1863, 0.9795, 0.0], R: [-0.1863, 0.9795, 0.0] };   // npc_rig_meta.json farmL / farmR
  function update() {
    const bones = actor.binding && actor.binding.bones;
    if (!bones) return;
    for (const side of ['L', 'R']) {
      const hb = bones['hand' + side], fb = bones['farm' + side], cb = bones.chest;
      if (!hb || !fb) continue;
      // farm bone world = physics delta of the core forearm body (rest rotation identity)
      fb.updateWorldMatrix(true, false);
      fb.matrixWorld.decompose(_BP, _BQ, _BS);
      // core Left* bones sit at +X and drive the dummy anatomical-right joints and vice versa (v19 bake)
      const DK = side === 'L' ? 'R' : 'L';
      const W = DUMMY_WRIST[DK], E = DUMMY_ELBOW[DK], FR = FARM_REST[side];
      _D.set(W[0] - E[0], W[1] - E[1], W[2] - E[2]).applyQuaternion(_BQ).normalize();   // down the dummy forearm
      _wrist.set(W[0] - FR[0], W[1] - FR[1], W[2] - FR[2]).applyQuaternion(_BQ).add(_BP);
      fb.getWorldPosition(_elbow);
      if (cb) cb.getWorldPosition(_chest); else _chest.copy(_wrist);
      // palm faces the body: inward reference = chest - wrist, orthogonal to the arm
      _P.subVectors(_chest, _wrist);
      _P.addScaledVector(_D, -_P.dot(_D));
      if (_P.lengthSq() < 1e-8) _P.set(side === 'L' ? 1 : -1, 0, 0).addScaledVector(_D, -(side === 'L' ? 1 : -1) * 0);
      _P.normalize();
      _X.crossVectors(_P, _D).normalize();      // thumb axis (image of model +X)
      _Y.copy(_P).negate();                      // model +Y = back of hand
      _Z.copy(_D).negate();                      // model +Z = toward the wrist
      _M.makeBasis(_X, _Y, _Z);
      const root = hands[side].root;
      root.quaternion.setFromRotationMatrix(_M);
      root.position.copy(_wrist).addScaledVector(_D, -0.014);   // wrist sits just inside the forearm sleeve
    }
    group.updateMatrixWorld(true);
  }
  update();

  function summary() {
    const out = { scale: +scale.toFixed(3), curl, hands: {} };
    for (const side of ['L', 'R']) {
      const r = hands[side].root;
      const p = r.getWorldPosition(new THREE.Vector3());
      let tris = 0, meshes = 0;
      r.traverse((o) => { if (o.isMesh) { meshes++; tris += o.geometry.index ? o.geometry.index.count / 3 : o.geometry.attributes.position.count / 3; } });
      out.hands[side] = { bone: 'hand' + side, pos: [+p.x.toFixed(3), +p.y.toFixed(3), +p.z.toFixed(3)], meshes, tris: Math.round(tris) };
    }
    return out;
  }
  return { group, hands, update, summary };
}
