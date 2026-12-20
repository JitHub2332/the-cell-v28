# X-ray see-through guy — archived (v15)

The see-through X-ray view is **removed from the game** in v15. The old code is saved here so it
can be put back later. Nothing in this folder is loaded by the game.

## What the see-through guy was

- **Model**: the `NPC_Organs` skinned mesh (79,937 tris, 1,244 organ structures in 42 organ
  groups: skeleton, skull, organs, vessels, nerves) and the `NPC_Fascia` sheets (9,954 tris) in
  `game/assets/npc_organs_v3.glb`. These GLB files are still in `game/assets/` because the organ
  mesh is still used for organ hit tests (knife stabs ray-test it) — it is just never shown.
- **How it looked**: `organMesh.visible = true`, the outer skin / under body hidden, and the
  visible body material set to `transparent: true, opacity: 0.16, depthWrite: false`, so the
  organs and bones showed through a 16 % ghost body.
- **How it was toggled** (all removed in v15):
  - VR: squeeze with an empty right hand, away from the NPC and weapons (`squeezestart` in
    `src/main.js`) called `actor.toggleXray()`. Squeeze in VR is now hold-to-hold pick-up / grab
    only and never toggles a view.
  - Desktop: `X` key called `actor.toggleXray()`.
  - API: `__game.toggleXray()` — still exists as a stub that returns `false`.

## Files

- `xrayMode.js` — the exact v14 `setXray` / `toggleXray` methods from `src/npcActor.js`, with
  the three `main.js` hooks that called them. To restore: paste the methods back into
  `NpcActor` (replacing the stubs), set `this.organMesh.visible` defaults back, re-add the
  `squeezestart` line and the `x` key handler, and delete the `xray: false` overrides in
  `snapshot()` / `__game.snapshot()`.
- The see-through body itself is **not copied here** (7.4 MB duplicate): it is
  `game/assets/npc_organs_v3.glb` -> mesh `NPC_Organs` (+ `NPC_Fascia`), unchanged.

## Status in v15

- `actor.xray` is always `false`; `organMesh.visible` is always `false`; `setXray()` and
  `toggleXray()` return `false`; `__game.toggleXray()` returns `false`; `__game.xrayLegacy`
  is `false`.
- The left grip button never changes the view and never toggles anything.
