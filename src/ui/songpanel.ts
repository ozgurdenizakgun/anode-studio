// Pattern / Song: 8 patterns (rename, select, copy to the next empty one, clear) and the 16-slot
// chain that Song mode plays (and exports) from left to right, e.g. Intro -> Verse -> Drop.

import { L } from '../../anode/web/src/ui/i18n';
import { NUM_PATTERNS, SONG_SLOTS, emptyPattern } from '../project';
import { App, button, el, type View } from './app';

export class SongPanel implements View {
  private readonly app: App;
  private readonly grid: HTMLElement;
  private readonly chain: HTMLElement;
  private playSlot = -1;

  constructor(app: App, root: HTMLElement) {
    this.app = app;
    this.grid = el('div', { class: 'song-grid' });
    this.chain = el('div', { class: 'chain' });
    root.append(el('h2', { text: L('Patternler', 'Patterns') }), this.grid,
      el('h2', { text: L('Song zinciri (16 yuva)', 'Song chain (16 slots)') }), this.chain,
      el('div', { class: 'row', style: 'margin-top:8px' },
        button(L('Zinciri temizle', 'Clear the chain'), () => { app.project.song.fill(null); app.changed(); }),
        button(L('Dolu patternlerden zincir yap', 'Chain the used patterns'), () => {
          const used = app.project.patterns.map((p, i) => ({ p, i })).filter(({ p }) => p.drums.some((r) => r.some((v) => v > 0)) || p.notes.some((n) => n.length > 0)).map(({ i }) => i);
          app.project.song = Array.from({ length: SONG_SLOTS }, (_, k) => (k < used.length ? used[k] : null));
          app.changed();
        })),
      el('p', { class: 'song-help', text: L('Song modunda (üst çubukta "Song") zincir soldan sağa çalınır ve döner; boş yuvalar atlanır. Dışa aktarma seçili moda göre tek pattern veya tüm zinciri yazar.', 'In Song mode ("Song" in the top bar) the chain plays from left to right and loops; empty slots are skipped. Exports write the open pattern or the whole chain, depending on the mode.') }));
    this.refresh();
  }

  setPlaySlot(slot: number): void {
    if (slot === this.playSlot) return;
    this.playSlot = slot;
    Array.from(this.chain.children).forEach((c, i) => c.classList.toggle('now', i === slot));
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
            const target = p.patterns.findIndex((q, j) => j !== i && q.drums.every((r) => r.every((v) => v === 0)) && q.notes.every((n) => n.length === 0));
            if (target < 0) return;
            p.patterns[target] = { ...JSON.parse(JSON.stringify(pat)), name: `${pat.name} ${L('kopya', 'copy')}`.slice(0, 24) };
            p.current = target;
            app.changed();
          }, { title: L('İlk boş patterne kopyala', 'Copy to the first empty pattern') }),
          button(L('Sil', 'Clear'), () => { p.patterns[i] = emptyPattern(`P${i + 1}`, pat.length); app.changed(); })));
    }));
    this.chain.replaceChildren(...p.song.map((v, slot) => {
      const sel = el('select', { 'aria-label': `${L('Yuva', 'Slot')} ${slot + 1}` });
      sel.append(new Option('—', ''));
      for (let i = 0; i < NUM_PATTERNS; i++) sel.append(new Option(`P${i + 1} ${p.patterns[i].name !== `P${i + 1}` ? p.patterns[i].name : ''}`.trim(), String(i)));
      sel.value = v === null ? '' : String(v);
      sel.addEventListener('change', () => { p.song[slot] = sel.value === '' ? null : Number(sel.value); app.changed(); });
      return el('label', { class: `slot${slot === this.playSlot ? ' now' : ''}` }, el('span', { text: String(slot + 1) }), sel);
    }));
  }
}
