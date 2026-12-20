# v19 manifest — player hands on the player + NPC swapped to anatomy_dummy_rig_ready.glb

## Player hands (v18b, finished)
- `game/src/playerHands.js`: cuff shrunk (rings r 0.0228..0.027, 4.7 cm long, pole z 0.047).
- `game/src/main.js`: `PlayerHand` R/L built from `school_hand.glb` in `boot()`, bound to both controller grip slots.
- Verified earlier live: fists/open/grip + NPC wrist smoothing (work/previews/v18b_*.png).
- NOT re-viewed after the cuff shrink (park test in front of the camera failed this session).

## NPC swap (v19)
- Source: `work/npc_in_v19/anatomy_dummy_rig_ready.glb` (Drive id 1JjsAR5mQjH27PXTzarYn5LTeQWBLD8so, 1,360,216 B, generator claude-anatomy):
  157 rigid parts on 22 joints, 5 layers (skin 24 / fat 20 / muscle 41 / skeleton 56 / organs 16), 45,760 tris, no UVs/textures.
- Baker: `work/v19_bake_dummy.py` → `game/assets/npc_dummy.glb` (15 combat-core bones, 1.64 MB):
  - NPC_Body  muscles (hit + label mesh) 10,908 tris, 39 parts, COLOR_0.rgb muscle red, .a = region id/255
  - NPC_Skin  skin (drawn, UV atlas 22 PCA islands for skinFx) 7,572 tris, 22 parts
  - NPC_Fat   fat 6,228 tris, 18 parts (hidden)
  - NPC_Skeleton skeleton 11,260 tris, 54 parts (hidden, new layer 'skeleton')
  - NPC_Organs organs 8,448 tris, 16 parts (hidden, stab ray target)
  - dummy mitten hands (*_hand_L/R) dropped → school hands mounted on dummy wrists (`npcHands.js`)
  - dummy rotated 180° (faces -Z), scaled 1.0468 to 1.701 m, feet y=0
- Tables: `game/assets/npc_dummy_parts.json`, `npc_dummy_part_tris.bin`, `npc_dummy_organs.json`, `npc_dummy_organ_tris.bin`
  (39 muscle parts, 16 organ parts, 42 organ rule groups copied from the Z-Anatomy groups).
- Code: `anatomy.js` loadAnatomy(base, prefix); `npcActor.js` NPC_Skeleton layer + setLayer('skeleton'); `main.js` boot loads npc_dummy.glb + npc_dummy_ tables (old merge/solid-skin steps removed); `npcHands.js` mounts on the dummy wrist via the farm-bone delta; `damage.js` EYE_C, `skinFx.js` FACE_ZONES + face bounds, `npcGaze.js` EYE_* moved to the dummy face landmarks; `ensureStarted` now records `window.__bootError` and can retry.
- Verified live (Desktop, Playwright): actor starts; 15 bones; 5 layers on one skeleton; hands R/L = school hand (12,728 tris, fist); NPC school hands attached in neutral and guard poses; layers toggled skin/muscles/skeleton+organs/fat (work/previews/v19_final2_*.png, v19_l1..l3, v19_final_muscles.png);
  punchRay chest → "Chest muscle" haematoma + bruise; stabOrgan('heart') → surface "Chest muscle", organ Heart (fatal 1) + Left lung cut, cut + wound on skin visible; faceHit zones fire on the dummy face.
- Not carried over: per-tooth TeethSystem (dummy has no tooth parts → 0 teeth), fascia layer (dummy has none). Old Z-Anatomy assets remain in assets/ (unused).
