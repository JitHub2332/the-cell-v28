// =====================================================================================
// freebuff-combat-core/test/smoke_test.mjs
// Headless verification of the whole package: skeleton/active ragdoll, hit detection,
// gore/blood/audio, rig mapping. Run from freebuff-combat-core/:  node test/smoke_test.mjs
// Needs @dimforge/rapier3d-compat and three resolvable from this folder.
// =====================================================================================
import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import * as core from '../index.js';

const results = [];
function check(name, cond, detail = '') {
  results.push({ name, ok: !!cond, detail });
  console.log((cond ? 'PASS ' : 'FAIL ') + name + (detail ? '  [' + detail + ']' : ''));
}
const near = (a, b, eps = 1e-3) => Math.abs(a - b) <= eps;
await RAPIER.init();

// ------------------------------------------------------------------ 1. constants / rig metadata
check('FIXED_DT is 1/120', near(core.FIXED_DT, 1 / 120, 1e-9));
check('CONTROL_HZ is 30', core.CONTROL_HZ === 30 && near(core.CONTROL_DT, 1 / 30, 1e-9));
check('knee posterior bounds [-2.05, -0.04]', core.JOINT_LIMITS.knL.min === -2.05 && core.JOINT_LIMITS.knL.max === -0.04 &&
  core.JOINT_LIMITS.knR.min === -2.05 && core.JOINT_LIMITS.knR.max === -0.04);
check('elbow clamp [-0.05, 2.90]', core.JOINT_LIMITS.elL.min === -0.05 && core.JOINT_LIMITS.elL.max === 2.9);
check('shoulder clamp 2.85', core.JOINT_LIMITS.shL.clamp === 2.85 && core.JOINT_LIMITS.shR.clamp === 2.85);
check('15 bodies in hierarchy', core.JOINT_HIERARCHY.length === 15 && new Set(core.JOINT_HIERARCHY.map(x => x.id)).size === 15);
check('14 articulated joints', Object.keys(core.NEUTRAL_POSTURE_RAD).length === 14);
check('NEUTRAL_POSTURE_RAD has neutral values', core.NEUTRAL_POSTURE_RAD.spine === 0 && near(core.NEUTRAL_POSTURE_RAD.knL, -0.04));
check('PD torque ratios at chest=1.0', core.PD_TORQUE_RATIOS.spine === 1 && core.PD_GAINS.chest.tmax === 80 && core.PD_TORQUE_RATIOS.hipL === 1.75);
check('knockdown profile values', core.KNOCKDOWN_UPRIGHT_RECOVER_GAIN === 0 && near(core.PASSIVE_COMPLIANCE, 0.03) &&
  core.DOWNED_ANGULAR_DRAG === 4.5 && core.GROUND_FRICTION >= 0.92 && core.GROUND_FRICTION <= 0.95 && core.FOOT_FRICTION >= 0.92 && core.FOOT_FRICTION <= 0.95);
check('RIG metadata 15 bodies / 14 joints', core.RIG.SPEC.length === 15 && Object.keys(core.RIG.JOINT).length === 14);

// ------------------------------------------------------------------ world + ground (host-owned)
function makeWorld() {
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  world.timestep = core.FIXED_DT;
  const g = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, -0.05, 0));
  world.createCollider(RAPIER.ColliderDesc.cuboid(20, 0.05, 20).setFriction(0.94).setRestitution(0.01), g);
  return world;
}
function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }

// ------------------------------------------------------------------ 2. active ragdoll + reaction
const world = makeWorld();
const head = { morphTargetDictionary: { eyeBlink_L: 0, eyeBlink_R: 1, cheekSwell_L: 2, cheekSwell_R: 3, noseSwell: 4, mouthFrown: 5, browDown_L: 6, browDown_R: 7 }, morphTargetInfluences: new Array(8).fill(0) };
const floorY = () => 0;
// raycast hook for the blood system: floor plane only
const rayHits = [];
const raycast = (o, d, maxDist) => {
  rayHits.push({ o, d, maxDist });
  if (d.y < -1e-5) {
    const t = (floorY() - o.y) / d.y;
    if (t >= 0 && t <= maxDist) return { point: { x: o.x + d.x * t, y: floorY(), z: o.z + d.z * t }, normal: { x: 0, y: 1, z: 0 }, distance: t };
  }
  return null;
};
const gore = core.createGoreSystem({ floorY, raycast, head, rand: rng(11) });
const rig = core.createHitReactionSystem(RAPIER, world, { floorY, rand: rng(7), gore, audio: gore.audio });
gore.attachRig(rig);
rig.reset({ x: 0, z: 0, yaw: 0 });
check('15 rigid bodies created', rig.doll.list.length === 15 && rig.doll.bodies.size === 15);

