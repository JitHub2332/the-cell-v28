// =====================================================================================
// character.js - put a real clothed human mesh on the ragdoll.
//
// The asset (Mint "Hacker in Black Hoodie", CC0 1.0) is a static mesh, so this builds
// a 15-bone skin for it: every vertex gets weights from its distance to the physics
// bodies' capsules, in the rest pose. Each frame the bone matrices are copied from the
// bodies, so the mesh bends at the joints and follows the simulation.
// =====================================================================================

import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { rigHand, applyCurlTo } from './hands.js';
import { DecalGeometry } from 'three/examples/jsm/geometries/DecalGeometry.js';
import { bruiseTint } from './combat.js';

// Secondary (spring) body motion amplitudes. Adult women: authored GLB
// wobbleBounce (0.55-1.18). Strong men (jock/bully builds): slight muscle
// lag only, 0.25-0.35. Nerds / lean / average men: 0 (none).
export const MUSCLE_SECONDARY_AMP = { russ: 0.35, cole: 0.33, dre: 0.30, billy: 0.28 };
export function secondaryAmpFor(student, extras = {}) {
  if (extras.wobbleAdultFemale)
    return { amp: extras.wobbleBounce ?? (extras.wobbleCurvy ? 1 : 0.55), muscle: false };
  // Authored GLB flag is authoritative once present (post-rebuild GLBs):
  // wobbleMuscle false means none, even if the roster fallback would add it.
  if ('wobbleMuscle' in extras)
    return { amp: extras.wobbleMuscle ? Math.min(0.35, extras.wobbleBounce ?? 0.30) : 0, muscle: true };
  // Pre-rebuild GLBs carry no muscle flag: fall back to the roster build.
  if (!student || student.sex !== 'm') return { amp: 0, muscle: true };
  const amp = MUSCLE_SECONDARY_AMP[student.id]
    ?? (student.build === 'muscular' ? 0.34 : student.clique === 'jock' ? 0.30 : 0);
  return { amp, muscle: true };
}

// loadCharacter never leaves the fighter invisible: if the GLB is missing or broken, a
// simple procedural man stands in (same interface), and the console says why.
export async function loadCharacter(THREE, GLTFLoader, url, doll, opts = {}) {
  try {
    return await loadCharacterGLB(THREE, GLTFLoader, url, doll, opts);
  } catch (e) {
    console.warn('character mesh failed, using the procedural stand-in:', e && e.message);
    return makeProceduralCharacter(THREE, doll, opts);
  }
}

const gltfCache = new Map();
async function loadCharacterGLB(THREE, GLTFLoader, url, doll, opts = {}) {
  // FIX invisible yard fighters: the same 1.5 MB / three-2048px-texture GLB was
  // fetched and decoded once per fighter (and again on every height rebuild),
  // leaving only blob shadows while it loaded. Parse once per URL and reuse;
  // buildCharacter clones the geometry and material before mutating either.
  if (!gltfCache.has(url)) {
    const loader = new GLTFLoader();
    gltfCache.set(url, loader.loadAsync(url).catch((e) => { gltfCache.delete(url); throw e; }));
  }
  const gltf = await gltfCache.get(url);
  return buildCharacter(THREE, gltf, doll, opts, url);
}

