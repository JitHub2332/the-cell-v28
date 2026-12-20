#!/usr/bin/env python3
"""Task 3 checks for THE CELL: 26-bone OpenXR hand models, atlas / draw-call budget,
and the persistent per-hand trauma + blood mask (512 RGBA8) driven by 120 Hz telemetry.

Usage:
    GAME_URL=http://127.0.0.1:5173 python tools/verify_hands.py
    GAME_URL=https://<deployed-url> SHOTS_DIR=previews/live_hands python tools/verify_hands.py
"""
import json
import os
import sys
import time
from playwright.sync_api import sync_playwright

BASE = os.environ.get("GAME_URL", "http://127.0.0.1:5173").rstrip("/")
SHOTS = os.environ.get("SHOTS_DIR", "previews/hands")
FLAGS = [
    "--no-sandbox", "--disable-dev-shm-usage", "--use-angle=swiftshader", "--enable-unsafe-swiftshader",
    "--disable-background-timer-throttling", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding",
]
RESULTS = []


def check(name, ok, detail=""):
    RESULTS.append((name, bool(ok), detail))
    print(f"[{'PASS' if ok else 'FAIL'}] {name}" + (f" — {detail}" if detail else ""), flush=True)
    return bool(ok)


SCAN_JS = """(pred, x0, x1, y0, y1) => {
  const g = window.__game, a = g.actor, T = g.THREE, rc = new T.Raycaster();
  for (let y = y1; y >= y0; y -= 0.01) for (let x = x0; x <= x1; x += 0.01) {
    rc.set(new T.Vector3(x, y, 1.2), new T.Vector3(0, 0, -1));
    const h = rc.intersectObject(a.mesh, false)[0]; if (!h) continue;
    const s = a.surfaceAtHit(h); const f = a.skinFx.hitFrame(h, 'head', null);
    if (pred(s, f, h)) return { x: +x.toFixed(3), y: +y.toFixed(3), label: s.name, region: s.region, rest: f.restLocal.toArray() };
  }
  return null;
}"""


