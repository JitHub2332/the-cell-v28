// THE CELL — v17 (clean symmetric SDF body, kneecaps, narrow nose, closed groin, fat + muscle shells, stable dislocated shoulders, no arm webs) on top of v16 (clean body, school hands, tracking eyes, sweat), v15 item 2 (inner layers move as one), v15 item 1 (X-ray removed + left Y reset), v14 grips/locomotion, v13 weapon pick-up, v12 skin mesh rebuild, v11 DOPAMINE behaviour + hand combat.
// "/" plays the updated game (static files in ./public). "/download" is the download page.
const FILES = new Set(['/TheCell-v17-patch.zip', '/TheCell-v17-AI-HANDOFF.zip', '/DROP-README.md', '/README.md']);

const PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>THE CELL - v17: clean SDF body, kneecaps, narrow nose, fat + muscle layers, stable shoulders</title>
<style>
  html, body { margin: 0; min-height: 100%; background: #0e1116; color: #e8edf5;
    font: 16px/1.5 ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif; }
  main { max-width: 680px; margin: 0 auto; padding: 30px 18px 56px; }
  h1 { font-size: 24px; margin: 0 0 6px; }
  p.sub { color: #93a3b8; margin: 0 0 24px; font-size: 14px; }
  a.btn { display: block; text-decoration: none; background: #2f6df6; color: #fff;
    padding: 16px 18px; border-radius: 12px; font-weight: 600; margin: 0 0 12px; }
  a.btn small { display: block; font-weight: 400; opacity: .85; font-size: 12.5px; margin-top: 3px; }
  a.btn.alt { background: #1a2230; border: 1px solid #2b3648; }
  a.btn.alt small { opacity: .7; }
  h2 { font-size: 15px; margin: 28px 0 8px; color: #c7d2e0; }
  ul { padding-left: 20px; color: #a9b8ca; font-size: 14px; }
  li { margin: 7px 0; }
  code { background: #1a2230; padding: 1px 5px; border-radius: 4px; font-size: 13px; }
  footer { color: #5f6f83; font-size: 12.5px; margin-top: 28px; }
</style>
</head>
<body>
<main>
  <h1>THE CELL &mdash; v17: clean SDF body, kneecaps, narrow nose, fat + muscle layers, stable shoulders</h1>
  <p class="sub">New in v17: one clean, mirror-symmetric SDF body with kneecaps, a narrow nose, closed groin and buttocks, and no arm webs; fat and muscle shells come from the same SDF and sit under the skin; the old organ spikes are gone; a dislocated shoulder hangs instead of windmilling. On top of v16 (clean body, full watertight school hands, tracking eyes, sweat), v15 item 2 (inner layers share the skin skeleton), v15 item 1 (X-ray removed, left Y resets everything), v14 hold-to-hold grip + smooth locomotion, v13 weapon pick-up and the cell's own bruise / skin / blood / teeth / organ system.</p>

  <a class="btn" href="/" target="_blank" rel="noopener">Play the updated game<small>index.html at the site root &middot; one-click desktop preview &middot; VR from the overlay button on Quest</small></a>
  <a class="btn" href="/TheCell-v17-AI-HANDOFF.zip" download>Download the AI handoff package (ZIP)<small>TheCell-v17-AI-HANDOFF.zip &middot; 2.8 MB &middot; everything a new AI needs: game/src (all code, incl. npcActor fat / layer API, npcGaze, v17 landmarks, v17 shoulder fixes), vendor, dist/bundle.js, package files, tools, work (incl. v17 SDF body / skin / inner-layer scripts), xray-legacy, both READMEs, AI-HANDOFF.md (v17 / v16 / v15 / v14 / v13 notes, setup steps, architecture, test API, rules, next tasks), assets-manifest.json + fetch-assets.sh (downloads the 19 asset files, 19 MB, from this site and checks sha256)</small></a>
  <a class="btn alt" href="/TheCell-v17-patch.zip" download>Download the source + build patch (ZIP)<small>TheCell-v17-patch.zip &middot; 2.6 MB &middot; game/src, vendor, dist/bundle.js, index.html, package files, README, xray-legacy, v17 SDF / skin / inner-layer scripts &mdash; copy over your original drop (the 19 MB assets are not duplicated; get the assets with fetch-assets.sh or from /assets/ on this site)</small></a>
  <a class="btn alt" href="/DROP-README.md" download>DROP-README.md<small>what changed, file list, controls and test results</small></a>
  <a class="btn alt" href="/README.md" download>game/README.md<small>controls and new test API</small></a>

  <h2>v17 (what is new)</h2>
  <ul>
    <li><b>One clean SDF body:</b> body, head and feet come from one mirror-symmetric signed-distance model (watertight, 0 boundary / 0 non-manifold edges): closed groin, closed buttocks, <b>kneecaps</b>, <b>narrow nose</b>. No penis in skin / fat / muscle &mdash; it exists only in the organ layer. Skin 75,454 tris (school hands 12,728 tris each).</li>
    <li><b>Fat + muscle shells from the same SDF:</b> <code>NPC_Fat</code> (14,986 tris) and muscle <code>NPC_Body</code> (25,984 tris, new hit + label mesh) follow the skin shape and stay inside it. Organs + fascia re-clamped and re-weighted; old hand-mounted inner geometry removed (no more 0.7 m spikes). New <code>assets/npc_organs_v6.glb</code>.</li>
    <li><b>No arm webs:</b> the arm-weight gate no longer catches thigh / hip verts and the shoulder blend starts at the armpit &mdash; lifting the arms no longer stretches skin to the hip.</li>
    <li><b>No shoulder windmill:</b> dislocated shoulder cone 0.30 rad, limp motor 0.02, small event tug (3&ndash;5 rad/s), hurt-limb spin caps (shoulder 4.5 rad/s). A dislocated arm hangs below the shoulder.</li>
    <li><b>Layers + test API:</b> <code>__game.setFat(on)</code>, <code>__game.fat()</code>, <code>__game.setLayer('skin'|'fat'|'muscles'|'organs'|'fascia', on)</code>.</li>
  </ul>

  <h2>v16 (what is new)</h2>
  <ul>
    <li><b>Clean body:</b> face holes gone (74 flipped faces in the head shell fixed), neck thinner, head 1.2 cm lower and 1.8 cm forward, chest air bubble removed, hips / legs closed and smooth. Hair has a strand texture and a wispy hairline.</li>
    <li><b>Real hands:</b> both hands are the full watertight school <code>hand.glb</code> (12,728 tris each). The cracked decimated import (1,900 open edges per hand) was replaced by <code>work/v16_hand_rebuild.py</code>; hands follow <code>LowerArm</code> so they stay attached.</li>
    <li><b>Inner layers:</b> muscles, organs and fascia were warped to the new head / skin, re-clamped, re-weighted; old hand-zone inner parts are collapsed out of sight; armpit poke-through pushed in with a 3-pose LBS test. New <code>assets/npc_organs_v5.glb</code> (replaces v4).</li>
    <li><b>Tracking eyes + glances:</b> iris discs skinned by the head bone look at the viewer camera; a 1.7 s glance at the knife / hammer hand on weapon change (<code>src/npcGaze.js</code>).</li>
    <li><b>Sweat:</b> beads and wet sheen on face, neck, upper chest and back when a knife or hammer hand is within 1.55 m (<code>uSweat</code> in <code>src/skinFx.js</code>).</li>
    <li><b>Test API:</b> <code>__game.gaze()</code>, <code>__game.sweat()</code>, <code>__game.glance(sec)</code>.</li>
  </ul>

  <h2>v15 item 2 (what is new)</h2>
  <ul>
    <li><b>One rig for every layer:</b> the solid skin, the muscles (<code>NPC_Body</code>), the organs + skeleton (<code>NPC_Organs</code>) and the fascia share one 15-bone skeleton and bind matrix. <code>NpcActor.update()</code> calls the new <code>syncLayers()</code> every frame, so all layers draw from the same bone matrices in the same frame.</li>
    <li><b>Skin weights on the inner layers:</b> every muscle, organ and fascia vertex now takes the weights of the closest point on the skin.</li>
    <li><b>Nothing outside the skin:</b> every inner vertex that poked out of the outer skin surface was pulled back under it (up to 4.5 mm below the skin). Outside verts in the rest pose, before &rarr; after: muscles 5,376 &rarr; 107, organs 6,519 &rarr; 154, fascia 2,681 &rarr; 25.</li>
    <li><b>Unison in motion:</b> pose test with the real 15-bone rig: elbows 95&deg;, knees 95&deg;, arm raised 70&deg;, hip 55&deg;: outside verts muscles 16.6 % &rarr; 0.9 %, organs 13.0 % &rarr; 0.9 %, fascia 44.3 % &rarr; 1.2 %.</li>
    <li><b>New files:</b> <code>assets/npc_organs_v4.glb</code> (patched organs + fascia; loaded by <code>main.js</code>; v16 uses <code>npc_organs_v5.glb</code> instead), patched <code>assets/npc_anatomy_quest_full.glb</code> (muscles), updated <code>assets/npc_organs.json</code> (part centres moved). <code>npc_organs_v3.glb</code> stays as the old copy.</li>
    <li><b>Test API:</b> <code>__game.inner()</code> &rarr; <code>actor.layerSummary()</code> (per layer mesh, tris, verts, visible, drawn, skinned, skeletonShared; plus <code>allShareSkeleton</code>).</li>
  </ul>

  <h2>v15 item 1 (also new)</h2>
  <ul>
    <li><b>X-ray removed:</b> the see-through view is gone. Empty squeeze on the right hand does nothing; the desktop <b>X</b> key is removed; <code>__game.toggleXray()</code> returns <code>false</code>; the NPC is always solid skin.</li>
    <li><b>Copy kept:</b> <code>xray-legacy/xrayMode.js</code> + <code>xray-legacy/README.md</code> hold the old code and restore steps. The organ model stays in assets (<code>assets/npc_organs_v4.glb</code> since item 2; old copy <code>npc_organs_v3.glb</code>) and is still hit-tested by knife stabs.</li>
    <li><b>Reset button:</b> <b>Y on the left Quest 3S controller</b> resets the NPC, both hands and both weapons to the start. Hold Y = one reset until release; Y does nothing while the settings menu is open. The left menu button still opens the settings menu. Desktop <b>R</b> and <code>__game.reset()</code> call the same reset.</li>
    <li><b>Test API:</b> <code>__game.xrButton(hand, index, pressed)</code> (simulates a controller button edge), <code>__game.resetButtons()</code>.</li>
  </ul>

  <h2>v14 (from v14)</h2>
  <ul>
    <li><b>Hold-to-hold grip</b> like BONELAB (never a toggle): hold squeeze near a floor weapon = pick it up, let go = drop; hold squeeze near him = grab / lift, drag = slam, let go = release / throw.</li>
    <li><b>Smooth locomotion</b> on the left stick and <b>smooth turn</b> on the right stick (no snap turn). Weapon swings hit from any direction; an empty hand is a bare fist.</li>
  </ul>

  <h2>v13 (from v13)</h2>
  <ul>
    <li><b>Start state:</b> both hands are empty (bare fists). The knife lies at the door at x 0.72, z 2.16 and the hammer at x 1.18, z 2.18, flat on the floor in the door recess.</li>
    <li><b>Desktop:</b> click a weapon on the floor to pick it up (knife &rarr; right hand, hammer &rarr; left hand). Click the NPC = right hand (knife stab / hammer blow / bare-fist punch); Shift+click or right-click = left hand.</li>
  </ul>

  <h2>v12 skin rebuild (from v12)</h2>
  <ul>
    <li><b>One continuous body:</b> the body is a fresh 2.5 mm voxel remesh with neck taper, shoulder caps, a flush sternum plate and closed chest/neck fills; the head keeps the v2 face (hair, eyes, mouth) with a fitted neck cuff; hands are remeshed and mirrored; feet are procedural.</li>
    <li><b>New atlas + bake:</b> decimate, relax, xatlas 2048 atlas, procedural skin/face texture, nearest weights from the 35k &eacute;corch&eacute; body + diffusion, trunk override (Hips &rarr; Chest, Chest &rarr; Head only along the neck) and upper-chest arm override, smooth normals. 40,710 verts / 62,217 tris, 4,476,056 bytes.</li>
    <li><b>Damage still works on it:</b> bruise / cut / blood / swelling overlay paints on the new skin (stab to the forearm &rarr; fresh bruise, slit cut, blood drops).</li>
    <li><b>Known limits:</b> small armpit gap with a raised arm; a few ragged strips on the inner forearm; procedural feet; teeth mesh pokes slightly through the lips in idle.</li>
  </ul>

  <h2>VR controls (updated for v17)</h2>
  <ul>
    <li><b>Hold squeeze near a weapon on the floor</b> = pick it up into that hand; let go = drop it.</li>
    <li><b>Hold squeeze near him</b> = grab a part (chest, sleeve, jeans, hair, hand, shin). Squeeze with the other hand = second grip (two hands on the hips lift a standing man; two different shirt spots on the chest).</li>
    <li><b>Let go</b> = release / throw (a moving hand slings him). Drag down = slam / takedown; over the shoulder = judo / pivot / hip toss.</li>
    <li><b>Trigger</b> = weapon strike / bare-fist swing from any angle &mdash; straight, hook, uppercut, backhand, sideways. A slow hand resting on him pushes him.</li>
    <li><b>Left Y = reset</b> (NPC + both weapons back to the start). <b>Left menu button</b> = settings menu.</li>
    <li><b>Left stick</b> moves smoothly; <b>right stick</b> smooth-turns. There is no X-ray toggle any more.</li>
    <li><b>The NPC</b> walks in, keeps a guard, throws jab / cross / hook / uppercut, blocks against your hands, flinches, staggers, braces, takes body shots, breaks grips, goes down and gets up.</li>
  </ul>

  <h2>What was NOT ported</h2>
  <ul>
    <li>The old facial damage and blood system (the cell's reworked skin, bruises and blood flow are the only ones).</li>
    <li>The old school / students / props / clothes system.</li>
  </ul>

  <footer>Checked in desktop headless Chromium on the preview build: v17 boot with 0 errors, skin 75,454 tris, all layers share one skeleton, fat / muscle / organ views clean (0 stretched spikes over 0.32 m), knife stab to the chest kills through the heart (blood 5.20 &rarr; 5.11 L), fist to the mouth cracks a tooth with lip swelling / bruise / laceration, hammer to the head kills, dislocated shoulder hand stays below the shoulder with upper arm 4.5 rad/s cap. No Quest 3S hardware test for v17. v16 skin loads (79,090 tris), all inner layers share the skeleton, hands attached in stance and guard, knife switch gives glanceT 1.6 / glancing true with the head turning to the hand, sweat 0 -> 1 in 3 s near and 0.44 after 3.5 s far, 0 console errors (favicon 404 only). No Quest 3S hardware test for v16. v15 item 2 all four layers share one 15-bone skeleton and bind matrix, skin drawn, muscles / organs / fascia not drawn; layers revealed by hand sit inside the skin silhouette; knife stab through the chest still reports sternum, left lung, heart, radiate ligament and bleeds; thigh stab hits 1 organ; numpy pose test (old vs new, see above); v15 empty squeeze on both hands and the X key keep the X-ray off (organ mesh hidden, skin visible); left-controller Y resets a dead, armed NPC (alive, hit log 0, knife and hammer back at the door, hands bare fists); held Y does not reset twice; release + press resets again; right-hand button 5 and left-hand button 4 do nothing; menu button still toggles the menu; R still resets; 0 console errors. No Quest 3S hardware test (VR Y button read is verified with the test API only); v12 skin stance close-up (chest smooth, keyhole pocket gone), full-body stance, guard pose, knife stab to the forearm (fresh bruise, slit cut, blood drops on the new skin); v11 NPC walks in and punches, hand block stops punches, fist hits land through actor._punch, knife cut bleeds, two-hand hip lift + slam + sling throw + get-up all run, reset clears everything. No Quest 3S hardware test.</footer>
</main>
</body>
</html>`;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/download' || url.pathname === '/download/') {
      return new Response(PAGE, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
    }
    if (FILES.has(url.pathname)) {
      const res = await env.ASSETS.fetch(request);
      const h = new Headers(res.headers);
      const name = url.pathname.slice(1);
      h.set('content-disposition', 'attachment; filename="' + name + '"');
      if (name.endsWith('.md') && !(h.get('content-type') || '').includes('charset')) h.set('content-type', 'text/markdown; charset=utf-8');
      return new Response(res.body, { status: res.status, headers: h });
    }
    return env.ASSETS.fetch(request);
  }
};
