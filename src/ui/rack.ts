// Channel Rack (FL Studio layout): 3 Anode rows + 6 stock drum rows, Mute / Solo, activity
// light, preset / sound selector, mini knobs and a 16 / 32 step grid (click or drag to paint,
// right-click or Shift for an accent). Clicking an Anode row selects it for the Piano Roll,
// the Synth panel and the computer keyboard.

import { L } from '../../anode/web/src/ui/i18n';
import { DRUM_NAMES, KIT_DEFAULTS, KIT_NAMES, LIBRARY, LIVE_FROM, NUM_DRUMS, prepareDrums } from '../audio/drums';
import { AUDIO_FILE, MAX_SAMPLE_SECONDS, readSample } from '../audio/samples';
import { MAX_PATTERNS, NUM_SYNTHS, emptyPattern, SYNTH_NAMES, VEL_ACCENT, VEL_NORMAL, mixOf, type Project } from '../project';
import { App, button, el, mini, panText, pct, type View } from './app';
import { loadPresetInto, presetSelect } from './presets';

interface Row { root: HTMLElement; steps: HTMLElement; led: HTMLElement; mute: HTMLButtonElement; solo: HTMLButtonElement; refresh(): void; }

export class Rack implements View {
  private readonly app: App;
  private readonly rows: Row[] = [];
  private readonly patTabs: HTMLElement;
  private readonly lenBtn: HTMLButtonElement;
  private readonly kitSel: HTMLSelectElement;
  private painting: { k: number; target: number } | null = null;
  private playStep = -1;

  constructor(app: App, root: HTMLElement) {
    this.app = app;
    this.patTabs = el('div', { class: 'pat-tabs', role: 'group', 'aria-label': L('Patternler', 'Patterns') });
    this.lenBtn = button('', () => {
      const pat = this.pattern();
      pat.length = pat.length === 16 ? 32 : 16;
      app.changed();
    }, { title: L('Pattern uzunluğu', 'Pattern length') });
    this.kitSel = el('select', { 'aria-label': L('Davul kiti karakteri', 'Drum kit character') });
    KIT_NAMES.forEach((n, i) => this.kitSel.append(new Option(`Kit: ${n}`, String(i))));
    this.kitSel.addEventListener('change', () => {
      const p = app.project;
      p.kit = Number(this.kitSel.value);
      p.drums.forEach((d, ch) => { d.sound = KIT_DEFAULTS[p.kit][ch]; });
      prepareDrums(app.engine.ctx, p.kit, p.drums);
      app.changed();
    });
    const knobs = button(L('Düğmeler', 'Knobs'), () => { knobs.setAttribute('aria-pressed', String(root.classList.toggle('show-minis'))); }, { class: 'knobs-btn', 'aria-pressed': 'false' }); // narrow screens only
    const head = el('div', { class: 'rack-head' }, el('h2', { text: 'Channel Rack' }), this.patTabs, this.lenBtn,
      button(L('Kopyala', 'Copy'), () => this.copy(), { title: L('Bu patterni panoya kopyala', 'Copy this pattern') }),
      button(L('Yapıştır', 'Paste'), () => this.paste(), { title: L('Panodaki patterni buraya yapıştır', 'Paste the copied pattern here') }),
      button(L('Temizle', 'Clear'), () => this.clear(), { title: L('Bu patterni temizle', 'Clear this pattern') }),
      el('span', { class: 'grow' }), this.kitSel, knobs);
    root.append(head);
    for (let k = 0; k < NUM_SYNTHS + NUM_DRUMS; k++) { const r = this.makeRow(k); this.rows.push(r); root.append(r.root); }
    root.append(el('p', { class: 'rack-hint', text: L('Tıkla / sürükle: adım boya · Sağ tık veya Shift: vurgu (dokunmatikte ikinci dokunuş) · Anode satırına tıkla: Piano Roll ve Synth paneli o kanalı açar.', 'Click / drag: paint steps · right-click or Shift: accent (on touch: second tap) · click an Anode row: the Piano Roll and Synth panel show that channel.') }));
    root.addEventListener('contextmenu', (e) => { if ((e.target as HTMLElement).classList.contains('step')) e.preventDefault(); });
    window.addEventListener('pointerup', () => { this.painting = null; });
    this.refresh();
  }

