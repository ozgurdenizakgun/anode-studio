// Synth panel of the selected Anode channel: 57 factory presets grouped by category, voice mode /
// glide / polyphony, Osc A / B, filter, amp and mod envelopes, LFO 1 and Thermion. Every control
// is generated from the parameter table studio.wasm reports (ParamSpec.h). A .wav dropped on an
// oscillator becomes that channel's user wavetable (built in a Worker).

import type { ParamMeta } from '../../anode/web/src/audio/wasm';
import { parseWav } from '../../anode/web/src/audio/wav';
import { knob, segmented, select, toggle, type Control } from '../../anode/web/src/ui/controls';
import { prefetchStudioWasm } from '../audio/engine';
import type { FromStudioImport, ToStudioImport } from '../audio/import-worker';
import { SYNTH_NAMES } from '../project';
import { App, el, type View } from './app';
import { loadPresetInto, presetSelect } from './presets';

const OS_WARNING = '8x oversampling: Thermion maliyeti yaklaşık 2 katına çıkar (Node v22 / Apple M ölçümünde 3 ağır kanal blok bütçesinin ~%64\'ü). Zayıf cihazlarda çıtırtı olabilir.';

export class SynthPanel implements View {
  private readonly app: App;
  private readonly root: HTMLElement;
  private builtFor: { ch: number; values: number[] | null } | null = null;
  private readonly controls = new Map<string, Control>();
  private status: HTMLElement | null = null;

  constructor(app: App, root: HTMLElement) {
    this.app = app;
    this.root = root;
    document.addEventListener('dragover', (e) => { if (e.dataTransfer?.types.includes('Files')) { e.preventDefault(); document.body.classList.add('dragging-file'); } });
    document.addEventListener('dragleave', (e) => { if (e.relatedTarget === null) document.body.classList.remove('dragging-file'); });
    document.addEventListener('drop', (e) => { e.preventDefault(); document.body.classList.remove('dragging-file'); });
    this.refresh();
  }

  refresh(): void {
    const ch = this.app.selected, values = this.app.project.synths[ch].values;
    if (this.builtFor && this.builtFor.ch === ch && this.builtFor.values === values) return;
    this.builtFor = { ch, values };
    this.build(ch);
  }

