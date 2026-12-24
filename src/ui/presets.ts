// Preset menu (factory presets grouped by category), loading a preset into a channel, and the
// wavetables a channel holds: those of the project and those an instrument preset brings along.

import { prefetchStudioWasm } from '../audio/engine';
import type { StudioMeta } from '../audio/studio-wasm';
import { buildTable, instrumentTable } from '../audio/tables';
import type { SynthChannel, UserTable } from '../project';
import { App, el } from './app';

export function presetSelect(meta: StudioMeta, onPick: (index: number) => void): { el: HTMLSelectElement; set(i: number): void } {
  const sel = el('select', { class: 'preset', 'aria-label': 'Preset' });
  for (const cat of meta.categories) {
    const group = el('optgroup');
    group.label = cat;
    meta.browseOrder.filter((i) => i >= 0 && meta.presets[i].category === cat).forEach((i) => group.append(new Option(meta.presets[i].name, String(i))));
    if (group.childElementCount > 0) sel.append(group);
  }
  sel.addEventListener('change', () => onPick(Number(sel.value)));
  return { el: sel, set: (i) => { sel.value = String(i); } };
}

/** The table each oscillator slot holds now, so that undo only rebuilds what changed. */
const installed: (UserTable | null)[][] = [[null, null], [null, null], [null, null]];

function install(app: App, c: number, o: number, t: UserTable, samples: Float32Array): void {
  app.userTables[c][o] = samples.slice();
  installed[c][o] = t;
  app.engine.installUserTable(c, o, samples);
}

/** Puts a table saved in the project into an oscillator slot. */
export async function applyTable(app: App, c: number, o: number, t: UserTable | null): Promise<void> {
  if (t === null) { app.userTables[c][o] = null; installed[c][o] = null; return; }
  if (installed[c][o] === t && app.userTables[c][o] !== null) return;
  try {
    const { samples } = await buildTable(await prefetchStudioWasm(), t);
    install(app, c, o, t, samples);
  } catch (err) { app.engine.onError?.(`${t.name}: ${err instanceof Error ? err.message : String(err)}`); }
}

const latest = [0, 0, 0];

/** Factory preset -> channel state `s` and the engine: first builds its instrument tables, then
    switches tables and values together. Thermion starts at 4x at most. Returns false when another
    preset was picked, or another project opened, in the meantime. */
export async function setPreset(app: App, ch: number, s: SynthChannel, index: number): Promise<boolean> {
  const e = app.engine, preset = e.meta.presets[index], request = ++latest[ch];
  const wasm = await prefetchStudioWasm();
  const ready = await Promise.all(preset.tables.map(async (t, o) => {
    if (t === null) return null;
    const table = await instrumentTable(wasm, t.index, t.name);
    return installed[ch][o] === table && app.userTables[ch][o] !== null ? { table, samples: null } : { table, samples: (await buildTable(wasm, table)).samples };
  }));
  if (latest[ch] !== request || app.project.synths[ch] !== s) return false;
  ready.forEach((r, o) => { if (r !== null && r.samples !== null) install(app, ch, o, r.table, r.samples); });
  const values = await e.loadPreset(ch, index);
  if (latest[ch] !== request || app.project.synths[ch] !== s) return false;
  const os = e.index('th_os');
  if (values[os] > 1) { values[os] = 1; e.setParam(ch, os, 1); }
  s.presetName = preset.name;
  s.values = values;
  s.tables = s.tables.map((t, o) => ready[o]?.table ?? t); // a slot the preset does not use keeps its .wav
  return true;
}

/** A preset picked in a menu. */
export async function loadPresetInto(app: App, ch: number, index: number): Promise<void> {
  try {
    if (await setPreset(app, ch, app.project.synths[ch], index)) app.changed();
  } catch (err) { app.engine.onError?.(err instanceof Error ? err.message : String(err)); }
}