// shared by the GLB and the procedural stand-in: skin one mesh to the physics bodies
function buildCharacter(THREE, gltf, doll, opts = {}, url = 'mesh') {

  // one merged geometry in world space
  gltf.scene.updateMatrixWorld(true);
  const parts = [];
  gltf.scene.traverse((o) => {
    if (o.isMesh && o.geometry) parts.push(o);
  });
  if (!parts.length) throw new Error('no mesh in ' + url);

  // collect positions and material from the first mesh (the asset is one mesh)
  const src = parts[0];
  const geo = src.geometry.clone();
  geo.applyMatrix4(src.matrixWorld);
  geo.computeBoundingBox();
  const bb = geo.boundingBox;
  const height = bb.max.y - bb.min.y;
  const targetH = opts.height || 1.78 * (doll.stature || 1);   // DOPAMINE: mesh follows the rig height
  // RIG FIX: student meshes are authored offline in doll rest space
  // (rigfix/warp_students.py) at their own height. Scale by authored
  // height, not bounding box: bbox height is ~2.5% under authored height
  // (head top sits below the 1.78 reference), and bbox scaling pushed
  // every head ~4 cm above its physics capsule.
  const extras = (gltf.parser && gltf.parser.json && gltf.parser.json.extras) || {};
  const aligned = !!(opts.aligned || extras.wobbleAligned);
  const s = aligned && extras.wobbleAuthoredHeight
    ? targetH / extras.wobbleAuthoredHeight : targetH / height;

  const pos = geo.attributes.position;
  const normal = geo.attributes.normal;
  const n = pos.count;

  // scale to a 1.78 m person, feet on the floor, centred on x/z, facing -Z
  // RIG FIX: never centre an aligned mesh by bounding box. Bbox centre is
  // pose-dependent (crossed arms, splayed leg, hand behind head all shift
  // it centimetres), which is exactly how heads ended up off the doll axis.
  const cx = aligned ? 0 : (bb.min.x + bb.max.x) / 2;
  const cz = aligned ? 0 : (bb.min.z + bb.max.z) / 2;
  let verts = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const x = (pos.getX(i) - cx) * s;
    const y = (pos.getY(i) - bb.min.y) * s;
    const z = (pos.getZ(i) - cz) * s;
    // the asset faces +Z; our fighter faces -Z (opts.flip false keeps +Z)
    const f = opts.flip === false ? 1 : -1;
    verts[i * 3] = f * x;
    verts[i * 3 + 1] = y;
    verts[i * 3 + 2] = f * z;
  }

  // ---- bones: one per physics body, at its rest centre, identity rotation
  const bones = [];
  const boneList = [];
  for (let i = 0; i < doll.list.length; i++) {
    const b = doll.list[i];
    const bone = new THREE.Bone();
    bone.name = b.spec.id;
    bone.matrixAutoUpdate = false;
    // rest transform: the skeleton's inverse bind matrices come from these
    const c = b.spec.center;
    bone.matrix.makeTranslation(c[0], c[1], c[2]);
    bone.matrixWorld.copy(bone.matrix);
    bones.push(bone);
    boneList.push(b);
  }
  const root = new THREE.Group();
  for (const bone of bones) root.add(bone);
  const skeleton = new THREE.Skeleton(bones);

  // ---- weights from the distance to each body capsule in the rest pose
  const skinIndex = new Uint16Array(n * 4);
  const skinWeight = new Float32Array(n * 4);
  const segs = doll.list.map((b) => {
    const c = b.spec.center;
    const hh = b.spec.box ? b.spec.box[1] : b.spec.hh;
    const r = b.spec.box ? Math.max(b.spec.box[0], b.spec.box[2]) : b.spec.r;
    return { x: c[0], y: c[1], z: c[2], hh, r };
  });

  function distToSeg(px, py, pz, sg) {
    const y0 = sg.y - sg.hh, y1 = sg.y + sg.hh;
    const y = Math.max(y0, Math.min(y1, py));
    const dx = px - sg.x, dy = py - y, dz = pz - sg.z;
    return Math.hypot(dx, dy, dz) - sg.r;
  }

  // FIX pocket-hands: the doll's hanging hands sit right beside the hips, so with pure
  // distance weights the pants/pocket vertices were skinned to the hand bodies and got
  // dragged up and stretched whenever he raised his guard. Two rules now:
  //  1. below the waist an arm body must be clearly closer (3.5 cm) than a leg/pelvis
  //     body to win a vertex, so hips and pockets stay on the legs;
  //  2. a vertex only blends between its nearest body and that body's skeletal
  //     neighbours (parent and children), never across limbs (hand + thigh).
  const ARM = new Set(['uarmL', 'farmL', 'handL', 'uarmR', 'farmR', 'handR']);
  const ids = doll.list.map((b) => b.spec.id);
  const isArm = ids.map((id) => ARM.has(id));
  const near = doll.list.map((b) => {
    const set = new Set([b.spec.id]);
    if (b.spec.parent) set.add(b.spec.parent);
    for (const o of doll.list) if (o.spec.parent === b.spec.id) set.add(o.spec.id);
    return set;
  });
  const WAIST = 1.05, ARM_BIAS = 0.035;
  // NEW (arms): the asset is modelled with his hands in his pockets, so its own arms
  // can never punch: skinning them to the arm bodies only stretched hoodie pieces around.
  // Now the mesh's arm geometry is cut away (hidden triangles) and the mesh is never
  // skinned to an arm body at all; separate modelled arms and hands (below) ride the arm
  // bodies instead. The cut is a region test, tunable here. Open the page with
  // ?armdebug=1 to see the cut painted red instead of removed.
  const ARM_CUT = Object.assign({
    upperY: 1.08,      // above this height: anything outside the chest width is arm
    chestHalf: 0.165,  // half width of the torso above the waist (m)
    lowY: 0.80,        // between lowY and upperY: only outside the hip width is arm
    hipHalf: 0.19
  }, opts.armCut || {});
  const DEBUG_ARMS = opts.armDebug ?? (typeof location !== 'undefined' && /armdebug=1/.test(location.search));
  const hidden = new Uint8Array(n);
  const edge = new Uint8Array(n);
  // OWNER: the arm cut left a stair-step edge. The old test was two boxes with a hard
  // corner, so the boundary jumped sideways at one height. The half width now grows from
  // the hip to the chest along a smooth curve, and the vertices that sit on the line are
  // pulled onto that curve, so the hoodie's edge is a smooth line and not a staircase.
  function cutRadius(py) {
    const t = Math.max(0, Math.min(1, (py - ARM_CUT.lowY) / Math.max(0.01, ARM_CUT.upperY - ARM_CUT.lowY)));
    const sm = t * t * (3 - 2 * t);
    return ARM_CUT.hipHalf + (ARM_CUT.chestHalf - ARM_CUT.hipHalf) * sm;
  }
  function cutField(px, py) {
    if (py <= ARM_CUT.lowY) return -1;
    return Math.abs(px) - cutRadius(py);
  }
  // RIGGED STUDENTS: authored JOINTS_0/WEIGHTS_0 from a real skeleton
  // (Quaternius modular, rigged/build_students.py) mapped to doll segments.
  // Distance skinning is what made pocket-hands / missing forearms / spikes;
  // authored weights keep every vertex on its own limb.
  const authored = !!(extras.wobbleRigged && geo.attributes.skinIndex && geo.attributes.skinWeight);
  if (authored) {
    // baked anatomical weights (rigfix/fix_student_skin.py): geodesic
    // per-segment assignment, hands only on farm/hand, never legs.
    // Normalise defensively so no vertex can squash or stretch.
    const si = geo.attributes.skinIndex, sw = geo.attributes.skinWeight;
    for (let i = 0; i < n; i++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) {
        skinIndex[i * 4 + k] = Math.min(si.getComponent(i, k), doll.list.length - 1);
        skinWeight[i * 4 + k] = Math.max(0, sw.getComponent(i, k));
        sum += skinWeight[i * 4 + k];
      }
      if (sum > 1e-6) for (let k = 0; k < 4; k++) skinWeight[i * 4 + k] /= sum;
      else { skinIndex[i * 4] = 0; skinWeight[i * 4] = 1; }
    }
    // SKIN L/R FIX (Dec 15): the mesh is turned 180 degrees above, but the
    // baked JOINTS_0 were not, so verts weighted to uarmL/thighL/... sat on
    // the doll's RIGHT side and swung around the wrong shoulder/hip once
    // physics moved a limb. Detect it from the data (dominant-bone vertex
    // side vs doll body side) and swap L<->R only when mirrored, so a GLB
    // re-exported with corrected joints is left alone (no double swap).
    const ids = doll.list.map((b) => b.spec.id);
    const mate = ids.map((id) => {
      const m = /^(.*)([LR])$/.exec(id);
      return m ? ids.indexOf(m[1] + (m[2] === 'L' ? 'R' : 'L')) : -1;
    });
    // Only GLBs whose joints ARE doll indices on both sides qualify (the
    // Universal Base students in assets/students). Others (e.g. the older
    // models-test skins) are left exactly as they were.
    let vote = 0, cnt = 0, nL = 0, nR = 0;
    for (let i = 0; i < n; i++) {
      let jb = 0, wb = -1;
      for (let k = 0; k < 4; k++) if (skinWeight[i * 4 + k] > wb) { wb = skinWeight[i * 4 + k]; jb = skinIndex[i * 4 + k]; }
      if (mate[jb] < 0) continue;
      if (ids[jb].endsWith('L')) nL++; else nR++;
      const bx = doll.list[jb].spec.center[0];
      if (Math.abs(bx) < 0.02 || Math.abs(verts[i * 3]) < 0.02) continue;
      vote += Math.sign(bx) === Math.sign(verts[i * 3]) ? 1 : -1; cnt++;
    }
    if (nL > 100 && nR > 100 && vote < -0.8 * cnt) {
      for (let i = 0; i < n * 4; i++) { const m = mate[skinIndex[i]]; if (m >= 0) skinIndex[i] = m; }
    }
  }
  const best = [];
  for (let i = 0; !authored && i < n; i++) {
    const px = verts[i * 3], py = verts[i * 3 + 1], pz = verts[i * 3 + 2];
    best.length = 0;
    let j0 = 0, d0 = Infinity, jArm = -1, dArmMin = Infinity, dOther = Infinity;
    const ds = [];
    for (let j = 0; j < segs.length; j++) {
      const raw = Math.max(0, distToSeg(px, py, pz, segs[j]));
      if (isArm[j]) { if (raw < dArmMin) { dArmMin = raw; jArm = j; } } else dOther = Math.min(dOther, raw);
      // the mesh never follows an arm body any more (rigid student skin keeps its own arms)
      const d = (isArm[j] && !opts.keepMeshArms && !opts.rigidSkin && !aligned) ? Infinity : raw + (isArm[j] && py < WAIST && !aligned ? ARM_BIAS : 0);
      ds.push(d);
      if (d < d0) { d0 = d; j0 = j; }
    }
    if (opts.rigidSkin) {
      // OWNER (Quest): low-poly student meshes in scan poses tore into origami
      // spikes under blended distance weights + arm cut. One rigid bone per
      // vertex keeps every chunk/face intact; joints read as low-poly hinges.
      skinIndex[i * 4] = j0; skinWeight[i * 4] = 1;
      continue;
    }
    if (!opts.keepMeshArms && !aligned && jArm >= 0 && dArmMin <= dOther) {
      const f = cutField(px, py);
      if (f > 0) hidden[i] = 1;
      else if (f > -0.03) edge[i] = 1;      // on the line: snapped onto the curve below
    }
    // FIX jean spikes on KO: a vertex far from every bone capsule (jean cuff, pocket
    // flap, hem) blended across hip/knee gets dragged two ways when the legs fold
    // limp and draws a spike. Far verts ride their nearest bone rigidly; near verts
    // keep a sharpened blend with weak weights dropped, so no vertex is pulled by
    // a bone it barely belongs to.
    if (ds[j0] > 0.10) {
      skinIndex[i * 4] = j0; skinWeight[i * 4] = 1;
      continue;
    }
    for (let j = 0; j < segs.length; j++) {
      if (!near[j0].has(ids[j])) continue;
      best.push({ j, w: 1 / (ds[j] * ds[j] + 0.0006) });
    }
    while (best.length < 4) best.push({ j: j0, w: 0 });
    best.sort((a, b) => b.w - a.w);
    let sum = 0;
    for (let k = 0; k < 4; k++) sum += best[k].w;
    let kept = 0;
    for (let k = 0; k < 4; k++) {
      let w = best[k].w / sum;
      w = Math.pow(w, 1.7);                    // sharpen: dominant bone owns the vertex
      if (k > 0 && w < 0.02) w = 0;            // drop weak pulls entirely
      skinIndex[i * 4 + k] = best[k].j;
      skinWeight[i * 4 + k] = w;
      kept += w;
    }
    if (kept > 0) for (let k = 0; k < 4; k++) skinWeight[i * 4 + k] /= kept;
    else { skinIndex[i * 4] = j0; skinWeight[i * 4] = 1; }
  }

  // pull the vertices that sit on the cut line onto the smooth curve
  for (let i = 0; i < n; i++) {
    if (!edge[i]) continue;
    const py = verts[i * 3 + 1], px = verts[i * 3];
    verts[i * 3] = (px < 0 ? -1 : 1) * cutRadius(py);
  }

  // ---- OWNER: the test bully needs his own look (ginger hair, purple hoodie with a
  // print, red shorts) on the SAME base model. The asset is one textured black hoodie, so
  // a colour tint over it would stay black. The hoodie, shorts and hair triangles go onto
  // a second skinned mesh with a plain colour; the textured body keeps skin, face and
  // jeans. Both meshes share the skeleton, the bind pose and the position buffer, so the
  // face deformation still moves the hair with the head.
  // =====================================================================================
  // PALETTE SECTIONS. Every triangle gets exactly one palette id. The test runs at the
  // triangle's centre and at its three corners, and the majority wins, so a triangle is
  // painted as one whole piece and no colour can crawl across a seam vertex by vertex.
  // Sections: 0 none (body texture) 1 hoodie 2 shorts 3 hair 4 print 5 legs.
  // The body mesh keeps every triangle it had. The coloured shell is a copy drawn on top
  // with a depth offset, so if the shell fails the fighter still wears the model's own
  // clothes and no garment can go invisible.
  // =====================================================================================
  const LOOK = opts.look || null;
  const PAL = Object.assign({ none: 0, hoodie: 1, shorts: 2, hair: 3, print: 4, leg: 5 }, opts.lookIds || {});
  const tintId = new Uint8Array(n);          // per vertex, for stats only
  let triPal = null;                         // per triangle: the authority for colour
  const lookDbg = {};
  let nTri = 0;
  {
    const srcIdx0 = geo.index ? geo.index.array : null;
    nTri = srcIdx0 ? srcIdx0.length / 3 : Math.floor(n / 3);
  }
  if (LOOK) {
    const headBody = doll.bodies.get('head');
    const hc0 = headBody ? headBody.spec.center : [0, 1.6 * (doll.stature || 1), 0];
    const headR = (headBody && (headBody.spec.r || (headBody.spec.box && headBody.spec.box[0]))) || 0.11;
    const H = doll.stature || 1;
    lookDbg.headR = headR; lookDbg.hc0 = hc0.slice(); lookDbg.H = H;

    // OWNER: the red hair must not cover the forehead, the cheeks or the ears, and it must
    // not leave dark patches on the scalp either. The scalp is now a plane through the head
    // tilted back, tested on the unit direction from the head centre, so it does not move
    // when the model is rebuilt at a different size. Crown, temples and the back of the
    // head are hair; the face, the ears and the neck are skin.
    // OWNER: the hair must cover the whole scalp with no dark patches, and it must not
    // cover the face or the neck. The scalp is now every point of the head sphere that is
    // not inside the face window: a cone around the face direction, 47 degrees wide. Points
    // on the crown, the back, the temples and behind the ear are hair; the forehead, the
    // cheeks, the jaw and the neck are skin. The test works on the unit direction from the
    // head centre, so it does not change when the model is rebuilt at another size.
    const scalp = (px, py, pz) => {
      const dx = px - hc0[0], dy = py - hc0[1], dz = pz - hc0[2];
      const r = Math.hypot(dx, dy, dz);
      const ny = dy / r, nz = dz / r;
      // OWNER: the crown of the head sat outside a tight radius and stayed dark, so the
      // radius is generous here and the direction tests keep the face, the jaw and the neck
      // out. A point is hair only if it is above the jaw line and outside the face window.
      if (r < headR * 0.45 || r > headR * 2.6) return false;
      // jaw underside and neck are skin, but the nape behind the neck is hair
      // the nape is hair, but only on the back of the head itself: a wide rule painted a
      // ginger streak down the hood on the shoulder
      if (ny < -0.30 && !(nz > 0.30 && ny > -0.62 && r < headR * 1.35)) return false;
      const faceAxis = (-0.10 * ny - nz) / Math.hypot(0.10, 1);
      // the sideburn: on the side of the head, level with the ear and below it, the model
      // paints dark hair. Widen the hair there by a few degrees so that patch is ginger too.
      return faceAxis < 0.68;                             // outside the face window
    };
    // OWNER: "cut each model into colour palettes". The model already paints its own hair
    // dark. So the texture is read once, and a triangle whose texture is dark and which
    // sits on the head is hair, exactly on the model's own hairline. No guess, no overreach
    // onto the skin: the geometry test below is only the fallback when there is no texture.
    let texPix = null, texW = 0, texH = 0;
    const srcMat = src && src.material ? (Array.isArray(src.material) ? src.material[0] : src.material) : null;
    if (typeof document !== 'undefined' && srcMat && srcMat.map && srcMat.map.image) {
      try {
        const img = srcMat.map.image;
        const tw = img.width || 0, th = img.height || 0;
        if (tw && th) {
          const cv = document.createElement('canvas');
          cv.width = tw; cv.height = th;
          const g = cv.getContext('2d', { willReadFrequently: true });
          g.drawImage(img, 0, 0, tw, th);
          const d = g.getImageData(0, 0, tw, th).data;
          texPix = d; texW = tw; texH = th;
        }
      } catch (e) { texPix = null; }
    }
    const darkTex = (u, v) => {
      if (!texPix) return false;
      const x = Math.min(texW - 1, Math.max(0, Math.round(u * (texW - 1))));
      const y = Math.min(texH - 1, Math.max(0, Math.round(v * (texH - 1))));
      const o = (y * texW + x) * 4;
      const R = texPix[o], G = texPix[o + 1], B = texPix[o + 2];
      const lum = (0.2126 * R + 0.7152 * G + 0.0722 * B) / 255;
      if (lum > 0.22) return false;
      // hair is dark AND close to grey-brown. The purple hoodie is dark too, but it is
      // strongly coloured, so the saturation test keeps hair off the collar.
      const mx = Math.max(R, G, B), mn = Math.min(R, G, B);
      return mx < 1 || (mx - mn) / mx < 0.55;
    };
    // only the head itself: a wider ball caught the dark collar and ran a hair streak down
    // the neck. The neck (ny below -0.30) is always skin.
    const onHead = (px, py, pz) => {
      const dx = px - hc0[0], dy = py - hc0[1], dz = pz - hc0[2];
      const r = Math.hypot(dx, dy, dz);
      // the model head is up to 1.7x the head body radius from its centre (measured:
      // 0.177 m against a spec radius of 0.106 m), so this ball must be roomy
      return r < headR * 1.9 && dy / (r || 1) > -0.30;
    };
    // the fringe is a thin sheet: one triangle can cover both dark hair and skin in the
    // texture, so a corner of the triangle is enough. Any corner or the centre reading
    // dark makes the triangle hair, which closes the black zigzag at the hairline.
    const classify = (px, py, pz, uvs) => {
      let dark = false;
      if (uvs) for (const uv of uvs) if (darkTex(uv[0], uv[1])) { dark = true; break; }
      if (onHead(px, py, pz) && (dark || scalp(px, py, pz))) return PAL.hair;
      // drawstrings: two plain purple strips hanging from the collar - never the
      // graphic colour, never dark texture showing through
      if (py > 1.24 * H && py < 1.52 * H && Math.abs(px) > 0.008 && Math.abs(px) < 0.055 && pz < -0.040) return PAL.hoodie;
      if (py > 1.14 * H && py < 1.34 * H && Math.abs(px) < 0.085 && pz < -0.085) return PAL.print;
      // the neck is skin: the hoodie band used to run to 1.56 and painted purple
      // up the throat (hoodie bleeding onto skin)
      if (py > 1.42 * H && Math.abs(px) < 0.075 && Math.abs(pz) < 0.09) return PAL.none;
      if (py > 1.00 * H && py < 1.56 * H && (!texPix || dark)) return PAL.hoodie;   // collar/hood; texture gate keeps skin out
      // shell under the shorts geometry wears the shorts colour, so a gap in the
      // shorts shows red, not dark legging (red shorts read see-through)
      if (py > 0.60 * H && py < 1.00 * H && (!texPix || dark)) return PAL.shorts;
      // leggings stop above the shoe: running them to 0.055 painted the shoes dark
      if (py > 0.12 * H && py < 0.98 * H && (!texPix || dark)) return PAL.leg;
      return PAL.none;
    };
    const srcIdx0 = geo.index ? geo.index.array : null;
    const V = verts;
    triPal = new Uint8Array(nTri);
    for (let t = 0; t < nTri; t++) {
      const a = srcIdx0 ? srcIdx0[t * 3] : t * 3;
      const b = srcIdx0 ? srcIdx0[t * 3 + 1] : t * 3 + 1;
      const c = srcIdx0 ? srcIdx0[t * 3 + 2] : t * 3 + 2;
      const ax = V[a * 3], ay = V[a * 3 + 1], az = V[a * 3 + 2];
      const bx = V[b * 3], by = V[b * 3 + 1], bz = V[b * 3 + 2];
      const cx = V[c * 3], cy = V[c * 3 + 1], cz = V[c * 3 + 2];
      const UV = geo.attributes.uv ? geo.attributes.uv.array : null;
      const us = UV ? (UV[a * 2] + UV[b * 2] + UV[c * 2]) / 3 : null;
      const vs = UV ? (UV[a * 2 + 1] + UV[b * 2 + 1] + UV[c * 2 + 1]) / 3 : null;
      const uvS = UV ? [[UV[a * 2], UV[a * 2 + 1]], [UV[b * 2], UV[b * 2 + 1]],
        [UV[c * 2], UV[c * 2 + 1]], [us, vs]] : null;
      // one test, at the centre of the triangle. The triangle belongs to the section its
      // middle sits in, so a section is solid with no hole inside it and its edge steps by
      // whole triangles only.
      const my = (ay + by + cy) / 3;
      triPal[t] = classify((ax + bx + cx) / 3, my, (az + bz + cz) / 3, uvS);
      // a hair triangle that reaches from the head down to the hood draws a long ginger
      // sliver on the shoulder when it deforms. Such a triangle is not hair: it belongs to
      // the hoodie under the neck.
      if (triPal[t] === PAL.hair) {
        const far = 1.85 * headR;
        const d2 = (x, y, z) => Math.hypot(x - hc0[0], y - hc0[1], z - hc0[2]);
        if (d2(ax, ay, az) > far || d2(bx, by, bz) > far || d2(cx, cy, cz) > far) {
          triPal[t] = my < 1.56 * H ? PAL.hoodie : PAL.none;
        }
      }
    }
    // OWNER: a few dark specks stayed on the hairline, where the model's own texture is
    // dark hair but the sample does not read it as dark. A tri that has no section but is
    // surrounded by hair is a hole in the hair, not a new section, so it is filled. The
    // test needs two thirds of its neighbours to be hair, so the skin of the face is never
    // taken: it only closes the gaps inside the hair.
    {
      const key2 = (a, b) => (a < b ? a + ':' + b : b + ':' + a);
      const edgeMap = new Map();
      const triOf = (t) => [srcIdx0 ? srcIdx0[t * 3] : t * 3, srcIdx0 ? srcIdx0[t * 3 + 1] : t * 3 + 1, srcIdx0 ? srcIdx0[t * 3 + 2] : t * 3 + 2];
      for (let t = 0; t < nTri; t++) {
        const [a, b, c] = triOf(t);
        for (const [x, y] of [[a, b], [b, c], [c, a]]) {
          const k = key2(x, y);
          const arr = edgeMap.get(k);
          if (arr) arr.push(t); else edgeMap.set(k, [t]);
        }
      }
      const neigh = [];
      for (let t = 0; t < nTri; t++) neigh.push([]);
      for (const arr of edgeMap.values()) if (arr.length === 2) { neigh[arr[0]].push(arr[1]); neigh[arr[1]].push(arr[0]); }
      for (let pass = 0; pass < 2; pass++) {
        const fill = [];
        for (let t = 0; t < nTri; t++) {
          if (triPal[t]) continue;
          const ns = neigh[t];
          if (ns.length < 2) continue;
          let hairN = 0;
          for (const u of ns) if (triPal[u] === PAL.hair) hairN++;
          if (hairN >= 2 && hairN / ns.length >= 0.66) fill.push(t);
        }
        if (!fill.length) break;
        for (const t of fill) {
          const [a, b, c] = triOf(t);
          const cx2 = (verts[a * 3] + verts[b * 3] + verts[c * 3]) / 3;
          const cy2 = (verts[a * 3 + 1] + verts[b * 3 + 1] + verts[c * 3 + 1]) / 3;
          const cz2 = (verts[a * 3 + 2] + verts[b * 3 + 2] + verts[c * 3 + 2]) / 3;
          // only inside the head ball: the fill must not run down the hood on the shoulder
          if (Math.hypot(cx2 - hc0[0], cy2 - hc0[1], cz2 - hc0[2]) > headR * 1.6) continue;
          triPal[t] = PAL.hair;
        }
      }
    }
    for (let t = 0; t < nTri; t++) {
      if (!triPal[t]) continue;
      const a = srcIdx0 ? srcIdx0[t * 3] : t * 3;
      const b = srcIdx0 ? srcIdx0[t * 3 + 1] : t * 3 + 1;
      const c = srcIdx0 ? srcIdx0[t * 3 + 2] : t * 3 + 2;
      tintId[a] = tintId[b] = tintId[c] = triPal[t];
    }
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(verts, 3));
  if (normal) {
    const nr = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      nr[i * 3] = -normal.getX(i);
      nr[i * 3 + 1] = normal.getY(i);
      nr[i * 3 + 2] = -normal.getZ(i);
    }
    out.setAttribute('normal', new THREE.BufferAttribute(nr, 3));
  }
  if (geo.attributes.uv) out.setAttribute('uv', geo.attributes.uv.clone());
  let hiddenTris = 0;
  // OWNER: the shorts are real geometry now, so the jeans under them are removed instead of
  // recoloured. The band runs from the top of the pelvis to just below the shorts hem, so
  // the shorts are the only surface there and no jeans show through.
  // the shorts are built first. The jeans are cut away only when a real shorts mesh exists,
  // so a failure can never leave him with a gap and no garment (the owner saw exactly that).
  let shortsMesh = null;
  if (LOOK && LOOK.shorts != null) {
    try { shortsMesh = makeShorts(THREE, doll, segs, ids, skeleton, LOOK.shorts); }
    catch (e) { console.warn('shorts build failed', e); shortsMesh = null; }
  }
  const shortsBand = shortsMesh ? (() => {
    const pel = doll.bodies.get('pelvis'), th = doll.bodies.get('thighL');
    if (!pel || !th) return null;
    const pc = pel.spec.center, tc = th.spec.center;
    return { y0: tc[1] - (th.spec.hh || 0.1) * 0.66, y1: pc[1] + (pel.spec.hh || 0.1) * 0.95 };
  })() : null;
  const tintIdx = [];
  const tintTri = [];          // the palette id of each corner, three per triangle
  {
    // drop every triangle that touches the cut-away arm (unless debugging the cut)
    const src = geo.index ? geo.index.array : null;
    const tris = src ? src.length / 3 : n / 3;
    const keep = [];
    for (let t = 0; t < tris; t++) {
      const a = src ? src[t * 3] : t * 3, b = src ? src[t * 3 + 1] : t * 3 + 1, c = src ? src[t * 3 + 2] : t * 3 + 2;
      if (!DEBUG_ARMS && (hidden[a] + hidden[b] + hidden[c]) >= 2) { hiddenTris++; continue; }
      if (shortsBand) {
        const cy = (verts[a * 3 + 1] + verts[b * 3 + 1] + verts[c * 3 + 1]) / 3;
        const cx = (verts[a * 3] + verts[b * 3] + verts[c * 3]) / 3;
        if (cy > shortsBand.y0 && cy < shortsBand.y1 && Math.abs(cx) < 0.34) { hiddenTris++; continue; }
      }
      // the coloured shell draws these corners again, on top. The body keeps them, so a
      // shell that fails can never hide a garment.
      if (triPal && triPal[t]) { tintIdx.push(a, b, c); tintTri.push(t); }
      keep.push(a, b, c);
    }
    out.setIndex(keep);
  }
  out.setAttribute('skinIndex', new THREE.BufferAttribute(skinIndex, 4));
  out.setAttribute('skinWeight', new THREE.BufferAttribute(skinWeight, 4));
  // the colours start white, which leaves the skin texture alone; a bruise darkens them
  // Universal Base students bake clothing/skin/hair into COLOR_0 (no texture);
  // bruise/soak math below multiplies this base instead of assuming white.
  const baseCol = new Float32Array(n * 3).fill(1);
  if (extras.wobbleVertexColors && geo.attributes.color) {
    const ca = geo.attributes.color;
    for (let i = 0; i < n; i++) { baseCol[i*3]=ca.getX(i); baseCol[i*3+1]=ca.getY(i); baseCol[i*3+2]=ca.getZ(i); }
  }
  const colors = new Float32Array(baseCol);
  if (DEBUG_ARMS) for (let i = 0; i < n; i++) if (hidden[i]) { colors[i * 3 + 1] = 0; colors[i * 3 + 2] = 0; }
  out.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  // the cap must run AFTER the skin weights exist: a cap vertex with no weights is pulled
  // to the origin and smears the whole mesh across the screen
  let bodyCaps = 0;
  // aligned student GLBs are sealed offline and carry a closed inner
  // body shell (fix_student_skin.py); runtime fan caps here would slice
  // discs across limbs at garment openings, so only cap other meshes.
  if (!aligned) {
    try { bodyCaps = capOpenEdges(THREE, out); } catch (e) { console.warn('body cap skipped', e); }
  }
  // the cap rebuilds the position buffer, so the face and cloth code must write into the
  // new one: the old array is detached and every bruise would go nowhere
  verts = out.attributes.position.array;

  const mat = src.material ? src.material.clone() : new THREE.MeshStandardMaterial({ color: 0x2b2f35 });
  // OWNER: no double-sided band-aid. The shell is closed for real once the index is built
  // (see capOpenEdges below), on every model this loader builds.
  // rigged students are split garment shells over a closed inner body:
  // DoubleSide stops hems/hair reading invisible from behind, and the
  // inner shell blocks the hollow interior so it never looks concave.
  mat.side = (opts.doubleSide || extras.wobbleRigged) ? THREE.DoubleSide : THREE.FrontSide;
  // a person is cloth/skin, never metal: some GLBs ship metallicFactor 1 and
  // with no env map in the yard that kills the diffuse term (near-black guy)
  if ('metalness' in mat) mat.metalness = 0;
  mat.needsUpdate = true;
  if (extras.wobbleVertexColors) mat.map = null;
  if (mat.map) mat.map.colorSpace = THREE.SRGBColorSpace;
  mat.vertexColors = true;
  if ('flatShading' in mat) mat.flatShading = false;  // smooth shading, never polygon facets
  mat.roughness = Math.min(1, (mat.roughness ?? 0.9) * 1.0);
  const mesh = new THREE.SkinnedMesh(out, mat);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  mesh.bind(skeleton);

  const group = new THREE.Group();
  group.add(root);
  group.add(mesh);

  // the coloured clothing and hair, if this fighter has a look
  let tintMesh = null;
  // body vertex -> shell corners, so face deformation can move the hair shell with
  // the skin (the shell is a copy; without this the deformed head pokes through the
  // hair colour / the hair floats off the swollen scalp)
  const shellCorners = new Map();
  let shellOff = 0.0025;
  function syncShellVerts(vertList) {
    if (!tintMesh || !shellCorners.size) return 0;
    const sp = tintMesh.geometry.attributes.position.array;
    const N = out.attributes.normal ? out.attributes.normal.array : null;
    let moved = 0;
    for (const v of vertList) {
      const ks = shellCorners.get(v.i != null ? v.i : v);
      if (!ks) continue;
      const i = v.i != null ? v.i : v, i3 = i * 3;
      for (const k of ks) {
        sp[k * 3] = verts[i3] + (N ? N[i3] * shellOff : 0);
        sp[k * 3 + 1] = verts[i3 + 1] + (N ? N[i3 + 1] * shellOff : 0);
        sp[k * 3 + 2] = verts[i3 + 2] + (N ? N[i3 + 2] * shellOff : 0);
        moved++;
      }
    }
    if (moved) tintMesh.geometry.attributes.position.needsUpdate = true;
    return moved;
  }
  if (LOOK && tintIdx.length) {
    const cols = new Map();
    const pick = (id, hex) => cols.set(id, new THREE.Color(hex == null ? 0xffffff : hex));
    pick(PAL.hoodie, LOOK.hoodie); pick(PAL.shorts, LOOK.shorts);
    pick(PAL.hair, LOOK.hair); pick(PAL.print, LOOK.graphic);
    pick(PAL.leg, LOOK.leg == null ? 0x14161a : LOOK.leg);
    // the shell has its own vertices, one per corner. Each section therefore owns its own
    // colour and can not share a vertex with the section next to it: that is what stops a
    // colour from smearing across a seam. The arrays are read from the body AFTER the cap,
    // so cap vertices are included and every shell vertex has real skin weights.
    const P = out.attributes.position.array;
    const N = out.attributes.normal ? out.attributes.normal.array : null;
    const U = out.attributes.uv ? out.attributes.uv.array : null;
    const SI = out.attributes.skinIndex ? out.attributes.skinIndex.array : null;
    const SW = out.attributes.skinWeight ? out.attributes.skinWeight.array : null;
    const m = tintIdx.length;
    const tPos = new Float32Array(m * 3), tNor = new Float32Array(m * 3);
    const tUv = U ? new Float32Array(m * 2) : null;
    const tSI = new Uint16Array(m * 4), tSW = new Float32Array(m * 4);
    const tCol = new Float32Array(m * 3);
    const white = new THREE.Color(0xffffff);
    for (let k = 0; k < m; k++) {
      const v = tintIdx[k], t = tintTri[Math.floor(k / 3)];
      if (!shellCorners.has(v)) shellCorners.set(v, []);
      shellCorners.get(v).push(k);
      const off = shellOff;
      tPos[k * 3] = P[v * 3] + (N ? N[v * 3] * off : 0);
      tPos[k * 3 + 1] = P[v * 3 + 1] + (N ? N[v * 3 + 1] * off : 0);
      tPos[k * 3 + 2] = P[v * 3 + 2] + (N ? N[v * 3 + 2] * off : 0);
      if (N) { tNor[k * 3] = N[v * 3]; tNor[k * 3 + 1] = N[v * 3 + 1]; tNor[k * 3 + 2] = N[v * 3 + 2]; }
      if (tUv) { tUv[k * 2] = U[v * 2]; tUv[k * 2 + 1] = U[v * 2 + 1]; }
      if (SI) for (let j = 0; j < 4; j++) tSI[k * 4 + j] = SI[v * 4 + j];
      if (SW) for (let j = 0; j < 4; j++) tSW[k * 4 + j] = SW[v * 4 + j];
      let c = cols.get(triPal[t]) || white;
      // purple hoodie graphic = a smiley face: yellow disc, dark eyes and smile,
      // painted per shell vertex from its rest position; outside the disc the
      // print region is plain hoodie purple so no yellow rectangle shows
      if (triPal[t] === PAL.print && LOOK.smiley !== false) {
        const H2 = doll.stature || 1;
        const px = P[v * 3], py = P[v * 3 + 1];
        const cx = 0, cy = 1.235 * H2, R = 0.075 * H2;
        const d = Math.hypot(px - cx, py - cy);
        const hood = cols.get(PAL.hoodie) || white;
        if (d > R) c = hood;
        else {
          const eyeL = Math.hypot(px + 0.021 * H2, py - (cy + 0.018 * H2));
          const eyeR = Math.hypot(px - 0.021 * H2, py - (cy + 0.018 * H2));
          // smile: arc band below centre, opening up
          const smileD = Math.abs(Math.hypot(px - cx, py - (cy + 0.012 * H2)) - 0.032 * H2);
          const smile = py < cy - 0.004 * H2 && smileD < 0.0075 * H2;
          const rim = d > R * 0.90;
          c = (eyeL < 0.011 * H2 || eyeR < 0.011 * H2 || smile || rim)
            ? new THREE.Color(0x2a1a08) : (cols.get(PAL.print) || white);
        }
      }
      tCol[k * 3] = c.r; tCol[k * 3 + 1] = c.g; tCol[k * 3 + 2] = c.b;
    }
    const tgeo = new THREE.BufferGeometry();
    tgeo.setAttribute('position', new THREE.BufferAttribute(tPos, 3));
    if (N) tgeo.setAttribute('normal', new THREE.BufferAttribute(tNor, 3));
    if (tUv) tgeo.setAttribute('uv', new THREE.BufferAttribute(tUv, 2));
    if (SI) tgeo.setAttribute('skinIndex', new THREE.BufferAttribute(tSI, 4));
    if (SW) tgeo.setAttribute('skinWeight', new THREE.BufferAttribute(tSW, 4));
    tgeo.setAttribute('color', new THREE.BufferAttribute(tCol, 3));
    // OWNER: the shell used to be capped, and a cap triangle that bridged two bones
    // stretched across the screen when he fell. The shell has no holes to fill: the closed
    // body is directly under it, so it is left open and nothing can stretch.
    const tmat = new THREE.MeshStandardMaterial({
      color: 0xffffff, vertexColors: true, roughness: 0.92, metalness: 0,
      side: THREE.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1
    });
    tintMesh = new THREE.SkinnedMesh(tgeo, tmat);
    tintMesh.castShadow = true;
    tintMesh.receiveShadow = true;
    tintMesh.frustumCulled = false;
    tintMesh.bind(skeleton);
    group.add(tintMesh);
    // crisp smiley graphic: vertex paint alone is too coarse to read eyes/smile,
    // so a canvas decal rides the chest bone over the print region
    if (LOOK && LOOK.smiley !== false && typeof document !== 'undefined') {
      try {
        const cv = document.createElement('canvas'); cv.width = cv.height = 256;
        const c = cv.getContext('2d');
        c.clearRect(0, 0, 256, 256);
        c.beginPath(); c.arc(128, 128, 104, 0, Math.PI * 2);
        c.fillStyle = '#e8d36a'; c.fill();
        c.lineWidth = 13; c.strokeStyle = '#2a1a08'; c.stroke();
        c.fillStyle = '#2a1a08';
        for (const ex of [88, 168]) { c.beginPath(); c.arc(ex, 102, 15, 0, Math.PI * 2); c.fill(); }
        c.beginPath(); c.arc(128, 138, 58, Math.PI * 0.18, Math.PI * 0.82);
        c.lineWidth = 15; c.lineCap = 'round'; c.stroke();
        const tex = new THREE.CanvasTexture(cv);
        tex.anisotropy = 4;
        const decal = new THREE.Mesh(
          new THREE.PlaneGeometry(0.185, 0.185),
          new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false,
            polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }));
        decal.renderOrder = 2;
        const chestIdx = boneList.findIndex((b) => b.spec.id === 'chest');
        if (chestIdx >= 0 && bones[chestIdx]) {
          const cc = boneList[chestIdx].spec.center;
          const H2 = doll.stature || 1;
          decal.position.set(0, 1.235 * H2 - cc[1], -0.148);
          decal.rotation.y = Math.PI;      // face his front (-Z)
          bones[chestIdx].add(decal);
        }
      } catch (e) { /* vertex-paint smiley remains */ }
    }
  }

  // OWNER: the red shorts were the jeans recoloured. They are real geometry now: a lofted
  // tube from the waist to the crotch and two leg tubes to mid-thigh, each with a capped
  // hem, skinned to the pelvis and thigh bones so they move with the legs. The jeans under
  // them stay on the body mesh and are simply covered.
  if (shortsMesh) group.add(shortsMesh);

  // ---- the face: bruises and swelling, painted and dented into the head vertices
  // The head is skinned to one bone, so a vertex can be moved and tinted in the rest
  // pose and the physics carries it. The model says where a mark is in head-local space;
  // the same point is a rest-space point here, because the bind pose is that frame.
  const headIdx = boneList.findIndex((b) => b.spec.id === 'head');
  const hc = headIdx >= 0 ? boneList[headIdx].spec.center : [0, 1.6, 0];
  const baseVerts = verts.slice();
  const nAttr = out.attributes.normal;
  const headVerts = [];
  if (headIdx >= 0) {
    for (let i = 0; i < n; i++) {
      let w = 0;
      for (let k = 0; k < 4; k++) if (skinIndex[i * 4 + k] === headIdx) w += skinWeight[i * 4 + k];
      if (w < 0.5) continue;
      const lx = verts[i * 3] - hc[0], ly = verts[i * 3 + 1] - hc[1], lz = verts[i * 3 + 2] - hc[2];
      if (Math.hypot(lx, ly, lz) > 0.19) continue;
      let nx = lx, ny = ly, nz = lz;
      if (nAttr) { nx = nAttr.getX(i); ny = nAttr.getY(i); nz = nAttr.getZ(i); }
      const nl = Math.hypot(nx, ny, nz) || 1;
      headVerts.push({ i, lx, ly, lz, nx: nx / nl, ny: ny / nl, nz: nz / nl });
    }
  }

  // ---- blood cut decals. A gash is drawn, not simulated: a small blood-stained patch
  // of skin is laid on the nearest head vertex and parented to the head bone, so it
  // follows him. The bone's local frame is the head body's frame (its matrix is built
  // from the body translation and rotation, with no extra rest offset), so a point in
  // the same coordinates body.js uses can be placed on it directly.
  const headBone = headIdx >= 0 ? bones[headIdx] : null;

  // ---- the head surface, for real decals. DecalGeometry needs a mesh to project on, so
  // the head's own triangles are collected once in rest space, the same space a cut is
  // placed in. They are refreshed from the live geometry before every cut, so a decal
  // lands on the skin even after a bruise has already pushed the cheek out.
  // FIX cuts: a gash used to be a flat quad, and on a curved face its edges sank into
  // the skin (the owner saw cuts "inside his head"). A decal is built from the head's own
  // triangles, so it wraps the curve exactly.
  const headSet = new Set(headVerts.map((v) => v.i));
  const headTri = [];
  const hsGeo = new THREE.BufferGeometry();
  let hsPos = null, hsNor = null, headSurf = null;
  if (headSet.size) {
    const idx = out.index ? out.index.array : null;
    const tris = idx ? idx.length / 3 : n / 3;
    for (let t = 0; t < tris; t++) {
      const a = idx ? idx[t * 3] : t * 3, b = idx ? idx[t * 3 + 1] : t * 3 + 1, c = idx ? idx[t * 3 + 2] : t * 3 + 2;
      if (!headSet.has(a) || !headSet.has(b) || !headSet.has(c)) continue;
      headTri.push(a, b, c);
    }
  }
  if (headTri.length) {
    hsPos = new Float32Array(headTri.length * 3);
    hsNor = new Float32Array(headTri.length * 3);
    hsGeo.setAttribute('position', new THREE.BufferAttribute(hsPos, 3));
    hsGeo.setAttribute('normal', new THREE.BufferAttribute(hsNor, 3));
    headSurf = new THREE.Mesh(hsGeo, new THREE.MeshBasicMaterial());
    headSurf.matrixAutoUpdate = false;
    headSurf.updateMatrixWorld(true);          // identity: decal space is the rest space
    refreshHeadSurface();
  }
  function refreshHeadSurface() {
    if (!headTri.length) return;
    for (let k = 0; k < headTri.length; k++) {
      const i = headTri[k];
      hsPos[k * 3] = verts[i * 3]; hsPos[k * 3 + 1] = verts[i * 3 + 1]; hsPos[k * 3 + 2] = verts[i * 3 + 2];
      if (nAttr) {
        hsNor[k * 3] = nAttr.getX(i); hsNor[k * 3 + 1] = nAttr.getY(i); hsNor[k * 3 + 2] = nAttr.getZ(i);
      } else { hsNor[k * 3] = 0; hsNor[k * 3 + 1] = 0; hsNor[k * 3 + 2] = 1; }
    }
    hsGeo.attributes.position.needsUpdate = true;
    hsGeo.attributes.normal.needsUpdate = true;
    hsGeo.computeBoundingSphere();
  }

  // A cut is drawn, not simulated. Six shapes: three gashes, a nose split, a lip split
  // and a graze. Each one has a dark split, a wet red inner edge, a thin dried crust and
  // blood running down from it, so it reads as broken skin and not as a red sticker.
  function cutTexture(seed) {
    if (typeof document === 'undefined') return null;
    const S = 128;
    const cv = document.createElement('canvas');
    cv.width = cv.height = S;
    const g = cv.getContext('2d');
    const cx = S / 2, cy = S / 2 - 4;
    const kind = seed % 6;
    const graze = kind === 5;
    let sd = ((seed + 1) * 2654435761) >>> 0;
    const rnd = () => ((sd = (sd * 1664525 + 1013904223) >>> 0) / 4294967296);
    const len = graze ? 30 : kind === 0 ? 26 : kind === 1 ? 20 : kind === 2 ? 32 : kind === 3 ? 12 : 16;
    const tilt = (rnd() - 0.5) * 0.5;

    // 1. the skin around the split: dried crust, then bruised skin, then wet blood
    const blob = (r0, col) => {
      g.fillStyle = col;
      g.beginPath();
      for (let a = 0; a <= 28; a++) {
        const th = (a / 28) * Math.PI * 2;
        const r = r0 * (1 + Math.sin(th * 3 + seed) * 0.16 + (rnd() - 0.5) * 0.12);
        const x = cx + Math.cos(th) * r * 1.15, y = cy + Math.sin(th) * r * 0.85;
        if (a === 0) g.moveTo(x, y); else g.lineTo(x, y);
      }
      g.closePath(); g.fill();
    };
    blob(graze ? 30 : 34, 'rgba(96,10,12,0.30)');
    blob(graze ? 24 : 27, 'rgba(132,14,16,0.55)');
    blob(graze ? 18 : 20, 'rgba(158,18,20,0.80)');

    // 2. the split: a dark slit, wider in the middle, with a wet inner edge
    const slit = (w, col, dy) => {
      g.strokeStyle = col; g.lineWidth = w; g.lineCap = 'round';
      g.beginPath();
      g.moveTo(cx - len, cy + dy + tilt * len * 0.4);
      g.quadraticCurveTo(cx, cy + dy - 4 - seed * 0.8, cx + len * 0.92, cy + dy - tilt * len * 0.4);
      g.stroke();
    };
    if (graze) {
      // a graze: no deep slit, a band of scraped skin with beads of blood in it
      g.strokeStyle = 'rgba(150,40,34,0.55)'; g.lineWidth = 9; g.lineCap = 'round';
      g.beginPath(); g.moveTo(cx - 26, cy + 4); g.lineTo(cx + 24, cy - 3); g.stroke();
      for (let i = 0; i < 26; i++) {
        g.fillStyle = 'rgba(120,8,10,' + (0.35 + rnd() * 0.5).toFixed(2) + ')';
        g.beginPath(); g.arc(cx - 26 + rnd() * 50, cy - 6 + rnd() * 14, 0.8 + rnd() * 1.8, 0, 7); g.fill();
      }
    } else {
      slit(6.5, 'rgba(74,4,6,0.55)', 1);        // the shadow of the open wound
      slit(4.2, 'rgba(38,1,3,0.96)', 0);        // the split
      slit(1.6, 'rgba(196,44,40,0.75)', -0.8);  // the wet inner edge
    }

    // 3. blood running down from the split, thinning and breaking up as it goes
    const runs = graze ? 1 : 2 + (seed % 2);
    for (let k = 0; k < runs; k++) {
      const x0 = cx + (rnd() - 0.5) * len * 1.2;
      const drop = 26 + rnd() * 26;
      const grd = g.createLinearGradient(0, cy, 0, cy + drop);
      grd.addColorStop(0, 'rgba(126,8,10,0.92)');
      grd.addColorStop(0.7, 'rgba(104,6,9,0.62)');
      grd.addColorStop(1, 'rgba(90,4,8,0)');
      g.strokeStyle = grd; g.lineWidth = 3.2 - k * 0.9; g.lineCap = 'round';
      g.beginPath();
      g.moveTo(x0, cy + 3);
      g.quadraticCurveTo(x0 + (rnd() - 0.5) * 10, cy + drop * 0.5, x0 + (rnd() - 0.5) * 6, cy + drop);
      g.stroke();
      g.fillStyle = 'rgba(138,10,12,0.9)';
      g.beginPath(); g.arc(x0 + (rnd() - 0.5) * 6, cy + drop, 1.6 + rnd() * 1.6, 0, 7); g.fill();
    }
    // 4. a few specks thrown off the split
    for (let i = 0; i < 10; i++) {
      const a = rnd() * 7, d = 16 + rnd() * 26;
      g.fillStyle = 'rgba(120,8,10,' + (0.3 + rnd() * 0.45).toFixed(2) + ')';
      g.beginPath(); g.arc(cx + Math.cos(a) * d, cy + Math.sin(a) * d * 0.8, 0.7 + rnd() * 1.4, 0, 7); g.fill();
    }
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 2;
    return tex;
  }

  const cutMats = [];
  const cutMeshes = [];
  const MAX_CUTS = 14;
  const CUT_SIZE = { gash: [0.034, 0.055], nose: [0.022, 0.038], lip: [0.020, 0.028], graze: [0.030, 0.030] };
  const _cutV = new THREE.Vector3(), _cutN = new THREE.Vector3(), _cutQ = new THREE.Quaternion(), _cutQ2 = new THREE.Quaternion(),
    _cutP = new THREE.Vector3(), _cutAt = new THREE.Vector3(), _zz = new THREE.Vector3(0, 0, 1),
    _cutE = new THREE.Euler(), _cutSize = new THREE.Vector3();
  let cutGeo = null;

  function nearestHeadVert(local) {
    let best = null, bd = Infinity;
    for (const v of headVerts) {
      const d = (v.lx - local.x) * (v.lx - local.x) + (v.ly - local.y) * (v.ly - local.y) +
        (v.lz - local.z) * (v.lz - local.z);
      if (d < bd) { bd = d; best = v; }
    }
    return best;
  }

  // local: a point on the face in the head frame (the same one body.js reports).
  // kind: 'gash' | 'nose' | 'lip'. Returns how many cuts are on him.
  function addCut(local, kind = 'gash', dir = null) {
    if (!headBone || !headVerts.length) return 0;
    const v = nearestHeadVert(local || { x: 0, y: 0.005, z: -0.1 });
    if (!v) return 0;
    if (!cutGeo) {
      // the fallback patch, bowed back at the edges: used only if the head has no
      // triangles to project onto (a broken or empty mesh)
      cutGeo = new THREE.PlaneGeometry(1, 1, 4, 4);
      const pp = cutGeo.attributes.position;
      for (let i = 0; i < pp.count; i++) {
        const x = pp.getX(i), y = pp.getY(i);
        pp.setZ(i, -0.5 * (x * x + y * y));
      }
      cutGeo.computeVertexNormals();
    }
    const variant = Math.floor(Math.random() * 6);
    if (!cutMats[variant]) {
      const tex = cutTexture(variant);
      if (!tex) return 0;
      cutMats[variant] = new THREE.MeshBasicMaterial({
        map: tex, transparent: true, depthWrite: false, side: THREE.DoubleSide,
        polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
        toneMapped: false
      });
    }
    if (cutMeshes.length >= MAX_CUTS) {
      const old = cutMeshes.shift();
      if (old.parent) old.parent.remove(old);
    }
    const size = CUT_SIZE[kind] || CUT_SIZE.gash;
    // the cut's spot and the way the skin faces there, in the head's rest frame
    _cutN.set(v.nx, v.ny, v.nz);
    if (_cutN.lengthSq() < 1e-6) _cutN.copy(_cutP.set(v.lx, v.ly, v.lz)).normalize();
    _cutN.normalize();
    _cutP.set(v.lx + hc[0], v.ly + hc[1], v.lz + hc[2]);
    // FIX cut direction: torn skin splits across the blow. The angle is applied to the
    // projector, so the slit lies across the line of the hit on a curved face too.
    let roll = dir ? null : Math.random() * 6.283;
    if (dir) {
      _cutV.set(dir.x, dir.y, dir.z).addScaledVector(_cutN, -(_cutN.x * dir.x + _cutN.y * dir.y + _cutN.z * dir.z));
      if (_cutV.lengthSq() > 1e-6) {
        _cutV.normalize();
        const u = new THREE.Vector3(1, 0, 0).applyQuaternion(_cutQ.setFromUnitVectors(_zz, _cutN));
        const w = new THREE.Vector3(0, 1, 0).applyQuaternion(_cutQ);
        roll = Math.atan2(_cutV.dot(w), _cutV.dot(u)) + Math.PI / 2;
      }
    }
    let m = null;
    if (headSurf) {
      // project the cut onto the head's own triangles, so it hugs the curve of the face
      refreshHeadSurface();
      _cutAt.copy(_cutP).addScaledVector(_cutN, 0.004);
      _cutQ.setFromUnitVectors(_zz, _cutN);                 // projector Z = outward normal
      if (roll != null) _cutQ.multiply(_cutQ2.setFromAxisAngle(_zz, roll));
      _cutE.setFromQuaternion(_cutQ, 'XYZ');
      const g = new DecalGeometry(headSurf, _cutAt, _cutE, _cutSize.set(size[0], size[1], 0.07));
      const pa = g.attributes.position;
      if (pa && pa.count >= 3) {
        // lift every decal vertex a fraction of a millimetre along the skin normal, so
        // it draws over the skin without a depth fight and still touches it
        const na = g.attributes.normal;
        if (na) for (let i = 0; i < pa.count; i++) {
          pa.setXYZ(i, pa.getX(i) + na.getX(i) * 0.0007,
            pa.getY(i) + na.getY(i) * 0.0007, pa.getZ(i) + na.getZ(i) * 0.0007);
          pa.needsUpdate = true;
        }
        m = new THREE.Mesh(g, cutMats[variant]);
        m.position.set(-hc[0], -hc[1], -hc[2]);   // rest space -> the head bone's frame
      }
    }
    if (!m) {
      // fallback: the old bowed quad, still better than no cut at all
      m = new THREE.Mesh(cutGeo, cutMats[variant]);
      m.scale.set(size[0], size[1], 1);
      _cutP.set(v.lx, v.ly, v.lz).addScaledVector(_cutN, 0.0028);
      m.position.copy(_cutP);
      m.quaternion.setFromUnitVectors(_zz, _cutN);
      if (roll != null) m.quaternion.multiply(_cutQ2.setFromAxisAngle(_zz, roll));
    }
    m.frustumCulled = false;
    m.renderOrder = 2;
    m.visible = !farDetail; // FPS LOD (declared below, set before any cut lands)
    headBone.add(m);
    cutMeshes.push(m);
    return cutMeshes.length;
  }

  // ---- a broken nose, measured on the mesh and bent along its length
  const nose = { bend: 0, dir: 1, tip: null, y0: 0, y1: 0 };
  function findNoseTip() {
    let best = null;
    for (const v of headVerts) {
      if (Math.abs(v.lx) > 0.022) continue;          // the mid-line
      if (v.ly < -0.035 || v.ly > 0.055) continue;   // the nose's height on the face
      if (!best || v.lz < best.lz) best = v;         // the most forward point
    }
    return best;
  }
  function smooth01(t) { return t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t); }

  // the extra bend a nose with `bend` breaks adds to one head vertex
  function noseField(v) {
    if (nose.bend <= 0 || !nose.tip) return null;
    const tip = nose.tip;
    const u = smooth01((v.ly - nose.y0) / Math.max(0.02, nose.y1 - nose.y0));   // 0 tip, 1 bridge
    const h = Math.abs(v.lx) / 0.05;
    const depth = Math.abs(v.lz - tip.lz) / 0.065;
    const w = Math.max(0, 1 - h) * Math.max(0, 1 - depth);
    // under the eyes and across the bridge the bruise spreads wider
    const eye = (Math.abs(v.lx) > 0.013 && Math.abs(v.lx) < 0.058 && v.ly > -0.035 &&
      v.ly < 0.022 && v.lz < -0.045) ? 1 : 0;
    if (w <= 0.001 && !eye) return null;
    const bend = nose.bend;
    // a kink: the tip goes to the side of the hit, the bridge gives a little the other way
    const lat = 0.011 * bend * (Math.pow(1 - u, 1.4) - 0.35 * smooth01((u - 0.55) / 0.45));
    const ox = nose.dir * lat * w;
    // the impact side of the bridge is pressed in (the face is at -z)
    const side = (v.lx * nose.dir) / 0.03;
    const oz = 0.005 * bend * Math.max(0, Math.min(1, side)) * u * w;
    const oy = -0.0025 * bend * (1 - u) * w - 0.0015 * bend * eye;
    // swelling: the nose itself, and both lids under the eyes
    const sw = 0.0035 * bend * w + 0.005 * bend * eye;
    const tint = Math.min(1, 0.5 * bend * Math.max(w * 0.8, eye));
    return { ox: ox + v.nx * sw, oy: oy + v.ny * sw, oz: oz + v.nz * sw, tint };
  }

  const face = (() => {
    let spots = [];
    // PART 3 blood on the skin: drops that land on the face. They are painted into the
    // same vertex colours as the bruises, but kept in their own list, because face.sync()
    // takes its whole list from the body model and would wipe them.
    const splats = [];
    function write() {
      out.attributes.position.needsUpdate = true;
      out.attributes.color.needsUpdate = true;
      // FIX hair shining through deformation: the tint shell is a copy of the head
      // verts; move its corners with the deformed skin or swelling/bruise pokes
      // through the hair colour and the hair floats off the scalp
      syncShellVerts(headVerts);
    }
    function apply() {
      for (const v of headVerts) {
        const i3 = v.i * 3;
        verts[i3] = baseVerts[i3];
        verts[i3 + 1] = baseVerts[i3 + 1];
        verts[i3 + 2] = baseVerts[i3 + 2];
        colors[i3]=baseCol[i3]; colors[i3+1]=baseCol[i3+1]; colors[i3+2]=baseCol[i3+2];
        let tr = 0, tg = 0, tb = 0, tw = 0, ox = 0, oy = 0, oz = 0;
        let brR = 1, brG = 1, brB = 1;   // bruise multiplier, composed over blood/nose tint
        for (const s of spots) {
          const p = s.local || { x: 0, y: 0, z: -0.09 };
          const d = Math.hypot(v.lx - p.x, v.ly - p.y, v.lz - p.z);
          const r = (s.r || 0.03) * 1.7;
          if (d >= r) continue;
          let f = 1 - d / r;
          f = f * f * (3 - 2 * f);              // smooth edge, no ring
          // combat.js owns the colour: fresh red -> dark purple -> yellow-green,
          // centre darker than edge, strength by severity (amount)
          // hair must not bruise: scalp hits swell under the hair, the hair colour
          // itself never takes the bruise tint
          const isHair = tintId && tintId[v.i] === PAL.hair;
          if (!isHair) {
            const bt = bruiseTint(s.age || 0, Math.min(1, (s.amount || 0) * (1 + 0.35 * Math.min(1, s.deform || 0))), f);
            if (bt.t > 0) { brR *= bt.r; brG *= bt.g; brB *= bt.b; }
          }
          const br = f * Math.min(1, s.amount || 0);
          const df = Math.min(1, s.deform || 0) * f;
          if (df <= 0) continue;
          // FIX swelling: the push was 1.1 cm at most and the owner could not see it.
          // A haematoma lifts the skin 3 to 6 mm, and the brow, the cheekbone and the
          // lips swell most, so the numbers here are bigger and the shape is a bump with
          // a soft rim instead of a dent. The lids close over the eye.
          const eyeZone = s.zone === 'eyeL' || s.zone === 'eyeR';
          const bone = s.zone === 'temple' || s.zone === 'forehead' ? 1.3
            : s.zone === 'cheek' ? 1.2 : s.zone === 'jaw' || s.zone === 'lip' ? 1.15
              : s.zone === 'nose' ? 1.1 : 1;
          let k = (eyeZone ? -0.014 : 0.018 * bone) * df;
          if (!eyeZone) {
            // a knuckle leaves a small dent with a raised rim of swollen tissue round it
            const dm = Math.min(1, s.deform || 0);
            k += -0.0055 * dm * f * f + 0.0048 * dm * Math.sin(Math.PI * f);
          } else {
            // a swollen lid bulges at the rim and presses down at the slit: an eye
            // that is closing over, not a flat dimple
            k += 0.007 * df * Math.sin(Math.PI * Math.min(1, f * 1.4));
          }
          ox += v.nx * k; oy += v.ny * k; oz += v.nz * k;
          if (s.zone === 'nose') {
            // a nose hit again and again starts to shift sideways before it breaks
            ox += (p.x >= 0 ? 1 : -1) * 0.008 * df * br;
            oy -= 0.002 * df * br;
          }
        }
        // a blood drop that landed on the skin: a small, bright red mark that stays
        for (const sp of splats) {
          const d = Math.hypot(v.lx - sp.local.x, v.ly - sp.local.y, v.lz - sp.local.z);
          const rr = sp.r || 0.02;
          if (d >= rr) continue;
          let g = 1 - d / rr;
          g = g * g * (3 - 2 * g);
          const t = g * Math.min(1, sp.amount == null ? 0.6 : sp.amount) * 0.9;
          tr += t * 0.62; tg += t * 0.05; tb += t * 0.06; tw += t;
        }
        const nf = noseField(v);
        if (nf) {
          ox += nf.ox; oy += nf.oy; oz += nf.oz;
          if (nf.tint > 0) {
            // a broken nose is a fresh injury: red-purple, not aged
            const t = Math.min(1, nf.tint) * 0.95;
            tr += t * 0.55; tg += t * 0.12; tb += t * 0.18; tw += t;
          }
        }
        if (tw > 0) {
          const t = Math.min(1, tw) * 0.98;
          const ar = tr / tw, ag = tg / tw, ab = tb / tw;
          colors[i3] = baseCol[i3] + (ar - baseCol[i3]) * t;
          colors[i3 + 1] = baseCol[i3+1] + (ag - baseCol[i3+1]) * t;
          colors[i3 + 2] = baseCol[i3+2] + (ab - baseCol[i3+2]) * t;
        }
        colors[i3] *= brR; colors[i3 + 1] *= brG; colors[i3 + 2] *= brB;
        verts[i3] += ox; verts[i3 + 1] += oy; verts[i3 + 2] += oz;
      }
      write();
    }
    function clearCuts() {
      for (const m of cutMeshes) if (m.parent) m.parent.remove(m);
      cutMeshes.length = 0;
    }
    return {
      // take the whole list from the body model, so the face always matches the sim
      sync(list) { spots = (list || []).slice(); apply(); },
      reset() {
        spots = []; splats.length = 0;
        nose.bend = 0; nose.tip = null;
        clearCuts();
        apply();
      },
      // PART 3: a flying drop of blood landed here. local is in the head's own frame.
      splat(local, amount = 0.6, r = 0.018) {
        if (!local) return 0;
        if (splats.length >= 40) splats.shift();
        splats.push({ local: { x: local.x, y: local.y, z: local.z }, amount, r });
        apply();
        return splats.length;
      },
      splats: () => splats.length,
      apply,
      // a gash opens at a point of the face; it stays on the skin
      cut(local, kind, dir) { return addCut(local, kind || 'gash', dir || null); },
      cuts: () => cutMeshes.length,
      // a real break: the nose bends along its length. dir is the impact direction.
      breakNose(dir) {
        if (!nose.tip) {
          nose.tip = findNoseTip();
          if (!nose.tip) return 0;
          nose.y0 = nose.tip.ly - 0.02;
          nose.y1 = nose.tip.ly + 0.05;
        }
        nose.bend = Math.min(2.2, nose.bend + 1);
        const dx = dir && dir.x;          // +x is his left
        nose.dir = dx ? (dx > 0 ? 1 : -1) : (Math.random() < 0.5 ? 1 : -1);
        addCut({ x: nose.dir * 0.004, y: nose.tip.ly + 0.022, z: nose.tip.lz + 0.012 }, 'nose');
        apply();
        return +nose.bend.toFixed(2);
      },
      nose() { return { bend: +nose.bend.toFixed(2), dir: nose.dir, tip: nose.tip ? [+nose.tip.lx.toFixed(3), +nose.tip.ly.toFixed(3), +nose.tip.lz.toFixed(3)] : null }; },
      state() {
        let painted = 0, moved = 0, maxTint = 0, sample = null;
        for (const v of headVerts) {
          const i3 = v.i * 3;
          const t = 1 - colors[i3 + 1];
          if (t > 0.01) {
            painted++;
            if (t > maxTint) { maxTint = t; sample = { at: [+v.lx.toFixed(2), +v.ly.toFixed(2), +v.lz.toFixed(2)] }; }
          }
          if (Math.hypot(verts[i3] - baseVerts[i3], verts[i3 + 1] - baseVerts[i3 + 1],
            verts[i3 + 2] - baseVerts[i3 + 2]) > 1e-5) moved++;
        }
        return {
          verts: headVerts.length, spots: spots.length,
          max: +spots.reduce((m, s) => Math.max(m, s.amount || 0), 0).toFixed(2),
          painted, moved, maxTint: +maxTint.toFixed(2), sample,
          cuts: cutMeshes.length, noseBend: +nose.bend.toFixed(2), noseDir: nose.dir,
          vcol: !!mesh.material.vertexColors
        };
      }
    };
  })();

  // ---- the hoodie and jeans: grab ANY part of the clothes and the fabric stretches
  // The garment is not simulated, so the grabbed patch is pulled toward the hand as a
  // soft patch: vertices near the grab point follow the hand, easing off with distance.
  // The grab point is pinned to the body part that was grabbed (chest, collar, belly,
  // sleeve, hip, thigh), so it stays where the hand took hold while he moves. The
  // collar gets a wider, looser patch, because that is where you take hold of a man.
  // The skeleton underneath does not stretch, which is the difference between cloth
  // and rubber. Head and skin vertices are never cloth.
  const headI = headIdx;
  // skin reference from head verts: bare-arm (short sleeve) verts match it and
  // are NOT cloth — pulling a bare forearm must not stretch fabric that isn't there.
  let skinRef = null;
  if (baseCol) { let r=0,g=0,b=0,c=0;
    for (let i = 0; i < n; i++) { let wh=0;
      for (let k=0;k<4;k++) if (skinIndex[i*4+k]===headI) wh+=skinWeight[i*4+k];
      if (wh>=0.7) { r+=baseCol[i*3]; g+=baseCol[i*3+1]; b+=baseCol[i*3+2]; c++; } }
    if (c) skinRef=[r/c,g/c,b/c]; }
  const clothVerts = [];
  for (let i = 0; i < n; i++) {
    if (hidden[i]) continue;
    let wh = 0, armW = 0;
    for (let k = 0; k < 4; k++) { const bi = skinIndex[i * 4 + k];
      if (bi === headI) wh += skinWeight[i * 4 + k];
      const bn = doll.list[bi] && doll.list[bi].spec.id;
      if (bn && /^(uarm|farm|hand)/.test(bn)) armW += skinWeight[i * 4 + k]; }
    if (wh >= 0.3) continue;
    let legW = 0;
    for (let k = 0; k < 4; k++) { const bn = doll.list[skinIndex[i*4+k]] && doll.list[skinIndex[i*4+k]].spec.id;
      if (bn && /^(thigh|shin)/.test(bn)) legW += skinWeight[i*4+k]; }
    // bare legs / tight pasted shorts are NOT cloth; long basketball shorts
    // + hoodies/jackets (non-skin colour) ARE cloth and pull away
    if (skinRef && (armW >= 0.5 || legW >= 0.5)) {
      const dr=baseCol[i*3]-skinRef[0], dg=baseCol[i*3+1]-skinRef[1], db=baseCol[i*3+2]-skinRef[2];
      if (dr*dr+dg*dg+db*db < 0.006) continue;  // bare skin, no sleeve
    }
    clothVerts.push({ i, x: verts[i * 3], y: verts[i * 3 + 1], z: verts[i * 3 + 2] });
  }
  const COLLAR_Y = 1.40;

  const _t = new THREE.Vector3(), _inv = new THREE.Quaternion(), _qq = new THREE.Quaternion();
  function frameOf(id) {
    const b = doll.bodies.get(id);
    if (!b) return null;
    const t = b.rb.translation(), q = b.rb.rotation();
    _t.set(t.x, t.y, t.z);
    _qq.set(q.x, q.y, q.z, q.w);
    _inv.copy(_qq).invert();
    return { t: _t, q: _qq, inv: _inv, c: b.spec.center };
  }
  // world point -> rest-pose point, through the frame of one body part
  function toRest(id, p, outV) {
    const f = frameOf(id);
    if (!f) return null;
    outV.set(p.x - f.t.x, p.y - f.t.y, p.z - f.t.z).applyQuaternion(f.inv);
    outV.x += f.c[0]; outV.y += f.c[1]; outV.z += f.c[2];
    return outV;
  }
  function toWorld(id, r, outV) {
    const f = frameOf(id);
    if (!f) return null;
    outV.set(r.x - f.c[0], r.y - f.c[1], r.z - f.c[2]).applyQuaternion(f.q).add(f.t);
    return outV;
  }

  const cloth = (() => {
    let list = null;          // [{ v, f }] near the grabbed point, in rest space
    let grab = null;          // the grab point, in rest space
    let part = 'chest';
    let amount = 0;           // eases in and out, so the cloth never snaps
    const lastD = new THREE.Vector3();
    const _d = new THREE.Vector3(), _rest = new THREE.Vector3(), _w = new THREE.Vector3();

    const shellMap = new Map();
    let shellBase = null, shellPos = null;
    if (tintMesh && tintIdx.length) {
      shellPos = tintMesh.geometry.attributes.position.array;
      shellBase = shellPos.slice();
      for (let k = 0; k < tintIdx.length; k++) {
        const v = tintIdx[k];
        if (!shellMap.has(v)) shellMap.set(v, []);
        shellMap.get(v).push(k);
      }
    }
    function write(scale) {
      for (const it of list) {
        const i3 = it.v.i * 3;
        const f = it.f * scale;
        verts[i3] = baseVerts[i3] + lastD.x * f;
        verts[i3 + 1] = baseVerts[i3 + 1] + lastD.y * f;
        verts[i3 + 2] = baseVerts[i3 + 2] + lastD.z * f;
        const ks = shellMap.get(it.v.i);
        if (ks) for (const k of ks) {
          shellPos[k * 3] = shellBase[k * 3] + lastD.x * f;
          shellPos[k * 3 + 1] = shellBase[k * 3 + 1] + lastD.y * f;
          shellPos[k * 3 + 2] = shellBase[k * 3 + 2] + lastD.z * f;
        }
      }
      out.attributes.position.needsUpdate = true;
      if (shellPos) tintMesh.geometry.attributes.position.needsUpdate = true;
    }
    function restoreList() {
      if (!list) return;
      for (const it of list) {
        const i3 = it.v.i * 3;
        verts[i3] = baseVerts[i3]; verts[i3 + 1] = baseVerts[i3 + 1]; verts[i3 + 2] = baseVerts[i3 + 2];
        const ks = shellMap.get(it.v.i);
        if (ks) for (const k of ks) {
          shellPos[k * 3] = shellBase[k * 3];
          shellPos[k * 3 + 1] = shellBase[k * 3 + 1];
          shellPos[k * 3 + 2] = shellBase[k * 3 + 2];
        }
      }
      out.attributes.position.needsUpdate = true;
      if (shellPos) tintMesh.geometry.attributes.position.needsUpdate = true;
    }

    // PART 3 grab anywhere: hair, hands and shins are not clothes. A grab on skin must not
    // stretch the hoodie, so it drops the cloth patch instead of moving it to the collar.
    const CLOTH_OK = /^(chest|pelvis|uarm|farm|thigh|shin)/;

    // worldGrab: where the hand took hold (first call) / partId: the body part held
    function hold(worldGrab, worldHand, partId) {
      if (!clothVerts.length) return;
      if (!CLOTH_OK.test(partId || '')) {
        restoreList();
        list = null; grab = null; part = null;
        return;
      }
      const id = doll.bodies.has(partId) ? partId : 'chest';
      if (!list || id !== part) {
        restoreList();
        part = id;
        const local = toRest(part, worldGrab, _rest);
        if (!local) return;
        grab = local.clone();
        // FIX cloth: 0.20 m of patch on a black hoodie at arm's length was invisible in
        // the headset. A wider, looser patch reads as fabric.
        const R = /^uarm/.test(part) ? 0.15 : /^farm/.test(part) ? 0.22 : grab.y > COLLAR_Y - 0.06 ? 0.34 : 0.27; // shoulder fabric: little; long sleeve: more
        list = [];
        for (const v of clothVerts) {
          const d = Math.hypot(v.x - grab.x, v.y - grab.y, v.z - grab.z);
          if (d > R) continue;
          let f = 1 - d / R;
          f = f * f * (3 - 2 * f);
          list.push({ v, f });
        }
      }
      if (!list.length) return;
      // the pinned grab point now, in world space, and the pull from it to the hand
      const gw = toWorld(part, grab, _w);
      const fr = frameOf(part);
      if (!gw || !fr) return;
      _d.set(worldHand.x - gw.x, worldHand.y - gw.y, worldHand.z - gw.z).applyQuaternion(fr.inv);
      const len = _d.length();
      const maxStretch = /^uarm/.test(part) ? 0.10 : /^farm/.test(part) ? 0.30 : grab.y > COLLAR_Y - 0.06 ? 0.34 : 0.26;
      if (len > maxStretch) _d.multiplyScalar(maxStretch / len);
      // FIX cloth: a pinch. The held fabric is lifted off the body toward your hand even
      // when your hand is touching it, so the hoodie shows the pull instead of a flat
      // patch that does not move.
      const ox = grab.x - fr.c[0], oy = grab.y - fr.c[1], oz = grab.z - fr.c[2];
      const ol = Math.hypot(ox, oy, oz) || 1;
      const PINCH = 0.05;
      _d.x += ox / ol * PINCH; _d.y += oy / ol * PINCH; _d.z += oz / ol * PINCH;
      lastD.copy(_d);
      amount = Math.min(1, amount + 0.22);
      write(amount);
    }

    // returns true when the cloth is fully back, so the caller can stop asking
    function release() {
      if (!list) return true;
      amount = Math.max(0, amount - 0.18);
      write(amount);
      if (amount > 0) return false;
      list = null; grab = null;
      return true;
    }
    // the pinned grab point in world space (the game pulls the body from here)
    function anchor(outV) { return grab ? toWorld(part, grab, outV) : null; }

    return {
      hold, release, anchor,
      verts: () => clothVerts.length,
      state: () => ({ verts: clothVerts.length, held: !!list, part, patch: list ? list.length : 0,
        amount: +amount.toFixed(2), stretch: +lastD.length().toFixed(3) })
    };
  })();

  // ---- blood soaking into the fabric (placeholder, cheap: vertex colours only)
  // Fabric drinks blood: it goes dark maroon and spreads and wicks downward, unlike
  // the wet bright red running over skin. Each call adds to a per-vertex soak level.
  const soak = new Float32Array(n);
  const SOAK_RGB = [0.24, 0.02, 0.028];     // multiplier on the cloth texture, at full soak
  // body-bruise multiplier per vertex (combat.js bruiseTint), composed with the
  // blood soak so neither paint wipes the other: colour = soakColour * bruiseMul
  const bruiseMul = new Float32Array(n * 3).fill(1);
  let bodyMarks = [];
  const wet = [];                           // spots still wicking into the fabric
  let soaked = 0;
  // paint one blot, and the run below it. Split out of stain() so a wet spot can keep
  // spreading for a few seconds after the drop landed.
  function paintSoak(r, amt) {
    let touched = 0;
    for (const v of clothVerts) {
      const dx = v.x - r.x, dz = v.z - r.z, dy = v.y - r.y;
      // FIX shirt soak: the blot was 5 cm and the run 38 cm at most, which read as a
      // small patch. A drop now makes a bigger blot, the run reaches the waist, and the
      // fabric goes darker and browner the more blood it holds.
      const below = dy < 0 ? -dy : 0;
      const w = 0.075 + 0.045 * Math.min(1, soak[v.i] + amt) - below * 0.10;
      const h = Math.hypot(dx, dz * 0.6);
      if (w <= 0 || dy > 0.05 || below > 0.55 || h > w) continue;
      const f = (1 - h / w) * (dy > 0 ? 1 - dy / 0.05 : 1 - below / 0.55);
      const i3 = v.i * 3;
      const lv = soak[v.i] = Math.min(1, soak[v.i] + amt * f);
      const d = Math.pow(lv, 0.75);           // a soaked patch is darker than its edge
      colors[i3] = baseCol[i3] * (1 + (SOAK_RGB[0] - 1) * d) * bruiseMul[i3];
      colors[i3 + 1] = baseCol[i3+1] * (1 + (SOAK_RGB[1] - 1) * d) * bruiseMul[i3 + 1];
      colors[i3 + 2] = baseCol[i3+2] * (1 + (SOAK_RGB[2] - 1) * d) * bruiseMul[i3 + 2];
      touched++;
    }
    if (touched) { out.attributes.color.needsUpdate = true; soaked += touched; }
    return touched;
  }
  function stain(partId, worldPoint, amt = 0.2) {
    const id = doll.bodies.has(partId) ? partId : 'chest';
    const r = toRest(id, worldPoint, new THREE.Vector3());
    if (!r) return 0;
    const touched = paintSoak(r, amt);
    if (touched) {
      if (wet.length >= 24) wet.shift();
      wet.push({ x: r.x, y: r.y, z: r.z, t: 0, amt });
    }
    return touched;
  }
  // a wet spot keeps wicking down and outward for a few seconds: the stain spreads
  function spreadSoak(dt) {
    if (!wet.length) return;
    for (let i = wet.length - 1; i >= 0; i--) {
      const w = wet[i];
      w.t += dt;
      if (w.t > 8) { wet.splice(i, 1); continue; }
      paintSoak(w, w.amt * dt * 0.45);
    }
  }
  function clearStains() {
    wet.length = 0;
    for (const v of clothVerts) {
      soak[v.i] = 0;
      const i3 = v.i * 3;
      colors[i3]=baseCol[i3]*bruiseMul[i3]; colors[i3+1]=baseCol[i3+1]*bruiseMul[i3+1]; colors[i3+2]=baseCol[i3+2]*bruiseMul[i3+2];
    }
    soaked = 0;
    out.attributes.color.needsUpdate = true;
    limbs.clear();
  }
  // body bruises (body.js B.marks): paint each mark at its part-local spot in rest
  // space, tinted by severity/age, fading as body.js decays the amount. Skin shows
  // it full; under a hoodie/jeans it still darkens the cloth over the hurt spot.
  // Arm marks also go to the modelled limbs (separate meshes) when they exist.
  function syncBodyBruises(marks) {
    bodyMarks = (marks || []).slice();
    bruiseMul.fill(1);
    let painted = 0;
    const centres = bodyMarks.map((m) => {
      const b = doll.bodies.get(m.part);
      if (!b) return null;
      const c = b.spec.center, lp = m.local || { x: 0, y: 0, z: -0.08 };
      return { x: c[0] + lp.x, y: c[1] + lp.y, z: c[2] + lp.z,
        r: (m.r || 0.05) * 2.1, amount: m.amount || 0, age: m.age || 0 };
    }).filter(Boolean);
    if (centres.length) {
      for (const v of clothVerts) {
        let mr = 1, mg = 1, mb = 1, hit = false;
        for (const c of centres) {
          const d = Math.hypot(v.x - c.x, v.y - c.y, v.z - c.z);
          if (d >= c.r) continue;
          let f = 1 - d / c.r;
          f = f * f * (3 - 2 * f);
          const bt = bruiseTint(c.age, c.amount, f);
          if (bt.t > 0) { mr *= bt.r; mg *= bt.g; mb *= bt.b; hit = true; }
        }
        if (!hit) continue;
        const i3 = v.i * 3;
        bruiseMul[i3] = mr; bruiseMul[i3 + 1] = mg; bruiseMul[i3 + 2] = mb;
        const d = Math.pow(soak[v.i], 0.75);
        colors[i3] = baseCol[i3] * (1 + (SOAK_RGB[0] - 1) * d) * mr;
        colors[i3 + 1] = baseCol[i3+1] * (1 + (SOAK_RGB[1] - 1) * d) * mg;
        colors[i3 + 2] = baseCol[i3+2] * (1 + (SOAK_RGB[2] - 1) * d) * mb;
        painted++;
      }
    } else {
      // all faded: restore soak-only colour where a bruise used to be
      for (const v of clothVerts) {
        const i3 = v.i * 3, d = Math.pow(soak[v.i], 0.75);
        colors[i3] = baseCol[i3] * (1 + (SOAK_RGB[0] - 1) * d);
        colors[i3 + 1] = baseCol[i3+1] * (1 + (SOAK_RGB[1] - 1) * d);
        colors[i3 + 2] = baseCol[i3+2] * (1 + (SOAK_RGB[2] - 1) * d);
      }
    }
    out.attributes.color.needsUpdate = true;
    if (limbs.bruise) limbs.bruise(bodyMarks);
    return painted;
  }
  function bodyBruiseState() {
    let painted = 0, maxT = 0;
    for (const v of clothVerts) {
      const t = 1 - bruiseMul[v.i * 3 + 1];
      if (t > 0.02) { painted++; if (t > maxT) maxT = t; }
    }
    return { marks: bodyMarks.length, painted, maxTint: +maxT.toFixed(2) };
  }


  // ALIVE EYES (Universal students): moving pupils/highlights + blinking lids
  // over the GLB sclera/iris, parented to the head bone.
  const aliveEyes = [];
  if (extras.wobbleAliveEyes && headBone) {
    const st = doll.stature || 1;
    // FPS: pupil+highlight are one vertex-coloured mesh (they only ever
    // move together with gaze) -- 6 eye draws/fighter -> 4 with the lids.
    const pupilMat = new THREE.MeshBasicMaterial({ vertexColors: true });
    const _lidSkin = extras.wobbleSkin ? new THREE.Color(extras.wobbleSkin[0]*0.94, extras.wobbleSkin[1]*0.90, extras.wobbleSkin[2]*0.88) : (opts.skin ?? 0xc89f82);
    const lidMat = new THREE.MeshStandardMaterial({ color: _lidSkin, roughness: 0.72 });
    for (const sgn of [1, -1]) {
      const eye = new THREE.Group();
      eye.position.set(sgn * 0.030 * st, 0.0705 * st, -0.076 * st); // aligned to GLB iris centre
      const pGeo = new THREE.SphereGeometry(0.0026 * st, 14, 10);
      pGeo.scale(1, 1, 0.55);
      const hGeo = new THREE.SphereGeometry(0.0017 * st, 8, 6);
      hGeo.translate(0.0025 * st, 0.003 * st, -0.003 * st);
      const paint = (geo, v) => {
        const c = new Float32Array(geo.attributes.position.count * 3).fill(v);
        geo.setAttribute('color', new THREE.BufferAttribute(c, 3));
        return geo;
      };
      paint(pGeo, 0.035); paint(hGeo, 1);
      const np = pGeo.attributes.position.count, nh = hGeo.attributes.position.count;
      const merged = new THREE.BufferGeometry();
      for (const name of ['position', 'normal', 'uv', 'color']) {
        const A = pGeo.attributes[name], B = hGeo.attributes[name];
        const arr = new Float32Array(A.count * A.itemSize + B.count * B.itemSize);
        arr.set(A.array, 0); arr.set(B.array, A.count * A.itemSize);
        merged.setAttribute(name, new THREE.BufferAttribute(arr, A.itemSize));
      }
      const idx = new Uint32Array(pGeo.index.count + hGeo.index.count);
      idx.set(pGeo.index.array, 0);
      for (let i = 0; i < hGeo.index.count; i++) idx[pGeo.index.count + i] = hGeo.index.array[i] + np;
      merged.setIndex(new THREE.BufferAttribute(idx, 1));
      const pupil = new THREE.Mesh(merged, pupilMat);
      pupil.position.z = -0.004 * st;
      const lid = new THREE.Mesh(new THREE.SphereGeometry(0.013 * st, 18, 10), lidMat);
      lid.scale.set(1.12, 0.24, 0.5); lid.position.set(0, 0.0105 * st, -0.001 * st);
      eye.name = 'aliveEye'; eye.add(pupil, lid); headBone.add(eye);
      aliveEyes.push({ eye, pupil, lid, baseY: lid.position.y });
    }
  }
  const eyePhase = Math.random() * 10;
  // Cheap verlet hair: one particle per authored clump, offset scaled by
  // freedom^2. Root verts (freedom 0) never move; tips lag/swing, clamped.
  const hairRange = extras.wobblePartRanges && extras.wobblePartRanges.hair;
  const hairClumps = (extras.wobbleHair && extras.wobbleHair.maxFreedom > 0.25 && hairRange)
    ? Array.from({length: extras.wobbleHair.clumpCount||0},()=>({x:0,y:0,z:0,px:0,py:0,pz:0})) : [];
  const hairRest = hairClumps.length ? new Float32Array(verts.slice(hairRange[0]*3,(hairRange[0]+hairRange[1])*3)) : null;
  // College-adult secondary motion (tasteful, spring-damped, clamped):
  // chest/butt verts lag chest/pelvis acceleration. Adult women via authored
  // GLB flag; strong men get slight muscle lag (amp 0.25-0.35, pecs/glutes
  // sit higher+wider); nerds/lean/average men get none. The settings
  // 'Body physics' toggle (globalThis.WOBBLE_SECONDARY_MOTION) covers both.
  const secVerts=[]; // {i,w,rest:[x,y,z],kind}
  const secSel = secondaryAmpFor(opts.student, extras);
  const secAmp = secSel.amp, secMuscle = secSel.muscle && secAmp > 0;
  // muscle is stiffer and settles faster than soft tissue: no jelly
  const secK = secMuscle ? 130 : 90, secDamp = secMuscle ? 14 : 10.5,
        secGain = secMuscle ? 0.45 : 0.55, secTouch = secMuscle ? 0.45 : 1;
  if (secAmp > 0) {
    const H=extras.wobbleAuthoredHeight||(secMuscle?1.80:1.63), amp=secAmp;
    const cY=secMuscle?0.755:0.745, bY=secMuscle?0.555:0.545,
          sig=secMuscle?0.05:0.045, bSig=secMuscle?0.04:sig,
          cX=secMuscle?0.085:0.065, bX=secMuscle?0.080:0.070,
          cXw=secMuscle?0.095:0.075, bXw=secMuscle?0.095:0.085,
          z0=secMuscle?0.04:0.035, bZ0=secMuscle?0.055:0.035;
    for(let i=0;i<n;i++){
      const x=verts[i*3],y=verts[i*3+1],z=verts[i*3+2],yn=y/H;
      // authored +Z front is flipped to -Z in verts
      const chestW=Math.exp(-(((yn-cY)/sig)**2))*Math.max(0,Math.min(1,(-z-z0)/0.05))
        *Math.max(0,1-Math.abs(Math.abs(x)-cX)/cXw);
      const buttW=Math.exp(-(((yn-bY)/bSig)**2))*Math.max(0,Math.min(1,(z-bZ0)/0.05))
        *Math.max(0,1-Math.abs(Math.abs(x)-bX)/bXw);
      if(chestW>0.03) secVerts.push({i,w:chestW*amp,kind:0,rest:[x,y,z]});
      else if(buttW>0.03) secVerts.push({i,w:buttW*amp,kind:1,rest:[x,y,z]});
    }
  }
  const secState=[{x:0,y:0,z:0,vx:0,vy:0,vz:0,px:null},{x:0,y:0,z:0,vx:0,vy:0,vz:0,px:null}];
  const secBones=[boneList[1],boneList[0]]; // chest, pelvis doll bodies
  let hairPrevHead = null;
  // Lip gloss shader: COLOR_0 alpha mask -> lower roughness on existing lips.
  if (extras.wobbleLipGloss && geo.attributes.color && geo.attributes.color.itemSize >= 4) {
    const ca = geo.attributes.color, gloss = new Float32Array(n);
    for (let i=0;i<n;i++) gloss[i]=Math.max(0,Math.min(1,(1-ca.getW(i))/0.45));
    out.setAttribute('aGloss', new THREE.BufferAttribute(gloss,1));
    const sparkle = extras.wobbleLipGloss.sparkle ?? 0;
    mat.onBeforeCompile = (sh)=>{
      sh.vertexShader = 'attribute float aGloss; varying float vGloss; varying vec3 vLipWorld;\n' + sh.vertexShader
        .replace('#include <begin_vertex>','#include <begin_vertex>\n vGloss=aGloss;')
        .replace('#include <worldpos_vertex>','#include <worldpos_vertex>\n vLipWorld = (modelMatrix * vec4(transformed,1.0)).xyz;');
      sh.fragmentShader = 'varying float vGloss; varying vec3 vLipWorld;\n' + sh.fragmentShader
        .replace('#include <roughnessmap_fragment>','#include <roughnessmap_fragment>\n roughnessFactor = mix(roughnessFactor, '+(extras.wobbleLipGloss.roughness??0.2).toFixed(3)+', vGloss);')
        .replace('#include <opaque_fragment>', `
          // subtle lip sparkle: sparse micro-glints inside the gloss mask,
          // view-dependent so they twinkle as the head moves, never glitter
          float lipHash = fract(sin(dot(floor(vLipWorld*1400.0).xy + floor(vLipWorld*1400.0).z, vec2(12.9898,78.233))) * 43758.5453);
          float lipGlint = step(0.965, lipHash) * vGloss * ${sparkle.toFixed(2)};
          outgoingLight += vec3(1.0,0.92,0.96) * lipGlint * 0.22;
          #include <opaque_fragment>`);
    };
    mat.customProgramCacheKey = ()=>'wobble-lip-gloss-'+sparkle;
  }

  // ---- separate modelled arms and hands (see makeLimbs)
  const limbs = opts.noLimbs
    ? { group: new THREE.Group(), update() {}, bloody() {}, bruise() {}, clear() {}, setVisible() {}, count: 0 }
    : makeLimbs(THREE, doll, { sleeve: opts.sleeveColor ?? (LOOK && LOOK.sleeve) ?? sampleColor(mat, 0x2a2c31), skin: opts.skin, handModel: opts.handModel || null });
  group.add(limbs.group);

  const _p = new THREE.Vector3(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(1, 1, 1);
  const _m = new THREE.Matrix4();

  function update(dt) {
    // the wet spots in the shirt keep spreading between frames
    spreadSoak(dt > 0 ? dt : 1 / 72);
    for (let i = 0; i < bones.length; i++) {
      const b = boneList[i];
      const t = b.rb.translation();
      const q = b.rb.rotation();
      _p.set(t.x, t.y, t.z);
      _q.set(q.x, q.y, q.z, q.w);
      _m.compose(_p, _q, _s);
      bones[i].matrix.copy(_m);
      bones[i].matrixWorld.copy(_m);
    }
    // no parent chain, so the world matrices are the local ones
    mesh.skeleton.update();
    if (aliveEyes.length) {
      const t = (typeof performance !== 'undefined' ? performance.now() : Date.now()) / 1000 + eyePhase;
      const blinkCycle = t % 3.7;
      const blink = blinkCycle < 0.16 ? Math.sin(blinkCycle / 0.16 * Math.PI) : 0;
      const gazeX = Math.sin(Math.floor(t * 0.7) * 2.39) * 0.0035;
      const gazeY = Math.cos(Math.floor(t * 0.53) * 1.71) * 0.0022;
      for (const e of aliveEyes) {
        e.pupil.position.x = gazeX; e.pupil.position.y = gazeY; // highlight rides the merged mesh
        e.lid.position.y = e.baseY - blink * 0.016;
        e.lid.scale.y = 0.28 + blink * 0.75;
      }
    }
    if (hairClumps.length && headBone) {
      const hp = headBone.getWorldPosition(new THREE.Vector3());
      const hq = headBone.getWorldQuaternion(new THREE.Quaternion()).invert();
      const dts = Math.min(0.033, Math.max(0.004, dt||1/72));
      let ax=0, ay=-2.2, az=0;
      if (hairPrevHead) { const k=0.55/(dts*dts); ax-=(hp.x-hairPrevHead.x)*k*0.02; ay-=(hp.y-hairPrevHead.y)*k*0.02; az-=(hp.z-hairPrevHead.z)*k*0.02; }
      hairPrevHead = hp.clone();
      const acc = new THREE.Vector3(ax,ay,az).applyQuaternion(hq);
      for (const c of hairClumps) {
        const vx=(c.x-c.px)*0.86, vy=(c.y-c.py)*0.86, vz=(c.z-c.pz)*0.86;
        c.px=c.x; c.py=c.y; c.pz=c.z;
        c.x+=vx+(acc.x- c.x*42)*dts*dts; c.y+=vy+(acc.y- c.y*42)*dts*dts; c.z+=vz+(acc.z- c.z*42)*dts*dts;
        const m=Math.hypot(c.x,c.y,c.z); if(m>0.01){c.x*=0.01/m;c.y*=0.01/m;c.z*=0.01/m;}   // C7: 1 cm hair cap (was 4.5 cm: front hair fell into eyes)
      }
      const U=out.attributes.uv && out.attributes.uv.array;
      if (U) { const P=out.attributes.position.array;
        for(let i=0;i<hairRange[1];i++){const v=hairRange[0]+i, cl=Math.min(hairClumps.length-1,Math.max(0,Math.floor(U[v*2]*64))), fr=Math.max(0,Math.min(1,U[v*2+1])), w=fr*fr, c=hairClumps[cl];
          P[v*3]=hairRest[i*3]+c.x*w; P[v*3+1]=hairRest[i*3+1]+c.y*w; P[v*3+2]=hairRest[i*3+2]+c.z*w;}
        out.attributes.position.needsUpdate=true;
      }
    }
    if (secVerts.length) {
      const on = globalThis.WOBBLE_SECONDARY_MOTION !== false;
      const dts=Math.min(0.033,Math.max(0.004,dt||1/72));
      for(let k=0;k<2;k++){
        const st=secState[k], rb=secBones[k] && secBones[k].rb;
        if(!rb||!on){st.x=st.y=st.z=st.vx=st.vy=st.vz=0;st.px=null;continue;}
        const t=rb.translation(), q=rb.rotation();
        const inv=new THREE.Quaternion(q.x,q.y,q.z,q.w).invert();
        let ax=0,ay=0,az=0;
        if(st.px){const kk=1/(dts*dts);ax=-(t.x-st.px.x)*kk;ay=-(t.y-st.px.y)*kk;az=-(t.z-st.px.z)*kk;}
        st.px={x:t.x,y:t.y,z:t.z};
        const acc=new THREE.Vector3(ax,ay,az).applyQuaternion(inv);
        const clampA=(v)=>Math.max(-14,Math.min(14,v));
        // spring: women k=90/damp 10.5, muscle k=130/damp 14 (stiffer,
        // settles faster); both clamped below, no jelly wobble
        st.vx+=(clampA(acc.x)*secGain-st.x*secK-st.vx*secDamp)*dts;
        st.vy+=(clampA(acc.y)*secGain-st.y*secK-st.vy*secDamp)*dts;
        st.vz+=(clampA(acc.z)*secGain-st.z*secK-st.vz*secDamp)*dts;
        st.x+=st.vx*dts;st.y+=st.vy*dts;st.z+=st.vz*dts;
        const m=Math.hypot(st.x,st.y,st.z),mx=k?0.006:0.008;
        if(m>mx){st.x*=mx/m;st.y*=mx/m;st.z*=mx/m;}
      }
      const P=out.attributes.position.array;
      for(const v of secVerts){const st=secState[v.kind];
        P[v.i*3]=v.rest[0]+st.x*v.w;P[v.i*3+1]=v.rest[1]+st.y*v.w;P[v.i*3+2]=v.rest[2]+st.z*v.w;}
      out.attributes.position.needsUpdate=true;
    }
    limbs.update();
  }

  // FPS LOD: pupils/lids/cuts are mm-scale - 6+ draws/fighter invisible past
  // a few metres. vr.js calls setFarDetail(dist > 7) on its LOD tick.
  let farDetail = false;
  function setFarDetail(far) {
    if (far === farDetail) return farDetail;
    farDetail = far;
    for (const e of aliveEyes) e.eye.visible = !far;
    for (const m of cutMeshes) m.visible = !far;
    return farDetail;
  }
  return {
    group, mesh, tint: tintMesh, bones, update, face, cloth, stain, clearStains, limbs,
    setFarDetail, aliveEyes: aliveEyes.length, secondaryVerts: secVerts.length,
    secondaryAmp: secAmp, secondaryMuscle: secMuscle,
    // touch-driven secondary motion: a hand/push impulse rings the spring
    // (muscle impulse scaled down; no secondary verts = no-op, e.g. nerds)
    touchSecondary(kind, strength = 1) {
      if (!secVerts.length || globalThis.WOBBLE_SECONDARY_MOTION === false) return false;
      const st = secState[kind === 'butt' ? 1 : 0]; if (!st) return false;
      const a = Math.max(0, Math.min(2, strength)) * secTouch;
      st.vy -= 0.10 * a; st.vz += 0.06 * a; return true;
    },
    syncBodyBruises, bodyBruiseState,
    arms: { hiddenVerts: hidden.reduce((a, b) => a + b, 0), hiddenTris, debug: DEBUG_ARMS },
    look: LOOK ? { hoodie: LOOK.hoodie, shorts: LOOK.shorts, hair: LOOK.hair, tris: tintIdx.length / 3, hairTris: triPal ? triPal.reduce((a, b) => a + (b === PAL.hair ? 1 : 0), 0) : -1, dbg: lookDbg, verts: tintId.reduce((a, b) => a + (b ? 1 : 0), 0) } : null,
    soakState: () => ({ soakedVerts: soak.reduce((a, b) => a + (b > 0.05 ? 1 : 0), 0) }),
    triangles: out.index ? out.index.count / 3 : n / 3
  };
}

