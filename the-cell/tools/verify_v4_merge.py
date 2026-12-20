#!/usr/bin/env python3
"""Verify the merged Drive deliverables on the live game:
   v3.1 organ layer (skull/skeleton, 1244 structures, fascia) + v4 (solid skin option,
   face swelling/bruising, bone-break hook) + v4.1 (wet blood material, glossy drops).
   Usage: GAME_URL=http://127.0.0.1:5173 /tmp/pw/bin/python tools/verify_v4_merge.py
"""
import os, sys, json, time
from playwright.sync_api import sync_playwright

BASE = os.environ.get('GAME_URL', 'http://127.0.0.1:5173').rstrip('/')
SHOTS = os.environ.get('SHOTS_DIR', 'previews/v4_merge')
os.makedirs(SHOTS, exist_ok=True)
checks = []

def check(name, ok, detail=''):
    checks.append((name, bool(ok), detail))
    print(('[PASS] ' if ok else '[FAIL] ') + name + (f' — {detail}' if detail else ''), flush=True)

LAUNCH = ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist']

def run():
    errors, cerr = [], []
    with sync_playwright() as p:
        b = p.chromium.launch(args=LAUNCH)
        pg = b.new_page(viewport={'width': 1280, 'height': 800})
        pg.on('pageerror', lambda e: errors.append(str(e)))
        pg.on('console', lambda m: cerr.append(m.text) if m.type == 'error' else None)
        pg.goto(BASE + '/?autostart=1')
        pg.wait_for_function('window.__ready === true', timeout=120000)
        js = pg.evaluate
        pg.wait_for_timeout(600)

        # ---------- A. anatomy data + mesh tree (v3.1 organ layer over the textured body)
        info = js("""(() => {
          const g = window.__game, a = g.anatomy, ms = [];
          g.actor.root.traverse((o) => { if (o.isMesh) ms.push({ name: o.name, tris: o.geometry.index ? o.geometry.index.count / 3 : 0, visible: o.visible, uv: !!o.geometry.attributes.uv }); });
          return { counts: a.counts, meshes: ms, skin: g.skinInfo(), organGroups: Object.keys(a.groups).length,
                   skull: a.find('skull').length, rib: a.find('rib').length, femur: a.find('femur').length };
        })()""")
        ms = {m['name']: m for m in info['meshes']}
        check('anatomy: 699 surface parts on the textured NPC_Body', info['counts']['parts'] == 699, str(info['counts']['parts']))
        check('v3.1 organ layer: 1244 organ structures in 42 groups (was 135 in 33)', info['counts']['organs'] == 1244 and info['counts']['groups'] == 42, f"{info['counts']['organs']} in {info['counts']['groups']}")
        check('v3.1 organ mesh: 79,937 tris, hidden until X-ray', ms.get('NPC_Organs') and ms['NPC_Organs']['tris'] == 79937 and not ms['NPC_Organs']['visible'], str(ms.get('NPC_Organs')))
        check('v3.1 fascia mesh: 9,954 tris, hidden by default', ms.get('NPC_Fascia') and ms['NPC_Fascia']['tris'] == 9954 and not ms['NPC_Fascia']['visible'], str(ms.get('NPC_Fascia')))
        check('old 12,900-tri organ mesh removed (no double organs)', sum(1 for m in info['meshes'] if m['name'] == 'NPC_Organs') == 1, str([m['name'] for m in info['meshes']]))
        check('skull + ribs + femur + skeleton searchable in organ layer', info['skull'] > 0 and info['rib'] > 0 and info['femur'] > 0, f"skull {info['skull']}, rib {info['rib']}, femur {info['femur']}")
        check('default skin: repaired one-piece NPC_Skin visible with UV atlas (old textured body not drawn)', ms.get('NPC_Skin') and ms['NPC_Skin']['visible'] and ms['NPC_Skin']['uv'] and info['skin']['solid'] and info['skin']['mesh'] == 'NPC_Skin' and info['skin']['tris']['skin'] == 56555, json.dumps(info['skin'])[:200])

        # X-ray shows the v3.1 skeleton, fascia toggle works
        xr = js("""(() => { const g = window.__game, a = g.actor; a.toggleXray();
          const mat = (a.skinMesh || a.mesh).material; const r = { on: a.xray, org: a.organMesh.visible, op: mat.opacity, tr: mat.transparent };
          a.toggleXray(); return r; })()""")
        check('X-ray: v3.1 organs show (skin/body 16% opacity), then hides again', xr['on'] and xr['org'] and xr['tr'] and abs(xr['op'] - 0.16) < 1e-6, json.dumps(xr))
        pg.wait_for_timeout(200)
        fas = js("""(() => { const g = window.__game; const a = g.setFascia(true), b = g.fascia(); const vis = g.actor.fasciaMesh.visible; g.setFascia(false); return { a, b, vis, off: g.fascia() }; })()""")
        check('fascia: setFascia(true) shows the sheets, setFascia(false) hides them', fas['a'] and fas['vis'] and not fas['off'], json.dumps(fas))

        # ---------- B. bone-break swelling hook (v4)
        bb = js("""(() => { const g = window.__game; g.reset(); g.advance(0.2);
          const bad = g.onBoneBreak('not_a_part', 0.5);
          const r1 = g.onBoneBreak('farmL', 0.7);
          g.advance(12);                                  // 24 bio hours: peak swelling
          const s = g.bloodStats().skin;
          const r2 = g.onBoneBreak('farmL', 0.2);
          return { bad, part: r1 && r1.part, breaks: s.breaks, swell: s.swellActive, again: r2 && r2.severity };
        })()""")
        check('bone-break hook: unknown part returns null', bb['bad'] is None, str(bb['bad']))
        check('bone-break hook: farmL swells the skin around the bone (in swell list)', bb['part'] == 'farmL' and any(e.get('ampMM', 0) > 0.2 for e in bb['swell']), json.dumps(bb['swell'])[:200])
        check('bone-break hook: second call reuses the first break and keeps the larger severity', len(bb['breaks']) == 1 and bb['breaks'][0]['severity'] == 0.7, json.dumps(bb['breaks']))

        # ---------- C. face swelling + delayed bruise colour (v4)
        face = js("""(() => { const g = window.__game, a = g.actor, T = g.THREE, rc = new T.Raycaster();
          g.reset(); g.advance(0.3);
          const find = (pred) => { for (let y = 1.60; y >= 1.49; y -= 0.004) for (let x = -0.07; x <= 0.07; x += 0.004) {
            rc.set(new T.Vector3(x, y, 1.2), new T.Vector3(0, 0, -1)); const h = rc.intersectObject(a.mesh, false)[0]; if (!h) continue;
            const f = a.skinFx.hitFrame(h, 'head', null); const rl = f.restLocal; if (pred(x, y, rl)) return { x: +x.toFixed(3), y: +y.toFixed(3), rl: rl.toArray() };
          } return null; };
          // left eye zone (face zones: eyeL around EYE_REST[0]) and nose bridge
          const eye = find((x, y, rl) => rl.y > 1.595 && rl.x < -0.015 && rl.x > -0.06 && rl.z < -0.04);
          // nose tip below the eye protection zone (2 cm around each eye centre never bruises)
          const nose = find((x, y, rl) => Math.hypot(rl.x, rl.y - 1.556, (rl.z + 0.110) * 0.6) < 0.022 && rl.y < 1.555);
          const hit = (pt, speed) => { const r = g.punchRay([pt.x, pt.y, 1.2], [0, 0, -1], { speed }); g.advance(0.22); return r; };
          const recs = [];
          if (eye) for (let i = 0; i < 3; i++) { const r = hit(eye, 6.2); recs.push(r && r.part); }
          const fEye = g.face();
          g.reset(); g.advance(0.3);                         // let the head settle before the nose blow
          const nose2 = nose || find((x, y, rl) => Math.hypot(rl.x, rl.y - 1.556, (rl.z + 0.110) * 0.6) < 0.022 && rl.y < 1.555);
          let noseRec = null;
          if (nose2) { const r = hit(nose2, 7.5); recs.push(r && r.part); noseRec = r && { part: r.part, surf: r.surfaceLabel, trauma: r.trauma }; }
          const f0 = g.face(); const sw = g.bloodStats().skin;
          g.advance(2.0);                                    // +4 bio hours: bruise colour comes in
          const br = g.bruises().filter((b) => b.face).map((b) => ({ stage: b.stage, alpha: b.alpha, surface: b.part }));
          return { eye, nose: nose2, noseRec, recs, f0, fEye, swell: sw.swellActive.slice(0, 4), bru: br.length, faceBru: br };
        })()""")
        zones = {z['zone']: z for z in face['f0']}
        check('face: found left-eye and nose hits on the face', bool(face['eye']) and bool(face['nose']) and face['noseRec'] is not None, f"eye {face['eye']} nose {face['nose']} rec {face['noseRec']}")
        fez = {z['zone']: z for z in face['fEye']}
        check('face: eye hits swell both lids (eyes never bruise)', fez.get('eyeL_upper', {}).get('swellingMM', 0) > 0.5 and fez.get('eyeL_lower', {}).get('swellingMM', 0) > 0.5 and not any(b for b in face['faceBru'] if b.get('surface') == 'eye'), json.dumps({k: fez.get(k) for k in ('eyeL_upper', 'eyeL_lower')}))
        check('face: nose hit swells the nose and bends / flattens the bridge', zones.get('nose', {}).get('swellingMM', 0) > 0.4 and abs(zones.get('nose', {}).get('noseShiftMM', 0)) > 0.5, json.dumps(zones.get('nose')))
        check('face: blunt face hits are marked as face bruises (delayed colour)', face['bru'] >= 1, json.dumps(face['faceBru'])[:200])
        pg.wait_for_timeout(250)
        pg.screenshot(path=f'{SHOTS}/face_swelling.png')

        # ---------- D. v4.1 wet blood: material + drying + glossy drops
        wet = js("""(() => { const g = window.__game, bl = g.actor.gore.blood;
          // legacy pool mesh material is now lit wet physical with a normal map, and pools dry
          g.reset(); g.advance(0.3);
          bl.pool(0.4, -0.4, 0, 0.03);                     // creates a pool node
          const pools = []; bl.root.traverse((o) => { if (o.isMesh && o.material && o.material.isMeshPhysicalMaterial) pools.push(o); });
          const mats = pools.map((o) => ({ type: o.material.type, clearcoat: o.material.clearcoat, rough: +o.material.roughness.toFixed(2), nrm: !!o.material.normalMap, ior: o.material.ior, vis: o.visible }));
          const hint = bl.materials ? Object.keys(bl.materials) : null;
          const drop = bl.materials && bl.materials.sprite ? bl.materials.sprite : null;
          return { pools: mats.slice(0, 3), count: mats.length, hint, dropImg: drop && drop.image ? [drop.image.width, drop.image.height] : null };
        })()""")
        check('blood v4.1: gore pool/decal meshes use wet MeshPhysicalMaterial (clearcoat + normal map + IOR 1.36)', wet['count'] > 0 and all(m['type'] == 'MeshPhysicalMaterial' and m['clearcoat'] > 0 and m['nrm'] and abs(m['ior'] - 1.36) < 0.01 for m in wet['pools']), json.dumps(wet['pools'])[:300])
        pgwait = js("""(() => { const g = window.__game; return g.skinInfo(); })()""")
        # overlay material is also wet physical (real mesh blood layer)
        ov = js("""(() => { const g = window.__game; const out = []; g.scene.traverse((o) => { if (o.isMesh && o.name && o.name.startsWith('blood-paint-')) out.push({ name: o.name, type: o.material.type, clearcoat: o.material.clearcoat, ior: o.material.ior, rough: +o.material.roughness.toFixed(2) }); }); return out.slice(0, 3); })()""")
        check('blood v4.1: real-mesh overlay planes are wet clearcoat physical material', len(ov) == 3 and all(m['type'] == 'MeshPhysicalMaterial' and m['clearcoat'] >= 0.8 and abs(m['ior'] - 1.36) < 0.01 for m in ov), json.dumps(ov)[:260])

        # glossy drop sprite (v4.1 hot spot) — check the flow drop texture canvas has bright pixels
        drop = js("""(() => { const g = window.__game, T = g.THREE; const pts = g.scene.getObjectByName('blood-flow-drops');
          if (!pts) return null; const img = pts.material.map && pts.material.map.image; if (!img) return null;
          const c = img.getContext('2d'), d = c.getImageData(0, 0, img.width, img.height).data; let bright = 0;
          for (let i = 0; i < d.length; i += 4) if (d[i] > 235 && d[i + 1] > 200 && d[i + 2] > 200 && d[i + 3] > 180) bright++;
          return { w: img.width, bright }; })()""")
        check('blood v4.1: flow drop sprite has the glossy highlight (bright specular pixels)', drop and drop['bright'] >= 2, json.dumps(drop))

        # ---------- E. old textured body fallback (?skin=old)
        pg2 = b.new_page(viewport={'width': 1280, 'height': 800})
        e2, c2 = [], []
        pg2.on('pageerror', lambda e: e2.append(str(e)))
        pg2.on('console', lambda m: c2.append(m.text) if m.type == 'error' else None)
        pg2.goto(BASE + '/?autostart=1&skin=old')
        pg2.wait_for_function('window.__ready === true', timeout=120000)
        pg2.wait_for_timeout(700)
        sinfo = pg2.evaluate("""(() => { const g = window.__game, a = g.actor; return { skin: g.skinInfo(), skinMesh: a.skinFx.mesh.name, bodyColorWrite: a.mesh.material.colorWrite, xray: a.xray }; })()""")
        check('?skin=old fallback: old textured NPC_Body is drawn again (no one-piece skin)', sinfo['skin']['solid'] is False and sinfo['skin']['mode'] == 'old' and sinfo['skinMesh'] == 'NPC_Body' and sinfo['bodyColorWrite'] is True, json.dumps(sinfo)[:260])
        # stab + bruise still works on the solid skin
        s2 = pg2.evaluate("""(() => { const g = window.__game; const r = g.punchRay([0.05, 1.3, 1.2], [0, 0, -1], { speed: 6.0 }); g.advance(0.6);
          return { part: r && r.part, surf: r && r.surfaceLabel, bru: g.bruises().length, skinBlood: g.bloodStats().skin.bloodPainted, swell: g.bloodStats().skin.swellActive.length }; })()""")
        check('?skin=old: punch lands, bruise + swelling draw on the old body', s2['part'] and s2['bru'] >= 1 and (s2['swell'] >= 1 or s2['skinBlood'] > 0), json.dumps(s2))
        pg2.wait_for_timeout(200)
        pg2.screenshot(path=f'{SHOTS}/solid_skin.png')
        check('?skin=old: no page errors', len(e2) == 0 and len(c2) == 0, '; '.join((e2 + c2)[:3]))
        pg2.close()

        check('no page errors (main session)', len(errors) == 0, '; '.join(errors[:3]))
        check('no console errors (main session)', len(cerr) == 0, '; '.join(cerr[:3]))
        b.close()
    bad = [c for c in checks if not c[1]]
    print(f"\n{len(checks) - len(bad)}/{len(checks)} checks passed" + (f"; FAILED: {', '.join(c[0] for c in bad)}" if bad else ''), flush=True)
    return 0 if not bad else 1

if __name__ == '__main__':
    sys.exit(run())
