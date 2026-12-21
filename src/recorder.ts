// Live recording: notes played by hand while the transport runs go into the pattern being heard,
// quantised to 16ths. A note is written when its key is released; its step has passed by then, so
// the scheduler never plays it a second time in the same round. One take is one undo step.

import { NOTE_MAX, NOTE_MIN, NUM_SYNTHS, type Note, type Project } from './project';

export interface HeardStep { pattern: number; step: number; length: number; }

/** Nearest 16th; just before the loop point means the first step of the next round. */
export function quantise(step: number, length: number): number { return Math.round(step) % length; }

export class Recorder {
  armed = false;
  private take = 0;
  private readonly open = new Map<string, HeardStep & { vel: number; at: number }>();

  /** `now` is any clock in seconds; `stepDur` the length of a 16th. */
  constructor(private readonly heard: () => HeardStep | null, private readonly now: () => number) {}

  arm(on: boolean): void { this.armed = on; if (on) this.take++; this.open.clear(); }
  get tag(): string { return `take ${this.take}`; }

  /** Returns true if a note was written into the project. */
  played(p: Project, stepDur: number, ch: number, note: number, on: boolean, vel: number): boolean {
    if (!this.armed || ch >= NUM_SYNTHS) return false;
    const key = `${ch}:${note}`;
    if (on) {
      const h = this.heard();
      if (h !== null && note >= NOTE_MIN && note <= NOTE_MAX) this.open.set(key, { ...h, vel, at: this.now() });
      return false;
    }
    const s = this.open.get(key);
    if (s === undefined) return false;
    this.open.delete(key);
    const step = quantise(s.step, s.length);
    const len = Math.max(1, Math.min(s.length - step, Math.round((this.now() - s.at) / stepDur)));
    const n: Note = { step, len, note, vel: Math.round(vel01(s.vel) * 100) / 100 };
    const list = p.patterns[s.pattern].notes[ch];
    const same = list.findIndex((x) => x.step === step && x.note === note);
    if (same >= 0) list[same] = n; else list.push(n);
    return true;
  }
}

const vel01 = (v: number) => Math.max(0.05, Math.min(1, v));
