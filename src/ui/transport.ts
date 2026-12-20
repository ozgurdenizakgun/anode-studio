// Top transport bar: logo (+ link back to the single synth), Play / Stop, Pattern / Song, BPM,
// Swing, bar.step position, master peak meter, worklet load, Export WAV (16 / 24 bit), Save /
// Load JSON, starter projects and Panic.

import { renderProject } from '../audio/export';
import { prefetchStudioWasm } from '../audio/engine';
import { analyserPeak } from '../audio/mixer';
import { STARTERS, cleanProject, type Project } from '../project';
import { App, button, el, type View } from './app';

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

  constructor(app: App, root: HTMLElement) {
    this.app = app;
    const p = () => app.project;
    const logo = el('div', { class: 'logo' }, el('strong'), el('a', { href: 'https://ozgurdenizakgun.github.io/anode/', text: '← Single Synth' }));
    (logo.firstChild as HTMLElement).innerHTML = 'ANODE <em>STUDIO</em>';
    this.playBtn = button('▶ Play', () => this.toggle(), { class: 'play-btn', title: 'Play / Stop (Space)' });
    this.modeBtns = (['pattern', 'song'] as const).map((m) => button(m === 'pattern' ? 'Pattern' : 'Song', () => { p().mode = m; app.changed(); }, { class: 'mode-btn' }));
    this.bpm = el('input', { type: 'number', min: '60', max: '180', step: '1', 'aria-label': 'BPM' });
    this.bpm.addEventListener('change', () => { const v = Math.round(Number(this.bpm.value)); p().bpm = Math.min(180, Math.max(60, Number.isFinite(v) ? v : 120)); this.bpm.value = String(p().bpm); app.changed(); });
    this.swing = el('input', { type: 'range', min: '50', max: '70', step: '1', 'aria-label': 'Swing' });
    this.swingOut = el('output');
    this.swing.addEventListener('input', () => { p().swing = Number(this.swing.value); this.swingOut.textContent = `${p().swing}%`; app.changed(false); });
    this.pos = el('span', { class: 'pos', text: '1.1' , title: 'Bar.Adım (Song modunda yuva)' });
    this.meter = el('canvas', { class: 'meter-h', width: '180', height: '24', title: 'Master peak' });
    this.load = el('span', { class: 'load', title: 'AudioWorklet blok süresi / blok bütçesi (yaklaşık; tarayıcı zamanlayıcı çözünürlüğüne bağlı)' });

    const bits = el('select', { 'aria-label': 'WAV bit derinliği' });
    bits.append(new Option('16-bit', '16'), new Option('24-bit', '24'));
    const exportBtn = button('Export WAV', () => void this.export(exportBtn, Number(bits.value) as 16 | 24));
    const save = button('Save JSON', () => this.saveJson());
    const file = el('input', { type: 'file', accept: '.json,application/json', hidden: '' });
    file.addEventListener('change', () => { const f = file.files?.[0]; file.value = ''; if (f) void this.loadJson(f); });
    const loadBtn = button('Load JSON', () => file.click());
    const starters = el('select', { 'aria-label': 'Hazır projeler' });
    starters.append(new Option('Hazır projeler…', ''));
    STARTERS.forEach((s, i) => starters.append(new Option(s.name, String(i))));
    starters.addEventListener('change', () => {
      const i = starters.value; starters.value = '';
      if (i === '' || !confirm('Hazır proje açılsın mı? Mevcut proje (otomatik kayıt) üzerine yazılır; saklamak için önce Save JSON.')) return;
      void this.onProjectLoaded?.(STARTERS[Number(i)].make());
    });
    const panic = button('Panic', () => { app.engine.panic(); this.refresh(); }, { class: 'panic', title: 'Tüm sesleri hemen kes' });
    this.saveState = el('span', { class: 'save-state' });
    app.onSaved = (ok) => { this.saveState.textContent = ok ? 'otomatik kaydedildi' : 'otomatik kayıt başarısız'; };

    root.append(logo, this.playBtn,
      el('div', { class: 'tgroup' }, ...this.modeBtns),
      el('div', { class: 'tgroup' }, el('label', {}, 'BPM', this.bpm), el('label', {}, 'Swing', this.swing, this.swingOut)),
      this.pos, this.meter, this.load, el('span', { class: 'grow' }),
      el('div', { class: 'tgroup' }, bits, exportBtn), el('div', { class: 'tgroup' }, save, loadBtn, file), starters, panic, this.saveState);
    this.refresh();
  }

  toggle(): void {
    const e = this.app.engine;
    if (e.isPlaying) e.stop(); else e.play();
    this.refresh();
  }

  setPosition(text: string): void { if (this.pos.textContent !== text) this.pos.textContent = text; }
  setLoad(load: number, voices: number[]): void { this.load.textContent = `DSP ≈${Math.round(load * 100)}% · ses ${voices.join('/')}`; }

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
    this.swing.value = String(p.swing);
    this.swingOut.textContent = `${p.swing}%`;
  }

  private saveJson(): void {
    const p = this.app.project;
    const blob = new Blob([JSON.stringify(p, null, 1)], { type: 'application/json' });
    download(blob, `${slug(p.name)}.anode-studio.json`);
  }

  private async loadJson(f: File): Promise<void> {
    try {
      const p = cleanProject(JSON.parse(await f.text()));
      await this.onProjectLoaded?.(p);
    } catch (e) { this.onError?.(`Proje yüklenemedi: ${e instanceof Error ? e.message : String(e)}`); }
  }

  private async export(btn: HTMLButtonElement, bits: 16 | 24): Promise<void> {
    const app = this.app, p = app.project;
    const values = p.synths.map((s) => s.values ?? app.engine.meta.defaults);
    btn.disabled = true;
    const label = btn.textContent;
    try {
      const wasm = await prefetchStudioWasm();
      const snapshot = JSON.parse(JSON.stringify(p)) as Project;
      const r = await renderProject(snapshot, wasm, values, app.userTables, bits, (stage, done) => { btn.textContent = `${stage} ${Math.round(done * 100)}%`; });
      download(r.blob, `${slug(p.name)}-${p.mode === 'song' ? 'song' : `P${p.current + 1}`}-${p.bpm}bpm-${bits}bit.wav`);
      this.saveState.textContent = `WAV: ${r.seconds.toFixed(1)} s ses, synth ${(r.synthMs / 1000).toFixed(1)} s + miks ${(r.mixMs / 1000).toFixed(1)} s, tepe ${(20 * Math.log10(Math.max(1e-9, r.peak))).toFixed(1)} dBFS`;
    } catch (e) {
      this.onError?.(`Export başarısız: ${e instanceof Error ? e.message : String(e)}`);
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
