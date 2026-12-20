// =====================================================================================
// glove.js - a boxing glove.
//
// Built from simple shapes: a padded fist, a thumb pad and a cuff. The origin is the
// wrist, and the middle of the pad sits 9.5 cm forward (local -Z), which is exactly where
// the physics fist is, so the glove you see is the glove that hits.
// =====================================================================================

export function makeGlove(THREE, opts = {}) {
  const color = opts.color === undefined ? 0x8f1621 : opts.color;
  const side = opts.side === -1 ? -1 : 1;
  const R = opts.radius || 0.078;

  const group = new THREE.Group();
  const leather = new THREE.MeshStandardMaterial({
    color, roughness: 0.38, metalness: 0.02, emissive: 0x000000
  });
  const dark = new THREE.MeshStandardMaterial({ color: 0x1a1013, roughness: 0.65, metalness: 0.0 });

  // the padded fist: longer than it is wide, like a real 12 oz glove
  const fist = new THREE.Mesh(new THREE.SphereGeometry(R, 16, 12), leather);
  fist.scale.set(0.96, 0.9, 1.32);
  fist.position.set(0, 0, -0.095);
  group.add(fist);

  // knuckle pad on the front
  const pad = new THREE.Mesh(new THREE.SphereGeometry(R * 0.8, 12, 10), leather);
  pad.scale.set(1.02, 0.85, 0.55);
  pad.position.set(0, 0.008, -0.155);
  group.add(pad);

  // thumb pad, on the inside of the hand
  const thumb = new THREE.Mesh(new THREE.SphereGeometry(R * 0.46, 10, 8), leather);
  thumb.scale.set(0.9, 1.25, 1.35);
  thumb.position.set(R * 0.62 * side, -R * 0.18, -0.088);
  group.add(thumb);

  // cuff at the wrist, with a dark wrist band
  const cuff = new THREE.Mesh(new THREE.CylinderGeometry(0.058, 0.064, 0.085, 12), leather);
  cuff.rotation.x = Math.PI / 2;
  cuff.position.set(0, 0, -0.015);
  group.add(cuff);
  const band = new THREE.Mesh(new THREE.CylinderGeometry(0.061, 0.061, 0.022, 12), dark);
  band.rotation.x = Math.PI / 2;
  band.position.set(0, 0, -0.056);
  group.add(band);

  // laces on the back of the glove
  const laces = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.006, 0.085), dark);
  laces.position.set(0, R * 0.86, -0.085);
  group.add(laces);

  for (const m of group.children) {
    m.castShadow = false;
    m.receiveShadow = false;
    m.frustumCulled = false;
  }
  return group;
}
