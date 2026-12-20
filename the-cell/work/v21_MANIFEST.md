# v21 manifest (final fixes)
- bundle sha256: 7ba28af0fe25143a11e03c96d58cfdc360e05311070ea1b83329cb17e71e01ad
- files changed: src/floorBlood.js (overlay), src/main.js (lamp/material, GRIP_FIX hand mount, knuckle point), src/playerHands.js (school mount 0/0/0, scale 1.0, cuff 0.9), src/handCombat.js (dead grab, hand samples, weapon candidates, mesh fallback, cloth hold/release), src/npcActor.js (cloth pull, hammer fractures), plus v21 organPull/npcFace wiring from 21a2.
- previews: v21_ceiling_before.png, v21_ceiling_fixed.png, v21_wall_blood_fixed.png, v21_floor_pool_close.png, v21_floor_blood_fixed.png, v21_cloth_pull.png
- checks (dev, synthetic tracked hands): punch centre/fingers/side edge -> punch; knife diagonal + high sweep -> slash; hammer head -> hammer + skull fracture; arm/leg hammer -> elR/elL/knR fractures; dead (25 s after heart stabs) -> punch, slash, cloth tear, grip drag ok; bruise + cut + bleed ok; cloth pull 2424 verts, 0.253 m, releases clean.
- gap: no local flaying / chip-away of muscle, fat or organs yet.
