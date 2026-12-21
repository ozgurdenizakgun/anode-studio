// Piano Roll of the selected Anode channel: C2-C6, 16 or 32 steps (the pattern's length).
//   click on empty grid: new note (drag to place it) · drag a note: move · drag its right edge:
//   length · right-click or double-click: delete · left keys: audition · lower lane: velocity.

import { L } from '../../anode/web/src/ui/i18n';
import { NOTE_MAX, NOTE_MIN, SYNTH_NAMES, type Note } from '../project';
import { App, button, el, type View } from './app';

const TOUCH = window.matchMedia('(pointer: coarse)').matches;
const KEYW = 46, ROWH = TOUCH ? 22 : 14, EDGE = TOUCH ? 14 : 6;
const BLACK = new Set([1, 3, 6, 8, 10]);
const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

type Drag = { mode: 'move' | 'resize'; note: Note; grab: number; startStep: number; startNote: number; moved: boolean } | null;

export class PianoRoll implements View {
  private readonly app: App;
  private readonly wrap: HTMLDivElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly vel: HTMLCanvasElement;
  private readonly info: HTMLElement;
  private readonly lenSel: HTMLSelectElement;
  private readonly eraseBtn: HTMLButtonElement;
  private erase = false;
  private erasing = false;
  private drag: Drag = null;
  private velDrag = false;
  private playhead = -1;
  private heldKey = -1;
  private lastPreview = -1;
  private focused = '';

  constructor(app: App, root: HTMLElement) {
    this.app = app;
    this.info = el('span');
    this.eraseBtn = button(L('Silgi', 'Erase'), () => { this.erase = !this.erase; this.eraseBtn.setAttribute('aria-pressed', String(this.erase)); }, { class: 'erase', 'aria-pressed': 'false', title: L('Açıkken: dokunulan veya üzerinden geçilen nota silinir', 'While on: notes you touch or drag over are deleted') });
    this.lenSel = el('select', { 'aria-label': L('Yeni nota uzunluğu', 'Length of new notes') });
    [['1/16', 1], ['1/8', 2], ['1/4', 4], ['1/2', 8], ['1 bar', 16]].forEach(([n, v]) => this.lenSel.append(new Option(`${L('Yeni nota', 'New note')}: ${n}`, String(v))));
    this.lenSel.value = '2';
    const tools = el('div', { class: 'roll-tools' }, this.info, this.lenSel,
      button(L('Oktav −', 'Octave −'), () => this.transpose(-12)), button(L('Oktav +', 'Octave +'), () => this.transpose(12)),
      button(L('Kanalı temizle', 'Clear channel'), () => { this.notes().length = 0; app.changed(); }),
      ...(TOUCH ? [button('▲', () => this.scroll(-1), { 'aria-label': L('Yukarı kaydır', 'Scroll up') }), button('▼', () => this.scroll(1), { 'aria-label': L('Aşağı kaydır', 'Scroll down') })] : []),
      this.eraseBtn,
      el('span', { class: 'roll-help', text: L('Tıkla: nota · sürükle: taşı · sağ kenar: uzunluk · sağ tık / çift tık: sil · soldaki tuşlar: dinle', 'Click: note · drag: move · right edge: length · right-click / double-click: delete · keys on the left: listen') }));
    this.wrap = el('div', { class: 'roll-wrap' });
    this.canvas = el('canvas', { 'aria-label': 'Piano roll' });
    this.wrap.append(this.canvas);
    this.vel = el('canvas', { class: 'vel', 'aria-label': 'Velocity' });
    root.append(tools, this.wrap, this.vel);

    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    this.vel.addEventListener('contextmenu', (e) => e.preventDefault());
    this.canvas.addEventListener('pointerdown', (e) => this.down(e));
    this.canvas.addEventListener('pointermove', (e) => this.move(e));
    this.canvas.addEventListener('pointerup', (e) => this.up(e));
    this.canvas.addEventListener('pointercancel', (e) => this.up(e));
    this.canvas.addEventListener('dblclick', (e) => {
      const hit = this.hit(e);
      if (hit) { this.remove(hit.note); }
    });
    this.vel.addEventListener('pointerdown', (e) => { this.vel.setPointerCapture(e.pointerId); this.velDrag = true; this.velAt(e); });
    this.vel.addEventListener('pointermove', (e) => { if (this.velDrag) this.velAt(e); });
    this.vel.addEventListener('pointerup', () => { if (this.velDrag) { this.velDrag = false; app.changed(); } });
    new ResizeObserver(() => this.draw()).observe(this.wrap);
    this.refresh();
  }

