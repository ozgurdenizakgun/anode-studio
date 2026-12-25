// Top transport bar: logo (+ link back to the single synth), Play / Stop, Record, metronome,
// Pattern / Song, BPM, Swing, position, master peak meter, worklet load, Undo / Redo, project name,
// Export (WAV 16 / 24 bit, stems, MIDI), Save / Load JSON, starter projects, language and Panic.

import { L, langButton } from '../../anode/web/src/ui/i18n';
import { renderProject, renderStems, type ExportInput } from '../audio/export';
import { prefetchStudioWasm } from '../audio/engine';
import { analyserPeak } from '../audio/mixer';
import { zip } from '../audio/zip';
import { midiFile } from '../midifile';
import { STARTERS, cleanProject, emptyProject, type Project } from '../project';
import { App, button, el, type View } from './app';

const LIGHT_KEY = 'anode-studio-light';

export class Transport implements View {
  private readonly app: App;
  private readonly playBtn: HTMLButtonElement;
  private readonly modeBtns: HTMLButtonElement[];
  private readonly bpm: HTMLInputElement;
  private readonly swing: HTMLInputElement;
  private readonly swingOut: HTMLOutputElement;
  private readonly pos: HTMLElement;
  private readonly meter: HTMLCanvasElement;
  private readonly load: HTMLElement;
  private readonly saveState: HTMLElement;
  private readonly scratch = new Float32Array(1024);
  private held = 0;
  onProjectLoaded: ((p: Project) => Promise<void>) | null = null;
  onError: ((m: string) => void) | null = null;
  onUndo: ((redo: boolean) => void) | null = null;
  onRecord: ((on: boolean) => void) | null = null;
  private readonly undoBtn: HTMLButtonElement;
  private readonly redoBtn: HTMLButtonElement;
  private readonly recBtn: HTMLButtonElement;
  private readonly lightBtn: HTMLButtonElement;
  private readonly name: HTMLInputElement;

