// Standard MIDI File reader and MIDI -> ES-1 steps converter (quantise, length, trim).
import { GRIDS } from './es1.js';

export function parseMidiFile(buf) {
  const d = new DataView(buf);
  let pos = 0;
  const str = n => { let s = ''; for (let i = 0; i < n; i++) s += String.fromCharCode(d.getUint8(pos + i)); pos += n; return s; };
  const u32 = () => { const v = d.getUint32(pos); pos += 4; return v; };
  const u16 = () => { const v = d.getUint16(pos); pos += 2; return v; };
  // Some files (RIFF RMID) wrap the SMF; find "MThd".
  const bytes = new Uint8Array(buf);
  for (let i = 0; i < Math.min(bytes.length - 4, 64); i++) if (bytes[i] === 0x4d && bytes[i + 1] === 0x54 && bytes[i + 2] === 0x68 && bytes[i + 3] === 0x64) { pos = i; break; }
  if (str(4) !== 'MThd') throw new Error('Not a MIDI file (no MThd header).');
  const hlen = u32(); const format = u16(); const ntracks = u16(); const division = u16(); pos += hlen - 6;
  if (division & 0x8000) throw new Error('SMPTE-timed MIDI files are not supported.');
  const ppq = division;
  const notes = [], tempos = [], timeSigs = [], trackNames = []; let endTick = 0;
  for (let t = 0; t < ntracks && pos < buf.byteLength; t++) {
    const id = str(4); const len = u32(); const end = pos + len;
    if (id !== 'MTrk') { pos = end; continue; }
    let tick = 0, status = 0; const open = new Map(); let name = '';
    const vlq = () => { let v = 0, c; do { c = d.getUint8(pos++); v = (v << 7) | (c & 0x7f); } while (c & 0x80); return v; };
    while (pos < end) {
      tick += vlq();
      let st = d.getUint8(pos);
      if (st & 0x80) pos++; else st = status;           // running status
      const type = st & 0xf0, ch = st & 0x0f;
      if (st === 0xff) {
        const mt = d.getUint8(pos++); const ml = vlq(); const at = pos; pos += ml;
        if (mt === 0x51) tempos.push({ tick, bpm: 60000000 / ((d.getUint8(at) << 16) | (d.getUint8(at + 1) << 8) | d.getUint8(at + 2)) });
        else if (mt === 0x58) timeSigs.push({ tick, num: d.getUint8(at), den: 2 ** d.getUint8(at + 1) });
        else if (mt === 0x03 && !name) name = new TextDecoder().decode(bytes.slice(at, at + ml)).trim();
        else if (mt === 0x2f) { endTick = Math.max(endTick, tick); break; }
      } else if (st === 0xf0 || st === 0xf7) { const l = vlq(); pos += l; }
      else {
        status = st;
        if (type === 0x90 || type === 0x80) {
          const note = d.getUint8(pos++), vel = d.getUint8(pos++);
          const key = ch * 128 + note;
          if (type === 0x90 && vel > 0) {
            const n = { track: t, ch, note, vel, tick, dur: ppq / 4 };
            notes.push(n); open.set(key, n);
          } else if (open.has(key)) { const n = open.get(key); n.dur = Math.max(1, tick - n.tick); open.delete(key); }
        } else if (type === 0xc0 || type === 0xd0) pos += 1;
        else pos += 2;
      }
    }
    trackNames[t] = name;
    pos = end;
  }
  notes.sort((a, b) => a.tick - b.tick);
  return { format, ppq, notes, tempos, timeSigs, trackNames, endTick };
}

const DRUM_NAMES = {
  35: 'Kick 2', 36: 'Kick', 37: 'Rimshot', 38: 'Snare', 39: 'Clap', 40: 'Snare 2', 41: 'Low Tom 2', 42: 'Closed Hat',
  43: 'Low Tom', 44: 'Pedal Hat', 45: 'Mid Tom 2', 46: 'Open Hat', 47: 'Mid Tom', 48: 'High Tom 2', 49: 'Crash',
  50: 'High Tom', 51: 'Ride', 52: 'China', 53: 'Ride Bell', 54: 'Tambourine', 55: 'Splash', 56: 'Cowbell', 57: 'Crash 2',
  59: 'Ride 2', 60: 'Hi Bongo', 61: 'Lo Bongo', 62: 'Mute Conga', 63: 'Open Conga', 64: 'Low Conga', 69: 'Cabasa', 70: 'Maracas',
  75: 'Claves', 76: 'Hi Block', 77: 'Lo Block',
};
const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export const noteName = n => NOTE_NAMES[n % 12] + (Math.floor(n / 12) - 1);

// Where General-MIDI drums land on the ES-1 by default. 6A/6B and 7A/7B are choke pairs on the ES-1,
// which is exactly how closed/open hats should behave.
const DRUM_ROLE = {
  35: 'kick', 36: 'kick', 38: 'snare', 40: 'snare', 37: 'rim', 39: 'clap', 42: 'chh', 44: 'chh', 46: 'ohh',
  41: 'tom', 43: 'tom', 45: 'tom', 47: 'tom', 48: 'tom', 50: 'tom', 49: 'cym', 52: 'cym', 55: 'cym', 57: 'cym',
  51: 'ride', 53: 'ride', 59: 'ride', 54: 'perc', 56: 'perc', 60: 'perc', 61: 'perc', 62: 'perc', 63: 'perc', 64: 'perc',
  69: 'perc', 70: 'perc', 75: 'perc', 76: 'perc', 77: 'perc',
};
const ROLE_PART = { kick: 0, snare: 1, clap: 2, rim: 2, tom: 3, perc: 4, chh: 5, ohh: 6, cym: 7, ride: 8 };
export const ROLE_SOUND = { kick: 'kick', snare: 'snare', clap: 'clap', rim: 'rim', tom: 'tom', perc: 'cowbell', chh: 'chh', ohh: 'ohh', cym: 'crash', ride: 'ride' };

