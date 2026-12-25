// Main-thread side of Anode Studio: AudioContext, the studio worklet (3 stereo outputs), the
// mixer, the drum player and the lookahead scheduler.
//
// Scheduler: a 25 ms timer looks 120 ms ahead on the AudioContext clock. Drum hits are started
// with AudioBufferSourceNode.start(when); synth notes go to the worklet stamped with
// round(when * sampleRate), which it applies at that exact sample. The timer only decides what to
// queue, never when it sounds, so timer jitter does not reach the audio.

import { keepRunning } from '../../anode/web/src/audio/support';
import { L } from '../../anode/web/src/ui/i18n';
import workletUrl from './studio-worklet.ts?worker&url';
import { DrumPlayer, prepareDrums } from './drums';
import { buildMixer, type Mixer } from './mixer';
import type { FrameEvent, FromStudioWorklet, ParamEvent, ToStudioWorklet } from './protocol';
import type { StudioMeta } from './studio-wasm';
import { NUM_SYNTHS, type Project } from '../project';
import { AUTO_INTERVAL, automated, buildTimeline, cutoffAt, positionAt, type Timeline } from '../timeline';

export type Tick = Extract<FromStudioWorklet, { type: 'tick' }>;

const LOOKAHEAD = 0.12, INTERVAL = 25, START_DELAY = 0.06;

export const STUDIO_WASM_URL = new URL('studio.wasm', document.baseURI).href;
let wasmBytes: Promise<ArrayBuffer> | null = null;
export function prefetchStudioWasm(): Promise<ArrayBuffer> {
  wasmBytes ??= fetch(STUDIO_WASM_URL).then((r) => {
    if (!r.ok) throw new Error(`studio.wasm: HTTP ${r.status}`);
    return r.arrayBuffer();
  }).catch((e: unknown) => { wasmBytes = null; throw e; }); // a failed download can be retried
  return wasmBytes;
}

