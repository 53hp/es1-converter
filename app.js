import { PARTS, STEPS, GRIDS, EFFECT_TYPES, defaultPattern, patternDump, patternWriteRequest, patternDumpRequest,
  patternName, parseSysex } from './es1.js';
import { parseMidiFile, convert, songBars, autoAssign, ROLE_SOUND, noteName } from './midi-file.js';
import { BUILTINS, builtinData, decodeFile, renderForES1, wavBytes, Player, ES1_RATE } from './audio.js';
import { makeZip } from './zip.js';

// ======================================================================
// State
// ======================================================================
const S = {
  pattern: defaultPattern(),
  sound: PARTS.map(() => ({ src: null, note: null, tune: 0 })),   // src: 'b:kick' (built-in) or 'f:3' (uploaded file)
  files: [],                       // uploaded samples: {name, data: Float32Array @32k}
  midi: null, midiName: '', conv: null, assign: {},
  melodic: 'b:bass', rootNote: 60,
  part: 0, bar: 0, accentMode: false, shift: false,
};
let ctx = null, player = null, midiAccess = null;
const decoder = new OfflineAudioContext(1, 1, 44100);

const $ = id => document.getElementById(id);
function h(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') e.className = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'style') e.style.cssText = v; else if (v !== false && v != null) e.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k != null) e.append(k.nodeType ? k : document.createTextNode(k));
  return e;
}
function ensureAudio() {
  if (!ctx) { ctx = new AudioContext(); player = new Player(ctx); player.onStep = showPlayStep; player.master.gain.value = master.value / 127 * 0.7; }
  if (ctx.state !== 'running') ctx.resume();
}

// ======================================================================
// Sounds → rendered ES-1 sample data
// ======================================================================
const renderCache = new Map();
const rootOf = src => src?.startsWith('b:') ? (BUILTINS[src.slice(2)].root ?? 60) : S.rootNote;
const semisOf = snd => (snd.note != null ? snd.note - rootOf(snd.src) : 0) + (snd.tune || 0);
function sourceData(src) {
  if (!src) return null;
  if (src.startsWith('b:')) return builtinData(src.slice(2));
  return S.files[+src.slice(2)]?.data || null;
}
function partData(i) {
  const snd = S.sound[i]; if (!snd.src) return null;
  const key = snd.src + '|' + semisOf(snd);
  if (!renderCache.has(key)) { const d = sourceData(snd.src); if (!d) return null; renderCache.set(key, renderForES1(d, semisOf(snd))); }
  return renderCache.get(key);
}
const soundLabel = src => !src ? '—' : src.startsWith('b:') ? BUILTINS[src.slice(2)].label : (S.files[+src.slice(2)]?.name || '?');

/** Give each distinct sound a sample number (shared if two parts use the identical sound). */
function sampleMap() {
  const first = Math.max(0, Math.min(99, +$('firstSample').value || 0));
  const keys = new Map(); let n = first;
  S.sound.forEach((snd, i) => {
    if (!snd.src) return;
    const key = snd.src + '|' + semisOf(snd);
    if (!keys.has(key)) keys.set(key, { num: n++, parts: [], snd });
    keys.get(key).parts.push(i);
  });
  return keys;
}
function syncPatternSamples() {
  for (const { num, parts } of sampleMap().values()) for (const i of parts) { S.pattern.parts[i].sample = Math.min(99, num); }
  S.sound.forEach((snd, i) => { if (snd.src) S.pattern.parts[i].used = true; });
}

// ======================================================================
// MIDI file → pattern
// ======================================================================
function rebuildFromMidi(freshSounds) {
  if (!S.midi) return;
  const scale = +$('grid').value;
  fillLengthOptions(scale);
  const conv = S.conv = convert(S.midi, { startBar: +$('startBar').value, scale, pages: $('bars').value });
  const p = S.pattern;
  p.tempo = conv.tempo; p.length = conv.pages; p.scale = scale;
  p.parts.forEach(pt => pt.steps.fill(false)); p.accent.fill(false);
  const maxVel = new Array(STEPS).fill(0), vels = new Set();
  const gotNote = new Set();
  // Accent on the ES-1 applies to the whole step, so judge it from the drums when there are any.
  const hasDrums = conv.sources.some(s => s.isDrum && S.assign[s.id] >= 0);
  for (const s of conv.sources) {
    const i = S.assign[s.id]; if (i == null || i < 0) continue;
    s.steps.forEach((on, k) => {
      if (!on) return;
      p.parts[i].steps[k] = true;
      if (s.isDrum || !hasDrums) { maxVel[k] = Math.max(maxVel[k], s.vel[k]); vels.add(s.vel[k]); }
    });
    const snd = S.sound[i];
    if (!s.isDrum) {
      if (!gotNote.has(i)) { snd.note = s.note; gotNote.add(i); }
      if (freshSounds && !snd.src?.startsWith('f:')) snd.src = S.melodic;
      if (!snd.src) snd.src = S.melodic;
    } else {
      if (!gotNote.has(i)) snd.note = null;
      if ((freshSounds && !snd.src?.startsWith('f:')) || !snd.src) snd.src = 'b:' + ROLE_SOUND[s.role];
    }
    p.parts[i].used = true;
  }
  if ($('useAccent').checked && vels.size > 1) {
    const th = +$('accentVel').value || 100;
    maxVel.forEach((v, k) => { p.accent[k] = v >= th; });
  }
  S.bar = 0;
  refreshAll();
  showLengthInfo();
}

