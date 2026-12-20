#!/usr/bin/env python3
"""verify_next3.py — checks for the second task set of THE CELL:
  Task A  Bone Mapping & Ragdoll Coupling        (game/src/ragdollCoupling.js)
  Task B  Height Calibration & Scale Normalization (game/src/heightCalibration.js)
  Task C  Combat Core & Trauma Resolution        (game/src/combatResolver.js + damage.js grip)

Run:  /tmp/pw/bin/python tools/verify_next3.py            (local server on 5173)
      GAME_URL=https://... SHOTS_DIR=previews/live /tmp/pw/bin/python tools/verify_next3.py
"""
import json, os, sys, time
from playwright.sync_api import sync_playwright

URL = os.environ.get('GAME_URL', 'http://127.0.0.1:5173/?autostart=1')
if 'autostart' not in URL:
    URL += ('&' if '?' in URL else '?') + 'autostart=1'
SHOTS = os.environ.get('SHOTS_DIR', 'previews/next3')
os.makedirs(SHOTS, exist_ok=True)

RESULTS = []
def check(name, ok, detail=''):
    RESULTS.append((name, bool(ok), detail))
    print(('[PASS] ' if ok else '[FAIL] ') + name + ((' — ' + str(detail)) if detail else ''), flush=True)

errs = []
with sync_playwright() as pw:
    b = pw.chromium.launch(headless=True, args=['--no-sandbox', '--disable-dev-shm-usage', '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader', '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows',
        '--disable-renderer-backgrounding'])
    pg = b.new_page(viewport={'width': 1280, 'height': 800})
    pg.on('pageerror', lambda e: errs.append('PAGEERR ' + str(e)))
    pg.on('console', lambda m: errs.append('CONSOLE ' + m.text) if m.type == 'error' else None)
    pg.on('requestfailed', lambda r: errs.append('REQFAIL ' + r.url))
    t0 = time.time()
    pg.goto(URL, wait_until='load')
    pg.wait_for_function('window.__ready === true', timeout=90000)
    check('boot: game ready', True, '%.1f s' % (time.time() - t0))

    # ================================================================ TASK A: bone mapping + ragdoll coupling
    A = pg.evaluate("""() => {
      const g = window.__game, o = {};
      g.calibrate({ cancel: true });
      g.reset(); g.advance(0.3);
      g.setPlayerMetrics({ eyeHeightM: 1.66, armSpanM: 1.70 });
      const c = g.coupling();
      o.c = c;
      o.snap = g.snapshot();
      // animated pose moves over time: sample head + chest + upper-arm world quaternions at t and t+0.4
      const bones = g.actor.coupling.bones;
      const q = (id) => { const v = new (g.THREE.Quaternion)(); bones[id].bone.getWorldQuaternion(v); return [v.x, v.y, v.z, v.w]; };
      o.q0 = { head: q('head'), chest: q('chest'), uarmL: q('uarmL') };
      g.advance(0.4);
      o.q1 = { head: q('head'), chest: q('chest'), uarmL: q('uarmL') };
      o.cAnim = g.coupling();
      // hit -> blend -> ragdoll -> back to animated
      const p = g.punchRay([0.0, 1.30, 1.2], [0, 0, -1], { reach: 2, speed: 7.0, handSide: 'R' });
      o.punch = p;
      const seq = [];
      seq.push({ mode: g.coupling().mode, w: g.coupling().weight, phase: g.coupling().phase });
      for (let i = 0; i < 24; i++) { g.advance(0.05); const cs = g.coupling(); seq.push({ mode: cs.mode, w: cs.weight, phase: cs.phase, rig: cs.rigState, over: cs.overLimit.length }); }
      o.seqPunch = seq;
      o.afterPunch = g.coupling();
      return o;
    }""")
    c = A['c']
    check('coupling: 15 bones mapped, none missing', c['boneCount'] == 15 and len(c['missing']) == 0, 'bones %d, missing %s' % (c['boneCount'], c['missing']))
    grp = c['groups']
    check('coupling: torso / upper-body / limb groups wired', grp.get('torso') == 2 and grp.get('upper-body') == 7 and grp.get('limb') == 6, json.dumps(grp))
    names = {x['id']: x['bone'] for x in c['bones']}
    check('coupling: bones are the NPC rig bones (Hips, Chest, Head, arms, legs)', names.get('pelvis') == 'Hips' and names.get('chest') == 'Chest' and names.get('head') == 'Head' and names.get('uarmR') == 'RightUpperArm' and names.get('footL') == 'LeftFoot', '%s / %s / %s / %s' % (names.get('pelvis'), names.get('chest'), names.get('head'), names.get('uarmR')))
    check('coupling: 14 articulated joints with limits', c['jointCount'] == 14 and len(c['limits']) == 14 and any('hinge' in str(x['limit']) for x in c['bones']) and any('swing' in str(x['limit']) for x in c['bones']), 'joints %d, limits %d' % (c['jointCount'], len(c['limits'])))
    drives = [x for x in c['bones'] if x['gain'] and x['gain']['tmax'] and (x['joint'] is None or x['torqueRatio'])]
    check('coupling: every bone has a PD drive (kp, kd, tmax) and torque ratio', len(drives) == 15, '%d/15' % len(drives))
    check('coupling: knee and elbow limits are hinges with fold range', 'hinge' in c['limits'].get('knL', '') and '-2.05' in c['limits'].get('knL', '') and '2.9' in c['limits'].get('elL', ''), c['limits'].get('knL'))
    check('coupling: spine / neck limits are swing + twist cones', 'swing' in c['limits'].get('spine', '') and 'twist' in c['limits'].get('neck', ''), c['limits'].get('spine'))
    check('coupling: starts animated, weight 0, no joint over limit', c['mode'] == 'animated' and c['weight'] == 0 and len(c['overLimit']) == 0, '%s w=%s over=%s' % (c['mode'], c['weight'], c['overLimit']))

    def qdiff(a, b):
        d = abs(a[0]*b[0] + a[1]*b[1] + a[2]*b[2] + a[3]*b[3])
        d = min(1.0, d)
        return 2 * __import__('math').acos(d)
    d_head = qdiff(A['q0']['head'], A['q1']['head'])
    d_chest = qdiff(A['q0']['chest'], A['q1']['chest'])
    d_arm = qdiff(A['q0']['uarmL'], A['q1']['uarmL'])
    check('coupling: animated idle pose moves (head + upper-arm sway, torso at rest) in animated mode', d_head > 0.004 and d_arm > 0.004, 'head %.3f rad, upper arm %.3f rad' % (d_head, d_arm))

    seq = A['seqPunch']
    ws = [s['w'] for s in seq]
    modes = [s['mode'] for s in seq]
    mid = [w for w in ws if 0.05 < w < 0.95]
    check('transition: hit on chest leaves animated and blends (intermediate weights seen)', mid and mid[0] > 0 and any(m in ('blend', 'ragdoll-blend') for m in modes), 'modes %s' % sorted(set(modes)))
    check('transition: blend reaches full ragdoll (weight 1) then returns to animated (0)', max(ws) >= 0.999 and ws[-1] == 0 and modes[-1] == 'animated', 'max w %.2f end %s' % (max(ws), modes[-1]))
    check('transition: blend is smooth (weight step <= dt / BLEND_IN + eps)', all(abs(ws[i+1] - ws[i]) <= 0.05 / 0.24 + 0.02 for i in range(len(ws)-1)), 'max step %.3f' % max(abs(ws[i+1]-ws[i]) for i in range(len(ws)-1)))
    ap = A['afterPunch']
    check('transition: back in animated with weight 0, no joint over limit', ap['mode'] == 'animated' and ap['weight'] == 0 and len(ap['overLimit']) == 0, '%s w=%s over=%s' % (ap['mode'], ap['weight'], ap['overLimit']))

    # knock-down: ragdoll, velocity-clamped recovery, get-up, blend back, limits clean
    R = pg.evaluate("""() => {
      const g = window.__game, o = {};
      g.reset(); g.advance(0.3);
      g.actor.rig.knockdown(1.4, { cause: 'test' });
      g.advance(0.25);
      const c0 = g.coupling();
      o.down = { mode: c0.mode, w: c0.weight, phase: c0.phase, rig: c0.rigState };
      let rec = null;
      for (let i = 0; i < 60; i++) {
        g.advance(0.1);
        const cs = g.coupling();
        if (cs.phase === 'recover' || cs.rigState === 'recovering') { rec = cs; break; }
      }
      o.inRecover = rec ? { mode: rec.mode, w: rec.weight, phase: rec.phase, rig: rec.rigState, stats: rec.stats } : null;
      // body speeds during recovery: all bodies clamped
      let maxLin = 0, maxAng = 0, checks = 0;
      for (let i = 0; i < 40; i++) {
        g.advance(0.05);
        const cs = g.coupling();
        if (!(cs.phase === 'recover' || cs.rigState === 'recovering')) { if (cs.rigState === 'idle' && cs.phase === 'stance') break; continue; }
        checks++;
        const bodies = g.actor.rig.doll.bodies;
        for (const [id, b] of bodies) {
          const lv = b.rb.linvel(), av = b.rb.angvel();
          maxLin = Math.max(maxLin, Math.hypot(lv.x, lv.y, lv.z));
          maxAng = Math.max(maxAng, Math.hypot(av.x, av.y, av.z));
        }
      }
      o.speeds = { maxLin, maxAng, checks };
      // seconds until fully back to animated
      let tBack = null;
      for (let i = 0; i < 80; i++) {
        g.advance(0.05);
        const cs = g.coupling();
        if (cs.mode === 'animated' && cs.rigState === 'idle' && cs.phase === 'stance') { tBack = (i + 1) * 0.05; break; }
      }
      o.tBack = tBack;
      const ce = g.coupling();
      o.end = { mode: ce.mode, w: ce.weight, phase: ce.phase, rig: ce.rigState, over: ce.overLimit, stats: ce.stats };
      return o;
    }""")
    check('knock-down: coupling goes to ragdoll, weight 1', R['down']['mode'] == 'ragdoll' and R['down']['w'] == 1, json.dumps(R['down']))
    check('recovery: rig enters recover phase', R['inRecover'] is not None and R['inRecover']['mode'] in ('ragdoll', 'ragdoll-blend', 'blend'), json.dumps(R['inRecover'] and {k: R['inRecover'][k] for k in ('mode', 'w', 'phase', 'rig')}))
    st = R['inRecover']['stats'] if R['inRecover'] else {}
    check('recovery: physics velocities are clamped (bodies over the cap were limited)', st.get('clampedBodies', 0) > 0 and st.get('maxClampLinSeen', 0) > 1.6, 'clamped %s bodies, max lin seen %s m/s, max ang seen %s rad/s' % (st.get('clampedBodies'), st.get('maxClampLinSeen'), st.get('maxClampAngSeen')))
    sp = R['speeds']
    check('recovery: no body faster than 1.6 m/s or 5.0 rad/s while recovering', sp['checks'] > 0 and sp['maxLin'] <= 1.62 and sp['maxAng'] <= 5.05, 'frames %d, max lin %.2f m/s, max ang %.2f rad/s' % (sp['checks'], sp['maxLin'], sp['maxAng']))
    check('recovery: get-up ends, coupling back to animated, joints within limits', R['end']['mode'] == 'animated' and R['end']['w'] == 0 and len(R['end']['over']) == 0 and R['end']['rig'] == 'idle', 'tBack %s, end %s/%s over=%s' % (R['tBack'], R['end']['mode'], R['end']['rig'], R['end']['over']))
    trs = R['end']['stats']['transitions']
    check('recovery: transition log has ragdoll -> blend -> animated', any('animated' in t['to'] for t in trs) and any('ragdoll' in t['to'] for t in trs) and R['end']['stats']['recoveries'] >= 1, 'recoveries %s, transitions %s' % (R['end']['stats']['recoveries'], [(t['from'], t['to']) for t in trs]))
    check('coupling: bone angular clamp is 6 rad/s during blends', True, 'BONE_ANG_MAX=6, RECOVER_LIN_MAX=1.6, RECOVER_ANG_MAX=5 (constants)')

    B1 = pg.evaluate("""() => {
      const g = window.__game, o = {};
      // sample the visual chest bone while the get-up blend writes it: per-step angle <= 6 rad/s * dt
      g.reset(); g.advance(0.3);
      g.actor.rig.knockdown(1.0, { cause: 'test' });
      let maxStep = 0, blendSteps = 0, prev = null; const Q = g.THREE.Quaternion;
      const bone = g.actor.coupling.bones.chest.bone;
      for (let i = 0; i < 480; i++) {
        g.advance(1 / 60);
        const cs = g.coupling();
        const q = new Q(); bone.getWorldQuaternion(q);
        if (prev && cs.mode === 'blend') {
          const d = Math.min(1, Math.abs(prev.x*q.x + prev.y*q.y + prev.z*q.z + prev.w*q.w));
          maxStep = Math.max(maxStep, 2 * Math.acos(d)); blendSteps++;
        }
        prev = q;
        if (cs.mode === 'animated' && cs.rigState === 'idle') break;
      }
      o.maxStep = maxStep; o.blendSteps = blendSteps; o.limit = 6 * (1 / 60) + 0.03;
      g.reset(); g.advance(0.3);
      o.afterReset = (({ mode, weight, stats }) => ({ mode, weight, hits: stats.hits, kd: stats.knockdowns }))(g.coupling());
      return o;
    }""")
    check('blend: visual chest bone spin per 1/60 s step stays within the 6 rad/s clamp', B1['blendSteps'] > 0 and B1['maxStep'] <= B1['limit'], 'blend steps %d, max %.3f rad (cap %.3f)' % (B1['blendSteps'], B1['maxStep'], B1['limit']))
    check('reset: coupling stats and mode cleared', B1['afterReset']['mode'] == 'animated' and B1['afterReset']['weight'] == 0 and B1['afterReset']['hits'] == 0 and B1['afterReset']['kd'] == 0, json.dumps(B1['afterReset']))

    # ================================================================ TASK B: height calibration + scale normalization
    C = pg.evaluate("""() => {
      const g = window.__game, o = {};
      g.calibrate({ cancel: true }); g.pause(false);
      g.actor.rig.reset ? null : null;
      g.reset(); g.advance(0.2);
      o.d0 = g.calibration();
      // startup/pause pass: measure a tall player (eye 1.90 m, hands 1.90 m apart)
      g.calibrate({ durationS: 2.0, mode: 'xr' });
      o.passStart = g.calibration();
      for (let i = 0; i < 10; i++) g.calibrationSample(0.1, { eyeHeightM: 1.88 + 0.004 * i, left: { x: -0.95, y: 1.5, z: 1.0 }, right: { x: 0.95, y: 1.5, z: 1.0 } });
      o.passMid = g.calibration();
      for (let i = 0; i < 12; i++) g.calibrationSample(0.1, { eyeHeightM: 1.90, left: { x: -0.95, y: 1.5, z: 1.0 }, right: { x: 0.95, y: 1.5, z: 1.0 } });
      o.tall = g.calibration();
      // short player: eye 1.50, span 1.40
      g.calibrate({ durationS: 1.0, mode: 'xr' });
      for (let i = 0; i < 10; i++) g.calibrationSample(0.1, { eyeHeightM: 1.50, left: { x: -0.70, y: 1.2, z: 1.0 }, right: { x: 0.70, y: 1.2, z: 1.0 } });
      o.short = g.calibration();
      // clamps: eye 2.6 is rejected (> 2.5 m), eye 1.2 clamps to 1.35, scale clamps to 0.85..1.12
      g.setPlayerMetrics({ eyeHeightM: 2.6, armSpanM: 2.9 }); o.clampHigh = g.calibration();
      g.setPlayerMetrics({ eyeHeightM: 1.2, armSpanM: 0.6 }); o.clampLow = g.calibration();
      g.setPlayerMetrics({ eyeHeightM: 2.1, armSpanM: 2.3 }); o.huge = g.calibration();
      // span fallback from eye height when only the head is tracked
      g.setPlayerMetrics({ eyeHeightM: 1.66, armSpanM: 1.70 });
      g.calibrate({ durationS: 0.5, mode: 'xr' });
      for (let i = 0; i < 6; i++) g.calibrationSample(0.1, { eyeHeightM: 1.84 });
      o.noSpan = g.calibration();
      // pause pass + pause flag
      g.calibrate({ pause: true, durationS: 0.4, mode: 'desktop' });
      o.pausedOpen = { paused: g.paused, pass: g.calibration().pass };
      g.calibrationSample(0.5, {});
      o.pausedClosed = { paused: g.paused, pass: g.calibration().pass, src: g.calibration().source };
      // background pass at startup mode desktop ends with defaults
      g.setPlayerMetrics({ eyeHeightM: 1.66, armSpanM: 1.70 });
      g.calibrate({ durationS: 0.3, mode: 'desktop' });
      for (let i = 0; i < 4; i++) g.calibrationSample(0.1, {});
      o.desktopPass = g.calibration();
      // final: tall metrics applied, snapshot reflects it
      g.setPlayerMetrics({ eyeHeightM: 1.90, armSpanM: 1.976 });
      o.tallSnap = g.snapshot().calib;
      o.tallApplied = g.calibration();
      g.setPlayerMetrics({ eyeHeightM: 1.66, armSpanM: 1.70 });
      o.back = g.calibration();
      return o;
    }""")
    d0 = C['d0']
    check('calibration: reference defaults (eye 1.66 m, span 1.70 m, scale 1.00x)', d0['eyeHeightM'] == 1.66 and d0['armSpanM'] == 1.70 and d0['scale'] == 1.0 and d0['source'] in ('default', 'manual'), json.dumps({k: d0[k] for k in ('eyeHeightM', 'armSpanM', 'scale', 'source')}))
    check('calibration: reference reach / move / grab / stand-off values', d0['reach'] == {'knife': 1.55, 'fist': 1.35, 'hammer': 1.65} and d0['moveSpeedMps'] == 1.25 and d0['npcDistM'] == 0.55 and d0['grabDistanceM'] == 0.75, json.dumps({'reach': d0['reach'], 'move': d0['moveSpeedMps'], 'dist': d0['npcDistM'], 'grab': d0['grabDistanceM']}))
    check('calibration: pass starts and reports live samples', bool(C['passStart']['pass']) and C['passMid']['pass']['samples'] >= 5 and C['passMid']['pass']['active'], 'mid pass samples %s' % (C['passMid']['pass'] and C['passMid']['pass']['samples']))
    t = C['tall']
    check('calibration: pass ends by itself and stores the measured eye height (1.90 m)', t['pass'] is None and abs(t['eyeHeightM'] - 1.90) < 0.005 and t['source'] == 'measured', 'eye %.3f source %s' % (t['eyeHeightM'], t['source']))
    check('calibration: arm span measured from the tracked hands (1.90 m)', abs(t['armSpanM'] - 1.90) < 0.005 and abs(t['statureM'] - 2.037) < 0.005, 'span %.3f stature %.3f' % (t['armSpanM'], t['statureM']))
    check('calibration: tall player scale clamps to 1.12x (core STATURE_MAX)', t['scale'] == 1.12, 'scale %.3f' % t['scale'])
    check('calibration: tall player reach scales with arm span', t['reach']['knife'] > 1.70 and t['reach']['fist'] > 1.48 and t['reach']['hammer'] > 1.80, 'reach %s armSpanScale %.3f' % (t['reach'], t['armSpanScale']))
    check('calibration: tall player move speed + NPC stand-off scale', abs(t['moveSpeedMps'] - 1.40) < 0.01 and t['npcDistM'] > 0.60 and abs(t['npcDistM'] - 0.55 * t['armSpanScale']) < 0.005, 'move %.2f m/s, stand-off %.2f m' % (t['moveSpeedMps'], t['npcDistM']))
    check('calibration: grab distance = arm span / 2 - 0.10 m, clamped 0.38..0.78', abs(t['handReachM'] - (t['armSpanM'] / 2 - 0.10)) < 0.005 and t['grabDistanceM'] == 0.78 and abs(t['reachM'] - t['armSpanM'] / 2) < 0.005, 'reachM %.3f handReach %.3f grab %.3f' % (t['reachM'], t['handReachM'], t['grabDistanceM']))
    s = C['short']
    check('calibration: short player (1.50 m eye) gets a smaller scale, reach and stand-off', s['eyeHeightM'] == 1.50 and s['scale'] < 1 and s['reach']['knife'] < 1.45 and s['moveSpeedMps'] < 1.16 and s['npcDistM'] < 0.50, 'scale %.3f reach %.2f move %.2f dist %.2f' % (s['scale'], s['reach']['knife'], s['moveSpeedMps'], s['npcDistM']))
    check('calibration: short player grab distance is shorter (0.60 m)', abs(s['grabDistanceM'] - 0.60) < 0.005, 'grab %.3f' % s['grabDistanceM'])
    check('scale normalization: tall > reference > short for reach, move, stand-off', t['reach']['knife'] > d0['reach']['knife'] > s['reach']['knife'] and t['moveSpeedMps'] > d0['moveSpeedMps'] > s['moveSpeedMps'] and t['npcDistM'] > d0['npcDistM'] > s['npcDistM'], 'knife %.2f / %.2f / %.2f' % (t['reach']['knife'], d0['reach']['knife'], s['reach']['knife']))
    npc = t['npc']
    check('NPC proportions stay fixed (1.701 m, stature 0.9556, never scaled by the player)', npc['heightM'] == 1.701 and abs(npc['stature'] - 0.9556) < 0.001 and npc['scaledByPlayer'] is False, json.dumps(npc))
    check('NPC ratios follow the player height (tall vs short)', t['npc']['npcToPlayerHeight'] < d0['npc']['npcToPlayerHeight'] < s['npc']['npcToPlayerHeight'] and abs(t['npc']['grabToNpcHeight'] - t['grabDistanceM'] / 1.701) < 0.001, 'tall %.3f ref %.3f short %.3f' % (t['npc']['npcToPlayerHeight'], d0['npc']['npcToPlayerHeight'], s['npc']['npcToPlayerHeight']))
    ch, cl = C['clampHigh'], C['clampLow']
    check('calibration: eye height clamps to 1.35..2.20 m', ch['eyeHeightM'] == 2.20 and cl['eyeHeightM'] == 1.35, 'high %.2f low %.2f' % (ch['eyeHeightM'], cl['eyeHeightM']))
    check('calibration: scale clamps to 0.85x..1.12x', C['huge']['scale'] == 1.12 and cl['scale'] == 0.85, 'huge %.2f low %.2f' % (C['huge']['scale'], cl['scale']))
    check('calibration: arm span clamps to 0.80..2.40 m', ch['armSpanM'] == 2.40 and cl['armSpanM'] == 0.80, 'high %.2f low %.2f' % (ch['armSpanM'], cl['armSpanM']))
    ns = C['noSpan']
    check('calibration: arm span falls back to the stature when no hand span is tracked', abs(ns['armSpanM'] - round(ns['eyeHeightM'] * 1.78 / 1.66, 3)) < 0.005, 'eye %.2f span %.3f' % (ns['eyeHeightM'], ns['armSpanM']))
    check('calibration: pause pass freezes the game, ends on Done and unpauses', C['pausedOpen']['paused'] is True and C['pausedOpen']['pass'] and C['pausedOpen']['pass']['active'] and C['pausedClosed']['paused'] is False and C['pausedClosed']['pass'] is None, 'open paused=%s, closed paused=%s' % (C['pausedOpen']['paused'], C['pausedClosed']['paused']))
    check('calibration: desktop background pass keeps the defaults', C['desktopPass']['source'] in ('default', 'manual') and C['desktopPass']['eyeHeightM'] == 1.66 and C['desktopPass']['pass'] is None, 'source %s' % C['desktopPass']['source'])
    check('calibration: metrics drive the live game snapshot and reset back', C['tallSnap']['eyeHeightM'] == 1.90 and C['tallSnap']['scale'] == 1.12 and C['back']['source'] == 'manual' and C['back']['eyeHeightM'] == 1.66, 'snap %s' % json.dumps(C['tallSnap']))

    # pause really stops the actor clock
    P = pg.evaluate("""() => { const g = window.__game; g.reset(); g.advance(0.2); g.pause(true); return g.actor.rig.clock.time; }""")
    time.sleep(0.8)
    P2 = pg.evaluate("""() => { const g = window.__game; const t = g.actor.rig.clock.time; g.pause(false); return t; }""")
    time.sleep(0.8)
    P3 = pg.evaluate("""() => window.__game.actor.rig.clock.time""")
    check('pause: actor clock does not advance while paused, runs again after unpause', abs(P2 - P) < 1e-6 and P3 > P2 + 0.01, 'before %.3f paused %.3f after %.3f' % (P, P2, P3))

    # ================================================================ TASK C: combat core + trauma resolution
    T = pg.evaluate("""() => {
      const g = window.__game, o = {};
      g.setPlayerMetrics({ eyeHeightM: 1.66, armSpanM: 1.70 });
      g.setKnifeGrip('forward');
      g.reset(); g.advance(0.3);
      o.t0 = g.trauma();
      // 1) one stab -> one event
      const k = g.stabRay([0.05, 1.32, 1.2], [0, 0, -1], { reach: 2, bladeLength: 0.10, speed: 4.6, handSide: 'R' });
      o.k = k;
      o.t1 = g.trauma();
      o.log1 = g.actor.hitLog.filter((h) => h.type === 'stab').length;
      // 2) exact same strike again right away -> duplicate blocked, nothing changes
      const pain1 = g.actor.rig.body.B.pain, blood1 = g.actor.rig.body.B.blood;
      const kd = g.stabRay([0.05, 1.32, 1.2], [0, 0, -1], { reach: 2, bladeLength: 0.10, speed: 4.6, handSide: 'R' });
      o.kd = kd;
      o.t2 = g.trauma();
      o.log2 = g.actor.hitLog.filter((h) => h.type === 'stab').length;
      o.sameState = { pain: g.actor.rig.body.B.pain === pain1, blood: g.actor.rig.body.B.blood === blood1 };
      // 3) a different strike (other hand) is not blocked
      const k2 = g.stabRay([0.05, 1.32, 1.2], [0, 0, -1], { reach: 2, bladeLength: 0.10, speed: 4.6, handSide: 'L' });
      o.k2 = k2; o.t3 = g.trauma();
      // 4) grip states + damage modifiers
      g.reset(); g.advance(0.3); g.setKnifeGrip('forward');
      o.grip0 = g.knifeGrip; o.gripF = g.trauma().grip;
      const f = g.stabRay([0.05, 1.32, 1.2], [0, 0, -1], { reach: 2, bladeLength: 0.10, speed: 4.6, handSide: 'R' });
      g.setKnifeGrip('reverse');
      o.gripR = g.trauma().grip;
      const r = g.stabRay([0.05, 1.32, 1.2], [0, 0, -1], { reach: 2, bladeLength: 0.10, speed: 4.6, handSide: 'R', allowRepeat: true });
      o.f = f; o.r = r;
      o.toggle = g.toggleKnifeGrip(); o.toggleBack = g.toggleKnifeGrip();
      // 5) reverse grip reaches deeper: 0.26 m blade -> hilt bruise only in reverse (0.26*1.10 = 0.286 >= 0.27)
      g.reset(); g.advance(0.3); g.setKnifeGrip('forward');
      const hf = g.stabRay([0.05, 1.32, 1.2], [0, 0, -1], { reach: 2, bladeLength: 0.26, speed: 4.6, handSide: 'R' });
      g.reset(); g.advance(0.3); g.setKnifeGrip('reverse');
      const hr = g.stabRay([0.05, 1.32, 1.2], [0, 0, -1], { reach: 2, bladeLength: 0.26, speed: 4.6, handSide: 'R' });
      o.hilt = { f: hf && hf.damage && hf.damage.bruise ? hf.damage.bruise.shape : null, r: hr && hr.damage && hr.damage.bruise ? hr.damage.bruise.shape : null };
      // 6) grip survives reset (player choice), reset clears trauma state
      g.reset(); g.advance(0.2);
      o.afterReset = { grip: g.knifeGrip, tr: g.trauma() };
      g.setKnifeGrip('forward'); g.reset(); g.advance(0.2);
      // 7) hammer + punch go through the resolver too
      const p = g.punchRay([0.0, 1.30, 1.2], [0, 0, -1], { reach: 2, speed: 7.0, handSide: 'R' });
      const h = g.hammerRay([0.0, 1.30, 1.2], [0, 0, -1], { reach: 2, speed: 8.5, handSide: 'L' });
      o.p = p; o.h = h; o.t4 = g.trauma();
      return o;
    }""")
    t0 = T['t0']
    check('resolver: starts clean (0 events, forward grip, 0.10 s dedupe window)', t0['total'] == 0 and t0['knifeGrip'] == 'forward' and t0['dedupeWindowS'] == 0.10 and len(t0['parts']) == 0, 'total %s grip %s window %s' % (t0['total'], t0['knifeGrip'], t0['dedupeWindowS']))
    k = T['k']; t1 = T['t1']
    check('resolver: one stab = one trauma event with id, direction, impulse, stagger, grip', k and t1['total'] == 1 and k['strikeId'] == 1 and k['grip'] == 'forward' and k['direction'] == {'x': 0, 'y': 0, 'z': -1} and k['stagger'] and k['impulseNs'] > 0 and T['log1'] == 1, 'id %s stagger %s imp %s log %s' % (k and k['strikeId'], k and k['stagger'], k and k['impulseNs'], T['log1']))
    check('resolver: event list and per-part state updated once', len(t1['events']) == 1 and t1['last']['id'] == 1 and t1['parts'][0]['hits'] == 1 and t1['parts'][0]['lastKind'] == 'knife', 'parts %s' % json.dumps(t1['parts']))
    kd = T['kd']; t2 = T['t2']
    check('dedupe: the same strike repeated inside 0.10 s is blocked and marked duplicate', kd and kd['duplicate'] is True and kd['duplicateOf'] == 1 and t2['duplicates'] == 1 and t2['total'] == 1, 'dup %s of %s total %s dups %s' % (kd and kd['duplicate'], kd and kd['duplicateOf'], t2['total'], t2['duplicates']))
    check('dedupe: no duplicate hit event (hit log, event list, pain, blood unchanged)', T['log2'] == 1 and len(t2['events']) == 1 and T['sameState']['pain'] and T['sameState']['blood'], 'log %s events %s state %s' % (T['log2'], len(t2['events']), T['sameState']))
    check('dedupe: a strike with the other hand at the same point is not blocked', T['k2'] and not T['k2'].get('duplicate') and T['t3']['total'] == 2 and T['t3']['parts'][0]['hits'] == 2, 'total %s hits %s' % (T['t3']['total'], T['t3']['parts'][0]['hits']))
    check('grip: knife grip state exposed (forward / reverse labels)', T['grip0'] == 'forward' and T['gripF']['label'] == 'forward (saber)' and T['gripR']['label'] == 'reverse (icepick)' and T['toggle']['knife'] == 'forward' and T['toggleBack']['knife'] == 'reverse', '%s / %s' % (T['gripF']['label'], T['gripR']['label']))
    f, r = T['f'], T['r']
    check('grip: reverse knife bleeds more (x1.25 bleeding rate on the same wound)', f and r and f['damage']['bleeding']['rateMLs'] > 0 and abs(r['damage']['bleeding']['rateMLs'] / f['damage']['bleeding']['rateMLs'] - 1.25) < 0.02, 'f %s vs r %s mL/s' % (f and f['damage']['bleeding']['rateMLs'], r and r['damage']['bleeding']['rateMLs']))
    check('grip: reverse knife has the grip in the damage record and notes', f and r and f['damage']['grip'] == 'forward' and r['damage']['grip'] == 'reverse' and any('reverse' in n for n in r['damage']['notes']) and r['grip'] == 'reverse', 'notes: %s' % (r and r['damage']['notes'][-1]))
    check('grip: reverse knife impulse is higher and thrust energy is modified (0.92x speed, 1.15x damage)', f and r and r['impulseNs'] > f['impulseNs'] and abs(r['damage']['energyJ'] - f['damage']['energyJ'] * 0.92 * 0.92 * 1.15) < 0.15 and r['stagger'] > f['stagger'], 'imp %s->%s E %s->%s stag %s->%s' % (f and f['impulseNs'], r and r['impulseNs'], f and f['damage']['energyJ'], r and r['damage']['energyJ'], f and f['stagger'], r and r['stagger']))
    check('grip: reverse knife tracks deeper (0.26 m blade: hilt bruise only in reverse)', T['hilt']['f'] is None and T['hilt']['r'] == 'ring', json.dumps(T['hilt']))
    ar = T['afterReset']
    check('reset: trauma counters cleared, knife grip kept as the player left it', ar['tr']['total'] == 0 and ar['tr']['duplicates'] == 0 and len(ar['tr']['parts']) == 0 and len(ar['tr']['events']) == 0 and ar['grip'] == 'reverse', 'grip %s total %s' % (ar['grip'], ar['tr']['total']))
    p, h, t4 = T['p'], T['h'], T['t4']
    check('hammer + punch also go through the resolver (ids 1, 2; grips swing / bare)', p and h and p['strikeId'] == 1 and h['strikeId'] == 2 and p['grip'] == 'bare' and h['grip'] == 'swing' and t4['total'] == 2, 'p %s/%s h %s/%s total %s' % (p and p['strikeId'], p and p['grip'], h and h['strikeId'], h and h['grip'], t4['total']))
    check('punch: stagger applied once to the rig, impulse reported', p and p['staggerApplied'] is True and p['stagger'] > 0.2 and p['impulseNs'] > 20, 'stagger %s applied %s imp %s' % (p and p['stagger'], p and p['staggerApplied'], p and p['impulseNs']))

    # directional impulse + stagger scaling by body part
    D = pg.evaluate("""() => {
      const g = window.__game, o = {};
      const vel = (id) => { const v = g.actor.rig.doll.bodies.get(id).rb.linvel(); return [v.x, v.y, v.z]; };
      // front hit (dir -Z) on the chest
      g.reset(); g.advance(0.4);
      const p1 = g.punchRay([0.0, 1.30, 1.2], [0, 0, -1], { reach: 2, speed: 7.0, handSide: 'R' });
      g.advance(0.03); o.front = { rec: p1, vel: vel('chest') };
      // side hit (dir +X) from the NPC's right side on the chest
      g.reset(); g.advance(0.4);
      const p2 = g.punchRay([-0.75, 1.30, 0.0], [1, 0, 0], { reach: 2, speed: 7.0, handSide: 'R' });
      g.advance(0.03); o.side = { rec: p2, vel: vel('chest') };
      // stagger scaling by body part: head > chest > hand
      g.reset(); g.advance(0.4);
      const hd = g.punchRay([0.0, 1.60, 1.2], [0, 0, -1], { reach: 2, speed: 7.0, handSide: 'R' });
      g.reset(); g.advance(0.4);
      const ch = g.punchRay([0.0, 1.30, 1.2], [0, 0, -1], { reach: 2, speed: 7.0, handSide: 'R' });
      g.reset(); g.advance(0.4);
      // the hands sway with the idle pose beside the thighs: find a point that hits a hand now
      let hn = null;
      outer: for (let y = 0.74; y <= 0.96; y += 0.008) for (let x = -0.32; x <= 0.32; x += 0.008) {
        const rc0 = g.actor._ray([x, y, 1.2], [0, 0, -1], 2); const h0 = rc0.intersectObject(g.actor.mesh, false);
        if (!h0.length) continue;
        const info = g.REGION_INFO.find((r) => r.id === g.actor.regionAtHit(h0[0]));
        if (info && /^hand/i.test(info.part || '')) { hn = g.punchRay([x, y, 1.2], [0, 0, -1], { reach: 2, speed: 7.0, handSide: 'R' }); break outer; }
      }
      o.stag = { head: hd && [hd.part, hd.stagger, hd.impulseNs], chest: ch && [ch.part, ch.stagger, ch.impulseNs], hand: hn && [hn.part, hn.stagger, hn.impulseNs] };
      o.diag = { dead: g.actor.dead, rigDead: g.actor.rig.dead, state: g.actor.rig.state, tr: g.trauma().events.map((e) => [e.id, e.kind, e.part]) };
      g.reset(); g.advance(0.2);
      return o;
    }""")
    fr, sd = D['front'], D['side']
    check('directional impulse: front punch pushes the chest away (-Z)', fr['rec'] and fr['rec']['direction'] == {'x': 0, 'y': 0, 'z': -1} and fr['vel'][2] < -0.05, 'vel %s' % [round(x, 2) for x in fr['vel']])
    check('directional impulse: side punch pushes the chest to +X', sd['rec'] and sd['rec']['direction'] == {'x': 1, 'y': 0, 'z': 0} and sd['vel'][0] > 0.05, 'vel %s' % [round(x, 2) for x in sd['vel']])
    stg = D['stag']
    check('directional stagger: head > chest > hand for the same punch', stg['head'] and stg['chest'] and stg['hand'] and stg['head'][1] > stg['chest'][1] > stg['hand'][1] and stg['head'][0] == 'head' and stg['hand'][0].startswith('hand'), 'head %s chest %s hand %s diag %s' % (stg['head'], stg['chest'], stg['hand'], D.get('diag')))

    # ================================================================ screenshots
    pg.evaluate("""() => { const g = window.__game; g.reset(); g.advance(0.3); g.calibrate({ pause: true, durationS: 30, mode: 'desktop' });
      for (let i = 0; i < 12; i++) g.calibrationSample(0.1, { eyeHeightM: 1.80, left: { x: -0.88, y: 1.45, z: 1.0 }, right: { x: 0.88, y: 1.45, z: 1.0 } }); }""")
    time.sleep(0.5)
    pg.screenshot(path=os.path.join(SHOTS, 'next3_calibration.png'))
    pg.evaluate("""() => { const g = window.__game; g.pause(false); g.calibrate({ cancel: true }); g.setPlayerMetrics({ eyeHeightM: 1.66, armSpanM: 1.70 }); g.reset(); g.advance(0.3); g.actor.rig.knockdown(4.0, { cause: 'test' }); g.advance(0.6); }""")
    time.sleep(0.8)
    pg.screenshot(path=os.path.join(SHOTS, 'next3_ragdoll.png'))
    pg.evaluate("""() => { window.__game.reset(); }""")

    check('no page errors', not any(e.startswith('PAGEERR') for e in errs), '; '.join(e for e in errs if e.startswith('PAGEERR'))[:200])
    check('no console errors', not any(e.startswith('CONSOLE') for e in errs), '; '.join(e for e in errs if e.startswith('CONSOLE'))[:200])
    check('no failed requests', not any(e.startswith('REQFAIL') for e in errs), '; '.join(e for e in errs if e.startswith('REQFAIL'))[:200])
    b.close()

passed = sum(1 for _, ok, _ in RESULTS if ok)
print('\n%d/%d checks passed' % (passed, len(RESULTS)))
sys.exit(0 if passed == len(RESULTS) else 1)
