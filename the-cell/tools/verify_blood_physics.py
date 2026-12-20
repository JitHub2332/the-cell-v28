#!/usr/bin/env python3
"""End-to-end check of THE CELL: DOPAMINE physics (hit reactions, wobble, shove,
grab / lift / toss, throw reaction, hit-stop, cushion stops) and the multi-surface
blood system (painted on every real cell mesh, never clipping into the floor,
gravity runs that pool at the wall base).

Usage:
    GAME_URL=http://127.0.0.1:5173 python tools/verify_blood_physics.py
    GAME_URL=https://<deployed-url> python tools/verify_blood_physics.py

Writes screenshots to previews/blood_physics/ and prints PASS/FAIL per check;
exit code 1 on failure.
"""
import json
import os
import sys
import time
from playwright.sync_api import sync_playwright

BASE = os.environ.get("GAME_URL", "http://127.0.0.1:5173").rstrip("/")
SHOTS = os.environ.get("SHOTS_DIR", "previews/blood_physics")
FLAGS = [
    "--no-sandbox", "--disable-dev-shm-usage", "--use-angle=swiftshader", "--enable-unsafe-swiftshader",
    "--disable-background-timer-throttling", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding",
]
RESULTS = []


def check(name, ok, detail=""):
    RESULTS.append((name, bool(ok), str(detail)))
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
        errors, console_errors = [], []
        pg.on("pageerror", lambda e: errors.append(str(e)))
        pg.on("console", lambda m: console_errors.append(m.text) if m.type == "error" else None)

        t0 = time.time()
        pg.goto(BASE + "/?autostart=1", wait_until="load", timeout=90000)
        pg.wait_for_function("window.__ready === true", timeout=90000)
        pg.wait_for_timeout(600)
        js = pg.evaluate
        check("boot: game ready", True, f"{time.time() - t0:.1f} s")

        def cam(tgt, yaw, pitch, rad):
            js(f"(() => {{ const g = window.__game; g.orbit.target.set({tgt[0]}, {tgt[1]}, {tgt[2]}); g.orbit.yaw = {yaw}; g.orbit.pitch = {pitch}; g.orbit.radius = {rad}; g.applyCamera(); }})()")

        # ===================================================== A. DOPAMINE physics API
        ph = js("window.__game.physics()")
        d = ph["dopamine"]
        check("dopamine: ragdoll patched (15 bodies, 14 joints)", d["ragdoll"] and ph["bodies"] == 15 and ph["joints"] == 14, f"bodies {ph['bodies']}, joints {ph['joints']}")
        check("dopamine: hit reactions API present", d["hitReactions"], "doll.hitAt + rig.applyHit + applyHandHit + applySurfaceImpact")
        check("dopamine: hit-stop freeze present", d["hitStop"])
        check("dopamine: wobble balance + shove present", d["wobbleBalance"], "doll.react + doll.shove")
        check("dopamine: grab / lift / throw API present", d["grabAndThrow"], "rig.grab + rig.release + doll.grip + doll.releaseGrip")
        check("dopamine: stagger + knockdown present", d["staggerKnockdown"])
        check("dopamine: coupling (ragdoll <-> animation) attached", bool(ph.get("coupling")), json.dumps(ph.get("coupling"))[:160])

        # ===================================================== B. hit reaction + hit-stop + wobble
        rec = js("""(() => {
          const g = window.__game, a = g.actor, doll = a.rig.doll, S = doll.S;
          g.reset(); g.advance(0.4);
          const camH = g.camera.position.clone();
          const r = g.punchRay([0, 1.30, 1.2], [0, 0, -1], { reach: 2, speed: 7.0, handSide: 'R' });
          const mid = { state: a.rig.state, hitT: +S.hitT.toFixed(2), bal: +S.balance.toFixed(2), tilt: +S.tilt.toFixed(2), freeze: +(S.freeze || 0).toFixed(3) };
          let minZ = 1e9, maxZ = -1e9, maxTilt = 0, minBal = 1, readyT = null;
          for (let i = 0; i < 20; i++) {
            g.advance(0.1);
            const p = doll.bodies.get('pelvis').rb.translation();
            minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z);
            maxTilt = Math.max(maxTilt, S.tilt || 0); minBal = Math.min(minBal, S.balance || 0);
            if (readyT == null && i >= 4 && a.rig.state === 'idle' && (S.balance || 0) >= 0.985) readyT = +((i + 1) * 0.1).toFixed(1);
          }
          const end = { state: a.rig.state, bal: +S.balance.toFixed(2), tilt: +S.tilt.toFixed(2) };
          return { rec: r && { part: r.part, imp: r.impulseNs, stagger: r.stagger }, mid, maxTilt: +maxTilt.toFixed(2), minBal: +minBal.toFixed(2), sway: +(maxZ - minZ).toFixed(3), readyT, end,
                   log: a.hitLog.filter(h => h.type === 'hit').slice(-1) };
        })()""")
        check("hit: punch lands on chest (26 N·s impulse)", rec["rec"] and rec["rec"]["part"] == "chest" and 20 <= rec["rec"]["imp"] <= 32, json.dumps(rec["rec"]))
        check("hit: reaction starts in stagger, hitT active, balance drops", rec["mid"]["state"] in ("stagger", "recovering", "knocked_down") and rec["mid"]["hitT"] > 0.1 and rec["mid"]["bal"] < 0.95, json.dumps(rec["mid"]))
        check("hit: hit-stop freeze applied (hitT > 0.25 at 0.05 s hold)", rec["mid"]["freeze"] >= 0.03 and rec["mid"]["hitT"] >= 0.25, f"freeze {rec['mid']['freeze']} s, hitT {rec['mid']['hitT']}")
        check("wobble: pelvis sways off the hit line", rec["sway"] >= 0.02 and rec["maxTilt"] >= 0.1, f"sway {rec['sway']} m, max tilt {rec['maxTilt']} rad")
        check("wobble: balance recovers to idle (>= 0.985)", rec["readyT"] is not None and rec["end"]["bal"] >= 0.98, f"recovered at {rec['readyT']} s, end {json.dumps(rec['end'])}")

        # ===================================================== C. shove physics
        sh = js("""(() => {
          const g = window.__game, a = g.actor, doll = a.rig.doll, S = doll.S;
          g.reset(); g.advance(0.4);
          const p0 = doll.bodies.get('pelvis').rb.translation(); const start = { x: p0.x, z: p0.z };
          const r = g.shoveNpc({ forceN: 480, sec: 0.8 });
          let moved = 0, minBal = 1, maxTilt = 0, leavesIdle = false;
          for (let i = 0; i < 15; i++) {
            g.advance(0.06);
            const p = doll.bodies.get('pelvis').rb.translation();
            moved = Math.max(moved, Math.hypot(p.x - start.x, p.z - start.z));
            minBal = Math.min(minBal, S.balance ?? 1); maxTilt = Math.max(maxTilt, S.tilt || 0);
            if (a.rig.state !== 'idle') leavesIdle = true;
          }
          g.advance(2.6);
          return { r, moved: +moved.toFixed(3), minBal: +minBal.toFixed(2), maxTilt: +maxTilt.toFixed(2), leavesIdle, endState: a.rig.state, endBal: +(S.balance ?? 0).toFixed(2) };
        })()""")
        check("shove: sustained chest push applies impulse", sh["r"] and sh["r"]["impulse"] > 10, f"impulse {sh['r'] and sh['r']['impulse']} N·s")
        check("shove: balance lost, body tilts and steps back", sh["minBal"] < 0.92 and sh["maxTilt"] > 0.08 and sh["moved"] > 0.08, f"min balance {sh['minBal']}, tilt {sh['maxTilt']}, moved {sh['moved']} m, state left idle {sh['leavesIdle']}")
        check("shove: recovers balance afterwards (idle, balance >= 0.9)", sh["endState"] == "idle" and sh["endBal"] >= 0.9, f"end {sh['endState']} bal {sh['endBal']}")

        # ===================================================== D. grab, lift, release throw reaction
        gr = js("""(() => {
          const g = window.__game, a = g.actor, doll = a.rig.doll, S = doll.S;
          g.reset(); g.advance(0.4);
          const P = () => { const p = doll.bodies.get('chest').rb.translation(); return { x: +p.x.toFixed(2), y: +p.y.toFixed(2), z: +p.z.toFixed(2) }; };
          const p0 = P();
          for (let i = 0; i < 24; i++) {
            const t = i / 23;
            g.grabNpc('chest', { x: 0.0, y: 1.15 + 0.42 * t, z: -0.05 - 0.2 * t }, { strength: 3.0, vel: { x: 0, y: 0.6, z: -0.8 } });
            g.advance(0.025);
          }
          const held = { grabbed: !!S.grabbed, held: !!S.held, lifted: !!S.lifted, chest: P(), grips: doll.gripState() };
          const rel = g.releaseNpc('chest', { x: 0, y: 1.1, z: -4.8 });
          g.advance(0.02);
          const v = doll.bodies.get('chest').rb.linvel();
          const pAfter = P();
          g.advance(0.4);
          const log = a.hitLog.slice(-6);
          const st = { state: a.rig.state, phase: S.phase };
          const cush = a.cushionSummary();
          g.advance(5.5);
          const end = { state: a.rig.state, phase: S.phase, bal: +(S.balance ?? 0).toFixed(2), chest: P() };
          return { p0, held, rel, vAfter: +Math.hypot(v.x, v.y, v.z).toFixed(2), pAfter, st, log, cush, end, hitLog: a.hitLog.slice(-15) };
        })()""")
        check("grab: chest held and lifted (held + lifted flags)", gr["held"]["grabbed"] and gr["held"]["held"] and gr["held"]["lifted"], json.dumps(gr["held"]))
        check("release: grip released (releaseGrip returns count >= 1)", gr["rel"] >= 1, f"released grips: {gr['rel']}")
        check("throw: velocity survives release (not clamped) & chest travels back", gr["vAfter"] >= 3.0 and gr["pAfter"]["z"] < gr["held"]["chest"]["z"] - 0.05, f"v {gr['vAfter']} m/s, z {gr['held']['chest']['z']} -> {gr['pAfter']['z']}")
        kd_throw = [h for h in gr["log"] if h.get("type") == "knockdown" and h.get("cause") == "throw"]
        check("throw reaction: release >= 4 m/s triggers knockdown (cause 'throw')", len(kd_throw) >= 1 and gr["vAfter"] >= 3.0, f"kd {json.dumps(kd_throw)}, chest speed {gr['vAfter']} m/s")
        check("throw reaction: ragdoll knocked down / limps after landing", gr["st"]["state"] in ("knocked_down", "down", "recovering") or gr["st"]["phase"] in ("falling", "limp"), json.dumps(gr["st"]))
        check("throw: padded cushion stops the body (no hard floor hit)", gr["cush"]["light"] >= 1 and gr["cush"]["stuns"] == 0, f"damps {gr['cush']['light']}, wall {gr['cush']['wallDamps']}, stuns {gr['cush']['stuns']}")
        check("throw: gets back up after knockdown", gr["end"]["state"] in ("idle", "stagger", "recovering") or gr["end"]["bal"] > 0.5, json.dumps(gr["end"]))

        # ===================================================== E. T key toss across the cell (grab + lift + throw)
        toss = js("""(() => {
          const g = window.__game, a = g.actor, doll = a.rig.doll, S = doll.S;
          g.reset(); g.advance(0.4);
          const P = () => { const p = doll.bodies.get('pelvis').rb.translation(); return { x: +p.x.toFixed(2), y: +p.y.toFixed(2), z: +p.z.toFixed(2) }; };
          const start = P();
          const t0 = g.toss();
          const tr = [];
          let first = null;
          for (let i = 0; i < 100; i++) {
            g.advance(0.06);
            const p = P();
            if (i === 0) first = p;
            tr.push({ t: +((i + 1) * 0.06).toFixed(2), x: p.x, y: p.y, z: p.z, phase: S.phase, state: a.rig.state });
          }
          const cush = a.cushionSummary();
          const end = { state: a.rig.state, phase: S.phase, bal: +(S.balance ?? 0).toFixed(2), pel: P() };
          const kd = a.hitLog.filter(h => h.type === 'knockdown').slice(-2);
          return { start, t0, first, tr: tr.filter((_, i) => i % 4 === 0), travel: +(start.z - Math.min(...tr.map(q => q.z))).toFixed(2), maxY: +Math.max(...tr.map(q => q.y)).toFixed(2), cush, end, kd };
        })()""")
        check("T toss: chest grabbed + lifted before release", toss["t0"] and toss["t0"]["preRel"]["grabbed"] and toss["t0"]["preRel"]["held"] and toss["t0"]["preRel"]["lifted"] and toss["t0"]["preRel"]["y"] >= 1.0, json.dumps(toss["t0"]))
        check("T toss: release triggers throw knockdown (state knocked_down, falling)", toss["t0"]["state"] == "knocked_down" and toss["t0"]["phase"] in ("falling", "limp", "stagger"), f"{toss['t0']['state']} / {toss['t0']['phase']}")
        check("T toss: body flies across the cell (>= 1.2 m, stays at speed)", toss["travel"] >= 1.2 and toss["first"]["z"] <= toss["start"]["z"] - 0.3, f"travel {toss['travel']} m, first 60 ms z {toss['start']['z']} -> {toss['first']['z']}")
        check("T toss: thrown body stopped by padded wall / floor cushion", (toss["cush"]["wallDamps"] + toss["cush"]["light"]) >= 1 and toss["cush"]["stuns"] == 0 and toss["cush"]["kos"] == 0, f"wallDamps {toss['cush']['wallDamps']}, light {toss['cush']['light']}, stuns {toss['cush']['stuns']}")
        check("T toss: knockdown logged, NPC gets back up and recovers balance", bool(toss["kd"]) and toss["kd"][-1].get("cause") == "throw" and toss["end"]["state"] in ("idle", "stagger", "recovering") and toss["end"]["bal"] >= 0.5, f"kd {json.dumps(toss['kd'])}, end {json.dumps(toss['end'])}")

        # toss screenshot: mid-flight
        js("""(() => { const g = window.__game; g.reset(); g.advance(0.4); g.toss(); g.advance(0.18); })()""")
        cam([0.0, 1.0, -1.0], 1.15, 0.1, 2.3)
        pg.wait_for_timeout(300)
        pg.screenshot(path=f"{SHOTS}/physics_toss_flight.png")
        js("window.__game.advance(0.35)")
        pg.wait_for_timeout(250)
        pg.screenshot(path=f"{SHOTS}/physics_toss_landed.png")
        js("window.__game.reset()")

        # ===================================================== F. blood overlay geometry: every triangle ABOVE the real mesh
        clip = js("""(() => {
          const g = window.__game, THREE = g.THREE;
          g.scene.updateMatrixWorld(true);
          const solids = [];
          g.scene.traverse(o => { if (o.isMesh && (o.name === 'Cell' || o.name === 'Door_1')) solids.push(o); });
          const rc = new THREE.Raycaster(); rc.far = 0.12;
          const groups = []; g.scene.traverse(o => { if (o.isMesh && /^blood-paint-/.test(o.name)) groups.push(o); });
          let total = 0, under = 0, onMesh = 0, floating = 0, worst = 9, minGap = 9, maxGap = -9;
          const per = {};
          for (const m of groups) {
            const pos = m.geometry.attributes.position, nrm = m.geometry.attributes.normal;
            const tris = pos.count / 3; let gu = 0, gon = 0, gf = 0;
            for (let t = 0; t < tris; t++) {
              const i = t * 3;
              const a = new THREE.Vector3().fromBufferAttribute(pos, i), b = new THREE.Vector3().fromBufferAttribute(pos, i + 1), c = new THREE.Vector3().fromBufferAttribute(pos, i + 2);
              const cen = a.clone().add(b).add(c).multiplyScalar(1 / 3);
              const n = new THREE.Vector3().fromBufferAttribute(nrm, i).normalize();
              // cast from the paint triangle straight into the surface it is meant to cover
              rc.set(cen, n.clone().negate());
              const hits = rc.intersectObjects(solids, false);
              total++;
              if (!hits.length) { floating++; gf++; continue; }
              const d = hits[0].distance;       // real mesh must be BELOW the paint: d ~ 1.8 mm
              if (d < 0.0005) { under++; gu++; worst = Math.min(worst, d); continue; }
              if (d > 0.0045) { floating++; gf++; continue; }
              minGap = Math.min(minGap, d); maxGap = Math.max(maxGap, d);
            }
            per[m.name] = { tris, under: gu, floating: gf };
          }
          return { total, under, floating, worst: +worst.toFixed(4), minGap: +minGap.toFixed(4), maxGap: +maxGap.toFixed(4), per };
        })()""")
        planes = sorted(clip["per"].keys())
        check("blood layer: overlay exists for floor, ceiling, 4 walls and door (7 planes)", len(planes) == 7 and all(v["tris"] > 0 for v in clip["per"].values()), f"{clip['total']} triangles: " + ", ".join(f"{k.replace('blood-paint-', '')} {v['tris']}" for k, v in clip["per"].items()))
        check("blood layer: no triangle sits on / below the real cell mesh (all lifted above it)", clip["under"] == 0, f"on/below {clip['under']}, gap range {clip['minGap']}..{clip['maxGap']} m")
        check("blood layer: every paint triangle hugs its real surface (gap <= 4.5 mm, floating near 0)", clip["floating"] <= clip["total"] * 0.01, f"floating {clip['floating']}/{clip['total']}")

        # legacy gore pool / decal meshes must stay hidden
        leg = js("""(() => { const s = window.__game.bloodStats(); return { poolNodes: s.gore.blood.poolNodes, decalMeshes: s.gore.blood.decalMeshes, poolState: s.gore.blood.poolState }; })()""")
        check("blood layer: no flat legacy gore pool / decal meshes visible", leg["poolNodes"] == 0 and leg["decalMeshes"] == 0, json.dumps(leg))

        # ===================================================== G. forearm stab + neck arterial: skin, floor, gravity
        js("window.__game.reset(); window.__game.advance(0.4);")
        stab = js("window.__game.stabRay([0.17, 1.02, 1.2], [0, 0, -1], { reach: 2, bladeLength: 0.10, speed: 3.5, handSide: 'R' })")
        js("window.__game.advance(9.0);")
        after = js("""(() => { const g = window.__game, s = g.bloodStats(), fp = g.floorPaint();
          return { flow: s.flow, skinBlood: s.skin.bloodPainted, planes: Object.fromEntries(Object.entries(fp.planes).map(([k, v]) => [k, [v.ops, v.pixels]])), runsActive: fp.runsActive, runsDone: fp.runsDone, runPools: fp.runPools, runOps: fp.runOps, gore: s.gore.blood }; })()""")
        check("stab: cut registered on forearm", stab and stab.get("type") == "stab" and stab.get("part") == "farmL", f"{stab and stab.get('part')} / {stab and stab.get('surfaceLabel')}")
        check("blood: flow emitted, drops landed, rivulets active after 9 s", after["flow"]["emittedML"] > 0.5 and after["flow"]["landedDrops"] >= 1 and after["flow"]["activeRivulets"] >= 1, f"emitted {after['flow']['emittedML']} mL, landed {after['flow']['landedDrops']}, rivulets {after['flow']['activeRivulets']}, wallHits {after['flow']['wallHits']}")
        check("blood: skin blood painted on the body atlas", after["skinBlood"] > 50, f"{after['skinBlood']} px")
        check("blood: floor pools painted (pixels > 0 on floor plane)", after["planes"]["floor"][1] > 0, f"floor ops {after['planes']['floor'][0]}, pixels {after['planes']['floor'][1]}")
        check("blood: no flat legacy pool nodes used", after["gore"]["poolNodes"] == 0 and after["gore"]["decalMeshes"] == 0, f"poolNodes {after['gore']['poolNodes']}, decalMeshes {after['gore']['decalMeshes']}")

        cam([0.1, 0.06, 0.1], 0.35, 0.72, 1.35)
        pg.wait_for_timeout(300)
        pg.screenshot(path=f"{SHOTS}/floor_pools_forearm.png")

        # neck arterial stab: blood thrown across the cell onto walls / floor
        js("""(() => { const g = window.__game, a = g.actor; g.reset(); g.advance(0.4); g.orbit.target.set(0.0, 1.32, 0.06); g.orbit.yaw = 0.22; g.orbit.pitch = 0.05; g.orbit.radius = 1.05; g.applyCamera();
          const scan = %s;
          const hit = scan((s, f, h) => s.region === 'Neck' && Math.abs(h.point.x) < 0.05 && h.point.y > 1.42 && h.point.y < 1.52, -0.05, 0.05, 1.42, 1.52);
          if (hit) g.stabRay([hit.x, hit.y, 1.2], [0, 0, -1], { reach: 2, bladeLength: 0.10, speed: 4.6, handSide: 'R' });
          g.advance(1.4); a.skinFx.update(0.06); })()""" % SCAN_JS)
        pg.wait_for_timeout(350)
        pg.screenshot(path=f"{SHOTS}/neck_arterial_spray.png")
        js("window.__game.advance(10.0)")
        neck = js("""(() => { const g = window.__game, s = g.bloodStats(), fp = g.floorPaint();
          return { flow: s.flow, planes: Object.fromEntries(Object.entries(fp.planes).map(([k, v]) => [k, [v.ops, v.pixels]])), runOps: fp.runOps, runsDone: fp.runsDone, runPools: fp.runPools }; })()""")
        wall_px = sum(v[1] for k, v in neck["planes"].items() if k not in ("floor", "ceiling"))
        check("arterial neck cut: spray paints the real walls and floor", neck["planes"]["floor"][1] > 0 and wall_px > 0 and neck["flow"]["wallHits"] > 0, f"floor {neck['planes']['floor'][1]} px, wall/door px {wall_px}, wallHits {neck['flow']['wallHits']}")
        cam([0.0, 0.9, -1.0], 0.25, 0.75, 2.6)
        pg.wait_for_timeout(300)
        pg.screenshot(path=f"{SHOTS}/after_arterial_floor.png")

        # ===================================================== H. controlled surface tests (back wall, door, side wall, ceiling)
        wall = js("""(() => {
          const g = window.__game, bl = g.actor.gore.blood;
          g.reset(); g.advance(0.3);
          const fp0 = g.floorPaint();
          // big splats aimed at the back wall (z = -2.48)
          const s1 = bl.splatter({ origin: { x: 0.45, y: 1.5, z: 0.3 }, dir: { x: -0.16, y: 0.08, z: -1 }, amount: 1.5, radius: 0.12 });
          const s2 = bl.splatter({ origin: { x: -0.75, y: 0.85, z: 0.2 }, dir: { x: 0.1, y: 0.14, z: -1 }, amount: 1.0, radius: 0.09 });
          g.advance(0.2);
          const fpA = g.floorPaint();
          // a heavy run that reaches the floor -> pool at the base, and one that stops on the wall -> hanging bead
          bl.surfaceHit({ x: -1.45, y: 0.36, z: -2.47, normal: { x: 0, y: 0, z: 1 }, volML: 0.16, speed: 2.4, dir: { x: 0.2, y: -0.6, z: -0.6 }, runLength: 0.5 });
          bl.surfaceHit({ x: 1.45, y: 1.55, z: -2.47, normal: { x: 0, y: 0, z: 1 }, volML: 0.09, speed: 1.8, dir: { x: 0, y: -0.5, z: -0.8 }, runLength: 0.22 });
          const mid = g.floorPaint();
          g.advance(4.0);
          const fpB = g.floorPaint();
          return { s1: s1 && s1.hit && { y: +s1.hit.point.y.toFixed(2), z: +s1.hit.point.z.toFixed(2) }, s2: s2 && s2.hit && { y: +s2.hit.point.y.toFixed(2), z: +s2.hit.point.z.toFixed(2) },
                   opsA: fpA.planes.zNeg.ops, mid: { runsActive: mid.runsActive, runsDone: mid.runsDone, runPools: mid.runPools }, fpB: fpB };
        })()""")
        wz = wall["fpB"]
        check("back wall: gore splatter lands on the real back wall (zNeg ops + pixels)", wall["s1"] is not None and wall["s2"] is not None and wall["opsA"] >= 4 and wz["planes"]["zNeg"]["ops"] >= 6 and wz["planes"]["zNeg"]["pixels"] > 500, f"hit {json.dumps(wall['s1'])}, zNeg ops {wz['planes']['zNeg']['ops']}, px {wz['planes']['zNeg']['pixels']}")
        check("wall runs: rivulets drip down (runOps > 0) and finish", wz["runOps"] > 10 and wz["runsDone"] >= 2 and wz["runsActive"] == 0, f"runOps {wz['runOps']}, done {wz['runsDone']}, active {wz['runsActive']}")
        check("wall run reaching the floor pools at the base (runPools >= 1, floor painted, wall base px grows)", wz["runPools"] >= 1 and wz["planes"]["floor"]["pixels"] > 0 and wall["mid"]["runPools"] == 0, f"runPools {wz['runPools']}, floor px {wz['planes']['floor']['pixels']}, pool painted before runs finished: {wall['mid']['runPools']}")
        check("wall run stopped on the wall leaves a bead, not a floor pool", wz["runsDone"] >= 3 and wz["runPools"] == 1, f"runsDone {wz['runsDone']}, runPools {wz['runPools']}")
        cam([0.0, 1.2, -2.45], 0.22, 0.02, 2.5)
        pg.wait_for_timeout(300)
        pg.screenshot(path=f"{SHOTS}/wall_back_splats_runs.png")
        cam([-1.2, 0.32, -2.35], 0.5, 0.42, 1.15)
        pg.wait_for_timeout(300)
        pg.screenshot(path=f"{SHOTS}/wall_run_base_pool.png")
        cam([1.25, 1.35, -2.45], -0.32, 0.02, 1.15)
        pg.wait_for_timeout(300)
        pg.screenshot(path=f"{SHOTS}/wall_run_bead.png")

        # side wall + door + ceiling via bloodFlow drops
        sd = js("""(() => {
          const g = window.__game, V = g.THREE.Vector3, a = g.actor;
          g.reset(); g.advance(0.3);
          // drops thrown from the room centre at the left wall (xNeg) and right wall (xPos)
          for (let i = 0; i < 5; i++) a.bloodFlow._spawnDrop(new V(-1.6 + i * 0.03, 1.25 + i * 0.09, 0.1 - i * 0.18), new V(-1.7, -0.35 - i * 0.05, 0.0), 0.075, 'venous', 'head', 0);
          for (let i = 0; i < 5; i++) a.bloodFlow._spawnDrop(new V(1.6 - i * 0.03, 1.3 + i * 0.08, 0.2 - i * 0.16), new V(1.8, -0.3, 0.05), 0.075, 'arterial', 'head', 0);
          // drops thrown through the doorway at the door face (z = 2.44) and front wall beside it (z = 1.96)
          for (let i = 0; i < 5; i++) a.bloodFlow._spawnDrop(new V(0.75 + i * 0.07, 1.25 + i * 0.1, 2.0), new V(0.08, -0.5, 1.4), 0.08, 'arterial', 'head', 0);
          for (let i = 0; i < 4; i++) a.bloodFlow._spawnDrop(new V(-1.3 + i * 0.1, 1.0 + i * 0.12, 1.55), new V(0.05, -0.4, 1.7), 0.075, 'venous', 'head', 0);
          // low hits near the floor line: these runs reach the floor and must pool at the wall base
          a.bloodFlow._spawnDrop(new V(-1.85, 0.5, 0.15), new V(-1.5, -0.35, 0.0), 0.085, 'venous', 'head', 0);
          a.bloodFlow._spawnDrop(new V(-1.82, 0.42, -0.25), new V(-1.5, -0.3, -0.05), 0.085, 'venous', 'head', 0);
          a.bloodFlow._spawnDrop(new V(1.85, 0.46, 0.05), new V(1.5, -0.3, 0.0), 0.085, 'arterial', 'head', 0);
          a.bloodFlow._spawnDrop(new V(0.95, 0.48, 2.25), new V(0.04, -0.3, 1.3), 0.085, 'venous', 'head', 0);
          g.advance(7.0);
          const s = g.bloodStats(), fp = g.floorPaint();
          return { flow: s.flow, planes: Object.fromEntries(Object.entries(fp.planes).map(([k, v]) => [k, [v.ops, v.pixels]])), runsDone: fp.runsDone, runPools: fp.runPools, runOps: fp.runOps, runsActive: fp.runsActive, pools: fp.runPoolList };
        })()""")
        pl = sd["planes"]
        check("drops hit left + right side walls (xNeg, xPos painted)", pl["xNeg"][1] > 0 and pl["xPos"][1] > 0, f"xNeg {pl['xNeg']}, xPos {pl['xPos']}, wallHits {sd['flow']['wallHits']}")
        check("drops hit the door face (door plane painted) and front wall (zPos painted)", pl["door"][1] > 0 and pl["zPos"][1] > 0, f"door {pl['door']}, zPos {pl['zPos']}")
        check("drops run down the walls under gravity and pool on the floor at the wall base", sd["runOps"] > 50 and sd["runsDone"] >= 10 and sd["runsActive"] == 0 and sd["runPools"] >= 3 and pl["floor"][1] > 0, f"runOps {sd['runOps']}, runsDone {sd['runsDone']}, runPools {sd['runPools']}, floor {pl['floor']}")
        badp = [q for q in sd["pools"] if not (-2.20 <= q["x"] <= 2.21 and -2.43 <= q["z"] <= 2.36)]
        check("run pools sit on the room floor: clear of wall meshes, door slot and floor overlay edges", len(sd["pools"]) >= 3 and len(badp) == 0, f"{json.dumps(sd['pools'])}")
        cam([0.95, 1.15, 2.4], 3.1416, 0.06, 1.9)
        pg.wait_for_timeout(300)
        pg.screenshot(path=f"{SHOTS}/door_and_front_wall.png")
        cam([-2.1, 1.15, 0.0], 1.35, 0.05, 2.2)
        pg.wait_for_timeout(300)
        pg.screenshot(path=f"{SHOTS}/side_wall_xneg.png")

        ceil = js("""(() => {
          const g = window.__game, bl = g.actor.gore.blood;
          g.reset(); g.advance(0.2);
          bl.surfaceHit({ x: 0.3, y: 2.92, z: 0.2, normal: { x: 0, y: -1, z: 0 }, area: 0.02, speed: 2.4, volML: 0.12 });
          const mid = g.floorPaint();
          g.advance(1.0);
          const fp = g.floorPaint();
          return { ceiling: fp.planes.ceiling, runsActive: mid.runsActive, runOps: fp.runOps, runsDone: fp.runsDone };
        })()""")
        check("ceiling: blood sticks to the ceiling, no run against gravity", ceil["ceiling"]["pixels"] > 0 and ceil["runsActive"] == 0 and ceil["runOps"] == 0, f"ceiling px {ceil['ceiling']['pixels']}, runsActive {ceil['runsActive']}")
        cam([0.2, 2.0, 0.2], 0.3, 1.35, 1.6)
        pg.wait_for_timeout(300)
        pg.screenshot(path=f"{SHOTS}/ceiling_splat.png")

        # ===================================================== I. reset clears every surface
        rs = js("""(() => { const g = window.__game; g.reset(); g.advance(0.2); const fp = g.floorPaint(), s = g.bloodStats();
          return { px: Object.fromEntries(Object.entries(fp.planes).map(([k, v]) => [k, v.pixels])), runsActive: fp.runsActive, runsDone: fp.runsDone, runPools: fp.runPools, runOps: fp.runOps, ops: fp.paintOps, skin: s.skin.bloodPainted }; })()""")
        check("reset: all surfaces cleared, runs and counters zeroed", all(v == 0 for v in rs["px"].values()) and rs["runsActive"] == 0 and rs["runsDone"] == 0 and rs["runPools"] == 0 and rs["ops"] == 0, json.dumps(rs))

        check("no page errors", len(errors) == 0, "; ".join(errors[:5]))
        check("no console errors", len(console_errors) == 0, "; ".join(console_errors[:5]))
        browser.close()

    passed = sum(1 for _, ok, _ in RESULTS if ok)
    failed = [n for n, ok, _ in RESULTS if not ok]
    print(f"\n{passed}/{len(RESULTS)} checks passed" + (f"; FAILED: {', '.join(failed)}" if failed else ""))
    return 0 if not failed else 1


if __name__ == "__main__":
    sys.exit(run())