// Length choices depend on the grid: 4 pages = 4 bars of 16ths / 8th triplets, 2 bars of 32nds / 16th triplets.
const fmtBars = b => (b === 0.5 ? '½' : Number.isInteger(b) ? String(b) : Math.floor(b) + '½') + (b > 1 ? ' bars' : ' bar');
function fillLengthOptions(scale) {
  const sel = $('bars'), keep = sel.value || 'auto', g = GRIDS[scale];
  const auto = S.midi ? Math.min(4, Math.ceil(songBars(S.midi, +$('startBar').value) * g.perBar / g.perPage - 1e-9)) : 4;
  sel.replaceChildren(h('option', { value: 'auto' }, `Auto (${fmtBars(auto * g.perPage / g.perBar)})`),
    ...[1, 2, 3, 4].map(n => h('option', { value: n }, fmtBars(n * g.perPage / g.perBar) + ` (${n * g.perPage} steps)`)));
  sel.value = keep;
}
function showLengthInfo() {
  const c = S.conv; if (!c) return;
  const g = GRIDS[S.pattern.scale];
  let msg = `Pattern: ${fmtBars(c.bars)} of ${g.name}, ${c.pages * g.perPage} steps.`;
  if (c.songBars > c.bars) msg += ` The MIDI is ${fmtBars(c.songBars)} from the start bar, so everything after ${fmtBars(c.bars)} is cut off` + (c.trimmed ? ` (${c.trimmed} notes).` : '.');
  else if (c.trimmed) msg += ` ${c.trimmed} note(s) past the end were cut off.`;
  $('lengthInfo').textContent = msg;
}

async function loadMidiFile(file) {
  try {
    S.midi = parseMidiFile(await file.arrayBuffer()); S.midiName = file.name.replace(/\.[^.]+$/, '');
  } catch (e) { setStatus('Could not read that MIDI file: ' + e.message, true); return; }
  const c0 = convert(S.midi, { startBar: 0 });
  const sb = $('startBar');
  sb.replaceChildren(...Array.from({ length: Math.max(1, c0.totalBars) }, (_, i) => h('option', { value: i }, String(i + 1))));
  // Start at the first bar that has notes
  const firstTick = S.midi.notes[0]?.tick || 0;
  const ts = c0.timeSig; const tpb = S.midi.ppq * 4 * ts.num / ts.den;
  sb.value = Math.floor(firstTick / tpb);
  $('bars').value = 'auto';
  const c = convert(S.midi, { startBar: +sb.value, scale: +$('grid').value, pages: 'auto' });
  S.assign = autoAssign(c.sources);
  S.sound.forEach(snd => { snd.note = null; snd.tune = 0; });
  $('midiInfo').textContent = `${file.name} · ${c.tempo} BPM · ${ts.num}/${ts.den} · ${c0.totalBars} bars · ${S.midi.notes.length} notes`;
  if (ts.num / ts.den !== 1) $('midiInfo').textContent += ' (not 4/4: the ES-1 is 4/4 only, so bars are cut at 4 beats)';
  rebuildFromMidi(true);
  const ignored = c.sources.filter(s => S.assign[s.id] < 0).length;
  setStatus(`Converted ${c.sources.length} drum/note sources into ${fmtBars(c.bars)}.` + (ignored ? ` ${ignored} note(s) didn't fit in the 9 parts — assign them in the table.` : ''));
}

// ======================================================================
// Panel widgets
// ======================================================================
function knob(label, { min = 0, max = 127, value = 64, def = value, size = 'm', fmt = v => v, onChange }) {
  const ind = h('div', { class: 'ind' });
  const cap = h('div', { class: 'cap' }, ind);
  const el = h('div', { class: 'knob ' + size }, cap, label ? h('div', { class: 'klabel' }, label) : null);
  const k = { el, value, min, max };
  k.set = (v, silent) => {
    k.value = Math.max(min, Math.min(max, Math.round(v)));
    ind.style.transform = `rotate(${-135 + 270 * (k.value - min) / (max - min || 1)}deg)`;
    if (!silent) { onChange?.(k.value); flash(fmt(k.value)); }
  };
  let y0, v0;
  cap.addEventListener('pointerdown', e => { ensureAudio(); y0 = e.clientY; v0 = k.value; cap.setPointerCapture(e.pointerId); e.preventDefault(); });
  cap.addEventListener('pointermove', e => { if (y0 == null) return; k.set(v0 + (y0 - e.clientY) * (max - min) / 180); });
  cap.addEventListener('pointerup', () => { y0 = null; });
  cap.addEventListener('wheel', e => { e.preventDefault(); k.set(k.value - Math.sign(e.deltaY)); }, { passive: false });
  cap.addEventListener('dblclick', () => k.set(def));
  k.set(value, true);
  return k;
}
function key(label, { cls = '', onClick, sub } = {}) {
  const el = h('div', { class: 'keywrap ' + cls }, h('button', { class: 'key', onpointerdown: e => { ensureAudio(); onClick?.(e); } }),
    label ? h('div', { class: 'klabel' }, label) : null, sub ? h('div', { class: 'ksub' }, sub) : null);
  el.btn = el.querySelector('.key');
  el.lit = on => el.btn.classList.toggle('on', !!on);
  return el;
}
const led = (cls = '') => h('span', { class: 'led ' + cls });

// ---------------- display ----------------
let flashTimer;
function flash(text) {
  $('disp').textContent = String(text).slice(-3).padStart(3, ' ');
  clearTimeout(flashTimer); flashTimer = setTimeout(idleDisplay, 1100);
}
function idleDisplay() { $('disp').textContent = String(Math.round(S.pattern.tempo)).padStart(3, ' '); }

// ======================================================================
// Build the panel
// ======================================================================
let master, fxType, fxE1, fxE2, dDepth, dTime, kPitch, kFilter, kLevel, kPan;
const partKeys = [], stepKeys = [], barLeds = [];
let keyRoll, keyRev, keyFx, keyAccent, keyShift, keySync, keyPlay, keyRec;

