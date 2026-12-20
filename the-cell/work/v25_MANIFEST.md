# v25 manifest (real-recorded punch / slam SFX, 12 vocal reaction categories, sound director)

- new file: `game/src/combatSound.js` — `createCombatSound({ ctx, baseUrl, isDead })`:
  - `setCtx(ctx)`, `load()` (fetch `assets/audio/manifest.json` + 102 files, 6 parallel workers,
    `decodeAudioData`), `ready()`, `arm(hint)` / `playImpact(impact, bodyEvent)` (rig.audio),
    `playCushion({ part, closing, surface })` (strongest contact per frame flushed in `update`),
    `vocal(cat, { gain, priority, force, maxDur })`, `sfx(recipe, { gain, rate })`,
    `organSquelch`, `organPop`, `organVoice`, `onFracture`, `onJoint`, `onRibCrack`, `update`,
    `reset`, `summary()`, `log`.
  - buses: `sfxBus` 0.9 and `voiceBus` 0.95 -> DynamicsCompressor (-7 dB, knee 8, ratio 3.5,
    attack 4 ms, release 180 ms) -> master 0.9 -> destination.
  - voice rules: priority slap / head_light / body_soft 1, picked_up / grabbed_injured 2,
    choked / head_hard / body_hard / limb / stab 3, ribs / severed 4; cooldown 0.70 (slap),
    0.85 (head_light), 1.05 (head_hard, body_hard), 0.90 (body_soft), 1.15 (stab), 1.50 (ribs,
    limb), 1.60 (picked_up, severed), 1.00 (grabbed_injured), 1.20 (choked); minimum gap 0.10 s
    unless a strictly higher-priority voice interrupts; current voice fades out in 70 ms;
    shuffled no-repeat bag per category; plays at most `maxDur` then fades (choked 2.6 s).
  - SFX recipes (`sfx()` result `{ recipe, dur, layers }`): punch_light (2 layers), punch_med
    (3), punch_hard (4), head_light (2), head_hard (3), slap (2), body_hit (3), body_hit_hard (3),
    hammer (4), stab (2), slash (2), slam_hard (3), slam_soft (2), bone (1), wet (1).
- new audio assets: `game/assets/audio/` (4.0 MB; 102 files):
  - `sfx/` 58 WAV (44.1 kHz, 16-bit mono, peak -1 dBFS): punch_a..d, power_a..d, smack_a..d,
    punch_hand_a/b, heavy_a..c, kick_a, jab_a, body_a..g, slap_a..e, slam_a..e, fall_a..d,
    ground_a, crack_a..e, stab_a..c, slash_a..d, wet_a..e.
  - `voice/` 44 MP3 (48 kHz mono 128 kbps, active RMS ≈ -18 dBFS, peak ≤ -0.3 dBFS):
    slap 2, head_light 3, head_hard 3, body_hard 4, body_soft 3, stab 4, ribs 2, limb 6,
    picked_up 3, grabbed_injured 4, severed 4, choked 6 (`choked_1a..c`, `choked_2a..c` cut from
    the 9.65 s and 11.16 s choking recordings at their quietest pauses).
  - `manifest.json` (v1: `voice`, `vocalGain`, `sfxFiles`, `banks`, `recipes`),
    `CREDITS.md` (all sources + licenses + Vocaroo IDs, incl. the dead 4th head_hard link).
