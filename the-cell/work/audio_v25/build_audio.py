#!/usr/bin/env python3
"""audio_v25/build_audio.py - build the v25 sound bank (real recordings + supplied vocal clips).

Inputs : the-cell/work/audio_v25/{src,voice_raw}
Outputs: the-cell/game/assets/audio/{sfx/*.wav, voice/*.mp3, manifest.json, CREDITS.md}

  * voice clips: trim digital silence, match loudness (active RMS -18 dBFS, soft limiter at -1 dBFS),
    split the two long choking recordings into natural short takes at their pauses.
  * sfx clips  : cut one-shots from the source recordings, short fades, peak -1 dBFS, 44.1 kHz mono WAV.
  * manifest   : bank lists, layered recipes (gain / playback-rate jitter / delay) and vocal gains.
Run: python3 the-cell/work/audio_v25/build_audio.py   (needs numpy + imageio-ffmpeg installed)
"""
import glob
import json
import os
import subprocess
import sys
import wave

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..', '..', '..'))
OUT = os.path.join(ROOT, 'the-cell', 'game', 'assets', 'audio')
SR = 44100
FF = (glob.glob('/tmp/pyimg/imageio_ffmpeg/binaries/ffmpeg-*') + glob.glob('/usr/bin/ffmpeg'))[0]

VOICE_CATS = ['slap', 'head_light', 'head_hard', 'body_hard', 'body_soft', 'stab', 'ribs', 'limb',
              'picked_up', 'grabbed_injured', 'severed', 'choked']
VOCAL_GAIN = {'slap': 0.92, 'head_light': 0.9, 'head_hard': 1.05, 'body_hard': 1.05, 'body_soft': 0.82,
              'stab': 1.05, 'ribs': 1.05, 'limb': 1.05, 'picked_up': 0.92, 'grabbed_injured': 1.0,
              'severed': 1.08, 'choked': 0.95}


def decode(path, sr=SR, start=None, dur=None):
    cmd = [FF, '-v', 'error']
    if start is not None:
        cmd += ['-ss', f'{start:.4f}']
    cmd += ['-i', path]
    if dur is not None:
        cmd += ['-t', f'{dur:.4f}']
    cmd += ['-ac', '1', '-ar', str(sr), '-f', 'f32le', '-']
    raw = subprocess.run(cmd, capture_output=True).stdout
    return np.frombuffer(raw, dtype=np.float32).astype(np.float64)


def db(x):
    return 20.0 * np.log10(max(1e-9, float(x)))


def envelope(x, sr, hop_s=0.01):
    hop = int(sr * hop_s)
    n = len(x) // hop
    return np.sqrt(np.mean(x[:n * hop].reshape(n, hop) ** 2, axis=1) + 1e-14)


def feats(x):
    peak = float(np.max(np.abs(x))) if len(x) else 0.0
    rms = float(np.sqrt(np.mean(x * x))) if len(x) else 0.0
    n = min(len(x), SR)
    sp = np.abs(np.fft.rfft(x[:n] * np.hanning(n))) if n else np.zeros(1)
    f = np.fft.rfftfreq(n, 1 / SR) if n else np.zeros(1)
    e = sp * sp + 1e-12
    cent = float((f * e).sum() / e.sum())
    return dict(dur=round(len(x) / SR, 3), peak=round(db(peak), 1), rms=round(db(rms), 1), cent=round(cent))


