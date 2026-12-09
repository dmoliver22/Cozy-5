# TalkBox Keys

A browser-based **vocal talk box and auto-tune keyboard**. Load any song, and the app pulls the
vocal out of the stereo mix in real time so you can play it like an instrument:

- **AI vocal separation (on by default)** – when a song is loaded, a neural network (Deezer's
  Spleeter 2-stems U-Net, run in your browser with ONNX Runtime Web) splits it into the singer and
  the band. It takes roughly 10–60 s per song depending on the device; the song plays straight away
  with the fast panning-based isolation and switches to the neural stems when they are ready (the
  "AI vocals" pill shows progress). Nothing leaves the browser. Turn it off with the checkbox next to
  "Choose a song" if you want the instant, rougher isolation. The model and runtime (about 50 MB) are
  downloaded once and cached by the browser.
- **Talk box (default)** – a real tube talk box: a thick saw carrier with portamento plays your
  keys, and the singer's mouth shape (their formants, tracked from the isolated vocal) filters it.
  Nothing else: no pitch-shifting, no grain. While you hold keys the singer is *taken over* and
  the keyed voice speaks their words. Between words the lips close and the tube hums, just like
  the real thing. Let go and the singer comes back. The backing has the singer removed.
- **Talk-boxed voice** – the singer's own recording hard-tuned to the keys, mouth resonances
  pushed and driven through a saturator, blended with the synth. Grittier, less smooth.
- **Vocal keys** – the clean pitched voice without any talk box colour.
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

0. **Neural separation** – `sep-worker.js` frames the song as Spleeter does (4096-point STFT, hop 1024,
   periodic Hann), feeds 512-frame magnitude patches to the two U-Nets (`vendor/spleeter2stems_fp16_part1.zip` + `part2.zip`, one fp16 ONNX file split in two zips, loaded as artifact assets,
   converted from the released checkpoint), builds the ratio masks (exponent 2) and resynthesises the
   vocal stem by overlap-add; backing = song − vocal. The engine then analyses the stem directly, and
   the HPSS de-drum and singer-strip stages are bypassed. Without stems (or when turned off) it falls
   back to the panning-based pipeline below.
1. **Vocal isolation** – a Wiener-like inter-channel coherence mask (1 for centre-panned content,
   0 for hard-panned or anti-phase, smooth in between, raised to the *Strength* power) pulls the
   centred voice out of the mid signal inside a vocal band (low/high cut). Frames are then held in a
   17-frame ring so a look-ahead harmonic/percussive split (time-median vs. frequency-median, Wiener
   mask) can strip centred kick/snare/hats out of the vocal estimate (*De-drum*) while leaving them
   in the backing. The backing is the song minus that cleaned vocal, minus a *Remove from backing*
   share of the remaining centred harmonic content in the vocal band, so the singer really leaves
   the track instead of being heard under the effect. A hysteresis gate keyed to the *pitched*
   energy, plus a 250 ms voice-hold driven by the pitch detector, stops drum bleed from "talking".
2. **Pitch tracking** – a harmonic-sum tracker on the very frame being processed (coarse 1/36-octave
   search with a half-harmonic penalty, then refinement from the instantaneous frequencies of the
   harmonic peaks), so the retune has no look-back lag. Voicing comes from the harmonic-energy ratio
   with hysteresis, plus an octave-jump guard. Bins below 150 Hz are ignored and a candidate must have
   harmonics above 900 Hz once the glottal tilt is removed, so a bass line is not mistaken for the singer.
   The centre is only taken out of the backing while the singer is present, so bass and kick stay in
   the track between phrases and backing + dry always sums back to the song.
3. **Talk box** – a source-filter model, like a real tube in a mouth. While the singer is voiced, their
   mouth shape is read straight off their harmonics: the isolated-vocal spectrum is sampled at h·f0, the
   −6 dB/oct glottal tilt is taken out, and the samples are interpolated in dB (a CheapTrick-style
   envelope). Everything between the harmonics (bass, bleed, reverb) is ignored and the formants keep
   their full depth, which is what makes the vowels read. Harmonics below 240 Hz are skipped, where the
   kick and bass live. The envelope is loudness-normalised against a saw carrier so every vowel leaves
   the tube at the same level, followed with a symmetric ~45 ms articulation smoother, and cross-faded
   to a closed-lips low-pass when the singer stops, so the tube hums quietly instead of cutting out. A
   tube response (90 Hz high-pass, 4.5 kHz roll-off) and the mouth shape then filter a polyBLEP
   saw-plus-sub carrier (*Dynamics* sets how much of the singer's loudness is allowed through).
   Unvoiced frames switch the excitation to
   shaped noise and high-band sibilance is passed through, so consonants stay intelligible.
   A classic band vocoder is kept as an alternative engine.
4. **Vocal keys / auto-tune** – a phase-locked (peak-region) phase-vocoder pitch shifter with up to
   six simultaneous voices, octave-following target selection, scale snapping, retune-speed smoothing
   and optional formant preservation. A harmonic sieve (*Clean-up*) passes only the singer's own
   harmonics into the shifter, and the shifted voice is gated by voice presence, so leaked drums,
   other instruments and hiss are not pitch-shifted along with the voice. *Keys take over singer*
   cross-fades the dry singer out while the keyed voice is sounding.
5. Everything is mixed in the frequency domain and resynthesised with two inverse FFTs.

Vocal isolation relies on the singer being panned centre, which is true for most mixes. Mono files
can't be separated (the whole track is treated as "voice").

## Development

`index.html` is the entire app. The worklet source sits in a `<script type="text/worklet">` tag and is
loaded as a `blob:` module (falling back to a `data:` URL on `file://` and sandboxed origins). The DSP
can be exercised headlessly in Node by evaluating that tag's contents with stubs for
`AudioWorkletProcessor`, `registerProcessor` and `sampleRate`.
