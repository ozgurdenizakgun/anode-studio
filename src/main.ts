import '../anode/web/src/style.css';
import './studio.css';
import { prepareDrums } from './audio/drums';
import { langButton, L, translateStatic } from '../anode/web/src/ui/i18n';
import { registerOffline } from '../anode/web/src/ui/offline';
import { StudioEngine, audioSupport, prefetchStudioWasm } from './audio/engine';
import { buildTable } from './audio/tables';
import { NUM_SYNTHS, SYNTH_NAMES, STARTERS, cleanProject, type Project, type UserTable } from './project';
import { Recorder } from './recorder';
import { loadProject } from './storage';
import { stepDuration } from './timeline';
import { App } from './ui/app';
import { KeyBar } from './ui/keybar';
import { MixerPanel } from './ui/mixerpanel';
import { PianoRoll } from './ui/pianoroll';
import { Rack } from './ui/rack';
import { SongPanel } from './ui/songpanel';
import { SynthPanel } from './ui/synthpanel';
import { Transport } from './ui/transport';

const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!;

translateStatic();

const overlay = $('#overlay');
const startButton = $<HTMLButtonElement>('#start');
const startStatus = $('#start-status');
const progressBar = $<HTMLDivElement>('#progress > div');
const errorBox = $('#error');

async function initialProject(): Promise<Project> {
  const saved = await loadProject();
  if (saved !== null) {
    try { return cleanProject(saved); } catch { /* fall through */ }
  }
  return STARTERS[0].make();
}

$('#start-lang').append(langButton());
registerOffline(() => !overlay.hidden && !startButton.disabled);
// read before the click: the AudioContext has to be created inside the click itself
const savedProject = initialProject();
let project: Project | null = null;
void savedProject.then((p) => { project = p; });

const unsupported = audioSupport();
if (unsupported !== null) { startButton.disabled = true; startStatus.textContent = unsupported; }
else void prefetchStudioWasm().catch((e: unknown) => { startStatus.textContent = String(e); });

startButton.addEventListener('click', async () => {
  startButton.disabled = true;
  try {
    const first = project ?? STARTERS[0].make();
    const engine = await StudioEngine.start(first, (done, total, label) => {
      startStatus.textContent = label;
      progressBar.style.width = `${Math.round((100 * done) / Math.max(1, total))}%`;
    });
    const app = new App(engine, first);
    await applySynths(app);
    overlay.hidden = true;
    $('#studio').hidden = false;
    buildUi(app);
  } catch (e) {
    startStatus.textContent = `${L('Başlatılamadı', 'Could not start')}: ${e instanceof Error ? e.message : String(e)}`;
    startButton.disabled = false;
  }
});

/** Sends every Anode channel's state (saved values or its preset, and its user wavetables). */
async function applySynths(app: App): Promise<void> {
  const e = app.engine, p = app.project, user = e.meta.tableNames.length - 1;
  for (let c = 0; c < NUM_SYNTHS; c++) {
    const s = p.synths[c];
    e.setMaxVoices(c, s.maxVoices);
    if (s.values !== null && s.values.length === e.meta.params.length) {
      // "User WAV" without a file: Basic Shapes, as in the plug-in
      (['a_table', 'b_table'] as const).forEach((id, o) => { const i = e.index(id); if (s.values![i] === user && s.tables[o] === null) s.values![i] = 0; });
      e.setValues(c, s.values);
    } else {
      s.values = await e.loadPreset(c, e.presetIndex(s.presetName));
      const os = e.index('th_os');
      if (s.values[os] > 1) { s.values[os] = 1; e.setParam(c, os, 1); } // presets start at 4x at most
      s.presetName = e.meta.presets[e.presetIndex(s.presetName)].name;
    }
    for (const [o, t] of s.tables.entries()) await applyTable(app, c, o, t);
  }
}