# ------------------------------------------------------------------ voice clips
def build_voice():
    outdir = os.path.join(OUT, 'voice')
    os.makedirs(outdir, exist_ok=True)
    for old in glob.glob(os.path.join(outdir, '*.mp3')):
        os.remove(old)
    rawdir = os.path.join(HERE, 'voice_raw')
    manifest = {c: [] for c in VOICE_CATS}
    report = []
    for src in sorted(glob.glob(os.path.join(rawdir, '*.mp3'))):
        base = os.path.basename(src)[:-4]
        cat = base.rsplit('_', 1)[0]
        if cat not in manifest:
            print('skip unknown voice', base)
            continue
        x = decode(src, sr=48000)
        env = envelope(x, 48000)
        edb = 20 * np.log10(env + 1e-9)
        p95 = float(np.percentile(edb, 95))
        hi = max(p95 - 30.0, -62.0)
        act = np.where(edb > hi)[0]
        if len(act) < 2:
            print('EMPTY voice', base)
            continue
        a, b = act[0], act[-1] + 1
        dur = len(x) / 48000.0
        # choking takes are long gag/pressure sequences: cut at the quietest pause near 1/3 and 2/3
        if cat == 'choked' and (b - a) * 0.01 > 4.0:
            cuts = [a]
            span = b - a
            for frac in (0.36, 0.68):
                c0 = a + int(span * frac)
                lo, hi2 = max(a + 20, c0 - 60), min(b - 20, c0 + 60)
                c = lo + int(np.argmin(edb[lo:hi2]))
                cuts.append(c)
            cuts.append(b)
            parts = [(cuts[i], cuts[i + 1]) for i in range(len(cuts) - 1)]
            parts = [p for p in parts if (p[1] - p[0]) * 0.01 >= 0.8]
        else:
            parts = [(a, b)]
        idx = base.rsplit('_', 1)[1]
        for k, (pa, pb) in enumerate(parts, 1):
            name = f'{cat}_{idx}{chr(96 + k)}' if len(parts) > 1 else f'{cat}_{idx}'
            t0 = max(0.0, pa * 0.01 - 0.05)
            t1 = min(dur - 0.005, pb * 0.01 + 0.22)
            seg_env = edb[pa:pb]
            voiced = seg_env[seg_env > p95 - 24]
            arms = float(np.sqrt(np.mean(10 ** (voiced / 10)))) if len(voiced) else 10 ** (p95 / 20)
            gain = -18.0 - db(arms)
            gain = max(-14.0, min(28.0, gain))
            length = t1 - t0
            fout = max(0.0, length - min(0.09, length * 0.35))
            af = (f'highpass=f=70,volume={gain:.2f}dB,'
                  f'alimiter=limit=0.89:attack=2:release=50:level=disabled,'
                  f'afade=t=in:st=0:d=0.008,afade=t=out:st={fout:.3f}:d={max(0.02, length - fout):.3f}')
            dst = os.path.join(outdir, name + '.mp3')
            subprocess.run([FF, '-v', 'error', '-y', '-ss', f'{t0:.3f}', '-t', f'{length:.3f}', '-i', src,
                            '-af', af, '-ac', '1', '-ar', '48000', '-c:a', 'libmp3lame', '-b:a', '128k', dst], check=True)
            y = decode(dst, sr=48000)
            e2 = envelope(y, 48000)
            ar = np.sqrt(np.mean(e2[e2 > 10 ** (-36 / 20)] ** 2)) if len(e2) else 0
            report.append((name, len(y) / 48000, db(np.max(np.abs(y))), db(ar), gain))
            manifest[cat].append(f'voice/{name}.mp3')
    for r in report:
        print(f'{r[0]:22s} dur {r[1]:5.2f}s peak {r[2]:6.1f} activeRMS {r[3]:6.1f} (gain {r[4]:+5.1f} dB)')
    print('voice clips:', len(report))
    return manifest


