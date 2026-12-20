// =====================================================================================
// hands.js - the player's own two hands.
//
// The model is a real anatomical hand: CC0, MakeHuman skin, wrist included, 16 finger and
// hand bones ("posable anatomical right hand" from the Innerscene parts library).
//
// WHAT THE FILE ACTUALLY CONTAINS (measured from build/assets/hand.glb by
// test/hand_glb.mjs, in the space the model renders in):
//   wrist (2.2, 5.5, -1.3) cm, middle knuckle at z -12.3 cm: the fingers point -Z.
//   index knuckle at x +7.05, pinky knuckle at x -0.09: the four fingers spread along X.
//   the middle and ring knuckles sit 5 mm HIGHER (+Y) than the index and pinky ones: the
//   knuckle arch of a hand points out of the BACK of the hand, so +Y is the back.
//   the finger joints drop from y 6.5 to 4.7 along the chain: the fingers flex toward -Y,
//   which is the palm side.
//   the thumb sits on the +X side, past the index, and its tip drops to y 1.8 (-Y, palm
//   side): a thumb flexed across the palm. A right hand with the palm to -Y has its thumb
//   at -X, so despite the _r bone names this model is a LEFT hand.
//   The model's own root node has a negative-determinant scale (-0.96, -0.93, -1.10), so
//   the mesh is mirrored once more on the way in. Every axis below is corrected for that.
//
// So: the clean, unmirrored model IS the left hand, and the right hand is its mirror about
// the width axis. The old code had this backwards (it mirrored the left), and it read the
// palm normal as the back of the hand, which rolled the model 180 degrees: that is why the
// hands felt swapped and the thumbs sat on the wrong edge.
// =====================================================================================
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { makeGlove } from './glove.js';

const FINGERS = ['index', 'middle', 'ring', 'pinky'];

// BOXING FIST (owner spec, Dec 15 - supersedes every earlier fist): fingertips
// into the CENTER of the palm, thumb OUTSIDE across the middle phalanges of
// index+middle, lead (index+middle) knuckles FLAT, wrist straight.
// How the numbers get there, measured on this model (rest pose already flexed
// 17-33deg at MCP, so curl below is ADDED flexion):
// - MCP is set per finger so every proximal phalanx ends vertical (MCP->PIP
//   dz ~ 0): the proximal fronts form one flat striking plane instead of the
//   old staircase (MCP 80-85deg tipped the proximals back, PIP z stair-stepped
//   -10.2/-9.3/-8.5/-7.3). Index curls most, pinky least, because the rest
//   pose has it the other way round.
// - PIP ~94deg folds the middle phalanges back toward the palm; DIP is SMALL
//   on purpose: textbook DIP 50-65deg drives the fingertips up INTO the palm
//   volume (measured mesh tips at y~0, buried dorsal of the palm surface and
//   invisible from the palm side). With DIP ~13deg the distal segments lie
//   along the palm pointing wrist-ward and the mesh fingertips land ON the
//   palm surface at its centre (y -1.1..-1.7, z -4.3..-6.3 cm, wrist origin).
// - Thumb placement is per-joint aim at targets measured in the CURLED pose
//   (see rigHand): outside the fist, across index+middle, tip over the middle
//   finger, never over the knuckles and never tucked inside the palm.
// - Wrist: no wrist/hand bone is bent by the curl at all (applyCurlTo touches
//   finger+thumb chains only), so the back of the hand stays in line with the
//   forearm axis the controller gives it.
// Verified by test/hand_fist_test.mjs (mesh fingertips, thumb, flat plane,
// wrist) + test/hand_rig_test.mjs (clearances, mirror), seen in
// test/hand_fist_render.mjs (knuckles / palm / side, both hands).
const CURL = {
  index: [1.27, 1.62, 0.22],   // 73 / 93 / 13 deg
  middle: [1.22, 1.64, 0.22],  // 70 / 94 / 13 deg
  ring: [1.16, 1.64, 0.22],    // 66 / 94 / 13 deg
  pinky: [1.08, 1.64, 0.22]    // 62 / 94 / 13 deg
};
const THUMB_FOLD = [0, 0, 0];   // placement is by per-joint aim (below), not hinge fold
const THUMB_AIM = 1.0;