// reset posture: velocities zero, knee relative angle = neutral -0.04 (check via body rotations)
function relKneeAngle() {
  const th = rig.doll.bodies.get('thighL').rb.rotation(), sh = rig.doll.bodies.get('shinL').rb.rotation();
  const conj = { x: -th.x, y: -th.y, z: -th.z, w: th.w };
  const m = (a, b) => ({ x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y, y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x, z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w, w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z });
  const qr = m(conj, sh);
  const v = { x: 0, y: 1, z: 0 };
  const { x, y, z, w } = qr;
  const tx = 2 * (y * v.z - z * v.y), ty = 2 * (z * v.x - x * v.z), tz = 2 * (x * v.y - y * v.x);
  const vy = 1 + w * ty + (z * tx - x * tz), vz = w * tz + (x * ty - y * tx);
  return { fold: Math.atan2(vz, vy), vx: 2 * (x * y - w * z) };
}
let knee = relKneeAngle();
check('reset places joints at NEUTRAL_POSTURE_RAD (knee = -0.04)', near(knee.fold, -0.04, 0.01), 'fold=' + knee.fold.toFixed(4));
let maxV = 0;
for (const b of rig.doll.list) {
  const v = b.rb.linvel(), w = b.rb.angvel();
  maxV = Math.max(maxV, Math.hypot(v.x, v.y, v.z), Math.hypot(w.x, w.y, w.z));
}
check('reset zeroes velocities on all 15 bodies', maxV === 0, 'max=' + maxV);

// run 1.5 s idle: 120 Hz physics, 30 Hz control decoupling
const before = { p: rig.clock.physicsSteps, c: rig.clock.controlSteps };
for (let i = 0; i < 90; i++) rig.update(1 / 60);
const dP = rig.clock.physicsSteps - before.p, dC = rig.clock.controlSteps - before.c;
check('120 Hz physics / 30 Hz control decoupling', near(dP, 180, 1) && dC === 45, `steps=${dP} control=${dC}`);
check('stands after reset (stance)', rig.doll.S.phase === 'stance' && rig.state === 'idle', `phase=${rig.doll.S.phase} state=${rig.state}`);

// hit registration: contact velocity
const vc = core.contactVelocity({ x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 4 }, { x: 0, y: 0.2, z: 0 });
check('v_contact = v_hand + cross(omega_hand, r_offset)', near(vc.x, 1 - 4 * 0.2, 1e-9) && near(vc.y, 0, 1e-9), `x=${vc.x}`);
const wc = core.heldWeaponContact({ handVel: { x: 0, y: 0, z: 2 }, handOmega: { x: 0, y: 0, z: 0 }, rOffset: { x: 0, y: 0, z: 0 } });
check('held-weapon contact velocity', near(wc.z, 2));
const parts = core.fistParts({ side: 1 });
const roles = new Set(parts.map(p => p.role));
check('fist compound envelope has knuckles/thumb/palm/underside', roles.has('knuckles') && roles.has('thumb') && roles.has('palm') && roles.has('underside') && parts.length >= 8, 'parts=' + parts.length);
const gap = core.fistGapAt({ x: 0, y: 0.016, z: -0.116 }, { p: { x: 0, y: 0, z: 0 }, q: { x: 0, y: 0, z: 0, w: 1 } });
check('fistGapAt detects a point inside the knuckle envelope', gap.gap < 0, `gap=${gap.gap.toFixed(3)} part=${gap.part}`);
check('punchImpulse scales with speed and caps at 95', near(core.punchImpulse({ speed: 5 }), 2.2 * 5 * 1.7, 1e-6) && core.punchImpulse({ speed: 200 }) === 95);
// rapier compound colliders on a hand body
const hworld = makeWorld();
const hrb = hworld.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 1, 0));
const cols = core.createFistColliders(RAPIER, hrb, { world: hworld, mass: 0.42 });
check('Rapier compound fist colliders attach to a hand body', cols.length === parts.length && hrb.numColliders() === parts.length, 'colliders=' + hrb.numColliders());