function buildPanel() {
  const panel = $('panel');
  // jack labels
  panel.append(h('div', { class: 'jacks' },
    h('span', { style: 'left:3.5%' }, '🎧'), h('span', { style: 'left:10%' }, 'L/MONO — OUTPUT — R'),
    h('span', { style: 'left:25%' }, 'ST./MONO   LEVEL   MIC/LINE'), h('span', { style: 'left:27%;top:16px' }, 'AUDIO IN'),
    h('span', { style: 'left:48%' }, 'IN     OUT     THRU'), h('span', { style: 'left:51.5%;top:16px' }, 'MIDI'),
    h('span', { style: 'left:63%' }, '▮ SmartMedia™'), h('span', { style: 'left:83%' }, 'DC9V'), h('span', { style: 'left:92%' }, 'STANDBY / ON')));

  // ---------- left block ----------
  master = knob('MASTER VOLUME', { value: 100, onChange: v => { if (player) player.master.gain.value = v / 127 * 0.7; } });
  const dial = h('div', { class: 'dial', title: 'Drag or scroll: tempo' });
  let dy;
  dial.addEventListener('pointerdown', e => { dy = e.clientY; dial.setPointerCapture(e.pointerId); });
  dial.addEventListener('pointermove', e => { if (dy == null) return; const d = Math.round((dy - e.clientY) / 6); if (d) { setTempo(S.pattern.tempo + d); dy = e.clientY; } });
  dial.addEventListener('pointerup', () => { dy = null; });
  dial.addEventListener('wheel', e => { e.preventDefault(); setTempo(S.pattern.tempo - Math.sign(e.deltaY) * (e.shiftKey ? 0.1 : 1)); }, { passive: false });
  const matrix = h('table', { class: 'matrix' },
    ...[['PATTERN', 'SONG', 'SAMPLE', 'METRONOME'], ['TEMPO', 'TEMPO', 'START', 'CLOCK'], ['SAMPLE', 'POSITION', 'END', 'MIDI CH'],
      ['MOTION DEST.', 'PATTERN', 'FADEOUT', 'NOTE NO.'], ['MOTION VALUE', '', 'MEMORY', 'AUDIO IN MODE']]
      .map((r, i) => h('tr', {}, h('td', { class: 'mled' }, led(i === 1 ? 'red on' : 'red')), ...r.map(c => h('td', {}, c)))));
  const modeKeys = ['PATTERN', 'SONG', 'SAMPLE', 'GLOBAL'].map(m => key(m, { onClick: () => {
    if (m === 'SAMPLE') document.querySelector('#soundTable').scrollIntoView({ behavior: 'smooth' });
    else if (m === 'GLOBAL') document.querySelector('#btnMidi').scrollIntoView({ behavior: 'smooth' });
    else if (m === 'SONG') flash('---');
  } }));
  modeKeys[0].lit(true);
  const left = h('div', { class: 'left' },
    h('div', { class: 'brand' }, h('div', { class: 'korg' }, 'KORG'), h('div', { class: 'etribe' }, 'ELEC', h('b', {}, 'T'), 'RIBE'), h('div', { class: 'smk' }, 'S', h('small', {}, 'mkII'))),
    h('div', { class: 'left-row' },
      h('div', { class: 'col' }, master.el, key('AUDIO IN THRU', { cls: 'small' })),
      h('div', { class: 'dispbox' },
        h('div', { class: 'dispwin' }, h('div', { id: 'disp', class: 'disp' }, '120')),
        h('div', { class: 'dispmodel' }, h('i', {}, 'ES-1'), h('small', { style: 'font-style:italic' }, 'mkII'), '  RHYTHM PRODUCTION SAMPLER'),
        dial)),
    h('div', { class: 'leds2' }, led('red'), ' PEAK', '      ', h('span', { id: 'beatLed', class: 'led green' }), ' BEAT'),
    h('div', { class: 'left-row' },
      h('div', { class: 'col arrows' }, key('', { cls: 'tiny', sub: '▲', onClick: () => setTempo(S.pattern.tempo + 1) }), key('', { cls: 'tiny', sub: '▼', onClick: () => setTempo(S.pattern.tempo - 1) })),
      matrix,
      key('WRITE', { cls: 'tall', onClick: () => writeToSlot() })),
    h('div', { class: 'modes' }, ...modeKeys));

  // ---------- effect / delay ----------
  fxType = knob('TYPE', { min: 0, max: 10, value: 0, fmt: v => 'E' + String(v).padStart(2, '0'), onChange: v => { S.pattern.fxType = v; $('fxName').textContent = EFFECT_TYPES[v]; } });
  fxE1 = knob('EDIT 1', { onChange: v => S.pattern.fxEdit1 = v });
  fxE2 = knob('EDIT 2', { onChange: v => S.pattern.fxEdit2 = v });
  dDepth = knob('DEPTH', { value: 0, onChange: v => S.pattern.delayDepth = v });
  dTime = knob('TIME', { onChange: v => S.pattern.delayTime = v });
  keySync = key('BPM SYNC', { onClick: () => { S.pattern.delaySync = !S.pattern.delaySync; keySync.lit(S.pattern.delaySync); } });
  const fxLabels = h('div', { class: 'fxlabels' },
    ...['PITCH SHIFTER', 'RING MOD.', 'PHASER', 'FLG./CHO.', 'REVERB', 'COMPRESSOR', 'DISTORTION', 'DECIMATOR', 'ISOLATOR', 'RESO. FILT.', 'MOD.DELAY']
      .map((t, i) => h('span', { class: 'fx' + i }, t)));
  const effect = h('div', { class: 'box effect' }, h('div', { class: 'boxtitle' }, 'EFFECT'),
    h('div', { class: 'fxrow' }, h('div', { class: 'fxtype' }, fxLabels, fxType.el), h('div', { class: 'col' }, fxE1.el, fxE2.el)),
    h('div', { class: 'fxrow2' }, h('div', { class: 'orig' }, 'ORIGINAL', h('br'), 'VALUE'), key('MOTION SEQ'), h('div', { id: 'fxName', class: 'fxname' }, 'Reverb')));
  const delay = h('div', { class: 'box delay' }, h('div', { class: 'boxtitle' }, 'DELAY'),
    h('div', { class: 'row2' }, dDepth.el, dTime.el), h('div', { class: 'row2' }, key('MOTION SEQ'), keySync));

  // ---------- part ----------
  const P = () => S.pattern.parts[S.part];
  kPitch = knob('PITCH/SPEED', { onChange: v => { P().pitch = v; refreshGrid(); }, fmt: v => (v - 64 > 0 ? '+' : '') + (v - 64) });
  kFilter = knob('FILTER', { value: 127, onChange: v => P().filter = v });
  kLevel = knob('LEVEL', { value: 110, onChange: v => P().level = v });
  kPan = knob('PAN', { onChange: v => P().pan = v, fmt: v => v === 64 ? '0' : v < 64 ? 'L' + (64 - v) : 'r' + (v - 64) });
  keyFx = key('EFFECT', { onClick: () => { P().effect = !P().effect; refreshPartKeys(); } });
  keyRoll = key('ROLL', { onClick: () => { P().roll = !P().roll; refreshPartKeys(); } });
  keyRev = key('REVERSE', { onClick: () => { P().reverse = !P().reverse; refreshPartKeys(); } });
  keyAccent = key('ACCENT', { onClick: () => { S.accentMode = !S.accentMode; refreshPartKeys(); refreshSteps(); flash(S.accentMode ? 'ACC' : partLabel(S.part)); } });
  PARTS.forEach((name, i) => {
    const label = { '1': '1/ST.', '2': '2/-', '3': '3/ST.', '4': '4/-' }[name] || name;
    partKeys.push(key(label, { onClick: () => { S.part = i; S.accentMode = false; audition(i); refreshPartKeys(); refreshSteps(); refreshKnobs(); flash(partLabel(i)); } }));
  });
  const part = h('div', { class: 'box part' }, h('div', { class: 'boxtitle' }, 'PART'),
    h('div', { class: 'partgrid' },
      h('div', { class: 'pcol' },
        h('div', { class: 'row2' }, key('MOTION SEQ'), h('div', { class: 'msleds' }, h('div', {}, led('red'), ' SMOOTH'), h('div', {}, led('red'), ' TRIG HOLD'))),
        h('div', { class: 'row2' }, key('TIME SLICE', { cls: 'tall' }), key('AUDIO IN', { cls: 'tall' }), keyAccent)),
      h('div', { class: 'pcol mid' }, keyFx, keyRoll, keyRev),
      h('div', { class: 'pcol knobs4' }, kPitch.el, kFilter.el, kLevel.el, kPan.el)),
    h('div', { class: 'partkeys' }, ...partKeys));

  // ---------- transport ----------
  keyRec = key('', { cls: 'tbig', sub: '●', onClick: () => flash('rEC') });
  keyPlay = key('', { cls: 'tbig', sub: '▶❚❚', onClick: togglePlay });
  const transport = h('div', { class: 'transport' },
    keyRec, key('', { cls: 'tbig', sub: '■', onClick: () => { player?.stop(); keyPlay.lit(false); } }), keyPlay,
    key('', { cls: 'tbig tap', sub: 'TAP', onClick: tap }), key('', { cls: 'tsmall' }));

  // ---------- bottom: steps ----------
  keyShift = key('SHIFT', { cls: 'round', onClick: () => { S.shift = !S.shift; keyShift.lit(S.shift); flash(S.shift ? 'SFt' : ''); if (!S.shift) idleDisplay(); } });
  const stepLabels = ['LENGTH', 'SCALE/\nBEAT', 'SWING', 'ROLL\nTYPE', 'COPY\nPART', 'CLEAR\nMOTION', 'CLEAR\nPART', 'INSERT\nPATTERN',
    'DELETE\nPATTERN', 'CLEAR\nSONG', 'NORMALIZE', 'TRUNCATE', 'TIME\nSLICE', 'DELETE\nSAMPLE', 'CARD', 'PROTECT'];
  for (let k = 0; k < 16; k++) stepKeys.push(key('', { cls: 'step', sub: String(k + 1), onClick: () => stepPress(k) }));
  const groupLabels = h('div', { class: 'grouplabels' },
    h('span', { style: 'grid-column:1/5' }, 'PATTERN'), h('span', { style: 'grid-column:8/11' }, 'SONG'),
    h('span', { style: 'grid-column:11/15' }, 'SAMPLE'), h('span', { style: 'grid-column:15/17' }, 'GLOBAL'));
  for (let b = 0; b < 4; b++) barLeds.push(h('div', { class: 'barled' }, h('span', {}, String(b + 1)), led('green'), led('red')));
  const bottom = h('div', { class: 'bottom' },
    h('div', { class: 'bl' }, h('div', { class: 'tinylabel' }, 'ERASE  SAMPLING'), key('PATTERN\nSET', { cls: 'round' }), keyShift),
    h('div', { class: 'br' },
      h('div', { class: 'selrow' },
        h('span', { class: 'tinylabel' }, 'SELECT'),
        key('', { cls: 'arrow', sub: '◀', onClick: () => selectBar(S.bar - 1) }),
        h('div', { class: 'barleds' }, ...barLeds),
        key('', { cls: 'arrow', sub: '▶', onClick: () => selectBar(S.bar + 1) }),
        h('span', { class: 'tinylabel', style: 'margin-left:auto' }, 'PART MUTE        SOLO')),
      groupLabels,
      h('div', { class: 'steps' }, ...stepKeys),
      h('div', { class: 'steplabels' }, ...stepLabels.map(t => h('span', {}, t)))));

  panel.append(h('div', { class: 'frame' },
    left,
    h('div', { class: 'right' }, h('div', { class: 'fxdelay' }, effect, delay), part),
    transport, bottom));
}