// The asset is a large adult hand (17 cm from wrist to middle fingertip). Trimmed just
// enough that the hand in the headset reads as your own hand and not a big one.
const HAND_SCALE = 0.9;
const PLAYER_GLOVE_R = 0.094;

const V = (THREE, x, y, z) => new THREE.Vector3(x, y, z);

// A bone's local quaternion is measured in its PARENT's frame, and three multiplies a
// quaternion on the right in the bone's OWN frame. So every hinge axis below is turned
// into the bone's own frame, and the model's mirrored root flips the turn direction.
function ownAxis(THREE, bone, axisWorld) {
  bone.updateWorldMatrix(true, false);
  const m = new THREE.Matrix3().setFromMatrix4(bone.matrixWorld);
  const det = m.determinant();
  const axis = axisWorld.clone().applyMatrix3(m.invert()).normalize();
  if (det < 0) axis.negate();
  return axis;
}

// build the pivot (the hand frame) and the joint chains for one side. `model` is a whole
// cloned gltf scene, and its pivot has not been touched yet when the chains are measured.
export function rigHand(THREE, model, side) {
  const root = new THREE.Group();      // moved to the wrist every frame
  const flip = new THREE.Group();      // mirrors the right hand about the hand's width axis
  const pivot = new THREE.Group();     // turns the model into a VR hand
  pivot.add(model);
  flip.add(pivot);
  root.add(flip);
  model.updateMatrixWorld(true);       // the pivot is identity: world space == model space

  const bone = (n) => model.getObjectByName(n);
  const at = (n) => {
    const b = bone(n);
    return b ? b.getWorldPosition(new THREE.Vector3()) : null;
  };

  const wrist = at('hand_r');
  const fwd = at('middle_01_r').sub(wrist).normalize();
  const wide = at('index_01_r').sub(at('pinky_01_r')).normalize();
  const palm = new THREE.Vector3().crossVectors(fwd, wide).normalize();   // measured -Y
  const edge = new THREE.Vector3().crossVectors(fwd, palm).normalize();

  // turn the hand so the fingers point -Z and the palm faces -Y (a controller hand).
  // The pivot stays at identity while the joints are measured, so their world matrices
  // are the model's own space.
  const E = new THREE.Matrix4().makeBasis(fwd, palm, edge);
  const T = new THREE.Matrix4().makeBasis(V(THREE, 0, 0, -1), V(THREE, 0, -1, 0), V(THREE, -1, 0, 0));
  const pivotQ = new THREE.Quaternion().setFromRotationMatrix(
    new THREE.Matrix4().multiplyMatrices(T, E.transpose()));

  // ---- joints, measured in model space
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
      // the hinge that bends this joint toward the palm: d turned by +angle around d x palm
      const axisWorld = new THREE.Vector3().crossVectors(d, palm).normalize();
      out.push({ bone: b, rest: b.quaternion.clone(), axis: ownAxis(THREE, b, axisWorld) });
    }
    return out;
  }

  const chains = { thumb: chain(['thumb_01_r', 'thumb_02_r', 'thumb_03_r']) };
  for (const f of FINGERS) chains[f] = chain([f + '_01_r', f + '_02_r', f + '_03_r']);

  // The thumb starts half opposed, so a plain curl folds it in front of the fingers but
  // not across them. Aim its metacarpal at a point BESIDE the index instead: the radial
  // side, where a real fist's thumb rests along the curled index (ASL "A"). The old
  // target sat on the palm side of the index middle joint, which dragged the thumb
  // over the knuckles - the crushed look the owner rejected. `wide` points from pinky
  // to index, so +wide from the index is the radial/outside edge. Measured, not guessed.
  if (chains.thumb[0]) {
    // Thumb placement by per-joint AIM, targets measured in the CURLED pose.
    // The old code aimed only the metacarpal, at the OPEN index/middle joints
    // (beyond the knuckles), so when the fingers curled away the thumb ended
    // in empty space in front of the knuckles at dorsal height; and a hinge
    // fold alone dives palm-ward, never across. A boxing thumb lies OUTSIDE
    // the fist, across the palm-side surface of the index+middle MIDDLE
    // phalanges: metacarpal beside the index, proximal segment crossing the
    // index, tip ending over the middle finger. Pose fingers closed, measure
    // the middle-phalanx midpoints, offset palm-ward (outside that surface),
    // then aim each thumb joint at its target in sequence (simulating the
    // previous joints' aims so each axis is measured in the posed frame).
    // Everything restored to rest afterwards.
    const q = new THREE.Quaternion();
    for (const f of FINGERS) {
      const c = chains[f], a = CURL[f];
      for (let i = 0; i < c.length; i++)
        c[i].bone.quaternion.copy(c[i].rest)
          .multiply(q.setFromAxisAngle(c[i].axis, a[i]));
    }
    model.updateMatrixWorld(true);
    const iMid = at('index_02_r').lerp(at('index_03_r'), 0.5);
    const mMid = at('middle_02_r').lerp(at('middle_03_r'), 0.5);
    const targets = [
      // metacarpal -> thumb MCP beside/below the index proximal segment
      iMid.clone().addScaledVector(palm, 0.018).addScaledVector(wide, 0.026),
      // proximal -> thumb IP across the index/middle boundary, on the surface
      iMid.clone().lerp(mMid, 0.55).addScaledVector(palm, 0.013),
      // distal -> tip over the middle finger, toward the ring side
      mMid.clone().addScaledVector(palm, 0.013).addScaledVector(wide, -0.006),
    ];
    const thumbNames = ['thumb_01_r', 'thumb_02_r', 'thumb_03_r'];
    for (let i = 0; i < chains.thumb.length && i < 3; i++) {
      const joint = chains.thumb[i];
      model.updateMatrixWorld(true);
      const p0 = joint.bone.getWorldPosition(new THREE.Vector3());
      // current direction of this segment: toward next joint, or for the
      // distal segment extrapolate the previous segment's direction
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
      // simulate this aim so the next joint is measured in the posed frame
      joint.bone.quaternion.copy(joint.rest)
        .multiply(q.setFromAxisAngle(joint.aim.axis, joint.aim.angle));
    }
    for (const f of FINGERS)
      for (const c of chains[f]) c.bone.quaternion.copy(c.rest);
    for (const c of chains.thumb) c.bone.quaternion.copy(c.rest);
    model.updateMatrixWorld(true);
  }

  // the asset is one left hand: the right hand is its mirror. The mirror goes outside the
  // pivot, where +X is the hand's own width axis (fingers -Z, palm -Y), so it mirrors the
  // hand about its own plane and not about the model file's X. The wrist is the pivot
  // origin, so the mirror leaves it where it is.
  pivot.quaternion.copy(pivotQ);
  pivot.scale.setScalar(HAND_SCALE);
  pivot.position.copy(wrist).applyMatrix4(
    new THREE.Matrix4().compose(new THREE.Vector3(), pivot.quaternion, pivot.scale)).negate();
  if (side === 'R') flip.scale.x = -1;
  root.updateMatrixWorld(true);

  return { root, flip, pivot, chains };
}

