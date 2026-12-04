// Korg ES-1 pattern data: build, encode, decode.
// Source: "KORG ES-1 MIDI IMPLEMENTATION" (TABLE2 Pattern Parameters, 1732 bytes; NOTE2 7-bit encoding).
// The ES-1mkII uses the same pattern format as the ES-1 (it mainly adds sample memory).

export const PATTERN_SIZE = 1732;
export const STEPS = 64;

// The 9 sample parts in data order, then Slice and Audio In.
export const PARTS = ['1', '2', '3', '4', '5', '6A', '6B', '7A', '7B'];
const PART_BASE = [268, 396, 524, 652, 780, 908, 1036, 1164, 1292];   // 6 params + 8 step bytes + 114 motion bytes each
const SLICE_BASE = 1420;
const AUDIO_IN_BASE = 1549;
const ACCENT_STEPS = 1660;
const ACCENT_MOTION = 1668;
export const STEREO_CAPABLE = [true, false, true, false, false, false, false, false, false]; // parts 1 and 3

// Scale/Beat (TABLE2 byte 2 b5,4). A pattern is 1-4 "pages" (Length); each page is one row of the
// 16 step keys. Triplet beats use only the first 12 keys of a page. Step data is always stored as
// page*16 + key, so a triplet page leaves bits 12-15 empty.
//   perPage = steps on one page, perBar = steps in one 4/4 bar
export const GRIDS = [
  { name: '16th', perPage: 16, perBar: 16 },
  { name: '32nd', perPage: 16, perBar: 32 },
  { name: '8th triplet', perPage: 12, perBar: 12 },
  { name: '16th triplet', perPage: 12, perBar: 24 },
];
/** Storage indices (0-63) the sequencer plays, in order, for a pattern's scale and length. */
export function playOrder(scale, length) {
  const g = GRIDS[scale] || GRIDS[0]; const out = [];
  for (let pg = 0; pg < length; pg++) for (let k = 0; k < g.perPage; k++) out.push(pg * 16 + k);
  return out;
}

export const EFFECT_TYPES =['Reverb', 'Flanger/Chorus', 'Phaser', 'Ring Mod', 'Pitch Shifter', 'Compressor',
  'Distortion', 'Decimator', 'Isolator', 'Resonance Filter', 'Wah'];

export function defaultPattern() {
  return {
    tempo: 120.0, length: 4, scale: 0, rollType: 0, swing: 0,
    fxType: 0, fxEdit1: 64, fxEdit2: 64, fxSend: false,
    delayDepth: 0, delayTime: 64, delaySync: true,
    accentLevel: 100,
    parts: PARTS.map((name, i) => ({
      name, sample: i, stereo: false, used: false,
      filter: 127, level: 110, pan: 64, pitch: 64,
      reverse: false, roll: false, effect: false,
      steps: new Array(STEPS).fill(false),
    })),
    accent: new Array(STEPS).fill(false),
  };
}

const OFF = v => 0x80 | (v & 0x7f);   // motion-sequence value with MSB set = "Off" (no motion recorded)

function writeSteps(b, at, steps) {
  for (let byte = 0; byte < 8; byte++) {
    let v = 0;
    for (let bit = 0; bit < 8; bit++) if (steps[byte * 8 + bit]) v |= 1 << bit;
    b[at + byte] = v;
  }
}
function readSteps(b, at) {
  const s = [];
  for (let i = 0; i < STEPS; i++) s.push(!!(b[at + (i >> 3)] & (1 << (i & 7))));
  return s;
}

/** Pattern object -> 1732 raw bytes (TABLE2). */
export function patternToBytes(p) {
  const b = new Uint8Array(PATTERN_SIZE);
  // Tempo: 16 bits = 0 iiiiiiiii 00 ffff  (integer 20..300, tenths 0..9)
  const t = Math.max(20, Math.min(300, p.tempo));
  let ti = Math.floor(t), tf = Math.round((t - ti) * 10);
  if (tf === 10) { ti++; tf = 0; }
  const word = (ti << 6) | tf;
  b[0] = (word >> 8) & 0xff; b[1] = word & 0xff;
  b[2] = ((p.rollType & 3) << 6) | ((p.scale & 3) << 4) | ((p.length - 1) & 3);
  b[3] = p.swing;
  b[4] = p.fxType; b[5] = p.fxEdit1; b[6] = p.fxEdit2; b[7] = 0;
  b[8] = p.delayDepth; b[9] = p.delayTime; b[10] = (p.delaySync ? 2 : 0);
  b[11] = p.accentLevel & 0x7f;
  for (let i = 0; i < 64; i++) {           // FX / delay motion data: all "off"
    b[12 + i] = OFF(p.fxEdit1); b[76 + i] = OFF(p.fxEdit2); b[140 + i] = OFF(p.delayDepth); b[204 + i] = OFF(p.delayTime);
  }
  p.parts.forEach((pt, i) => {
    const a = PART_BASE[i];
    b[a] = ((pt.stereo && STEREO_CAPABLE[i]) ? 0x80 : 0) | (pt.sample & 0x7f);
    b[a + 1] = pt.filter; b[a + 2] = pt.level; b[a + 3] = pt.pan; b[a + 4] = pt.pitch;
    b[a + 5] = (pt.used ? 0 : 0x80) | (pt.reverse ? 4 : 0) | (pt.roll ? 2 : 0) | (pt.effect ? 1 : 0);
    writeSteps(b, a + 6, pt.steps);
    writeMotionOff(b, a + 14, pt.pitch);
  });
  // Slice part: unused
  b[SLICE_BASE] = 0; b[SLICE_BASE + 1] = 127; b[SLICE_BASE + 2] = 100; b[SLICE_BASE + 3] = 64; b[SLICE_BASE + 4] = 64; b[SLICE_BASE + 5] = 0x80;
  writeMotionOff(b, SLICE_BASE + 14, 64);
  // Audio In: silent, no steps
  b[AUDIO_IN_BASE] = 127; b[AUDIO_IN_BASE + 1] = 0; b[AUDIO_IN_BASE + 2] = 64; b[AUDIO_IN_BASE + 3] = 32; b[AUDIO_IN_BASE + 4] = 0;
  b[1562] = 0; b[1563] = 0; for (let i = 0; i < 64; i++) b[1564 + i] = OFF(0);
  writeSteps(b, ACCENT_STEPS, p.accent);
  for (let i = 0; i < 64; i++) b[ACCENT_MOTION + i] = OFF(p.accentLevel);
  return b;
}
function writeMotionOff(b, at, knob) {
  b[at] = 0; b[at + 1] = 0;                       // type Off, destination Pitch
  for (let i = 0; i < 64; i++) b[at + 2 + i] = OFF(knob);
  // switch tables (66..113) stay 0
}

