import { GRIDS, playOrder } from './es1.js';
// Sounds: built-in synthesized drums/tones, decoding uploads, rendering to ES-1 format
// (mono, 16-bit, 32 kHz), WAV writing, and a pattern preview player.

export const ES1_RATE = 32000;

// ---------------------------------------------------------------------------
// Built-in sounds (rendered straight into Float32Arrays at 32 kHz)
// ---------------------------------------------------------------------------
let seed = 1;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
const env = (t, a, d) => (t < a ? t / a : Math.exp(-(t - a) / d));
function make(len, fn) {
  seed = 7;
  const n = Math.round(len * ES1_RATE), out = new Float32Array(n);
  let state = {};
  for (let i = 0; i < n; i++) out[i] = fn(i / ES1_RATE, state, i);
  return out;
}
// simple one-pole filters for noise shaping
const hp = (s, x, a) => { const y = a * ((s.hy || 0) + x - (s.hx || 0)); s.hx = x; s.hy = y; return y; };
const lp = (s, k, x, a) => (s[k] = (s[k] || 0) + a * (x - (s[k] || 0)));
// band-limited-ish saw via phase (fine for low notes; the ES-1 itself is 32 kHz)
function synthTone(type, note, len) {
  const f = 440 * 2 ** ((note - 69) / 12);
  return make(len, (t, s) => {
    s.ph = ((s.ph || 0) + f / ES1_RATE) % 1;
    const saw = 2 * s.ph - 1, sq = s.ph < 0.5 ? 1 : -1;
    if (type === 'bass') { const cut = 0.03 + 0.25 * Math.exp(-t / 0.12); return lp(s, 'a', lp(s, 'b', saw * 0.7 + sq * 0.3, cut), cut) * env(t, 0.002, 0.35) * 1.4; }
    if (type === 'pluck') { const cut = 0.05 + 0.5 * Math.exp(-t / 0.08); return lp(s, 'a', saw, cut) * env(t, 0.001, 0.25); }
    if (type === 'stab') { s.p2 = ((s.p2 || 0) + f * 1.007 / ES1_RATE) % 1; const cut = 0.1 + 0.4 * Math.exp(-t / 0.15);
      return lp(s, 'a', (saw + 2 * s.p2 - 1) * 0.5, cut) * env(t, 0.003, 0.3); }
    if (type === 'sine') return Math.sin(2 * Math.PI * s.ph) * env(t, 0.004, 0.6);
    return saw;
  });
}
export const BUILTINS = {
  kick:  { label: 'Kick', make: () => make(0.6, (t, s) => { s.ph = (s.ph || 0) + (45 + 110 * Math.exp(-t / 0.035)) / ES1_RATE; return Math.sin(2 * Math.PI * s.ph) * env(t, 0.001, 0.22) + rnd() * 0.15 * Math.exp(-t / 0.004); }) },
  snare: { label: 'Snare', make: () => make(0.35, (t, s) => { s.ph = (s.ph || 0) + 185 / ES1_RATE; return Math.sin(2 * Math.PI * s.ph) * 0.5 * env(t, 0.001, 0.05) + hp(s, rnd(), 0.6) * 0.8 * env(t, 0.001, 0.09); }) },
  clap:  { label: 'Clap', make: () => make(0.4, (t, s) => { const bursts = [0, 0.011, 0.022, 0.034]; let e = 0; for (const b of bursts) if (t >= b) e = Math.max(e, Math.exp(-(t - b) / (b === 0.034 ? 0.11 : 0.006)));
      return lp(s, 'a', hp(s, rnd(), 0.8), 0.45) * e * 1.6; }) },
  rim:   { label: 'Rimshot', make: () => make(0.12, (t, s) => { s.ph = (s.ph || 0) + 1700 / ES1_RATE; return (Math.sin(2 * Math.PI * s.ph) * 0.6 + hp(s, rnd(), 0.5) * 0.4) * env(t, 0.0005, 0.018); }) },
  tom:   { label: 'Tom', make: () => make(0.5, (t, s) => { s.ph = (s.ph || 0) + (110 + 60 * Math.exp(-t / 0.06)) / ES1_RATE; return Math.sin(2 * Math.PI * s.ph) * env(t, 0.001, 0.18); }) },
  cowbell: { label: 'Cowbell', make: () => make(0.4, (t, s) => { s.a = ((s.a || 0) + 540 / ES1_RATE) % 1; s.b = ((s.b || 0) + 800 / ES1_RATE) % 1;
      return lp(s, 'f', ((s.a < 0.5 ? 1 : -1) + (s.b < 0.5 ? 1 : -1)) * 0.4, 0.5) * (0.6 * Math.exp(-t / 0.02) + 0.4 * Math.exp(-t / 0.12)); }) },
  chh:   { label: 'Closed Hat', make: () => make(0.12, (t, s) => hp(s, rnd(), 0.92) * env(t, 0.0005, 0.025) * 0.9) },
  ohh:   { label: 'Open Hat', make: () => make(0.6, (t, s) => hp(s, rnd(), 0.92) * env(t, 0.001, 0.2) * 0.8) },
  crash: { label: 'Crash', make: () => make(1.6, (t, s) => hp(s, rnd(), 0.85) * env(t, 0.002, 0.6) * 0.7) },
  ride:  { label: 'Ride', make: () => make(1.2, (t, s) => { s.a = ((s.a || 0) + 3100 / ES1_RATE) % 1; return (hp(s, rnd(), 0.9) * 0.4 + Math.sin(2 * Math.PI * s.a) * 0.25) * env(t, 0.001, 0.45); }) },
  bass:  { label: 'Synth Bass (C2)', root: 36, make: () => synthTone('bass', 36, 0.8) },
  pluck: { label: 'Synth Pluck (C4)', root: 60, make: () => synthTone('pluck', 60, 0.7) },
  stab:  { label: 'Synth Stab (C4)', root: 60, make: () => synthTone('stab', 60, 0.6) },
  sine:  { label: 'Sine / 808 (C2)', root: 36, make: () => synthTone('sine', 36, 1.0) },
};
const builtinCache = new Map();
export function builtinData(key) {
  if (!builtinCache.has(key)) builtinCache.set(key, BUILTINS[key].make());
  return builtinCache.get(key);
}