// curl 0 = flat hand, 1 = fist. Every axis is fixed in its own bone's frame, so a joint
// keeps its hinge while the joints above it bend.
export function applyCurlTo(THREE, chains, curl) {
  const q = new THREE.Quaternion();
  for (const f of FINGERS) {
    const c = chains[f];
    const a = CURL[f];
    for (let i = 0; i < c.length; i++) {
      c[i].bone.quaternion.copy(c[i].rest)
        .multiply(q.setFromAxisAngle(c[i].axis, a[i] * curl));
    }
  }
  const t = chains.thumb;
  for (let i = 0; i < t.length; i++) {
    t[i].bone.quaternion.copy(t[i].rest);
    if (t[i].aim) t[i].bone.quaternion.multiply(q.setFromAxisAngle(t[i].aim.axis, t[i].aim.angle * curl));
    if (THUMB_FOLD[i]) t[i].bone.quaternion.multiply(q.setFromAxisAngle(t[i].axis, THUMB_FOLD[i] * curl));
  }
}

export async function loadHandModel(THREE, GLTFLoader, url) {
  const gltf = await new GLTFLoader().loadAsync(url);
  const group = new THREE.Group();
  const hands = {};

  for (const key of ['L', 'R']) {
    const model = cloneSkinned(gltf.scene);
    model.traverse((o) => {
      if (!o.isMesh) return;
      o.frustumCulled = false;
      o.castShadow = false;
      o.receiveShadow = false;
      const one = (m) => {
        const c = m.clone();
        c.roughness = 0.5;
        c.metalness = 0;
        c.side = THREE.DoubleSide;
        return c;
      };
      o.material = Array.isArray(o.material) ? o.material.map(one) : one(o.material);
    });

    const rig = rigHand(THREE, model, key);
    group.add(rig.root);

    // a boxing glove covers the hand when the ring calls for it
    // FIX: your gloves read as too small in the headset; 20% bigger pad (7.8 -> 9.4 cm).
    // The wrist and the pad centre stay where they were, so the hit point is unchanged.
    const glove = makeGlove(THREE, {
      color: 0x8f1621,
      side: key === 'L' ? 1 : -1,     // the thumb sits at +X on the left hand
      radius: PLAYER_GLOVE_R
    });
    glove.visible = false;
    rig.root.add(glove);

    hands[key] = { root: rig.root, chains: rig.chains, curl: 0, glove, model };

    // BLOOD ON THE HAND: keep the meshes the blood has to land on. The bare hand is a
    // skinned mesh; the glove is a set of plain meshes. See paintBloodMesh() below.
    const surf = { root: rig.root, model, glove, skinned: [], gloveMeshes: [], patches: [], mat: null };
    model.traverse((o) => { if (o.isSkinnedMesh) surf.skinned.push(o); });
    glove.traverse((o) => { if (o.isMesh) surf.gloveMeshes.push(o); });
    surfaces[key] = surf;
  }

  // pos = wrist, quat = the controller's grip orientation, closed = 0 open .. 1 fist
  function setHand(key, pos, quat, closed, dt) {
    const h = hands[key];
    if (!h) return;
    if (h.glove.visible) h.curl = 1;
    const want = Math.max(0, Math.min(1, closed));
    h.curl += (want - h.curl) * Math.min(1, (dt || 0.016) * 20);
    if (Math.abs(h.curl - want) < 0.004) h.curl = want;
    applyCurlTo(THREE, h.chains, h.curl);
    h.root.position.copy(pos);
    h.root.quaternion.copy(quat);
  }

  function setGlove(key, on) {
    const h = hands[key];
    if (!h) return;
    h.glove.visible = !!on;
    h.model.visible = !on;
  }

  function setCurlNow(key, c) {
    const h = hands[key];
    if (!h) return;
    h.curl = Math.max(0, Math.min(1, c));
    applyCurlTo(THREE, h.chains, h.curl);
  }

  function boneInfo(key) {
    const h = hands[key];
    if (!h) return null;
    const out = { curl: +h.curl.toFixed(3), bones: [] };
    for (const f of Object.keys(h.chains)) {
      for (const c of h.chains[f]) {
        const p = c.bone.getWorldPosition(new THREE.Vector3());
        out.bones.push({ n: c.bone.name, p: [+p.x.toFixed(3), +p.y.toFixed(3), +p.z.toFixed(3)] });
      }
    }
    return out;
  }

  return { group, setHand, setCurlNow, setGlove, boneInfo, hands };
}