const partLabel = i => 'P' + PARTS[i].toLowerCase();

// ======================================================================
// Panel behaviour
// ======================================================================
function setTempo(t) { S.pattern.tempo = Math.round(Math.max(20, Math.min(300, t)) * 10) / 10; flash(Math.round(S.pattern.tempo)); }
let taps = [];
function tap() {
  const now = performance.now(); taps = taps.filter(t => now - t < 2500); taps.push(now);
  if (taps.length > 1) setTempo(60000 / ((taps.at(-1) - taps[0]) / (taps.length - 1)));
}
function selectBar(b) { S.bar = Math.max(0, Math.min(S.pattern.length - 1, b)); refreshSteps(); flash('b-' + (S.bar + 1)); }

function stepPress(k) {
  if (S.shift) {         // a few of the real Shift functions
    const p = S.pattern;
    if (k === 0) { p.length = p.length % 4 + 1; S.bar = Math.min(S.bar, p.length - 1); flash('L-' + p.length); }
    else if (k === 2) { p.swing = (p.swing + 5) % 30; flash(50 + p.swing); }
    else if (k === 6) { (S.accentMode ? p.accent : p.parts[S.part].steps).fill(false); flash('CLr'); }
    else if (k === 14) { document.querySelector('#btnZip').scrollIntoView({ behavior: 'smooth' }); flash('CRd'); }
    else flash('---');
    S.shift = false; keyShift.lit(false); refreshAll(); return;
  }
  if (k >= GRIDS[S.pattern.scale].perPage) { flash('---'); return; }   // triplet pages use keys 1-12
  const i = S.bar * 16 + k;
  const arr = S.accentMode ? S.pattern.accent : S.pattern.parts[S.part].steps;
  arr[i] = !arr[i];
  if (!S.accentMode && arr[i]) { S.pattern.parts[S.part].used = !!S.sound[S.part].src || S.pattern.parts[S.part].used; audition(S.part); }
  refreshSteps(); refreshGrid();
}
function audition(i) { ensureAudio(); const d = partData(i); if (d) player.trigger(i, S.pattern.parts[i], d); }
function togglePlay() {
  ensureAudio();
  if (player.playing) { player.stop(); keyPlay.lit(false); return; }
  player.play(() => ({ pattern: S.pattern, data: PARTS.map((_, i) => partData(i)) })); keyPlay.lit(true);
}
let lastPlay = -1;
function showPlayStep(step) {
  lastPlay = step;
  document.querySelectorAll('.grid .cell.play').forEach(c => c.classList.remove('play'));
  stepKeys.forEach(k => k.btn.classList.remove('play'));
  barLeds.forEach(b => b.children[2].classList.remove('on'));
  $('beatLed')?.classList.toggle('on', step >= 0 && step % 4 === 0);
  if (step < 0) return;
  const bar = Math.floor(step / 16);
  barLeds[bar]?.children[2].classList.add('on');
  if (bar === S.bar) stepKeys[step % 16].btn.classList.add('play');
  document.querySelectorAll(`.grid .cell[data-s="${step}"]`).forEach(c => c.classList.add('play'));
  PARTS.forEach((_, i) => { if (S.pattern.parts[i].steps[step]) { const b = partKeys[i].btn; b.classList.add('hit'); setTimeout(() => b.classList.remove('hit'), 90); } });
}

