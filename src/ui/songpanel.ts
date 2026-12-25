// Pattern / Song: the patterns (rename, select, copy to the next empty one, clear), the chain that
// Song mode plays (and exports) from left to right, e.g. Intro -> Verse -> Drop, and the filter
// automation drawn over that chain.

import { L } from '../../anode/web/src/ui/i18n';
import { AUTO_MAX, AUTO_MIN, MAX_PATTERNS, MAX_SONG_SLOTS, SONG_SLOTS, SYNTH_NAMES, emptyPattern, resizeSong } from '../project';
import { App, button, el, type View } from './app';

export class SongPanel implements View {
  private readonly app: App;
  private readonly grid: HTMLElement;
  private readonly chain: HTMLElement;
  private readonly chainTitle: HTMLElement;
  private readonly shorter: HTMLButtonElement;
  private readonly longer: HTMLButtonElement;
  private readonly lane: HTMLCanvasElement;
  private readonly laneTabs: HTMLButtonElement[];
  private readonly laneInfo: HTMLElement;
  private laneCh = 0;
  private drag: { i: number } | null = null;
  private playSlot = -1;

  constructor(app: App, root: HTMLElement) {
    this.app = app;
    this.grid = el('div', { class: 'song-grid' });
    this.chain = el('div', { class: 'chain' });
    this.chainTitle = el('h2');
    this.shorter = button('−16', () => { resizeSong(app.project, app.project.song.length - 16); app.changed(); }, { title: L('Sondaki 16 boş yuvayı kaldır', 'Remove the last 16 empty slots') });
    this.longer = button(L('+16 yuva', '+16 slots'), () => { resizeSong(app.project, app.project.song.length + 16); app.changed(); });
    this.lane = el('canvas', { class: 'auto-lane', 'aria-label': L('Filtre otomasyonu', 'Filter automation') });
    this.laneInfo = el('span', { class: 'db' });
    this.laneTabs = SYNTH_NAMES.map((n, i) => button(n, () => { this.laneCh = i; this.refresh(); }, { class: 'lane-tab' }));
    this.lane.addEventListener('pointerdown', (e) => { this.lane.setPointerCapture(e.pointerId); this.drag = { i: this.handleAt(e) }; this.paint(e); e.preventDefault(); });
    this.lane.addEventListener('pointermove', (e) => { if (this.drag) this.paint(e); });
    for (const t of ['pointerup', 'pointercancel'] as const) this.lane.addEventListener(t, () => { this.drag = null; });
    new ResizeObserver(() => this.drawLane()).observe(this.lane);
    root.append(el('h2', { text: L('Patternler', 'Patterns') }), this.grid,
      this.chainTitle, this.chain,
      el('div', { class: 'row', style: 'margin-top:8px' },
        this.longer, this.shorter,
        button(L('Zinciri temizle', 'Clear the chain'), () => { app.project.song.fill(null); app.changed(); }),
        button(L('Dolu patternlerden zincir yap', 'Chain the used patterns'), () => {
          const used = app.project.patterns.map((p, i) => ({ p, i })).filter(({ p }) => p.drums.some((r) => r.some((v) => v > 0)) || p.notes.some((n) => n.length > 0)).map(({ i }) => i);
          app.project.song = Array.from({ length: app.project.song.length }, (_, k) => (k < used.length ? used[k] : null));
          app.changed();
        })),
      el('p', { class: 'song-help', text: L('Song modunda (üst çubukta "Song") zincir soldan sağa çalınır ve döner; boş yuvalar atlanır. Dışa aktarma seçili moda göre tek pattern veya tüm zinciri yazar.', 'In Song mode ("Song" in the top bar) the chain plays from left to right and loops; empty slots are skipped. Exports write the open pattern or the whole chain, depending on the mode.') }));
    const autoRow = el('div', { class: 'row auto-head' }, el('h2', { text: L('Filtre otomasyonu (Song modu)', 'Filter automation (Song mode)') }), ...this.laneTabs,
      button(L('Sıfırla', 'Reset'), () => { app.project.cutoff[this.laneCh].fill(0); app.changed(); }), this.laneInfo);
    root.append(autoRow, this.lane, el('p', { class: 'song-help', text: L('Seçili kanalın filtresi şarkı boyunca bu çizgiyi izler. Ortadaki çizgi Synth sekmesindeki Cutoff ayarıdır: yukarısı daha açık, aşağısı daha kapalı ses. Sürükleyerek çiz; her yuvanın başı ve sonu ayrı ayrı ayarlanır.', 'The filter of the selected channel follows this line through the song. The middle line is the Cutoff setting of the Synth tab: above it the sound is brighter, below it darker. Drag to draw; each slot has its own start and end point.') }));
    this.refresh();
  }

  /** Index into cutoff[ch] of the slot edge next to the pointer. */
  private handleAt(e: PointerEvent): number {
    const r = this.lane.getBoundingClientRect(), n = this.app.project.song.length;
    const x = Math.max(0, Math.min(n - 1e-6, ((e.clientX - r.left) / r.width) * n));
    return 2 * Math.floor(x) + (x % 1 >= 0.5 ? 1 : 0);
  }

