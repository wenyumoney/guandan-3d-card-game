"""Prepare the optional stereo window ambience from the original Sound field recording.
Requires the same local audio tools as edit-foley.py and ffmpeg. Source WAV stays private.
"""
from pathlib import Path
import subprocess
import sys
import numpy as np
import soundfile as sf
from scipy.signal import butter, sosfilt

root = Path(__file__).resolve().parents[1]
data, rate = sf.read(Path(sys.argv[1]) / 'rain.wav')
assert rate == 48000 and data.ndim == 2 and data.shape[1] == 2
sig = sosfilt(butter(2, [85, 13900], btype='band', fs=rate, output='sos'), data, axis=0)
wet = .63 * np.tanh(sig * 12.7 / .63)
# Match the region of constant rainfall at the ends with a 3.6 s equal-power dissolve.
period = 28 * rate
fade = round(rate * 3.6)
start = round(.4 * rate)
a = wet[start:start+period+fade]
assert len(a) == period + fade
angle = np.linspace(0, np.pi/2, fade)[:,None]
loop = a[fade:].copy()
loop[-fade:] = loop[-fade:] * np.cos(angle) + a[:fade] * np.sin(angle)
# Guards let Web Audio loop away from both the MP3 priming and the trailing padding.
guard = rate // 2
tiled = np.vstack((loop[-guard:], loop, loop[:guard])).astype('<f4')
dest = root / 'public/audio/rain.mp3'
subprocess.run(['ffmpeg','-nostdin','-loglevel','error','-y','-f','f32le','-ar',str(rate),'-ac','2',
                '-i','pipe:0','-c:a','libmp3lame','-b:a','128k','-map_metadata','-1',str(dest)],
               check=True, input=tiled.tobytes())
print(dest.name, dest.stat().st_size)
