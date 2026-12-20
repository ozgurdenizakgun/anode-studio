// Main-thread side of Anode Studio: AudioContext, the studio worklet (3 stereo outputs), the
// mixer, the drum player and the lookahead scheduler.
//
// Scheduler: a 25 ms timer looks 120 ms ahead on the AudioContext clock. Drum hits are started
// with AudioBufferSourceNode.start(when); synth notes go to the worklet stamped with
// round(when * sampleRate), which it applies at that exact sample. The timer only decides what to
// queue, never when it sounds, so timer jitter does not reach the audio.

import workletUrl from './studio-worklet.ts?worker&url';
import { DrumPlayer, prepareDrums } from './drums';
import { buildMixer, type Mixer } from './mixer';
import type { FrameEvent, FromStudioWorklet, ToStudioWorklet } from './protocol';
import type { StudioMeta } from './studio-wasm';
import { NUM_SYNTHS, type Project } from '../project';
import { buildTimeline, positionAt, type Timeline } from '../timeline';

export type Tick = Extract<FromStudioWorklet, { type: 'tick' }>;

const LOOKAHEAD = 0.12, INTERVAL = 25, START_DELAY = 0.06;

export const STUDIO_WASM_URL = new URL('studio.wasm', document.baseURI).href;
let wasmBytes: Promise<ArrayBuffer> | null = null;
export function prefetchStudioWasm(): Promise<ArrayBuffer> {
  wasmBytes ??= fetch(STUDIO_WASM_URL).then((r) => {
    if (!r.ok) throw new Error(`studio.wasm: HTTP ${r.status}`);
    return r.arrayBuffer();
  });
  return wasmBytes;
}

export function audioSupport(): string | null {
  if (typeof AudioContext === 'undefined') return 'Bu tarayıcı Web Audio API desteklemiyor.';
  if (typeof AudioWorkletNode === 'undefined') return 'Bu tarayıcı AudioWorklet desteklemiyor (veya sayfa https:// ya da localhost üzerinden açılmadı).';
  if (typeof WebAssembly === 'undefined') return 'Bu tarayıcı WebAssembly desteklemiyor.';
  return null;
}

interface PendingOff { t: number; ch: number; note: number; }

/** A timer in a Worker: not throttled like window.setInterval in a background tab. */
class Clock {
  private worker: Worker | null = null;
  private id: number | null = null;
  start(ms: number, fn: () => void): void {
    this.stop();
    try {
      const src = 'let i=null;onmessage=(e)=>{if(i!==null)clearInterval(i);i=e.data>0?setInterval(()=>postMessage(0),e.data):null;};';
      this.worker ??= new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
      this.worker.onmessage = fn;
      this.worker.postMessage(ms);
    } catch {
      this.worker = null;
      this.id = window.setInterval(fn, ms);
    }
  }
  stop(): void {
    this.worker?.postMessage(0);
    if (this.id !== null) window.clearInterval(this.id);
    this.id = null;
  }
}

export class StudioEngine {
  readonly ctx: AudioContext;
  readonly node: AudioWorkletNode;
  readonly meta: StudioMeta;
  readonly mixer: Mixer;
  readonly drums: DrumPlayer;
  private readonly idIndex = new Map<string, number>();
  onTick: ((t: Tick) => void) | null = null;
  onValues: ((ch: number, values: number[]) => void) | null = null;
  onError: ((message: string) => void) | null = null;
  /** Called for every drum hit / note-on as it is queued (UI activity lights). */
  onScheduled: ((channel: number, when: number) => void) | null = null;

  // transport
  private project: Project;
  private timeline: Timeline;
  private playing = false;
  private readonly clock = new Clock();
  private scheduledUntil = 0;
  private loopStarts: number[] = [];
  private pendingOffs: PendingOff[] = [];
  private valueWaiters: ((v: number[]) => void)[][] = [[], [], []];

  private constructor(ctx: AudioContext, node: AudioWorkletNode, meta: StudioMeta, project: Project) {
    this.ctx = ctx;
    this.node = node;
    this.meta = meta;
    meta.params.forEach((p) => this.idIndex.set(p.id, p.index));
    this.project = project;
    this.timeline = buildTimeline(project);
    this.mixer = buildMixer(ctx, project, true);
    this.drums = new DrumPlayer(ctx);
    node.port.onmessage = (e: MessageEvent<FromStudioWorklet>) => this.receive(e.data);
    for (let c = 0; c < NUM_SYNTHS; c++) node.connect(this.mixer.inputs[c], c, 0);
  }