  private pattern() { return this.app.project.patterns[this.app.project.current]; }

  private clip: string | null = null;
  private copy(): void { this.clip = JSON.stringify(this.pattern()); }
  private paste(): void {
    if (this.clip === null) return;
    const p = this.app.project, name = this.pattern().name;
    p.patterns[p.current] = { ...JSON.parse(this.clip), name };
    this.app.changed();
  }
  private clear(): void {
    const pat = this.pattern();
    pat.drums.forEach((r) => r.fill(0));
    pat.notes = [[], [], []];
    this.app.changed();
  }

  private makeRow(k: number): Row {
    const app = this.app, isSynth = k < NUM_SYNTHS, d = k - NUM_SYNTHS;
    const root = el('div', { class: `rrow ${isSynth ? 'synthrow' : 'drumrow'}` });
    const mute = button('M', () => { const m = mixOf(app.project, k); m.mute = !m.mute; app.changed(); }, { class: 'ms m', title: 'Mute' });
    const solo = button('S', () => { const m = mixOf(app.project, k); m.solo = !m.solo; app.changed(); }, { class: 'ms s', title: 'Solo' });
    const led = el('span', { class: `led${isSynth ? ' synth' : ''}` });
    const name = button(isSynth ? SYNTH_NAMES[k] : DRUM_NAMES[d], () => {
      if (isSynth) app.select(k);
      else this.preview(k);
    }, { class: 'chname', title: isSynth ? L('Seç: Piano Roll / Synth', 'Select: Piano Roll / Synth') : L('Dinle', 'Listen') });

    let selector: HTMLElement;
    const minis: { refresh(): void }[] = [];
    const minisEl = el('div', { class: 'minis' });
    if (isSynth) {
      const sel = presetSelect(app.engine.meta, async (idx) => { await loadPresetInto(app, k, idx); });
      selector = sel.el;
      minis.push({ refresh: () => sel.set(app.engine.presetIndex(app.project.synths[k].presetName)) });
      const mx = () => app.project.synths[k].mix;
      const vol = mini('Vol', 0, 1.25, 0.8, () => mx().gain, (v) => { mx().gain = v; app.changed(false); }, pct);
      const pan = mini('Pan', -1, 1, 0, () => mx().pan, (v) => { mx().pan = v; app.changed(false); }, panText);
      minisEl.append(vol.el, pan.el); minis.push(vol, pan);
    } else {
      const sel = el('select', { 'aria-label': `${DRUM_NAMES[d]} ${L('sesi', 'sound')}` });
      const groups = [L('Davul makinesi', 'Drum machine'), L('Canlı', 'Live')].map((label) => { const g = el('optgroup'); g.label = label; sel.append(g); return g; });
      LIBRARY[d].forEach((s, i) => groups[i < LIVE_FROM[d] ? 0 : 1].append(new Option(`${i + 1}. ${s.name}`, String(i))));
      const own = new Option('', 'user'), pick = new Option(L('Kendi sesin…', 'Your own sound…'), 'pick');
      sel.append(pick);
      const file = el('input', { type: 'file', accept: 'audio/*,.wav,.mp3,.flac,.ogg,.m4a', hidden: '' });
      const showSound = () => {
        const s = app.project.drums[d].sample;
        if (s) { own.text = `♪ ${s.name}`; if (!own.isConnected) sel.insertBefore(own, pick); } else own.remove();
        sel.value = s ? 'user' : String(app.project.drums[d].sound);
      };
      const load = async (f: File) => {
        const ch = app.project.drums[d];
        try {
          const r = await readSample(f);
          if (app.project.drums[d] !== ch) return; // another project was opened meanwhile
          ch.sample = r.sample;
          app.changed();
          this.preview(k);
          if (r.cut) app.engine.onError?.(`${f.name}: ${L(`ilk ${MAX_SAMPLE_SECONDS} saniyesi alındı.`, `only the first ${MAX_SAMPLE_SECONDS} seconds were taken.`)}`);
        } catch (err) { app.engine.onError?.(`${f.name}: ${err instanceof Error ? err.message : String(err)}`); }
      };
      file.addEventListener('change', () => { const f = file.files?.[0]; file.value = ''; if (f) void load(f); });
      sel.addEventListener('change', () => {
        if (sel.value === 'pick') { showSound(); file.click(); return; }
        if (sel.value === 'user') return;
        app.project.drums[d].sound = Number(sel.value);
        app.project.drums[d].sample = null;
        app.changed();
        this.preview(k);
      });
      root.addEventListener('drop', (e) => {
        const f = e.dataTransfer?.files[0];
        if (!f || !AUDIO_FILE.test(f.name)) return; // anything else: the page's own drop handler
        e.preventDefault(); e.stopPropagation(); document.body.classList.remove('dragging-file');
        void load(f);
      });
      root.append(file);
      selector = sel;
      minis.push({ refresh: showSound });
      const ds = () => app.project.drums[d];
      const vol = mini('Vol', 0, 1.25, 0.8, () => ds().mix.gain, (v) => { ds().mix.gain = v; app.changed(false); }, pct);
      const pan = mini('Pan', -1, 1, 0, () => ds().mix.pan, (v) => { ds().mix.pan = v; app.changed(false); }, panText);
      const pitch = mini('Pitch', -12, 12, 0, () => ds().pitch, (v) => { ds().pitch = v; app.changed(false); }, (v) => `${v > 0 ? '+' : ''}${v}`, 1);
      const decay = mini('Decay', 0.05, 1, 1, () => ds().decay, (v) => { ds().decay = v; app.changed(false); }, pct);
      minisEl.append(vol.el, pan.el, pitch.el, decay.el); minis.push(vol, pan, pitch, decay);
      pitch.el.addEventListener('pointerup', () => this.preview(k));
    }

    const steps = el('div', { class: 'steps' });
    steps.addEventListener('pointerdown', (e) => {
      const t = e.target as HTMLElement;
      if (!t.classList.contains('step')) return;
      const s = Number(t.dataset.step);
      const accent = e.button === 2 || e.shiftKey;
      const cur = this.cell(k, s);
      const target = accent ? (cur === 2 ? 0 : 2) : e.pointerType === 'touch' ? (cur + 1) % 3 : cur > 0 ? 0 : 1;
      this.painting = { k, target };
      this.setCell(k, s, target);
      if (isSynth) app.select(k);
      e.preventDefault();
    });
    steps.addEventListener('pointermove', (e) => {
      if (this.painting === null || this.painting.k !== k || (e.buttons & 3) === 0) return;
      const t = document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null;
      if (t === null || !t.classList.contains('step') || t.parentElement !== steps) return;
      const s = Number(t.dataset.step);
      if (this.cell(k, s) !== this.painting.target) this.setCell(k, s, this.painting.target);
    });

    root.append(mute, solo, led, name, selector, minisEl, steps);
    const refresh = () => {
      const m = mixOf(app.project, k);
      mute.setAttribute('aria-pressed', String(m.mute));
      solo.setAttribute('aria-pressed', String(m.solo));
      root.classList.toggle('selected', isSynth && app.selected === k);
      minis.forEach((x) => x.refresh());
      this.drawSteps(k, steps);
    };
    return { root, steps, led, mute, solo, refresh };
  }

