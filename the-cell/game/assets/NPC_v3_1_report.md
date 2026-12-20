# NPC v3.1 organ layer fix and skin mesh report

This covers the NPC model in NPC_v3_skin.zip from your Drive folder (Dec 18, 2026). I fixed five stray organ-layer parts, checked the organ labels, and inspected the skin mesh. I did not change the skin or the muscles; the skin problems below are found but not fixed yet.

## What changed in the model

Only the NPC_Organs mesh changed: 431 vertex positions, plus the bone weights for 55 vertices on the two neck and back ligaments I moved. Vertex and triangle counts are the same as v3, so npc_organ_tris.bin and the game code still line up. NPC_Body (muscle), NPC_Skin, NPC_Fascia and the skeleton are byte for byte unchanged in their geometry.

The stray pieces I found, which are most likely the green plate and blue triangle you saw (the X-ray view colors them differently from the base colors listed in the file):

- **Middle phalanx of the 4th toe, right foot**: a big flat plate floating about 8 cm in front of the toes. Moved and resized to sit between the 3rd and 5th toe middle bones, same size as them.
- **Middle phalanx of the 4th toe, left foot**: the same plate, mirrored. Fixed the same way.
- **Nuchal ligament** (blue-gray ligament): sitting on the floor between the feet, at about height 0. Moved to a thin sheet behind the neck, from the back of the skull down to the 7th neck vertebra, kept 5 mm inside the back-of-neck skin. Weighted to the Head and Chest bones, blended by height, so it bends with the neck.
- **Interspinous ligaments** (small 1.6 cm marker): also on the floor between the feet. Moved behind the mid upper-back spine, weighted to Chest.
- **Medial reticulospinal tract** (spinal cord): a 20 cm stick poking front to back through the base of the neck and out behind the spine. Laid vertically inside the spinal dura instead. Bone weights unchanged.

The moved parts have updated centroids and bounds in npc_organs.json, and every move is logged with its old and new position under v3_1_organ_fixes in spike_repair_log.json. Full front, side and back renders after the fix show nothing sticking out of the body (organs_after.png).

## Organ labels and sections

This was already done in v3, and I checked it:

- Every one of the 79,937 organ-layer triangles belongs to exactly one labeled part. There are 1,244 parts in 41 organ groups, with no unlabeled triangles.
- Each part's triangles sit in one unbroken block, so any part can be pulled out on its own.
- The game already uses this: npcActor.js looks up the organ from the triangle the knife hits (organAtHit, then organByIdx), so a stab in the lungs reads as lungs, not liver.
- Key organs are their own groups: heart (17 parts, including the valve leaflets), lungs (5 lobes plus pleura), liver (8 segments plus one more part), kidneys (left and right, each with its renal pelvis), stomach, spleen, pancreas, gallbladder, small and large intestine, trachea, bladder, brain (255 parts) and eyes.

New file: **npc_organ_ranges.json** lists each organ group's triangle ranges in the NPC_Organs mesh. The heart, liver, stomach, spleen and small intestine are each a single range; the lungs and kidneys are two ranges each (left and right). The code can turn these into geometry groups or copy them out when an organ gets ripped out. Nothing in the game uses this file yet.

One stale detail: the header comment in npcActor.js still says the organ mesh has 12,900 triangles and 135 structures. The real file has 79,937 and 1,244. It's only a comment, so I left it.

## What is wrong with the skin

The skin is one mesh of 31,247 triangles stitched from 263 separate anatomy regions, plus 41 triangles of generated filler. It has no unused vertices and no zero-area triangles. The face is where it falls apart. Counts are for the front of the face (1,867 triangles, not counting the hair, eyes and lashes):

- **Holes everywhere**: 681 face triangles sit on an open edge. The regions were placed next to each other but never joined, so you get dark gaps under the eyes, across the cheeks, beside the nose and around the mouth.
- **Lips**: there are no real lips. The source has no upper or lower lip surface, only the small upper-lip tubercle (8 triangles), the mouth corners and the chin area. The mouth is a flat slot with a thin line across it. The 'Angle of mouth' and 'Labial commissure' regions are two copies of the same patch stacked on top of each other (21 overlapping triangle pairs). That flickers and makes the corners look torn. Around the lips: 211 hole-edge triangles, 73 non-manifold, 61 stacked and 19 thin slivers.
- **Under the nose**: the philtrum is doubled, a left and right copy crossing in an X or bow-tie shape (34 overlapping pairs).
- **Nose**: very low detail, about 58 triangles of flat planes, with no nostrils and no shape to the sides of the nose. It has 134 hole-edge triangles, 40 non-manifold, 49 stacked and 8 slivers. The nasolabial folds stick out as thin diagonal spikes from beside the nose toward the mouth corners.
- **Chin**: the generated filler lies on top of the chin crease (mentolabial sulcus) instead of filling a gap, with 33 overlapping pairs.
- **Spikes elsewhere on the head**: in the side view, a thin blade sticks out behind the ear and there are small shards along the jaw and chin.

On the whole face there are 148 non-manifold triangles, 113 stacked double-surface triangles and 43 slivers.

The right fix is to rebuild the face skin as one welded surface wrapped over the face muscles, then carry the region labels over to it, rather than patching 64 separate face regions. Say the word and I'll do that next.

## Files in this package

- assets/npc_anatomy_quest_full.glb: the fixed model (drop-in replacement for v3)
- assets/npc_organs.json: updated bounds for the five moved parts
- assets/npc_organ_ranges.json: new, triangle ranges per organ
- assets/spike_repair_log.json: v3 log plus the v3.1 fixes
- all other v3 asset files, unchanged
- screenshots: organs before and after, the feet and neck after, the skin face, and the skin problem map (red = holes, blue = non-manifold, yellow = stacked surfaces)
- tools/fix_organs.py: the script that made these changes

## Not tested

I checked everything with offline renders and measurements on the model file. I have not loaded it in the game or watched it animate, because the game source isn't in the folder yet.
