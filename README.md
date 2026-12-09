# TalkBox Keys

A browser-based **vocal talk box and auto-tune keyboard**. Load any song, and the app pulls the
vocal out of the stereo mix in real time so you can play it like an instrument:

- **Talk-boxed voice (default)** – the singer's own isolated voice sounds only while you hold keys,
  hard-tuned to them, with its mouth resonances pushed, driven through a saturator and blended with a
  synth playing the same keys through the same mouth shape. Hold a chord and they sing the chord.
  The backing has the singer removed.
- **Vocal keys** – the same without the talk box colour: the clean pitched voice.
- **Talk box** – the isolated voice shapes a synth (saw / square / supersaw / pulse / noise) that you
  play from the keyboard. The singer only "speaks" while you hold keys, so you can make them sing
  your chords over their own backing track.
- **Auto-tune** – the voice is pitch-shifted to the keys you hold (hard-tune or smooth retune),
  snapped to a key/scale when no keys are held, or turned into a choir by holding a chord.
- **Karaoke / vocals only** – the same separation gives you an instrumental and an a cappella.
- **Mic mode** – use your own microphone as the voice while the song plays as a karaoke backing.
- **Record** the result to a WAV file.

Everything runs locally in the browser with the Web Audio API. Nothing is uploaded.

## Run it

Open `index.html` in Chrome or Edge (double-clicking the file works, no server needed), or serve the
folder with any static server. Firefox and Safari play, but Web MIDI is Chrome/Edge only.

## Play it

| Input | What it does |
|---|---|
| Computer keys `A W S E D F T G Y H U J K O L P ; '` | Play notes (like Ableton's keyboard mode) |
| `Z` / `X` | Octave down / up |
| `Space` | Play / pause the song |
| `Shift` | Hold notes while pressed (latch) |
| Mouse / touch on the piano | Play, drag for glissando, multi-touch chords |
| MIDI keyboard | Picked up automatically |
| Drag on the waveform | Set a loop region (loop a chorus and jam over it) |

Start with the **presets**: *Talk box*, *Robot choir*, *Whisper*, *Auto-tune*, *Harmonies*, *Karaoke*.

## How it works

All DSP lives in one `AudioWorkletProcessor` (inline in `index.html`) running an STFT pipeline
(Hann window, 75 % overlap, 1024 / 2048 / 4096-point FFT selectable for latency vs. quality):

1. **Vocal isolation** – a Wiener-like inter-channel coherence mask (1 for centre-panned content,
   0 for hard-panned or anti-phase, smooth in between, raised to the *Strength* power) pulls the
   centred voice out of the mid signal inside a vocal band (low/high cut). Frames are then held in a
   17-frame ring so a look-ahead harmonic/percussive split (time-median vs. frequency-median, Wiener
   mask) can strip centred kick/snare/hats out of the vocal estimate (*De-drum*) while leaving them
   in the backing. The backing is the song minus that cleaned vocal, minus a *Remove from backing*
   share of the remaining centred harmonic content in the vocal band, so the singer really leaves
   the track instead of being heard under the effect. A hysteresis gate keyed to the *pitched*
   energy, plus a 250 ms voice-hold driven by the pitch detector, stops drum bleed from "talking".
2. **Pitch detection** – YIN on the reconstructed vocal (downsampled ×2), used for the auto-tune
   targets and the green marker on the keyboard.
3. **Talk box** – a source-filter model, like a real tube in a mouth. Each frame a linear-prediction
   (LPC) vocal-tract envelope is extracted from the pre-emphasised voice spectrum over the 0–12 kHz
   band (via Wiener–Khinchin, so it is sample-aligned with the carrier), normalised, sharpened by a
   *Resonance* exponent and smoothed with attack/release followers. That mouth shape filters a
   driven polyBLEP synth carrier at a steady level (*Dynamics* sets how much the singer's loudness
   is allowed through). Unvoiced frames switch the excitation to shaped noise and high-band
   sibilance is passed through, so consonants stay intelligible. A *Brightness* tilt compensates
   the carrier's roll-off. A classic band vocoder is kept as an alternative engine.
4. **Auto-tune** – a phase-vocoder pitch shifter (true-frequency analysis, bin remapping,
   phase accumulation per voice) with up to six simultaneous voices, octave-following target
   selection, scale snapping, retune-speed smoothing and optional formant preservation.
5. Everything is mixed in the frequency domain and resynthesised with two inverse FFTs.

Vocal isolation relies on the singer being panned centre, which is true for most mixes. Mono files
can't be separated (the whole track is treated as "voice").

## Development

`index.html` is the entire app. The worklet source sits in a `<script type="text/worklet">` tag and is
loaded as a `blob:` module (falling back to a `data:` URL on `file://` and sandboxed origins). The DSP
can be exercised headlessly in Node by evaluating that tag's contents with stubs for
`AudioWorkletProcessor`, `registerProcessor` and `sampleRate`.
