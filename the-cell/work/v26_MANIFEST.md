# v26 — updated anatomy dummy (new face, real teeth, 32 teeth in the teeth system, more organs)

Date: 2026-12-20
Source: user-supplied Drive file `1xDC71DdlHgQoy8NuIL2Cm3UKV_jI4FFP`
(`anatomy_dummy_v26.glb`, 4,781,372 B, copied to `work/npc_in_v26/anatomy_dummy_v26.glb`).
Previous assets (v20–v25) are backed up in `work/backup_dummy_v20/`.

## What the new GLB contains

- One self-contained file: 388 nodes, 335 meshes, 52 joints (the same 52 joints as the old
  base + add-on dummy: 15 body + 7 clothing + 30 finger joints).
- New head: `skin_face` (3,315 v, 6,400 tris, skinned to `joint_head` 0.878 / `joint_jaw` 0.121),
  2 eyelids upper + 2 lower (now real skin pieces), 2 eyebrow meshes, 2 eyeballs (sclera),
  iris + pupil meshes, 12 new facial muscles / fat pads, gums (upper / lower), maxilla,
  mandible parts.
- 32 individual `skeleton_tooth_*` meshes.
- 26 new organ meshes: small intestine, colon, duodenum, appendix, pancreas, gallbladder,
  adrenal glands, descending aorta, inferior vena cava, pulmonary veins, iliac arteries / veins,
  renal vessels, ureters, urethra, diaphragm, esophagus, thyroid, trachea, tongue, brain.
- 7 clothing panels skinned to the clothing joints (same layout as before: hood, hoodie torso,
  sleeves L/R, shorts hip, shorts leg L/R).
- 30 finger skin meshes (same joints, joint-local translations).

## Baker: `work/v26_bake_dummy.py` (new, single source)

Run from `the-cell/`:
`PYTHONPATH=/tmp/pylibs python3 work/v26_bake_dummy.py`
(default args: `work/npc_in_v26/anatomy_dummy_v26.glb` -> `game/assets/`; metadata out
`work/npc_in_v26/v26_dummy_landmarks.json`). The old base + add-on baker
`work/v20_bake_dummy.py` stays for reference.

- Scale / offset come from the body skin meshes only (incl. `skin_face`, excl. fingers /
  clothes): S = 1.046769, TY = -0.01570 -> same 1.701 m height and same joint positions as v20.
- All nodes are translation-only in the source. Finger parts stay joint-local; clothing and
  `skin_face` are root-parented world-space. `skin_face` (skinned to head + jaw) is baked as one
  rigid `joint_head` skin part and appends to `NPC_Skin` / `NPC_Body` after the old skin parts.
- Finger skin is again 8,760 verts appended last in `NPC_Skin` / `NPC_Body` (the runtime uses
  `count - 8760` for the finger range).
- Deliberately not baked (2D decal layers draw them): `skin_eyebrow_L/R` (brow decals of
  `NpcFace`) and `organs_iris_L/R`, `organs_pupil_L/R` (iris / pupil discs of `NpcGaze`).
- `NPC_Eyes` is the new sclera only (2 x 135 verts). The old 1.30x / 19.5 mm eye hack is gone.

## Output assets (`game/assets/`)

| File | Content |
| --- | --- |
| `npc_dummy.glb` | 5,276,676 B, sha256 `0941af1ef8e7776413b7e17bf8ff5cc3eabcb78ab4e5acc09a4ecdd2dd44582b`; NPC_Skin 16,281 v / 27,210 tris, NPC_Fat 4,383 / 7,124, NPC_Body (muscles + teeth + finger skin) 17,187 / 27,860, NPC_Organs 16,241 / 27,184, NPC_Skeleton 31,497 / 49,724, NPC_Eyes 270 / 448, NPC_Clothes 7 prims, 52-joint skin |
| `npc_dummy_parts.json` | 114 parts: 52 muscle + 30 finger + 32 teeth |
| `npc_dummy_part_tris.bin` | part id per NPC_Body triangle |
| `npc_dummy_organs.json` | 35 organ parts, 51 organ groups |
| `npc_dummy_organ_tris.bin` | organ part id per NPC_Organs triangle |

- Teeth: the 32 `skeleton_tooth_*` meshes are in the parts table as category `teeth` (ids after
  the 82 hit parts), so `TeethSystem` works for the first time (the v19–v25 dummy had 0 teeth).
- Facial muscles get names in `MUSCLE_NAMES` (buccinator, depressor anguli, frontalis,
  levator labii, mentalis, nasalis, zygomaticus) so hits report a label.
- New organs map to existing groups where one exists (adrenal -> adrenal_gland, colon /
  appendix -> large_intestine, small_intestine / duodenum -> small_intestine, gallbladder,
  pancreas, thyroid, trachea, tongue, brain) and 9 new groups are added (`EXTRA_GROUPS` in the
  baker, copied from the old Z-Anatomy rules):
  `diaphragm` (no fatal), `esophagus` (no fatal), `aorta` (fatal 1.0), `vena_cava` (fatal 2.0),
  `pulmonary_veins` (fatal 2.0), `iliac_vessels` (fatal 6.0), `renal_vessels` (fatal 6.0),
  `ureter`, `urethra`.

## Runtime changes (`game/src/`)