  /** Must be called from a user gesture. */
  static async start(project: Project, progress: (done: number, total: number, label: string) => void): Promise<StudioEngine> {
    const ctx = new AudioContext({ latencyHint: 'interactive' });
    const resumed = ctx.resume();
    progress(0, 1, 'studio.wasm indiriliyor');
    const bytes = await prefetchStudioWasm();
    await ctx.audioWorklet.addModule(workletUrl);
    const node = new AudioWorkletNode(ctx, 'anode-studio', { numberOfInputs: 0, numberOfOutputs: NUM_SYNTHS, outputChannelCount: [2, 2, 2] });
    const meta = await new Promise<StudioMeta>((resolve, reject) => {
      node.port.onmessage = (e: MessageEvent<FromStudioWorklet>) => {
        if (e.data.type === 'meta') resolve(e.data.meta);
        else if (e.data.type === 'error') reject(new Error(e.data.message));
      };
      const msg: ToStudioWorklet = { type: 'init', wasm: bytes.slice(0) };
      node.port.postMessage(msg);
    });
    const total = meta.tableNames.length - 1;
    for (let i = 0; i < total; i++) {
      progress(i, total + 1, `Ortak wavetable ${i + 1}/${total}: ${meta.tableNames[i]}`);
      await new Promise<void>((resolve) => {
        node.port.onmessage = (e: MessageEvent<FromStudioWorklet>) => { if (e.data.type === 'table-built') resolve(); };
        const msg: ToStudioWorklet = { type: 'build-table', index: i };
        node.port.postMessage(msg);
      });
    }
    progress(total, total + 1, 'Davul kiti sentezleniyor');
    await new Promise((r) => setTimeout(r, 0));
    prepareDrums(ctx, project.kit, project.drums.map((d) => d.sound));
    const engine = new StudioEngine(ctx, node, meta, project);
    progress(total + 1, total + 1, 'Hazır');
    await resumed;
    return engine;
  }

  private send(m: ToStudioWorklet, transfer: Transferable[] = []): void { this.node.port.postMessage(m, transfer); }

  private receive(m: FromStudioWorklet): void {
    switch (m.type) {
      case 'tick': this.onTick?.(m); break;
      case 'values': {
        const waiters = this.valueWaiters[m.ch];
        this.valueWaiters[m.ch] = [];
        waiters.forEach((w) => w(m.values));
        this.onValues?.(m.ch, m.values);
        break;
      }
      case 'error': this.onError?.(m.message); break;
      default: break;
    }
  }

  index(id: string): number {
    const i = this.idIndex.get(id);
    if (i === undefined) throw new Error(`unknown parameter ${id}`);
    return i;
  }

  presetIndex(name: string): number {
    const i = this.meta.presets.findIndex((p) => p.name === name);
    return i < 0 ? 0 : i;
  }

  // ------------------------------------------------------------------------------ synth state
  setParam(ch: number, index: number, value: number): void { this.send({ type: 'param', ch, index, value }); }
  setValues(ch: number, values: number[]): void { this.send({ type: 'values', ch, values }); }
  setMaxVoices(ch: number, value: number): void { this.send({ type: 'max-voices', ch, value }); }

  /** Loads a factory preset into channel ch and resolves with its full parameter array. */
  loadPreset(ch: number, index: number): Promise<number[]> {
    return new Promise((resolve) => {
      this.valueWaiters[ch].push(resolve);
      this.send({ type: 'preset', ch, index });
    });
  }

  noteOn(ch: number, note: number, velocity = 0.8): void { this.send({ type: 'note-on', ch, note, velocity }); }
  noteOff(ch: number, note: number): void { this.send({ type: 'note-off', ch, note }); }
  panic(): void { this.stop(); this.send({ type: 'panic' }); this.drums.stopAll(); }
  installUserTable(ch: number, osc: number, samples: Float32Array): void { this.send({ type: 'user-table', ch, osc, samples }, [samples.buffer]); }

  // ------------------------------------------------------------------------------- transport
  get isPlaying(): boolean { return this.playing; }

