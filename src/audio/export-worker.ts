// Export Worker: renders the three Anode channels with its own studio.wasm instance faster than
// real time (no AudioWorklet in an OfflineAudioContext, which some browsers handle badly). Events
// come from the same timeline evaluator as live playback, already converted to frames; each block
// gets its events at their exact offsets, as in the live worklet.

import type { FrameEvent, ParamEvent } from './protocol';
import { NUM_SYNTHS, StudioWasm } from './studio-wasm';

export interface ExportChannel { values: number[]; maxVoices: number; userTables: (Float32Array | null)[]; }
export type ToExportWorker = { type: 'render'; wasm: ArrayBuffer; sampleRate: number; frames: number; bpm: number; channels: ExportChannel[]; events: FrameEvent[]; params: ParamEvent[] };
export type FromExportWorker =
  | { type: 'progress'; done: number }
  | { type: 'done'; out: Float32Array[]; ms: number; skipped: number[] }
  | { type: 'failed'; message: string };

interface WorkerScope {
  postMessage(message: FromExportWorker, transfer?: Transferable[]): void;
  onmessage: ((e: MessageEvent<ToExportWorker>) => void) | null;
}
const scope = self as unknown as WorkerScope;
const BLOCK = 128;

scope.onmessage = async (e) => {
  const m = e.data;
  try {
    const t0 = performance.now();
    const w = await StudioWasm.create(m.wasm);
    const x = w.x;
    x.studio_init(m.sampleRate);
    x.studio_set_bpm(m.bpm);
    // only the tables the three channels use
    const aTab = indexOf(w, 'a_table'), bTab = indexOf(w, 'b_table');
    const need = new Set<number>();
    m.channels.forEach((c) => { need.add(Math.round(c.values[aTab])); need.add(Math.round(c.values[bTab])); });
    for (const t of need) if (t >= 0 && t < x.studio_num_tables()) x.studio_build_table(t);
    m.channels.forEach((c, ch) => {
      x.studio_set_max_voices(ch, c.maxVoices);
      w.setValues(ch, c.values);
      c.userTables.forEach((samples, osc) => {
        if (samples === null) return;
        const target = x.studio_user_table_target(ch, osc);
        w.f32.set(samples, target >> 2);
        x.studio_user_table_commit(ch, osc);
      });
    });
    const L = x.studio_alloc(BLOCK * 4), R = x.studio_alloc(BLOCK * 4);
    const out = Array.from({ length: NUM_SYNTHS * 2 }, () => new Float32Array(m.frames));
    const ev = m.events;
    let e = 0, a = 0, lastPost = 0;
    for (let start = 0; start < m.frames; start += BLOCK) {
      const n = Math.min(BLOCK, m.frames - start);
      while (a < m.params.length && m.params[a].frame < start + n) { const q = m.params[a++]; x.studio_set_param(q.ch, q.index, q.value); }
      while (e < ev.length && ev[e].frame < start + n) {
        const q = ev[e++], off = Math.max(0, Math.min(n - 1, q.frame - start));
        if (q.on) x.studio_note_on(q.ch, q.note, q.vel, off); else x.studio_note_off(q.ch, q.note, off);
      }
      for (let ch = 0; ch < NUM_SYNTHS; ch++) {
        if (x.studio_process(ch, L, R, n) === 0) continue;
        const f = w.f32, l = L >> 2, r = R >> 2, oL = out[2 * ch], oR = out[2 * ch + 1];
        for (let i = 0; i < n; i++) { oL[start + i] = f[l + i]; oR[start + i] = f[r + i]; }
      }
      if (start - lastPost > m.sampleRate) { lastPost = start; scope.postMessage({ type: 'progress', done: start / m.frames }); }
    }
    const skipped = [0, 1, 2].map((c) => x.studio_skipped_blocks(c));
    scope.postMessage({ type: 'done', out, ms: performance.now() - t0, skipped }, out.map((a) => a.buffer));
  } catch (err) {
    scope.postMessage({ type: 'failed', message: err instanceof Error ? err.message : String(err) });
  }
};

function indexOf(w: StudioWasm, id: string): number {
  for (let i = 0; i < w.x.studio_param_count(); i++) if (w.cstr(w.x.studio_param_id(i)) === id) return i;
  return -1;
}
