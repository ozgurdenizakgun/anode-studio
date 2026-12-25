// Undo / redo. A snapshot is the project as JSON plus references to its user wavetables and samples (immutable
// and large, so they are never copied). One drag, one wheel turn or one recording pass is one step.

import { cleanProject, type Project, type UserSample, type UserTable } from './project';

interface Snapshot { json: string; tables: (UserTable | null)[][]; samples: (UserSample | null)[]; current: number; }

const LIMIT = 200, SAME_GESTURE_MS = 400;

function take(p: Project): Snapshot {
  // the open pattern and the Pattern / Song switch are navigation, not edits
  const json = JSON.stringify(p, (k, v: unknown) => (k === 'tables' || k === 'sample' ? undefined : v === p ? { ...p, current: 0, mode: 'pattern' } : v));
  return { json, tables: p.synths.map((s) => s.tables), samples: p.drums.map((d) => d.sample), current: p.current };
}

const same = (a: Snapshot, b: Snapshot) => a.json === b.json && a.tables.every((t, c) => t.every((x, o) => x === b.tables[c][o])) && a.samples.every((x, c) => x === b.samples[c]);

export class History {
  private past: Snapshot[] = [];
  private future: Snapshot[] = [];
  private present: Snapshot;
  private gesture = 0;
  private lastGesture = -1;
  private pointers = 0;
  private lastTime = 0;
  private lastTag = '';

  constructor(p: Project) { this.present = take(p); }

  /** Follow the pointer, so that everything edited during one press is one undo step. */
  attach(target: Window): void {
    target.addEventListener('pointerdown', () => { this.gesture++; this.pointers = 1; }, { capture: true });
    for (const t of ['pointerup', 'pointercancel']) target.addEventListener(t, () => { this.pointers = 0; }, { capture: true });
  }

  get canUndo(): boolean { return this.past.length > 0; }
  get canRedo(): boolean { return this.future.length > 0; }

  /** After an edit. Edits with the same non-empty `tag` in a row merge into one step. */
  record(p: Project, tag = '', now = performance.now()): void {
    const next = take(p);
    if (same(next, this.present)) { this.present.current = next.current; return; }
    const merge = this.past.length > 0 && this.future.length === 0 && (tag !== '' ? tag === this.lastTag
      : this.lastTag === '' && this.gesture === this.lastGesture && (this.pointers > 0 || now - this.lastTime < SAME_GESTURE_MS));
    if (!merge) {
      this.past.push(this.present);
      if (this.past.length > LIMIT) this.past.shift();
    }
    this.future = [];
    this.present = next;
    this.lastGesture = this.gesture; this.lastTime = now; this.lastTag = tag;
  }

  undo(p: Project): Project | null { return this.move(this.past, this.future, p); }
  redo(p: Project): Project | null { return this.move(this.future, this.past, p); }

  /** A different project was opened: its history starts here. */
  reset(p: Project): void { this.past = []; this.future = []; this.present = take(p); this.lastGesture = -1; this.lastTag = ''; }

  private move(from: Snapshot[], to: Snapshot[], p: Project): Project | null {
    const target = from.pop();
    if (target === undefined) return null;
    to.push(this.present);
    // show the pattern in which the step was made
    const current = from === this.past ? this.present.current : target.current;
    this.present = target;
    this.lastGesture = -1; this.lastTag = '';
    const q = cleanProject(JSON.parse(target.json));
    q.synths.forEach((s, c) => { s.tables = target.tables[c]; });
    q.drums.forEach((d, c) => { d.sample = target.samples[c]; });
    q.current = current;
    q.mode = p.mode;
    return q;
  }
}