// the average colour of a material (its texture when it has one), for the sleeves
function sampleColor(mat, fallback) {
  try {
    const img = mat.map && mat.map.image;
    if (img && typeof document !== 'undefined') {
      const c = document.createElement('canvas');
      c.width = c.height = 16;
      const g = c.getContext('2d');
      g.drawImage(img, 0, 0, 16, 16);
      const d = g.getImageData(0, 0, 16, 16).data;
      // the darkest third of the texels is the hoodie on this asset (black hoodie)
      const px = [];
      for (let i = 0; i < d.length; i += 4) px.push([d[i], d[i + 1], d[i + 2]]);
      px.sort((a, b) => (a[0] + a[1] + a[2]) - (b[0] + b[1] + b[2]));
      const k = Math.max(1, Math.floor(px.length / 3));
      let r = 0, gg = 0, b = 0;
      for (let i = 0; i < k; i++) { r += px[i][0]; gg += px[i][1]; b += px[i][2]; }
      return (Math.round(r / k) << 16) | (Math.round(gg / k) << 8) | Math.round(b / k);
    }
  } catch (e) { /* tainted canvas or no DOM: use the fallback */ }
  return fallback;
}

// =====================================================================================
// makeLimbs: modelled arms and hands, separate from the body mesh. Sleeves ride the
// upper-arm and forearm bodies, a fist rides each hand body, so he can actually punch.
// Kept deliberately cheap for Quest 3S: one shared geometry per shape, two materials,
// 14 draw calls for both arms. Blood on his knuckles is a vertex-colour stain.
// PLACEHOLDER QUALITY: shapes are simple; swap in a sculpted arm/hand GLB later by
// replacing the geometries here (keep the same body-local frames).
// =====================================================================================