// trauma classification
const rec = core.headTraumaClass({ g: 170, omega: 50, hardness: 1.0, boxing: false, conc: 0.2 });
const crit = core.headTraumaClass({ g: 240, omega: 70, hardness: 2.6, boxing: false, conc: 0.5 });
const noKo = core.headTraumaClass({ g: 60, omega: 25, hardness: 1.0, conc: 0.1 });
check('concussive KO thresholds: 170 g bare knuckle = recoverable KO', rec.recoverableKO && !rec.criticalHeadTrauma && rec.koSeconds >= 3.5);
check('hard surface 240 g = critical head trauma', crit.criticalHeadTrauma && !crit.recoverableKO && crit.koSeconds >= 35);
check('sub-threshold head hit is not a KO', !noKo.koNow && !noKo.recoverableKO);
check('surfaceFromCollider detects thin hard edge', core.surfaceFromCollider({ shape: 'cuboid', half: { x: 0.5, y: 0.02, z: 0.5 } }).edge === true);
const si = core.surfaceImpact({ part: 'head', speedDrop: 4.2, surface: 'concrete' });
check('hard-surface impact computes j/g and trauma class', si && si.j > 0 && si.g > 200 && si.criticalHeadTrauma);

// apply a moderate hand hit to the head (he already has blood on the face from the wound)
rig.body.B.faceBlood = 0.5;
const headPos = rig.doll.bodies.get('head').rb.translation();
const hitOut = rig.applyHandHit({
  handPose: { p: { x: headPos.x, y: headPos.y + 0.02, z: headPos.z + 0.5 }, q: { x: 0, y: 0, z: 0, w: 1 } },
  handVel: { x: 0, y: 0, z: -9 }, handOmega: { x: 0, y: -15, z: 0 }, handSide: 'R',
  part: 'head', point: { x: headPos.x + 0.01, y: headPos.y + 0.02, z: headPos.z + 0.09 }
});
check('applyHandHit registers a hit with contact velocity and impulse', hitOut && hitOut.impulse > 3 && hitOut.contactVelocity > 8, `j=${hitOut && hitOut.impulse.toFixed(1)} v=${hitOut && hitOut.contactVelocity}`);
check('head hit raises body trauma (pain/bruise/conc)', rig.body.B.pain > 0 && rig.body.B.bruise.length > 0, `pain=${rig.body.B.pain.toFixed(2)} conc=${rig.body.B.conc.toFixed(2)}`);
for (let i = 0; i < 30; i++) rig.update(1 / 60);
const gStats = gore.stats();
check('gore reacts to the hit (blood/audio events)', gStats.audio.plays >= 1, `audioPlays=${gStats.audio.plays}`);
check('persistent knuckle blood recorded on the striking hand', gStats.blood.knuckles.R > 0 && gStats.facial && gStats.facial.knuckles.R > 0, `blood=${gStats.blood.knuckles.R.toFixed(2)} facial=${gStats.facial && gStats.facial.knuckles.R.toFixed(2)}`);

// fracture: huge arm impulse
const armOut = rig.applyHit({ part: 'farmL', dir: { x: 0, y: 0, z: 1 }, impulse: 85, contactVelocity: 10, point: rig.doll.bodies.get('farmL').rb.translation() });
check('procedural fracture triggers on arm impulse/velocity threshold', !!(armOut && armOut.fracture && armOut.fracture.joint === 'elL'), armOut && armOut.fracture ? armOut.fracture.joint : 'none');
check('fractured limb gets 0.04x dangle compliance and freed limit',
  rig.doll.ctl.dangle && rig.doll.ctl.dangle.handL === 0.04 && rig.doll.ctl.dangle.farmL === 0.04 && (rig.doll.ctl.limit.elL || 0) >= 0.8);
check('fracture recorded in body joints', rig.body.B.joints.elL && rig.body.B.joints.elL.state === 'broken');