// =====================================================================================
// BLOOD ON THE HAND
//
// OWNER BUG: the blood on the knuckles floated off the hand (there was visible air
// between the skin and the blood). The old mark was a guessed ellipsoid cap of radius
// 5.2 cm placed at the WRIST, and the real knuckles are about 11 cm in front of the
// wrist, so the mark hung in space. A guessed shape can never be trusted to sit on a
// curved, posed, skinned hand.
//
// This paints the blood with the hand's OWN triangles: the geometry around the hit point
// is found, and the patch is a second mesh that shares those vertex attributes, the same
// skeleton and the same bind matrix. Every vertex of the blood is a vertex of the skin,
// so the gap is exactly zero, and it skins with the same bones, so it follows the fingers
// and the wrist. The glove is handled the same way with its own meshes.
// =====================================================================================
const surfaces = { L: null, R: null };
const MAX_PATCHES = 8;

// where each vertex of a (skinned or plain) mesh really is in the world
function posedWorldVertices(THREE, mesh) {
  const g = mesh.geometry;
  const p = g && g.attributes && g.attributes.position;
  if (!p) return null;
  const skinned = !!(mesh.isSkinnedMesh && mesh.skeleton);
  if (skinned) mesh.skeleton.update();
  const out = new Array(p.count);
  const v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    if (skinned) mesh.applyBoneTransform(i, v);
    v.applyMatrix4(mesh.matrixWorld);
    out[i] = [v.x, v.y, v.z];
  }
  return out;
}

