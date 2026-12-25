// Mixer: 9 channel strips (fader, pan, mute / solo, peak meter, Delay and Reverb sends) and the
// master strip (volume, BPM-synced delay time and feedback, return levels, limiter meter).

import { L } from '../../anode/web/src/ui/i18n';
import { DRUM_NAMES } from '../audio/drums';
import { analyserPeak } from '../audio/mixer';
import { DELAY_DIVS, NUM_CHANNELS, NUM_SYNTHS, SYNTH_NAMES, mixOf } from '../project';
import { App, button, dbText, el, mini, panText, pct, type View } from './app';

interface Strip { refresh(): void; meter: HTMLCanvasElement; }

export class MixerPanel implements View {
  private readonly app: App;
  private readonly strips: Strip[] = [];
  private readonly masterMeter: HTMLCanvasElement;
  private readonly masterRefresh: () => void;
  private readonly scratch = new Float32Array(1024);
  private readonly held = new Float32Array(NUM_CHANNELS + 1);

  constructor(app: App, root: HTMLElement) {
    this.app = app;
    const row = el('div', { class: 'mixer' });
    for (let k = 0; k < NUM_CHANNELS; k++) {
      const s = this.strip(k);
      this.strips.push(s);
      row.append((s as unknown as { el: HTMLElement }).el);
    }
    // master
    const m = () => app.project.master;
    const fader = el('input', { type: 'range', class: 'fader', min: '0', max: '1.25', step: '0.01', 'aria-label': 'Master' });
    const db = el('span', { class: 'db' });
    fader.addEventListener('input', () => { m().gain = Number(fader.value); db.textContent = `${dbText(m().gain)} dB`; app.changed(false); });
    this.masterMeter = el('canvas', { class: 'vmeter', width: '10', height: '150' });
    const div = el('select', { 'aria-label': L('Delay zamanı', 'Delay time') });
    DELAY_DIVS.map((d, i) => ({ ...d, i })).sort((a, b) => a.beats - b.beats).forEach((d) => div.append(new Option(`Delay ${d.name}`, String(d.i))));
    div.addEventListener('change', () => { m().delayDiv = Number(div.value); app.changed(false); });
    const fb = mini('FB', 0, 0.85, 0.35, () => m().delayFeedback, (v) => { m().delayFeedback = v; app.changed(false); }, pct);
    const dr = mini('Dly', 0, 1, 0.6, () => m().delayReturn, (v) => { m().delayReturn = v; app.changed(false); }, pct);
    const rr = mini('Rev', 0, 1, 0.7, () => m().reverbReturn, (v) => { m().reverbReturn = v; app.changed(false); }, pct);
    const sc = mini('SC rel', 0.05, 0.6, 0.18, () => m().duckRelease, (v) => { m().duckRelease = v; app.changed(false); }, (v) => `${Math.round(v * 1000)}`);
    sc.el.title = L('Sidechain: kick\'ten sonra geri dönüş süresi (ms)', 'Sidechain: time to come back after a kick (ms)');
    const master = el('div', { class: 'strip master' }, el('h3', { text: 'MASTER' }), el('div', { class: 'fader-row' }, fader, this.masterMeter), db,
      div, el('div', { class: 'sends' }, fb.el, dr.el, rr.el, sc.el), el('span', { class: 'db', text: L('Limiter: yumuşak', 'Limiter: soft') }));
    row.append(master);
    this.masterRefresh = () => { fader.value = String(m().gain); db.textContent = `${dbText(m().gain)} dB`; div.value = String(m().delayDiv); fb.refresh(); dr.refresh(); rr.refresh(); sc.refresh(); };
    root.append(row, el('p', { class: 'song-help', text: L('SC (sidechain): kick her vurduğunda kanal bu kadar geri çekilir; kick sessizdeyken de çalışır. Sendler post-fader. Delay BPM\'e kilitli (geri besleme döngüsünde 4.2 kHz low-pass). Reverb: prosedürel 2.4 s impulse ile ConvolverNode. Master: yumuşak kompresör-limiter + soft clip.', 'SC (sidechain): each kick pushes the channel down by this much, even a muted kick. Sends are post-fader. The delay is locked to the BPM (4.2 kHz low-pass in the feedback loop). Reverb: ConvolverNode with a procedural 2.4 s impulse. Master: soft compressor-limiter + soft clip.') }));
    this.refresh();
  }

