# v27 — round peel holes (local skin / fat triangle refinement)

Date: 2026-12-20
Scope: `the-cell/game/src/npcActor.js` only (flay helpers). Bundle 5,648,549 B, sha256
`5ea464ba2c0a2173b18d160b326e7dcd0a9b45c659243f683cea17f8bf271899`.

## Problem

`_flayRemove` removed every triangle of the layer whose centroid was inside the hit circle.
The skin and fat triangles are large (skin edge p90 21 mm, p99 69 mm; fat p50 17 mm, p90 45 mm,
p99 279 mm), so a hammer / peel hole was 4-5 big triangle sides (before: 5 skin + 5 fat
triangles for a 55 mm hole). Knife slits (`_flayRemoveBand`) had the same angular chain edge.

## Fix (`src/npcActor.js`)

- `_flayEditor(obj)`: growable copies of all vertex attributes of a layer (position, normal,
  colour, uv, skinIndex, skinWeight); `mid(u, v)` appends a midpoint vertex: rest position
  halfway, normal = normalised sum, other attributes averaged, skin weights merged (top 4,
  normalised). `finish()` installs the new attributes (only if vertices were added).
- `_flayRefine(obj, makeTest, r2)`: one peel pass with local refinement. Test space is given by
  `makeTest(ed)` (`pt(vi)` + `metric(x, y, z)`):
  - all 3 vertices inside the hole -> triangle removed;
  - triangle bounding sphere misses the hole -> kept whole (no work);
  - triangle crosses the hole edge -> split 1 -> 4 with shared midpoints, recurse until the
    longest edge is <= 4 mm (max depth 7), then the centroid decides (inside -> removed).
- `_flayRemove`: skin and fat use `_flayRefine` (world-space circle around the hit point, each
  vertex skinned with its dominant bone as before). Muscles keep the plain centroid loop and the
  triangle -> part-label map (`F.triMap`), because their triangles are already small.
- `_flayRemoveBand`: skin and fat use `_flayRefine` (rest-space band around the knife segment:
  `metric` = squared distance to the segment). Muscles keep the plain band loop + `triMap`.
- `_flayInit` now snapshots the original skin / fat attribute arrays; `_flayReset` restores the
  original index and the original attribute arrays, so reset drops every vertex that refinement
  added (no growth across resets).
- `reset()`, `setClothing`, skin mask, fingers (8,760 finger verts), `layerSummary`, raycasts and
  the organ / teeth / sound code are unchanged.

## Dev checks (dev server port 3001, headless browser, paused loop, `__game.*`)

- Chest peel, `flay(point, 0.055)` three times at the same point: skin 567 leaf triangles, fat
  528, muscles 14 (before: 5 / 5 / then muscle). Vertices: skin 16,281 -> 17,639, fat 4,383 ->
  5,447. Time on the VM: about 20-30 ms per layer (61 ms for all three).
- Hammer path `hammerRay` chest 7.5 m/s (radius 0.085): skin hole 1,921 leaf triangles, 58 ms.
- Knife stab band (`stabOrgan('heart', null, { bladeLength: 0.30 })`): skin 2,291, fat 1,862,
  muscles 254 triangles; about 9.5k new skin verts and 5.5k fat verts; organ opening, wound,
  pain and fatal state unchanged. `flayCut` chest slit (halfWidth 0.016, 15 cm): skin 478 in
  39 ms; skin + fat slit 321 / 302 in 18 ms.
- Labels: punch at an untouched chest point before and after the muscle peel at a nearby point:
  `Chest muscle` / part `chest` both times (`triMap` still correct).
- Reset: skin 27,210 / 16,281, fat 7,124 / 4,383, muscles 27,860 triangles again, `flayState()
  .active` false; a new peel after reset gives the same counts (skin 567) and works.
- New vertex positions: 0 non-finite values. Seen after 0.12 s of unpaused simulation: the skin
  and fat around the hole stay in place (skinning of the new vertices OK).
- No JS errors in the console (only the pre-existing Canvas2D warnings and `favicon.ico` 404).

## Screenshots (`work/previews/`)

- `v27_before_chest.png` — old: 55 mm peel hole, 5 skin + 5 fat triangles, a sharp polygon.
- `v27_after_chest.png` — new: same hole, round, thin yellow fat ring, 4 mm edge steps.
- `v27_after_zoom.png` — close-up (30 cm camera) of the round hole edge.
- `v27_after_pose.png` — round hole after the NPC moved (skinning check).
- `v27_after_slit.png` — two `flayCut` slits on the chest with refined skin / fat edges.

## Not checked / limits

- Not viewed on a real Quest 3S (desktop browser only).
- A peel costs one frame of JavaScript work: 10-60 ms per layer on the VM (larger radius and
  long knife bands cost more: a 30 cm deep stab adds about 9.5k skin verts in one go). Not
  measured on the Quest 3S CPU.
- The hole edge still shows 4 mm steps at very close range (30 cm camera); no smooth curve
  interpolation or texture cut is done. Muscles keep the old centroid rule.
