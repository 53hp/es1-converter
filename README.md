# ES-1 mkII Converter

Turns the first 4 bars of a MIDI file into a Korg Electribe ES-1 / ES-1mkII pattern. It also turns your sounds into WAV files the ES-1 can load from a SmartMedia card.

## Run it
```bash
cd "/Users/danoconnor/Documents/Claude Code/ES-1 Converter" && python3 -m http.server 5133
```
Open http://localhost:5133 in **Chrome or Edge**. Web MIDI only works there.

## How it works
1. **MIDI file → pattern.** Load or drop a `.mid` file.
   - It takes 4 bars, starting at the first bar that has notes. You can change the start bar.
   - Notes snap to the ES-1's 16-steps-per-bar grid.
   - General MIDI drums (channel 10) go to sensible parts: kick → 1, snare → 2, clap → 3, toms → 4, percussion → 5, closed/open hat → 6A/6B, crash/ride → 7A/7B. 6A/6B and 7A/7B are choke pairs on the ES-1, which suits hats.
   - Melodic notes get one part per pitch. The converter makes a re-pitched copy of the sound for each one, because an ES-1 part plays only one sample.
   - Loud drum hits become ES-1 accents.
   - Any source can be moved to another part in the table.
2. **Sounds.** Upload WAV/AIFF/MP3 files or use the built-in drums and tones.
   - Every distinct sound becomes one ES-1 sample: mono, 16-bit, 32 kHz, trimmed, normalised and named `00.wav`, `01.wav`, ….
3. **Export / send.**
   - **Download card files (.zip)** gives you the WAVs, the pattern `.syx` and `HOW TO LOAD.txt`.
   - Over MIDI you can **Send pattern** (loads into the ES-1's current pattern), **Write to pattern slot** (stores it in A01–B64, overwriting that slot) and **Get pattern** (pulls the ES-1's current pattern in).

## Files
- `es1.js`: ES-1 pattern format (1732 bytes), 7-bit SysEx encoding, dump/write/request messages.
- `midi-file.js`: MIDI file reader, 4-bar quantiser, drum/note → part mapping.
- `audio.js`: built-in sounds, decoding and resampling to 32 kHz, WAV writer, preview player.
- `zip.js`: tiny zip writer.
- `app.js`, `style.css`, `index.html`: the panel and converter UI.

## Sources and accuracy
- Pattern data layout: *KORG ES-1 MIDI IMPLEMENTATION* (Current Pattern Data Dump 40h, TABLE2–TABLE10). The ES-1mkII is assumed to use the same pattern format.
- Card samples: the ES-1 manual's "Sample Load". It reads 8/16-bit WAV or AIFF named with a two-digit number in the card root; files that aren't 32 kHz play at the wrong pitch.
- The preview only approximates the ES-1. Effects aren't simulated, and the Pitch knob is assumed to be about ±1 octave.
- Only Parts 1–7B and Accent are used. The Slice and Audio In parts are left empty, and motion sequences are off.
