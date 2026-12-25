// AudioWorkletProcessor for Anode Studio: studio.wasm (3 synth channels, one shared table pool)
// on the audio rendering thread, with three stereo outputs (outputChannelCount [2, 2, 2]) so the
// Web Audio mixer applies gain / pan / mute / sends per channel at no WebAssembly cost.
//
// Timing: the page's lookahead scheduler posts events stamped with an absolute frame of the
// AudioContext clock. Each block, events that fall inside it are handed to the engine with their
// offset inside the block (sample-accurate); late events play at offset 0.
// process() never allocates: the queue is a preallocated ring sorted on insertion.

import type { FrameEvent, FromStudioWorklet, ToStudioWorklet } from './protocol';
import { NUM_SYNTHS, StudioWasm } from './studio-wasm';

declare const sampleRate: number;
declare const currentFrame: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor(options?: unknown);
}
declare function registerProcessor(name: string, ctor: new (options?: unknown) => AudioWorkletProcessor): void;

const MAX_FRAMES = 4096;
const TICK_HZ = 30;
const QUEUE = 4096, PARAM_QUEUE = 1024;

const now: () => number = typeof globalThis.performance?.now === 'function' ? () => globalThis.performance.now() : () => Date.now();

class StudioProcessor extends AudioWorkletProcessor {
  private w: StudioWasm | null = null;
  private L = 0;
  private R = 0;
  // event queue (sorted by frame), struct-of-arrays, preallocated
  private readonly qFrame = new Float64Array(QUEUE);
  private readonly qCh = new Int8Array(QUEUE);
  private readonly qOn = new Uint8Array(QUEUE);
  private readonly qNote = new Uint8Array(QUEUE);
  private readonly qVel = new Float32Array(QUEUE);
  private qLen = 0;
  // automation values, posted in time order
  private readonly pFrame = new Float64Array(PARAM_QUEUE);
  private readonly pCh = new Int8Array(PARAM_QUEUE);
  private readonly pIndex = new Int16Array(PARAM_QUEUE);
  private readonly pValue = new Float32Array(PARAM_QUEUE);
  private pLen = 0;
  private framesSinceTick = 0;
  private readonly tickFrames = Math.round(sampleRate / TICK_HZ);
  private busyMs = 0;
  private busyFrames = 0;
  private readonly peaks = [0, 0, 0];
  private readonly voices = [0, 0, 0];
  private readonly asleep = [true, true, true];

  constructor() {
    super();
    this.port.onmessage = (e: MessageEvent<ToStudioWorklet>) => {
      try { this.handle(e.data); }
      catch (err) { this.post({ type: 'error', message: String(err) }); }
    };
  }

  private post(m: FromStudioWorklet, transfer: Transferable[] = []): void { this.port.postMessage(m, transfer); }

  private handle(m: ToStudioWorklet): void {
    if (m.type === 'init') { void this.init(m.wasm); return; }
    const w = this.w;
    if (w === null) return;
    const x = w.x;
    switch (m.type) {
      case 'build-table': {
        const t0 = Date.now();
        x.studio_build_table(m.index);
        this.post({ type: 'table-built', index: m.index, ms: Date.now() - t0 });
        break;
      }
      case 'param': x.studio_set_param(m.ch, m.index, m.value); break;
      case 'values': w.setValues(m.ch, m.values); break;
      case 'preset': x.studio_load_preset(m.ch, m.index); this.post({ type: 'values', ch: m.ch, values: w.values(m.ch) }); break;
      case 'max-voices': x.studio_set_max_voices(m.ch, m.value); break;
      case 'note-on': x.studio_note_on(m.ch, m.note, m.velocity, 0); break;
      case 'note-off': x.studio_note_off(m.ch, m.note, 0); break;
      case 'cc': x.studio_controller(m.ch, m.cc, m.value); break;
      case 'bend': x.studio_pitch_bend(m.ch, m.value); break;
      case 'pressure': x.studio_pressure(m.ch, m.value); break;
      case 'events': for (const e of m.list) this.enqueue(e); break;
      case 'param-events':
        for (const e of m.list) {
          if (this.pLen >= PARAM_QUEUE) break;
          const k = this.pLen++;
          this.pFrame[k] = e.frame; this.pCh[k] = e.ch; this.pIndex[k] = e.index; this.pValue[k] = e.value;
        }
        break;
      case 'stop':
        this.qLen = 0; this.pLen = 0;
        for (let c = 0; c < NUM_SYNTHS; c++) x.studio_all_notes_off(c, 0);
        break;
      case 'panic': this.qLen = 0; this.pLen = 0; x.studio_panic(); break;
      case 'bpm': x.studio_set_bpm(m.bpm); break;
      case 'user-table': {
        const count = x.studio_table_float_count();
        if (m.samples.length !== count) throw new Error(`user table has ${m.samples.length} floats, expected ${count}`);
        const target = x.studio_user_table_target(m.ch, m.osc);
        if (target === 0) throw new Error('no memory for the user table');
        w.f32.set(m.samples, target >> 2);
        x.studio_user_table_commit(m.ch, m.osc);
        this.post({ type: 'user-table-ok', ch: m.ch, osc: m.osc });
        break;
      }
    }
  }