/** How long the music is, in bars from `startBar`: the bar holding the last note, or the
 * end-of-track marker when it sits on a bar line just after it (DAW loops often end with empty beats). */
export function songBars(midi, startBar = 0) {
  const ts = midi.timeSigs[0] || { num: 4, den: 4 };
  const tpb = midi.ppq * 4 * ts.num / ts.den, t0 = startBar * tpb;
  const after = midi.notes.filter(n => n.tick >= t0 - tpb / 32);
  if (!after.length) return 1;
  const last = after.reduce((m, n) => Math.max(m, n.tick), 0);
  let bars = Math.floor((last - t0 + tpb / 32) / tpb) + 1;
  const eot = midi.endTick - t0, eotBars = Math.round(eot / tpb);
  if (eotBars > bars && Math.abs(eot - eotBars * tpb) < tpb / 32) bars = eotBars;
  return Math.max(1, bars);
}

/**
 * Quantise the MIDI from `startBar` (0-based) onto the ES-1 grid `scale` (index into GRIDS).
 * `pages` = pattern Length 1-4, or 'auto' = as long as the music, up to the 4-page maximum.
 * Anything past the end of the pattern is cut off.
 * Steps come back in ES-1 storage order (page*16 + key), 64 slots.
 * Returns { tempo, pages, bars, songBars, trimmed, sources: [{id, label, isDrum, note, track, ch, steps[64], vel[64], role}] }.
 */
export function convert(midi, { startBar = 0, scale = 0, pages = 'auto' } = {}) {
  const g = GRIDS[scale] || GRIDS[0];
  const ts = midi.timeSigs[0] || { num: 4, den: 4 };
  const ticksPerBar = midi.ppq * 4 * ts.num / ts.den;
  const stepTicks = ticksPerBar / g.perBar;
  const len = songBars(midi, startBar);                       // music length in bars
  const autoPages = Math.ceil(len * g.perBar / g.perPage - 1e-9);
  const nPages = Math.max(1, Math.min(4, pages === 'auto' ? autoPages : +pages));
  const nSteps = nPages * g.perPage;                          // musical steps in the pattern
  const t0 = startBar * ticksPerBar;
  const tempoAt = tick => { let bpm = 120; for (const t of midi.tempos) if (t.tick <= tick) bpm = t.bpm; return bpm; };
  const sources = new Map();
  let dropped = 0;
  for (const n of midi.notes) {
    const m = Math.round((n.tick - t0) / stepTicks);          // nearest grid step
    if (m < 0) continue;
    if (m >= nSteps) { dropped++; continue; }                 // past the end: cut off
    const step = Math.floor(m / g.perPage) * 16 + (m % g.perPage);
    const isDrum = n.ch === 9;
    const id = isDrum ? 'd' + n.note : `t${n.track}c${n.ch}n${n.note}`;
    if (!sources.has(id)) {
      const tn = midi.trackNames[n.track];
      sources.set(id, {
        id, isDrum, note: n.note, track: n.track, ch: n.ch,
        label: isDrum ? (DRUM_NAMES[n.note] || 'Drum ' + n.note) + ` (${n.note})` : `${tn || 'Track ' + (n.track + 1)} · ${noteName(n.note)}`,
        role: isDrum ? DRUM_ROLE[n.note] || 'perc' : 'pitched',
        steps: new Array(64).fill(false), vel: new Array(64).fill(0),
      });
    }
    const s = sources.get(id);
    s.steps[step] = true; s.vel[step] = Math.max(s.vel[step], n.vel);
  }
  const list = [...sources.values()].sort((a, b) => (b.isDrum - a.isDrum) || a.track - b.track || a.note - b.note);
  const lastTick = midi.notes.reduce((m, n) => Math.max(m, n.tick), 0);
  const totalBars = Math.max(1, Math.ceil(midi.endTick / ticksPerBar - 1e-9), Math.floor(lastTick / ticksPerBar) + 1);
  return {
    tempo: Math.round(tempoAt(t0) * 10) / 10, pages: nPages, bars: nSteps / g.perBar, songBars: len,
    trimmed: dropped, sources: list, timeSig: ts, totalBars,
  };
}

/**
 * Default source -> part assignment.
 * Drums go by role. Pitched notes: each distinct pitch gets its own free part (the app then makes
 * a re-pitched copy of that part's sample), lowest notes first.
 */
export function autoAssign(sources) {
  const assign = {}; const taken = new Set();
  for (const s of sources.filter(s => s.isDrum)) {
    let p = ROLE_PART[s.role] ?? 4;
    // If two different roles collide on a part, try to find a free one.
    if (taken.has(p) && ![...Object.entries(assign)].some(([id, q]) => q === p && sources.find(x => x.id === id)?.role === s.role)) {
      const free = [0, 1, 2, 3, 4, 7, 8].find(q => !taken.has(q));
      if (free !== undefined) p = free;
    }
    assign[s.id] = p; taken.add(p);
  }
  const pitched = sources.filter(s => !s.isDrum).sort((a, b) => a.note - b.note);
  const order = [0, 1, 2, 3, 4, 7, 8, 5, 6];
  for (const s of pitched) {
    const free = order.find(q => !taken.has(q));
    if (free === undefined) { assign[s.id] = -1; continue; }   // no room: ignored (user can reassign)
    assign[s.id] = free; taken.add(free);
  }
  return assign;
}