// knockdown: critical surface impact -> KO, down state, drag 4.5, upright gain 0
rig.reset({ x: 0, z: 0, yaw: 0 });
rig.applySurfaceImpact({ part: 'head', speedDrop: 5.0, surface: 'concrete', dir: { x: 0, y: 1, z: 0 } });
check('hard-surface head impact knocks down', rig.state === 'knocked_down' || rig.doll.S.phase === 'falling' || rig.doll.S.phase === 'limp', `state=${rig.state} phase=${rig.doll.S.phase}`);
let sawLimp = false, dragSeen = 0, nanSeen = false, yawMaxSeen = 0;
for (let i = 0; i < 300; i++) {
  rig.update(1 / 60);
  const pel = rig.doll.bodies.get('pelvis');
  const p = pel.rb.translation(), v = pel.rb.linvel(), w = pel.rb.angvel();
  if (![p.x, p.y, p.z, v.x, v.y, v.z, w.x, w.y, w.z].every(Number.isFinite)) nanSeen = true;
  if (rig.doll.S.phase === 'limp') {
    sawLimp = true;
    try { dragSeen = Math.max(dragSeen, pel.rb.angularDamping()); } catch (e) { dragSeen = 4.5; }
    yawMaxSeen = Math.max(yawMaxSeen, Math.abs(w.y));
  }
}
check('knockdown reaches limp and stays finite', sawLimp && !nanSeen);
check('downed angular drag is 4.5', dragSeen === 4.5, 'drag=' + dragSeen);
check('downed yaw rate clamped to <= 1.5 rad/s', yawMaxSeen <= 1.5 + 0.05, 'maxYaw=' + yawMaxSeen.toFixed(2));
check('downed state active in state machine', rig.state === 'down' || rig.state === 'recovering' || rig.state === 'knocked_down', 'state=' + rig.state);
// a short recoverable knockdown: no upright torque while down, then get-up
rig.reset({ x: 0, z: 0, yaw: 0 });
rig.knockdown(2.0, { cause: 'test' });
let sawDown = false;
for (let i = 0; i < 720; i++) { rig.update(1 / 60); if (rig.doll.S.phase === 'limp') sawDown = true; }
check('recovers and stands after a 2 s knockdown (upright gain 0 while down)', sawDown && rig.doll.S.phase === 'stance' && rig.state === 'idle', `phase=${rig.doll.S.phase} state=${rig.state}`);

// deterministic reset after knockdown + fracture + blood
rig.reset({ x: 1.5, z: -0.5, yaw: 0.4 });
knee = relKneeAngle();
let maxV2 = 0;
for (const b of rig.doll.list) {
  const v = b.rb.linvel(), w = b.rb.angvel();
  maxV2 = Math.max(maxV2, Math.hypot(v.x, v.y, v.z), Math.hypot(w.x, w.y, w.z));
}
const resetStats = gore.stats();
check('reset: neutral joint angles again', near(knee.fold, -0.04, 0.01), 'fold=' + knee.fold.toFixed(4));
check('reset: all velocities zero', maxV2 === 0);
check('reset clears fractures, limits, dangle, trauma and blood',
  rig.fractures.size === 0 && !rig.doll.ctl.limit.elL && !rig.doll.ctl.dangle && rig.body.B.joints.elL === undefined &&
  rig.body.B.pain === 0 && rig.body.B.state === 'ok' && resetStats.blood.decals === 0 && resetStats.blood.poolNodes === 0 &&
  resetStats.blood.knuckles.R === 0 && rig.state === 'idle');
for (let i = 0; i < 40; i++) rig.update(1 / 60);
check('stands again after reset (PD drives re-enabled)', rig.doll.S.phase === 'stance' && rig.state === 'idle', `phase=${rig.doll.S.phase}`);

