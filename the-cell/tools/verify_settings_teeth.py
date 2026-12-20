#!/usr/bin/env python3
"""verify_settings_teeth.py — checks for THE CELL settings menu, hand damage toggle
(plus the future strength hand-destruction rule) and the per-tooth damage system.

Usage:
    GAME_URL=http://127.0.0.1:5173 SHOTS_DIR=previews/settings_teeth python tools/verify_settings_teeth.py
    GAME_URL=https://<deployed-url> SHOTS_DIR=previews/live_settings_teeth python tools/verify_settings_teeth.py

Writes screenshots of the settings menu (ON / OFF) and a hammer-to-mouth test.
"""
import json
import os
import sys
import time
from playwright.sync_api import sync_playwright

BASE = os.environ.get("GAME_URL", "http://127.0.0.1:5173").rstrip("/")
SHOTS = os.environ.get("SHOTS_DIR", "previews/settings_teeth")
FLAGS = [
    "--no-sandbox", "--disable-dev-shm-usage", "--use-angle=swiftshader", "--enable-unsafe-swiftshader",
    "--disable-background-timer-throttling", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding",
]
RESULTS = []


def check(name, ok, detail=""):
    RESULTS.append((name, bool(ok), detail))
    print(f"[{'PASS' if ok else 'FAIL'}] {name}" + (f" — {detail}" if detail else ""), flush=True)
    return bool(ok)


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
        pg.wait_for_timeout(500)
        js = pg.evaluate
        check("boot: game ready", True, f"{time.time() - t0:.1f} s")

        # ---------------------------------------------------------- A. burger button + settings menu
        dom = js("""(() => {
            const b = document.getElementById('btn-menu');
            const s = document.getElementById('settings');
            const t = document.getElementById('toggle-hand-damage');
            return { burger: !!b, lines: b ? b.querySelectorAll('span').length : 0,
                     settings: !!s, toggle: !!t, hidden: s ? s.classList.contains('hidden') : null,
                     label: b ? b.getAttribute('aria-label') : null };
        })()""")
        check("settings: burger button (flat three lines) exists", dom["burger"] and dom["lines"] == 3 and dom["label"] == "Settings menu", json.dumps(dom))
        check("settings: menu starts closed", dom["settings"] and dom["hidden"] is True)

        js("window.__game.calibrate({ cancel: true }); window.__game.reset();")
        pg.click("#btn-menu")
        pg.wait_for_timeout(150)
        m_on = js("window.__game.menu()")
        btn_on = js("(() => { const b = document.getElementById('toggle-hand-damage'); return { text: b.textContent, pressed: b.getAttribute('aria-pressed'), off: b.classList.contains('off'), domHidden: document.getElementById('settings').classList.contains('hidden') }; })()")
        check("menu: clicking burger opens the settings menu", m_on["open"] and m_on["domVisible"] and not btn_on["domHidden"], json.dumps({k: m_on[k] for k in ("open", "domVisible", "handDamage")}))
        check("menu: hand damage defaults ON", m_on["handDamage"] is True and btn_on["text"] == "ON" and btn_on["pressed"] == "true" and not btn_on["off"], json.dumps(btn_on))
        pg.screenshot(path=os.path.join(SHOTS, "settings_on.png"))

        pg.click("#toggle-hand-damage")
        pg.wait_for_timeout(100)
        btn_off = js("(() => { const b = document.getElementById('toggle-hand-damage'); return { text: b.textContent, pressed: b.getAttribute('aria-pressed'), off: b.classList.contains('off') }; })()")
        m_off = js("window.__game.menu()")
        check("menu: toggle turns hand damage OFF", m_off["handDamage"] is False and btn_off["text"] == "OFF" and btn_off["pressed"] == "false" and btn_off["off"], json.dumps(btn_off))
        pg.screenshot(path=os.path.join(SHOTS, "settings_off.png"))
        pg.click("#btn-settings-close")
        pg.wait_for_timeout(100)
        m_closed = js("window.__game.menu()")
        check("menu: CLOSE button closes the menu", not m_closed["open"] and not m_closed["domVisible"])

        js("window.__game.setHandDamage(true);")
        pg.keyboard.press("m")
        pg.wait_for_timeout(80)
        k_open = js("window.__game.menu().open")
        pg.keyboard.press("Escape")
        pg.wait_for_timeout(80)
        k_closed = js("window.__game.menu().open")
        check("menu: keyboard M opens and Escape closes", k_open is True and k_closed is False, f"M={k_open}, Esc={k_closed}")

        mb = js("(() => { const g = window.__game; const i = g.menu().xrMenuButtonIndex; const a = g.menuButton(); const o1 = g.menu().open; g.menuButton(); return { i, o1, o2: g.menu().open, built: g.menu().vrPanelBuilt, rects: Object.keys(g.menu().rects) }; })()")
        check("menu: Quest Touch Plus Menu button index 7 wired to the menu toggle", mb["i"] == 7 and mb["o1"] is True and mb["o2"] is False and mb["built"] and set(mb["rects"]) == {"handDamage", "close"}, json.dumps(mb))
        check("menu: VR world panel is built with hand-damage and close hit regions", mb["built"] and set(mb["rects"]) == {"handDamage", "close"})

        # ---------------------------------------------------------- B. hand damage toggle + strength rule
        js("window.__game.setHandDamage(false);")
        off_res = js("""(() => {
            const g = window.__game, a = g.actor;
            g.reset(); g.advance(0.25);
            const before = g.hands().trauma;
            const rec = g.punchRay([0, 1.30, 1.2], [0, 0, -1], { reach: 2, speed: 7.5, handSide: 'R' });
            g.advance(0.4);
            const after = g.hands().trauma;
            return { before, after, rec: rec && { type: rec.type, dmg: rec.damage, imp: rec.impulseNs } };
        })()""")
        check("hand damage OFF: punch still hits the NPC", bool(off_res["rec"]) and off_res["rec"]["type"] == "punch" and off_res["rec"]["dmg"]["peakForceN"] > 0)
        check("hand damage OFF: no hand trauma impact is queued",
              off_res["after"]["impacts"] == off_res["before"]["impacts"] and off_res["after"]["skipped"] == off_res["before"]["skipped"] + 1,
              f"impacts {off_res['before']['impacts']} -> {off_res['after']['impacts']}, skipped {off_res['after']['skipped']}")
        check("hand damage OFF: hand trauma mask stays unchanged",
              abs(off_res["after"]["R"]["swellMM"] - off_res["before"]["R"]["swellMM"]) < 1e-6 and
              all(abs(off_res["after"]["R"]["mask"][k] - off_res["before"]["R"]["mask"][k]) < 1e-6 for k in ("r", "g", "b", "a")),
              f"mask {off_res['before']['R']['mask']} -> {off_res['after']['R']['mask']}")

        js("window.__game.setHandDamage(true);")
        on_res = js("""(() => {
            const g = window.__game, a = g.actor;
            g.reset(); g.advance(0.25);
            const before = g.hands().trauma;
            const rec = g.punchRay([0, 1.30, 1.2], [0, 0, -1], { reach: 2, speed: 7.5, handSide: 'R' });
            g.advance(0.4);
            const after = g.hands().trauma;
            return { before, after, peak: rec && rec.damage && rec.damage.peakForceN };
        })()""")
        check("hand damage ON: punch queues hand trauma telemetry",
              on_res["after"]["impacts"] == on_res["before"]["impacts"] + 1 and on_res["after"]["steps"] > on_res["before"]["steps"],
              f"impacts {on_res['before']['impacts']} -> {on_res['after']['impacts']}, steps {on_res['before']['steps']} -> {on_res['after']['steps']}")
        check("hand damage ON: knuckle trauma mask is painted",
              any(on_res["after"]["R"]["mask"][k] > on_res["before"]["R"]["mask"][k] + 1e-6 for k in ("r", "g", "b")),
              f"R mask {on_res['before']['R']['mask']} -> {on_res['after']['R']['mask']}")

        pow_res = js("""(() => {
            const g = window.__game;
            g.setStrength(1); g.setHandDamage(true); g.reset(); g.advance(0.2);
            const base = g.punchRay([0, 1.30, 1.2], [0, 0, -1], { reach: 2, speed: 9.2, handSide: 'R' });
            g.advance(0.35);
            const baseHand = g.hands().trauma.R;
            g.reset(); g.advance(0.2); g.setStrength(3.2);
            const strong = g.punchRay([0, 1.30, 1.2], [0, 0, -1], { reach: 2, speed: 9.2, handSide: 'R' });
            g.advance(0.35);
            const strongHand = g.hands().trauma.R;
            const strongTrauma = g.hands().trauma;
            g.setStrength(1);
            return { basePeak: base && base.damage && base.damage.peakForceN, strongPeak: strong && strong.damage && strong.damage.peakForceN,
                     baseImp: base && base.impulseNs, strongImp: strong && strong.impulseNs,
                     baseHand: { destroyed: baseHand.destroyed, integrity: baseHand.integrity },
                     strongHand: { destroyed: strongHand.destroyed, integrity: strongHand.integrity },
                     strength: strongTrauma.strength, enabled: strongTrauma.enabled };
        })()""")
        check("future strength: default strength 1.0 keeps hands intact on a hard punch",
              pow_res["baseHand"]["destroyed"] is False and pow_res["baseHand"]["integrity"] == 1, json.dumps(pow_res["baseHand"]))
        check("future strength: very high strength + hand damage ON + hard bare-knuckle punch destroys the hand",
              pow_res["strongHand"]["destroyed"] is True and pow_res["strongHand"]["integrity"] == 0, json.dumps(pow_res["strongHand"]))
        check("future strength: the same hard punch also hits the NPC face / body harder",
              pow_res["strongPeak"] > pow_res["basePeak"] and pow_res["strongImp"] > pow_res["baseImp"],
              f"peak {pow_res['basePeak']} -> {pow_res['strongPeak']} N, impulse {pow_res['baseImp']} -> {pow_res['strongImp']} N*s")

        off_strong = js("""(() => {
            const g = window.__game;
            g.setStrength(3.2); g.setHandDamage(false); g.reset(); g.advance(0.2);
            const before = g.hands().trauma;
            const rec = g.punchRay([0, 1.30, 1.2], [0, 0, -1], { reach: 2, speed: 9.2, handSide: 'R' });
            g.advance(0.35);
            const after = g.hands().trauma;
            g.setStrength(1); g.setHandDamage(true);
            return { before, after, peak: rec && rec.damage && rec.damage.peakForceN };
        })()""")
        check("hand damage OFF blocks the strength hand-destruction rule",
              off_strong["after"]["R"]["destroyed"] is False and off_strong["after"]["impacts"] == off_strong["before"]["impacts"] and
              off_strong["after"]["skipped"] == off_strong["before"]["skipped"] + 1,
              f"destroyed={off_strong['after']['R']['destroyed']}, impacts {off_strong['before']['impacts']} -> {off_strong['after']['impacts']}")
        check("hand damage OFF: high-strength punch still hits the NPC hard", off_strong["peak"] and off_strong["peak"] > pow_res["basePeak"], f"{off_strong['peak']} N")

        # ---------------------------------------------------------- C. teeth
        js("""window.__findMouth = () => {
            const g = window.__game, a = g.actor, T = g.THREE, rc = new T.Raycaster();
            for (let y = 1.552; y >= 1.505; y -= 0.002) for (let x = -0.015; x <= 0.015; x += 0.003) {
                rc.set(new T.Vector3(x, y, 1.2), new T.Vector3(0, 0, -1));
                const h = rc.intersectObject(a.mesh, false)[0]; if (!h) continue;
                const s = a.surfaceAtHit(h); if (!s) continue;
                const f = a.skinFx.hitFrame(h, 'head', null);
                if (/tooth|incisor|canine|molar|orbicularis oris/i.test((s.name || '') + ' ' + (s.category || '')))
                    return { x: +x.toFixed(3), y: +y.toFixed(3), label: s.name, cat: s.category, rest: f.restLocal.toArray().map((v) => +v.toFixed(4)) };
            }
            return null;
        };""")
        mouth = js("(() => { const g = window.__game; g.reset(); g.advance(0.25); return window.__findMouth(); })()")
        check("teeth: mouth scan finds a tooth / lip target", bool(mouth) and -0.046 <= mouth["rest"][0] <= 0.046 and 1.487 <= mouth["rest"][1] <= 1.562 and mouth["rest"][2] < -0.025, json.dumps(mouth))

        init = js("""(() => { const g = window.__game; g.reset(); g.advance(0.2); const t = g.teeth(), s = g.snapshot(); return { t, b: s.actor.teeth, snap: s.teeth && { total: s.teeth.total, present: s.teeth.present } }; })()""")
        check("teeth: 28 intact teeth at start (14 upper, 14 lower)", init["t"]["total"] == 28 and init["t"]["present"] == 28 and init["t"]["counts"]["intact"] == 28, json.dumps(init["t"]["counts"]))
        check("teeth: body model and snapshot report 28 teeth", init["b"] == 28 and init["snap"]["total"] == 28 and init["snap"]["present"] == 28)
        jaws = js("(() => { const ts = window.__game.actor.teeth.teeth; return { up: ts.filter(t => t.jaw === 'upper').length, low: ts.filter(t => t.jaw === 'lower').length, left: ts.filter(t => t.side === 'left').length, right: ts.filter(t => t.side === 'right').length }; })()")
        check("teeth: anatomy map = 14 upper + 14 lower, 14 left + 14 right", jaws == {"up": 14, "low": 14, "left": 14, "right": 14}, json.dumps(jaws))

        # hammer to mouth (normal trigger speed 6.8)
        hres = js("""(() => {
            const g = window.__game; g.reset(); g.advance(0.25);
            const m = window.__findMouth();
            const r = g.hammerRay([m.x, m.y, 1.2], [0, 0, -1], { reach: 2, speed: 6.8, handSide: 'L' });
            g.advance(0.25);
            const t = g.teeth(), s = g.snapshot();
            const vis = g.actor.teeth.teeth.filter((x) => x.vis && x.vis.group.visible).map((x) => x.state);
            return { m, r: r && { type: r.type, teeth: r.teeth, surface: r.surfaceLabel, dmg: r.damage }, t, vis,
                     bodyTeeth: s.actor.teeth, gore: g.bloodStats().gore, hud: document.getElementById('hud').innerText,
                     readout: document.getElementById('hud').innerText };
        })()""")
        r = hres["r"]
        check("teeth/hammer: hammer hit to the mouth reaches the teeth system", r and r["teeth"] and r["teeth"]["mouth"] is True and r["teeth"]["changed"] and len(r["teeth"]["changed"]) >= 1, r and r["surface"])
        check("teeth/hammer (6.8 m/s): at least one tooth is knocked out / broken / shattered",
              hres["t"]["missing"] + hres["t"]["broken"] + hres["t"]["shattered"] >= 1 and hres["t"]["present"] < 28,
              json.dumps(hres["t"]["counts"]))
        check("teeth/hammer: readout names the damaged teeth and states", "TEETH" in hres["hud"] and r["teeth"]["text"].split(";")[0].split(":")[0].strip() in hres["hud"], r["teeth"]["text"])
        check("teeth/hammer: body teeth count and snapshot follow the tooth state", hres["bodyTeeth"] == hres["t"]["present"] and len(hres["vis"]) > 0, f"B.teeth={hres['bodyTeeth']}, visible overlays={len(hres['vis'])}")
        check("teeth/hammer: knocked-out / broken fragments are thrown through gore", hres["gore"]["blood"]["teethOut"] > 0, f"teethOut={hres['gore']['blood']['teethOut']}")

        js("(() => { const g = window.__game; g.orbit.target.set(0, 1.52, 0); g.orbit.radius = 0.55; g.orbit.yaw = 0.08; g.orbit.pitch = 0.0; g.applyCamera(); })()")
        pg.wait_for_timeout(200)
        pg.screenshot(path=os.path.join(SHOTS, "teeth_hammer.png"))
        js("(() => { const g = window.__game; g.orbit.target.set(0, 0.98, 0); g.orbit.radius = 2.50; g.orbit.yaw = 0.10; g.orbit.pitch = 0.10; g.applyCamera(); })()")

        hshat = js("""(() => {
            const g = window.__game; g.reset(); g.advance(0.25);
            const m = window.__findMouth();
            const r = g.hammerRay([m.x, m.y, 1.2], [0, 0, -1], { reach: 2, speed: 9.2, handSide: 'L' });
            g.advance(0.2);
            return { teeth: r && r.teeth, t: g.teeth() };
        })()""")
        check("teeth/hammer (9.2 m/s): a very hard hammer hit shatters teeth",
              hshat["t"]["shattered"] >= 1 and hshat["teeth"]["newlyShattered"] >= 1,
              json.dumps(hshat["t"]["counts"]))

        hoff = js("""(() => {
            const g = window.__game; g.reset(); g.advance(0.25);
            const r = g.hammerRay([0, 1.30, 1.2], [0, 0, -1], { reach: 2, speed: 7.5, handSide: 'L' });
            return { teeth: r && r.teeth, t: g.teeth() };
        })()""")
        check("teeth/hammer: hit outside the mouth (chest) does not change teeth",
              hoff["teeth"] and hoff["teeth"]["mouth"] is False and hoff["t"]["intact"] == 28 and hoff["t"]["present"] == 28, json.dumps(hoff["t"]["counts"]))

        hlight = js("""(() => {
            const g = window.__game; g.reset(); g.advance(0.25);
            const m = window.__findMouth();
            const r = g.hammerRay([m.x, m.y, 1.2], [0, 0, -1], { reach: 2, speed: 1.0, handSide: 'L' });
            return { teeth: r && r.teeth, t: g.teeth() };
        })()""")
        check("teeth/hammer: a soft 1.0 m/s bump to the mouth does not damage teeth",
              hlight["teeth"]["mouth"] is True and hlight["teeth"]["changed"] == [] and hlight["t"]["intact"] == 28, hlight["teeth"].get("note"))

        pweak = js("""(() => {
            const g = window.__game; g.reset(); g.advance(0.25);
            const m = window.__findMouth();
            const r = g.punchRay([m.x, m.y, 1.2], [0, 0, -1], { reach: 2, speed: 5.0, handSide: 'R' });
            return { teeth: r && r.teeth, t: g.teeth() };
        })()""")
        check("teeth/punch: a soft punch does not damage teeth",
              pweak["teeth"]["mouth"] is True and pweak["teeth"]["changed"] == [] and pweak["t"]["intact"] == 28, pweak["teeth"].get("note"))

        phard = js("""(() => {
            const g = window.__game; g.reset(); g.advance(0.25);
            const m = window.__findMouth();
            const r = g.punchRay([m.x, m.y, 1.2], [0, 0, -1], { reach: 2, speed: 9.2, handSide: 'R' });
            g.advance(0.2);
            return { m, teeth: r && r.teeth, t: g.teeth(), dmg: r && r.damage && r.damage.peakForceN };
        })()""")
        check("teeth/punch: a hard punch to the mouth breaks teeth",
              phard["teeth"] and phard["teeth"]["mouth"] is True and phard["teeth"]["changed"] and
              (phard["t"]["broken"] + phard["t"]["missing"] + phard["t"]["shattered"]) >= 1
              and any(e["to"] in ("broken", "missing", "shattered") for e in phard["teeth"]["changed"]),
              phard["teeth"] and phard["teeth"]["text"])

        pchest = js("""(() => {
            const g = window.__game; g.reset(); g.advance(0.25);
            const r = g.punchRay([0, 1.30, 1.2], [0, 0, -1], { reach: 2, speed: 9.2, handSide: 'R' });
            return { teeth: r && r.teeth, t: g.teeth() };
        })()""")
        check("teeth/punch: hard punch outside the mouth does not damage teeth",
              pchest["teeth"] and pchest["teeth"]["mouth"] is False and pchest["t"]["intact"] == 28, json.dumps(pchest["t"]["counts"]))

        rep = js("""(() => {
            const g = window.__game; g.reset(); g.advance(0.25);
            const m = window.__findMouth();
            const seq = [];
            for (let i = 0; i < 4; i++) {
                const res = g.actor.teeth.impact('fist', { restLocal: m.rest, speed: 9.2, dir: { x: 0, y: 0, z: -1 }, point: { x: m.x, y: m.y, z: 0.3 }, strength: 1 });
                seq.push({ changed: res.changed.map((e) => e.to), text: res.text, counts: g.teeth().counts, zones: g.teeth().zones });
            }
            const t = g.teeth();
            return { seq, t, overlayVisible: g.actor.teeth.teeth.filter((x) => x.vis && x.vis.group.visible).length };
        })()""")
        check("teeth/punch repeated: repeated hard punches to the same teeth area escalate break -> knock-out -> shatter",
              any("broken" in s["changed"] for s in rep["seq"]) and any("missing" in s["changed"] for s in rep["seq"]) and
              rep["t"]["shattered"] >= 1 and rep["seq"][-1]["zones"][0]["hits"] == 4,
              json.dumps(rep["seq"][-1]["counts"]))
        check("teeth/punch repeated: damage spreads to neighbouring teeth in the same area",
              rep["t"]["present"] <= 27 and len(rep["t"]["events"]) >= 3, f"present={rep['t']['present']}, events={len(rep['t']['events'])}, sha={rep['t']['shattered']}")
        check("teeth/punch repeated: every damaged tooth shows a mouth overlay", rep["overlayVisible"] >= 2, f"overlays={rep['overlayVisible']}")

        repmod = js("""(() => {
            const g = window.__game; g.reset(); g.advance(0.25);
            const m = window.__findMouth();
            for (let i = 0; i < 10; i++) g.actor.teeth.impact('fist', { restLocal: m.rest, speed: 7.0, dir: { x: 0, y: 0, z: -1 }, point: { x: m.x, y: m.y, z: 0.3 }, strength: 1 });
            return { t: g.teeth(), zones: g.teeth().zones };
        })()""")
        check("teeth/punch repeated: many moderate punches to the same teeth area eventually knock out / shatter teeth",
              repmod["t"]["missing"] + repmod["t"]["shattered"] >= 1 and repmod["t"]["present"] < 28,
              json.dumps(repmod["t"]["counts"]))

        reset_res = js("""(() => { const g = window.__game; g.reset(); g.advance(0.1); const t = g.teeth(), s = g.snapshot();
            return { t, b: s.actor.teeth, vis: g.actor.teeth.teeth.filter((x) => x.vis && x.vis.group.visible).length }; })()""")
        check("teeth: reset restores all 28 teeth and hides overlays",
              reset_res["t"]["intact"] == 28 and reset_res["t"]["present"] == 28 and reset_res["b"] == 28 and reset_res["vis"] == 0,
              json.dumps(reset_res["t"]["counts"]))

        offteeth = js("""(() => {
            const g = window.__game; g.setHandDamage(false); g.reset(); g.advance(0.25);
            const m = window.__findMouth();
            const r = g.hammerRay([m.x, m.y, 1.2], [0, 0, -1], { reach: 2, speed: 6.8, handSide: 'L' });
            const t = g.teeth(); g.setHandDamage(true); g.reset();
            return { changed: r && r.teeth && r.teeth.changed.length, t };
        })()""")
        check("teeth: hand damage OFF still allows hammer tooth damage (the toggle only protects your hands)",
              offteeth["changed"] >= 1 and offteeth["t"]["present"] < 28, json.dumps(offteeth["t"]["counts"]))

        err_txt = "; ".join(errors + console_errors + failed_requests)
        check("no page errors, console errors or failed requests", not err_txt, err_txt[:300])

        browser.close()

    ok = sum(1 for _, p, _ in RESULTS if p)
    print(f"\n{ok}/{len(RESULTS)} checks passed")
    return 0 if ok == len(RESULTS) else 1


if __name__ == "__main__":
    sys.exit(run())