  /** 0 off, 1 on, 2 accent (synth rows: a note starts here; accent = full velocity). */
  private cell(k: number, s: number): number {
    const pat = this.pattern();
    if (k >= NUM_SYNTHS) return pat.drums[k - NUM_SYNTHS][s];
    const n = pat.notes[k].find((x) => x.step === s);
    return n === undefined ? 0 : n.vel >= 0.95 ? 2 : 1;
  }

  private setCell(k: number, s: number, v: number): void {
    const pat = this.pattern();
    if (k >= NUM_SYNTHS) { pat.drums[k - NUM_SYNTHS][s] = v; if (v > 0) this.preview(k, v === 2 ? 1 : 0.72); }
    else {
      pat.notes[k] = pat.notes[k].filter((x) => x.step !== s);
      if (v > 0) {
        const note = this.app.lastNote[k];
        pat.notes[k].push({ step: s, len: 1, note, vel: v === 2 ? VEL_ACCENT : VEL_NORMAL });
        this.app.engine.noteOn(k, note, 0.8);
        window.setTimeout(() => this.app.engine.noteOff(k, note), 160);
      }
    }
    this.app.changed();
  }

  private drawSteps(k: number, steps: HTMLElement): void {
    const pat = this.pattern(), len = pat.length;
    steps.style.setProperty('--cols', String(len));
    if (steps.childElementCount !== len) {
      steps.replaceChildren(...Array.from({ length: len }, (_, s) => el('button', { type: 'button', class: 'step', 'data-step': String(s), tabindex: '-1', 'aria-label': `${L('Adım', 'Step')} ${s + 1}` })));
    }
    const tie = new Uint8Array(len);
    if (k < NUM_SYNTHS) for (const n of pat.notes[k]) for (let s = n.step + 1; s < Math.min(len, n.step + n.len); s++) tie[s] = 1;
    for (let s = 0; s < len; s++) {
      const c = steps.children[s] as HTMLElement, v = this.cell(k, s);
      c.className = `step${Math.floor(s / 4) % 2 === 0 ? ' beat' : ''}${v === 1 ? ' on' : v === 2 ? ' on acc' : tie[s] ? ' tie' : ''}${s === this.playStep ? ' now' : ''}`;
    }
  }