function refreshSteps() {
  const arr = S.accentMode ? S.pattern.accent : S.pattern.parts[S.part].steps;
  stepKeys.forEach((k, j) => k.lit(arr[S.bar * 16 + j]));
  barLeds.forEach((b, j) => { b.children[1].classList.toggle('on', j === S.bar); b.classList.toggle('off', j >= S.pattern.length); });
}
function refreshPartKeys() {
  partKeys.forEach((k, i) => k.lit(!S.accentMode && i === S.part));
  const pt = S.pattern.parts[S.part];
  keyFx.lit(pt.effect); keyRoll.lit(pt.roll); keyRev.lit(pt.reverse); keyAccent.lit(S.accentMode);
}
function refreshKnobs() {
  const pt = S.pattern.parts[S.part];
  kPitch.set(pt.pitch, true); kFilter.set(pt.filter, true); kLevel.set(pt.level, true); kPan.set(pt.pan, true);
  const p = S.pattern;
  fxType.set(p.fxType, true); fxE1.set(p.fxEdit1, true); fxE2.set(p.fxEdit2, true); dDepth.set(p.delayDepth, true); dTime.set(p.delayTime, true);
  keySync.lit(p.delaySync); $('fxName').textContent = EFFECT_TYPES[p.fxType];
}

// ======================================================================
// Dock: overview grid, mapping table, sound table
// ======================================================================
function refreshGrid() {
  const g = $('pgrid'); const p = S.pattern; const rows = [];
  const gr = GRIDS[p.scale] || GRIDS[0], perBeat = gr.perBar / 4;
  const pos = s => Math.floor(s / 16) * gr.perPage + (s % 16);           // musical step number
  const out = s => s >= p.length * 16 || s % 16 >= gr.perPage;
  const beat = s => !out(s) && pos(s) % perBeat === 0;
  const head = h('div', { class: 'grow head' }, h('div', { class: 'gname' }, ''),
    ...Array.from({ length: 64 }, (_, s) => h('div', { class: 'cell hd' + (s % 16 === 0 ? ' bar' : '') + (out(s) ? ' out' : '') },
      s % 16 === 0 ? String(s / 16 + 1) : beat(s) ? '·' : '')));
  rows.push(head);
  const mk = (name, sub, arr, onToggle, sel) => h('div', { class: 'grow' + (sel ? ' sel' : '') },
    h('div', { class: 'gname' }, h('b', {}, name), h('small', {}, sub)),
    ...arr.map((on, s) => h('div', { class: 'cell' + (on ? ' on' : '') + (s % 16 === 0 ? ' bar' : '') + (beat(s) ? ' beat' : '') + (out(s) ? ' out' : '') + (p.accent[s] ? ' acc' : ''),
      'data-s': s, onpointerdown: () => { onToggle(s); } })));
  // Like a drum-machine piano roll: Accent on top, then 7B down to Part 1 (kick) at the bottom.
  rows.push(mk('Accent', 'louder hits', p.accent, s => { p.accent[s] = !p.accent[s]; refreshAll(); }, S.accentMode));
  for (let i = p.parts.length - 1; i >= 0; i--) {
    const pt = p.parts[i];
    rows.push(mk('Part ' + PARTS[i], soundLabel(S.sound[i].src) + (S.sound[i].note != null ? ' · ' + noteName(S.sound[i].note) : ''), pt.steps,
      s => { pt.steps[s] = !pt.steps[s]; if (pt.steps[s]) { audition(i); } S.part = i; S.accentMode = false; refreshAll(); }, !S.accentMode && S.part === i));
  }
  g.replaceChildren(...rows);
  if (lastPlay >= 0) showPlayStep(lastPlay);
}

