# v24 manifest (new knife, grips, blade hitboxes, embedded seams, per-triangle cloth)

- new file: `game/src/weaponModels.js` — procedural chef knife `buildKnife` (pakkawood handle, 3 rivets,
  steel bolster, 21.6 cm blade with bevel, `RoomEnvironmentLite` env map), `weaponGripPose(kind, side)`
  (grip frame shared with the hand model), `weaponFloorQuat(kind)`, `weaponPoints(kind, side, handPos,
  handQuat)`, `KNIFE_BLADE`, `HAMMER_HEAD`, `PALM`, `dressHammer` (env map + roughness 0.42).
  `assets/knife_real.glb` is no longer loaded.
- `src/main.js`: boot builds the env + `knifeModel = buildKnife({ env })`, dresses the hammer; no
  knife_real.glb fetch; `initWeapons` / `layWeapon` use `floorQuat`; `holdWeapon` parents the weapon to
  `slot.handMount` with `weaponGripPose`; `readTrackedHands` sets the hand pose to the palm centre
  through the grip frame; `triggerAttack` uses `weaponPoints`. Hooks: `weaponGrip`, `flayCut`,
  `knifeEmbed`, `knifeFollow`, `knifeEmbedEnd`, `clothCut`, `rags`.
- `src/handCombat.js`: weapon hands go to `_weaponStrike` (7 blade samples base→tip swept prev→cur via
  `actor.bladeSweep`, or `actor.slashRay` for lateral motion; hammer = swept head sphere + `_meshHit`
  fallback + `actor.hammerRay`); `_weaponRecord`, `weaponStats` (knifeHits, hammerHits, sweeps,
  seamFollows); `knifeEmbedFollow` runs every frame while a blade is embedded; `nearestBody` fixed
  (`this.nearestBody`, was `this.actor.nearestBody`).
- `src/npcActor.js`:
  - flaying per triangle in rest space: `_restOf`, `_bodyGap`, `_skinnedWorld`, `_flayRemoveBand`,
    `_flayCutSegment`, `_flayCutLine`; `_flayAt` kept for the hammer hole; `flaySummary` adds `cuts`,
    `embed`.
  - embedded seam: `knifeEmbedStart/Active/End/Follow/Summary`; `_strike_knife` takes `penetration`
    and calls `_flayCutLine` + `knifeEmbedStart`; follow moves depth by axial motion (sideways draw
    lets the blade slip back 35%), widens the seam with lateral drag, cuts skin / fat / muscle along the
    shifted blade path, cuts the cloth above the blade, ends when the tip is > 7.5 cm outside the body
    capsule for 0.1 s.
  - cloth per triangle: `_clothRemoveTris`, `clothCutAt`, `clothHoleAt`, `_clothTearAt`,
    `_clothMakeRag`, `_clothRagUpdate`, `_clothReset`, `_clothPartNear`; panels keep `origIdx`,
    `tris0`, `removedTris`, `cutVerts`; `_clothHit` = knife slit / hammer hole (force >= 3) / fist hole
    (force >= 11); `torn` only when a panel has no triangles left; `_tearPanel` kept as test helper.
  - cloth pull: `clothPullHold` accepts shirt (chest, upper arm) and shorts (pelvis, thigh); radii 0.13
    sleeve / 0.24 torso / 0.19 shorts; tear limits 0.16 sleeve / 0.25 torso (0.30 collar) / 0.21
    shorts; above the limit `_clothTearAt` removes the held patch in bind-pose space and builds a rag;
    `deadGrab` blocks re-grabbing that spot until release; `clothPullRelease` clears it; `clothPullReset`
    clears `tear`; `_clothRestore` restores the saved bind-pose normals (no `computeVertexNormals`: the
    cloth panel geometries share attributes, so recomputing zeroed the normals of vertices outside a
    panel's own index and turned all clothing black).
  - skin mask items store the cloth vertex index `ci`; masked verts follow cut cloth; mask signature
    includes `_clothVer`.
  - `_skinnedWorld` rag colours copied from the cloth colour attribute (a rag without colours rendered
    black).
- dev checks (synthetic hands, headless Chrome, dev server):
  - belly stab: stab lands, entry removes skin 2 / fat 2 / muscle 64 tris, cloth slit 2 tris; push 3 x
    2 cm -> depth 0.057 m, muscle 113; 7 sideways steps of 1.6 cm -> depth 0.035, lateral 0.093,
    halfWidth 0.037, seam 0.161 m, skin 6 / fat 4 / muscle 263, cloth 8 tris (7.5 ms per step).
  - chest slash 1.3 m/s: 1 slash, skin 4 tris, cloth slit 8 tris (hoodie torso + sleeve L).
  - hammer 3.6 m/s: hammer hit, cloth hole 12 tris, skin 12 tris.
  - chest pull: tear at 0.252 m, 17 tris hoodie torso, rag drops and rests (y 0.008), deadGrab holds no
    fabric, release restores the fabric.
  - shorts pull: tear at 0.224 m, 24 tris shorts hip.
  - `reset()`: cloth 0, rags 0, flay 0, tear null; no page error.
- previews: `previews/v24_grip_test2.png` (knife + hammer in the fists), `v24_stab_drag2.png`
  (stab-drag slit in the hoodie with the wound strip), `v24_cloth_tear2.png` (torn hoodie chest + rag),
  `v24_shorts_tear.png` (torn shorts hip).
- known gaps: not checked on a real Quest 3S; hole edges are triangle-edged; rag is a rigid patch with
  no cloth physics; layer depth is measured from the muscle-mesh hit point; loose cloth is assumed ~4 cm
  above the muscle hit; slash cuts the outermost layer only; cloth cuts and tears map through the part
  rest frame (assume near-rest pose).
- hashes: bundle `e790be21b667c4f0c24fbebcd05597ac223887bd0ec5c706b804afc8eedd99be` (5,628,880 bytes);
  `src/weaponModels.js` `f7b4a9dce08f1550425eeabe50365f3525761f86d85fd9707cf9c011a7bd9537`;
  `src/npcActor.js` `3b80428b29f8e1e185f8d1f6b4987e78e2618423d6f249a1e6889c605745c856`;
  `src/handCombat.js` `90805b5afc49085038526b0a0622eef5d81088fa8facc75474cf974c3bc07355`;
  `src/main.js` `2ef2804d63f19b4f0b74e594dd06dc6da2e9a20763670f988fcc57a7f66fb437`.