  constructor(app: App, root: HTMLElement) {
    this.app = app;
    const p = () => app.project;
    const logo = el('div', { class: 'logo' }, el('strong'), el('a', { href: 'https://ozgurdenizakgun.github.io/anode/', text: '← Single Synth' }));
    (logo.firstChild as HTMLElement).innerHTML = 'ANODE <em>STUDIO</em>';
    this.playBtn = button('▶ Play', () => this.toggle(), { class: 'play-btn', title: 'Play / Stop (Space)' });
    this.recBtn = button('● Rec', () => this.record(this.recBtn.getAttribute('aria-pressed') !== 'true'), { class: 'rec-btn', 'aria-pressed': 'false', title: L('Canlı kayıt: çaldığın notalar 16\'lıklara oturtularak patterne yazılır (R)', 'Live recording: the notes you play go into the pattern, quantised to 16ths (R)') });
    const metro = button('♩', () => { const on = !app.engine.metronome; app.engine.metronome = on; metro.setAttribute('aria-pressed', String(on)); }, { class: 'metro-btn', 'aria-pressed': 'false', title: L('Metronom (dışa aktarılmaz)', 'Metronome (never exported)'), 'aria-label': L('Metronom', 'Metronome') });
    this.undoBtn = button('↶', () => this.onUndo?.(false), { title: L('Geri al (Ctrl/⌘ Z)', 'Undo (Ctrl/⌘ Z)'), 'aria-label': L('Geri al', 'Undo') });
    this.redoBtn = button('↷', () => this.onUndo?.(true), { title: L('Yinele (Ctrl/⌘ Shift Z)', 'Redo (Ctrl/⌘ Shift Z)'), 'aria-label': L('Yinele', 'Redo') });
    this.name = el('input', { type: 'text', class: 'project-name', maxlength: '80', 'aria-label': L('Proje adı', 'Project name') });
    this.name.addEventListener('change', () => { p().name = this.name.value.trim() || L('Yeni proje', 'New project'); app.changed(); });
    this.modeBtns = (['pattern', 'song'] as const).map((m) => button(m === 'pattern' ? 'Pattern' : 'Song', () => { p().mode = m; app.changed(); }, { class: 'mode-btn' }));
    this.bpm = el('input', { type: 'number', min: '60', max: '180', step: '1', 'aria-label': 'BPM' });
    this.bpm.addEventListener('change', () => { const v = Math.round(Number(this.bpm.value)); p().bpm = Math.min(180, Math.max(60, Number.isFinite(v) ? v : 120)); this.bpm.value = String(p().bpm); app.changed(); });
    this.swing = el('input', { type: 'range', min: '50', max: '70', step: '1', 'aria-label': 'Swing' });
    this.swingOut = el('output');
    this.swing.addEventListener('input', () => { p().swing = Number(this.swing.value); this.swingOut.textContent = `${p().swing}%`; app.changed(false); });
    this.pos = el('span', { class: 'pos', text: '1.1' , title: L('Bar.Vuruş.Adım (Song modunda yuva)', 'Bar.Beat.Step (and slot in Song mode)') });
    this.meter = el('canvas', { class: 'meter-h', width: '180', height: '24', title: 'Master peak' });
    this.load = el('span', { class: 'load', title: L('AudioWorklet blok süresi / blok bütçesi (yaklaşık; tarayıcı zamanlayıcı çözünürlüğüne bağlı)', 'AudioWorklet block time / block budget (approximate; depends on the browser\'s timer resolution)') });

    this.lightBtn = button(L('Hafif', 'Light'), () => this.setLight(!app.engine.lightMode), { class: 'light-btn', 'aria-pressed': 'false', title: L('Hafif mod: çalarken oversampling kapalı, işlemci yükü düşer. Dışa aktarma tam kalitede kalır.', 'Light mode: no oversampling while playing, for a lower CPU load. Exports keep full quality.') });
    try { if (localStorage.getItem(LIGHT_KEY) === '1') this.setLight(true); } catch { /* storage blocked */ }

    const format = el('select', { 'aria-label': L('Dışa aktarma biçimi', 'Export format') });
    format.append(new Option('WAV 16-bit', '16'), new Option('WAV 24-bit', '24'), new Option(L('Kanallar ayrı (ZIP, 24-bit)', 'Stems (ZIP, 24-bit)'), 'stems'), new Option('MIDI (.mid)', 'midi'));
    const exportBtn = button(L('Dışa aktar', 'Export'), () => void this.export(exportBtn, format.value), { class: 'export-btn' });
    const save = button(L('Kaydet', 'Save'), () => this.saveJson(), { title: L('Projeyi .json dosyası olarak indir (Ctrl/⌘ S)', 'Download the project as a .json file (Ctrl/⌘ S)') });
    const file = el('input', { type: 'file', accept: '.json,application/json', hidden: '' });
    file.addEventListener('change', () => { const f = file.files?.[0]; file.value = ''; if (f) void this.loadJson(f); });
    const loadBtn = button(L('Aç', 'Open'), () => file.click(), { title: L('Proje dosyası aç (sayfaya sürüklemek de olur)', 'Open a project file (or drop it on the page)') });
    const starters = el('select', { 'aria-label': L('Hazır projeler', 'Starter projects') });
    starters.append(new Option(L('Hazır projeler…', 'Starters…'), ''), new Option(L('Boş proje', 'Empty project'), 'empty'));
    STARTERS.forEach((s, i) => starters.append(new Option(s.name, String(i))));
    starters.addEventListener('change', () => {
      const i = starters.value; starters.value = '';
      if (i === '' || !confirm(L('Açılsın mı? Mevcut projenin (otomatik kayıt) üzerine yazılır; saklamak için önce Kaydet.', 'Open it? It replaces the current (autosaved) project; press Save first to keep that one.'))) return;
      void this.onProjectLoaded?.(i === 'empty' ? emptyProject() : STARTERS[Number(i)].make());
    });
    const panic = button('Panic', () => { app.engine.panic(); this.refresh(); }, { class: 'panic', title: L('Tüm sesleri hemen kes', 'Cut all sound at once') });
    this.saveState = el('span', { class: 'save-state' });
    app.onSaved = (ok) => { this.saveState.textContent = ok ? L('otomatik kaydedildi', 'autosaved') : L('otomatik kayıt başarısız', 'autosave failed'); };

    root.append(logo, this.playBtn, this.recBtn, metro,
      el('div', { class: 'tgroup' }, ...this.modeBtns),
      el('div', { class: 'tgroup' }, el('label', {}, 'BPM', this.bpm), el('label', {}, 'Swing', this.swing, this.swingOut)),
      this.pos, this.meter, this.load, this.lightBtn, el('span', { class: 'grow' }),
      el('div', { class: 'tgroup' }, this.undoBtn, this.redoBtn), this.name,
      el('div', { class: 'tgroup' }, format, exportBtn), el('div', { class: 'tgroup' }, save, loadBtn, file), starters, panic, langButton(() => app.saveNow()), this.saveState);
    this.refresh();
  }

  toggle(): void {
    const e = this.app.engine;
    if (e.isPlaying) { e.stop(); this.record(false); } else e.play();
    this.refresh();
  }

  setLight(on: boolean): void {
    this.app.engine.lightMode = on;
    this.lightBtn.setAttribute('aria-pressed', String(on));
    try { localStorage.setItem(LIGHT_KEY, on ? '1' : '0'); } catch { /* storage blocked */ }
  }

  /** Arms or ends live recording; arming starts playback. */
  record(on: boolean): void {
    this.recBtn.setAttribute('aria-pressed', String(on));
    this.onRecord?.(on);
    if (on && !this.app.engine.isPlaying) this.toggle();
  }

  get recording(): boolean { return this.recBtn.getAttribute('aria-pressed') === 'true'; }

