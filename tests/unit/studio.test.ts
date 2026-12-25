import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DRUM_NAMES, KIT_DEFAULTS, KIT_NAMES, LIBRARY, LIVE_FROM, NUM_DRUMS, drumSamples } from '../../src/audio/drums';
import { decodeTable, encodeTable } from '../../src/audio/tables';
import { crc32, zip } from '../../src/audio/zip';
import { History } from '../../src/history';
import { midiFile } from '../../src/midifile';
import { decodeSample, encodeSample } from '../../src/audio/samples';
import { DELAY_DIVS, STARTERS, cleanProject, emptyPattern, emptyProject, resizeSong } from '../../src/project';
import { Recorder, quantise } from '../../src/recorder';
import { automated, buildTimeline, cutoffAt, stepDuration } from '../../src/timeline';

const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

describe('project files', () => {
  it('loads a project saved by v1.0.0 unchanged', () => {
    const old = JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures/project-v1.0.0.json'), 'utf8'));
    const p = clone(cleanProject(old));
    for (const s of p.synths) { expect(s.tables).toEqual([null, null]); delete (s as Partial<typeof s>).tables; }
    // newer fields start neutral: no sidechain, no automation, no samples
    for (const m of [...p.synths, ...p.drums].map((c) => c.mix)) { expect(m.duck).toBe(0); delete (m as Partial<typeof m>).duck; }
    for (const d of p.drums) { expect(d.sample).toBeNull(); delete (d as Partial<typeof d>).sample; }
    expect(p.cutoff.flat().every((v) => v === 0)).toBe(true); delete (p as Partial<typeof p>).cutoff;
    delete (p.master as Partial<typeof p.master>).duckRelease;
    expect(p).toEqual(old);
    expect(DELAY_DIVS[p.master.delayDiv].name).toBe('1/4');
  });
  it('survives a round trip, user wavetables included', () => {
    const p = STARTERS[1].make();
    p.synths[2].tables = [null, { name: 'saw', pcm: 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYX' }];
    p.master.delayDiv = 7;
    expect(cleanProject(clone(p))).toEqual(p);
  });
  it('rejects foreign files and repairs broken fields', () => {
    expect(() => cleanProject({})).toThrow();
    expect(() => cleanProject(null)).toThrow();
    const p = cleanProject({ format: 'anode-studio', bpm: 9999, song: [99, -1, 3], synths: [{ tables: [{ name: 1, pcm: '<script>' }] }], master: { delayDiv: 99 }, patterns: [{ notes: [[{ step: 400, note: 1 }]] }] });
    expect(p.bpm).toBe(180);
    expect(p.song.slice(0, 3)).toEqual([null, null, 3]);
    expect(p.synths[0].tables).toEqual([null, null]);
    expect(p.master.delayDiv).toBe(DELAY_DIVS.length - 1);
    expect(p.patterns[0].notes[0][0]).toMatchObject({ step: 31, note: 36 });
  });
});

describe('drum library', () => {
  it('keeps the order that project files refer to', () => {
    expect(LIVE_FROM).toEqual([16, 16, 16, 16, 16, 18]);
    expect(LIBRARY.map((l, ch) => l[LIVE_FROM[ch]].name)).toEqual(['Live 22" Kick', 'Maple Snare', 'One Pair of Hands', 'Live Closed 14"', 'Live Open 14"', 'Darbuka Dum']);
    expect(KIT_NAMES.slice(0, 3)).toEqual(['Trap / 808', '909 Punch', 'Lo-Fi Dusty']);
    expect(KIT_DEFAULTS.length).toBe(KIT_NAMES.length);
    KIT_DEFAULTS.forEach((kit) => { expect(kit.length).toBe(NUM_DRUMS); kit.forEach((s, ch) => expect(LIBRARY[ch][s]).toBeDefined()); });
  });
  it('live sounds: clean, start at once, end in silence, every take a little different', () => {
    for (let ch = 0; ch < NUM_DRUMS; ch++) for (let i = LIVE_FROM[ch]; i < LIBRARY[ch].length; i++) {
      const name = `${DRUM_NAMES[ch]}: ${LIBRARY[ch][i].name}`, a = drumSamples(ch, i, 3, 24000), b = drumSamples(ch, i, 3, 24000, 1);
      let peak = 0, diff = 0, energy = 0;
      a.forEach((v, k) => { peak = Math.max(peak, Math.abs(v)); energy += v * v; diff += (v - (b[k] ?? 0)) ** 2; });
      expect(peak, name).toBeGreaterThan(0.5); // also false for NaN
      expect(peak, name).toBeLessThanOrEqual(1);
      expect(Math.abs(a[a.length - 1]), name).toBeLessThan(0.002);
      expect(diff / energy, name).toBeGreaterThan(1e-4);
      const loud = a.findIndex((v) => Math.abs(v) > 0.05 * peak) / 24000;
      expect(loud, name).toBeLessThan(0.05);
    }
  });
  it('numbers the hits of each channel, so live and export alternate alike', () => {
    const t = buildTimeline(STARTERS[3].make()), kicks = t.drums.filter((d) => d.ch === 0).map((d) => d.take);
    expect(kicks).toEqual(kicks.map((_, i) => i));
    expect(kicks.length).toBeGreaterThan(3);
  });
  it('every starter survives a round trip', () => {
    for (const s of STARTERS) { const p = s.make(); expect(cleanProject(clone(p)), s.name).toEqual(p); }
  });
});

describe('longer songs', () => {
  it('keep extra patterns, slots and automation through a round trip', () => {
    const p = emptyProject();
    for (let i = 8; i < 20; i++) p.patterns.push(emptyPattern(`P${i + 1}`, 32));
    resizeSong(p, 64);
    p.song[63] = 19; p.current = 19; p.cutoff[2][127] = -3; p.synths[0].mix.duck = 0.7;
    expect(cleanProject(clone(p))).toEqual(p);
    resizeSong(p, 16);
    expect([p.song.length, p.cutoff[0].length]).toEqual([16, 32]);
  });
  it('are limited, and slots of missing patterns are emptied', () => {
    const p = cleanProject({ format: 'anode-studio', patterns: new Array(500).fill({}), song: new Array(500).fill(31), cutoff: [[99, -99]] });
    expect([p.patterns.length, p.song.length, p.cutoff[1].length]).toEqual([32, 96, 192]);
    expect(p.cutoff[0].slice(0, 3)).toEqual([4, -6, 0]);
    expect(cleanProject({ format: 'anode-studio', song: [8, 7] }).song.slice(0, 2)).toEqual([null, 7]);
  });
});

describe('filter automation', () => {
  it('runs in a straight line in octaves, jumps between slots, and only in Song mode', () => {
    const p = emptyProject();
    p.song[0] = 0; p.song[2] = 1; // slot 1 is empty and skipped
    p.cutoff[1][0] = -2; p.cutoff[1][1] = 0; p.cutoff[1][4] = 1; p.cutoff[1][5] = 1;
    expect(automated(p, 1)).toBe(false);
    p.mode = 'song';
    expect([automated(p, 0), automated(p, 1)]).toEqual([false, true]);
    const tl = buildTimeline(p), bar = tl.length / 2, at = (t: number) => cutoffAt(p, tl, 1, t, 1000);
    expect(at(0)).toBeCloseTo(250); expect(at(bar / 2)).toBeCloseTo(500); expect(at(bar * 0.9999)).toBeCloseTo(1000, 0);
    expect(at(bar * 1.5)).toBeCloseTo(2000);
    expect(cutoffAt(p, tl, 1, bar * 1.5, 15000)).toBe(20000);
  });
});

describe('user samples', () => {
  it('keep their sound within half a 16-bit step and are limited to 12 s', () => {
    const mono = Float32Array.from({ length: 5000 }, (_, i) => Math.sin(i / 9) * 0.8), back = decodeSample(encodeSample('x', mono));
    expect(back.length).toBe(5000);
    expect(Math.max(...back.map((v, i) => Math.abs(v - mono[i])))).toBeLessThanOrEqual(0.5 / 32768 + 1e-7);
    const long = encodeSample('long', new Float32Array(20 * 48000).fill(0.5));
    expect(decodeSample(long).length).toBe(12 * 48000);
    const p = emptyProject(); p.drums[4].sample = long;
    expect(cleanProject(clone(p)).drums[4].sample).toEqual(long);
    expect(cleanProject({ format: 'anode-studio', drums: [{ sample: { name: 'x', pcm: '<script>alert(1)</script>....' } }] }).drums[0].sample).toBeNull();
  });
  it('come back by reference when undone', () => {
    const p = emptyProject(), h = new History(p), s = encodeSample('s', new Float32Array(100).fill(0.1));
    p.drums[0].sample = s; h.record(p, '', 1000);
    const a = h.undo(p)!; expect(a.drums[0].sample).toBeNull();
    expect(h.redo(a)!.drums[0].sample).toBe(s);
  });
});

describe('user wavetables', () => {
  it('keep whole frames, at most 64, within half a 16-bit step', () => {
    const mono = Float32Array.from({ length: 70 * 2048 + 100 }, (_, i) => Math.sin(i / 50) * 0.9);
    const back = decodeTable(encodeTable('x', mono));
    expect(back.length).toBe(64 * 2048);
    let worst = 0;
    back.forEach((v, i) => { worst = Math.max(worst, Math.abs(v - mono[i])); });
    expect(worst).toBeLessThanOrEqual(0.5 / 32768 + 1e-7);
    expect(decodeTable(encodeTable('x', mono.slice(0, 5000))).length).toBe(2 * 2048);
    expect(decodeTable(encodeTable('x', mono.slice(0, 600))).length).toBe(600);
    expect(() => encodeTable('x', mono.slice(0, 4))).toThrow();
  });
  it('the largest one passes the project check', () => {
    const p = emptyProject();
    p.synths[0].tables = [encodeTable('big', new Float32Array(64 * 2048).fill(0.5)), null];
    expect(cleanProject(clone(p)).synths[0].tables[0]).toEqual(p.synths[0].tables[0]);
  });
});

describe('undo / redo', () => {
  it('goes back and forward, one step per edit', () => {
    const p = emptyProject(), h = new History(p);
    p.bpm = 130; h.record(p, '', 1000);
    p.bpm = 140; h.record(p, '', 5000);
    const a = h.undo(p)!; expect(a.bpm).toBe(130);
    const b = h.undo(a)!; expect(b.bpm).toBe(120);
    expect(h.undo(b)).toBeNull();
    expect(h.redo(b)!.bpm).toBe(130);
    expect(h.canRedo).toBe(true);
  });
  it('merges quick successive edits and tagged takes, and ignores navigation', () => {
    const p = emptyProject(), h = new History(p);
    p.swing = 55; h.record(p, '', 1000);
    p.swing = 60; h.record(p, '', 1100);
    p.current = 3; h.record(p, '', 9000);
    p.mode = 'song'; h.record(p, '', 9500);
    p.name = 'a'; h.record(p, 'take 1', 10000);
    p.name = 'b'; h.record(p, 'take 1', 20000);
    const a = h.undo(p)!; expect([a.name, a.swing, a.mode]).toEqual([emptyProject().name, 60, 'song']);
    const b = h.undo(a)!; expect(b.swing).toBe(50);
    expect(h.canUndo).toBe(false);
  });
  it('restores user wavetables by reference', () => {
    const p = emptyProject(), h = new History(p), t = { name: 't', pcm: 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYX' };
    p.synths[1].tables = [t, null]; h.record(p, '', 1000);
    const a = h.undo(p)!; expect(a.synths[1].tables).toEqual([null, null]);
    expect(h.redo(a)!.synths[1].tables[0]).toBe(t);
  });
});

describe('live recording', () => {
  const setup = () => {
    const p = emptyProject(), clock = { t: 0 }, d = stepDuration(p.bpm);
    const r = new Recorder(() => ({ pattern: 2, step: (clock.t / d) % 16, length: 16 }), () => clock.t);
    const play = (from: number, to: number, note = 60) => { clock.t = from * d; r.played(p, d, 1, note, true, 0.8); clock.t = to * d; return r.played(p, d, 1, note, false, 0); };
    return { p, r, play };
  };
  it('writes quantised notes into the pattern being heard', () => {
    const { p, r, play } = setup();
    expect(play(1, 2)).toBe(false); // not armed
    r.arm(true);
    expect(play(4.3, 7.1)).toBe(true);
    expect(p.patterns[2].notes[1]).toEqual([{ step: 4, len: 3, note: 60, vel: 0.8 }]);
    play(20.2, 20.4); // the same step one round later: replaced, not doubled
    expect(p.patterns[2].notes[1]).toEqual([{ step: 4, len: 1, note: 60, vel: 0.8 }]);
  });
  it('wraps early notes to the start and stops at the pattern end', () => {
    const { p, r, play } = setup();
    r.arm(true);
    play(15.7, 17); play(14, 30, 62);
    expect(p.patterns[2].notes[1].map((n) => [n.step, n.len])).toEqual([[0, 1], [14, 2]]);
    expect(quantise(15.4, 16)).toBe(15);
  });
});

describe('export files', () => {
  it('the ZIP opens with the system unzip', async () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
    const blob = await zip([{ name: 'a.txt', data: new Blob(['hello']) }, { name: 'ç.bin', data: new Blob([new Uint8Array(70000)]) }]);
    const file = join(mkdtempSync(join(tmpdir(), 'studio-')), 't.zip');
    writeFileSync(file, new Uint8Array(await blob.arrayBuffer()));
    expect(execFileSync('unzip', ['-t', file]).toString()).toContain('No errors detected');
    expect(execFileSync('unzip', ['-p', file, 'a.txt']).toString()).toBe('hello');
  });
  it('the MIDI file holds every note of the timeline', () => {
    const p = STARTERS[0].make(); p.mode = 'song';
    const tl = buildTimeline(p), b = midiFile(p), tracks = parseMidi(b);
    expect(tracks.length).toBe(5);
    for (let ch = 0; ch < 3; ch++) {
      const ons = tracks[ch + 1].filter((e) => e.type === 0x90);
      expect(ons.length).toBe(tl.notes.filter((n) => n.on && n.ch === ch).length);
      expect(tracks[ch + 1].filter((e) => e.type === 0x80).length).toBe(ons.length);
      expect(ons.every((e) => e.ch === ch)).toBe(true);
    }
    expect(tracks[4].filter((e) => e.type === 0x90).length).toBe(tl.drums.length);
    const last = Math.max(...tracks[1].map((e) => e.tick));
    expect(last).toBeLessThanOrEqual((tl.length / tl.stepDur) * 120);
  });
});

/** Small independent SMF reader: note events with absolute ticks; throws on a malformed file. */
function parseMidi(b: Uint8Array): { tick: number; type: number; ch: number; a: number }[][] {
  const v = new DataView(b.buffer), out: { tick: number; type: number; ch: number; a: number }[][] = [];
  expect(String.fromCharCode(...b.slice(0, 4))).toBe('MThd');
  let o = 14;
  for (let t = 0; t < v.getUint16(10); t++) {
    expect(String.fromCharCode(...b.slice(o, o + 4))).toBe('MTrk');
    const end = o + 8 + v.getUint32(o + 4);
    o += 8;
    const varLen = () => { let n = 0, c; do { c = b[o++]; n = (n << 7) | (c & 0x7f); } while (c & 0x80); return n; };
    const ev: { tick: number; type: number; ch: number; a: number }[] = [];
    let tick = 0, ended = false;
    while (o < end) {
      tick += varLen();
      const s = b[o++];
      if (s === 0xff) { const type = b[o++], n = varLen(); o += n; if (type === 0x2f) ended = true; }
      else { ev.push({ tick, type: s & 0xf0, ch: s & 15, a: b[o] }); expect(b[o]).toBeLessThan(128); expect(b[o + 1]).toBeLessThan(128); o += 2; }
    }
    expect(o).toBe(end); expect(ended).toBe(true);
    out.push(ev);
  }
  expect(o).toBe(b.length);
  return out;
}
