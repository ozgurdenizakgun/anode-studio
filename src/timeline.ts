// The one evaluator of pattern / song data. Live playback (lookahead scheduler) and the offline
// .wav export both call buildTimeline(): same swing, same note lengths, same order of events.

import { NUM_DRUMS } from './audio/drums';
import { AUTO_MAX, AUTO_MIN, NUM_SYNTHS, type Project } from './project';

/** `take` counts the hits of its channel, so live sounds alternate the same way live and in the export. */
export interface DrumHit { t: number; ch: number; vel: number; take: number; }
export interface NoteEvent { t: number; ch: number; on: boolean; note: number; vel: number; }
export interface Segment { t: number; pattern: number; slot: number; steps: number; }
export interface Timeline { length: number; stepDur: number; drums: DrumHit[]; notes: NoteEvent[]; segments: Segment[]; }

const RELEASE_GAP = 0.004; // s: a repeated note re-triggers cleanly

/** The patterns that play, in order: one in Pattern mode, the chain in Song mode. */
export function arrangement(p: Project): { pattern: number; slot: number }[] {
  if (p.mode === 'song') {
    const chain = p.song.map((v, slot) => ({ pattern: v, slot })).filter((x): x is { pattern: number; slot: number } => x.pattern !== null);
    if (chain.length > 0) return chain;
  }
  return [{ pattern: p.current, slot: -1 }];
}

export function stepDuration(bpm: number): number { return 60 / bpm / 4; }

/** Swing delays every second 16th: 50 % = straight, 66.7 % = triplet feel, 70 % maximum. */
export function swingOffset(step: number, swing: number, stepDur: number): number {
  return step % 2 === 1 ? ((Math.min(70, Math.max(50, swing)) - 50) / 50) * stepDur : 0;
}

export function buildTimeline(p: Project): Timeline {
  const stepDur = stepDuration(p.bpm);
  const drums: DrumHit[] = [], notes: NoteEvent[] = [], segments: Segment[] = [];
  const taken = new Array<number>(NUM_DRUMS).fill(0);
  let t0 = 0;
  for (const { pattern, slot } of arrangement(p)) {
    const pat = p.patterns[pattern];
    const len = pat.length;
    const segEnd = t0 + len * stepDur;
    segments.push({ t: t0, pattern, slot, steps: len });
    for (let ch = 0; ch < NUM_DRUMS; ch++)
      for (let s = 0; s < len; s++) {
        const v = pat.drums[ch][s];
        if (v > 0) drums.push({ t: t0 + s * stepDur + swingOffset(s, p.swing, stepDur), ch, vel: v === 2 ? 1 : 0.72, take: taken[ch]++ });
      }
    for (let ch = 0; ch < NUM_SYNTHS; ch++)
      for (const nt of pat.notes[ch]) {
        if (nt.step >= len) continue;
        const on = t0 + nt.step * stepDur + swingOffset(nt.step, p.swing, stepDur);
        const off = Math.min(on + nt.len * stepDur, segEnd) - RELEASE_GAP;
        notes.push({ t: on, ch, on: true, note: nt.note, vel: nt.vel });
        notes.push({ t: Math.max(on + 0.001, off), ch, on: false, note: nt.note, vel: 0 });
      }
    t0 = segEnd;
  }
  drums.sort((a, b) => a.t - b.t);
  notes.sort((a, b) => a.t - b.t || Number(a.on) - Number(b.on)); // offs before ons at the same time
  return { length: t0, stepDur, drums, notes, segments };
}

/** Segment and step at time t (0 <= t < length). */
export function positionAt(tl: Timeline, t: number): { segment: Segment; index: number; step: number } {
  let index = 0;
  while (index + 1 < tl.segments.length && tl.segments[index + 1].t <= t) index++;
  const segment = tl.segments[index];
  const step = Math.max(0, Math.min(segment.steps - 1, Math.floor((t - segment.t) / tl.stepDur + 1e-6)));
  return { segment, index, step };
}

// ------------------------------------------------------------------------- filter automation
export const AUTO_INTERVAL = 0.01; // s between two automation values

/** Does Song mode move the filter of synth channel ch at all? */
export function automated(p: Project, ch: number): boolean { return p.mode === 'song' && p.cutoff[ch].some((v) => v !== 0); }

/** The automated Cutoff of channel ch at time t of the timeline: a straight line (in octaves) from the
    start to the end value of the slot, around the knob's value `base` in Hz. */
export function cutoffAt(p: Project, tl: Timeline, ch: number, t: number, base: number): number {
  const { segment } = positionAt(tl, t);
  if (segment.slot < 0) return base;
  const a = p.cutoff[ch][2 * segment.slot] ?? 0, b = p.cutoff[ch][2 * segment.slot + 1] ?? 0;
  const u = Math.max(0, Math.min(1, (t - segment.t) / (segment.steps * tl.stepDur)));
  const oct = Math.max(AUTO_MIN, Math.min(AUTO_MAX, a + (b - a) * u));
  return Math.max(20, Math.min(20000, base * Math.pow(2, oct)));
}