function bloodMaterial(THREE) {
  // vertex colours carry the radial gradient (dark wet centre -> thin red edge);
  // the patch triangles are subdivided so the edge is smooth, not pixelated blocks
  return new THREE.MeshBasicMaterial({
    color: 0xffffff, vertexColors: true, transparent: true, opacity: 0.94, depthWrite: false,
    polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3,
    side: THREE.DoubleSide
  });
}

// Build a blood patch out of `mesh`'s own triangles around a world point.
// Returns the patch mesh, or null when the point is not on this mesh (the caller then
// adds nothing: floating blood is worse than no blood).
export function paintBloodMesh(THREE, mesh, worldPoint, radius, material) {
  const g = mesh && mesh.geometry;
  if (!g || !mesh.parent || !worldPoint) return null;
  const n = g.attributes.position.count;
  const world = posedWorldVertices(THREE, mesh);
  if (!world) return null;
  const px = worldPoint.x, py = worldPoint.y, pz = worldPoint.z;
  let bi = -1, bd = Infinity;
  for (let i = 0; i < n; i++) {
    const w = world[i];
    const d = (w[0] - px) ** 2 + (w[1] - py) ** 2 + (w[2] - pz) ** 2;
    if (d < bd) { bd = d; bi = i; }
  }
  if (bi < 0) return null;
  // the nearest point of the SKIN is the patch centre, so the mark always lands on the
  // surface and never in the air beside it
  const reach = radius + 0.03;
  if (bd > reach * reach) return null;
  const src = g.index ? g.index.array : null;
  const tris = src ? src.length / 3 : Math.floor(n / 3);
  // pick whole triangles by their own centre, so a coarse mesh (a glove is only ~140
  // vertices) still gets a patch, and a fine one (the hand) gets a smooth one
  const r2 = radius * radius;
  const keep = [];
  let nearTri = -1, nearD = Infinity;
  for (let t = 0; t < tris; t++) {
    const a = src ? src[t * 3] : t * 3;
    const b = src ? src[t * 3 + 1] : t * 3 + 1;
    const c = src ? src[t * 3 + 2] : t * 3 + 2;
    const gx = (world[a][0] + world[b][0] + world[c][0]) / 3 - px;
    const gy = (world[a][1] + world[b][1] + world[c][1]) / 3 - py;
    const gz = (world[a][2] + world[b][2] + world[c][2]) / 3 - pz;
    const d2 = gx * gx + gy * gy + gz * gz;
    if (d2 < nearD) { nearD = d2; nearTri = t; }
    if (d2 <= r2) keep.push(a, b, c);
  }
  // a coarse mesh (a glove is about 140 vertices, so one triangle is 2 cm wide) may have
  // no triangle centre inside the radius: widen the mark until it is a visible patch, and
  // if even that finds nothing, the nearest triangle is still ON the surface, which is the
  // whole point
  if (keep.length < 3) {
    const wide = (radius * 2.5) ** 2;
    for (let t = 0; t < tris; t++) {
      const a = src ? src[t * 3] : t * 3;
      const b = src ? src[t * 3 + 1] : t * 3 + 1;
      const c = src ? src[t * 3 + 2] : t * 3 + 2;
      const gx = (world[a][0] + world[b][0] + world[c][0]) / 3 - px;
      const gy = (world[a][1] + world[b][1] + world[c][1]) / 3 - py;
      const gz = (world[a][2] + world[b][2] + world[c][2]) / 3 - pz;
      if (gx * gx + gy * gy + gz * gz <= wide) keep.push(a, b, c);
    }
  }
  if (keep.length < 3 && nearTri >= 0) {
    keep.length = 0;
    keep.push(src ? src[nearTri * 3] : nearTri * 3, src ? src[nearTri * 3 + 1] : nearTri * 3 + 1, src ? src[nearTri * 3 + 2] : nearTri * 3 + 2);
  }
  if (keep.length < 3) return null;
  // FIX pixelated hand blood: whole flat triangles at full opacity read as red
  // blocks, worst on the coarse glove. Subdivide each kept triangle twice
  // (16 sub-triangles), keep only sub-triangles inside the radius, and colour
  // vertices by radial falloff - dark wet centre, thin bright edge. Positions are
  // interpolated from the skin's own vertices (bind space), skin weights merged
  // and renormalised, so the patch still skins exactly with the hand.
  const P = g.attributes.position, N = g.attributes.normal;
  const SI = g.attributes.skinIndex, SW = g.attributes.skinWeight;
  const pos = [], nor = [], col = [], sIdx = [], sWgt = [];
  const centre = [world[bi][0], world[bi][1], world[bi][2]];
  const vert = (a, b, t) => {
    // interpolated bind-space vertex between skin verts a and b (t 0..1), with
    // world position for the radius/gradient test
    const mix = (arr, i, item) => arr.getComponent(a, i) + (arr.getComponent(b, i) - arr.getComponent(a, i)) * t;
    return {
      p: [mix(P, 0, 3), mix(P, 1, 3), mix(P, 2, 3)],
      n: N ? [mix(N, 0, 3), mix(N, 1, 3), mix(N, 2, 3)] : [0, 1, 0],
      w: [world[a][0] + (world[b][0] - world[a][0]) * t,
          world[a][1] + (world[b][1] - world[a][1]) * t,
          world[a][2] + (world[b][2] - world[a][2]) * t],
      a, b, t
    };
  };
  const pushVert = (v) => {
    pos.push(v.p[0], v.p[1], v.p[2]);
    const nl = Math.hypot(v.n[0], v.n[1], v.n[2]) || 1;
    nor.push(v.n[0] / nl, v.n[1] / nl, v.n[2] / nl);
    const d = Math.hypot(v.w[0] - centre[0], v.w[1] - centre[1], v.w[2] - centre[2]);
    const f = Math.max(0, Math.min(1, 1 - d / (radius * 1.15)));
    const s = f * f * (3 - 2 * f);
    // centre near-black wet blood -> edge thin bright red (alpha is global; the
    // colour gradient + fine edge is what removes the blocky read)
    col.push(0.55 - 0.28 * s, 0.10 - 0.075 * s, 0.09 - 0.06 * s);
    if (SI && SW) {
      const bones = new Map();
      for (const [vi, k] of [[v.a, 1 - v.t], [v.b, v.t]]) {
        for (let j = 0; j < 4; j++) {
          const bone = SI.getComponent(vi, j), w = SW.getComponent(vi, j) * k;
          if (w > 0) bones.set(bone, (bones.get(bone) || 0) + w);
        }
      }
      const top = [...bones.entries()].sort((x, y) => y[1] - x[1]).slice(0, 4);
      let sum = 0; for (const [, w] of top) sum += w;
      for (let j = 0; j < 4; j++) {
        sIdx.push(top[j] ? top[j][0] : 0);
        sWgt.push(top[j] && sum > 0 ? top[j][1] / sum : 0);
      }
    }
  };
  const mid = (u, v) => ({
    p: [(u.p[0] + v.p[0]) / 2, (u.p[1] + v.p[1]) / 2, (u.p[2] + v.p[2]) / 2],
    n: [(u.n[0] + v.n[0]) / 2, (u.n[1] + v.n[1]) / 2, (u.n[2] + v.n[2]) / 2],
    w: [(u.w[0] + v.w[0]) / 2, (u.w[1] + v.w[1]) / 2, (u.w[2] + v.w[2]) / 2],
    a: u.a, b: v.a, t: 0.5   // skin blend approximated from the parent corners
  });
  function subTri(u, v, w, depth) {
    const cx = (u.w[0] + v.w[0] + w.w[0]) / 3, cy = (u.w[1] + v.w[1] + w.w[1]) / 3, cz = (u.w[2] + v.w[2] + w.w[2]) / 3;
    const d = Math.hypot(cx - centre[0], cy - centre[1], cz - centre[2]);
    if (depth === 0) {
      if (d > radius * 1.12) return;
      pushVert(u); pushVert(v); pushVert(w);
      return;
    }
    if (d > radius * 1.6) return;                    // wholly outside: prune
    const uv = mid(u, v), vw = mid(v, w), wu = mid(w, u);
    subTri(u, uv, wu, depth - 1);
    subTri(uv, v, vw, depth - 1);
    subTri(wu, vw, w, depth - 1);
    subTri(uv, vw, wu, depth - 1);
  }
  for (let i = 0; i < keep.length; i += 3) {
    subTri(vert(keep[i], keep[i], 0), vert(keep[i + 1], keep[i + 1], 0), vert(keep[i + 2], keep[i + 2], 0), 2);
  }
  if (pos.length < 9) return null;
  const sub = new THREE.BufferGeometry();
  sub.setIndex(Array.from({ length: pos.length / 3 }, (_, i) => i));
  sub.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  sub.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  sub.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  if (SI && SW) {
    sub.setAttribute('skinIndex', new THREE.BufferAttribute(new Uint16Array(sIdx), 4));
    sub.setAttribute('skinWeight', new THREE.Float32BufferAttribute(sWgt, 4));
  }
  const m = mesh.isSkinnedMesh ? new THREE.SkinnedMesh(sub, material) : new THREE.Mesh(sub, material);
  m.position.copy(mesh.position);
  m.quaternion.copy(mesh.quaternion);
  m.scale.copy(mesh.scale);
  m.frustumCulled = false;
  m.renderOrder = 3;
  if (mesh.isSkinnedMesh) { m.bindMode = mesh.bindMode; m.bind(mesh.skeleton, mesh.bindMatrix); }
  mesh.parent.add(m);
  m.userData.bloodOnHand = true;
  return m;
}