function partSelect(value, onChange, withIgnore = true) {
  return h('select', { onchange: e => onChange(+e.target.value) },
    withIgnore ? h('option', { value: -1, selected: value < 0 }, '— ignore —') : null,
    ...PARTS.map((n, i) => h('option', { value: i, selected: value === i }, 'Part ' + n)));
}
function refreshMapTable() {
  const t = $('mapTable');
  if (!S.conv) { t.replaceChildren(); return; }
  t.replaceChildren(h('tr', {}, h('th', {}, 'In the MIDI file'), h('th', {}, 'Hits'), h('th', {}, 'Goes to ES-1')),
    ...S.conv.sources.map(s => h('tr', {},
      h('td', {}, s.label), h('td', {}, String(s.steps.filter(Boolean).length)),
      h('td', {}, partSelect(S.assign[s.id] ?? -1, v => { S.assign[s.id] = v; rebuildFromMidi(false); })))));
}

function soundOptions(sel) {
  const groups = [
    ['Built-in drums', ['kick', 'snare', 'clap', 'rim', 'tom', 'cowbell', 'chh', 'ohh', 'crash', 'ride']],
    ['Built-in tones', ['bass', 'sine', 'pluck', 'stab']],
  ];
  return [h('option', { value: '', selected: !sel }, '(none)'),
    ...groups.map(([label, keys]) => h('optgroup', { label }, ...keys.map(k => h('option', { value: 'b:' + k, selected: sel === 'b:' + k }, BUILTINS[k].label)))),
    S.files.length ? h('optgroup', { label: 'Your samples' }, ...S.files.map((f, i) => h('option', { value: 'f:' + i, selected: sel === 'f:' + i }, f.name))) : null];
}
function refreshSoundTable() {
  const map = sampleMap(); const numOf = {};
  for (const { num, parts } of map.values()) for (const i of parts) numOf[i] = num;
  $('soundTable').replaceChildren(
    h('tr', {}, h('th', {}, 'Part'), h('th', {}, 'Sound'), h('th', {}, ''), h('th', {}, 'Plays'), h('th', {}, 'Tune'), h('th', {}, 'Sample'), h('th', {}, 'Length'), h('th', {}, '')),
    ...PARTS.map((name, i) => {
      const snd = S.sound[i], d = partData(i);
      const up = h('input', { type: 'file', accept: 'audio/*,.wav,.aif,.aiff', hidden: true, onchange: async e => {
        const f = e.target.files[0]; if (!f) return; const idx = await addSampleFile(f); if (idx >= 0) { snd.src = 'f:' + idx; S.pattern.parts[i].used = true; changed(); audition(i); } } });
      const over = numOf[i] > 99;
      return h('tr', { class: S.part === i ? 'sel' : '' },
        h('td', {}, h('b', {}, name)),
        h('td', {}, h('select', { onchange: e => { snd.src = e.target.value || null; S.pattern.parts[i].used = !!snd.src; changed(); if (snd.src) audition(i); } }, ...soundOptions(snd.src))),
        h('td', {}, h('label', { class: 'file small' }, 'Upload…', up)),
        h('td', {}, snd.note != null ? noteName(snd.note) : snd.src ? 'as is' : ''),
        h('td', {}, h('input', { type: 'number', min: -24, max: 24, value: snd.tune || 0, style: 'width:46px', title: 'Semitones',
          onchange: e => { snd.tune = +e.target.value || 0; changed(); audition(i); } })),
        h('td', { class: over ? 'warn' : '' }, numOf[i] != null ? String(numOf[i]).padStart(2, '0') + (over ? ' (>99!)' : '') : '—'),
        h('td', {}, d ? (d.length / ES1_RATE).toFixed(2) + ' s' : ''),
        h('td', {}, h('button', { class: 'small', onclick: () => audition(i), disabled: !d }, '▶')));
    }));
  let total = 0; for (const { snd } of map.values()) { const dd = renderCache.get(snd.src + '|' + semisOf(snd)); if (dd) total += dd.length; }
  $('memInfo').textContent = `${map.size} sample(s) to load · ${(total / ES1_RATE).toFixed(1)} s of sample memory in total.`;
}
async function addSampleFile(f) {
  try {
    const data = await decodeFile(decoder, await f.arrayBuffer());
    S.files.push({ name: f.name.replace(/\.[^.]+$/, ''), data });
    return S.files.length - 1;
  } catch (e) { setStatus(`Couldn't read ${f.name}: ${e.message || e}`, true); return -1; }
}
function changed() { syncPatternSamples(); refreshAll(); }
function refreshAll() {
  syncPatternSamples();
  refreshSteps(); refreshPartKeys(); refreshKnobs(); refreshGrid(); refreshMapTable(); refreshSoundTable(); idleDisplay();
}

// ======================================================================
// Export
// ======================================================================
const download = (blob, name) => { const a = h('a', { href: URL.createObjectURL(blob), download: name }); document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000); };
const baseName = () => (S.midiName || 'ES1 pattern').replace(/[^\w\- ]+/g, '').trim() || 'ES1 pattern';
const midiCh = () => Math.max(1, Math.min(16, +$('midiCh').value || 1));

