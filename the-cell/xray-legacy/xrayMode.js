// xray-legacy/xrayMode.js — archived see-through ("X-ray") implementation, removed from the
// game in v15. Not imported anywhere. Reference only: copy back into src/npcActor.js and
// src/main.js if the X-ray view is ever wanted again.
//
// ---------------------------------------------------------------------------------------------
// 1) src/npcActor.js — NpcActor constructor (organ + skin setup that the view relied on)
// ---------------------------------------------------------------------------------------------
//   if (this.organMesh) {
//     this.organMesh.frustumCulled = false;
//     this.organMesh.visible = false;            // shown only by setXray(true)
//     this.organMesh.renderOrder = 2;
//     const om = this.organMesh.material;
//     om.vertexColors = true;
//     om.metalness = 0.0;
//     om.roughness = 0.55;
//     om.side = THREE.DoubleSide;
//   }
//   this.xray = false;
//
// ---------------------------------------------------------------------------------------------
// 2) src/npcActor.js — the two methods (v14, exact code)
// ---------------------------------------------------------------------------------------------
export const XRAY_LEGACY_VERSION = 'v14';

export function setXrayLegacy(actor, on) {
  if (!actor.organMesh) return false;
  actor.xray = !!on;
  actor.organMesh.visible = actor.xray;
  if (actor.underMesh) actor.underMesh.visible = !actor.xray;
  if (actor.skinMesh && (!actor.solidSkin || actor.underMesh)) actor.skinMesh.visible = !actor.xray;
  const m = (actor.underMesh || ((actor.solidSkin && actor.skinMesh) ? actor.skinMesh : actor.mesh)).material;
  m.transparent = actor.xray;
  m.opacity = actor.xray ? 0.16 : 1.0;
  m.depthWrite = !actor.xray;
  m.needsUpdate = true;
  if (actor.onEvent) actor.onEvent({ type: 'xray', on: actor.xray });
  return actor.xray;
}

export function toggleXrayLegacy(actor) {
  return setXrayLegacy(actor, !actor.xray);
}

// ---------------------------------------------------------------------------------------------
// 3) src/main.js — the hooks that called it in v14 (all removed in v15)
// ---------------------------------------------------------------------------------------------
// VR, inside the controller 'squeezestart' listener (empty hand, away from NPC + weapons):
//   if (!slot.weaponId && slot.hand === 'right' && actor) actor.toggleXray();
//
// Desktop, inside window 'keydown':
//   else if (k === 'x') { actor.toggleXray(); }
//
// Debug API:
//   toggleXray() { return actor ? actor.toggleXray() : false; },
//   xray: actor.xray,   // in __game.snapshot()
//
// Help text / status line / readout had:
//   'Right grip: X-ray.'            (readout, no strike yet)
//   'X-RAY ON'                      (help panel title)
//   'empty + away: X-ray'           (help panel squeeze row)
//   '<kbd>X</kbd> X-ray organs'     (DOM help)
//   'xray ON / off'                 (HUD status line)
//   actor.onEvent: if (ev.type === 'xray') { drawHelpPanel(); updateHelpDom(); }