- new build script: `work/audio_v25/build_audio.py` (numpy + imageio-ffmpeg):
  - voices: envelope trim (-30 dB below p95, +0.05 s lead / +0.22 s tail), high-pass 70 Hz,
    volume to active RMS -18 dBFS (cap +28 dB), `alimiter=limit=0.89:attack=2:release=50`,
    8 ms fade in / 60-90 ms fade out, libmp3lame 128 kbps.
  - sfx: cut from `work/audio_v25/src/{fs,mixkit,vinish}`, 2 ms fade in, cosine fade out,
    DC removal, peak 0.891, 16-bit WAV.
  - sources: Freesound CC0 previews 503277, 586841, 269233, 269024, 665239, 369324, 454221,
    673424, 147993, 574752, 179222, 504615, 635048; Mixkit 2165, 2053, 2055, 2143, 2155 (preview
    MP3), 2167, 757, 2498, 2788, 2199, 2152 (preview MP3), 2158 (preview MP3), 263; vinish.dev
    punch_heavy, kick_body, punch_jab, punch_hit, punch_slap, body_fall, impact_ground.
- `game/src/npcActor.js`:
  - imports `createCombatSound`; creates `this.sound = createCombatSound({ ctx, isDead })` and
    calls `load()` when ctx exists; `createGoreSystem({ ..., audio: null })` (no synthetic impact
    audio, no double play); `createHitReactionSystem({ ..., audio: this.sound })`.
  - `organPull.sound.hook = { squelch, pop, voice }` -> `sound.organSquelch/organPop/organVoice`.
  - rig listeners: `fracture` -> `sound.onFracture(e)`; `joint` (state `dislocated` only) ->
    `sound.onJoint(e)`; `ribcrack` -> `sound.onRibCrack(e)`.
  - `sound.arm(...)` before the rig call in `_strike_knife` (`stab`, speed, bladeLength,
    penetration), `slashRay` (`slash`, speed, cutLengthM), `_strike_hammer` (`hammer`, speed) and
    `_punch` (`punch`, speed v*strength, gloved).
  - `reset()` calls `sound.reset()`.
- `game/src/cushionImpacts.js`: in `_afterStep`, every body contact with closing ≥ 0.8 m/s calls
  `actor.sound.playCushion({ part, closing, surface })` (wall id or `floor`).
- `game/src/handCombat.js`: `_vocal(cat, opts)`, `_injuredPart(part)` (fractured joint, broken /
  dislocated joint state, active bloodFlow wound on the part, body-model bleed site); `grabBody`
  plays `grabbed_injured` when the grabbed part (or second-hand part) is injured; `_gripStep`
  plays `picked_up` once when the man is lifted (`grip.liftSaid`, re-armed after he is set down);
  sustained head / hair hold accumulates `grip.chokeT` and calls `choked` at 0.75 s then every
  1.7-2.9 s (`maxDur` 2.6 s).
- `game/src/organPull.js`: `PainAudio.hook = null`; `squelch`, `pop`, `voice` call the hook first
  and return when it handled the sound (returns true only when the real clip was played);
  synthetic code remains as fallback.
- `game/src/main.js`: `makeAudio()` and `ensureStarted()` call `actor.sound.setCtx(ctx)` and
  `actor.sound.load()`; `__game.start()` calls `makeAudio()` first; new hooks `unlockAudio()`,
  `soundReady()`, `sound()`, `soundLog(n)`, `voice(cat, opts)`, `sfx(recipe, opts)`.
- `game/server.mjs`: MIME `.mp3` `audio/mpeg`, `.wav` `audio/wav`, `.ogg` `audio/ogg`,
  `.m4a` `audio/mp4`, `.flac` `audio/flac`.
