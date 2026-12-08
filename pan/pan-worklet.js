// Glasspan engine: modal synthesis in an AudioWorklet.
// A strike is a short raised-cosine burst plus a touch of filtered noise, fed into a bank of two-pole resonators
// (one per partial). Where you hit and how hard decide the burst length and the partial mix, so the centre of a
// tone field sings and the rim barks, the way steel does. Hard hits start a few cents sharp and settle (the
// nonlinear stretch of a struck shell). A damp message pulls a field's resonators down fast.
class PanSynth extends AudioWorkletProcessor {
  constructor() {
    super();
    this.voices = [];
    this.pending = [];      // strikes whose time has not come yet
    this.maxVoices = 30;
    this.blockN = 0;
    this.lv = {};
    this.port.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'strike') this.pending.push(m);
      else if (m.type === 'damp') this.damp(m.id, m.t60 || 0.09);
      else if (m.type === 'dampAll') for (const v of this.voices) this.setDecay(v, m.t60 || 0.12);
      else if (m.type === 'bend') this.bend(m.id, m.cents || 0, m.k || 1);
      else if (m.type === 'release') this.release(m.id);
    };
  }
  radius(t60) { return Math.exp(-6.9078 / (Math.max(0.01, t60) * sampleRate)); }
  setDecay(v, t60) {
    for (let i = 0; i < v.n; i++) { const r = this.radius(t60 * (i ? 0.7 : 1)); v.r[i] = r; v.a1[i] = 2 * r * Math.cos(v.w[i] * v.gr); v.a2[i] = -r * r; }
    v.damped = true;
  }
  damp(id, t60) { for (const v of this.voices) if (v.id === id && !v.damped) this.setDecay(v, t60); }
  // a hand pressing the struck field: the note goes flat by `cents` and its decay shortens by the factor k
  bend(id, cents, k) { for (const v of this.voices) if (v.id === id) { v.bend = cents; v.dirty = true; if (!v.damped) for (let i = 0; i < v.n; i++) { const r = Math.pow(v.r0[i], 1 / k); v.r[i] = r; v.a2[i] = -r * r; } } }
  // the hand lifts: what energy is left rings on at the natural decay, back in tune
  release(id) { for (const v of this.voices) if (v.id === id) { v.bend = 0; v.damped = false; v.dirty = true; for (let i = 0; i < v.n; i++) { const r = v.r0[i]; v.r[i] = r; v.a2[i] = -r * r; } } }
  start(m, offset) {
    if (this.voices.length >= this.maxVoices) {   // steal the quietest old voice
      let k = 0, best = Infinity;
      for (let i = 0; i < this.voices.length; i++) { const v = this.voices[i]; const s = v.peak + (v.age > 2 * sampleRate ? -1 : 0); if (s < best) { best = s; k = i; } }
      this.voices.splice(k, 1);
    }
    const n = m.modes.length;
    const v = { id: m.id, n, w: new Float64Array(n), r: new Float64Array(n), r0: new Float64Array(n), g: new Float64Array(n), bend: 0, dirty: false, a1: new Float64Array(n), a2: new Float64Array(n),
      y1: new Float64Array(n), y2: new Float64Array(n), burst: Math.max(4, Math.round(m.burst * sampleRate)), i: -offset, amp: m.amp,
      nz: Math.round((m.noise ? m.noise.len : 0) * sampleRate), nzAmt: m.noise ? m.noise.amt : 0, nzK: m.noise ? Math.exp(-2 * Math.PI * m.noise.fc / sampleRate) : 0, nzS: 0,
      gl: m.glide || 0, gk: Math.exp(-128 / (sampleRate * (m.gtau || 0.07))), gr: 1,
      pl: Math.cos((m.pan + 1) * Math.PI / 4), pr: Math.sin((m.pan + 1) * Math.PI / 4), peak: 1, age: 0, damped: false, quiet: 0 };
    v.gr = Math.pow(2, v.gl / 1200);
    for (let i = 0; i < n; i++) {
      const md = m.modes[i]; const r = this.radius(md.t60);
      v.w[i] = 2 * Math.PI * Math.min(md.f, sampleRate * 0.45) / sampleRate; v.r[i] = r; v.r0[i] = r;
      v.a1[i] = 2 * r * Math.cos(v.w[i] * v.gr); v.a2[i] = -r * r;
      // normalise so a partial's ring amplitude follows md.g whatever its frequency or decay (an impulse rings a
      // two-pole at g/sin(w)); the tilt keeps the short burst from favouring the low partials
      v.g[i] = md.g * Math.sin(v.w[i]) * 0.028 * Math.pow(Math.max(40, md.f) / 440, 0.35);
    }
    this.voices.push(v);
  }
  process(inputs, outputs) {
    const out = outputs[0], L = out[0], R = out[1] || out[0], N = L.length;
    L.fill(0); if (R !== L) R.fill(0);
    const t0 = currentTime, dt = N / sampleRate;
    if (this.pending.length) {   // start the strikes that fall in this block, sample-accurately
      const keep = [];
      for (const m of this.pending) {
        if (m.when === undefined || m.when < t0 + dt) this.start(m, Math.max(0, Math.min(N - 1, Math.round(((m.when || t0) - t0) * sampleRate))));
        else keep.push(m);
      }
      this.pending = keep;
    }
    const lv = this.lv;
    for (let vi = this.voices.length - 1; vi >= 0; vi--) {
      const v = this.voices[vi]; let peak = 0;
      const n = v.n, a1 = v.a1, a2 = v.a2, y1 = v.y1, y2 = v.y2, g = v.g, burst = v.burst;
      if (v.i + N <= 0) { v.i += N; continue; }
      // retune when the attack glide is still settling or a hand is bending the note
      const cents = (v.gl > 0.25 ? v.gl : 0) + v.bend;
      if (v.gl > 0.25) { v.gl *= v.gk; v.dirty = true; }
      if (v.dirty) { v.gr = Math.pow(2, cents / 1200); for (let j = 0; j < n; j++) a1[j] = 2 * v.r[j] * Math.cos(v.w[j] * v.gr); v.dirty = v.gl > 0.25; }
      for (let k = 0; k < N; k++) {
        const i = v.i + k; if (i < 0) continue;
        let x = 0, s = 0;
        if (i < burst) x = Math.sin(Math.PI * i / burst) * v.amp;
        if (i < v.nz) {   // the slap of the finger: heard directly, and it excites the modes too
          v.nzS = v.nzS * v.nzK + (Math.random() * 2 - 1) * (1 - v.nzK); const xn = v.nzS * v.nzAmt * v.amp * (1 - i / v.nz); s = xn * 0.5; x += xn;
        }
        for (let j = 0; j < n; j++) { const y = x * g[j] + a1[j] * y1[j] + a2[j] * y2[j]; y2[j] = y1[j]; y1[j] = y; s += y; }
        const a = s < 0 ? -s : s; if (a > peak) peak = a;
        L[k] += s * v.pl; R[k] += s * v.pr;
      }
      v.i += N; v.age += N; v.peak = peak;
      if (peak < 1e-4 && v.i > burst) { if (++v.quiet > 12) { this.voices.splice(vi, 1); continue; } } else v.quiet = 0;
      if (v.id !== undefined) lv[v.id] = Math.max(lv[v.id] || 0, peak);
    }
    if (++this.blockN % 6 === 0) { this.port.postMessage({ type: 'lv', lv }); this.lv = {}; }
    return true;
  }
}
registerProcessor('pan-synth', PanSynth);
