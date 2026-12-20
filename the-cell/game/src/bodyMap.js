// Body-part mapping for the Z-Anatomy NPC.
// Connects the 16 vertex-colour body regions baked into the NPC mesh (COLOR_0.a) to
// the 15 FreeBuff Combat Core physics bodies and to the core's hit-zone vocabulary.
//
//   mesh vertex COLOR_0 = (1, 1, 1, regionId / 255)   -> region id 0..15
//   region id -> physics body id used by rig.applyHit / rig.applyHandHit / gore

export const REGION_INFO = [
  { id: 0,  name: 'Head',           zone: 'Head',  side: 'center', part: 'head',   parts: ['head'] },
  { id: 1,  name: 'Neck',           zone: 'Neck',  side: 'center', part: 'head',   parts: ['head', 'chest'] },
  { id: 2,  name: 'Chest',          zone: 'Torso', side: 'center', part: 'chest',  parts: ['chest'] },
  { id: 3,  name: 'Abdomen_Pelvis', zone: 'Torso', side: 'center', part: 'pelvis', parts: ['pelvis'] },
  // The NPC keeps true chirality (faces -Z, anatomical left = -X). The combat core's
  // "Left*" bodies sit at +X, so anatomical-left regions drive the core's *R* bodies at -X.
  { id: 4,  name: 'UpperArm_L',     zone: 'Arm_L', side: 'L',      part: 'uarmR',  parts: ['uarmR'] },
  { id: 5,  name: 'UpperArm_R',     zone: 'Arm_R', side: 'R',      part: 'uarmL',  parts: ['uarmL'] },
  { id: 6,  name: 'Forearm_L',      zone: 'Arm_L', side: 'L',      part: 'farmR',  parts: ['farmR'] },
  { id: 7,  name: 'Forearm_R',      zone: 'Arm_R', side: 'R',      part: 'farmL',  parts: ['farmL'] },
  { id: 8,  name: 'Hand_L',         zone: 'Hand_L', side: 'L',     part: 'handR',  parts: ['handR'] },
  { id: 9,  name: 'Hand_R',         zone: 'Hand_R', side: 'R',     part: 'handL',  parts: ['handL'] },
  { id: 10, name: 'Thigh_L',        zone: 'Leg_L', side: 'L',      part: 'thighR', parts: ['thighR'] },
  { id: 11, name: 'Thigh_R',        zone: 'Leg_R', side: 'R',      part: 'thighL', parts: ['thighL'] },
  { id: 12, name: 'Shin_L',         zone: 'Leg_L', side: 'L',      part: 'shinR',  parts: ['shinR'] },
  { id: 13, name: 'Shin_R',         zone: 'Leg_R', side: 'R',      part: 'shinL',  parts: ['shinL'] },
  { id: 14, name: 'Foot_L',         zone: 'Foot_L', side: 'L',     part: 'footR',  parts: ['footR'] },
  { id: 15, name: 'Foot_R',         zone: 'Foot_R', side: 'R',     part: 'footL',  parts: ['footL'] }
];

// region id -> primary physics body id
export const PART_BY_REGION = REGION_INFO.map((r) => r.part);

// physics body id -> region ids that belong to it
export const REGIONS_BY_PART = (() => {
  const m = {};
  for (const r of REGION_INFO) (m[r.part] = m[r.part] || []).push(r.id);
  return m;
})();

// read the body region id of a mesh vertex from the COLOR_0 attribute
export function regionOfVertex(mesh, vertexIndex) {
  const col = mesh.geometry.attributes.color;
  if (!col) return null;
  if (col.itemSize === 4) {
    const w = col.getW(vertexIndex);
    return Math.round(w * 255);
  }
  return null;
}

// read the body region id of a Raycaster intersection on the skinned NPC mesh
export function regionOfIntersection(mesh, hit) {
  if (!hit || !hit.face) return null;
  return regionOfVertex(mesh, hit.face.a);
}

export function partFromRegion(regionId) {
  if (regionId == null || regionId < 0 || regionId >= PART_BY_REGION.length) return null;
  return PART_BY_REGION[regionId];
}

export function regionName(regionId) {
  const r = REGION_INFO[regionId];
  return r ? r.name : 'unknown';
}

// Extra weapon sockets on top of the combat-core defaults: the knife is 51 cm, the
// hammer 30 cm, both authored with the grip at the origin and the tool pointing +Y.
// Weapon models are rotated so their +Y points down the forearm (-Y of the hand body).
export const WEAPON_SOCKETS = {
  weaponR: { body: 'handR', offset: [-0.010, -0.090, 0] },
  weaponL: { body: 'handL', offset: [0.010, -0.090, 0] }
};

// Hammer / knife grip metadata for later weapon binding
export const WEAPONS = {
  hammer: { file: './assets/hammer_quest.glb', mass: 1.1, hardness: 2.8, maxImpulse: 160, length: 0.30 },
  knife:  { file: './assets/knife_real.glb',   mass: 0.35, hardness: 2.8, maxImpulse: 160, length: 0.475 }
};