export { audioSupport } from '../../anode/web/src/audio/support';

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
  /** Clicks on every beat while playing (never exported). */
  metronome = false;
  private scheduledUntil = 0;
  private light = false;
  /** Channels whose filter the automation has moved away from the knob. */
  private readonly moved = [false, false, false];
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
    progress(0, 1, L('studio.wasm indiriliyor', 'Downloading studio.wasm'));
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
      progress(i, total + 1, `${L('Ortak wavetable', 'Shared wavetable')} ${i + 1}/${total}: ${meta.tableNames[i]}`);
      await new Promise<void>((resolve) => {
        node.port.onmessage = (e: MessageEvent<FromStudioWorklet>) => { if (e.data.type === 'table-built') resolve(); };
        const msg: ToStudioWorklet = { type: 'build-table', index: i };
        node.port.postMessage(msg);
      });
    }
    progress(total, total + 1, L('Davul kiti sentezleniyor', 'Synthesising the drum kit'));
    await new Promise((r) => setTimeout(r, 0));
    prepareDrums(ctx, project.kit, project.drums);
    const engine = new StudioEngine(ctx, node, meta, project);
    progress(total + 1, total + 1, L('Hazır', 'Ready'));
    await resumed;
    keepRunning(ctx);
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
  setParam(ch: number, index: number, value: number): void { this.send({ type: 'param', ch, index, value: this.light && index === this.index('th_os') ? 0 : value }); }
  setValues(ch: number, values: number[]): void {
    this.send({ type: 'values', ch, values });
    if (this.light) this.setParam(ch, this.index('th_os'), 0);
  }

  /** Light mode: Thermion plays without oversampling, whatever the project says. Exports and the
      project itself keep the chosen quality. */
  get lightMode(): boolean { return this.light; }
  set lightMode(on: boolean) {
    this.light = on;
    const os = this.index('th_os');
    this.project.synths.forEach((s, ch) => this.setParam(ch, os, s.values?.[os] ?? this.meta.defaults[os]));
  }
  setMaxVoices(ch: number, value: number): void { this.send({ type: 'max-voices', ch, value }); }

  /** Loads a factory preset into channel ch and resolves with its full parameter array. */
  loadPreset(ch: number, index: number): Promise<number[]> {
    return new Promise((resolve) => {
      this.valueWaiters[ch].push(resolve);
      this.send({ type: 'preset', ch, index });
      if (this.light) this.setParam(ch, this.index('th_os'), 0);
    });
  }

  noteOn(ch: number, note: number, velocity = 0.8): void { this.send({ type: 'note-on', ch, note, velocity }); }
  noteOff(ch: number, note: number): void { this.send({ type: 'note-off', ch, note }); }
  controller(ch: number, cc: number, value: number): void { this.send({ type: 'cc', ch, cc, value }); }
  pitchBend(ch: number, value: number): void { this.send({ type: 'bend', ch, value }); }
  pressure(ch: number, value: number): void { this.send({ type: 'pressure', ch, value }); }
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
    for (let c = 0; c < NUM_SYNTHS; c++) if (this.moved[c] && !automated(p, c)) this.restoreCutoff(c);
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
    this.mixer.releaseDucks();
    for (let c = 0; c < NUM_SYNTHS; c++) if (this.moved[c]) this.restoreCutoff(c);
    this.pendingOffs = [];
  }

  private cutoffKnob(ch: number): number { const i = this.index('flt_cutoff'); return this.project.synths[ch].values?.[i] ?? this.meta.defaults[i]; }
  private restoreCutoff(ch: number): void { this.moved[ch] = false; this.setParam(ch, this.index('flt_cutoff'), this.cutoffKnob(ch)); }

  /** Current pattern / step under the playhead (what is being heard), or null when stopped. */
  position(): { pattern: number; slot: number; step: number; segment: number } | null {
    const t = this.heardTime();
    if (t === null) return null;
    const pos = positionAt(this.timeline, t);
    return { pattern: pos.segment.pattern, slot: pos.segment.slot, step: pos.step, segment: pos.index };
  }

  /** Where a note played by hand right now falls: the pattern being heard and the exact position in
      steps (0 ... length, not rounded). Null when stopped. */
  heardStep(): { pattern: number; step: number; length: number } | null {
    const t = this.heardTime();
    if (t === null) return null;
    const { segment } = positionAt(this.timeline, t);
    return { pattern: segment.pattern, step: (t - segment.t) / this.timeline.stepDur, length: segment.steps };
  }

  private heardTime(): number | null {
    if (!this.playing) return null;
    const heard = this.ctx.currentTime - (this.ctx.outputLatency || 0) - (this.ctx.baseLatency || 0);
    let base = this.loopStarts[0];
    for (const s of this.loopStarts) if (s <= heard) base = s;
    const t = heard - base;
    if (t < 0) return null;
    return t % this.timeline.length;
  }

  private click(when: number, accent: boolean): void {
    const osc = this.ctx.createOscillator(), g = this.ctx.createGain();
    osc.frequency.value = accent ? 1760 : 1175;
    g.gain.setValueAtTime(accent ? 0.25 : 0.15, when);
    g.gain.exponentialRampToValueAtTime(0.001, when + 0.045);
    osc.connect(g).connect(this.ctx.destination);
    osc.start(when);
    osc.stop(when + 0.05);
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
    const events: FrameEvent[] = [], params: ParamEvent[] = [], cutoff = this.index('flt_cutoff');
    while (this.scheduledUntil < until) {
      const base = this.loopStarts[this.loopStarts.length - 1];
      const loopEnd = base + tl.length;
      const from = this.scheduledUntil, to = Math.min(until, loopEnd);
      for (const d of tl.drums) {
        const when = base + d.t;
        if (when >= from && when < to) {
          const s = p.drums[d.ch];
          this.drums.play(this.mixer.inputs[NUM_SYNTHS + d.ch], when, d.ch, p.kit, s, d.vel, d.take);
          if (d.ch === 0) this.mixer.duck(p, when, d.vel);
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
      const auto = [0, 1, 2].filter((c) => automated(p, c));
      if (auto.length > 0) for (let k = Math.ceil((from - base) / AUTO_INTERVAL); base + k * AUTO_INTERVAL < to; k++) for (const ch of auto) {
        const t = Math.max(0, k * AUTO_INTERVAL);
        params.push({ frame: Math.round((base + t) * sr), ch, index: cutoff, value: cutoffAt(p, tl, ch, t, this.cutoffKnob(ch)) });
        this.moved[ch] = true;
      }
      if (this.metronome) for (const s of tl.segments) for (let q = 0; q < s.steps; q += 4) {
        const when = base + s.t + q * tl.stepDur;
        if (when >= from && when < to) this.click(when, q % 16 === 0);
      }
      this.scheduledUntil = to;
      if (to >= loopEnd) { this.loopStarts.push(loopEnd); this.trimLoopStarts(); }
    }
    if (params.length > 0) this.send({ type: 'param-events', list: params }); // before the notes of the same moment
    if (events.length > 0) this.send({ type: 'events', list: events });
  }
}
