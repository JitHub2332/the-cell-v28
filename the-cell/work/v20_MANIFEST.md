# THE CELL — v20 manifest (add-on fingers + clothes, eyes on skin layer, blood seams, ceiling lamp, dead-NPC hits)

## Add-on: anatomy_dummy_fingers_clothes_addon.glb -> game/assets/npc_dummy.glb (v20 bake)
- Baker: work/v20_bake_dummy.py (from v19_bake_dummy.py + add-on; reads work/addon_in/anatomy_dummy_fingers_clothes_addon.glb). Run: cd the-cell && PYTHONPATH=/tmp/pylibs python3 work/v20_bake_dummy.py
- One 15-bone skeleton, 7 skinned layers: NPC_Skin (22 body + 30 finger parts, 8x7 UV atlas), NPC_Fat, NPC_Body (39 muscle + 30 finger hit parts = 69 parts, npc_dummy_parts.json category 'finger'), NPC_Skeleton (54 + 60 finger bones), NPC_Organs (12 parts: eyeballs/iris moved out), NPC_Eyes (sclera + iris, 540 v; scaled 1.30 x / 1.12 y about each eye centre, moved 19.5 mm forward, front z -0.1141), NPC_Clothes (7 sewn panels x 7 materials NPC_Cloth_<panel>: hoodie torso/sleeve L/sleeve R/hood, shorts hip/leg L/leg R; weights remapped to the 15 core bones).
- GLTFLoader splits NPC_Clothes into 7 SkinnedMesh kids NPC_Clothes_1..7; actor collects them in _clothKids and builds _clothPanels (name, tris, bind centre, bone anchor).

## Game changes
- src/npcActor.js: eyeMesh (NPC_Eyes drawn, no raycast); clothOn / setClothing / setLayer('clothes') / clothState; _clothHit(point, force, weapon) + _tearPanel: knife >= 2.6, hammer >= 3.6, fist >= 8.2 and panel centre within 28 cm -> panel hidden, clothTorn / snapshot.clothTorn / hitLog 'cloth-tear'; _clothPanels anchored to dominant bone so the centre follows ragdoll; _fingerHit(surf, force, weapon): knife any, hammer >= 3.2, fist >= 7.2 -> breaks that segment and all segments further out; fingerState(); snapshot.fingersBroken, layerSummary clothes/eyes/fingersBroken; dead guards stay removed for knife/slash/hammer/fist.
- src/npcGaze.js: iris discs (r 0.0098) now sit on the scaled eyeball surface (EYE_CZ -0.0970, RX 0.0204 / RY 0.0176 / RZ 0.0153) and tilt with yaw/pitch; tracking viewer + glanceAt weapon (existing pickup hook).
- src/main.js: VR settings panel SETTINGS_RECTS = clothing (30,74,708,92), handDamage (30,172,708,92), close (220,300,328,52); drawSettingsPanel draws both cards; handleMenuSelect action 'clothing' -> setClothing; DOM button + settings listener apply to actor; __game.cloth(); old LightBulb hidden, clean CellLamp (socket + emissive bulb); loadAnatomy('npc_dummy_').
- src/settings.js: clothing: true. index.html: Clothing toggle row. src/floorBlood.js: overlay triangles grow 7 mm (EXPAND_M), no mipmaps, LinearFilter, alphaTest 0.003. src/combatResolver.js: dead guard removed.

## Live checks (desktop browser, build 20a9 / 20b0)
- Layers: skin 21612 tris, muscles NPC_Body 24948, eyes NPC_Eyes 896 drawn, skeleton 39340, organs 7552, clothes 7 kids (hoodie torso 1872, sleeves 812/812, hood 480, shorts hip 660, legs 252/252).
- Fingers: 30 parts intact; fist at speed 9 on skin_finger_middle_1_L -> broke middle_1_L, middle_2_L, middle_3_L (27 intact).
- Gaze: yaw/pitch follow camera moves; glance(0.7) -> glancing true, glanceT 0.5, eyes slide, returns to viewer; pickup hook glanceAt still wired (line ~1654).
- Cloth: toggle via DOM button, setClothing, VR button 7 opens menu (rects clothing/handDamage/close); punch to chest -> 'hoodie torso' torn only; dead state -> grabNpc('handR') true, punchRay -> punch Chest muscle, stabRay -> stab Chest muscle, liver stab record returned.
- Dead by heart stabs: state dead, phase limp; grab + punch + knife verified on the dead body.
- Screenshots (work/previews/): v20_cloth_on.png, v20_cloth_torn.png, v20_cloth_off.png, v20_face_close.png, v20_vr_settings_panel.png (canvas 768x432), v20_ceiling_lamp.png, v20_floor_blood.png, v20_floor_pool_seams.png (synthetic 8.5 cm pool across floor triangles: no white seams), v20_wall_blood.png (two runs, no white seams).
- NOT checked: real Quest 3S headset (VR pointer select on the CLOTHING row only checked by rects + same handler as handDamage); glance on real weapon pickup animation not re-recorded; hammer-fist thresholds for cloth/fingers only unit-checked by punching.