  private build(ch: number): void {
    const app = this.app, e = app.engine, meta = e.meta;
    const values = app.project.synths[ch].values ?? [...meta.defaults];
    this.controls.clear();
    const P = (id: string): ParamMeta => meta.params[e.index(id)];
    const set = (id: string, v: number) => {
      const i = e.index(id);
      values[i] = v;
      e.setParam(ch, i, v);
      if (app.project.synths[ch].values === null) app.project.synths[ch].values = values;
      if (id === 'th_os') warn.textContent = v >= 2 ? OS_WARNING : '';
      app.changed(false);
    };
    const add = (id: string, type: 'knob' | 'toggle' | 'select' | 'seg', label?: string): HTMLElement => {
      const p = P(id), v = values[p.index], cb = (x: number) => set(id, x);
      const c = type === 'knob' ? knob(p, v, cb, label) : type === 'toggle' ? toggle(p, v, cb, label) : type === 'seg' ? segmented(p, v, cb, label) : select(p, v, cb, label);
      this.controls.set(id, c);
      return c.el;
    };
    const module = (title: string, cls: string, ...rows: HTMLElement[][]) => {
      const m = el('section', { class: `module ${cls}` }, el('h2', { text: title, lang: 'en' }));
      rows.forEach((r) => m.append(el('div', { class: 'row' }, ...r)));
      return m;
    };

    // header: preset, voice mode, glide, polyphony
    const ps = presetSelect(meta, (idx) => { void loadPresetInto(app, ch, idx); });
    ps.set(e.presetIndex(app.project.synths[ch].presetName));
    const poly = el('select', { 'aria-label': 'Polifoni sınırı' });
    for (let n = 1; n <= 12; n++) poly.append(new Option(`${n} ses`, String(n)));
    poly.value = String(app.project.synths[ch].maxVoices);
    poly.addEventListener('change', () => { app.project.synths[ch].maxVoices = Number(poly.value); e.setMaxVoices(ch, Number(poly.value)); app.changed(false); });
    const warn = el('p', { class: 'warn' });
    if (values[e.index('th_os')] >= 2) warn.textContent = OS_WARNING;
    this.status = el('p', { class: 'muted', text: 'Osc A / B kutusuna bir .wav sürükleyip bırakarak bu kanala wavetable yükleyebilirsiniz.' });
    this.status.style.fontSize = '12px';
    this.status.style.margin = '6px 0 0';

    const top = el('div', { class: 'synth-top' },
      el('label', { class: 'select' }, el('span', { text: `${SYNTH_NAMES[ch]} preset (57)` }), ps.el),
      add('voice_mode', 'seg', 'Voice'), add('glide', 'knob'), el('label', { class: 'select' }, el('span', { text: 'Polifoni' }), poly),
    );

    const osc = (o: 'a' | 'b', name: string) => {
      const m = module(name, 'osc',
        [add(`${o}_on`, 'toggle', 'On'), add(`${o}_table`, 'select', 'Table'), add(`${o}_warp`, 'select', 'Warp')],
        [add(`${o}_pos`, 'knob', 'WT Pos'), add(`${o}_warpamt`, 'knob', 'Warp'), add(`${o}_oct`, 'knob', 'Oct'), add(`${o}_semi`, 'knob', 'Semi')],
        [add(`${o}_uni`, 'knob', 'Unison'), add(`${o}_detune`, 'knob', 'Detune'), add(`${o}_level`, 'knob', 'Level'), add(`${o}_pan`, 'knob', 'Pan')]);
      m.addEventListener('drop', (ev) => {
        ev.preventDefault(); ev.stopPropagation(); document.body.classList.remove('dragging-file');
        const f = ev.dataTransfer?.files[0];
        if (f) void this.importWav(ch, o === 'a' ? 0 : 1, f);
      });
      return m;
    };

    const mods = el('div', { class: 'smods' },
      osc('a', 'Osc A'), osc('b', 'Osc B'),
      module('Filter', '', [add('flt_on', 'toggle', 'On'), add('flt_type', 'select', 'Mode')],
        [add('flt_cutoff', 'knob', 'Cutoff'), add('flt_res', 'knob', 'Res'), add('flt_env', 'knob', 'Env'), add('flt_drive', 'knob', 'Drive'), add('flt_key', 'knob', 'Key')]),
      module('Amp ADSR', '', [add('amp_a', 'knob', 'A'), add('amp_d', 'knob', 'D'), add('amp_s', 'knob', 'S'), add('amp_r', 'knob', 'R'), add('amp_vel', 'knob', 'Vel')]),
      module('Mod ADSR', '', [add('menv_a', 'knob', 'A'), add('menv_d', 'knob', 'D'), add('menv_s', 'knob', 'S'), add('menv_r', 'knob', 'R')]),
      module('LFO 1', '', [add('lfo1_shape', 'select', 'Shape'), add('lfo1_sync', 'toggle', 'Sync'), add('lfo1_retrig', 'toggle', 'Retrig')],
        [add('lfo1_rate', 'knob', 'Rate'), add('lfo1_div', 'select', 'Div')]),
      module('Thermion', 'thermion', [add('th_on', 'toggle', 'On'), add('th_os', 'seg', 'OS')],
        [add('th_drive', 'knob', 'Drive'), add('th_tape', 'knob', 'Tape'), add('th_mix', 'knob', 'Mix'), add('master', 'knob', 'Out')], [warn]),
    );
    this.root.replaceChildren(top, mods, this.status);
  }

  private async importWav(ch: number, osc: number, file: File): Promise<void> {
    const status = this.status;
    const say = (s: string) => { if (status) status.textContent = s; };
    try {
      say(`${file.name}: okunuyor`);
      const wav = parseWav(await file.arrayBuffer());
      say(`${file.name}: wavetable kuruluyor (Worker)`);
      const wasm = await prefetchStudioWasm();
      const built = await new Promise<{ frames: number; samples: Float32Array }>((resolve, reject) => {
        const w = new Worker(new URL('../audio/import-worker.ts', import.meta.url), { type: 'module' });
        w.onerror = (ev) => { w.terminate(); reject(new Error(ev.message || 'import worker')); };
        w.onmessage = (ev: MessageEvent<FromStudioImport>) => { w.terminate(); if (ev.data.type === 'built') resolve(ev.data); else reject(new Error(ev.data.message)); };
        const msg: ToStudioImport = { type: 'build', wasm: wasm.slice(0), mono: wav.mono };
        w.postMessage(msg, [msg.wasm, wav.mono.buffer]);
      });
      this.app.userTables[ch][osc] = built.samples.slice();
      this.app.engine.installUserTable(ch, osc, built.samples);
      const id = osc === 0 ? 'a_table' : 'b_table', i = this.app.engine.index(id);
      const values = this.app.project.synths[ch].values;
      const user = this.app.engine.meta.tableNames.length - 1;
      if (values) values[i] = user;
      this.app.engine.setParam(ch, i, user);
      this.controls.get(id)?.set(user);
      this.app.changed(false);
      say(`${file.name}: ${built.frames} kare, ${SYNTH_NAMES[ch]} Osc ${osc === 0 ? 'A' : 'B'} tablosu. (Kullanıcı tabloları JSON'a kaydedilmez.)`);
    } catch (err) {
      say(`WAV yüklenemedi: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