  private pattern() { return this.app.project.patterns[this.app.project.current]; }
  private notes(): Note[] { return this.pattern().notes[this.app.selected]; }
  private steps(): number { return this.pattern().length; }
  private colW(): number { return (this.canvas.clientWidth - KEYW) / this.steps(); }

  private at(e: PointerEvent | MouseEvent): { x: number; y: number; step: number; note: number; fx: number } {
    const r = this.canvas.getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    const fx = (x - KEYW) / this.colW();
    return { x, y, fx, step: Math.max(0, Math.min(this.steps() - 1, Math.floor(fx))), note: Math.max(NOTE_MIN, Math.min(NOTE_MAX, NOTE_MAX - Math.floor(y / ROWH))) };
  }

  private hit(e: PointerEvent | MouseEvent): { note: Note; edge: boolean } | null {
    const p = this.at(e);
    if (p.x < KEYW) return null;
    const list = this.notes();
    for (let i = list.length - 1; i >= 0; i--) {
      const n = list[i];
      if (n.note === p.note && p.fx >= n.step && p.fx < n.step + n.len) {
        const right = KEYW + (n.step + n.len) * this.colW();
        return { note: n, edge: right - p.x <= EDGE };
      }
    }
    return null;
  }

  private audition(note: number): void {
    const e = this.app.engine, ch = this.app.selected;
    e.noteOn(ch, note, 0.8);
    window.setTimeout(() => e.noteOff(ch, note), 180);
  }

  private down(e: PointerEvent): void {
    const p = this.at(e);
    if (p.x < KEYW) { // keyboard
      this.heldKey = p.note;
      this.app.engine.noteOn(this.app.selected, p.note, 0.8);
      this.canvas.setPointerCapture(e.pointerId);
      this.draw();
      return;
    }
    const hit = this.hit(e);
    if (e.button === 2) { if (hit) this.remove(hit.note); return; }
    this.canvas.setPointerCapture(e.pointerId);
    if (this.erase) { this.erasing = true; if (hit) this.remove(hit.note); return; }
    if (hit) {
      this.drag = { mode: hit.edge ? 'resize' : 'move', note: hit.note, grab: p.step - hit.note.step, startStep: hit.note.step, startNote: hit.note.note, moved: false };
    } else {
      const len = Math.min(Number(this.lenSel.value), this.steps() - p.step);
      const n: Note = { step: p.step, len, note: p.note, vel: 0.75 };
      this.notes().push(n);
      this.drag = { mode: 'move', note: n, grab: 0, startStep: n.step, startNote: n.note, moved: true };
      this.audition(p.note);
      this.lastPreview = p.note;
    }
    this.draw();
  }

  private move(e: PointerEvent): void {
    const p = this.at(e);
    if (this.heldKey >= 0) {
      if (p.note !== this.heldKey && p.x < KEYW) { this.app.engine.noteOff(this.app.selected, this.heldKey); this.heldKey = p.note; this.app.engine.noteOn(this.app.selected, p.note, 0.8); this.draw(); }
      return;
    }
    if (this.erasing) { const hit = this.hit(e); if (hit) this.remove(hit.note); return; }
    const d = this.drag;
    if (d === null) {
      const hit = this.hit(e);
      this.canvas.style.cursor = hit ? (hit.edge ? 'ew-resize' : 'move') : p.x < KEYW ? 'pointer' : 'crosshair';
      return;
    }
    if (d.mode === 'move') {
      const step = Math.max(0, Math.min(this.steps() - d.note.len, p.step - d.grab));
      if (step !== d.note.step || p.note !== d.note.note) {
        d.note.step = Math.max(0, step); d.note.note = p.note; d.moved = true;
        if (p.note !== this.lastPreview) { this.audition(p.note); this.lastPreview = p.note; }
        this.draw();
      }
    } else {
      const len = Math.max(1, Math.min(this.steps() - d.note.step, Math.round(p.fx - d.note.step)));
      if (len !== d.note.len) { d.note.len = len; d.moved = true; this.draw(); }
    }
  }

