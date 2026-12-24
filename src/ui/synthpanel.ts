// Synth panel of the selected Anode channel: the factory presets grouped by category and every
// parameter of the engine, laid out by the module list shared with the single-synth page. A .wav
// dropped on an oscillator (or picked with WAV…) becomes that channel's user wavetable, built in a
// Worker and saved inside the project.

import type { ParamMeta } from '../../anode/web/src/audio/wasm';
import { parseWav } from '../../anode/web/src/audio/wav';
import { control, type Control, type select } from '../../anode/web/src/ui/controls';
import { L } from '../../anode/web/src/ui/i18n';
import { synthModules, type ControlType } from '../../anode/web/src/ui/modules';
import { prefetchStudioWasm } from '../audio/engine';
import { buildTable, encodeTable } from '../audio/tables';
import { SYNTH_NAMES } from '../project';
import { App, el, type View } from './app';
import { loadPresetInto, presetSelect } from './presets';

const OS_WARNING = L('8x oversampling: Thermion maliyeti yaklaşık 2 katına çıkar (Node v22 / Apple M ölçümünde 3 ağır kanal blok bütçesinin ~%64\'ü). Zayıf cihazlarda çıtırtı olabilir.',
  '8x oversampling roughly doubles Thermion\'s cost (Node v22 on Apple M: 3 heavy channels take ~64 % of the block budget). Slow devices may crackle.');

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
    const add = (id: string, type: ControlType, label?: string): HTMLElement => {
      const p = P(id), c = control(type, p, values[p.index], (x) => set(id, x), label);
      this.controls.set(id, c);
      return c.el;
    };

    // header: preset, voice mode, glide, polyphony
    const ps = presetSelect(meta, (idx) => { void loadPresetInto(app, ch, idx); });
    ps.set(e.presetIndex(app.project.synths[ch].presetName));
    const poly = el('select', { 'aria-label': L('Polifoni sınırı', 'Polyphony limit') });
    for (let n = 1; n <= 12; n++) poly.append(new Option(`${n} ${L('ses', n === 1 ? 'voice' : 'voices')}`, String(n)));
    poly.value = String(app.project.synths[ch].maxVoices);
    poly.addEventListener('change', () => { app.project.synths[ch].maxVoices = Number(poly.value); e.setMaxVoices(ch, Number(poly.value)); app.changed(false); });
    const warn = el('p', { class: 'warn' });
    if (values[e.index('th_os')] >= 2) warn.textContent = OS_WARNING;
    this.status = el('p', { class: 'muted', text: L('Osc A / B kutusuna bir .wav sürükleyip bırakın (veya WAV… düğmesi): bu kanalın wavetable\'ı olur ve projeyle birlikte kaydedilir.', 'Drop a .wav on Osc A / B (or press WAV…): it becomes this channel\'s wavetable and is saved with the project.') });
    this.status.style.fontSize = '12px';
    this.status.style.margin = '6px 0 0';

    const top = el('div', { class: 'synth-top' },
      el('label', { class: 'select' }, el('span', { text: `${SYNTH_NAMES[ch]} preset (${meta.presets.length})` }), ps.el),
      add('voice_mode', 'seg', 'Voice'), add('glide', 'knob'), add('bend_range', 'knob', 'Bend'), el('label', { class: 'select' }, el('span', { text: L('Polifoni', 'Polyphony') }), poly),
    );

    const picker = el('input', { type: 'file', accept: '.wav,audio/wav,audio/x-wav', hidden: '' });
    let pickFor: 0 | 1 = 0;
    picker.addEventListener('change', () => { const f = picker.files?.[0]; picker.value = ''; if (f) void this.importWav(ch, pickFor, f); });
    const wavButton = (o: 0 | 1) => {
      const b = el('button', { type: 'button', class: 'small', title: L('.wav dosyasını bu osilatöre wavetable olarak yükle', 'Load a .wav file as this oscillator\'s wavetable') }, 'WAV…');
      b.addEventListener('click', () => { pickFor = o; picker.click(); });
      return b;
    };
    const mods = el('div', { class: 'smods' }, ...synthModules(add, (o) => [wavButton(o)], warn));
    mods.querySelectorAll<HTMLElement>('[data-osc]').forEach((m) => m.addEventListener('drop', (ev) => {
      const f = ev.dataTransfer?.files[0];
      if (!f || !/\.wav$/i.test(f.name)) return; // anything else: the page's own drop handler
      ev.preventDefault(); ev.stopPropagation(); document.body.classList.remove('dragging-file');
      void this.importWav(ch, m.dataset.osc === '1' ? 1 : 0, f);
    }));
    this.nameTables(ch);
    this.root.replaceChildren(top, mods, this.status, picker);
  }

  /** "User WAV" -> "User: <file name>" in the table menus. */
  private nameTables(ch: number): void {
    const e = this.app.engine, names = e.meta.tableNames, own = e.meta.presets[e.presetIndex(this.app.project.synths[ch].presetName)].tables;
    this.app.project.synths[ch].tables.forEach((t, o) => {
      (this.controls.get(o === 0 ? 'a_table' : 'b_table') as ReturnType<typeof select> | undefined)?.setNames(names.map((n, i) => (t && i === names.length - 1 ? (own[o]?.name === t.name ? t.name : `User: ${t.name}`) : n)));
    });
  }

  private async importWav(ch: number, osc: 0 | 1, file: File): Promise<void> {
    const app = this.app, e = app.engine, synth = app.project.synths[ch];
    const say = (s: string) => { if (this.status) this.status.textContent = s; };
    try {
      say(`${file.name}: ${L('okunuyor', 'reading')}`);
      const table = encodeTable(file.name.replace(/\.wav$/i, ''), parseWav(await file.arrayBuffer()).mono);
      say(`${file.name}: ${L('wavetable kuruluyor', 'building the wavetable')}`);
      const built = await buildTable(await prefetchStudioWasm(), table);
      if (app.project.synths[ch] !== synth) return; // another project was opened meanwhile
      app.userTables[ch][osc] = built.samples.slice();
      e.installUserTable(ch, osc, built.samples);
      const id = osc === 0 ? 'a_table' : 'b_table', i = e.index(id), user = e.meta.tableNames.length - 1;
      synth.tables = synth.tables.map((t, o) => (o === osc ? table : t));
      synth.values ??= [...e.meta.defaults];
      synth.values[i] = user;
      e.setParam(ch, i, user);
      app.changed(false);
      if (app.selected === ch) { this.nameTables(ch); this.controls.get(id)?.set(user); }
      say(`${file.name} → ${SYNTH_NAMES[ch]} Osc ${osc === 0 ? 'A' : 'B'}: ${built.frames} ${L('kare, projeyle birlikte kaydedilir.', `${built.frames === 1 ? 'frame' : 'frames'}, saved with the project.`)}`);
    } catch (err) {
      say(`${L('WAV yüklenemedi', 'Could not load the WAV')}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}