// ---------------------------------------------------------------------------
// Uploaded files -> mono Float32Array at 32 kHz
// ---------------------------------------------------------------------------
export async function decodeFile(ctx, arrayBuffer) {
  const ab = await ctx.decodeAudioData(arrayBuffer);
  const len = Math.ceil(ab.duration * ES1_RATE);
  const off = new OfflineAudioContext(1, Math.max(1, len), ES1_RATE);
  const src = off.createBufferSource(); src.buffer = ab; src.connect(off.destination); src.start();
  const r = await off.startRendering();       // also mixes stereo to mono
  return r.getChannelData(0).slice();
}

/** Re-pitch by semitones (like speeding a tape up/down), trim silence at the end, cap length, normalise. */
export function renderForES1(data, semis = 0, { maxSec = 8, normalize = true } = {}) {
  const ratio = 2 ** (semis / 12);
  const n = Math.min(Math.floor(data.length / ratio), Math.round(maxSec * ES1_RATE));
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = i * ratio, j = Math.floor(x), f = x - j;
    out[i] = (data[j] || 0) * (1 - f) + (data[j + 1] || 0) * f;
  }
  // trim trailing near-silence
  let end = n; while (end > 1 && Math.abs(out[end - 1]) < 0.0005) end--;
  const res = out.slice(0, Math.max(end, 64));
  // short fade at the very end so a cut sample doesn't click
  const fade = Math.min(res.length, 160);
  for (let i = 0; i < fade; i++) res[res.length - 1 - i] *= i / fade;
  if (normalize) { let pk = 0; for (const v of res) pk = Math.max(pk, Math.abs(v)); if (pk > 0) { const g = 0.95 / pk; for (let i = 0; i < res.length; i++) res[i] *= g; } }
  return res;
}

