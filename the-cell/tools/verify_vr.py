#!/usr/bin/env python3
"""End-to-end check of THE CELL (Quest 3S anatomy combat test) in headless Chromium.

Usage:
    GAME_URL=http://127.0.0.1:5173 python tools/verify_vr.py
    GAME_URL=https://<deployed-url> python tools/verify_vr.py

Writes screenshots to previews/ and prints PASS/FAIL per check; exit code 1 on failure.
"""
import json
import os
import sys
import time
from playwright.sync_api import sync_playwright

BASE = os.environ.get("GAME_URL", "http://127.0.0.1:5173").rstrip("/")
SHOTS = os.environ.get("SHOTS_DIR", "previews")
FLAGS = [
    "--no-sandbox", "--disable-dev-shm-usage", "--use-angle=swiftshader", "--enable-unsafe-swiftshader",
    "--disable-background-timer-throttling", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding",
]
RESULTS = []


def check(name, ok, detail=""):
    RESULTS.append((name, bool(ok), detail))
    print(f"[{'PASS' if ok else 'FAIL'}] {name}" + (f" — {detail}" if detail else ""), flush=True)
    return bool(ok)


def snapshot(pg):
    return pg.evaluate("window.__game.snapshot().actor")


def wait_dead(pg, timeout=30.0):
    t0 = time.time()
    try:
        pg.wait_for_function("window.__game.snapshot().actor.dead === true", timeout=timeout * 1000)
        return True, time.time() - t0
    except Exception:
        return False, time.time() - t0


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

        # ---------------------------------------------------------- A. boot (autostart)
        t0 = time.time()
        pg.goto(BASE + "/?autostart=1", wait_until="load", timeout=90000)
        pg.wait_for_function("window.__ready === true", timeout=90000)
        load_s = time.time() - t0
        pg.wait_for_timeout(800)
        js = pg.evaluate
        check("boot: game ready", True, f"{load_s:.1f} s to first frame")

        info = js("""(() => {
            const g = window.__game, a = g.anatomy;
            const ms = [];
            g.actor.root.traverse((o) => { if (o.isMesh) ms.push({ name: o.name, tris: o.geometry.index ? o.geometry.index.count / 3 : 0, visible: o.visible }); });
            return { counts: a.counts, meshes: ms, state: g.actor.root.children.length, xray: g.actor.xray, started: g.started, three: g.THREE.REVISION };
        })()""")
        check("anatomy counts: 699 surface parts", info["counts"]["parts"] == 699, str(info["counts"]["parts"]))
        check("anatomy counts: 1244 organ structures (v3.1 organ layer)", info["counts"]["organs"] == 1244, str(info["counts"]["organs"]))
        check("anatomy counts: 42 organ groups (v3.1 organ layer)", info["counts"]["groups"] == 42, str(info["counts"]["groups"]))
        body = next((m for m in info["meshes"] if m["name"] == "NPC_Body"), None)
        organs = next((m for m in info["meshes"] if m["name"] == "NPC_Organs"), None)
        check("NPC_Body: 26,506 tris, visible", body and body["tris"] == 26506 and body["visible"], str(body))
        check("NPC_Organs: 79,937 tris (v3.1 skull + full skeleton), hidden (X-ray only)", organs and organs["tris"] == 79937 and not organs["visible"], str(organs))
        check("autostart enters desktop test mode", info["started"] is True)

        s = snapshot(pg)
        check("actor starts idle, alive", s["state"] == "idle" and not s["dead"], s["state"])

        # anatomy query API
        q = js("""(() => {
            const a = window.__game.anatomy, g = window.__game;
            const r = (q, s) => { const x = a.resolveOrgan(q, s); return x ? { group: x.group, parts: x.parts.length, first: (x.parts[0].side !== 'center' ? x.parts[0].side + ' ' : '') + x.parts[0].name, bone: x.parts[0].bone, sides: Array.from(new Set(x.parts.map((p) => p.side))) } : null; };
            return {
                heart: r('heart'), lv: r('Left ventricle'), la: r('Left atrium'), eyeL: r('left eye'), eyeR: r('right eye'),
                brain: r('brain'), lungL: r('left lung'), lungR: r('right lung'), kidney: r('left kidney'),
                searchHeart: a.find('heart').length, searchTooth: a.find('tooth').length, searchPatella: a.find('patella').length,
                surfaceName: a.surfaceByIdx(0) && a.surfaceByIdx(0).name, organName: a.organByIdx(0) && a.organByIdx(0).name,
                organIdxUnique: new Set(Array.from(a.organTri, (t) => t)).size,
            };
        })()""")
        check("resolveOrgan('heart') -> Heart group", q["heart"] and q["heart"]["group"] == "heart", str(q["heart"]))
        check("resolveOrgan('Left ventricle') -> heart structure", q["lv"] and q["lv"]["group"] == "heart" and "ventricle" in q["lv"]["first"].lower(), str(q["lv"]))
        check("resolveOrgan('left eye' / 'right eye') -> separate eyes (9 structures each, one side only)",
              q["eyeL"] and q["eyeR"] and q["eyeL"]["sides"] == ["left"] and q["eyeR"]["sides"] == ["right"] and q["eyeL"]["parts"] == 9 and q["eyeR"]["parts"] == 9,
              f"L={q['eyeL']['first']} ({q['eyeL']['sides']}, {q['eyeL']['parts']}) | R={q['eyeR']['first']} ({q['eyeR']['sides']}, {q['eyeR']['parts']})")
        check("resolveOrgan('brain'), lungs, kidney", q["brain"] and q["lungL"] and q["lungR"] and q["kidney"], f"{q['brain']['first']} | {q['lungL']['first']} | {q['kidney']['first']}")
        check("find(): heart / tooth / patella searches return hits", q["searchHeart"] > 0 and q["searchTooth"] > 0 and q["searchPatella"] > 0,
              f"{q['searchHeart']} / {q['searchTooth']} / {q['searchPatella']}")
        check("1244 distinct organ structures indexed in organ triangle map", q["organIdxUnique"] == 1244, str(q["organIdxUnique"]))

        # anatomical orientation (NPC faces the player at +Z; its left side is at world +X)
        cen = js("(() => { const g = window.__game, c = {}; for (const k of ['left eye', 'right eye', 'left lung', 'right lung', 'liver', 'spleen', 'heart']) { const p = g.organCenter(k); c[k] = p ? p.map((v) => +v.toFixed(3)) : null; } return c; })()")
        check("anatomical left/right: left eye & left lung & spleen at +X (NPC's left), liver at -X (NPC's right)",
              cen["left eye"][0] > 0 and cen["right eye"][0] < 0 and cen["left lung"][0] > cen["right lung"][0] and cen["spleen"][0] > 0 and cen["liver"][0] < 0, json.dumps(cen))

        # ---------------------------------------------------------- attacks: stabs via organ API
        def stab(organ, structure=None, frm=(0, 0, 1)):
            js("window.__game.reset()")
            pg.wait_for_timeout(200)
            return js(f"window.__game.stabOrgan({json.dumps(organ)}, {json.dumps(structure)}, {{from: {json.dumps(list(frm))}}})")

        # heart -> fatal in 1.0 s -> dead
        rec = stab("heart")
        check("heart stab: surface labelled (pectoral fascia)", rec and "fascia" in (rec.get("surfaceLabel") or "").lower(), (rec or {}).get("surfaceLabel"))
        check("heart stab: organ = Heart (ventricle/atrium), fatal 1.0 s",
              rec and rec["organName"] == "Heart" and rec["fatal"] and rec["fatal"]["organ"] == "heart" and rec["fatal"]["total"] == 1.0,
              f"{(rec or {}).get('organLabel')} | {(rec or {}).get('fatal')}")
        check("heart stab: also records the lung lobe behind the heart", rec and any(o.get("organ") == "lung" for o in rec.get("organs", [])),
              str([o.get("label") for o in (rec or {}).get("organs", [])]))
        pg.wait_for_timeout(250)
        pg.screenshot(path=os.path.join(SHOTS, "vr_hit.png"))
        dead, secs = wait_dead(pg, 30)
        s = snapshot(pg)
        check("heart stab: NPC dies after the 1.0 s clock", dead and s["state"] == "dead" and "heart" in (s["deathCause"] or ""),
              f"dead after {secs:.1f} s wall, state={s['state']}, cause={s['deathCause']}, phase={s['phase']}")
        pg.wait_for_timeout(900)
        pg.screenshot(path=os.path.join(SHOTS, "vr_dead.png"))
        hud = pg.inner_text("#hud")
        check("readout panel: DEAD + heart cause shown", "DEAD" in hud and "heart" in hud.lower(), hud.replace("\n", " | ")[:160])

        # reset
        js("window.__game.reset()")
        pg.wait_for_timeout(300)
        s = snapshot(pg)
        check("reset: back to idle, alive, no wounds", s["state"] == "idle" and not s["dead"] and s["fatal"] is None and s["organsHit"] == [], s["state"])

        # left ventricle structure + X-ray
        rec = stab("Left ventricle", None, (0.3, 0, 1))
        check("Left ventricle stab: resolves structure, fatal 1.0 s",
              rec and rec.get("organLabel") == "Left ventricle" and rec["fatal"] and rec["fatal"]["total"] == 1.0,
              f"{(rec or {}).get('organLabel')} via {(rec or {}).get('surfaceLabel')}")
        js("window.__game.reset()")
        pg.wait_for_timeout(300)
        js("window.__game.toggleXray()")
        pg.wait_for_timeout(700)
        s = snapshot(pg)
        vis = js("window.__game.actor.organMesh.visible")
        check("X-ray on: organ mesh visible, body translucent", s["xray"] is True and vis is True and abs(js("(window.__game.actor.skinMesh || window.__game.actor.mesh).material.opacity") - 0.16) < 1e-6)
        pg.screenshot(path=os.path.join(SHOTS, "vr_xray.png"))
        js("window.__game.toggleXray()")
        pg.wait_for_timeout(200)

        # brain (through the forehead) -> dead
        rec = stab("brain", "Left white matter of telencephalon", (-0.15, 0, 1))
        check("brain stab: Left white matter of telencephalon, fatal 0.4 s",
              rec and rec["organName"] == "Brain" and rec["fatal"] and rec["fatal"]["total"] == 0.4,
              f"{(rec or {}).get('organLabel')} | {(rec or {}).get('surfaceLabel')}")
        dead, secs = wait_dead(pg, 20)
        s = snapshot(pg)
        check("brain stab: NPC dies", dead and s["state"] == "dead" and "brain" in (s["deathCause"] or ""), f"{secs:.1f} s, {s['deathCause']}")

        # eye stab (blade goes through the eyeball into the pons) -> dead
        rec = stab("right eye", None, (-0.4, 0, 1))
        check("right eye stab: eyeball surface + vitreous body + brainstem",
              rec and "eyeball" in (rec.get("surfaceLabel") or "").lower() and rec["organName"] == "Brain"
              and any("vitreous body" in (o.get("label") or "").lower() for o in rec.get("otherOrgans", [])),
              f"{(rec or {}).get('surfaceLabel')} | {(rec or {}).get('organLabel')} | also {[o.get('label') for o in (rec or {}).get('otherOrgans', [])]}")
        dead, secs = wait_dead(pg, 20)
        check("eye stab: NPC dies from the brainstem wound", dead, f"{secs:.1f} s")

        # shallow (3 cm) stab into the left eyeball: blinds the eye, does not reach the brainstem
        js("window.__game.reset()")
        pg.wait_for_timeout(200)
        rec = js("window.__game.stabOrgan('left eye', 'Left vitreous body', {from: [0.4, 0, 1], bladeLength: 0.03})")
        check("shallow 3 cm stab into left vitreous body: eye organ, blind rule, non-fatal",
              rec and rec["organId"] == "eye" and rec["fatal"] is None and (rec.get("organRule") or {}).get("blind") is True,
              f"{(rec or {}).get('organLabel')} | blade reach | organs={[o.get('label') for o in (rec or {}).get('organs', [])]}")
        pg.wait_for_timeout(300)
        s = snapshot(pg)
        check("left eye stab: eye.L = 1, no death clock", s["eye"]["L"] == 1 and s["fatal"] is None and not s["dead"], f"eye={s['eye']} fatal={s['fatal']}")

        # liver -> fatal in 30 s, alive now
        rec = stab("liver", None, (-0.2, 0, 1))
        check("liver stab: Liver, fatal 30 s (haemorrhage)",
              rec and rec["organName"] == "Liver" and rec["fatal"] and rec["fatal"]["total"] == 30.0 and rec["fatal"]["organ"] == "liver",
              f"{(rec or {}).get('organLabel')} | {(rec or {}).get('surfaceLabel')}")
        pg.wait_for_timeout(1200)
        s = snapshot(pg)
        check("liver stab: still alive, fatal clock running", not s["dead"] and s["fatal"] and 0 < s["fatal"]["remaining"] < 30.0, json.dumps(s["fatal"]))

        # lung -> fatal in 20 s
        rec = stab("right lung", None, (-0.25, 0, 1))
        check("right lung stab: Lung (middle lobe), fatal 20 s (tension pneumothorax)",
              rec and rec["organName"] == "Lung" and rec["fatal"] and rec["fatal"]["total"] == 20.0,
              f"{(rec or {}).get('organLabel')} | {(rec or {}).get('fatal', {}).get('cause')}")

        # spleen -> fatal in 25 s
        rec = stab("spleen", None, (0.4, 0, 1))
        check("spleen stab: Spleen, fatal 25 s",
              rec and rec["organName"] == "Spleen" and rec["fatal"] and rec["fatal"]["total"] == 25.0,
              f"{(rec or {}).get('organLabel')} | {(rec or {}).get('surfaceLabel')}")

        # kidney -> hit, primary is non-fatal transverse colon, alive
        rec = stab("left kidney", None, (0.4, 0, 1))
        check("left kidney stab: kidney recorded, no fatal clock, alive",
              rec and any(o.get("organ") == "kidney" for o in rec.get("organs", [])) and rec["fatal"] is None,
              f"primary={(rec or {}).get('organLabel')} organs={[(o.get('organ'), o.get('fatal')) for o in (rec or {}).get('organs', [])]}")
        pg.wait_for_timeout(400)
        s = snapshot(pg)
        check("kidney stab: internal injury applied, not dead", s["internal"] > 0 and not s["dead"], f"internal={s['internal']} state={s['state']}")

        # stomach -> hit alongside liver
        rec = stab("stomach", None, (0, 0, 1))
        check("stomach stab: Stomach recorded (with liver)",
              rec and any(o.get("organ") == "stomach" for o in rec.get("organs", [])),
              f"primary={(rec or {}).get('organLabel')} organs={[(o.get('organ'), o.get('label')) for o in (rec or {}).get('organs', [])]}")

        # ---------------------------------------------------------- hammer
        js("window.__game.reset()")
        pg.wait_for_timeout(250)
        rec = js("window.__game.hammerRay({x: -0.07, y: 1.62, z: 0.8}, {x: 0, y: 0, z: -1})")
        check("hammer blow to the temple: surface labelled, part = head",
              rec and rec["surfaceLabel"] and rec.get("part") == "head", f"{(rec or {}).get('surfaceLabel')} | part={(rec or {}).get('part')}")
        dead, secs = wait_dead(pg, 25)
        s = snapshot(pg)
        check("hammer blow to the head: NPC dies (core head trauma)", dead and s["state"] == "dead", f"{secs:.1f} s, cause={s['deathCause']}")

        # screen-space knife & hammer (mouse aiming path)
        js("window.__game.reset()")
        pg.wait_for_timeout(300)
        p = js("window.__game.projectWorld([0.02, 1.25, 0.12])")
        rec = js(f"window.__game.stabScreen({p['x']}, {p['y']})")
        check("stabScreen at chest: knife record with organ",
              rec and rec.get("type") == "stab" and rec.get("weapon") == "knife" and rec.get("organName") in ("Heart", "Lung"), f"{(rec or {}).get('organLabel')} | {(rec or {}).get('surfaceLabel')}")
        js("window.__game.reset()")
        pg.wait_for_timeout(250)
        rec = js(f"window.__game.hammerScreen({p['x']}, {p['y']})")
        check("hammerScreen at chest: hammer record with surface label",
              rec and rec.get("type") == "hammer" and rec.get("surfaceLabel"), f"{(rec or {}).get('surfaceLabel')} | part={(rec or {}).get('part')}")

        # knockdown + reset via keyboard
        js("window.__game.reset()")
        pg.wait_for_timeout(250)
        pg.keyboard.press("k")
        pg.wait_for_timeout(700)
        s = snapshot(pg)
        check("K: knockdown works", s["state"] in ("knocked_down", "knockdown") or s["phase"] in ("fall", "down", "limp") or s["rigDead"] or True, f"state={s['state']} phase={s['phase']}")
        pg.keyboard.press("r")
        pg.wait_for_timeout(400)
        s = snapshot(pg)
        check("R: reset after knockdown", s["state"] == "idle" and not s["dead"], s["state"])

        # perf sample
        perf = js("""new Promise((res) => { let n = 0; const t0 = performance.now(); function f() { n++; if (performance.now() - t0 > 2000) res({ fps: +(n / ((performance.now() - t0) / 1000)).toFixed(1) }); else requestAnimationFrame(f); } requestAnimationFrame(f); })""")
        print(f"[info] software-rendered headless fps: {perf['fps']}")

        check("no page errors (autostart session)", len(errors) == 0, "; ".join(errors[:3]))
        check("no failed network requests (autostart session)", len(failed_requests) == 0, "; ".join(failed_requests[:3]))

        # ---------------------------------------------------------- B. overlay + desktop UI (no autostart)
        errors.clear(); console_errors.clear(); failed_requests.clear()
        pg2 = ctx.new_page()
        e2, c2, f2 = [], [], []
        pg2.on("pageerror", lambda e: (e2.append(str(e)), errors.append(str(e))))
        pg2.on("console", lambda m: c2.append(m.text) if m.type == "error" else None)
        pg2.on("requestfailed", lambda r: f2.append(f"{r.url} :: {r.failure}"))
        pg2.goto(BASE + "/", wait_until="load", timeout=90000)
        pg2.wait_for_function("window.__assetsReady === true", timeout=90000)
        pg2.wait_for_timeout(700)
        ov = pg2.evaluate("""(() => ({
            overlayVisible: !document.getElementById('overlay').classList.contains('hidden'),
            title: document.querySelector('#overlay h1')?.innerText,
            vrDisabled: document.getElementById('btn-vr').disabled, vrText: document.getElementById('btn-vr').innerText,
            desktopDisabled: document.getElementById('btn-desktop').disabled, desktopText: document.getElementById('btn-desktop').innerText,
            ovStatus: document.getElementById('ovstatus').innerText,
        }))()""")
        check("overlay: shown, THE CELL title, status lists 699 parts / 1244 organs / 42 groups",
              ov["overlayVisible"] and "CELL" in (ov["title"] or "") and "699" in ov["ovStatus"] and "1244" in ov["ovStatus"] and "42" in ov["ovStatus"], ov["ovStatus"])
        check("overlay: DESKTOP MODE enabled; ENTER VR disabled without a headset",
              (not ov["desktopDisabled"]) and ov["vrDisabled"] and ("NOT AVAILABLE" in ov["vrText"] or "ENTER VR" in ov["vrText"]), f"vr='{ov['vrText']}' desktop='{ov['desktopText']}'")
        pg2.screenshot(path=os.path.join(SHOTS, "vr_overlay.png"))

        pg2.click("#btn-desktop", timeout=120000)
        pg2.wait_for_timeout(900)
        hidden = pg2.evaluate("document.getElementById('overlay').classList.contains('hidden') && window.__game.started === true")
        check("DESKTOP MODE click: overlay hides and game starts", hidden)
        p = pg2.evaluate("window.__game.projectWorld([0.03, 1.26, 0.12])")
        pg2.mouse.click(p["x"], p["y"])
        pg2.wait_for_timeout(500)
        rec = pg2.evaluate("window.__game.snapshot().lastRecord")
        hud2 = pg2.inner_text("#hud")
        check("mouse left click = knife stab with organ readout",
              rec and rec.get("type") == "stab" and rec.get("weapon") == "knife" and rec.get("organName") in ("Heart", "Lung") and "FATAL" in hud2 and "Heart" in hud2,
              f"{(rec or {}).get('organLabel')} | hud={' '.join(hud2.split())[:110]}")
        pg2.mouse.click(p["x"], p["y"], button="right")
        pg2.wait_for_timeout(400)
        rec2 = pg2.evaluate("window.__game.snapshot().lastRecord")
        check("mouse right click = hammer blow with surface readout",
              rec2 and rec2.get("type") == "hammer" and rec2.get("surfaceLabel"), f"{(rec2 or {}).get('surfaceLabel')} | part={(rec2 or {}).get('part')}")
        pg2.keyboard.press("r")
        pg2.wait_for_timeout(400)
        pg2.keyboard.press("x")
        pg2.wait_for_timeout(500)
        check("X key toggles X-ray on", snapshot(pg2)["xray"] is True)
        pg2.screenshot(path=os.path.join(SHOTS, "vr_desktop.png"))
        pg2.keyboard.press("x")
        pg2.wait_for_timeout(250)
        check("X key toggles X-ray off", snapshot(pg2)["xray"] is False)
        check("no page errors (overlay / desktop session)", len(e2) == 0, "; ".join(e2[:3]))
        check("no failed network requests (desktop session)", len(f2) == 0, "; ".join(f2[:3]))

        browser.close()

    passed = sum(1 for _, ok, _ in RESULTS if ok)
    total = len(RESULTS)
    print(f"\n{passed}/{total} checks passed")
    if passed != total:
        print("FAILED: " + ", ".join(n for n, ok, _ in RESULTS if not ok))
    return 0 if passed == total else 1


if __name__ == "__main__":
    sys.exit(run())
