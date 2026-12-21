// Shared state of the Studio page: the engine, the project, the selected Anode channel and a
// change hub. Every edit goes through app.changed(), which re-evaluates the timeline (playback
// continues), updates the mixer, autosaves and redraws the views.

import { L } from '../../anode/web/src/ui/i18n';
import type { StudioEngine } from '../audio/engine';
import { History } from '../history';
import { NOTE_MAX, NOTE_MIN, ROOT_NOTE, type Project } from '../project';
import { saveProject } from '../storage';

export interface View { refresh(): void; }

export class App {
  readonly engine: StudioEngine;
  project: Project;
  readonly history: History;
  /** Selected Anode channel (0 Bass, 1 Chords, 2 Lead): Piano Roll, Synth panel, keyboard. */
  selected = 0;
  /** Last pitch used per Anode channel (a click in the rack step grid plays it). */
  readonly lastNote = [...ROOT_NOTE];
  /** Built user wavetables per channel / oscillator, kept for the export Worker. */
  readonly userTables: (Float32Array | null)[][] = [[null, null], [null, null], [null, null]];
  private readonly views: View[] = [];
  private readonly listeners: (() => void)[] = [];
  private saveTimer: number | null = null;
  /** Notes held by hand (keyboard, MIDI, on-screen piano): note -> the channel it started on. */
  private readonly held = new Map<number, number>();
  onSaved: ((ok: boolean) => void) | null = null;
  /** Every note played by hand (recorder, piano lights). */
  onPlayed: ((ch: number, note: number, on: boolean, velocity: number) => void) | null = null;

  constructor(engine: StudioEngine, project: Project) {
    this.engine = engine;
    this.project = project;
    this.history = new History(project);
  }

  addView(v: View): void { this.views.push(v); }
  onChange(fn: () => void): void { this.listeners.push(fn); }

  /** After any edit of `project`. Edits in a row with the same `tag` are one undo step. */
  changed(redraw = true, tag = ''): void {
    this.history.record(this.project, tag);
    this.engine.setProject(this.project);
    if (redraw) this.views.forEach((v) => v.refresh());
    this.listeners.forEach((f) => f());
    this.scheduleSave();
  }

  select(ch: number): void {
    if (ch !== this.selected) { this.releaseAll(); this.engine.controller(this.selected, 64, 0); this.engine.pitchBend(this.selected, 0); }
    this.selected = ch;
    this.views.forEach((v) => v.refresh());
    this.listeners.forEach((f) => f());
  }

  refreshAll(): void { this.views.forEach((v) => v.refresh()); }

  /** Plays the selected channel by hand. */
  play(note: number, on: boolean, velocity = 0.8): void {
    if (on) {
      if (this.held.has(note)) this.play(note, false);
      this.held.set(note, this.selected);
      this.engine.noteOn(this.selected, note, velocity);
      this.lastNote[this.selected] = Math.max(NOTE_MIN, Math.min(NOTE_MAX, note));
      this.onPlayed?.(this.selected, note, true, velocity);
    } else {
      const ch = this.held.get(note);
      if (ch === undefined) return;
      this.held.delete(note);
      this.engine.noteOff(ch, note);
      this.onPlayed?.(ch, note, false, 0);
    }
  }

  releaseAll(): void { for (const note of [...this.held.keys()]) this.play(note, false); }

  private scheduleSave(): void {
    if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => void this.saveNow(), 400);
  }

  /** Autosaves at once (the page is about to go away). */
  async saveNow(): Promise<void> {
    if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
    this.saveTimer = null;
    const ok = await saveProject(this.project);
    this.onSaved?.(ok);
  }
}

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<Record<string, string>> = {}, ...children: (Node | string)[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined) continue;
    if (k === 'class') e.className = v; else if (k === 'text') e.textContent = v; else e.setAttribute(k, v);
  }
  e.append(...children);
  return e;
}