/** 16-bit mono PCM WAV at 32 kHz. */
export function wavBytes(data, rate = ES1_RATE) {
  const n = data.length, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
  const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  w(36, 'data'); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, data[i])) * 32767, true);
  return new Uint8Array(buf);
}

// ---------------------------------------------------------------------------
// Preview player
// ---------------------------------------------------------------------------
export class Player {
  constructor(ctx) {
    this.ctx = ctx; this.master = ctx.createGain(); this.master.gain.value = 0.8; this.master.connect(ctx.destination);
    this.timer = null; this.step = 0; this.onStep = null; this.voices = {};
  }
  bufferFor(data) {
    if (!data) return null;
    if (data._ab) return data._ab;
    const ab = this.ctx.createBuffer(1, data.length, ES1_RATE); ab.copyToChannel(data, 0); data._ab = ab; return ab;
  }
  /** Play one part's sound. part: pattern part, data: Float32Array (already pitched), accent: bool */
  trigger(i, part, data, when = 0, accent = false, accentLevel = 100) {
    const ab = this.bufferFor(data); if (!ab) return;
    const ctx = this.ctx, t = when || ctx.currentTime;
    // 6A/6B and 7A/7B choke each other on the ES-1
    const group = i === 5 || i === 6 ? 'g6' : i === 7 || i === 8 ? 'g7' : 'p' + i;
    const prev = this.voices[group];
    if (prev) { try { prev.g.gain.setTargetAtTime(0, t, 0.004); prev.s.stop(t + 0.05); } catch {} }
    const s = ctx.createBufferSource(); s.buffer = part.reverse ? reversed(ctx, ab) : ab;
    s.playbackRate.value = 2 ** ((part.pitch - 64) / 64 * 12 / 12);   // ES-1 pitch knob: approx. ±1 octave in preview
    const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 80 * 2 ** (part.filter / 127 * 8); f.Q.value = 0.7;
    const g = ctx.createGain(); g.gain.value = (part.level / 127) * (accent ? 1 + accentLevel / 127 * 0.6 : 0.75);
    const p = ctx.createStereoPanner(); p.pan.value = (part.pan - 64) / 64;
    s.connect(f).connect(g).connect(p).connect(this.master);
    s.start(t); this.voices[group] = { s, g };
  }
  play(getState) {
    this.stop();
    const ctx = this.ctx; let next = ctx.currentTime + 0.06; this.step = 0;
    const tick = () => {
      const st = getState(); const order = playOrder(st.pattern.scale, st.pattern.length); const total = order.length;
      const perBar = GRIDS[st.pattern.scale]?.perBar || 16;
      while (next < ctx.currentTime + 0.12) {
        const step = order[this.step % total], p = st.pattern;
        const spb = 60 / p.tempo * 4 / perBar;
        const swing = (this.step % total) % 2 ? spb * 2 * (p.swing / 100) : 0;     // swing delays the off-beat 16ths
        p.parts.forEach((pt, i) => { if (pt.steps[step] && st.data[i]) this.trigger(i, pt, st.data[i], next + swing, p.accent[step], p.accentLevel); });
        const shown = step, at = next;
        setTimeout(() => this.onStep && this.onStep(shown), Math.max(0, (at - ctx.currentTime) * 1000));
        next += spb; this.step++;
      }
    };
    tick(); this.timer = setInterval(tick, 25);
  }
  stop() { clearInterval(this.timer); this.timer = null; this.onStep && this.onStep(-1); }
  get playing() { return !!this.timer; }
}
const revCache = new WeakMap();
function reversed(ctx, ab) {
  if (revCache.has(ab)) return revCache.get(ab);
  const r = ctx.createBuffer(1, ab.length, ab.sampleRate); const d = ab.getChannelData(0).slice().reverse(); r.copyToChannel(d, 0);
  revCache.set(ab, r); return r;
}