function exportSyx() {
  syncPatternSamples();
  download(new Blob([patternDump(S.pattern, midiCh())], { type: 'application/octet-stream' }), baseName() + '.syx');
}
function exportZip() {
  syncPatternSamples();
  const map = sampleMap(); const files = []; const lines = [];
  for (const { num, parts, snd } of map.values()) {
    if (num > 99) continue;
    const d = renderCache.get(snd.src + '|' + semisOf(snd)) || (partData(parts[0]));
    if (!d) continue;
    const fname = String(num).padStart(2, '0') + '.wav';
    files.push({ name: fname, data: wavBytes(d) });
    lines.push(`  ${fname}  ->  load into sample ${String(num).padStart(2, '0')}   (Part ${parts.map(i => PARTS[i]).join(', ')}: ${soundLabel(snd.src)}${snd.note != null ? ' ' + noteName(snd.note) : ''})`);
  }
  if (!files.length) { setStatus('No sounds assigned yet — pick a sound for at least one part.', true); return; }
  files.push({ name: baseName() + '.syx', data: patternDump(S.pattern, midiCh()) });
  const p = S.pattern;
  const readme = `ES-1mkII card files for "${baseName()}"
Tempo ${p.tempo} BPM · ${p.length} bar(s) · made with the ES-1 Converter

SAMPLES (mono, 16-bit, 32 kHz WAV)
${lines.join('\n')}

1. Copy the .wav files to the ROOT of the SmartMedia card (not into a folder).
2. On the ES-1: turn Memory Protect off (Shift + step key 16, dial to "oFF", press 16).
3. Shift + step key 15 (CARD) -> "Lod" -> press 15.
4. Dial to file "[E]" (the external WAV files) -> press 15.
5. Dial to the WAV number (e.g. 00) -> press 15 -> dial to the SAME sample number -> press WRITE.
   Repeat for each file in the list above.

PATTERN (${baseName()}.syx)
6. Connect a MIDI interface: computer MIDI OUT -> ES-1 MIDI IN. The pattern is set for ES-1 Global MIDI channel ${midiCh()}.
7. On the ES-1, press STOP (it only accepts data while stopped), then send the .syx
   (e.g. with SysEx Librarian on a Mac, or the "Send pattern" button in the converter).
8. The pattern loads into the current pattern. Press WRITE on the ES-1 and pick a pattern slot to keep it.

The parts already point at the sample numbers above, so once both are loaded it plays straight away.
`;
  files.push({ name: 'HOW TO LOAD.txt', data: new TextEncoder().encode(readme) });
  download(makeZip(files), baseName() + ' - ES-1.zip');
  setStatus(`Downloaded ${files.length - 2} WAV(s), the pattern .syx and a how-to.`);
}

// ======================================================================
// MIDI (Web MIDI)
// ======================================================================
function setStatus(t, err) { const s = $('status'); s.textContent = t; s.classList.toggle('err', !!err); }
async function connectMidi() {
  if (!navigator.requestMIDIAccess) { setStatus('This browser has no Web MIDI. Use Chrome or Edge.', true); return; }
  try { midiAccess = await navigator.requestMIDIAccess({ sysex: true }); }
  catch (e) { setStatus('MIDI access was refused (' + e.message + '). Allow MIDI / SysEx for this page.', true); return; }
  const fill = () => {
    const outs = [...midiAccess.outputs.values()], ins = [...midiAccess.inputs.values()];
    $('midiOut').replaceChildren(h('option', { value: '' }, '—'), ...outs.map(o => h('option', { value: o.id }, o.name)));
    $('midiIn').replaceChildren(h('option', { value: '' }, '—'), ...ins.map(o => h('option', { value: o.id }, o.name)));
    const pick = (list, sel) => { const m = list.find(o => /es-?1|electribe|korg/i.test(o.name)) || list[0]; if (m) $(sel).value = m.id; };
    pick(outs, 'midiOut'); pick(ins, 'midiIn'); bindInput();
    setStatus(outs.length ? `MIDI ready · ${outs.length} output(s), ${ins.length} input(s).` : 'MIDI ready, but no MIDI devices found. Plug in the interface.', !outs.length);
  };
  midiAccess.onstatechange = fill; fill();
}
const out = () => midiAccess?.outputs.get($('midiOut').value);
let pending = null;
function bindInput() {
  for (const i of midiAccess.inputs.values()) i.onmidimessage = null;
  const inp = midiAccess.inputs.get($('midiIn').value); if (!inp) return;
  inp.onmidimessage = e => {
    if (e.data[0] !== 0xf0) return;
    const r = parseSysex(e.data);
    if (pending) { pending(r); pending = null; }
    if (r.type === 'pattern') { loadPattern(r.pattern); setStatus('Got the current pattern from the ES-1.'); }
    else if (r.type === 'load-ok') setStatus('ES-1 says: data load completed ✓');
    else if (r.type === 'load-error') setStatus('ES-1 says: data load error. Is it stopped?', true);
    else if (r.type === 'format-error') setStatus('ES-1 says: data format error.', true);
    else if (r.type === 'write-ok') setStatus('ES-1 says: write completed ✓');
    else if (r.type === 'write-error') setStatus('ES-1 says: write error. Turn Memory Protect off (Shift + 16).', true);
  };
}
const waitReply = ms => new Promise(res => { pending = res; setTimeout(() => { if (pending === res) { pending = null; res(null); } }, ms); });
async function sendPattern() {
  const o = out(); if (!o) { setStatus('Connect MIDI and pick the ES-1 output first.', true); return false; }
  player?.stop(); keyPlay.lit(false); syncPatternSamples();
  const reply = waitReply(1500);
  o.send(patternDump(S.pattern, midiCh()));
  setStatus('Sent pattern to the ES-1 (it must be stopped)…');
  const r = await reply;
  if (!r && !$('midiIn').value) setStatus('Pattern sent. (Pick a MIDI In to see the ES-1\'s reply.)');
  else if (!r) setStatus('Pattern sent, but no reply. Check the ES-1\'s Global MIDI channel matches (' + midiCh() + ') and that it is stopped.', true);
  return !r || r.type === 'load-ok';
}
async function writeToSlot() {
  const o = out(); if (!o) { setStatus('Connect MIDI and pick the ES-1 output first.', true); return; }
  const num = +$('slot').value;
  if (!confirm(`This replaces pattern ${patternName(num)} on your ES-1 with this pattern. Continue?`)) return;
  if (!(await sendPattern())) return;
  const reply = waitReply(2500);
  o.send(patternWriteRequest(num, midiCh()));
  const r = await reply;
  if (!r) setStatus(`Write request for ${patternName(num)} sent.` + ($('midiIn').value ? ' No reply yet.' : ''));
}
function getPattern() {
  const o = out(); if (!o) { setStatus('Connect MIDI and pick the ES-1 output first.', true); return; }
  if (!$('midiIn').value) { setStatus('Pick the MIDI In the ES-1 is connected to.', true); return; }
  o.send(patternDumpRequest(midiCh())); setStatus('Asked the ES-1 for its current pattern…');
}
function loadPattern(p) {
  S.pattern = p; S.sound.forEach(s => { s.src = null; s.note = null; s.tune = 0; });
  $('grid').value = p.scale; fillLengthOptions(p.scale); $('bars').value = p.length;
  S.bar = 0; refreshAll();
}