export function button(label: string, onClick: (e: MouseEvent) => void, props: Partial<Record<string, string>> = {}): HTMLButtonElement {
  const b = el('button', { type: 'button', ...props }, label);
  b.addEventListener('click', onClick);
  return b;
}

/** Small drag knob for the rack / mixer (vertical drag, wheel, double-click resets). */
export function mini(label: string, min: number, max: number, def: number, get: () => number, set: (v: number) => void, fmt: (v: number) => string, stepSize = 0): { el: HTMLElement; refresh(): void } {
  const S = 22, R = 8;
  const root = el('div', { class: 'mini', title: `${label} (${L('çift tık: sıfırla', 'double-click: reset')})`, tabindex: '0', role: 'slider', 'aria-label': label });
  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('width', String(S)); svg.setAttribute('height', String(S));
  const track = document.createElementNS(svgNS, 'circle');
  track.setAttribute('cx', String(S / 2)); track.setAttribute('cy', String(S / 2)); track.setAttribute('r', String(R));
  track.setAttribute('fill', '#0E1014'); track.setAttribute('stroke', '#2F3640'); track.setAttribute('stroke-width', '2');
  const line = document.createElementNS(svgNS, 'line');
  line.setAttribute('x1', String(S / 2)); line.setAttribute('y1', String(S / 2));
  line.setAttribute('stroke', '#FF7A2F'); line.setAttribute('stroke-width', '2'); line.setAttribute('stroke-linecap', 'round');
  svg.append(track, line);
  const cap = el('span', { text: label });
  const val = el('span', { class: 'mv' });
  root.append(svg, val, cap);
  const draw = () => {
    const v = get(), n = (v - min) / (max - min), a = (0.75 + 1.5 * n) * Math.PI;
    line.setAttribute('x2', (S / 2 + (R - 1) * Math.cos(a)).toFixed(2));
    line.setAttribute('y2', (S / 2 + (R - 1) * Math.sin(a)).toFixed(2));
    val.textContent = fmt(v);
    root.setAttribute('aria-valuetext', fmt(v));
  };
  const commit = (v: number) => {
    v = Math.min(max, Math.max(min, v));
    if (stepSize > 0) v = Math.round(v / stepSize) * stepSize;
    if (v !== get()) { set(v); }
    draw();
  };
  let y0 = 0, v0 = 0;
  root.addEventListener('pointerdown', (e) => { root.setPointerCapture(e.pointerId); y0 = e.clientY; v0 = get(); e.preventDefault(); });
  root.addEventListener('pointermove', (e) => { if (root.hasPointerCapture(e.pointerId)) commit(v0 + ((y0 - e.clientY) / (e.shiftKey ? 600 : 120)) * (max - min)); });
  root.addEventListener('pointerup', (e) => { if (root.hasPointerCapture(e.pointerId)) root.releasePointerCapture(e.pointerId); });
  root.addEventListener('dblclick', () => commit(def));
  root.addEventListener('wheel', (e) => { e.preventDefault(); commit(get() - Math.sign(e.deltaY) * (stepSize || (max - min) / 50)); }, { passive: false });
  root.addEventListener('keydown', (e) => {
    const st = stepSize || (max - min) / 50;
    if (e.key === 'ArrowUp' || e.key === 'ArrowRight') { commit(get() + st); e.preventDefault(); e.stopPropagation(); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') { commit(get() - st); e.preventDefault(); e.stopPropagation(); }
  });
  draw();
  return { el: root, refresh: draw };
}

export const pct = (v: number) => `${Math.round(v * 100)}`;
export const panText = (v: number) => (Math.abs(v) < 0.02 ? 'C' : `${Math.round(Math.abs(v) * 100)}${v < 0 ? 'L' : 'R'}`);
export const dbText = (g: number) => (g <= 0.0005 ? '-∞' : `${(40 * Math.log10(g)).toFixed(1)}`); // squared fader law
