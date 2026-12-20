#!/usr/bin/env python3
"""End-to-end check of the trauma model in THE CELL: evolving bruises, eye rule,
weapon-specific damage, own blood-flow system (trickles, drops, pools), reset.

Usage:
    GAME_URL=http://127.0.0.1:5173 python tools/verify_trauma.py
    GAME_URL=https://<deployed-url> python tools/verify_trauma.py

Writes screenshots to previews/trauma/ and prints PASS/FAIL per check; exit code 1 on failure.
"""
import json
import os
import sys
import time
from playwright.sync_api import sync_playwright

BASE = os.environ.get("GAME_URL", "http://127.0.0.1:5173").rstrip("/")
SHOTS = os.environ.get("SHOTS_DIR", "previews/trauma")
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

        # ---------------------------------------------------------- A. shader hook / layers
        info = js("""(() => {
            const g = window.__game, a = g.actor, mat = a.mesh.material;
            const prog = g.renderer.properties.get(mat).currentProgram, gl = g.renderer.getContext();
            const fs = gl.getShaderSource(prog.fragmentShader), vs = gl.getShaderSource(prog.vertexShader);
            return { fx: !!a.skinFx, bf: !!a.bloodFlow, size: a.skinFx.size, flipY: a.skinFx.bruise.tex.flipY,
                     fsBruise: fs.includes('uBruiseMap'), fsBlood: fs.includes('uBloodMap'), vsSwell: vs.includes('uSwell'),
                     cache: mat.customProgramCacheKey(), mapFlipY: mat.map.flipY };
        })()""")
        check("skin layers: SkinFx + BloodFlow constructed", info["fx"] and info["bf"], json.dumps(info))
        check("shader: bruise + blood overlays compiled into NPC_Atlas", info["fsBruise"] and info["fsBlood"] and info["vsSwell"], info["cache"])
        check("overlay canvas 2048², same V orientation as base atlas", info["size"] == 2048 and info["flipY"] == info["mapFlipY"], f"flipY={info['flipY']}")

        # ---------------------------------------------------------- B. fist punch -> oval bruise
        r = js("""(() => {
            const g = window.__game, a = g.actor; g.reset();
            const r = g.punchRay([-0.08, 1.30, 1.2], [0, 0, -1], { reach: 2, speed: 7.0, handSide: 'R' });
            g.advanceBio(600); a.skinFx.update(0.06);
            return { r, br: g.bruises(), hud: document.getElementById('hud').innerText, swell: a.skinFx.summary().swellActive.length };
        })()""")
        d = r["r"]["damage"]
        check("fist: record type punch, weapon fist, surface labelled", r["r"]["type"] == "punch" and r["r"]["weapon"] == "fist" and bool(r["r"]["surfaceLabel"]), r["r"]["surfaceLabel"])
        check("fist: ~64 J, ~19 N·s, >2 kN peak, ~9 ms contact", 55 <= d["energyJ"] <= 75 and 15 <= d["impulseNs"] <= 23 and d["peakForceN"] > 2000 and 4 <= d["contactMs"] <= 14, f"{d['energyJ']} J, {d['impulseNs']} N·s, {d['peakForceN']} N, {d['contactMs']} ms")
        check("fist: oval contusion, no laceration on chest", d["bruise"] and d["bruise"]["shape"] == "oval" and d["laceration"] is None, f"radius {d['bruise']['radiusM'] * 200:.1f} cm, swell {d['bruise']['swellingM'] * 1000:.1f} mm")
        b0 = r["br"][0]
        check("bruise: added, fresh red, red-dominant RGB", len(r["br"]) == 1 and b0["stage"] == "fresh red" and b0["rgb"][0] > b0["rgb"][1] + 40 and b0["rgb"][0] > b0["rgb"][2] + 40, f"{b0['rgb']} alpha {b0['alpha']}")
        check("bruise: 8-11 cm oval, swelling 2-4 mm", 8 <= b0["radiusCm"] <= 11 and 2 <= b0["swellingMM"] <= 4, f"{b0['radiusCm']} cm, {b0['swellingMM']} mm")
        check("HUD shows TRAUMA + Bruise lines", "TRAUMA" in r["hud"] and "Bruise" in r["hud"], r["hud"].split("\n")[-3:])
        check("swelling: vertex deformation active after punch", r["swell"] >= 1, f"swellActive={r['swell']}")

        # ---------------------------------------------------------- C. bruise colour timeline
        seq = js("""(() => {
            const g = window.__game, a = g.actor, out = [];
            g.reset();
            g.punchRay([-0.08, 1.30, 1.2], [0, 0, -1], { reach: 2, speed: 7.0, handSide: 'R' });
            let last = 0;
            for (const h of [0, 10, 40, 70, 110, 150, 220, 300, 420, 640]) {
                g.advanceBio((h - last) * 3600); last = h;
                const b = g.bruises()[0];
                out.push({ h, stage: b.stage, rgb: b.rgb, rim: b.rimRgb, alpha: b.alpha, resolved: b.resolved });
            }
            return out;
        })()""")
        by = {s["h"]: s for s in seq}
        for s in seq:
            print("   stage", s["h"], "h:", s["stage"], s["rgb"], "rim", s["rim"], "alpha", s["alpha"])
        check("timeline 10 h: red / pink (R dominant)", by[10]["rgb"][0] > by[10]["rgb"][1] + 30 and by[10]["rgb"][0] > by[10]["rgb"][2] + 20, str(by[10]["rgb"]))
        check("timeline 40 h: blue-purple (B > R > G)", by[40]["rgb"][2] > by[40]["rgb"][0] and by[40]["rgb"][0] > by[40]["rgb"][1], str(by[40]["rgb"]))
        check("timeline 110 h: purple core, green rim ahead of core", by[110]["stage"] == "purple → green rim" and by[110]["rim"][1] > by[110]["rgb"][1] + 20, f"core {by[110]['rgb']} rim {by[110]['rim']}")
        check("timeline 150 h: green (G >= R, G > B)", by[150]["stage"] == "green" and by[150]["rgb"][1] >= by[150]["rgb"][0] - 4 and by[150]["rgb"][1] > by[150]["rgb"][2] + 15, str(by[150]["rgb"]))
        check("timeline 220 h: yellow (R,G high, B low)", by[220]["stage"] == "yellow" and by[220]["rgb"][0] > by[220]["rgb"][2] + 60 and by[220]["rgb"][1] > by[220]["rgb"][2] + 50, str(by[220]["rgb"]))
        check("timeline 640 h: resolved (faded away)", by[640]["resolved"] and by[640]["alpha"] == 0, by[640]["stage"])

        # ---------------------------------------------------------- D. eye rule
        eye = js("""(() => {
            const g = window.__game, a = g.actor, T = g.THREE;
            const scan = %s;
            const eyeDist = (r) => Math.min(Math.hypot(r[0] - 0.030, r[1] - 1.585, r[2] + 0.061), Math.hypot(r[0] + 0.030, r[1] - 1.585, r[2] + 0.061));
            g.reset();
            const hit = scan((s, f) => eyeDist(f.restLocal.toArray()) < 0.034, -0.07, 0.07, 1.54, 1.63);
            if (!hit) return { hit: null };
            const p = g.punchRay([hit.x, hit.y, 1.2], [0, 0, -1], { reach: 2, speed: 8.5, handSide: 'R' });
            const h = g.hammerRay([hit.x, hit.y, 1.2], [0, 0, -1], { reach: 2, speed: 6.0, handSide: 'L' });
            g.advanceBio(3600 * 30); g.advance(0.4);
            const br = g.bruises();
            return { hit, punch: p && { dmg: p.damage, tr: p.trauma }, hammer: h && { dmg: h.damage, tr: h.trauma }, bruises: br,
                     wounds: g.wounds().wounds.length, cuts: a.skinFx.summary().cuts, eyeDist: eyeDist(hit.rest) };
        })()""" % SCAN_JS)
        check("eye: found a hit inside the eye zone", bool(eye.get("hit")), str(eye.get("hit")))
        if eye.get("hit"):
            p, h = eye["punch"], eye["hammer"]
            check("eye: punch -> eyeSpared, no bruise, no cut, no wound", p["dmg"]["eyeSpared"] and p["dmg"]["bruise"] is None and p["dmg"]["laceration"] is None and p["dmg"]["bleeding"] is None and p["tr"]["eyeBlocked"] and p["tr"]["bruiseId"] is None, f"dist {eye['eyeDist'] * 100:.1f} cm from eye centre")
            check("eye: hammer -> eyeSpared, no bruise, no cut, no wound", h["dmg"]["eyeSpared"] and h["dmg"]["bruise"] is None and h["dmg"]["laceration"] is None and h["dmg"]["bleeding"] is None and h["tr"]["eyeBlocked"], h["dmg"]["notes"])
            check("eye: no bruise / cut / wound created after 30 bio hours", len(eye["bruises"]) == 0 and eye["wounds"] == 0 and eye["cuts"] == 0, f"bruises={len(eye['bruises'])} wounds={eye['wounds']} cuts={eye['cuts']}")

        # ---------------------------------------------------------- E. weapon comparison on the same spot
        cmp_ = js("""(() => {
            const g = window.__game, a = g.actor, T = g.THREE, out = {};
            const scan = %s;
            g.reset();
            const p = g.punchRay([-0.08, 1.30, 1.2], [0, 0, -1], { reach: 2, speed: 7.0, handSide: 'R' });
            a.skinFx.update(0.25);
            out.fist = { dmg: p.damage, swell: a.skinFx.summary().swellActive.length };
            g.reset();
            const h = g.hammerRay([-0.08, 1.30, 1.2], [0, 0, -1], { reach: 2, speed: 6.5, handSide: 'L' });
            a.skinFx.update(0.25);
            out.hammer = { dmg: h.damage, swell: a.skinFx.summary().swellActive.length, amp: Array.from(a.skinFx.u.uSwellAmp.value) };
            g.reset();
            const k = g.stabRay([-0.08, 1.30, 1.2], [0, 0, -1], { reach: 2, bladeLength: 0.07, speed: 3.5, handSide: 'R' });
            out.knife = { dmg: k.damage, tr: k.trauma, br: g.bruises().length, wounds: g.wounds().wounds.length };
            // bony site (shin): hammer vs fist at their normal speeds
            g.reset();
            const sh = scan((s, f, hh) => /Shin/.test(s.region || '') && hh.point.y > 0.25 && hh.point.y < 0.48, -0.14, 0.14, 0.25, 0.48);
            if (sh) {
                const fh = g.punchRay([sh.x, sh.y, 1.2], [0, 0, -1], { reach: 2, speed: 7.0, handSide: 'R' });
                g.reset();
                const hh = g.hammerRay([sh.x, sh.y, 1.2], [0, 0, -1], { reach: 2, speed: 8.5, handSide: 'L' });
                out.bone = { fist: fh && fh.damage, hammer: hh && hh.damage };
            }
            return out;
        })()""" % SCAN_JS)
        f, h, k = cmp_["fist"]["dmg"], cmp_["hammer"]["dmg"], cmp_["knife"]["dmg"]
        bn = cmp_.get("bone") or {}
        check("weapons: hammer peak force >> fist peak force on bone (shin)", bool(bn) and bn["hammer"]["peakForceN"] > bn["fist"]["peakForceN"] * 1.3 and bn["hammer"]["peakForceN"] > 4000, f"hammer {bn and bn['hammer']['peakForceN']} N vs fist {bn and bn['fist']['peakForceN']} N")
        check("weapons: hammer contact shorter than fist on bone", bool(bn) and bn["hammer"]["contactMs"] < bn["fist"]["contactMs"], f"{bn and bn['hammer']['contactMs']} ms vs {bn and bn['fist']['contactMs']} ms")
        check("weapons: fist peak force in measured range 1.5-5 kN", 1500 <= f["peakForceN"] <= 5000, f"{f['peakForceN']} N on chest")
        check("weapons: hammer bruise = striker-face round, swelling > fist", h["bruise"]["shape"] == "round" and h["bruise"]["swellingM"] > f["bruise"]["swellingM"] and abs(h["bruise"]["radiusM"] - 0.02) < 0.006, f"hammer {h['bruise']['shape']} r={h['bruise']['radiusM'] * 200:.1f} cm swell {h['bruise']['swellingM'] * 1000:.1f} mm vs fist swell {f['bruise']['swellingM'] * 1000:.1f} mm")
        check("weapons: knife -> no bruise, clean slit cut, bleeding > 0", k["bruise"] is None and k["laceration"]["shape"] == "slit" and k["bleeding"]["rateMLs"] > 0 and cmp_["knife"]["br"] == 0 and cmp_["knife"]["wounds"] == 1, f"slit {k['laceration']['lengthM'] * 1000:.0f} mm, {k['bleeding']['vessel']} {k['bleeding']['rateMLs']} mL/s")
        check("swelling: hammer sets uSwellAmp + swellActive", cmp_["hammer"]["swell"] >= 1 and any(abs(v) > 0 for v in cmp_["hammer"]["amp"]), str([round(v, 4) for v in cmp_["hammer"]["amp"]]))

        # ---------------------------------------------------------- F. blood flow: forearm stab
        bf = js("""(() => {
            const g = window.__game, a = g.actor; g.reset();
            const s = g.stabRay([0.17, 1.02, 1.2], [0, 0, -1], { reach: 2, bladeLength: 0.10, speed: 3.5, handSide: 'R' });
            if (!s) return { s: null };
            const w0 = g.wounds();
            g.advance(0.6); const w1 = g.wounds(); a.skinFx.update(0.06);
            g.advance(1.4); const w2 = g.wounds(); a.skinFx.update(0.06);
            g.advance(2.0); const w4 = g.wounds(); a.skinFx.update(0.06);
            return { s: { surf: s.surfaceLabel, dmg: s.damage, tr: s.trauma }, w0: { n: w0.wounds.length }, w1, w2, w4, skin: a.skinFx.summary(), gore: a.gore.stats().blood };
        })()""")
        check("stab forearm: wound registered, venous 0.25 mL/s, clots ~300 s", bf.get("s") and bf["w0"]["n"] == 1 and bf["s"]["dmg"]["bleeding"]["rateMLs"] == 0.25 and bf["s"]["dmg"]["bleeding"]["clotsAtS"] == 300, str(bf.get("s") and bf["s"]["dmg"]["bleeding"]))
        check("blood flow 0.6 s: rivulets running on skin, volume emitted", bf["w1"]["activeRivulets"] >= 1 and bf["w1"]["emittedML"] > 0.05, f"rivulets {bf['w1']['activeRivulets']}, emitted {bf['w1']['emittedML']} mL")
        check("blood flow 4 s: rivulets reach hand, drops fall, floor pools form", bf["w4"]["landedDrops"] >= 1 and bf["w4"]["poolNodes"] >= 1 and bf["w4"]["landedML"] > 0 and bf["w4"]["rivuletsSpawned"] >= 3, f"landed {bf['w4']['landedDrops']} drops / {bf['w4']['landedML']} mL, pools {bf['w4']['poolNodes']}, rivulets {bf['w4']['rivuletsSpawned']}")
        check("blood flow: blood painted on skin layer (strokes > 0)", bf["skin"]["bloodPainted"] > 0, f"blood paint ops {bf['skin']['bloodPainted']}, cuts {bf['skin']['cuts']}")
        check("blood flow: emitted volume ~ rate x time (0.25 mL/s x 4 s)", 0.8 <= bf["w4"]["emittedML"] <= 1.3, f"{bf['w4']['emittedML']} mL in {bf['w4']['time']} s")
        check("blood flow: floor pools live on the real-mesh overlay; legacy flat gore pool meshes stay hidden", bf["gore"]["poolNodes"] == 0 and bf["gore"]["decalMeshes"] == 0 and bf["w4"]["poolNodes"] >= 1, f"overlay floor pools {bf['w4']['poolNodes']}, legacy gore pool meshes {bf['gore']['poolNodes']}")

        # ---------------------------------------------------------- G. arterial spurt: neck stab
        art = js("""(() => {
            const g = window.__game, a = g.actor, T = g.THREE;
            const scan = %s;
            g.reset();
            const hit = scan((s, f, h) => s.region === 'Neck' && Math.abs(h.point.x) < 0.05 && h.point.y > 1.42 && h.point.y < 1.52, -0.05, 0.05, 1.42, 1.52);
            if (!hit) return { hit: null };
            const s = g.stabRay([hit.x, hit.y, 1.2], [0, 0, -1], { reach: 2, bladeLength: 0.10, speed: 4.6, handSide: 'R' });
            if (!s) return { hit, s: null };
            g.advance(0.6); const w1 = g.wounds(); a.skinFx.update(0.06);
            g.advance(1.4); const w2 = g.wounds(); a.skinFx.update(0.06);
            g.advance(2.0); const w4 = g.wounds(); a.skinFx.update(0.06);
            return { hit, s: { surf: s.surfaceLabel, zone: s.zoneRule && s.zoneRule.name, fatal: s.fatal && s.fatal.cause, bleed: s.damage.bleeding, tr: s.trauma }, w1, w2, w4 };
        })()""" % SCAN_JS)
        check("neck: found a neck hit", bool(art.get("hit")), str(art.get("hit")))
        if art.get("hit") and art.get("s"):
            bl = art["s"]["bleed"]
            check("arterial: carotid/jugular 5.8 mL/s, never clots, fatal haemorrhage", bl["kind"] == "arterial" and bl["rateMLs"] >= 3.0 and bl["clotsAtS"] is None and art["s"]["fatal"] == "neck vessel haemorrhage", f"{bl['vessel']} {bl['rateMLs']} mL/s")
            check("arterial: pulsatile spurts + airborne drops within 0.6 s", art["w1"]["arterialSpurts"] >= 2 and art["w1"]["airborneDrops"] >= 3, f"spurts {art['w1']['arterialSpurts']}, drops {art['w1']['airborneDrops']}")
            check("arterial: drops land and pool on floor by 4 s", art["w4"]["landedDrops"] >= 10 and art["w4"]["poolNodes"] >= 5 and art["w4"]["landedML"] > 1.0, f"landed {art['w4']['landedDrops']} drops / {art['w4']['landedML']} mL, pools {art['w4']['poolNodes']}")
            check("arterial: emitted ~ 5.8 mL/s x 4 s", 17 <= art["w4"]["emittedML"] <= 30, f"{art['w4']['emittedML']} mL in {art['w4']['time']} s")

        # ---------------------------------------------------------- H. hammer laceration on the shin
        shin = js("""(() => {
            const g = window.__game, a = g.actor, T = g.THREE;
            const scan = %s;
            g.reset();
            const hit = scan((s, f, h) => /Shin/.test(s.region || '') && h.point.y > 0.25 && h.point.y < 0.48, -0.14, 0.14, 0.25, 0.48);
            if (!hit) return { hit: null };
            const r = g.hammerRay([hit.x, hit.y, 1.2], [0, 0, -1], { reach: 2, speed: 8.5, handSide: 'L' });
            if (!r) return { hit, r: null };
            g.advance(0.8); const w1 = g.wounds(); a.skinFx.update(0.06);
            g.advance(1.2); const w2 = g.wounds(); a.skinFx.update(0.06);
            return { hit, r: { surf: r.surfaceLabel, dmg: r.damage, tr: r.trauma, ko: r.ko, dead: g.actor.dead }, w1, w2, br: g.bruises() };
        })()""" % SCAN_JS)
        check("shin: found a shin hit", bool(shin.get("hit")), str(shin.get("hit")))
        if shin.get("hit") and shin.get("r"):
            d = shin["r"]["dmg"]
            check("hammer shin: split/stellate laceration + bleeding + doughnut bruise", d["laceration"] and d["laceration"]["shape"] in ("split", "stellate") and d["bleeding"]["rateMLs"] >= 0.1 and d["bruise"]["shape"] == "doughnut", f"{d['laceration']['lengthM'] * 1000:.0f} mm {d['laceration']['shape']}, {d['bleeding']['rateMLs']} mL/s, {d['bruise']['radiusM'] * 200:.1f} cm ring")
            check("hammer shin: laceration bleeds down the leg (rivulets)", shin["w2"]["activeRivulets"] >= 1 and shin["w2"]["emittedML"] > 0.1, f"rivulets {shin['w2']['activeRivulets']}, emitted {shin['w2']['emittedML']} mL")

        # ---------------------------------------------------------- I. clotting
        clot = js("""(() => {
            const g = window.__game, a = g.actor; g.reset();
            const r = g.hammerRay([0.17, 1.02, 1.2], [0, 0, -1], { reach: 2, speed: 6.5, handSide: 'L' });
            if (!r) return { r: null };
            const w0 = g.wounds();
            g.advance(30); const w30 = g.wounds();
            g.advance(30); const w60 = g.wounds();
            g.advance(60); const w120 = g.wounds();
            return { r: { bleed: r.damage.bleeding }, w0: w0.wounds[0], w30: w30.wounds[0], w60: w60.wounds[0], w120: w120.wounds[0] };
        })()""")
        check("clotting: abrasion ooze 0.012 mL/s, clots ~90 s", clot.get("r") and clot["r"]["bleed"]["rateMLs"] == 0.012 and clot["r"]["bleed"]["clotsAtS"] == 90, str(clot.get("r")))
        check("clotting: ooze still full at 30 s, slows by 60 s, stops by 120 s", clot["w30"]["rateMLs"] == 0.012 and clot["w60"]["rateMLs"] < 0.012 and (clot["w120"]["rateMLs"] == 0 or not clot["w120"]["active"]), f"rate 0s {clot['w0']['rateMLs']} -> 30s {clot['w30']['rateMLs']} -> 60s {clot['w60']['rateMLs']} -> 120s {clot['w120']['rateMLs']}")

        # ---------------------------------------------------------- J. reset
        rs = js("""(() => {
            const g = window.__game, a = g.actor; g.reset();
            g.stabRay([0.17, 1.02, 1.2], [0, 0, -1], { reach: 2, bladeLength: 0.10, speed: 3.5, handSide: 'R' });
            g.punchRay([-0.08, 1.30, 1.2], [0, 0, -1], { reach: 2, speed: 7.0, handSide: 'R' });
            g.advance(2.0);
            const before = { br: g.bruises().length, w: g.wounds().wounds.length, pool: g.wounds().poolNodes };
            g.reset(); g.advance(0.2);
            const s = g.snapshot();
            return { before, after: { br: s.actor.bruises.length, w: s.actor.wounds.wounds.length, riv: s.actor.wounds.activeRivulets, drops: s.actor.wounds.airborneDrops, pool: s.actor.wounds.poolNodes, cuts: a.skinFx.summary().cuts, gorePool: s.gore.blood.poolNodes, goreDecals: s.gore.blood.decals, amp: Array.from(a.skinFx.u.uSwellAmp.value) } };
        })()""")
        a_ = rs["after"]
        check("reset: clears bruises, wounds, rivulets, drops, pools, cuts, swell", rs["before"]["br"] >= 1 and rs["before"]["w"] >= 1 and a_["br"] == 0 and a_["w"] == 0 and a_["riv"] == 0 and a_["drops"] == 0 and a_["pool"] == 0 and a_["cuts"] == 0 and a_["gorePool"] == 0 and a_["goreDecals"] == 0 and all(abs(v) < 1e-6 for v in a_["amp"]), json.dumps(rs))

        # ---------------------------------------------------------- K. screenshots
        try:
            # bruise stages on the pale right pectoral fascia
            js("""(() => { const g = window.__game; g.orbit.target.set(-0.07, 1.31, 0.03); g.orbit.yaw = 0; g.orbit.pitch = 0.0; g.orbit.radius = 0.40; g.applyCamera(); })()""")
            for name, hrs in [("bruise_10h_red", 10), ("bruise_40h_purple", 40), ("bruise_110h_green_rim", 110), ("bruise_150h_green", 150), ("bruise_220h_yellow", 220)]:
                js("""(hrs => { const g = window.__game, a = g.actor; a.reset();
                    g.punchRay([-0.08, 1.30, 1.2], [0, 0, -1], { reach: 2, speed: 7.0, handSide: 'R' });
                    g.advanceBio(hrs * 3600 + 600); a.skinFx.update(0.06);
                })(%d)""" % hrs)
                pg.wait_for_timeout(350)
                pg.screenshot(path=f"{SHOTS}/{name}.png")
            # forearm stab with blood running down
            js("""(() => { const g = window.__game; g.reset(); g.orbit.target.set(0.17, 0.98, 0.05); g.orbit.yaw = 0.3; g.orbit.pitch = 0.05; g.orbit.radius = 0.55; g.applyCamera(); })()""")
            js("""(() => { const g = window.__game, a = g.actor;
                g.stabRay([0.17, 1.02, 1.2], [0, 0, -1], { reach: 2, bladeLength: 0.10, speed: 3.5, handSide: 'R' });
                g.advance(3.2); a.skinFx.update(0.06);
            })()""")
            pg.wait_for_timeout(400)
            pg.screenshot(path=f"{SHOTS}/blood_stab_forearm.png")
            # hammer shin laceration
            js("""(() => { const g = window.__game; g.reset(); g.orbit.target.set(0.08, 0.36, 0.06); g.orbit.yaw = 0.15; g.orbit.pitch = 0.0; g.orbit.radius = 0.55; g.applyCamera(); })()""")
            js("""(() => { const g = window.__game, a = g.actor;
                g.hammerRay([0.08, 0.36, 1.2], [0, 0, -1], { reach: 2, speed: 8.5, handSide: 'L' });
                g.advance(1.6); a.skinFx.update(0.06);
            })()""")
            pg.wait_for_timeout(400)
            pg.screenshot(path=f"{SHOTS}/hammer_shin_lac.png")
            # arterial neck stab (find the neck hit in the same call, then stab it)
            js("""(() => { const g = window.__game; g.reset(); g.orbit.target.set(0.0, 1.32, 0.06); g.orbit.yaw = 0.22; g.orbit.pitch = 0.05; g.orbit.radius = 1.05; g.applyCamera(); })()""")
            js("""(() => { const g = window.__game, a = g.actor, T = g.THREE;
                const scan = %s;
                const hit = scan((s, f, h) => s.region === 'Neck' && Math.abs(h.point.x) < 0.05 && h.point.y > 1.42 && h.point.y < 1.52, -0.05, 0.05, 1.42, 1.52);
                if (hit) g.stabRay([hit.x, hit.y, 1.2], [0, 0, -1], { reach: 2, bladeLength: 0.10, speed: 4.6, handSide: 'R' });
                g.advance(0.9); a.skinFx.update(0.06);
            })()""" % SCAN_JS)
            pg.wait_for_timeout(350)
            pg.screenshot(path=f"{SHOTS}/blood_arterial_neck.png")
            js("window.__game.reset()")
            check("screenshots written", True, SHOTS)
        except Exception as e:
            check("screenshots written", False, str(e))

        check("no page errors", len(errors) == 0, "; ".join(errors[:3]))
        check("no console errors", len(console_errors) == 0, "; ".join(console_errors[:3]))
        check("no failed network requests", len(failed_requests) == 0, "; ".join(failed_requests[:3]))
        browser.close()

    passed = sum(1 for _, ok, _ in RESULTS if ok)
    print(f"\n{passed}/{len(RESULTS)} checks passed")
    return 0 if passed == len(RESULTS) else 1


if __name__ == "__main__":
    sys.exit(run())