  private strip(k: number): Strip & { el: HTMLElement } {
    const app = this.app, isSynth = k < NUM_SYNTHS;
    const mx = () => mixOf(app.project, k);
    const fader = el('input', { type: 'range', class: 'fader', min: '0', max: '1.25', step: '0.01', 'aria-label': L('Seviye', 'Level') });
    const db = el('span', { class: 'db' });
    fader.addEventListener('input', () => { mx().gain = Number(fader.value); db.textContent = `${dbText(mx().gain)} dB`; app.changed(false); });
    fader.addEventListener('dblclick', () => { mx().gain = 0.8; app.changed(); });
    const meter = el('canvas', { class: 'vmeter', width: '10', height: '150' });
    const mute = button('M', () => { mx().mute = !mx().mute; app.changed(); }, { class: 'ms m', title: 'Mute' });
    const solo = button('S', () => { mx().solo = !mx().solo; app.changed(); }, { class: 'ms s', title: 'Solo' });
    const pan = mini('Pan', -1, 1, 0, () => mx().pan, (v) => { mx().pan = v; app.changed(false); }, panText);
    const dly = mini('Dly', 0, 1, 0, () => mx().delay, (v) => { mx().delay = v; app.changed(false); }, pct);
    const rev = mini('Rev', 0, 1, 0, () => mx().reverb, (v) => { mx().reverb = v; app.changed(false); }, pct);
    const kick = k === NUM_SYNTHS;
    const duck = mini('SC', 0, 1, 0, () => mx().duck, (v) => { mx().duck = v; app.changed(false); }, pct);
    duck.el.title = L('Sidechain: her kick bu kanalı ne kadar bastırsın', 'Sidechain: how far each kick pushes this channel down');
    const name = isSynth ? SYNTH_NAMES[k] : DRUM_NAMES[k - NUM_SYNTHS];
    const title = el('h3', { text: name, title: name });
    if (isSynth) title.addEventListener('click', () => app.select(k));
    const root = el('div', { class: `strip${isSynth ? ' synth' : ''}` }, title, el('div', { class: 'fader-row' }, fader, meter), db,
      el('div', { class: 'msrow' }, mute, solo), el('div', { class: 'sends' }, pan.el, ...(kick ? [] : [duck.el])), el('div', { class: 'sends' }, dly.el, rev.el));
    return {
      el: root, meter,
      refresh: () => {
        fader.value = String(mx().gain); db.textContent = `${dbText(mx().gain)} dB`;
        mute.setAttribute('aria-pressed', String(mx().mute)); solo.setAttribute('aria-pressed', String(mx().solo));
        pan.refresh(); dly.refresh(); rev.refresh(); duck.refresh();
      },
    };
  }

  refresh(): void { this.strips.forEach((s) => s.refresh()); this.masterRefresh(); }

  /** Called every animation frame while the Mixer tab is visible. */
  drawMeters(): void {
    const mixer = this.app.engine.mixer;
    const draw = (c: HTMLCanvasElement, i: number, peak: number) => {
      this.held[i] = Math.max(peak, this.held[i] * 0.92);
      const g = c.getContext('2d')!, h = c.height, v = this.held[i];
      const db = v > 1e-5 ? 20 * Math.log10(v) : -100, n = Math.max(0, Math.min(1, (db + 48) / 51));
      g.fillStyle = '#0B0D10'; g.fillRect(0, 0, c.width, h);
      g.fillStyle = db > -1 ? '#EF4444' : db > -9 ? '#FF7A2F' : '#38BDF8';
      g.fillRect(0, h * (1 - n), c.width, h * n);
    };
    this.strips.forEach((s, k) => draw(s.meter, k, analyserPeak(mixer.meters[k], this.scratch.subarray(0, mixer.meters[k].fftSize))));
    if (mixer.master) draw(this.masterMeter, NUM_CHANNELS, analyserPeak(mixer.master, this.scratch.subarray(0, mixer.master.fftSize)));
  }
}