// =====================================================================================
// OWNER: no double-sided band-aids. A garment shell with a hole in it showed the street
// through the hole, and drawing the back faces only showed the hollow inside. This closes
// the shell for real: it finds every boundary edge (an edge used by one triangle), walks
// the open loops, and fills each loop with a triangle fan around its own centre. The new
// centre vertex takes the average position, normal, uv, skin weights and colour of the
// loop, so a cap moves with the body and matches the garment colour around it.
// It runs on every character mesh that this loader builds: the body shell and the coloured
// clothing shell, on every model, with no exception.
// =====================================================================================
function capOpenEdges(THREE, geo) {
  const indexAttr = geo.getIndex();
  if (!indexAttr) return 0;
  const idx = Array.from(indexAttr.array);
  const edge = new Map();
  const key = (a, b) => (a < b ? a + ':' + b : b + ':' + a);
  for (let i = 0; i < idx.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const kk = key(idx[i + k], idx[i + (k + 1) % 3]);
      edge.set(kk, (edge.get(kk) || 0) + 1);
    }
  }
  const open = [];
  for (const [kk, c] of edge) if (c === 1) { const p2 = kk.split(':'); open.push([+p2[0], +p2[1]]); }
  if (!open.length) return 0;
  const nbr = new Map();
  for (const [a, b] of open) {
    if (!nbr.has(a)) nbr.set(a, []);
    if (!nbr.has(b)) nbr.set(b, []);
    nbr.get(a).push(b); nbr.get(b).push(a);
  }
  const used = new Set();
  const loops = [];
  for (const [a0] of open) {
    if (used.has(a0)) continue;
    const loop = [];
    let cur = a0, prev = -1;
    for (let g = 0; g < 100000; g++) {
      if (used.has(cur)) break;
      used.add(cur); loop.push(cur);
      const ns = nbr.get(cur) || [];
      let nxt = -1;
      for (const v of ns) if (v !== prev && !used.has(v)) { nxt = v; break; }
      if (nxt < 0) break;
      prev = cur; cur = nxt;
    }
    if (loop.length >= 3) loops.push(loop);
  }
  if (!loops.length) return 0;

  const attrs = ['position', 'normal', 'uv', 'skinIndex', 'skinWeight', 'color'];
  const store = {};
  for (const name of attrs) {
    const a = geo.getAttribute(name);
    if (!a) continue;
    store[name] = { item: a.itemSize, arr: Array.from(a.array) };
  }
  const nOld = geo.getAttribute('position').count;
  let added = 0, tris = 0;
  for (const loop of loops) {
    // a cap vertex with no skin weight is pulled to the world origin and smears the whole
    // mesh across the screen. Only cap a loop whose vertices carry weight, and take the
    // weights of the first weighted vertex if the average comes out empty.
    const swAttr = geo.getAttribute('skinWeight');
    let wsum = 0;
    if (swAttr) for (const v of loop) for (let k = 0; k < 4; k++) wsum += swAttr.array[v * 4 + k];
    if (swAttr && wsum < 1e-6) continue;
    // a cap that bridges two bones is dragged apart when he falls or gets up, and that is
    // the smear the owner sees in motion. Only close a loop whose vertices ride one bone.
    {
      const siA = geo.getAttribute('skinIndex');
      let boneA = -1, multi = false;
      if (siA) for (const v of loop) {
        let bi = 0, bw = -1;
        for (let k = 0; k < 4; k++) { const w = swAttr.array[v * 4 + k]; if (w > bw) { bw = w; bi = siA.array[v * 4 + k]; } }
        if (bw < 0.4) { multi = true; break; }
        if (boneA < 0) boneA = bi; else if (bi !== boneA) { multi = true; break; }
      }
      if (multi) continue;
    }
    // a loop that spans more than 30 cm is not one hole: two boundaries were joined by a
    // shared vertex, and fanning it draws a huge triangle across the screen. Leave it open.
    {
      const P0 = geo.getAttribute('position').array;
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity;
      for (const v of loop) {
        const x = P0[v * 3], y = P0[v * 3 + 1], z = P0[v * 3 + 2];
        if (x < x0) x0 = x; if (x > x1) x1 = x;
        if (y < y0) y0 = y; if (y > y1) y1 = y;
        if (z < z0) z0 = z; if (z > z1) z1 = z;
      }
      // FIX jean spikes: 30 cm fans with a rigid centre stretched into spikes when
      // the loop's blended verts folded limp on a KO. Only small holes get capped.
      if (Math.hypot(x1 - x0, y1 - y0, z1 - z0) > 0.16) continue;
    }
    // the centre of the hole, in every attribute, averaged over the loop
    const cIdx = nOld + added++;
    for (const name in store) {
      const { item, arr } = store[name];
      for (let c = 0; c < item; c++) {
        let sum = 0;
        for (const v of loop) sum += arr[v * item + c];
        arr.push(sum / loop.length);
      }
    }
    // skin weights must stay a unit sum, or the solver squashes the cap.
    // FIX: averaging skinIndex gave fractional bone ids (e.g. 4.5); the GPU
    // truncates them to an unrelated bone and CPU skinning reads NaN. A cap
    // rides its loop's dominant bone, rigidly, with integer indices.
    const sw = store.skinWeight, si = store.skinIndex;
    if (sw && si) {
      const boneW = new Map();
      for (const v of loop) for (let k = 0; k < 4; k++) {
        const b = Math.round(si.arr[v * 4 + k]), w = sw.arr[v * 4 + k];
        if (w > 0) boneW.set(b, (boneW.get(b) || 0) + w);
      }
      let bestBone = 0, bestW = -1;
      for (const [b, w] of boneW) if (w > bestW) { bestW = w; bestBone = b; }
      si.arr[cIdx * 4] = bestBone; si.arr[cIdx * 4 + 1] = 0;
      si.arr[cIdx * 4 + 2] = 0; si.arr[cIdx * 4 + 3] = 0;
      sw.arr[cIdx * 4] = 1; sw.arr[cIdx * 4 + 1] = 0;
      sw.arr[cIdx * 4 + 2] = 0; sw.arr[cIdx * 4 + 3] = 0;
    } else if (sw) {
      let tot = 0;
      for (let k = 0; k < 4; k++) tot += sw.arr[cIdx * 4 + k];
      if (tot > 1e-6) for (let k = 0; k < 4; k++) sw.arr[cIdx * 4 + k] /= tot;
    }
    // averaged normals shrink; renormalise the cap centre normal
    if (store.normal) {
      const na = store.normal.arr, o = cIdx * 3;
      const nl = Math.hypot(na[o], na[o + 1], na[o + 2]);
      if (nl > 1e-6) { na[o] /= nl; na[o + 1] /= nl; na[o + 2] /= nl; }
    }
    // winding: a cap faces the way the surface around the hole faces
    const P = store.position.arr, N = store.normal ? store.normal.arr : null;
    let nx = 0, ny = 0, nz = 0;
    if (N) for (const v of loop) { nx += N[v * 3]; ny += N[v * 3 + 1]; nz += N[v * 3 + 2]; }
    for (let i = 0; i < loop.length; i++) {
      const a = loop[i], b = loop[(i + 1) % loop.length];
      const ax = P[a * 3], ay = P[a * 3 + 1], az = P[a * 3 + 2];
      const bx = P[b * 3], by = P[b * 3 + 1], bz = P[b * 3 + 2];
      const cx = P[cIdx * 3], cy = P[cIdx * 3 + 1], cz = P[cIdx * 3 + 2];
      const ux = bx - ax, uy = by - ay, uz = bz - az;
      const vx = cx - ax, vy = cy - ay, vz = cz - az;
      const fxn = uy * vz - uz * vy, fyn = uz * vx - ux * vz, fzn = ux * vy - uy * vx;
      if (N && fxn * nx + fyn * ny + fzn * nz < 0) idx.push(a, cIdx, b);
      else idx.push(a, b, cIdx);
      tris++;
    }
  }
  for (const name in store) {
    const { item, arr } = store[name];
    const a = geo.getAttribute(name);
    // keep skinIndex an integer attribute like the source geometry
    const made = name === 'skinIndex' ? new Uint16Array(arr) : new Float32Array(arr);
    const attr = new THREE.BufferAttribute(made, item);
    if (a.normalized) attr.normalized = true;
    geo.setAttribute(name, attr);
  }
  geo.setIndex(idx);
  return tris;
}


