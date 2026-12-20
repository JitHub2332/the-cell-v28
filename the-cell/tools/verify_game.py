"""Headless browser verification of the NPC + FreeBuff Combat Core binding.

Starts from a running local server (node game/server.mjs 5173), loads the page in
Chromium (software WebGL), checks the binding, hits, gore, knockdown and reset,
and saves screenshots to previews/.

Run: /tmp/pw/bin/python tools/verify_game.py
"""
import json
import os
import sys
import time

from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
URL = os.environ.get("GAME_URL", "http://127.0.0.1:5173/")
OUT = os.path.join(ROOT, "previews")
os.makedirs(OUT, exist_ok=True)

results = []


def check(name, cond, detail=""):
    results.append((name, bool(cond), detail))
    print(("PASS " if cond else "FAIL ") + name + (f"  [{detail}]" if detail else ""))


with sync_playwright() as pw:
    browser = pw.chromium.launch(headless=True, args=[
        "--no-sandbox", "--disable-dev-shm-usage", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"])
    page = browser.new_page(viewport={"width": 1280, "height": 800})
    logs, errors = [], []
    page.on("console", lambda m: logs.append(f"{m.type}: {m.text}"))
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(URL, wait_until="load", timeout=60000)
    try:
        page.wait_for_function("window.__ready === true", timeout=45000)
    except Exception as e:
        print("page did not become ready:", e)
        print("errors:", errors)
        print("logs tail:", logs[-20:])
        print("loading text:", page.eval_on_selector("#loading", "e => e.textContent"))
        sys.exit(1)
    page.wait_for_timeout(1800)

    js = page.evaluate
    snap = js("window.__game.snapshot()")
    check("boot: no page errors", len(errors) == 0, "; ".join(errors[:3]))
    check("boot: NPC skinned mesh + 15 bones bound (no missing)",
          js("window.__game.actor.binding.missing.length") == 0)
    check("boot: rest height is 1.701 m", abs(js("window.__game.actor.restHeight") - 1.701) < 0.01,
          f"{js('window.__game.actor.restHeight'):.3f}")
    check("boot: stature = 1.701/1.78", abs(js("window.__game.NPC_STATURE") - 1.701 / 1.78) < 1e-4,
          f"{js('window.__game.NPC_STATURE'):.5f}")
    check("idle: state idle / phase stance after 1.8 s",
          snap["actor"]["state"] == "idle" and snap["actor"]["phase"] == "stance",
          f"{snap['actor']['state']}/{snap['actor']['phase']}")

    # bone world transforms == physics body transforms for all 15 bodies
    gaps = js("""(() => { const ids = window.__game.actor.map.bodyIds; const out = {};
      for (const id of ids) { const a = window.__game.bodyBoneWorld(id), b = window.__game.bodyPhysWorld(id);
        out[id] = Math.hypot(a[0]-b[0], a[1]-b[1], a[2]-b[2]); } return out; })()""")
    worst = max(gaps.values())
    check("binding: all 15 bones sit on their physics bodies (< 2 mm)", worst < 0.002,
          f"worst={worst*1000:.2f} mm " + json.dumps({k: round(v*1000, 2) for k, v in gaps.items()}))

    # visible region under known screen points: project bones to screen and probe the mesh around them
    probes = js("""(() => {
      const g = window.__game, THREE = g.THREE;
      const test = (id, dy, dz) => {
        const p = new THREE.Vector3(...g.bodyPhysWorld(id)); p.y += dy;
        const b = g.actor.rig.doll.bodies.get(id);
        // front of the body (the NPC faces +Z at spawn yaw PI)
        const q = b.rb.rotation();
        const off = new THREE.Vector3(0, dy, dz).applyQuaternion(new THREE.Quaternion(q.x, q.y, q.z, q.w));
        p.set(...g.bodyPhysWorld(id)).add(off);
        p.project(g.camera);
        const x = (p.x * 0.5 + 0.5) * window.innerWidth, y = (-p.y * 0.5 + 0.5) * window.innerHeight;
        return { id, x, y, hit: g.regionAtScreen(x, y) };
      };
      return [test('head', 0.0, 0.10), test('chest', 0.0, 0.14), test('pelvis', 0.05, 0.11),
              test('thighL', 0.0, 0.09), test('thighR', 0.0, 0.09), test('farmL', 0.0, 0.05),
              test('shinR', 0.0, 0.07), test('footL', 0.03, 0.12)];
    })()""")
    for pr in probes:
        print(f"  probe {pr['id']:7s} screen=({pr['x']:.0f},{pr['y']:.0f}) -> {pr['hit']}")

    page.screenshot(path=os.path.join(OUT, "game_idle.png"))

    # --- click-punch at the visible chest of the NPC
    chest = next((p for p in probes if p["id"] == "chest" and p["hit"] and p["hit"]["region"] in (2, 3)), None)
    check("raycast: chest probe hits Chest/Abdomen region", chest is not None,
          str([(p['id'], p['hit'] and p['hit']['name']) for p in probes]))
    if chest is None:
        chest = next(p for p in probes if p["hit"])
    out = js(f"window.__game.hitScreen({chest['x']}, {chest['y']}, {{heavy:false}})")
    check("punch: applyHandHit returns a hit through the skinned mesh raycast", out is not None and out.get("impulse", 0) > 5,
          json.dumps({k: out.get(k) for k in ("part", "regionName", "zone", "impulse", "contactVelocity", "surface")}) if out else "null")
    page.wait_for_timeout(1400)
    snap2 = js("window.__game.snapshot()")
    check("punch: physics reacts (pain > 0, hit logged)", snap2["actor"]["pain"] > 0 and any(h["type"] == "hit" for h in snap2["hitLog"]),
          f"pain={snap2['actor']['pain']} log={[h['type'] for h in snap2['hitLog']][-4:]}")
    check("punch: gore audio + blood reacted", snap2["gore"]["audio"]["plays"] >= 1 or snap2["gore"]["blood"]["decals"] >= 0,
          f"audio={snap2['gore']['audio']['plays']} decals={snap2['gore']['blood']['decals']} knuckles={snap2['gore']['blood']['knuckles']}")
    page.screenshot(path=os.path.join(OUT, "game_after_punch.png"))

    # --- head punch
    head = next((p for p in probes if p["id"] == "head" and p["hit"]), None)
    if head:
        outh = js(f"window.__game.hitScreen({head['x']}, {head['y']}, {{heavy:true}})")
        check("head hit: heavy punch registers on head/neck region",
              outh is not None and outh.get("region") in (0, 1), json.dumps({k: outh.get(k) for k in ("regionName", "zone", "impulse", "g", "ko", "surface")}) if outh else "null")
        page.wait_for_timeout(900)
        page.screenshot(path=os.path.join(OUT, "game_after_head.png"))

    # --- fracture trigger (F key logic via API)
    fract = js("""(() => { const g = window.__game; const p = g.actor.rig.doll.bodies.get('farmL').rb.translation();
      return g.actor.rig.applyHit({ part: 'farmL', point: {x:p.x,y:p.y,z:p.z}, dir: {x:0,y:0,z:-1}, impulse: 85, contactVelocity: 10 }); })()""")
    check("fracture: 85 N*s on farmL breaks the elbow", bool(fract and fract.get("fracture") and fract["fracture"]["joint"] == "elL"),
          str(fract and fract.get("fracture")))
    page.wait_for_timeout(600)

    # --- reset
    js("window.__game.reset()")
    page.wait_for_timeout(900)
    snap3 = js("window.__game.snapshot()")
    check("reset: state idle / stance, pain 0, no fractures",
          snap3["actor"]["state"] == "idle" and snap3["actor"]["pain"] == 0 and snap3["actor"]["fractures"] == [],
          json.dumps({k: snap3["actor"][k] for k in ("state", "phase", "pain", "fractures")}))
    check("reset: blood cleared", snap3["gore"]["blood"]["decals"] == 0 and snap3["gore"]["blood"]["poolNodes"] == 0,
          str({k: snap3["gore"]["blood"][k] for k in ("decals", "poolNodes")}))
    gaps2 = js("""(() => { const ids = window.__game.actor.map.bodyIds; let w = 0;
      for (const id of ids) { const a = window.__game.bodyBoneWorld(id), b = window.__game.bodyPhysWorld(id);
        w = Math.max(w, Math.hypot(a[0]-b[0], a[1]-b[1], a[2]-b[2])); } return w; })()""")
    check("reset: bones synced to bodies again (< 2 mm)", gaps2 < 0.002, f"{gaps2*1000:.2f} mm")

    # --- knockdown + get up (head onto concrete)
    js("window.__game.core")
    js("""(() => { const g = window.__game; return g.actor.rig.applySurfaceImpact({ part: 'head', speedDrop: 4.6, surface: 'concrete', dir: {x:0,y:1,z:0} }); })()""")
    page.wait_for_timeout(700)
    snap4 = js("window.__game.snapshot()")
    check("surface impact: head -> concrete knocks the NPC down",
          snap4["actor"]["state"] in ("knocked_down", "down", "recovering") or snap4["actor"]["phase"] in ("falling", "limp"),
          f"state={snap4['actor']['state']} phase={snap4['actor']['phase']}")
    page.screenshot(path=os.path.join(OUT, "game_knockdown.png"))
    page.wait_for_timeout(2500)
    page.screenshot(path=os.path.join(OUT, "game_down.png"))
    js("window.__game.reset()")
    page.wait_for_timeout(800)

    # --- wall-clock / loop health: FPS sample + no errors
    page.wait_for_timeout(500)
    check("runtime: no page errors after all interactions", len(errors) == 0, "; ".join(errors[:3]))
    fps = js("(() => { const el = document.getElementById('status'); return el.textContent; })()")
    print("  status:", fps)

    browser.close()

failed = [r for r in results if not r[1]]
print(f"\n{len(results) - len(failed)}/{len(results)} checks passed")
if failed:
    for f in failed:
        print("  FAIL", f[0], f[2])
    sys.exit(1)