  /** The project changed (steps, notes, tempo, mixer ...): re-evaluate without stopping. */
  setProject(p: Project): void {
    const old = this.timeline;
    this.project = p;
    this.timeline = buildTimeline(p);
    this.mixer.update(p);
    this.send({ type: 'bpm', bpm: p.bpm });
    if (!this.playing) return;
    // keep the playhead where it is (wrap into the new length), flush note-offs of the old data
    const base = this.loopStarts[this.loopStarts.length - 1];
    if (this.timeline.length !== old.length || this.scheduledUntil - base >= this.timeline.length) {
      const pos = (this.scheduledUntil - base) % this.timeline.length;
      this.loopStarts.push(this.scheduledUntil - pos);
      this.trimLoopStarts();
    }
    this.flushPendingOffs();
  }

  play(): void {
    if (this.playing) return;
    void this.ctx.resume();
    this.playing = true;
    const t0 = this.ctx.currentTime + START_DELAY;
    this.loopStarts = [t0];
    this.scheduledUntil = t0;
    this.pendingOffs = [];
    this.schedule();
    this.clock.start(INTERVAL, () => this.schedule());
  }

  stop(): void {
    if (!this.playing) return;
    this.playing = false;
    this.clock.stop();
    this.send({ type: 'stop' });
    this.drums.stopAll();
    this.pendingOffs = [];
  }

  /** Current pattern / step under the playhead (what is being heard), or null when stopped. */
  position(): { pattern: number; slot: number; step: number; segment: number } | null {
    if (!this.playing) return null;
    const heard = this.ctx.currentTime - (this.ctx.outputLatency || 0) - (this.ctx.baseLatency || 0);
    let base = this.loopStarts[0];
    for (const s of this.loopStarts) if (s <= heard) base = s;
    const t = heard - base;
    if (t < 0) return null;
    const pos = positionAt(this.timeline, t % this.timeline.length);
    return { pattern: pos.segment.pattern, slot: pos.segment.slot, step: pos.step, segment: pos.index };
  }

  private trimLoopStarts(): void {
    const now = this.ctx.currentTime - 1;
    while (this.loopStarts.length > 2 && this.loopStarts[1] < now) this.loopStarts.shift();
  }

  private flushPendingOffs(): void {
    const sr = this.ctx.sampleRate;
    const list: FrameEvent[] = this.pendingOffs.map((o) => ({ frame: Math.round(o.t * sr), ch: o.ch, on: false, note: o.note, vel: 0 }));
    this.pendingOffs = [];
    if (list.length > 0) this.send({ type: 'events', list });
  }

  private schedule(): void {
    if (!this.playing) return;
    const ctx = this.ctx, sr = ctx.sampleRate, tl = this.timeline, p = this.project;
    const until = ctx.currentTime + LOOKAHEAD;
    if (this.scheduledUntil < ctx.currentTime - 0.2) { // the tab slept: skip ahead instead of a burst
      const base = this.loopStarts[this.loopStarts.length - 1];
      const pos = (ctx.currentTime - base) % tl.length;
      this.loopStarts.push(ctx.currentTime - pos);
      this.scheduledUntil = ctx.currentTime;
    }
    const events: FrameEvent[] = [];
    while (this.scheduledUntil < until) {
      const base = this.loopStarts[this.loopStarts.length - 1];
      const loopEnd = base + tl.length;
      const from = this.scheduledUntil, to = Math.min(until, loopEnd);
      for (const d of tl.drums) {
        const when = base + d.t;
        if (when >= from && when < to) {
          const s = p.drums[d.ch];
          this.drums.play(this.mixer.inputs[NUM_SYNTHS + d.ch], when, d.ch, p.kit, s, d.vel);
          this.onScheduled?.(NUM_SYNTHS + d.ch, when);
        }
      }
      for (const n of tl.notes) {
        const when = base + n.t;
        if (when >= from && when < to) {
          events.push({ frame: Math.round(when * sr), ch: n.ch, on: n.on, note: n.note, vel: n.vel });
          if (n.on) {
            this.onScheduled?.(n.ch, when);
            const off = tl.notes.find((o) => !o.on && o.ch === n.ch && o.note === n.note && o.t > n.t);
            if (off) this.pendingOffs.push({ t: base + off.t, ch: n.ch, note: n.note });
          } else {
            const i = this.pendingOffs.findIndex((o) => o.ch === n.ch && o.note === n.note);
            if (i >= 0) this.pendingOffs.splice(i, 1);
          }
        }
      }
      this.scheduledUntil = to;
      if (to >= loopEnd) { this.loopStarts.push(loopEnd); this.trimLoopStarts(); }
    }
    if (events.length > 0) this.send({ type: 'events', list: events });
  }
}
