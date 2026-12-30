"""Cut the five original Sound recordings in the supplied private source directory.
The packed PCM bank avoids per-file fetches and lossy encoder priming on mobile.
Run with the original cards.wav, wood.wav, impact.wav, silk.wav and rewards.wav as inputs.
"""
import sys
from pathlib import Path
import numpy as np
import soundfile as sf
from scipy.signal import butter, sosfilt, resample_poly

ROOT = Path(__file__).resolve().parents[1]
SOURCE = Path(sys.argv[1])
SR = 32000
library = {}
output = []
cue_sheet = []


def cue(key, recording, start, end, lo=100, hi=12900, fade=.028, drive=1.5):
    if recording not in library:
        stereo, rate = sf.read(SOURCE / (recording + '.wav'))
        assert rate == 48000
        library[recording] = stereo.mean(axis=1)
    raw = library[recording][round(48000*start):round(48000*end)]
    filtered = sosfilt(butter(2, [lo, hi], fs=48000, btype='band', output='sos'), raw)
    samples = resample_poly(filtered, 2, 3)
    # Soften needle peaks, retaining the friction, then bake in two early room reflections.
    samples = np.tanh(samples / np.max(np.abs(samples)) * drive)
    samples[:round(SR*.003)] *= np.linspace(0, 1, round(SR*.003))
    last = min(len(samples)//2, round(SR*fade))
    samples[-last:] *= np.cos(np.linspace(0, np.pi/2, last))**2
    signal = samples.copy()
    for seconds, gain in [(.012, .084), (.026, -.053)]:
        n = round(SR*seconds)
        signal[n:] += samples[:-n]*gain
    signal *= .82 / np.max(np.abs(signal))
    offset = sum(len(c) for c in output)
    cue_sheet.append(f"  {key}: [{offset}, {len(signal)}],")
    output.extend([signal, np.zeros(round(.026*SR))])


# Put the deal first so a throttled client can play a compact riffle and the four paper layers
# while the rest of the shared file is still in transit.
cue('fanLight', 'cards', 13.285, 13.723, drive=3.25, fade=.059)
cue('flick2', 'cards', 1.47, 1.64, drive=1.9)
cue('pick1', 'cards', .33, .608, drive=3.45)
cue('flick3', 'cards', 7.81, 7.997, drive=2.4)
cue('square', 'cards', 15.215, 15.461, 77, 10000)
cue('fan', 'cards', 12.54, 14.85, drive=3.8, fade=.12)

# Paper. Separate the quiet glide before release, the flex and the actual landing.
cue('pick2', 'cards', 1.283, 1.622, drive=3.6)
cue('pick3', 'cards', 2.881, 3.188, drive=2.85)
cue('rub1', 'cards', 4.412, 4.57, drive=1.65)
cue('rub2', 'cards', 5.931, 6.066, drive=1.75)
cue('flick1', 'cards', .494, .626, drive=2)
cue('flick4', 'cards', 4.56, 4.713, drive=2.4)
cue('packet1', 'cards', 9.266, 9.58, 75, 9600, drive=1.75)
cue('packet2', 'cards', 10.43, 10.78, 76, 9400, drive=1.9)
# Walnut, polished jade and a ceramic lid.
cue('tap1', 'wood', .221, .56, 85, 10500)
cue('tap2', 'wood', .789, .977, 85, 10000)
cue('tap3', 'wood', .983, 1.327, 85, 10500)
cue('jade', 'wood', 4.022, 4.235)
cue('jadePair', 'wood', 5.509, 5.96)
cue('china', 'wood', 8.098, 8.516)
cue('lid', 'wood', 9.622, 10.103)
# Cloth, feathers and a single suspended ornament.
cue('swish1', 'silk', .368, .556, drive=2.7)
cue('swish2', 'silk', .593, .795, drive=2.7)
cue('swish3', 'silk', 1.141, 1.333, drive=2.4)
cue('wing', 'silk', 3.958, 4.579, drive=2.4)
cue('charm', 'silk', 8.991, 10.055, 270, 12000, drive=3.2, fade=.14)
cue('bells', 'silk', 7.459, 8.986, 270, 12300, drive=3.8, fade=.17)
# Retain most of the resonant decay, even at a low listening level.
cue('strike', 'impact', 1.01, 2.519, 39, 10100, .23, 1.1)
cue('rise', 'impact', 3.582, 4.072, 83, 12000, .056)
cue('boom', 'impact', 4.073, 5.051, 40, 10800, .187, 1.15)
cue('gong', 'impact', 7.128, 10.324, 59, 12900, .54, 1.12)

# Original instrumental endings. Leave room for the last packet of cards to land first.
cue('resolve', 'rewards', .018, 2.705, 92, 11700, .33, 1.27)
cue('advance', 'rewards', 3.485, 5.443, 92, 11800, .27, 1.41)
cue('victory', 'rewards', 7.089, 9.932, 78, 12100, .34, 1.29)

packed = np.concatenate(output)
sf.write(ROOT / 'public/audio/teahouse-foley.wav', packed, SR, subtype='PCM_16')
(ROOT / 'src/audio/cues.ts').write_text(
    '// 由 scripts/edit-foley.py 从 Sound 原始素材剪辑生成。数字为采样偏移与长度。\n'
    f'export const RATE = {SR}\nexport const BANK_BYTES = {len(packed)*2+44}\nexport const CUES = {{\n' + '\n'.join(cue_sheet) +
    '\n} as const\nexport type Cue = keyof typeof CUES\n', encoding='utf-8', newline='\n')
print(f'{len(cue_sheet)} cues / {len(packed)/SR:.2f} s / {len(packed)*2+44} bytes')