// the meshes the game should paint on right now: the glove when it is visible, else the
// bare hand
export function handBloodTargets(k) {
  const s = surfaces[k];
  if (!s) return null;
  return (s.glove && s.glove.visible) ? s.gloveMeshes : s.skinned;
}

// Paint the blood a punch left on this hand, at a world contact point.
// Returns true when a patch was made. The amount 0..1 grows the patch.
export function addHandBlood(THREE, k, point, dir, amount = 0.3) {
  const s = surfaces[k];
  const list = handBloodTargets(k);
  if (!s || !list || !list.length || !point) return false;
  s.root.updateMatrixWorld(true);
  if (!s.mat) s.mat = bloodMaterial(THREE);
  const a = Math.max(0, Math.min(1, amount));
  // a knuckle mark about 1 to 2.4 cm across, which is what a split knuckle looks like
  const radius = 0.010 + 0.014 * a;
  for (const mesh of list) {
    const made = paintBloodMesh(THREE, mesh, point, radius, s.mat);
    if (!made) continue;
    s.patches.push(made);
    while (s.patches.length > MAX_PATCHES) {
      const old = s.patches.shift();
      if (old && old.parent) old.parent.remove(old);
    }
    return true;
  }
  return false;
}

export function handBloodPatches(k) {
  return surfaces[k] ? surfaces[k].patches.length : 0;
}

export function clearHandBlood(k) {
  const s = surfaces[k];
  if (!s) return;
  for (const m of s.patches) if (m.parent) m.parent.remove(m);
  s.patches.length = 0;
}

// for a test or the debug HUD: the real bare-hand mesh
const surfaces2 = surfaces;
export function handSurfaceMesh(k) {
  const s = surfaces2[k];
  return s ? s.skinned[0] || null : null;
}