# ------------------------------------------------------------------ sfx one-shots
SFX = {
    # name: (source relative to HERE/src, start s, length s, fade-out s)
    # Kinoton "Face Punch, Body Impact, 4x" (Freesound 503277, CC0)
    'punch_a': ('fs/kinoton_503277_2247456-hq.mp3', 0.30, 0.60, 0.20),
    'punch_b': ('fs/kinoton_503277_2247456-hq.mp3', 1.86, 0.60, 0.20),
    'punch_c': ('fs/kinoton_503277_2247456-hq.mp3', 3.41, 0.60, 0.20),
    'punch_d': ('fs/kinoton_503277_2247456-hq.mp3', 5.05, 0.66, 0.22),
    # Kinoton "Power Kick, Body Impact, 7x" (Freesound 586841, CC0)
    'power_a': ('fs/kinoton_586841_2247456-hq.mp3', 0.51, 0.58, 0.18),
    'power_b': ('fs/kinoton_586841_2247456-hq.mp3', 2.54, 0.55, 0.18),
    'power_c': ('fs/kinoton_586841_2247456-hq.mp3', 8.52, 0.58, 0.18),
    'power_d': ('fs/kinoton_586841_2247456-hq.mp3', 12.54, 0.58, 0.18),
    # bright smack / crack layers
    'smack_a': ('fs/269233.mp3', 0.00, 0.40, 0.14),                  # Freesound 269233 Punch (1), CC0
    'smack_b': ('mixkit/2165.wav', 0.00, 0.34, 0.14),                # Mixkit 2165 Short punch in the face
    'smack_c': ('mixkit/2053.wav', 0.05, 0.55, 0.20),                # Mixkit 2053 Punch with boxing gloves
    'smack_d': ('mixkit/2055.wav', 0.05, 0.55, 0.20),                # Mixkit 2055 Boxer getting hit
    'punch_hand_a': ('fs/665239.mp3', 0.66, 0.45, 0.16),             # Freesound 665239 slaps/punches (raw, CC0)
    'punch_hand_b': ('fs/665239.mp3', 2.88, 0.45, 0.16),
    # heavy body layers
    'heavy_a': ('mixkit/2143.wav', 0.00, 0.50, 0.18),                # Mixkit 2143 Hard and quick punch
    'heavy_b': ('mixkit/2155_preview.mp3', 0.04, 0.74, 0.24),        # Mixkit 2155 Impact of a strong punch
    'heavy_c': ('vinish/punch_heavy.wav', 0.00, 0.75, 0.22),         # vinish Punch - Heavy Hook (CC BY 4.0)
    'kick_a': ('vinish/kick_body.wav', 0.00, 0.71, 0.22),            # vinish Punch - Body Kick
    'jab_a': ('vinish/punch_jab.wav', 0.00, 0.58, 0.18),             # vinish Punch - Quick Jab
    'body_a': ('vinish/punch_hit.wav', 0.00, 0.36, 0.12),            # vinish Punch - Body Hit
    # bassy body blows / falls: CLARKS Punch Hits (Freesound 369324, CC0)
    'body_b': ('fs/369324.mp3', 7.20, 0.28, 0.10),
    'body_c': ('fs/369324.mp3', 8.92, 0.46, 0.16),
    'body_d': ('fs/369324.mp3', 11.46, 0.52, 0.18),
    'body_e': ('fs/369324.mp3', 16.93, 0.64, 0.22),
    'body_f': ('fs/369324.mp3', 44.03, 0.44, 0.16),
    'body_g': ('fs/369324.mp3', 47.55, 0.72, 0.24),
    # slaps
    'slap_a': ('fs/665239.mp3', 6.13, 0.42, 0.14),                   # Freesound 665239 (bright slap takes)
    'slap_b': ('fs/665239.mp3', 7.84, 0.40, 0.14),
    'slap_c': ('fs/665239.mp3', 4.26, 0.52, 0.18),
    'slap_d': ('vinish/punch_slap.wav', 0.00, 0.25, 0.08),           # vinish Punch - Slap
    'slap_e': ('mixkit/2167.wav', 0.07, 0.36, 0.14),                 # Mixkit 2167 Short slap or clap
    # slams / body falls
    'slam_a': ('fs/454221.mp3', 0.56, 0.86, 0.26),                   # Freesound 454221 wrestler fall on mat, CC0
    'slam_b': ('fs/454221.mp3', 13.25, 0.86, 0.26),
    'slam_c': ('fs/454221.mp3', 25.78, 0.86, 0.26),
    'slam_d': ('fs/454221.mp3', 32.43, 0.86, 0.26),
    'slam_e': ('fs/454221.mp3', 38.37, 0.86, 0.26),
    'fall_a': ('fs/673424.mp3', 1.05, 0.98, 0.30),                   # Freesound 673424 adult body hits floor, CC0
    'fall_b': ('vinish/body_fall.wav', 0.00, 1.05, 0.30),            # vinish Impact - Body Fall
    'fall_c': ('mixkit/757.wav', 0.02, 0.92, 0.28),                  # Mixkit 757 Falling hit
    'ground_a': ('vinish/impact_ground.wav', 0.00, 1.30, 0.40),      # vinish Impact - Ground Slam
    'fall_d': ('mixkit/2498.wav', 0.10, 0.56, 0.18),                 # Mixkit 2498 Body impact falling into sand
    # bone cracks / snaps
    'crack_a': ('fs/147993.mp3', 0.03, 0.64, 0.16),                  # Freesound 147993 Bone Cracking, CC0
    'crack_b': ('fs/269024.mp3', 0.12, 0.62, 0.18),                  # Freesound 269024 Bone Crack (2), CC0
    'crack_c': ('fs/574752.mp3', 4.63, 0.26, 0.08),                  # Freesound 574752 Bone Breaks (celery), CC0
    'crack_d': ('fs/574752.mp3', 0.32, 0.28, 0.09),
    'crack_e': ('fs/574752.mp3', 1.22, 0.28, 0.09),
    # knife
    'stab_a': ('fs/179222.mp3', 0.10, 0.56, 0.20),                   # Freesound 179222 Knife Stab, CC0
    'stab_b': ('mixkit/2788.wav', 0.00, 0.58, 0.20),                 # Mixkit 2788 Sword cutting flesh
    'stab_c': ('mixkit/2199.wav', 0.08, 0.64, 0.22),                 # Mixkit 2199 Body cutting impact (take 1)
    'slash_a': ('fs/504615.mp3', 0.12, 0.62, 0.22),                  # Freesound 504615 Slicing through flesh, CC0
    'slash_b': ('mixkit/2152_preview.mp3', 0.00, 0.62, 0.20),        # Mixkit 2152 Quick knife slice cutting
    'slash_c': ('mixkit/2158_preview.mp3', 0.00, 0.58, 0.20),        # Mixkit 2158 Quick saber cut
    'slash_d': ('mixkit/2199.wav', 1.74, 0.62, 0.22),                # Mixkit 2199 Body cutting impact (take 2)
    # wet gore layers
    'wet_a': ('fs/635048.mp3', 29.24, 0.38, 0.14),                   # Freesound 635048 gushing flesh, CC0
    'wet_b': ('fs/635048.mp3', 5.83, 0.42, 0.16),
    'wet_c': ('fs/635048.mp3', 25.13, 0.42, 0.16),
    'wet_d': ('fs/635048.mp3', 32.57, 0.42, 0.16),
    'wet_e': ('mixkit/263.wav', 0.00, 0.50, 0.18),                   # Mixkit 263 Gore video game blood splash
}