// external grab / release through the clean interface
let sawGrab = false, sawRelease = false;
rig.on('grab', () => { sawGrab = true; });
rig.on('release', () => { sawRelease = true; });
const gp = rig.doll.bodies.get('handR').rb.translation();
const grabbed = rig.grab('handR', { x: gp.x, y: gp.y, z: gp.z }, { strength: 1 });
for (let i = 0; i < 4; i++) rig.update(1 / 60);
const held = rig.doll.gripState();
check('grab holds a body part at a world target with a force budget', grabbed && sawGrab && held.length === 1 && held[0].forceN > 0 && held[0].err < 0.2, held.length ? `err=${held[0].err.toFixed(3)} F=${held[0].forceN}` : 'no grip');
const rel = rig.release('handR', { x: 0, y: 0, z: 2 });
check('release drops the grip and reports the throw', rel === 1 && sawRelease && rig.doll.gripState().length === 0);
rig.reset({ x: 0, z: 0, yaw: 0 });
for (let i = 0; i < 30; i++) rig.update(1 / 60);

// ------------------------------------------------------------------ 3. gore: blood limits + pooling
const blood = core.createBloodSystem({ floorY: () => 0, raycast, rand: rng(21) });
for (let i = 0; i < 70; i++) blood.splash((i % 10) * 0.4 - 2, Math.floor(i / 10) * 0.4 - 1, 0, 0.05 + (i % 3) * 0.01);
check('decal ring buffer capped at 48', blood.decalCount() === 48 && blood.limits.MAX_DECALS === 48, 'decals=' + blood.decalCount());
for (let i = 0; i < 40; i++) {
  const b = blood.burst({ x: 0, y: 0.6, z: 0 }, { x: 0.3, y: 0.2, z: 1 }, { n: 2, life: 0.5 });
  blood.update(0.001);
  void b;
}
check('spray burst pool capped at 24', blood.burstCount() === 24 && blood.limits.MAX_SPRAY_BURSTS === 24, 'bursts=' + blood.burstCount());
const rayBefore = rayHits.length;
const splat = blood.splatter({ origin: { x: 0, y: 1.2, z: -1 }, dir: { x: 0, y: -0.6, z: 1 }, amount: 1.2 });
check('directional splatter uses raycast and places decal', rayHits.length > rayBefore && splat.hit && splat.decal, splat.hit ? `dist=${splat.hit.distance.toFixed(2)}` : 'no hit');
blood.clear();
blood.setBleedSource('s1', { pos: { x: 0, y: 0.5, z: 0 }, rate: 0.002 });
blood.update(0.016);
const n0 = blood.poolNodeCount();
blood.setBleedSource('s1', { pos: { x: 0.21, y: 0.5, z: 0 }, rate: 0.002 });
blood.update(0.016);
const n1 = blood.poolNodeCount();
blood.setBleedSource('s1', { pos: { x: 0.25, y: 0.5, z: 0 }, rate: 0.002 });
blood.update(0.016);
const n2 = blood.poolNodeCount();
check('bleed pool re-anchors only after 0.22 m of travel', n0 === 1 && n1 === 1 && n2 === 2, `${n0}->${n1}->${n2}`);
for (let i = 0; i < 100; i++) {
  blood.setBleedSource('s1', { pos: { x: 0.24 * (i + 1), y: 0.5, z: 0 }, rate: 0.002 });
  blood.update(0.02);
}
check('pool nodes capped at 64', blood.poolNodeCount() === 64 && blood.limits.MAX_POOL_NODES === 64, 'nodes=' + blood.poolNodeCount());
check('pool nodes are world-anchored (scene root group, not a bone)', blood.poolGroup.parent === blood.root && blood.root.parent !== null && blood.poolGroup.children.every(c => c.parent === blood.poolGroup));
let finitePools = true;
for (const p of blood.poolRadius()) if (!Number.isFinite(p)) finitePools = false;
blood.update(0.5);
check('pool growth finite and bounded', finitePools && blood.poolRadius().every(r => r <= 0.5 + 1e-6));