// ======================================================================
// Start-up
// ======================================================================
function demoPattern() {
  const p = S.pattern; p.tempo = 120; p.length = 1;
  const on = (i, list) => list.forEach(s => p.parts[i].steps[s] = true);
  on(0, [0, 4, 8, 12]); on(1, [4, 12]); on(5, [0, 2, 4, 6, 8, 10, 12, 14].map(s => s)); on(6, [14]);
  p.parts[5].steps.fill(false); on(5, [2, 6, 10]); on(5, [0, 4, 8, 12]);
  [['kick', 0], ['snare', 1], ['clap', 2], ['chh', 5], ['ohh', 6]].forEach(([k, i]) => { S.sound[i].src = 'b:' + k; p.parts[i].used = true; });
}

function init() {
  buildPanel();
  $('slot').replaceChildren(...Array.from({ length: 128 }, (_, i) => h('option', { value: i }, patternName(i))));
  $('rootNote').replaceChildren(...Array.from({ length: 61 }, (_, i) => h('option', { value: 24 + i, selected: 24 + i === 60 }, noteName(24 + i))));
  $('rootNote').onchange = e => { S.rootNote = +e.target.value; changed(); };
  $('firstSample').onchange = changed;
  $('midiFile').onchange = e => e.target.files[0] && loadMidiFile(e.target.files[0]);
  $('startBar').onchange = () => rebuildFromMidi(false);
  $('bars').onchange = () => rebuildFromMidi(false);
  $('grid').onchange = () => rebuildFromMidi(false);
  fillLengthOptions(0);
  $('useAccent').onchange = () => rebuildFromMidi(false);
  $('accentVel').onchange = () => rebuildFromMidi(false);
  $('sampleFiles').onchange = async e => {
    let firstIdx = -1;
    for (const f of e.target.files) { const i = await addSampleFile(f); if (firstIdx < 0) firstIdx = i; }
    // Fill empty parts that have steps with the new samples, in order.
    let idx = firstIdx;
    if (idx >= 0) S.pattern.parts.forEach((pt, i) => { if (idx < S.files.length && !S.sound[i].src && pt.steps.some(Boolean)) { S.sound[i].src = 'f:' + idx++; pt.used = true; } });
    changed(); setStatus(`Added ${e.target.files.length} sample(s). Pick them in the Sound column.`);
  };
  $('btnZip').onclick = exportZip;
  $('btnSyx').onclick = exportSyx;
  $('btnMidi').onclick = connectMidi;
  $('midiIn').onchange = bindInput;
  $('btnSend').onclick = sendPattern;
  $('btnWrite').onclick = writeToSlot;
  $('btnGet').onclick = getPattern;
  $('syxFile').onchange = async e => {
    const f = e.target.files[0]; if (!f) return;
    const r = parseSysex(new Uint8Array(await f.arrayBuffer()));
    if (r.type === 'pattern') { loadPattern(r.pattern); setStatus('Opened ' + f.name + '.'); } else setStatus('That .syx is not an ES-1 pattern dump.', true);
  };
  // drag & drop: MIDI files load as a pattern, audio files become samples
  document.addEventListener('dragover', e => e.preventDefault());
  document.addEventListener('drop', async e => {
    e.preventDefault();
    const files = [...e.dataTransfer.files];
    const mid = files.find(f => /\.(mid|midi|rmi)$/i.test(f.name));
    if (mid) await loadMidiFile(mid);
    const auds = files.filter(f => f !== mid);
    if (auds.length) { const dt = new DataTransfer(); auds.forEach(f => dt.items.add(f)); $('sampleFiles').files = dt.files; $('sampleFiles').onchange({ target: $('sampleFiles') }); }
  });
  // computer keys: space = play, 1-9 = audition parts
  document.addEventListener('keydown', e => {
    if (e.target.closest('input,select,textarea')) return;
    if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
    const n = '123456789'.indexOf(e.key); if (n >= 0) { S.part = n; S.accentMode = false; audition(n); refreshAll(); }
  });
  demoPattern();
  refreshAll();
  fit(); addEventListener('resize', fit);
  window.es1 = { S, partData, patternDump: () => patternDump(S.pattern, midiCh()), get player() { return player; } };   // for debugging
}
function fit() {
  const panel = $('panel'); const w = Math.min(innerWidth - 24, 1400);
  panel.style.transform = `scale(${w / 1200})`; $('stage').style.height = (panel.offsetHeight * w / 1200 + 10) + 'px';
}
init();