  setPosition(text: string): void { if (this.pos.textContent !== text) this.pos.textContent = text; }
  setLoad(load: number, voices: number[]): void { this.load.textContent = `DSP ≈${Math.round(load * 100)}% · ${L('ses', 'voices')} ${voices.join('/')}`; }

  drawMeter(): void {
    const a = this.app.engine.mixer.master;
    if (!a) return;
    const peak = analyserPeak(a, this.scratch.subarray(0, a.fftSize));
    this.held = Math.max(peak, this.held * 0.93);
    const g = this.meter.getContext('2d')!, w = this.meter.width, h = this.meter.height;
    const db = this.held > 1e-5 ? 20 * Math.log10(this.held) : -100, n = Math.max(0, Math.min(1, (db + 48) / 51));
    g.fillStyle = '#0B0D10'; g.fillRect(0, 0, w, h);
    g.fillStyle = db > -1 ? '#EF4444' : db > -9 ? '#FF7A2F' : '#38BDF8';
    g.fillRect(0, 0, w * n, h);
    g.fillStyle = '#E5E7EB'; g.font = '14px ui-monospace, monospace';
    g.fillText(db < -90 ? '-∞ dB' : `${db.toFixed(1)} dB`, 6, h - 6);
  }

  refresh(): void {
    const p = this.app.project, playing = this.app.engine.isPlaying;
    this.playBtn.textContent = playing ? '■ Stop' : '▶ Play';
    this.playBtn.setAttribute('aria-pressed', String(playing));
    this.modeBtns[0].setAttribute('aria-pressed', String(p.mode === 'pattern'));
    this.modeBtns[1].setAttribute('aria-pressed', String(p.mode === 'song'));
    if (document.activeElement !== this.bpm) this.bpm.value = String(p.bpm);
    if (document.activeElement !== this.name) this.name.value = p.name;
    this.refreshHistory();
    this.swing.value = String(p.swing);
    this.swingOut.textContent = `${p.swing}%`;
  }

  refreshHistory(): void {
    this.undoBtn.disabled = !this.app.history.canUndo;
    this.redoBtn.disabled = !this.app.history.canRedo;
  }

  saveJson(): void {
    const p = this.app.project;
    const blob = new Blob([JSON.stringify(p, null, 1)], { type: 'application/json' });
    download(blob, `${slug(p.name)}.anode-studio.json`);
  }

  async loadJson(f: File): Promise<void> {
    try {
      const p = cleanProject(JSON.parse(await f.text()));
      await this.onProjectLoaded?.(p);
    } catch (e) { this.onError?.(`${L('Proje yüklenemedi', 'Could not load the project')}: ${e instanceof Error ? e.message : String(e)}`); }
  }

  private async export(btn: HTMLButtonElement, format: string): Promise<void> {
    const app = this.app, p = JSON.parse(JSON.stringify(app.project)) as Project;
    const base = `${slug(p.name)}-${p.mode === 'song' ? 'song' : `P${p.current + 1}`}-${p.bpm}bpm`;
    const db = (v: number) => `${(20 * Math.log10(Math.max(1e-9, v))).toFixed(1)} dBFS`;
    const label = btn.textContent;
    btn.disabled = true;
    try {
      if (format === 'midi') {
        download(new Blob([midiFile(p)], { type: 'audio/midi' }), `${base}.mid`);
        this.saveState.textContent = 'MIDI ✓';
        return;
      }
      const input: ExportInput = { project: p, wasm: await prefetchStudioWasm(), values: p.synths.map((s) => s.values ?? app.engine.meta.defaults), cutoffIndex: app.engine.index('flt_cutoff'), userTables: app.userTables };
      const progress = (stage: string, done: number) => { btn.textContent = `${stage} ${Math.round(done * 100)}%`; };
      if (format === 'stems') {
        const files = await renderStems(input, progress);
        download(await zip([...files, { name: `${base}.mid`, data: new Blob([midiFile(p)]) }]), `${base}-stems.zip`);
        this.saveState.textContent = `${L('Kanallar', 'Stems')}: ${files.length} WAV + MIDI`;
      } else {
        const bits = Number(format) as 16 | 24;
        const r = await renderProject(input, bits, progress);
        download(r.blob, `${base}-${bits}bit.wav`);
        this.saveState.textContent = `WAV: ${r.seconds.toFixed(1)} s, ${((r.synthMs + r.mixMs) / 1000).toFixed(1)} s ${L('sürdü', 'to render')}, ${L('tepe', 'peak')} ${db(r.peak)}`;
      }
    } catch (e) {
      this.onError?.(`${L('Dışa aktarma başarısız', 'Export failed')}: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      btn.disabled = false;
      btn.textContent = label;
    }
  }
}

function slug(s: string): string { return s.toLowerCase().replace(/[^a-z0-9ğüşıöç]+/gi, '-').replace(/^-|-$/g, '') || 'anode-studio'; }

function download(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = el('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10000);
}