- `npcGaze.js`: sclera sphere retuned to the real eyes: EYE_CZ -0.07955, EYE_RX / EYE_RY / EYE_RZ
  0.0178, EYE_LIFT 0.0018, IRIS_R 0.0098, GAZE_X 0.0065, GAZE_Y 0.0040. Eye centres
  (-0.0366 / +0.0366, 1.5984, -0.07955).
- `npcFace.js`: brow decals moved to the new brow ridge: BROW = { x 0.0366, y 1.6320, z -0.1064,
  w 0.050, h 0.014, yaw 0.30 }. MOUTH unchanged { 0, 1.5125, -0.1038, 0.060, 0.054 }.
- `damage.js`: eye centre z comment / constant updated to -0.0796 (the rule uses x, y only).
- No change to `npcActor.js` (layers, 8,760 finger verts, 30 `joint_finger_*` bones, 7 cloth
  panels), `teeth.js`, `organPull.js`, `bodyMap.js` (front = -Z in NPC space), `skinFx.js`.
- `dist/bundle.js` 5,643,388 B, sha256
  `899fd6085b10ccedf79ccceaaf241037af29c302da84cdd4c3390fa1bde2fa1d`.

## Dev checks (dev server port 3001, headless browser, paused loop, `__game.*`)

- Load OK, no JS errors (only the pre-existing `favicon.ico` 404 and WebGL warnings).
  Layers bound: skeleton bones 45, all layers skinned; clothing 7 panels; fingers 30 intact;
  gaze bound; face bound; teeth 32/32 present. Anatomy: 114 parts, 35 organs, 51 groups.
- Visual (screenshots in `work/previews/`): `v26raw_*` (raw GLB), `v26_ingame_rest.png`,
  `v26_ingame_full.png` (guard / neutral, hoodie + shorts on, new face), `v26_ingame_face.png`,
  `v26_ingame_eyes.png` (brows + iris / pupil discs sit on the new face), `v26_ingame_terror.png`
  (raised brows, wide eyes, scream mouth), `v26_ingame_skull.png` (new skull, orbits, nasal
  opening, maxilla, mandible, gums, 32 teeth), `v26_ingame_organs.png` (new organs layer).
- Punches from +Z front: brow -> 'forehead / brow', eye -> `eyeSpared` true, cheek / nose ->
  'cheek / jaw', chest -> 'chest'; face zones register (eyeL_lower, eyeR_upper, eyeR_lower, nose,
  lip_upper, cheekL, cheekR); new facial muscle labels hit ("Left levator labii superioris
  muscle", "Left depressor anguli oris muscle").
- Teeth: `punchRay` at the mouth (0, 1.518) speed 8.0 -> cracked; 8.6 / 9.2 / 10 / 11 -> knocked
  out, shattered, broken, 7 fragments; `hammerRay` mouth 7.5 -> one knocked out, one broken, one
  cracked, 3 fragments.
- Organs: `stabOrgan` hits new organs (descending aorta, inferior vena cava, diaphragm,
  pulmonary veins, appendix, oesophagus, urethra, trachea, thyroid, small intestine) and old
  organs. Organ pull end to end: `stabOrgan('heart', null, { bladeLength: 0.30 })` -> opening in
  the pelvis, fist grip -> stomach pulled out (organsOut 1, face terror 1, pain 0.63, squelch 2 /
  pop 1 / groan 1 / scream 1).
- Cloth / flay: `setClothing` on/off OK; skin mask 2,519 verts in 6 panels (hood skipped, as
  before); heart stab cuts 1 cloth triangle; flay hit removes skin 28 / fat 22 / muscles 252
  tris; `fingerCurl` 30 bones, elbow blend 1,812 verts.
- Near the mouth the tongue sits inside the jaw (x +-0.026, y 1.507–1.522, z -0.0725..-0.0113);
  no visible poke in the in-game views above.

## Live check (preview)

- Synced `the-cell-dopamine-download/public/` (src, vendor, dist, assets + root files), deployed
  to preview site `c859ef3e-7049-4437-95fc-613eb76a96a2`
  (`https://the-cell-dopamine-akcpg8-preview.freebuff.site`, requestId
  `thecell-v26-20261220-0225`).
- curl: live `dist/bundle.js` 5,643,388 B, sha256 = local (899fd608…), live
  `assets/npc_dummy.glb` 5,276,676 B, sha256 = local (0941af1e…),
  local; `npc_dummy_parts.json` 200 (37,453 B) and `npc_dummy_organs.json` 200 (23,975 B), sizes
  match local.
- Browser on `?v=26live`: boot OK, 114 parts / 35 organs / 51 groups, teeth 32, fingers 30,
  cloth 7, layers 27,210 / 27,860 / 27,184 / 49,724 tris + 270 eye verts. Mouth punch 8.0 ->
  1 tooth cracked (lower left canine); brow / eye / cheek punches hit head, no KO. `stabOrgan`
  hits diaphragm, aorta, vena cava, pulmonary veins, esophagus, trachea, thyroid, ureter, colon,
  small intestine, gallbladder, pancreas, heart. Screenshot `v26_live_face.png`.
- Only failed request: `favicon.ico` 404 (pre-existing).

## Not checked / limits

- Not viewed on a real Quest 3S headset; desktop browser only.
- The new dummy's 32 teeth are all in `NPC_Body` (hit mesh) although named `skeleton_tooth_*`;
  the skull view shows them. `NPC_Eyes` is sclera only (2D discs draw iris / pupil).
- `npcFace.js` / `npcGaze.js` positions are tuned to this dummy's measurements; a different
  dummy head needs the constants re-measured.