  private up(e: PointerEvent): void {
    if (this.canvas.hasPointerCapture(e.pointerId)) this.canvas.releasePointerCapture(e.pointerId);
    if (this.heldKey >= 0) { this.app.engine.noteOff(this.app.selected, this.heldKey); this.heldKey = -1; this.draw(); return; }
    this.erasing = false;
    const d = this.drag;
    this.drag = null;
    if (d) {
      this.lenSel.value = String([1, 2, 4, 8, 16].includes(d.note.len) ? d.note.len : Number(this.lenSel.value));
      this.app.lastNote[this.app.selected] = d.note.note;
      // a note dropped exactly on another one of the same pitch replaces it
      const list = this.notes();
      for (let i = list.length - 1; i >= 0; i--) if (list[i] !== d.note && list[i].note === d.note.note && list[i].step === d.note.step) list.splice(i, 1);
      this.app.changed();
    }
    this.lastPreview = -1;
  }

  private remove(n: Note): void {
    const list = this.notes(), i = list.indexOf(n);
    if (i >= 0) { list.splice(i, 1); this.app.changed(); }
  }

  private scroll(dir: number): void { this.wrap.scrollBy({ top: dir * 8 * ROWH, behavior: 'smooth' }); }

  private transpose(semi: number): void {
    const list = this.notes();
    if (list.some((n) => n.note + semi < NOTE_MIN || n.note + semi > NOTE_MAX)) return;
    list.forEach((n) => { n.note += semi; });
    this.app.changed();
  }

  private velAt(e: PointerEvent): void {
    const r = this.vel.getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    const step = Math.floor((x - KEYW) / ((r.width - KEYW) / this.steps()));
    const v = Math.max(0.05, Math.min(1, 1 - y / r.height));
    let any = false;
    for (const n of this.notes()) if (n.step === step) { n.vel = v; any = true; }
    if (any) this.draw();
  }

  setPlayhead(step: number): void {
    if (step !== this.playhead) { this.playhead = step; this.draw(); }
  }

  /** Scrolls so the channel's notes (or its root note) are in view. */
  private focusNotes(): void {
    const list = this.notes(), root = [36, 60, 72][this.app.selected];
    const mid = list.length > 0 ? (Math.min(...list.map((n) => n.note)) + Math.max(...list.map((n) => n.note))) / 2 : root + 6;
    this.wrap.scrollTop = Math.max(0, (NOTE_MAX - mid) * ROWH - this.wrap.clientHeight / 2);
  }

  refresh(): void {
    const key = `${this.app.selected}|${this.app.project.current}|${this.app.project.name}`;
    this.info.textContent = `${SYNTH_NAMES[this.app.selected]} · ${this.pattern().name} · ${this.steps()} ${L('adım', 'steps')}`;
    this.draw(); // sizes the canvas, so that there is something to scroll
    if (key !== this.focused && this.wrap.clientHeight > 0) { this.focused = key; this.focusNotes(); }
  }

