# v18 manifest (19 Dec 2026)

Changes on top of v17, with the pickup/slam backup in `work/backup_v18_pre_slampickup/`.

## Changed sources (game/src, game/vendor)
- `src/npcHands.js` (new): school hands on the NPC hand bones (`createSchoolHands`), runtime attach.
- `src/npcActor.js`: `slashRay()`; `_applyDamage()` takes kind / cutAngle; `syncLayers()` and
  `reset()` update `npcHands`.
- `src/handCombat.js`: `setStrength()` + strength scaling in grip servo / hip cap / takedown / slam /
  judo / pivot / release; knife strike tries `slashRay` then `stabRay`; `summary().strength`.
- `src/behaviour/gesture.js`: `gripServoForce({ strength })` scales upBudget / sideMax / fMax.
- `src/bloodFlow.js`: rest-space wound entry / normal / dir re-projected every frame; `summary()`
  lists wound entry.
- `src/damage.js`: `classifySlash()`; knife 0.25 m blade.
- `src/main.js`: loads `knife_real.glb` + `school_hand.glb`, creates the school hands in `ensureStarted`,
  strength wired to handCombat, `__game.npcHands()`, `__game.slashRay()`, record `cutLengthM` / `cutDir`.
- `src/bodyMap.js`: knife file / length.
- `vendor/freebuff-combat-core/CoreRagdoll/ragdoll.js`: pickup teleport guards (ground rail skips
  grabbed / lifted, safety reset does not resetAt a carried body, limp / recover clocks hold).

## Assets
- `game/assets/npc_skin_solid.glb` v18: body + forearm sleeves (no merged hands).
- `game/assets/school_hand.glb`: copy of `game/assets/hand.glb` (wobble campus school hand).
- `game/assets/knife_real.glb`: CC0 chef knife (mint.gg), see `work/knife_in/SOURCE.txt`.

## Build scripts
- `work/v18_strip_skin_hands.py` (part 1, superseded by the next script)
- `work/v18_extend_forearms.py` (final v18 skin: strips hands + adds forearm sleeves)

## Hashes (sha256)
```
1bcf5130a55d934ec9a273430aaf729989d1f275a70d42fb4b3e2db685d92286  game/assets/npc_skin_solid.glb
4e9a6219f4147f80fbd29cd4c349e1ae1d59d436d81822a0da8247984cb2d4e9  game/assets/school_hand.glb
885b6bbc58054ec359f0213c77acc8a90d55a6bbff69d01ba0b4d2d62250bf92  game/assets/knife_real.glb
3351c3c564e1e73ef57873d53e4045a41d8f534d3d12a4fe3ab7da76f1e4a998  game/dist/bundle.js
```