  private enqueue(e: FrameEvent): void {
    if (this.qLen >= QUEUE) return;
    let k = this.qLen++;
    // offs before ons at the same frame, otherwise stable
    while (k > 0 && (this.qFrame[k - 1] > e.frame || (this.qFrame[k - 1] === e.frame && this.qOn[k - 1] === 1 && !e.on))) {
      this.qFrame[k] = this.qFrame[k - 1]; this.qCh[k] = this.qCh[k - 1]; this.qOn[k] = this.qOn[k - 1];
      this.qNote[k] = this.qNote[k - 1]; this.qVel[k] = this.qVel[k - 1];
      k--;
    }
    this.qFrame[k] = e.frame; this.qCh[k] = e.ch; this.qOn[k] = e.on ? 1 : 0; this.qNote[k] = e.note; this.qVel[k] = e.vel;
  }

  private async init(bytes: ArrayBuffer): Promise<void> {
    const w = await StudioWasm.create(bytes);
    w.x.studio_init(sampleRate);
    this.L = w.x.studio_alloc(MAX_FRAMES * 4);
    this.R = w.x.studio_alloc(MAX_FRAMES * 4);
    this.w = w;
    this.post({ type: 'meta', meta: w.meta(sampleRate) });
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const w = this.w;
    if (w === null) return true;
    const t0 = now();
    const x = w.x;
    const n = Math.min(outputs[0]?.[0]?.length ?? 128, MAX_FRAMES);
    const start = currentFrame, end = start + n;

    // due automation: one value per block is enough (2.7 ms)
    let done = 0;
    while (done < this.pLen && this.pFrame[done] < end) { x.studio_set_param(this.pCh[done], this.pIndex[done], this.pValue[done]); done++; }
    if (done > 0) {
      this.pFrame.copyWithin(0, done, this.pLen); this.pCh.copyWithin(0, done, this.pLen);
      this.pIndex.copyWithin(0, done, this.pLen); this.pValue.copyWithin(0, done, this.pLen);
      this.pLen -= done;
    }

    // due events -> engine, with their offset inside this block
    let used = 0;
    while (used < this.qLen && this.qFrame[used] < end) {
      const off = Math.max(0, Math.min(n - 1, Math.round(this.qFrame[used] - start)));
      if (this.qOn[used] === 1) x.studio_note_on(this.qCh[used], this.qNote[used], this.qVel[used], off);
      else x.studio_note_off(this.qCh[used], this.qNote[used], off);
      used++;
    }
    if (used > 0) {
      this.qFrame.copyWithin(0, used, this.qLen); this.qCh.copyWithin(0, used, this.qLen); this.qOn.copyWithin(0, used, this.qLen);
      this.qNote.copyWithin(0, used, this.qLen); this.qVel.copyWithin(0, used, this.qLen);
      this.qLen -= used;
    }

    for (let c = 0; c < NUM_SYNTHS; c++) {
      const out = outputs[c];
      if (out === undefined || out.length === 0) continue;
      const outL = out[0], outR = out.length > 1 ? out[1] : out[0];
      if (x.studio_process(c, this.L, this.R, n) === 0) continue; // asleep: outputs stay zero
      const f = w.f32, l = this.L >> 2, r = this.R >> 2;
      for (let i = 0; i < n; i++) { outL[i] = f[l + i]; outR[i] = f[r + i]; }
    }

    this.busyMs += now() - t0;
    this.busyFrames += n;
    this.framesSinceTick += n;
    if (this.framesSinceTick >= this.tickFrames) {
      this.framesSinceTick = 0;
      for (let c = 0; c < NUM_SYNTHS; c++) {
        this.peaks[c] = x.studio_take_peak(c);
        this.voices[c] = x.studio_active_voices(c);
        this.asleep[c] = x.studio_is_asleep(c) === 1;
      }
      const load = this.busyFrames > 0 ? this.busyMs / ((1000 * this.busyFrames) / sampleRate) : 0;
      this.busyMs = 0; this.busyFrames = 0;
      this.post({ type: 'tick', peaks: this.peaks, voices: this.voices, asleep: this.asleep, load });
    }
    return true;
  }
}

registerProcessor('anode-studio', StudioProcessor);