  private preview(k: number, vel = 0.85): void {
    const e = this.app.engine, p = this.app.project, d = k - NUM_SYNTHS;
    e.drums.play(e.mixer.inputs[k], e.ctx.currentTime + 0.005, d, p.kit, p.drums[d], vel);
    this.flash(k, e.ctx.currentTime);
  }

  flash(k: number, when: number): void {
    const led = this.rows[k]?.led;
    if (!led) return;
    const delay = Math.max(0, (when - this.app.engine.ctx.currentTime) * 1000);
    window.setTimeout(() => { led.classList.add('on'); window.setTimeout(() => led.classList.remove('on'), 90); }, delay);
  }

  setAsleep(asleep: boolean[]): void {
    for (let c = 0; c < NUM_SYNTHS; c++) this.rows[c].led.classList.toggle('sleep', asleep[c]);
  }

  setPlayStep(step: number): void {
    if (step === this.playStep) return;
    this.playStep = step;
    this.rows.forEach((r, k) => this.drawSteps(k, r.steps));
  }

  refresh(): void {
    const p: Project = this.app.project;
    this.patTabs.replaceChildren(...p.patterns.map((pat, i) => {
      const used = pat.drums.some((r) => r.some((v) => v > 0)) || pat.notes.some((n) => n.length > 0);
      const b = button(`P${i + 1}${pat.name && pat.name !== `P${i + 1}` ? ` ${pat.name}` : ''}`, () => { p.current = i; this.app.changed(); }, { 'aria-pressed': String(i === p.current), title: `Pattern ${i + 1}` });
      if (used) b.classList.add('used');
      return b;
    }), ...(p.patterns.length < MAX_PATTERNS ? [button('+', () => {
      p.patterns.push(emptyPattern(`P${p.patterns.length + 1}`, this.pattern().length));
      p.current = p.patterns.length - 1;
      this.app.changed();
    }, { class: 'add-pat', title: L('Yeni pattern', 'New pattern'), 'aria-label': L('Yeni pattern', 'New pattern') })] : []));
    this.lenBtn.textContent = this.pattern().length === 16 ? '1 bar (16)' : '2 bar (32)';
    this.kitSel.value = String(p.kit);
    this.rows.forEach((r) => r.refresh());
  }
}