// =====================================================================================
// makeShorts: a real pair of shorts, built in code. A lofted tube runs from the waist to
// the crotch, then one tube per leg down to mid-thigh, and every hem is closed with a fan
// so the garment is a solid shell and not a painted region. Vertices are weighted to the
// pelvis and the two thigh bones by distance, so the shorts bend with his legs.
// =====================================================================================
export function makeShorts(THREE, doll, segs, ids, skeleton, colorHex) {
  const pi = ids.indexOf('pelvis'), li = ids.indexOf('thighL'), ri = ids.indexOf('thighR');
  if (pi < 0 || li < 0 || ri < 0) return null;
  const pel = segs[pi], tl = segs[li], tr = segs[ri];
  const dist = (px, py, pz, sg) => {
    const y = Math.max(sg.y - sg.hh, Math.min(sg.y + sg.hh, py));
    return Math.hypot(px - sg.x, py - y, pz - sg.z) - sg.r;
  };
  const pos = [], idx = [], skinI = [], skinW = [], col = [];
  const c = new THREE.Color(colorHex);
  const RING = 16;
  function ring(y, rx, rz, cx = 0, cz = 0) {
    const start = pos.length / 3;
    for (let k = 0; k < RING; k++) {
      const a = (k / RING) * Math.PI * 2;
      pos.push(cx + Math.cos(a) * rx, y, cz + Math.sin(a) * rz);
      col.push(c.r, c.g, c.b);
    }
    return start;
  }
  function bridge(a, b) {
    for (let k = 0; k < RING; k++) {
      const k2 = (k + 1) % RING;
      idx.push(a + k, b + k2, b + k, a + k, a + k2, b + k2);
    }
  }
  function cap(start, y, cx, cz, down) {
    const centre = pos.length / 3;
    pos.push(cx, y, cz); col.push(c.r, c.g, c.b);
    for (let k = 0; k < RING; k++) {
      const k2 = (k + 1) % RING;
      if (down) idx.push(centre, start + k, start + k2);
      else idx.push(centre, start + k2, start + k);
    }
  }
  // GARMENT, not tubes (owner: shorts looked like tubes wrapped round legs):
  // waistband band, hip loft, elliptical leg openings that flare to a hem band,
  // open hems folded inside (no solid cap disc across the leg), side stripe.
  const dark = c.clone().multiplyScalar(0.55), stripe = c.clone().lerp(new THREE.Color(0xffffff), 0.55);
  function ringC(y, rx, rz, cx, cz, cc, stripeSide) {
    const start = pos.length / 3;
    for (let k = 0; k < RING; k++) {
      const a = (k / RING) * Math.PI * 2;
      pos.push(cx + Math.cos(a) * rx, y, cz + Math.sin(a) * rz);
      const isStripe = stripeSide && Math.cos(a) * stripeSide > 0.92;
      const cc2 = isStripe ? stripe : cc;
      col.push(cc2.r, cc2.g, cc2.b);
    }
    return start;
  }
  const yTop = pel.y + pel.hh * 0.98, yBand = pel.y + pel.hh * 0.62, yHip = pel.y + pel.hh * 0.10, yCrotch = pel.y - pel.hh * 0.80;
  const rTop = pel.r * 1.30, rHip = pel.r * 1.48;
  const a0 = ringC(yTop, rTop, rTop * 0.76, 0, 0, dark, false);          // waistband top
  const aB = ringC(yBand, rTop * 1.04, rTop * 0.80, 0, 0, dark, false);   // waistband bottom
  const a1 = ringC(yHip, rHip, rHip * 0.82, 0, 0, c, 0);
  const a2 = ringC(yCrotch, pel.r * 1.34, pel.r * 0.98, 0, 0, c, 0);
  bridge(a0, aB); bridge(aB, a1); bridge(a1, a2);
  cap(a0, yTop, 0, 0, false);                 // closed at the waist, under the hoodie
  for (const sg of [tl, tr]) {
    const yHem = sg.y - sg.hh * 0.72;
    const yHemBand = yHem + 0.035;
    const rLeg = sg.r * 1.58;
    const b0 = ringC(yCrotch + 0.03, rLeg * 1.02, rLeg * 0.88, sg.x, sg.z, c, Math.sign(sg.x) || 1);
    const b1 = ringC(yHemBand, rLeg * 1.10, rLeg * 0.94, sg.x, sg.z, c, Math.sign(sg.x) || 1);   // flare
    const b2 = ringC(yHem, rLeg * 1.12, rLeg * 0.96, sg.x, sg.z, dark, false);   // hem band
    const b3 = ringC(yHem + 0.045, rLeg * 0.94, rLeg * 0.80, sg.x, sg.z, dark, false); // folded inside
    bridge(b0, b1); bridge(b1, b2); bridge(b2, b3);
  }
  const nv = pos.length / 3;
  for (let i = 0; i < nv; i++) {
    const px = pos[i * 3], py = pos[i * 3 + 1], pz = pos[i * 3 + 2];
    const cand = [[pi, dist(px, py, pz, pel)], [li, dist(px, py, pz, tl)], [ri, dist(px, py, pz, tr)]];
    cand.sort((a, b) => a[1] - b[1]);
    const w0 = 1 / (cand[0][1] * cand[0][1] + 0.0008);
    const w1 = 1 / (cand[1][1] * cand[1][1] + 0.0008);
    const sum = w0 + w1;
    skinI.push(cand[0][0], cand[1][0], 0, 0);
    skinW.push(w0 / sum, w1 / sum, 0, 0);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.setAttribute('skinIndex', new THREE.BufferAttribute(new Uint16Array(skinI), 4));
  geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinW, 4));
  // rings/bridge/caps already wind outward (verified normals); flipping here made
  // every face inward, so FrontSide culled the near surface and shorts read see-through
  geo.setIndex(idx);
  geo.computeVertexNormals();
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, roughness: 0.95, metalness: 0 });
  const m = new THREE.SkinnedMesh(geo, mat);
  m.castShadow = true; m.receiveShadow = true; m.frustumCulled = false;
  m.bind(skeleton);
  return m;
}