def run():
    os.makedirs(SHOTS, exist_ok=True)
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True, args=FLAGS)
        ctx = browser.new_context(viewport={"width": 1280, "height": 800})
        pg = ctx.new_page()
        errors, console_errors, failed_requests = [], [], []
        pg.on("pageerror", lambda e: errors.append(str(e)))
        pg.on("console", lambda m: console_errors.append(m.text) if m.type == "error" else None)
        pg.on("requestfailed", lambda r: failed_requests.append(f"{r.url} :: {r.failure}"))

        t0 = time.time()
        pg.goto(BASE + "/?autostart=1", wait_until="load", timeout=90000)
        pg.wait_for_function("window.__ready === true", timeout=90000)
        pg.wait_for_timeout(800)
        js = pg.evaluate
        check("boot: game ready", True, f"{time.time() - t0:.1f} s")

        # ---------------------------------------------------------- A. hand model
        h = js("window.__game.hands()")
        names = ["wrist", "palm", "thumb_metacarpal", "thumb_proximal", "thumb_distal", "thumb_tip",
                 "index_metacarpal", "index_proximal", "index_intermediate", "index_distal", "index_tip",
                 "middle_metacarpal", "middle_proximal", "middle_intermediate", "middle_distal", "middle_tip",
                 "ring_metacarpal", "ring_proximal", "ring_intermediate", "ring_distal", "ring_tip",
                 "little_metacarpal", "little_proximal", "little_intermediate", "little_distal", "little_tip"]
        check("26-bone OpenXR hand hierarchy (wrist, palm, thumb x4, 4 fingers x5)",
              h["jointCount"] == 26 and h["joints"] == names and h["R"]["bones"] == 26 and h["L"]["bones"] == 26,
              f"{h['jointCount']} joints")
        check("triangle budget <= 3,500 per hand", 0 < h["R"]["tris"] <= 3500 and 0 < h["L"]["tris"] <= 3500,
              f"R {h['R']['tris']} tris, L {h['L']['tris']} tris")
        check("one skinned mesh + one material per hand", h["R"]["meshes"] == 1 and h["R"]["materials"] == 1 and h["L"]["meshes"] == 1 and h["L"]["materials"] == 1)
        check("one 1024x1024 atlas (albedo / normal / roughness quadrants)", h["atlasSize"] == 1024 and h["R"]["atlasCanvas"] == "1024x1024" and h["L"]["atlasCanvas"] == "1024x1024")
        check("per-hand 512x512 RGBA8 trauma mask", h["maskSize"] == 512 and h["R"]["maskSize"] == "512x512" and h["R"]["maskRGBA8"] and h["L"]["maskRGBA8"])

        # draw calls: hide both hands, render, show, render -> +1 per hand
        dc = js("""(() => {
            const g = window.__game, r = g.renderer, T = g.THREE;
            const s0 = g.slots[0], s1 = g.slots[1];
            s0.grip.visible = true; s1.grip.visible = true;
            const h0 = s0.handRig.group, h1 = s1.handRig.group;
            r.info.autoReset = false;
            h0.visible = false; h1.visible = false; r.info.reset(); r.render(g.scene, g.camera); const hidden = r.info.render.calls;
            h0.visible = true; h1.visible = true; r.info.reset(); r.render(g.scene, g.camera); const shown = r.info.render.calls;
            r.info.autoReset = true;
            s0.grip.visible = false; s1.grip.visible = false;
            return { hidden, shown, delta: shown - hidden };
        })()""")
        check("exactly 1 draw call per hand (both hands add 2 calls)", dc["delta"] == 2, f"calls {dc['hidden']} -> {dc['shown']}")

        # bone axis conventions: +Z distal along the bone, +Y dorsal
        ax = js("""(() => {
            const g = window.__game, T = g.THREE, rig = g.slots[0].handRig;
            const out = { distalOk: 0, distalBad: [], thumbOk: 0, dorsalUp: 0, dorsalTotal: 0 };
            for (const f of ['index', 'middle', 'ring', 'little']) {
                for (const [a, b] of [['_proximal', '_intermediate'], ['_intermediate', '_distal'], ['_distal', '_tip']]) {
                    const child = rig.bones[f + b]; const p = child.position;
                    if (p.z > 0.01 && Math.abs(p.x) < 1e-6 && Math.abs(p.y) < 1e-6) out.distalOk++; else out.distalBad.push(f + b);
                }
            }
            for (const [a, b] of [['thumb_proximal', 'thumb_distal'], ['thumb_distal', 'thumb_tip']]) {
                const child = rig.bones[b]; const p = child.position;
                if (p.z > 0.01 && Math.abs(p.x) < 1e-6 && Math.abs(p.y) < 1e-6) out.thumbOk++;
            }
            // dorsal = +Y: finger vertices at the dorsal UV centre (u = strip centre) must have normal.y > 0.5
            const geo = rig.mesh.geometry, uv = geo.attributes.uv, nrm = geo.attributes.normal;
            for (let i = 0; i < uv.count; i++) {
                const u = uv.getX(i), v = uv.getY(i);
                if (v > 0.15 && v < 0.85) {
                    for (let s = 0; s < 5; s++) {
                        const uc = 0.565 + s * 0.09;
                        if (Math.abs(u - uc) < 0.004) { out.dorsalTotal++; if (nrm.getY(i) > 0.5) out.dorsalUp++; }
                    }
                }
            }
            return out;
        })()""")
        check("bone axis: +Z distal along every finger bone (child offset on +Z)", ax["distalOk"] == 12 and not ax["distalBad"] and ax["thumbOk"] == 2, f"{ax['distalOk']}/12 fingers, {ax['thumbOk']}/2 thumb")
        check("bone axis: +Y dorsal (dorsal finger vertices face +Y)", ax["dorsalTotal"] > 0 and ax["dorsalUp"] / ax["dorsalTotal"] > 0.9, f"{ax['dorsalUp']}/{ax['dorsalTotal']}")

        # shader hook compiled into the hand material
        sh = js("""(() => {
            const g = window.__game, rig = g.slots[0].handRig, mat = rig.mesh.material;
            const prog = g.renderer.properties.get(mat).currentProgram, gl = g.renderer.getContext();
            const fs = gl.getShaderSource(prog.fragmentShader), vs = gl.getShaderSource(prog.vertexShader);
            return { fsMask: fs.includes('uHandMask'), vsMask: vs.includes('uHandMask'), vsSwell: vs.includes('uHandSwellAmp'),
                     fsBruise: fs.includes('uHandBruiseColor'), cache: mat.customProgramCacheKey(), swellAmp: rig.uniforms.uHandSwellAmp.value,
                     maps: [!!mat.map, !!mat.normalMap, !!mat.roughnessMap], offs: [mat.map.offset.toArray(), mat.normalMap.offset.toArray(), mat.roughnessMap.offset.toArray()] };
        })()""")
        check("hand shader: mask sampled in vertex (swelling) + fragment (colour, wet blood)", sh["fsMask"] and sh["vsMask"] and sh["vsSwell"] and sh["fsBruise"], sh["cache"])
        check("atlas quadrants: albedo / normal / roughness offsets", sh["maps"] == [True, True, True] and sh["offs"][0] == [0, 0.5] and sh["offs"][1] == [0.5, 0.5] and sh["offs"][2] == [0, 0], str(sh["offs"]))
        check("swelling amplitude uniform = 6 mm at mask B = 1", abs(sh["swellAmp"] - 0.006) < 1e-9)

        # poses: fist / knife / grip differ
        poses = js("""(() => { const g = window.__game; const out = {};
            for (const w of ['fist', 'knife']) { g.setRightWeapon(w); g.advance(0.6); const rig = g.slots[0].handRig; out[w] = { pose: rig.targetPose, mcp: +rig.bones.index_proximal.rotation.x.toFixed(3), pip: +rig.bones.middle_intermediate.rotation.x.toFixed(3) }; }
            g.setRightWeapon('knife'); return out; })()""")
        check("poses: fist curls harder than knife grip", poses["fist"]["pose"] == "fist" and poses["knife"]["pose"] == "knife" and poses["fist"]["mcp"] > poses["knife"]["mcp"] + 0.3, f"fist MCP {poses['fist']['mcp']} rad vs knife {poses['knife']['mcp']} rad")

        # ---------------------------------------------------------- B. trauma mask
        t0m = js("window.__game.hands()")
        check("trauma mask starts empty (R, G, B, A = 0)", all(v == 0 for v in t0m["R"]["mask"]["mean"]) and all(v == 0 for v in t0m["L"]["mask"]["mean"]) and t0m["trauma"]["steps"] == 0)

        # fist punch to the face -> knuckle abrasion/erythema (R), bruising (G), swelling (B)
        r = js("""(() => {
            const g = window.__game, a = g.actor; g.reset(); g.setRightWeapon('fist');
            const scan = %s;
            const hit = scan((s, f, h) => s.region === 'Head' && h.point.y > 1.50 && h.point.y < 1.66 && Math.abs(h.point.x) < 0.09, -0.09, 0.09, 1.50, 1.66);
            const rec = hit ? g.punchRay([hit.x, hit.y, 1.2], [0, 0, -1], { reach: 2, speed: 7.0, handSide: 'R' }) : null;
            g.advance(0.5);
            return { hit, rec, hands: g.hands() };
        })()""" % SCAN_JS)
        rec = r["rec"] or {}
        dmg = rec.get("damage") or {}
        tr = r["hands"]["trauma"]
        check("fist punch to face recorded (surface + damage)", bool(rec) and bool(rec.get("surfaceLabel")) and dmg.get("peakForceN", 0) > 1500, f"{rec.get('surfaceLabel')} · {dmg.get('peakForceN')} N, {dmg.get('contactMs')} ms")
        exp_steps = max(1, round(dmg.get("contactMs", 8) / 1000 * 120))
        check("120 Hz telemetry stepped during contact", tr["hz"] == 120 and tr["steps"] == exp_steps and tr["impacts"] == 1, f"steps {tr['steps']} (expected {exp_steps}), samples {tr['samples']}")
        R = r["hands"]["R"]["mask"]; L = r["hands"]["L"]["mask"]
        check("right hand: erythema/abrasion (R) painted on knuckles", R["r"] > 0.25, f"R max {R['r']}")
        check("right hand: subcutaneous bruising (G) painted", R["g"] > 0.1, f"G max {R['g']}")
        check("right hand: swelling (B) painted, swellMM > 0.5 mm", R["b"] > 0.2 and r["hands"]["R"]["swellMM"] > 0.5, f"B max {R['b']}, swell {r['hands']['R']['swellMM']} mm")
        check("left hand untouched by a right-hand punch", all(v == 0 for v in L["mean"]) and L["r"] == 0 and L["g"] == 0 and L["b"] == 0 and L["a"] == 0)
        check("mask uploads throttled + flushed to the texture", r["hands"]["R"]["maskUploads"] >= 1, f"uploads {r['hands']['R']['maskUploads']}")

        # hammer blow (left hand) -> grip erythema + bruise + swelling on the left hand
        hm = js("""(() => {
            const g = window.__game, a = g.actor;
            const scan = %s;
            const hit = scan((s, f, h) => /Shin/.test(s.region) && h.point.y > 0.25 && h.point.y < 0.48, -0.2, 0.2, 0.25, 0.48);
            const rec = hit ? g.hammerRay([hit.x, hit.y, 1.2], [0, 0, -1], { reach: 2, speed: 8.5, handSide: 'L' }) : null;
            g.advance(0.5);
            return { rec, hands: g.hands() };
        })()""" % SCAN_JS)
        hd = (hm["rec"] or {}).get("damage") or {}
        L2 = hm["hands"]["L"]["mask"]; R2 = hm["hands"]["R"]["mask"]
        check("hammer blow (left hand): left hand gets erythema + bruising + swelling", L2["r"] > 0.05 and L2["g"] > 0.02 and L2["b"] > 0.05, f"L r {L2['r']} g {L2['g']} b {L2['b']} (hammer {hd.get('peakForceN')} N)")
        check("hammer blow leaves the right hand mask unchanged", R2["r"] == R["r"] and R2["g"] == R["g"] and R2["b"] == R["b"])

        # knife stab to the forearm (bleeding wound) -> blood (A) on the knife hand
        kn = js("""(() => {
            const g = window.__game, a = g.actor; g.reset();
            const rec = g.stabRay([0.17, 1.02, 1.2], [0, 0, -1], { reach: 2, bladeLength: 0.10, speed: 3.5, handSide: 'R' });
            g.advance(0.6);
            return { rec, hands: g.hands() };
        })()""")
        kR = kn["hands"]["R"]["mask"]
        check("knife stab: blood (A) transferred to the gripping hand, no impact R/G/B", kR["a"] > 0.05 and kR["r"] == 0 and kR["g"] == 0 and kR["b"] == 0, f"A max {kR['a']}")

        # carotid stab (heavy arterial bleed) -> more blood on the hand than the forearm stab
        car = js("""(() => {
            const g = window.__game, a = g.actor; g.reset();
            const scan = %s;
            const hit = scan((s, f, h) => s.region === 'Neck' && Math.abs(h.point.x) < 0.05 && h.point.y > 1.42 && h.point.y < 1.52, -0.05, 0.05, 1.42, 1.52);
            const rec = hit ? g.stabRay([hit.x, hit.y, 1.2], [0, 0, -1], { reach: 2, bladeLength: 0.10, speed: 4.6, handSide: 'R' }) : null;
            g.advance(0.6);
            return { hit, rec, hands: g.hands() };
        })()""" % SCAN_JS)
        cR = car["hands"]["R"]["mask"]
        check("arterial neck stab: heavy blood on the knife hand (> forearm stab)", cR["a"] > kR["a"] + 0.05, f"neck A {cR['a']} vs forearm A {kR['a']}")

        # bruise colour ages with the shared bio clock (fresh red-purple -> yellow)
        col = js("""(() => {
            const g = window.__game, a = g.actor; g.reset();
            const scan = %s;
            const hit = scan((s, f, h) => s.region === 'Head' && h.point.y > 1.50 && h.point.y < 1.66 && Math.abs(h.point.x) < 0.09, -0.09, 0.09, 1.50, 1.66);
            if (hit) g.punchRay([hit.x, hit.y, 1.2], [0, 0, -1], { reach: 2, speed: 7.0, handSide: 'R' });
            g.advance(0.4); const fresh = g.hands().R.bruiseColor;
            g.advanceBio(220 * 3600); g.advance(0.1); const old = g.hands().R.bruiseColor;
            return { fresh, old };
        })()""" % SCAN_JS)
        def hexrgb(s):
            s = s.lstrip("#")
            return [int(s[i:i + 2], 16) for i in (0, 2, 4)]
        f0, f1 = hexrgb(col["fresh"]), hexrgb(col["old"])
        check("hand bruise colour ages with the bio clock (fresh red-purple -> yellow)", f0[0] > f0[1] and f1[1] > f0[1] + 40 and f1[0] > f0[0] + 20, f"{col['fresh']} -> {col['old']}")

        # reset clears the masks deterministically (ResetMatchAndScene)
        rs = js("""(() => { const g = window.__game; const before = g.hands().trauma; g.reset(); const after = g.hands();
            return { clears: after.trauma.clears, steps: after.trauma.steps, impacts: after.trauma.impacts, events: after.trauma.activeEvents,
                     R: after.R.mask, L: after.L.mask, swellR: after.R.swellMM, swellL: after.L.swellMM, beforeClears: before.clears }; })()""")
        check("reset clears both trauma masks, swelling and telemetry", rs["clears"] == rs["beforeClears"] + 1 and all(v == 0 for v in rs["R"]["mean"]) and all(v == 0 for v in rs["L"]["mean"]) and rs["R"]["r"] == 0 and rs["R"]["g"] == 0 and rs["R"]["b"] == 0 and rs["R"]["a"] == 0 and rs["swellR"] == 0 and rs["swellL"] == 0 and rs["events"] == 0, f"clears {rs['clears']}")

        # ---------------------------------------------------------- C. screenshots
        def place_hand(weapon, yaw=-0.75, pitch=0.35, radius=0.34, pos=(0.42, 1.12, 1.02)):
            js("""([w, yaw, pitch, radius, pos]) => { const g = window.__game; g.setRightWeapon(w); const s = g.slots[0];
                s.grip.visible = true; s.grip.matrixAutoUpdate = true; s.grip.position.set(pos[0], pos[1], pos[2]); s.grip.rotation.set(0, 0, 0);
                g.orbit.target.set(pos[0], pos[1] - 0.03, pos[2] - 0.09); g.orbit.yaw = yaw; g.orbit.pitch = pitch; g.orbit.radius = radius; g.applyCamera(); }""",
               [weapon, yaw, pitch, radius, list(pos)])
            pg.wait_for_timeout(1500)

        js("window.__game.reset()")
        place_hand("fist")
        pg.screenshot(path=f"{SHOTS}/hand_fist.png")
        place_hand("knife")
        pg.screenshot(path=f"{SHOTS}/hand_knife.png")

        # punch the face 3 times -> visible knuckle trauma on the right hand
        js("""(() => {
            const g = window.__game, a = g.actor; g.reset(); g.setRightWeapon('fist');
            const scan = %s;
            const hit = scan((s, f, h) => s.region === 'Head' && h.point.y > 1.50 && h.point.y < 1.66 && Math.abs(h.point.x) < 0.09, -0.09, 0.09, 1.50, 1.66);
            if (hit) for (let i = 0; i < 3; i++) g.punchRay([hit.x, hit.y, 1.2], [0, 0, -1], { reach: 2, speed: 8.5, handSide: 'R' });
            g.advance(0.6);
        })()""" % SCAN_JS)
        place_hand("fist")
        pg.screenshot(path=f"{SHOTS}/hand_trauma_punch.png")

        # knife stab to a bleeding site -> blood on the knife hand
        js("""(() => {
            const g = window.__game, a = g.actor; g.reset();
            g.stabRay([0.17, 1.02, 1.2], [0, 0, -1], { reach: 2, bladeLength: 0.10, speed: 3.5, handSide: 'R' });
            g.stabRay([0.17, 1.02, 1.2], [0, 0, -1], { reach: 2, bladeLength: 0.10, speed: 3.5, handSide: 'R' });
            g.advance(0.6);
        })()""")
        place_hand("knife")
        pg.screenshot(path=f"{SHOTS}/hand_blood_knife.png")

        # ---------------------------------------------------------- D. errors
        check("no page errors", not errors, "; ".join(errors[:3]))
        check("no console errors", not console_errors, "; ".join(console_errors[:3]))
        check("no failed requests", not failed_requests, "; ".join(failed_requests[:3]))

        browser.close()

    passed = sum(1 for _, ok, _ in RESULTS if ok)
    print(f"\n{passed}/{len(RESULTS)} checks passed")
    return 0 if passed == len(RESULTS) else 1


if __name__ == "__main__":
    sys.exit(run())
