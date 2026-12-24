// Thin typed wrapper around studio.wasm (dsp/studio_wasm.cpp): one module, one shared pool of
// the 8 built-in tables, three SynthEngine channels. Used by the AudioWorklet (live) and by the
// export Worker (offline). Neither fetches anything: the bytes come from the main thread.

import { Kind, type ParamMeta, type PresetMeta } from '../../anode/web/src/audio/wasm';

export interface StudioExports {
  memory: WebAssembly.Memory;
  _initialize?: () => void;
  studio_alloc(bytes: number): number;
  studio_free(ptr: number): void;
  studio_num_channels(): number;
  studio_init(sampleRate: number): number;
  studio_num_tables(): number;
  studio_build_table(i: number): number;
  studio_tables_ready(): number;
  studio_table_name(i: number): number;
  studio_process(c: number, L: number, R: number, n: number): number;
  studio_is_asleep(c: number): number;
  studio_set_sleep_enabled(c: number, on: number): void;
  studio_take_peak(c: number): number;
  studio_rendered_blocks(c: number): number;
  studio_skipped_blocks(c: number): number;
  studio_note_on(c: number, note: number, velocity: number, offset: number): void;
  studio_note_off(c: number, note: number, offset: number): void;
  studio_all_notes_off(c: number, offset: number): void;
  studio_controller(c: number, cc: number, v: number): void;
  studio_pitch_bend(c: number, v: number): void;
  studio_pressure(c: number, v: number): void;
  studio_panic(): void;
  studio_set_bpm(bpm: number): void;
  studio_param_count(): number;
  studio_param_id(i: number): number;
  studio_param_name(i: number): number;
  studio_param_kind(i: number): number;
  studio_param_min(i: number): number;
  studio_param_max(i: number): number;
  studio_param_default(i: number): number;
  studio_param_choice(i: number, k: number): number;
  studio_set_param(c: number, i: number, v: number): void;
  studio_get_param(c: number, i: number): number;
  studio_set_max_voices(c: number, n: number): void;
  studio_get_max_voices(c: number): number;
  studio_preset_count(): number;
  studio_preset_name(i: number): number;
  studio_preset_category(i: number): number;
  studio_category_count(): number;
  studio_category_name(c: number): number;
  studio_browse_order(k: number): number;
  studio_load_preset(c: number, i: number): number;
  studio_preset_table(i: number, osc: number): number;
  studio_instrument_name(t: number): number;
  studio_instrument_length(): number;
  studio_instrument_frames(t: number, dest: number): number;
  studio_table_float_count(): number;
  studio_import_build(mono: number, length: number): number;
  studio_import_result(): number;
  studio_user_table_target(c: number, osc: number): number;
  studio_user_table_commit(c: number, osc: number): void;
  studio_active_voices(c: number): number;
  studio_latency_samples(c: number): number;
}

export interface StudioMeta {
  params: ParamMeta[];
  presets: PresetMeta[];
  categories: string[];
  browseOrder: number[];
  tableNames: string[];
  /** Default parameter values (ParamSpec defaults), the same for every channel. */
  defaults: number[];
  maxVoices: number[];
  sampleRate: number;
}

export const NUM_SYNTHS = 3;

export class StudioWasm {
  readonly x: StudioExports;
  private view: Float32Array;

  private constructor(x: StudioExports) {
    this.x = x;
    this.view = new Float32Array(x.memory.buffer);
  }

  static async create(bytes: ArrayBuffer): Promise<StudioWasm> {
    const module = await WebAssembly.compile(bytes);
    let self: StudioWasm | null = null;
    const imports: Record<string, Record<string, WebAssembly.ImportValue>> = {};
    for (const imp of WebAssembly.Module.imports(module)) {
      if (imp.kind !== 'function') continue;
      (imports[imp.module] ??= {})[imp.name] =
        imp.name === 'emscripten_notify_memory_growth' ? () => self?.rewrap() : () => 0;
    }
    const instance = await WebAssembly.instantiate(module, imports);
    const x = instance.exports as unknown as StudioExports;
    x._initialize?.();
    self = new StudioWasm(x);
    return self;
  }

  get f32(): Float32Array {
    if (this.view.buffer !== this.x.memory.buffer) this.rewrap();
    return this.view;
  }

  rewrap(): void { this.view = new Float32Array(this.x.memory.buffer); }

  cstr(ptr: number): string {
    const u8 = new Uint8Array(this.x.memory.buffer);
    let s = '';
    for (let i = ptr; ptr !== 0 && u8[i] !== 0; i++) s += String.fromCharCode(u8[i]);
    return s;
  }

  values(c: number): number[] {
    const v: number[] = [];
    for (let i = 0; i < this.x.studio_param_count(); i++) v.push(this.x.studio_get_param(c, i));
    return v;
  }

  /** Applies a full parameter array (a saved channel) to channel c. */
  setValues(c: number, values: readonly number[]): void {
    const n = Math.min(values.length, this.x.studio_param_count());
    for (let i = 0; i < n; i++) if (Number.isFinite(values[i])) this.x.studio_set_param(c, i, values[i]);
  }

  meta(sampleRate: number): StudioMeta {
    const x = this.x;
    const params: ParamMeta[] = [];
    for (let i = 0; i < x.studio_param_count(); i++) {
      const kind = x.studio_param_kind(i) as Kind;
      const max = x.studio_param_max(i);
      const choices: string[] = [];
      if (kind === Kind.Choice || kind === Kind.OnOff)
        for (let k = 0; k <= max; k++) choices.push(this.cstr(x.studio_param_choice(i, k)));
      params.push({
        index: i, id: this.cstr(x.studio_param_id(i)), name: this.cstr(x.studio_param_name(i)), kind,
        min: x.studio_param_min(i), max, def: x.studio_param_default(i), choices,
      });
    }
    const presets: PresetMeta[] = [];
    for (let i = 0; i < x.studio_preset_count(); i++)
      presets.push({ name: this.cstr(x.studio_preset_name(i)), category: this.cstr(x.studio_preset_category(i)), tables: [0, 1].map((osc) => {
        const index = x.studio_preset_table(i, osc);
        return index < 0 ? null : { index, name: this.cstr(x.studio_instrument_name(index)) };
      }) });
    const categories: string[] = [];
    for (let c = 0; c < x.studio_category_count(); c++) categories.push(this.cstr(x.studio_category_name(c)));
    const browseOrder: number[] = [];
    for (let k = 0; k < presets.length; k++) browseOrder.push(x.studio_browse_order(k));
    const tableNames: string[] = [];
    for (let t = 0; t <= x.studio_num_tables(); t++) tableNames.push(this.cstr(x.studio_table_name(t)));
    const maxVoices: number[] = [];
    for (let c = 0; c < NUM_SYNTHS; c++) maxVoices.push(x.studio_get_max_voices(c));
    return { params, presets, categories, browseOrder, tableNames, defaults: params.map((p) => p.def), maxVoices, sampleRate };
  }
}