export function makeLimbs(THREE, doll, opts = {}) {
  const group = new THREE.Group();
  group.name = 'limbs';
  const sleeveMat = new THREE.MeshStandardMaterial({ color: opts.sleeve ?? 0x2a2c31, roughness: 0.95, vertexColors: true });
  const skinMat = new THREE.MeshStandardMaterial({ color: opts.skin ?? 0xc89f82, roughness: 0.6, vertexColors: true });

  function colored(geo) {
    const c = new Float32Array(geo.attributes.position.count * 3).fill(1);
    geo.setAttribute('color', new THREE.BufferAttribute(c, 3));
    return geo;
  }
  // FPS merge: shoulder into upper-arm, cuff into forearm (same material,
  // rigid offsets) -- 10 limb draws/fighter -> 6, identical silhouette.
  function mergePair(a, b, m4) {
    b.applyMatrix4(m4);
    const attrs = ['position', 'normal', 'uv', 'color'];
    const out = new THREE.BufferGeometry();
    for (const name of attrs) {
      const A = a.attributes[name], B = b.attributes[name];
      const arr = new Float32Array(A.count * A.itemSize + B.count * B.itemSize);
      arr.set(A.array, 0); arr.set(B.array, A.count * A.itemSize);
      out.setAttribute(name, new THREE.BufferAttribute(arr, A.itemSize));
    }
    const ia = a.index.array, ib = b.index.array, off = a.attributes.position.count;
    const idx = new Uint32Array(ia.length + ib.length);
    idx.set(ia, 0);
    for (let i = 0; i < ib.length; i++) idx[ia.length + i] = ib[i] + off;
    out.setIndex(new THREE.BufferAttribute(idx, 1));
    return out;
  }
  function spanOf(id) {
    const b = doll.bodies.get(id);
    if (!b) return { hh: 0.08, r: 0.05 };
    return { hh: b.spec.hh ?? 0.08, r: b.spec.r ?? 0.05 };
  }
  const parts = [];
  for (const side of ['L', 'R']) {
    const ua = spanOf('uarm' + side), fa = spanOf('farm' + side);
    // a loose hoodie sleeve: wider than the physics capsule, slightly tapered, reaching
    // from the joint above to the joint below so there is no gap at the elbow
    const uLen = 2 * ua.hh + 2 * ua.r + 0.02, fLen = 2 * fa.hh + 2 * fa.r;
    const uGeo = colored(new THREE.CylinderGeometry(ua.r * 0.92, ua.r * 0.82, uLen, 10, 4));
    const fGeo = colored(new THREE.CylinderGeometry(fa.r * 0.82, fa.r * 0.72, fLen, 10, 4));
    const cuffGeo = colored(new THREE.TorusGeometry(fa.r * 0.72, 0.012, 6, 12));
    const shoulderGeo = colored(new THREE.SphereGeometry(ua.r * 0.95, 10, 8));
    const m4 = new THREE.Matrix4();
    const u = new THREE.Mesh(
      mergePair(uGeo, shoulderGeo, m4.makeTranslation(0, uLen / 2 - ua.r * 0.6, 0)), sleeveMat);
    const f = new THREE.Mesh(
      mergePair(fGeo, cuffGeo, m4.makeRotationX(Math.PI / 2).setPosition(0, -fLen / 2 + 0.01, 0)),
      sleeveMat);
    // the fist: palm block, rolled fingers, knuckle ridge and a thumb across the front
    const hand = new THREE.Group();
    let knuckles = null;
    // OWNER: the hands were placeholder boxes. Now the same sculpted hand the player wears
    // (assets/hand.glb) rides each hand body, curled into a fist. rigHand measures the
    // model's own wrist, finger and palm axes, so the hand is not guessed at: its fingers
    // point -Z and its palm -Y in the rig frame. The hand body's capsule axis is Y, so the
    // rig is turned to point the fingers down the arm (-Y) and the palm inward (+X on the
    // left, -X on the right), and the wrist is lifted to the top of the body.
    if (opts.handModel) {
      const rig = rigHand(THREE, cloneSkinned(opts.handModel), side === 'L' ? 'R' : 'L');
      applyCurlTo(THREE, rig.chains, 1);           // a closed fist, as the physics body is
      const qx = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);
      const qy = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), side === 'L' ? -Math.PI / 2 : Math.PI / 2);
      rig.root.quaternion.copy(qy.multiply(qx));
      rig.root.scale.setScalar(0.86);
      rig.root.position.set(0, 0.045, 0);
      rig.root.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.frustumCulled = false; } });
      hand.add(rig.root);
      // WRIST FIX (owner: "wrists invisible test tubes"): the sculpted hand
      // met the sleeve as a bare tube end with no skin between. A skin wrist
      // capsule bridges cuff -> palm, overlapping both, so no hollow tube
      // end or floating hand is ever visible. Rigid in hand space: no stretch.
      const wrist = new THREE.Mesh(
        colored(new THREE.CapsuleGeometry(0.027, 0.055, 4, 10)), skinMat);
      wrist.position.y = 0.052;
      wrist.castShadow = true; wrist.frustumCulled = false;
      hand.add(wrist);
      knuckles = rig.root;
    } else {
      const palm = new THREE.Mesh(colored(new THREE.BoxGeometry(0.045, 0.085, 0.085, 2, 3, 3)), skinMat);
      palm.position.set(0, 0.0, 0);
      const fingers = new THREE.Mesh(colored(new THREE.CapsuleGeometry(0.024, 0.06, 4, 8)), skinMat);
      fingers.rotation.x = Math.PI / 2; fingers.position.set(0, -0.045, 0.0);
      const thumb = new THREE.Mesh(colored(new THREE.CapsuleGeometry(0.013, 0.035, 4, 6)), skinMat);
      const sgn = side === 'L' ? 1 : -1;
      thumb.position.set(sgn * 0.018, -0.02, -0.03); thumb.rotation.set(0.5, 0, -sgn * 0.9);
      const wrist = new THREE.Mesh(colored(new THREE.CylinderGeometry(0.026, 0.028, 0.05, 8)), skinMat);
      wrist.position.y = 0.055;
      hand.add(palm, fingers, thumb, wrist);
      knuckles = fingers;
    }
    for (const m of [u, f]) { m.castShadow = true; m.frustumCulled = false; }
    group.add(u, f, hand);
    parts.push({ id: 'uarm' + side, o: u }, { id: 'farm' + side, o: f }, { id: 'hand' + side, o: hand, knuckles });
  }
  const bodies = parts.map((p) => doll.bodies.get(p.id));

  function update() {
    for (let i = 0; i < parts.length; i++) {
      const b = bodies[i];
      if (!b) continue;
      const t = b.rb.translation(), q = b.rb.rotation();
      parts[i].o.position.set(t.x, t.y, t.z);
      parts[i].o.quaternion.set(q.x, q.y, q.z, q.w);
    }
  }
  // blood on his knuckles / sleeve: tint the vertices nearest a local direction
  function bloody(id, amt = 0.3) {
    const p = parts.find((x) => x.id === id);
    if (!p) return;
    const root = p.knuckles || p.o;
    root.traverse((m) => {
      if (!m.isMesh || !m.geometry || !m.geometry.attributes.color) return;
      const c = m.geometry.attributes.color;
      for (let i = 0; i < c.count; i++) {
        if (Math.random() > 0.45) continue;
        const k = Math.max(0.25, c.getX(i) - amt);
        c.setXYZ(i, k, k * 0.12, k * 0.12);
      }
      c.needsUpdate = true;
    });
  }
  function clear() {
    group.traverse((o) => {
      if (o.isMesh && o.geometry.attributes.color) { o.geometry.attributes.color.array.fill(1); o.geometry.attributes.color.needsUpdate = true; }
    });
  }
  // body bruises on the modelled arms: marks are part-local (body.js), limb geometry
  // is centred on the part, so paint vertices near the local spot. Recomputed from
  // white each sync so fading works; knuckle blood (bloody) may be overwritten on a
  // re-sync, which reads as the bruise showing through dried blood.
  function bruise(marks) {
    const byPart = new Map();
    for (const m of marks || []) {
      if (!/^(uarm|farm|hand)/.test(m.part)) continue;
      if (!byPart.has(m.part)) byPart.set(m.part, []);
      byPart.get(m.part).push(m);
    }
    for (const p of parts) {
      const list = byPart.get(p.id) || [];
      p.o.traverse((mesh) => {
        if (!mesh.isMesh || !mesh.geometry || !mesh.geometry.attributes.color) return;
        const c = mesh.geometry.attributes.color, posA = mesh.geometry.attributes.position;
        // hand model vertices are in hand-model space, not part space: tint whole hand
        const whole = p.id.startsWith('hand') && p.knuckles && mesh !== p.o;
        for (let i = 0; i < c.count; i++) {
          let mr = 1, mg = 1, mb = 1;
          for (const m of list) {
            const lp = m.local || { x: 0, y: 0, z: -0.05 };
            const d = whole ? 0 : Math.hypot(posA.getX(i) - lp.x, posA.getY(i) - lp.y, posA.getZ(i) - lp.z);
            const r = (m.r || 0.05) * 2.1;
            if (d >= r) continue;
            let f = whole ? 0.55 : 1 - d / r;
            f = f * f * (3 - 2 * f);
            const bt = bruiseTint(m.age || 0, m.amount || 0, f);
            mr *= bt.r; mg *= bt.g; mb *= bt.b;
          }
          c.setXYZ(i, mr, mg, mb);
        }
        c.needsUpdate = true;
      });
    }
  }
  function setVisible(v) { group.visible = v; }
  update();
  return { group, update, bloody, bruise, clear, setVisible, count: parts.length };
}