BANKS = {
    'punch': ['punch_a', 'punch_b', 'punch_c', 'punch_d', 'punch_hand_a', 'punch_hand_b'],
    'power': ['power_a', 'power_b', 'power_c', 'power_d', 'kick_a'],
    'heavy': ['heavy_a', 'heavy_b', 'heavy_c', 'body_g'],
    'smack': ['smack_a', 'smack_b', 'smack_c', 'smack_d', 'jab_a'],
    'body': ['body_a', 'body_b', 'body_c', 'body_d', 'body_e', 'body_f'],
    'slap': ['slap_a', 'slap_b', 'slap_c', 'slap_d', 'slap_e'],
    'slam': ['slam_a', 'slam_b', 'slam_c', 'slam_d', 'slam_e'],
    'fall': ['fall_a', 'fall_b', 'fall_c', 'fall_d', 'ground_a'],
    'crack': ['crack_a', 'crack_b', 'crack_c', 'crack_d', 'crack_e'],
    'stab': ['stab_a', 'stab_b', 'stab_c'],
    'slash': ['slash_a', 'slash_b', 'slash_c', 'slash_d'],
    'wet': ['wet_a', 'wet_b', 'wet_c', 'wet_d', 'wet_e'],
}

# recipe: list of layers {from, gain, rate:[lo,hi], delay:[lo,hi] optional}
RECIPES = {
    'punch_light': [
        {'from': 'punch', 'gain': 0.52, 'rate': [0.98, 1.05]},
        {'from': 'smack', 'gain': 0.30, 'rate': [0.97, 1.05], 'delay': [0.0, 0.006]}],
    'punch_med': [
        {'from': 'punch', 'gain': 0.72, 'rate': [0.95, 1.02]},
        {'from': 'smack', 'gain': 0.42, 'rate': [0.95, 1.03], 'delay': [0.0, 0.005]},
        {'from': 'body', 'gain': 0.30, 'rate': [0.94, 1.0]}],
    'punch_hard': [
        {'from': 'punch', 'gain': 0.86, 'rate': [0.93, 1.0]},
        {'from': 'heavy', 'gain': 0.55, 'rate': [0.94, 1.0]},
        {'from': 'smack', 'gain': 0.50, 'rate': [0.94, 1.02], 'delay': [0.0, 0.006]},
        {'from': 'body', 'gain': 0.40, 'rate': [0.92, 0.99]}],
    'head_light': [
        {'from': 'smack', 'gain': 0.46, 'rate': [0.97, 1.04]},
        {'from': 'punch', 'gain': 0.42, 'rate': [0.98, 1.05]}],
    'head_hard': [
        {'from': 'punch', 'gain': 0.86, 'rate': [0.94, 1.01]},
        {'from': 'smack', 'gain': 0.62, 'rate': [0.94, 1.02], 'delay': [0.0, 0.005]},
        {'from': 'heavy', 'gain': 0.42, 'rate': [0.94, 1.0]}],
    'slap': [
        {'from': 'slap', 'gain': 0.86, 'rate': [0.96, 1.05]},
        {'from': 'smack', 'gain': 0.18, 'rate': [0.97, 1.05], 'delay': [0.0, 0.004]}],
    'body_hit': [
        {'from': 'body', 'gain': 0.72, 'rate': [0.95, 1.03]},
        {'from': 'punch', 'gain': 0.46, 'rate': [0.96, 1.03]},
        {'from': 'smack', 'gain': 0.22, 'rate': [0.95, 1.03]}],
    'body_hit_hard': [
        {'from': 'body', 'gain': 0.86, 'rate': [0.93, 1.0]},
        {'from': 'power', 'gain': 0.66, 'rate': [0.94, 1.0]},
        {'from': 'heavy', 'gain': 0.40, 'rate': [0.93, 1.0]}],
    'hammer': [
        {'from': 'power', 'gain': 0.92, 'rate': [0.85, 0.92]},
        {'from': 'heavy', 'gain': 0.60, 'rate': [0.86, 0.94]},
        {'from': 'smack', 'gain': 0.55, 'rate': [0.88, 0.95], 'delay': [0.0, 0.006]},
        {'from': 'crack', 'gain': 0.30, 'rate': [0.92, 0.98], 'delay': [0.012, 0.03]}],
    'stab': [
        {'from': 'stab', 'gain': 0.82, 'rate': [0.95, 1.04]},
        {'from': 'wet', 'gain': 0.34, 'rate': [0.95, 1.05], 'delay': [0.02, 0.06]}],
    'slash': [
        {'from': 'slash', 'gain': 0.82, 'rate': [0.95, 1.05]},
        {'from': 'wet', 'gain': 0.24, 'rate': [0.95, 1.05], 'delay': [0.03, 0.08]}],
    'slam_hard': [
        {'from': 'slam', 'gain': 0.95, 'rate': [0.94, 1.0]},
        {'from': 'fall', 'gain': 0.45, 'rate': [0.92, 1.0]},
        {'from': 'body', 'gain': 0.35, 'rate': [0.93, 1.0]}],
    'slam_soft': [
        {'from': 'fall', 'gain': 0.58, 'rate': [0.95, 1.05]},
        {'from': 'body', 'gain': 0.30, 'rate': [0.94, 1.02]}],
    'bone': [
        {'from': 'crack', 'gain': 0.82, 'rate': [0.94, 1.03]}],
    'wet': [
        {'from': 'wet', 'gain': 0.55, 'rate': [0.95, 1.05]}],
}