  private draw(): void {
    const dpr = window.devicePixelRatio || 1;
    const W = this.wrap.clientWidth, H = (NOTE_MAX - NOTE_MIN + 1) * ROWH;
    if (W <= 0) return;
    const c = this.canvas;
    if (c.width !== Math.round(W * dpr) || c.height !== Math.round(H * dpr)) {
      c.width = Math.round(W * dpr); c.height = Math.round(H * dpr);
      c.style.width = `${W}px`; c.style.height = `${H}px`;
    }
    const g = c.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const steps = this.steps(), cw = (W - KEYW) / steps;
    g.fillStyle = '#0E1014'; g.fillRect(0, 0, W, H);
    for (let k = NOTE_MAX; k >= NOTE_MIN; k--) {
      const y = (NOTE_MAX - k) * ROWH, black = BLACK.has(k % 12);
      g.fillStyle = black ? '#12151A' : '#171B21';
      g.fillRect(KEYW, y, W - KEYW, ROWH);
      g.fillStyle = k === this.heldKey ? '#FF7A2F' : black ? '#1F242C' : '#D9DCE1';
      g.fillRect(0, y, black ? KEYW * 0.62 : KEYW - 1, ROWH - 1);
      if (k % 12 === 0) { g.fillStyle = '#6B7280'; g.font = '10px system-ui'; g.fillText(`${NAMES[0]}${k / 12 - 1}`, KEYW * 0.66, y + ROWH - 3); g.fillStyle = '#2A303A'; g.fillRect(KEYW, y + ROWH - 1, W - KEYW, 1); }
    }
    for (let s = 0; s <= steps; s++) {
      g.fillStyle = s % 16 === 0 ? '#4B5563' : s % 4 === 0 ? '#2F3640' : '#1E232B';
      g.fillRect(KEYW + s * cw, 0, 1, H);
    }
    // ghost notes of the other two channels
    for (let ch = 0; ch < 3; ch++) {
      if (ch === this.app.selected) continue;
      g.fillStyle = 'rgba(156,163,175,0.12)';
      for (const n of this.pattern().notes[ch]) g.fillRect(KEYW + n.step * cw + 1, (NOTE_MAX - n.note) * ROWH + 1, n.len * cw - 2, ROWH - 2);
    }
    for (const n of this.notes()) {
      const x = KEYW + n.step * cw, y = (NOTE_MAX - n.note) * ROWH, w = n.len * cw;
      g.fillStyle = `rgba(56,189,248,${0.45 + 0.55 * n.vel})`;
      g.fillRect(x + 1, y + 1, w - 2, ROWH - 2);
      g.fillStyle = '#0B3B52'; g.fillRect(x + w - 4, y + 2, 2, ROWH - 4);
      if (w > 26) { g.fillStyle = '#06222F'; g.font = '9px system-ui'; g.fillText(`${NAMES[n.note % 12]}${Math.floor(n.note / 12) - 1}`, x + 4, y + ROWH - 4); }
    }
    if (this.playhead >= 0) { g.fillStyle = 'rgba(255,122,47,0.18)'; g.fillRect(KEYW + this.playhead * cw, 0, cw, H); g.fillStyle = '#FF7A2F'; g.fillRect(KEYW + this.playhead * cw, 0, 2, H); }

    // velocity lane
    const v = this.vel, vw = v.clientWidth, vh = v.clientHeight;
    if (v.width !== Math.round(vw * dpr) || v.height !== Math.round(vh * dpr)) { v.width = Math.round(vw * dpr); v.height = Math.round(vh * dpr); }
    const q = v.getContext('2d')!;
    q.setTransform(dpr, 0, 0, dpr, 0, 0);
    q.fillStyle = '#0E1014'; q.fillRect(0, 0, vw, vh);
    q.fillStyle = '#6B7280'; q.font = '10px system-ui'; q.fillText('Velocity', 4, 12);
    const vcw = (vw - KEYW) / steps;
    for (let s = 0; s <= steps; s += 4) { q.fillStyle = '#1E232B'; q.fillRect(KEYW + s * vcw, 0, 1, vh); }
    for (const n of this.notes()) {
      const h = n.vel * (vh - 4);
      q.fillStyle = '#38BDF8';
      q.fillRect(KEYW + n.step * vcw + vcw * 0.3, vh - h, Math.max(2, vcw * 0.4), h);
    }
  }
}