/** The table each oscillator slot holds now, so that undo only rebuilds what changed. */
const installed: (UserTable | null)[][] = [[null, null], [null, null], [null, null]];
async function applyTable(app: App, c: number, o: number, t: UserTable | null): Promise<void> {
  if (t === null) { app.userTables[c][o] = null; installed[c][o] = null; return; }
  if (installed[c][o] === t && app.userTables[c][o] !== null) return;
  try {
    const { samples } = await buildTable(await prefetchStudioWasm(), t);
    app.userTables[c][o] = samples.slice();
    installed[c][o] = t;
    app.engine.installUserTable(c, o, samples);
  } catch (err) { app.engine.onError?.(`${t.name}: ${err instanceof Error ? err.message : String(err)}`); }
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
  const keys = new KeyBar(app, $('#keybar'));
  [transport, rack, roll, synth, mixer, song, keys].forEach((v) => app.addView(v));
  transport.onError = showError;

  const tabChannel = $('#tab-channel');
  const showChannel = () => { tabChannel.textContent = `${L('Seçili Anode kanalı', 'Selected Anode channel')}: ${SYNTH_NAMES[app.selected]} (${app.project.synths[app.selected].presetName})`; };
  app.onChange(showChannel);
  showChannel();

  app.onChange(() => transport.refreshHistory());

  const show = async (p: Project) => {
    app.project = p;
    prepareDrums(e.ctx, p.kit, p.drums.map((d) => d.sound));
    await applySynths(app);
  };
  transport.onProjectLoaded = async (p) => {
    app.releaseAll();
    e.stop();
    e.panic();
    transport.record(false);
    await show(p);
    app.history.reset(p);
    app.changed();
  };

  // undo / redo: one at a time, playback continues
  let busy: Promise<void> = Promise.resolve();
  const undo = (redo: boolean) => {
    busy = busy.then(async () => {
      const p = redo ? app.history.redo(app.project) : app.history.undo(app.project);
      if (p === null) return;
      await show(p);
      app.changed();
    }).catch((err: unknown) => showError(String(err)));
  };
  transport.onUndo = undo;

  // live recording
  const recorder = new Recorder(() => e.heardStep(), () => e.ctx.currentTime);
  transport.onRecord = (on) => recorder.arm(on);
  app.onPlayed = (ch, note, on, vel) => {
    keys.light(note, on);
    if (on) rack.flash(ch, e.ctx.currentTime);
    if (recorder.played(app.project, stepDuration(app.project.bpm), ch, note, on, vel)) app.changed(true, recorder.tag);
  };

  // files dropped on the page: a project opens (a .wav goes to the oscillator it is dropped on)
  document.addEventListener('drop', (ev) => {
    ev.preventDefault();
    document.body.classList.remove('dragging-file');
    const f = ev.dataTransfer?.files[0];
    if (!f) return;
    if (/\.json$/i.test(f.name)) void transport.loadJson(f);
    else showError(L('Buraya .json proje bırakılabilir; .wav dosyasını Synth sekmesindeki Osc A veya B kutusuna bırak.', 'Drop a .json project here; drop a .wav on Osc A or B in the Synth tab.'));
  });
  const leave = () => { if (document.hidden) void app.saveNow(); };
  document.addEventListener('visibilitychange', leave);
  window.addEventListener('pagehide', () => void app.saveNow());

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

  // computer keyboard: A-K white, W E T Y U black, Z / X octave, Space play / stop, R record,
  // Ctrl / Cmd + Z, Shift + Z, S
  const KEYS: Record<string, number> = { a: 0, w: 1, s: 2, e: 3, d: 4, f: 5, t: 6, g: 7, y: 8, h: 9, u: 10, j: 11, k: 12 };
  const held = new Map<string, number>(); // physical key -> note
  const typing = (t: EventTarget | null) => t instanceof HTMLElement && (t.tagName === 'INPUT' && (t as HTMLInputElement).type !== 'range' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
  window.addEventListener('keydown', (ev) => {
    const key = ev.key.toLowerCase();
    if ((ev.metaKey || ev.ctrlKey) && !ev.altKey) {
      if (key === 's') { ev.preventDefault(); transport.saveJson(); }
      if (typing(ev.target)) return; // text fields keep their own undo
      if (key === 'z') { ev.preventDefault(); undo(ev.shiftKey); }
      else if (key === 'y') { ev.preventDefault(); undo(true); }
      return;
    }
    if (ev.altKey || typing(ev.target)) return;
    if (ev.code === 'Space') { ev.preventDefault(); if (!ev.repeat) transport.toggle(); return; }
    if (ev.repeat) { if (key in KEYS) ev.preventDefault(); return; }
    if (key === 'z') keys.shift(-1);
    else if (key === 'x') keys.shift(1);
    else if (key === 'r') transport.record(!transport.recording);
    else if (key in KEYS && !held.has(ev.code)) {
      ev.preventDefault();
      const note = keys.base + KEYS[key];
      held.set(ev.code, note);
      app.play(note, true, 0.8);
    }
  });
  window.addEventListener('keyup', (ev) => {
    const note = held.get(ev.code);
    if (note !== undefined) { held.delete(ev.code); app.play(note, false); }
  });
  window.addEventListener('blur', () => { held.clear(); app.releaseAll(); });

  app.history.attach(window);
  app.history.reset(app.project);
  app.refreshAll();
  app.changed(false);
}