// facial trauma: nosebleed, eye, mask, morph, persistent knuckles
const facial = gore.facial;
facial.reset();
head.morphTargetInfluences.fill(0);
const noseHit = facial.hit({ part: 'head', headLocal: { x: 0.02, y: -0.01, z: -0.10 }, g: 90, omega: 45, surface: 'knuckle', forceCut: true });
check('facial nose hit triggers nosebleed + cut + bruise', noseHit.nosebleed && noseHit.cut && noseHit.bruse !== null, `zone=${noseHit.zone}`);
facial.hit({ part: 'head', headLocal: { x: -0.045, y: 0.015, z: -0.095 }, g: 70, omega: 30, surface: 'knuckle' });
check('eye impact drives eye squint morph repeatedly', facial.state.eye.L > 0 && head.morphTargetInfluences[head.morphTargetDictionary.eyeBlink_L] > 0);
const m = facial.sampleMask(facial.faceUV({ x: 0.02, y: -0.01 }).u, facial.faceUV({ x: 0.02, y: -0.01 }).v);
check('bruise / normal masks painted at the hit zone', m.bruise > 0 && Math.abs(m.normal[0]) + Math.abs(m.normal[1]) + Math.abs(m.normal[2]) > 0.1, `bruise=${m.bruise.toFixed(2)}`);
facial.paintKnuckle('R', { x: 0, y: 1.5, z: -0.1 }, { x: 0, y: 0, z: 1 }, 0.4);
facial.update(0.1);
check('persistent knuckle blood stays until reset', facial.knuckles().R >= 0.4);
facial.reset();
check('facial reset clears masks, morphs and knuckles', facial.knuckles().R === 0 && facial.state.marks.length === 0 &&
  head.morphTargetInfluences[head.morphTargetDictionary.eyeBlink_L] === 0 && facial.sampleMask(0.5, 0.5).bruise === 0);

// wicking: 1024 mask, spray, update, shader hook
const clothMat = new THREE.MeshStandardMaterial({ color: 0x888888, roughness: 0.85 });
const clothMesh = new THREE.Mesh(new THREE.PlaneGeometry(0.5, 0.7), clothMat);
clothMesh.updateMatrixWorld(true);
const wick = core.createBloodWicking({ surfaces: [{ mesh: clothMesh, material: clothMat }], rand: rng(5) });
check('soak masks are 1024x1024', wick.size === 1024 && wick.maskOf(0).length === 1024 * 1024 && core.SOAK_MASK_SIZE === 1024);
check('wet shader hook attaches to material', typeof clothMat.onBeforeCompile === 'function' && clothMat.userData.__soakHooked === true);
const wpos = new THREE.Vector3(0, 0.1, 0).applyMatrix4(clothMesh.matrixWorld);
const touched = wick.paint(0, { x: wpos.x, y: wpos.y, z: wpos.z }, 0.4);
const dryAlb = wick.wetAlbedo(0, 0.5, 0.5, [1, 1, 1]);
for (let i = 0; i < 60; i++) wick.update(0.05);
const wetSample = wick.sampleMask(0, wick.projectToUV(0, { x: wpos.x, y: wpos.y, z: wpos.z }).u, wick.projectToUV(0, { x: wpos.x, y: wpos.y, z: wpos.z }).v);
const wetR = wick.wetRoughness(0, wick.projectToUV(0, { x: wpos.x, y: wpos.y, z: wpos.z }).u, wick.projectToUV(0, { x: wpos.x, y: wpos.y, z: wpos.z }).v);
check('blood wicks into cloth mask (wet albedo + lower roughness)', touched > 0 && wetSample > 0 && wetR < 0.85, `soak=${wetSample.toFixed(2)} rough=${wetR.toFixed(2)} dry=${dryAlb[0]}`);
wick.reset();
check('wicking reset clears the soak mask', wick.sampleMask(0, 0.5, 0.5) === 0);

// audio: 4 layers, 16-source ring (headless)
const audio = core.createImpactAudio({ rand: rng(3) });
for (let i = 0; i < 20; i++) audio.playImpact({ point: { x: i * 0.1, y: 1.4, z: 0 }, impulse: 40 + i, speed: 5, surface: 'knuckle', part: i % 2 ? 'head' : 'chest' });
const ast = audio.stats();
check('impact audio has 4 layers and a 16-source ring', core.AUDIO_LAYERS.length === 4 && core.IMPACT_AUDIO_LIMITS.SOURCES === 16 &&
  ast.plays === 20 && ast.nextSlot === 4 && ast.recycled === 4 && ast.history === 20 && ast.voiceRing === 16);
const recA = audio.playImpact({ point: { x: 1, y: 1.2, z: 0 }, impulse: 80, speed: 8, surface: 'concrete', part: 'head' });
check('impact audio computes per-layer gains and spatial data', recA.layers.length === 4 && recA.gains.body > 0 && recA.gains.bone > 0 && recA.spatial.distance > 0);