// =====================================================================================
// makeProceduralCharacter: used when the GLB is missing or fails to load, so the
// fighter is never invisible. Same interface as loadCharacter. Simple shapes only.
// =====================================================================================
export function makeProceduralCharacter(THREE, doll, opts = {}) {
  // A simple man in a dark hoodie and jeans, built in his rest pose WITH HIS HANDS IN
  // HIS POCKETS like the real asset, then sent through the same skinning, arm cut,
  // cloth, soak and face code as the GLB. So everything works without the asset file,
  // and the arm cut is exercised the same way.
  const cv = typeof document !== 'undefined' ? document.createElement('canvas') : null;
  let map = null;
  const SW = { hood: 0, jean: 1, skin: 2, shoe: 3 };
  if (cv) {
    cv.width = 4; cv.height = 1;
    const g = cv.getContext('2d');
    ['#2a2c31', '#2f3c55', '#c89f82', '#dedede'].forEach((c, k) => { g.fillStyle = c; g.fillRect(k, 0, 1, 1); });
    map = new THREE.CanvasTexture(cv);
    map.magFilter = map.minFilter = THREE.NearestFilter;
  }
  const pos = [], nor = [], uv = [];
  function add(geo, m4, sw) {
    const gg = geo.index ? geo.toNonIndexed() : geo;
    gg.applyMatrix4(m4);
    const P = gg.attributes.position, N = gg.attributes.normal;
    for (let i = 0; i < P.count; i++) {
      // stored facing +Z like the asset (buildCharacter flips it to -Z)
      pos.push(-P.getX(i), P.getY(i), -P.getZ(i));
      nor.push(-N.getX(i), N.getY(i), -N.getZ(i));
      uv.push((sw + 0.5) / 4, 0.5);
    }
  }
  const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), S = new THREE.Vector3(1, 1, 1);
  for (const b of doll.list) {
    const sp = b.spec, id = sp.id;
    if (/^(uarm|farm|hand)/.test(id)) continue;
    const c = new THREE.Vector3(sp.center[0], sp.center[1], sp.center[2]);
    let geo;
    if (sp.box) geo = new THREE.BoxGeometry(sp.box[0] * 2, sp.box[1] * 2, sp.box[2] * 2);
    else if (id === 'chest') geo = new THREE.CapsuleGeometry(sp.r * 1.12, sp.hh * 2 + 0.04, 6, 14);
    else geo = new THREE.CapsuleGeometry(sp.r * 1.04, Math.max(0.001, sp.hh * 2), 6, 12);
    add(geo, M.compose(c, Q.identity(), S), id === 'head' ? SW.skin : id === 'chest' ? SW.hood : /^foot/.test(id) ? SW.shoe : SW.jean);
  }
  // hood bunched behind the neck
  add(new THREE.TorusGeometry(0.1, 0.035, 6, 14), M.compose(new THREE.Vector3(0, 1.44, 0.02), Q.setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2), S), SW.hood);
  // the arms the asset has: down his sides, forearms angled in, hands in front pockets
  for (const sg of [1, -1]) {
    const sh = new THREE.Vector3(0.2 * sg, 1.38, 0), el = new THREE.Vector3(0.215 * sg, 1.08, 0.02), pk = new THREE.Vector3(0.205 * sg, 0.9, -0.06);
    for (const [a, b2, r] of [[sh, el, 0.058], [el, pk, 0.05]]) {
      const d = b2.clone().sub(a), L = d.length();
      const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize());
      add(new THREE.CapsuleGeometry(r, L, 4, 10), M.compose(a.clone().add(b2).multiplyScalar(0.5), q, S), SW.hood);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ map, color: map ? 0xffffff : 0x2a2c31, roughness: 0.9 }));
  const scene = new THREE.Group();
  scene.add(mesh);
  const ch = buildCharacter(THREE, { scene }, doll, Object.assign({ height: 1.78 }, opts), 'procedural');
  ch.procedural = true;
  return ch;
}