def build_sfx():
    outdir = os.path.join(OUT, 'sfx')
    os.makedirs(outdir, exist_ok=True)
    for old in glob.glob(os.path.join(outdir, '*.wav')):
        os.remove(old)
    report = []
    for name, (rel, start, length, fade_out) in SFX.items():
        folder, fn = rel.split('/', 1)
        if folder in ('mixkit', 'vinish') and not fn.endswith('_preview.mp3'):
            fn = folder + '_' + fn
        x = decode(os.path.join(HERE, 'src', folder, fn), sr=SR, start=start, dur=length + 0.05)
        n = min(len(x), int(length * SR))
        x = x[:n].copy()
        x -= x.mean()
        # 2 ms fade in, cosine fade out
        ni = min(n, int(0.002 * SR))
        x[:ni] *= np.linspace(0.0, 1.0, ni) ** 2
        nf = min(n // 2, int(fade_out * SR))
        if nf > 0:
            x[-nf:] *= (0.5 + 0.5 * np.cos(np.linspace(0, np.pi, nf))) ** 1.5
        pk = float(np.max(np.abs(x))) or 1.0
        x *= 0.891 / pk
        pcm = np.clip(np.round(x * 32767.0), -32768, 32767).astype('<i2')
        with wave.open(os.path.join(outdir, name + '.wav'), 'wb') as w:
            w.setnchannels(1); w.setsampwidth(2); w.setframerate(SR); w.writeframes(pcm.tobytes())
        report.append((name, feats(x)))
    for name, f in report:
        print(f"{name:14s} dur {f['dur']:5.2f}s peak {f['peak']:5.1f} rms {f['rms']:6.1f} cent {f['cent']:5d}")
    print('sfx clips:', len(report))
    return sorted(SFX.keys())


def write_credits():
    txt = """# The Cell v25 audio credits

All files in this folder are real recordings. Nothing here is made with a Web Audio synth.

## SFX (assets/audio/sfx/*.wav, cut / trimmed / peak-normalised from these sources)

### Freesound.org (CC0 1.0, public domain - no attribution needed, credited here)
- Kinoton - "Face Punch, Body Impact, 4x" - https://freesound.org/s/503277/  (punch_a..d)
- Kinoton - "Power Kick, Body Impact, 7x" - https://freesound.org/s/586841/  (power_a..d)
- johnfolker - "Punch (1)" - https://freesound.org/s/269233/  (smack_a)
- johnfolker - "Bone Crack (2)" - https://freesound.org/s/269024/  (crack_b)
- soundchad1 - "Realistic slaps / punches" - https://freesound.org/s/665239/  (punch_hand_a/b, slap_a..c)
- cryanrautha - "CLARKS Punch Hits body blows around the room.wav" - https://freesound.org/s/369324/  (body_b..g)
- kyles - "thud impact wrestling ring heavy wrestler fall on mat +breath exhale.flac" - https://freesound.org/s/454221/  (slam_a..e)
- courtneyeck - "Falling body hits the floor" - https://freesound.org/s/673424/  (fall_a)
- bewareofkites20 - "Bone Cracking.wav" - https://freesound.org/s/147993/  (crack_a)
- ericnorcross81 - "Bone Breaks (celery snaps)" - https://freesound.org/s/574752/  (crack_c..e)
- Mixedupmoviestuff - "Knife Stab.wav" - https://freesound.org/s/179222/  (stab_a)
- NeoSpica - "Slicing through flesh" - https://freesound.org/s/504615/  (slash_a)
- sillygrizzlies - "Gushing of Flesh & Blood during Stabbing" - https://freesound.org/s/635048/  (wet_a..d)

Note: only the 128 kbps MP3 previews of the Freesound files were downloaded (the originals need a login).

### Mixkit (Mixkit Sound Effects Free License - https://mixkit.co/license/#sfxFree)
- 2165 "Short punch in the face" - https://mixkit.co/free-sound-effects/punch/  (smack_b)
- 2053 "Punch with boxing gloves" - https://mixkit.co/free-sound-effects/punch/  (smack_c)
- 2055 "Boxer getting hit" - https://mixkit.co/free-sound-effects/punch/  (smack_d)
- 2143 "Hard and quick punch" - https://mixkit.co/free-sound-effects/punch/  (heavy_a)
- 2155 "Impact of a strong punch" - https://mixkit.co/free-sound-effects/punch/  (heavy_b)
- 2167 "Short slap or clap" - https://mixkit.co/free-sound-effects/slap/  (slap_e)
- 757 "Falling hit" - https://mixkit.co/free-sound-effects/thud/  (fall_c)
- 2498 "Body impact falling into the sand" - https://mixkit.co/free-sound-effects/hit/  (fall_d)
- 2788 "Sword cutting flesh" - https://mixkit.co/free-sound-effects/fight/  (stab_b)
- 2199 "Body cutting impact" - https://mixkit.co/free-sound-effects/impact/  (stab_c, slash_d)
- 2152 "Quick knife slice cutting" - https://mixkit.co/free-sound-effects/impact/  (slash_b, preview MP3)
- 2158 "Quick saber cut" - https://mixkit.co/free-sound-effects/fight/  (slash_c, preview MP3)
- 263 "Gore video game blood splash" - https://mixkit.co/free-sound-effects/impact/  (wet_e)

### vinish.dev (CC BY 4.0 - credit: "Sound effects by vinish.dev (https://vinish.dev/free-sound-effects), CC BY 4.0, cut and layered")
- "Punch - Heavy Hook" (heavy_c), "Punch - Body Kick" (kick_a), "Punch - Quick Jab" (jab_a),
  "Punch - Body Hit" (body_a), "Punch - Slap" (slap_d), "Impact - Body Fall" (fall_b),
  "Impact - Ground Slam" (ground_a) - https://vinish.dev/free-sound-effects/impacts-and-punches

## Vocal reactions (assets/audio/voice/*.mp3)

Supplied by the project owner as Vocaroo links (https://voca.ro/<id>) and downloaded from the
public Vocaroo media host (https://media.vocaroo.com/mp3/<id>). They are trimmed and loudness-matched
(active RMS -18 dBFS, limiter -1 dBFS); the choking takes are split at their pauses.

- slap: 1nNN3EDoYu4r, 1jBG4ze5nIKE
- head_light: 17kV23f4KMA9, 1gqmGZ0GiImY, 14gNFtiK238K
- head_hard: 1y8xG2sDQNhx, 1jXMEdANKQdc, 19Ym1xKchqZ4  (4th link 1n2HrP30MVcq returned HTTP 404)
- body_hard: 19IlNiCf7rzO, 15k9OVhbwMTw, 1mHr8kPnGMAI, 1ORug0geAdC0
- body_soft: 1WOsnx4xz1Ci, 1jxoC2QkE3xZ, 1dAp9VwBeKxZ
- stab: 1b4t89Qt1EEj, 1d4DdGEpLqMc, 1xednMVm3Ztj, 1iV0Hc5rC9sT
- ribs: 197zKTRZyNqJ, 13kzCilklSZX
- limb: 1lyUs4joDwfq, 1i8wyvIw83Pa, 1clMuiNVAofc, 1hnDviL5Q8ll, 1gXh0zGqQqgb, 1kWnedSl1NQR
- picked_up: 1mIj9hSvhTLQ, 1iw2ygcvLMTu, 16rX1svt3I6Y
- grabbed_injured: 1mob7TxkQruA, 1521oo6tUDzU, 1cIyY2zdotfm, 163xNr55v520
- severed: 1jTAG79j8gki, 1c6w3Nvh6FQx, 1hOgThtqeWe4, 1PvqVto3BbUX
- choked: 1jqgAR38YgwC, 13Jl4AnAJsk6
"""
    with open(os.path.join(OUT, 'CREDITS.md'), 'w') as f:
        f.write(txt)


def main():
    os.makedirs(OUT, exist_ok=True)
    voice = build_voice()
    sfx_files = build_sfx()
    manifest = {
        'version': 1,
        'voice': voice,
        'vocalGain': VOCAL_GAIN,
        'sfxFiles': [f'sfx/{n}.wav' for n in sfx_files],
        'banks': BANKS,
        'recipes': RECIPES,
    }
    with open(os.path.join(OUT, 'manifest.json'), 'w') as f:
        json.dump(manifest, f, indent=1)
    write_credits()
    print('manifest written:', os.path.join(OUT, 'manifest.json'))


if __name__ == '__main__':
    main()
