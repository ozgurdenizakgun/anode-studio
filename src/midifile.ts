// Standard MIDI File (format 1, 480 ticks per quarter) of the current pattern or the song chain:
// a tempo track, one track per Anode channel (MIDI channels 1-3) and the drums on channel 10 with
// General MIDI note numbers. Same evaluator as playback, so swing and note lengths are included.

import { DRUM_NAMES } from './audio/drums';
import { SYNTH_NAMES, type Project } from './project';
import { buildTimeline } from './timeline';

const PPQ = 480;
const GM_DRUMS = [36, 38, 39, 42, 46, 37]; // kick, snare, clap, closed hat, open hat, side stick

interface Ev { tick: number; order: number; bytes: number[]; }

function varLen(n: number): number[] {
  const out = [n & 0x7f];
  while ((n >>= 7) > 0) out.unshift((n & 0x7f) | 0x80);
  return out;
}

const meta = (type: number, data: number[]) => [0xff, type, ...varLen(data.length), ...data];
const text = (s: string) => [...new TextEncoder().encode(s)];

function track(events: Ev[], endTick: number): number[] {
  const body: number[] = [];
  let at = 0;
  for (const e of [...events].sort((a, b) => a.tick - b.tick || a.order - b.order)) { body.push(...varLen(e.tick - at), ...e.bytes); at = e.tick; }
  body.push(...varLen(Math.max(0, endTick - at)), ...meta(0x2f, []));
  const n = body.length;
  return [0x4d, 0x54, 0x72, 0x6b, (n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255, ...body];
}

export function midiFile(p: Project): Uint8Array<ArrayBuffer> {
  const tl = buildTimeline(p);
  const tick = (t: number) => Math.round((t / tl.stepDur) * (PPQ / 4));
  const vel = (v: number) => Math.max(1, Math.min(127, Math.round(v * 127)));
  const end = tick(tl.length), us = Math.round(60_000_000 / p.bpm);
  const tracks = [track([
    { tick: 0, order: 0, bytes: meta(3, text(p.name)) },
    { tick: 0, order: 1, bytes: meta(0x51, [(us >> 16) & 255, (us >> 8) & 255, us & 255]) },
    { tick: 0, order: 2, bytes: meta(0x58, [4, 2, 24, 8]) },
  ], end)];
  SYNTH_NAMES.forEach((name, ch) => {
    const ev: Ev[] = [{ tick: 0, order: 0, bytes: meta(3, text(`${name} (${p.synths[ch].presetName})`)) }];
    for (const n of tl.notes) if (n.ch === ch) ev.push({ tick: tick(n.t), order: n.on ? 2 : 1, bytes: [(n.on ? 0x90 : 0x80) | ch, n.note, n.on ? vel(n.vel) : 0] });
    tracks.push(track(ev, end));
  });
  const drums: Ev[] = [{ tick: 0, order: 0, bytes: meta(3, text(`Drums (${DRUM_NAMES.join(', ')})`)) }];
  for (const d of tl.drums) {
    const t = tick(d.t);
    drums.push({ tick: t, order: 2, bytes: [0x99, GM_DRUMS[d.ch], vel(d.vel)] }, { tick: t + PPQ / 8, order: 1, bytes: [0x89, GM_DRUMS[d.ch], 0] });
  }
  tracks.push(track(drums, end + PPQ / 8));
  return new Uint8Array([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1, 0, tracks.length, PPQ >> 8, PPQ & 255, ...tracks.flat()]);
}
