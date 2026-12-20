// Preset menu (57 factory presets grouped by category) and loading a preset into a channel.

import type { StudioMeta } from '../audio/studio-wasm';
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

/** Loads a factory preset into an Anode channel, caps Thermion at 4x, stores the values. */
export async function loadPresetInto(app: App, ch: number, index: number): Promise<void> {
  const e = app.engine;
  const values = await e.loadPreset(ch, index);
  const os = e.index('th_os');
  if (values[os] > 1) { values[os] = 1; e.setParam(ch, os, 1); }
  app.project.synths[ch].presetName = e.meta.presets[index].name;
  app.project.synths[ch].values = values;
  app.changed();
}