/** 1732 raw bytes -> pattern object. */
export function bytesToPattern(b) {
  const p = defaultPattern();
  const word = (b[0] << 8) | b[1];
  p.tempo = (word >> 6) + (word & 0xf) / 10;
  p.rollType = (b[2] >> 6) & 3; p.scale = (b[2] >> 4) & 3; p.length = (b[2] & 3) + 1;
  p.swing = b[3]; p.fxType = b[4]; p.fxEdit1 = b[5]; p.fxEdit2 = b[6];
  p.delayDepth = b[8]; p.delayTime = b[9]; p.delaySync = !!(b[10] & 2);
  p.accentLevel = b[11] & 0x7f;
  p.parts.forEach((pt, i) => {
    const a = PART_BASE[i];
    pt.stereo = !!(b[a] & 0x80); pt.sample = b[a] & 0x7f;
    pt.filter = b[a + 1]; pt.level = b[a + 2]; pt.pan = b[a + 3]; pt.pitch = b[a + 4];
    pt.used = !(b[a + 5] & 0x80); pt.reverse = !!(b[a + 5] & 4); pt.roll = !!(b[a + 5] & 2); pt.effect = !!(b[a + 5] & 1);
    pt.steps = readSteps(b, a + 6);
  });
  p.accent = readSteps(b, ACCENT_STEPS);
  return p;
}

// ---- NOTE2: 8-bit data <-> 7-bit MIDI data. Each group of 7 bytes becomes 8: first a byte holding
// the 7 MSBs (bit n = MSB of byte n), then the 7 bytes with their MSB cleared.
export function encode7(data) {
  const out = [];
  for (let i = 0; i < data.length; i += 7) {
    const n = Math.min(7, data.length - i);
    let msb = 0;
    for (let k = 0; k < n; k++) if (data[i + k] & 0x80) msb |= 1 << k;
    out.push(msb);
    for (let k = 0; k < n; k++) out.push(data[i + k] & 0x7f);
  }
  return out;
}
export function decode7(data) {
  const out = [];
  for (let i = 0; i < data.length; i += 8) {
    const msb = data[i];
    for (let k = 0; k < 7 && i + 1 + k < data.length; k++) out.push(data[i + 1 + k] | (((msb >> k) & 1) << 7));
  }
  return new Uint8Array(out);
}

const header = ch => [0xf0, 0x42, 0x30 | ((ch - 1) & 0x0f), 0x57];

/** CURRENT PATTERN DATA DUMP (function 40h). ch = the ES-1's Global MIDI channel (1-16). */
export function patternDump(p, ch = 1) {
  return new Uint8Array([...header(ch), 0x40, ...encode7(patternToBytes(p)), 0xf7]);
}
/** PATTERN WRITE REQUEST (11h): stores the current pattern into A01..B64 (0..127). */
export const patternWriteRequest = (num, ch = 1) => new Uint8Array([...header(ch), 0x11, 0x00, num & 0x7f, 0xf7]);
export const patternDumpRequest = (ch = 1) => new Uint8Array([...header(ch), 0x10, 0xf7]);
export const patternName = n => (n < 64 ? 'A' : 'B') + String((n % 64) + 1).padStart(2, '0');

/** Parse a SysEx message from an ES-1. Returns {type, pattern?}. */
export function parseSysex(msg) {
  if (msg[0] !== 0xf0 || msg[1] !== 0x42 || (msg[2] & 0xf0) !== 0x30 || msg[3] !== 0x57) return { type: 'other' };
  const fn = msg[4];
  const names = { 0x23: 'load-ok', 0x24: 'load-error', 0x26: 'format-error', 0x21: 'write-ok', 0x22: 'write-error' };
  if (names[fn]) return { type: names[fn] };
  if (fn === 0x40) {
    const end = msg[msg.length - 1] === 0xf7 ? msg.length - 1 : msg.length;
    const raw = decode7(msg.slice(5, end));
    if (raw.length < PATTERN_SIZE) return { type: 'bad-size', size: raw.length };
    return { type: 'pattern', pattern: bytesToPattern(raw) };
  }
  return { type: 'fn-' + fn.toString(16) };
}