- dev checks (headless Chrome, dev server `pv-...freebuff.site` -> port 3001, `pause(true)` +
  `__game.advance`, real-time waits between steps for the cushion test):
  - load: manifest + 102 files, HTTP 200 each, 102/102 decoded, 0 errors, AudioContext `running`.
  - voices: all 12 categories via `__game.voice()`; two consecutive calls per category returned
    different clips; sfx: all 15 recipes returned 1-4 layers.
  - punch head 2.4 / 4.8 / 7.6 m/s -> `S:slap,V:slap` / `S:head_light,V:head_light` /
    `S:head_hard,V:head_hard`; chest 4.6 / 7.6 -> `S:body_hit,V:body_soft` /
    `S:body_hit_hard,V:body_hard`.
  - hammer head 7.2 -> `S:hammer,V:head_hard,S:bone,V:head_hard` (fr skull); chest 8.0 ->
    `S:hammer,V:body_hard,S:bone,V:ribs` (fr ribs); arm 7.6 -> `S:bone,V:limb,S:hammer` (fr shR).
  - stab chest 5.0 / 0.30 m -> `S:stab,S:wet,V:stab`; slash 7.0 (hit uarmL, 0.32 m, fr shL) ->
    `S:bone,V:limb,S:slash,S:wet,V:severed`.
  - `rig.applyHit` chest 60 N·s weapon -> `S:stab,V:stab,S:bone,V:ribs` (ribcrack);
    `fractureJoint('shR')` -> `S:bone,V:limb`; `fractureJoint('ribs')` -> `S:bone,V:ribs`.
  - cushion: `playCushion` chest 4.2 -> `S:slam_hard,V:body_hard`; head 6.0 ->
    `S:slam_hard,V:head_hard`; chest 1.9 -> `S:slam_soft,V:body_soft`; `toss()` with 3 real-time
    waits -> `S:slam_soft(0.54), S:slam_hard(0.54), S:slam_soft(0.35), S:slam_soft(0.33)`,
    maxClosing 3.22 m/s, state `down`.
  - synthetic hands: chest grip + 1.5 m lift over 60 steps -> `V:picked_up`, then `S:slam_hard`
    on the drop, grip lost (`GRIP LOST`); fractured ribs + chest grip -> `V:grabbed_injured`;
    hair grip + 0.9 s -> `V:choked` (after 0.3 s: none).
  - organ hook: `squelch(1)` -> `S:wet`; `pop()` -> `S:wet,S:stab`; `voice('scream',1.1)` ->
    `V:severed`.
  - page: no errors; only failed request is the pre-existing `/favicon.ico` 404.
- known gaps: audio not listened to; no real Quest 3S run. The 4th head_hard Vocaroo link
  (`1n2HrP30MVcq`) is HTTP 404 on media.vocaroo.com -> only 3 head_hard clips. Freesound sources
  are 128 kbps previews. No gib system: `severed` plays on deep limb / neck slashes and organ
  screams. Squelch / pop use real `wet` / `stab` clips. `picked_up` / `choked` / `grabbed_injured`
  are wired in the player-hand grip code (`handCombat`), not in the NPC's own behaviour grabs.
- hashes: bundle `92577175cdaa9ecceca4df07aa2a7f54b10adf2092bdd23a0947ac72bd5cee53`
  (5,643,384 bytes); `src/combatSound.js`
  `a7624c05f95b603f364787da43fe6e8aeaa417373637075b763b114ae49f1567`;
  `src/npcActor.js` `ccd8c05965134caa35de77dc389eb015a63b16558bd5dd954bbde303503d4bf4`;
  `src/handCombat.js` `d2258a93d0b7a88e58bb3582d768b89223fb6a8f1815abc621e61b3e3a513652`;
  `src/cushionImpacts.js` `86e5e14c34584dd3df17c0c0e0a9d4406a1fe185a2f2fc1305faa51063a5e111`;
  `src/organPull.js` `55c97f275b2c8027136e97463f09f6366f20e0576fea64f7d0f4dc5a452638db`;
  `src/main.js` `36c64644d72076880c0a3391f6789a8fca41a2c7a442edb8a698945438f88272`;
  `server.mjs` `daf7027aff76e59c2d9f0f5e7cce01b443e28d0474bfc8f142657acc8caa62ea`;
  `assets/audio/manifest.json` `e6ac70c79d4ef72cac10e0daa3aa1676f0d840727e3e0e49d8fb80ffa115c0ef`;
  `assets/audio/CREDITS.md` `5dcdeb66a3b2d3a73a5b90d21ca3dcb7b4888deac97a1335585f308e0cd00258`.
