// Glasskeys engine: a polyphonic subtractive / FM synth in an AudioWorklet.
// Every voice: up to three band-limited oscillators (or a two-operator FM pair), a sub, noise, a state-variable
// low-pass with resonance, amp and filter envelopes, a delayed vibrato, and a glide. The finger drives it live:
// 'move' retunes (bend or glide) and reopens the filter (brightness), 'throw' sends the note to the echo and lets
// it ring, 'off' releases. Messages carrying `when` wait for their time, so the looper replays whole gestures.
class KeysSynth extends AudioWorkletProcessor {
  constructor() {
    super();
    this.voices = []; this.pending = []; this.preset = null; this.maxVoices = 14; this.blockN = 0;
    this.port.onmessage = (e) => { const m = e.data; if (m.when !== undefined && m.when > currentTime) this.pending.push(m); else this.handle(m); };
  }
  handle(m) {
    if (m.type === 'preset') this.preset = m.p;
    else if (m.type === 'on') this.noteOn(m);
    else if (m.type === 'move') { for (const v of this.voices) if (v.id === m.id && !v.rel) { v.tgt = m.note; v.brT = m.bright; } }
    else if (m.type === 'off') { for (const v of this.voices) if (v.id === m.id && !v.rel) this.release(v, 1); }
    else if (m.type === 'throw') { for (const v of this.voices) if (v.id === m.id && !v.rel) { v.send = 1; v.thrown = true; this.release(v, 3.5); } }
    else if (m.type === 'allOff') { for (const v of this.voices) if (!v.rel && (m.prefix === undefined || String(v.id).startsWith(m.prefix))) this.release(v, m.fast ? 0.15 : 1); }
  }
  k(t) { return 1 - Math.exp(-1 / (Math.max(0.0005, t) * sampleRate)); }
  release(v, mul) { v.rel = true; v.stage = 2; v.rk = this.k(v.p.aenv.r * mul); v.frk = this.k(v.p.fenv.r * mul); }
  noteOn(m) {
    const p = m.p || this.preset; if (!p) return;
    if (this.voices.length >= this.maxVoices) {   // steal: a releasing voice first, else the oldest
      let k = 0, best = Infinity;
      for (let i = 0; i < this.voices.length; i++) { const v = this.voices[i]; const s = (v.rel ? v.l : 2 + v.l) - v.age * 1e-7; if (s < best) { best = s; k = i; } }
      this.voices.splice(k, 1);
    }
    const n = p.osc.length;
    const v = { id: m.id, p, note: m.glideFrom !== undefined ? m.glideFrom : m.note, tgt: m.note, vel: m.vel || 0.8, br: m.bright, brT: m.bright,
      ph: new Float64Array(n), tri: new Float64Array(n), dts: new Float64Array(n), ph2: 0, fmE: 1, fmK: Math.exp(-1 / (Math.max(0.05, p.fm ? p.fm.decay : 1) * sampleRate)),
      l: 0, stage: 0, ak: this.k(p.aenv.a), dk: this.k(p.aenv.d), rk: this.k(p.aenv.r),
      fl: 0, fstage: 0, fak: this.k(p.fenv.a), fdk: this.k(p.fenv.d), frk: this.k(p.fenv.r),
      ic1: 0, ic2: 0, lfo: Math.random() * 6.283, age: 0, rel: false, thrown: false, send: p.send || 0,
      pan: Math.max(-1, Math.min(1, (m.note - 60) / 30)) * (p.spread || 0.5), peak: 0, quiet: 0 };
    v.pl = Math.cos((v.pan + 1) * Math.PI / 4); v.pr = Math.sin((v.pan + 1) * Math.PI / 4);
    v.gk = 1 - Math.exp(-128 / (Math.max(0.002, p.glide) * sampleRate));   // glide, applied per block
    this.voices.push(v);
  }
  process(inputs, outputs) {
    const dry = outputs[0], L = dry[0], R = dry[1] || dry[0], wet = outputs[1], EL = wet ? wet[0] : null, ER = wet ? (wet[1] || wet[0]) : null, N = L.length;
    L.fill(0); R.fill(0); if (EL) { EL.fill(0); ER.fill(0); }
    const t0 = currentTime, dtB = N / sampleRate;
    if (this.pending.length) { const keep = []; for (const m of this.pending) { if (m.when < t0 + dtB) this.handle(m); else keep.push(m); } this.pending = keep; }
    const sr = sampleRate, lv = [];
    for (let vi = this.voices.length - 1; vi >= 0; vi--) {
      const v = this.voices[vi], p = v.p;
      // per block: glide, brightness smoothing, vibrato, pitch, filter coefficients
      v.note += (v.tgt - v.note) * v.gk; v.br += (v.brT - v.br) * 0.25;
      const held = v.age / sr; const vibIn = p.vib.depth * Math.max(0, Math.min(1, (held - p.vib.delay) / 0.6));
      v.lfo += 2 * Math.PI * p.vib.rate * dtB; const vib = Math.sin(v.lfo) * vibIn;
      const f0 = 440 * Math.pow(2, (v.note + vib - 69) / 12);
      const fc = Math.min(sr * 0.45, Math.max(25, p.filt.base * Math.pow(2, p.filt.env * v.fl + p.filt.bright * (v.br - 0.5) * 2 + p.filt.kt * (v.note - 60) / 12)));
      const g = Math.tan(Math.PI * fc / sr), kq = 2 - 1.9 * p.filt.res, a1 = 1 / (1 + g * (g + kq)), a2 = g * a1, a3 = g * a2;
      const fm = p.fm, osc = p.osc, nO = osc.length, dts = v.dts;
      for (let o = 0; o < nO; o++) dts[o] = f0 * Math.pow(2, (osc[o].oct || 0) + (osc[o].det || 0) / 1200) / sr;
      const dt2 = fm ? f0 * fm.ratio / sr : 0, subDt = f0 / 2 / sr;
      let peak = 0;
      for (let i = 0; i < N; i++) {
        // envelopes
        if (v.stage === 0) { v.l += (1.25 - v.l) * v.ak; if (v.l >= 1) { v.l = 1; v.stage = 1; } }
        else if (v.stage === 1) v.l += (p.aenv.s - v.l) * v.dk; else v.l += -v.l * v.rk;
        if (v.fstage === 0) { v.fl += (1.25 - v.fl) * v.fak; if (v.fl >= 1) { v.fl = 1; v.fstage = 1; } }
        else if (v.stage === 2) v.fl += -v.fl * v.frk; else v.fl += (p.fenv.s - v.fl) * v.fdk;
        // oscillators
        let x = 0;
        if (fm) {
          v.ph2 += dt2; if (v.ph2 >= 1) v.ph2 -= 1; v.fmE = v.fmE * v.fmK; const idx = fm.idx * (fm.floor + (1 - fm.floor) * v.fmE) * (0.6 + 0.8 * v.br) * v.vel;
          const mod = Math.sin(v.ph2 * 6.283185307179586) * idx;
          for (let o = 0; o < nO; o++) { v.ph[o] += dts[o]; if (v.ph[o] >= 1) v.ph[o] -= 1; x += Math.sin(v.ph[o] * 6.283185307179586 + mod) * osc[o].lvl; }
        } else {
          for (let o = 0; o < nO; o++) {
            const d = dts[o]; let t = v.ph[o] + d; if (t >= 1) t -= 1; v.ph[o] = t; const w = osc[o].w; let s;
            if (w === 0) s = 2 * t - 1 - blep(t, d);                                   // saw
            else if (w === 1) { s = (t < 0.5 ? 1 : -1) + blep(t, d) - blep(t < 0.5 ? t + 0.5 : t - 0.5, d); }   // square
            else if (w === 2) { const q = (t < 0.5 ? 1 : -1) + blep(t, d) - blep(t < 0.5 ? t + 0.5 : t - 0.5, d); v.tri[o] = v.tri[o] * 0.9995 + q * 4 * d; s = v.tri[o]; }   // triangle
            else s = Math.sin(t * 6.283185307179586);
            x += s * osc[o].lvl;
          }
        }
        if (p.sub) { v.ph2 += subDt; if (v.ph2 >= 1) v.ph2 -= 1; x += Math.sin(v.ph2 * 6.283185307179586) * p.sub; }
        if (p.noise) x += (Math.random() * 2 - 1) * p.noise;
        // filter (state-variable low-pass), a touch of saturation
        const v3 = x - v.ic2, v1 = a1 * v.ic1 + a2 * v3, v2 = v.ic2 + a2 * v.ic1 + a3 * v3; v.ic1 = 2 * v1 - v.ic1; v.ic2 = 2 * v2 - v.ic2;
        let y = p.filt.on ? v2 : x; y = y / (1 + 0.25 * (y < 0 ? -y : y));
        const out = y * v.l * v.vel * p.gain;
        const a = out < 0 ? -out : out; if (a > peak) peak = a;
        L[i] += out * v.pl; R[i] += out * v.pr;
        if (EL && v.send) { const e = out * v.send; EL[i] += e * v.pl; ER[i] += e * v.pr; }
      }
      v.age += N; v.peak = peak;
      if (v.rel && peak < 1e-4) { if (++v.quiet > 6) { this.voices.splice(vi, 1); continue; } }
      lv.push(v.id, +v.note.toFixed(2), +peak.toFixed(3), v.rel ? 1 : 0);
    }
    if (++this.blockN % 4 === 0) this.port.postMessage({ type: 'lv', lv });
    return true;
  }
}
function blep(t, dt) {
  if (t < dt) { t /= dt; return t + t - t * t - 1; }
  if (t > 1 - dt) { t = (t - 1) / dt; return t * t + t + t + 1; }
  return 0;
}
registerProcessor('keys-synth', KeysSynth);
