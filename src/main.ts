import '../anode/web/src/style.css';
import './studio.css';
import { prepareDrums } from './audio/drums';
import { StudioEngine, audioSupport, prefetchStudioWasm } from './audio/engine';
import { NUM_SYNTHS, SYNTH_NAMES, STARTERS, cleanProject, type Project } from './project';
import { App, loadLocal } from './ui/app';
import { MixerPanel } from './ui/mixerpanel';
import { PianoRoll } from './ui/pianoroll';
import { loadPresetInto } from './ui/presets';
import { Rack } from './ui/rack';
import { SongPanel } from './ui/songpanel';
import { SynthPanel } from './ui/synthpanel';
import { Transport } from './ui/transport';

const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!;

const overlay = $('#overlay');
const startButton = $<HTMLButtonElement>('#start');
const startStatus = $('#start-status');
const progressBar = $<HTMLDivElement>('#progress > div');
const errorBox = $('#error');

function initialProject(): Project {
  const saved = loadLocal();
  if (saved !== null) {
    try { return cleanProject(saved); } catch { /* fall through */ }
  }
  return STARTERS[0].make();
}

const unsupported = audioSupport();
if (unsupported !== null) { startButton.disabled = true; startStatus.textContent = unsupported; }
else void prefetchStudioWasm().catch((e: unknown) => { startStatus.textContent = String(e); });

startButton.addEventListener('click', async () => {
  startButton.disabled = true;
  try {
    const project = initialProject();
    const engine = await StudioEngine.start(project, (done, total, label) => {
      startStatus.textContent = label;
      progressBar.style.width = `${Math.round((100 * done) / Math.max(1, total))}%`;
    });
    const app = new App(engine, project);
    await applySynths(app);
    overlay.hidden = true;
    $('#studio').hidden = false;
    buildUi(app);
  } catch (e) {
    startStatus.textContent = `Başlatılamadı: ${e instanceof Error ? e.message : String(e)}`;
    startButton.disabled = false;
  }
});

/** Sends every Anode channel's state (saved values, or its preset) to the worklet. */
async function applySynths(app: App): Promise<void> {
  const e = app.engine;
  for (let c = 0; c < NUM_SYNTHS; c++) {
    const s = app.project.synths[c];
    e.setMaxVoices(c, s.maxVoices);
    if (s.values !== null && s.values.length === e.meta.params.length) e.setValues(c, s.values);
    else await loadPresetInto(app, c, e.presetIndex(s.presetName));
  }
}

function buildUi(app: App): void {
  const e = app.engine;
  const showError = (m: string) => { errorBox.textContent = m; window.setTimeout(() => { if (errorBox.textContent === m) errorBox.textContent = ''; }, 8000); };
  e.onError = showError;

  const transport = new Transport(app, $('#transport'));
  const rack = new Rack(app, $('#rack'));
  const roll = new PianoRoll(app, $('#tab-roll'));
  const synth = new SynthPanel(app, $('#tab-synth'));
  const mixer = new MixerPanel(app, $('#tab-mixer'));
  const song = new SongPanel(app, $('#tab-song'));
  [transport, rack, roll, synth, mixer, song].forEach((v) => app.addView(v));
  transport.onError = showError;

  const tabChannel = $('#tab-channel');
  const showChannel = () => { tabChannel.textContent = `Seçili Anode kanalı: ${SYNTH_NAMES[app.selected]} (${app.project.synths[app.selected].presetName})`; };
  app.onChange(showChannel);
  showChannel();

  transport.onProjectLoaded = async (p) => {
    e.stop();
    e.panic();
    app.project = p;
    app.userTables.forEach((t) => t.fill(null));
    prepareDrums(e.ctx, p.kit, p.drums.map((d) => d.sound));
    await applySynths(app);
    app.changed();
  };

  // tabs
  let tab = 'roll';
  document.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((b) => b.addEventListener('click', () => {
    tab = b.dataset.tab!;
    document.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((x) => x.setAttribute('aria-selected', String(x === b)));
    for (const id of ['roll', 'synth', 'mixer', 'song']) $(`#tab-${id}`).hidden = id !== tab;
    if (tab === 'roll') roll.refresh();
  }));

  e.onTick = (t) => { transport.setLoad(t.load, t.voices); rack.setAsleep(t.asleep); };
  e.onScheduled = (k, when) => rack.flash(k, when);

  // playhead, meters, Song-mode follow
  const frame = () => {
    const pos = e.position();
    const p = app.project;
    if (pos !== null) {
      if (p.mode === 'song' && pos.pattern !== p.current) { p.current = pos.pattern; app.refreshAll(); }
      const show = pos.pattern === p.current;
      rack.setPlayStep(show ? pos.step : -1);
      roll.setPlayhead(show ? pos.step : -1);
      song.setPlaySlot(pos.slot);
      transport.setPosition(`${p.mode === 'song' ? `S${pos.slot + 1} · ` : ''}${Math.floor(pos.step / 16) + 1}.${Math.floor((pos.step % 16) / 4) + 1}.${(pos.step % 4) + 1}`);
    } else {
      rack.setPlayStep(-1); roll.setPlayhead(-1); song.setPlaySlot(-1);
      transport.setPosition('— . — . —');
    }
    transport.drawMeter();
    if (tab === 'mixer') mixer.drawMeters();
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);

  // computer keyboard: A-K white, W E T Y U black, Z / X octave, Space play / stop
  const KEYS: Record<string, number> = { a: 0, w: 1, s: 2, e: 3, d: 4, f: 5, t: 6, g: 7, y: 8, h: 9, u: 10, j: 11, k: 12 };
  let octave = 0;
  const held = new Map<string, { ch: number; note: number }>();
  const typing = (t: EventTarget | null) => t instanceof HTMLElement && (t.tagName === 'INPUT' && (t as HTMLInputElement).type !== 'range' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
  window.addEventListener('keydown', (ev) => {
    if (ev.metaKey || ev.ctrlKey || ev.altKey || typing(ev.target)) return;
    const key = ev.key.toLowerCase();
    if (ev.code === 'Space') { ev.preventDefault(); transport.toggle(); return; }
    if (ev.repeat) { if (key in KEYS) ev.preventDefault(); return; }
    if (key === 'z') { octave = Math.max(-2, octave - 1); return; }
    if (key === 'x') { octave = Math.min(2, octave + 1); return; }
    if (key in KEYS) {
      ev.preventDefault();
      const base = [36, 60, 72][app.selected];
      const note = Math.max(0, Math.min(127, base + 12 * octave + KEYS[key]));
      held.set(key, { ch: app.selected, note });
      e.noteOn(app.selected, note, 0.8);
      app.lastNote[app.selected] = Math.max(36, Math.min(84, note));
    }
  });
  window.addEventListener('keyup', (ev) => {
    const h = held.get(ev.key.toLowerCase());
    if (h) { e.noteOff(h.ch, h.note); held.delete(ev.key.toLowerCase()); }
  });
  window.addEventListener('blur', () => { held.forEach((h) => e.noteOff(h.ch, h.note)); held.clear(); });

  app.refreshAll();
  app.changed(false);
}