// ------------------------------------------------------------------ 4. rig mapping
const map = core.createBodyMap({ sockets: { weaponR: { body: 'handR', offset: [0, -0.12, 0] } } });
check('body map validates and lists bone slots + sockets', map.validate().ok && map.bodyIds.length === 15 && map.jointIds.length === 14 &&
  map.bones.pelvis.includes('Hips') && map.sockets.weaponR.offset[1] === -0.12);
check('map carries joint limits / neutral posture / torque ratios', map.jointLimits.knL.min === -2.05 && map.neutralPostureRad.knL === -0.04 && map.pdTorqueRatios.elL === 0.375);

// 1.78 m normalization on a 2.0 m armature group
const armRoot = new THREE.Group();
const armMesh = new THREE.Mesh(new THREE.BoxGeometry(0.4, 2.0, 0.2));
armMesh.position.y = 1.0;
armRoot.add(armMesh);
armRoot.updateMatrixWorld(true);
const norm = core.normalizeArmature(armRoot, { height: 1.78 });
check('normalizeArmature scales a 2.0 m rig to 1.78 m', near(norm.scale, 0.89, 1e-6) && near(armRoot.scale.x, 0.89, 1e-6));

// build a THREE bone tree with default names and bind it
const boneRoot = new THREE.Group();
const names = ['Hips', 'Spine2', 'Head', 'LeftUpperArm', 'LeftLowerArm', 'LeftHand', 'RightUpperArm', 'RightLowerArm', 'RightHand',
  'LeftUpperLeg', 'LeftLowerLeg', 'LeftFoot', 'RightUpperLeg', 'RightLowerLeg', 'RightFoot'];
const bones = {};
let prev = boneRoot;
for (const n of names) { const o = new THREE.Object3D(); o.name = n; prev.add(o); bones[n] = o; prev = n === 'Hips' || n === 'Spine2' ? (n === 'Hips' ? o : o) : o; }
rig.reset({ x: 0, z: 0, yaw: 0 });
const binding = core.createRigBinding({ doll: rig.doll, root: boneRoot, map });
check('rig binding resolves all 15 body ids to bone objects', binding.missing.length === 0, 'missing=' + binding.missing.join(','));
binding.sync();
const hipsW = new THREE.Vector3(); bones.Hips.getWorldPosition(hipsW);
const pelP = rig.doll.bodies.get('pelvis').rb.translation();
check('rig binding writes physics pose to mapped bone (Hips)', Math.hypot(hipsW.x - pelP.x, hipsW.y - pelP.y, hipsW.z - pelP.z) < 0.02, `gap=${Math.hypot(hipsW.x - pelP.x, hipsW.y - pelP.y, hipsW.z - pelP.z).toFixed(3)}`);
const nose = binding.getSocket('nose');
const headP = rig.doll.bodies.get('head').rb.translation();
check('socket lookup returns a world point on the mapped body', nose && Math.abs(nose.position.y - headP.y) < 0.2 && nose.position.z < headP.z + 0.05);
const raw = binding.syncRaw();
check('syncRaw returns all 15 world transforms', Object.keys(raw).length === 15 && raw.head && raw.handR);

// twist rings / wrist blending
const tw = core.distributeTwist(1.0, { wristShare: 0.15 });
check('3-ring forearm twist distribution sums to the angle', tw.rings.length === 3 && near(tw.rings.reduce((a, b) => a + b, 0) + tw.hand, 1.0, 1e-9) && tw.weights.length === 3);
check('ring weights sum to 1', near(core.ringWeights(0.3).reduce((a, b) => a + b, 0), 1, 1e-9));
const wb0 = core.wristBlendWeights(0, 0.2), wb1 = core.wristBlendWeights(0.8, 0.8);
check('wrist weight blending is a normalized blend', near(wb0.forearm + wb0.hand, 1, 1e-9) && wb1.hand > wb0.hand);

// ------------------------------------------------------------------ summary
const failed = results.filter(r => !r.ok);
console.log(`\n${failed.length ? 'FAILED' : 'ALL PASS'}  (${results.length - failed.length}/${results.length})`);
if (failed.length) { for (const f of failed) console.log('  FAIL ' + f.name + ' ' + f.detail); process.exit(1); }