  private paint(e: PointerEvent): void {
    const r = this.lane.getBoundingClientRect(), a = this.app.project.cutoff[this.laneCh], i = this.handleAt(e), from = this.drag!.i;
    let v = AUTO_MAX - Math.max(0, Math.min(1, (e.clientY - r.top) / r.height)) * (AUTO_MAX - AUTO_MIN);
    v = Math.abs(v) < 0.2 ? 0 : Math.round(v * 10) / 10; // snaps to the knob's own value
    const v0 = a[from], step = Math.sign(i - from);
    if (step !== 0) for (let k = from + step; k !== i; k += step) a[k] = Math.round((v0 + ((v - v0) * (k - from)) / (i - from)) * 10) / 10;
    a[i] = v;
    this.drag = { i };
    this.laneInfo.textContent = `${L('Yuva', 'Slot')} ${Math.floor(i / 2) + 1}: ${v > 0 ? '+' : ''}${v.toFixed(1)} ${L('oktav', 'octaves')}`;
    this.drawLane();
    this.app.changed(false);
  }

  private drawLane(): void {
    const c = this.lane, p = this.app.project, n = p.song.length, a = p.cutoff[this.laneCh];
    const dpr = window.devicePixelRatio || 1, w = c.clientWidth, h = c.clientHeight;
    if (w === 0) return;
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); }
    const g = c.getContext('2d')!, Y = (v: number) => ((AUTO_MAX - v) / (AUTO_MAX - AUTO_MIN)) * h, X = (s: number) => (s / n) * w;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = '#0E1014'; g.fillRect(0, 0, w, h);
    for (let s = 0; s < n; s++) {
      if (s === this.playSlot) { g.fillStyle = 'rgba(56,189,248,0.18)'; g.fillRect(X(s), 0, w / n, h); }
      else if (p.song[s] === null) { g.fillStyle = 'rgba(0,0,0,0.45)'; g.fillRect(X(s), 0, w / n, h); }
      g.fillStyle = s % 4 === 0 ? '#2F3640' : '#1C2128'; g.fillRect(X(s), 0, 1, h);
    }
    g.fillStyle = '#4B5563'; g.fillRect(0, Y(0), w, 1);
    g.strokeStyle = '#38BDF8'; g.lineWidth = 2; g.beginPath();
    for (let s = 0; s < n; s++) { const y0 = Y(a[2 * s]), y1 = Y(a[2 * s + 1]); if (s === 0) g.moveTo(0, y0); else g.lineTo(X(s), y0); g.lineTo(X(s + 1), y1); }
    g.stroke();
  }

  setPlaySlot(slot: number): void {
    if (slot === this.playSlot) return;
    this.playSlot = slot;
    Array.from(this.chain.children).forEach((c, i) => c.classList.toggle('now', i === slot));
    this.drawLane();
  }

  refresh(): void {
    const app = this.app, p = app.project;
    this.grid.replaceChildren(...p.patterns.map((pat, i) => {
      const name = el('input', { type: 'text', value: pat.name, 'aria-label': L(`P${i + 1} adı`, `Name of P${i + 1}`), maxlength: '24' });
      name.addEventListener('change', () => { pat.name = name.value.trim() || `P${i + 1}`; app.changed(); });
      const notes = pat.notes.reduce((a, n) => a + n.length, 0), hits = pat.drums.reduce((a, r) => a + r.slice(0, pat.length).filter((v) => v > 0).length, 0);
      return el('div', { class: `pcard${i === p.current ? ' current' : ''}` },
        el('strong', { text: `P${i + 1}` }), name,
        el('span', { class: 'db', text: `${pat.length / 16} bar · ${hits} ${L('vuruş', 'hits')} · ${notes} ${L('nota', 'notes')}` }),
        el('div', { class: 'row' },
          button(L('Aç', 'Open'), () => { p.current = i; app.changed(); }),
          button(L('Kopyala →', 'Copy →'), () => {
            let target = p.patterns.findIndex((q, j) => j !== i && q.drums.every((r) => r.every((v) => v === 0)) && q.notes.every((n) => n.length === 0));
            if (target < 0) { if (p.patterns.length >= MAX_PATTERNS) return; target = p.patterns.length; }
            p.patterns[target] = { ...JSON.parse(JSON.stringify(pat)), name: `${pat.name} ${L('kopya', 'copy')}`.slice(0, 24) };
            p.current = target;
            app.changed();
          }, { title: L('İlk boş patterne kopyala', 'Copy to the first empty pattern') }),
          button(L('Sil', 'Clear'), () => { p.patterns[i] = emptyPattern(`P${i + 1}`, pat.length); app.changed(); })));
    }));
    const n = p.song.length;
    this.chainTitle.textContent = L(`Song zinciri (${n} yuva)`, `Song chain (${n} slots)`);
    this.longer.disabled = n >= MAX_SONG_SLOTS;
    this.shorter.disabled = n <= SONG_SLOTS || p.song.slice(-16).some((v) => v !== null);
    this.laneTabs.forEach((b, i) => b.setAttribute('aria-pressed', String(i === this.laneCh)));
    this.drawLane();
    this.chain.replaceChildren(...p.song.map((v, slot) => {
      const sel = el('select', { 'aria-label': `${L('Yuva', 'Slot')} ${slot + 1}` });
      sel.append(new Option('—', ''));
      for (let i = 0; i < p.patterns.length; i++) sel.append(new Option(`P${i + 1} ${p.patterns[i].name !== `P${i + 1}` ? p.patterns[i].name : ''}`.trim(), String(i)));
      sel.value = v === null ? '' : String(v);
      sel.addEventListener('change', () => { p.song[slot] = sel.value === '' ? null : Number(sel.value); app.changed(); });
      return el('label', { class: `slot${slot === this.playSlot ? ' now' : ''}` }, el('span', { text: String(slot + 1) }), sel);
    }));
  }
}
