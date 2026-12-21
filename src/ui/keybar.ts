// The playing bar under the panels: an on-screen piano (mouse / touch) for the selected Anode
// channel, octave buttons and the Web MIDI connection (notes, velocity, pitch bend, mod wheel,
// sustain, aftertouch).

import { L } from '../../anode/web/src/ui/i18n';
import { Piano, connectMidi, midiSupported } from '../../anode/web/src/ui/play';
import { ROOT_NOTE, SYNTH_NAMES } from '../project';
import { App, button, el, type View } from './app';

export class KeyBar implements View {
  octave = 0;
  private piano: Piano | null = null;
  private readonly slot = el('div', { class: 'keybar-piano' });
  private readonly label = el('span', { class: 'keybar-label' });
  private shown = '';

  constructor(private readonly app: App, root: HTMLElement) {
    const midi = el('span', { class: 'muted midi-status' });
    const tools = el('div', { class: 'keybar-tools' }, this.label,
      button(L('Oktav −', 'Octave −'), () => this.shift(-1)), button(L('Oktav +', 'Octave +'), () => this.shift(1)));
    if (midiSupported()) {
      const connect = button(L('MIDI klavye bağla', 'Connect MIDI keyboard'), async () => {
        try {
          const e = app.engine;
          await connectMidi({
            controller: (cc, v) => e.controller(app.selected, cc, v), pitchBend: (v) => e.pitchBend(app.selected, v), pressure: (v) => e.pressure(app.selected, v),
          }, (note, on, v) => app.play(note, on, v), (names) => {
            midi.textContent = names.length > 0 ? `MIDI: ${names.join(', ')}` : L('MIDI izni var, cihaz bulunamadı', 'MIDI access granted, no device found');
          });
          connect.remove();
        } catch (err) { midi.textContent = `${L('MIDI izni alınamadı', 'No MIDI permission')} (${err instanceof Error ? err.message : String(err)})`; }
      });
      tools.append(connect);
    } else midi.textContent = L('Bu tarayıcıda Web MIDI yok.', 'This browser has no Web MIDI.');
    tools.append(midi);
    root.append(tools, this.slot);
    this.refresh();
  }

  get base(): number { return ROOT_NOTE[this.app.selected] + 12 * this.octave; }

  shift(d: number): void {
    this.app.releaseAll();
    this.octave = Math.max(-2, Math.min(2, this.octave + d));
    this.refresh();
  }

  light(note: number, on: boolean): void { this.piano?.light(note, on); }

  refresh(): void {
    const key = `${this.app.selected}|${this.octave}`;
    if (key === this.shown) return;
    this.shown = key;
    this.label.textContent = `${SYNTH_NAMES[this.app.selected]} · C${this.base / 12 - 1}`;
    this.piano?.releaseAll();
    this.piano = new Piano(this.base, Math.min(127, this.base + 24), (note, on, v) => this.app.play(note, on, v));
    this.slot.replaceChildren(this.piano.el);
  }
}
