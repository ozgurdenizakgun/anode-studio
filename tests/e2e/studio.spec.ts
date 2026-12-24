import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { enter, masterPeak, peak, readWav, start, testWav } from './helpers';

const rows = (page: Page) => page.locator('.drumrow');
const steps = (page: Page, row: number) => rows(page).nth(row).locator('.step');

async function save(page: Page): Promise<any> { // eslint-disable-line
  const d = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  return JSON.parse(readFileSync((await (await d).path())!, 'utf8'));
}

async function exportAs(page: Page, format: string): Promise<{ name: string; path: string }> {
  await page.getByLabel('Export format').selectOption(format);
  const d = page.waitForEvent('download', { timeout: 80_000 });
  await page.locator('.export-btn').click();
  const file = await d;
  return { name: file.suggestedFilename(), path: (await file.path())! };
}

test('undo and redo steps, knobs and presets', async ({ page }) => {
  const errors = await start(page);
  await page.locator('.pat-tabs button').nth(6).click();
  const undo = page.getByRole('button', { name: 'Undo' }), redo = page.getByRole('button', { name: 'Redo' });
  await expect(undo).toBeDisabled();
  await steps(page, 0).nth(0).click();
  await steps(page, 0).nth(5).click();
  await expect(steps(page, 0).nth(5)).toHaveClass(/ on/);
  await page.keyboard.press('ControlOrMeta+z');
  await expect(steps(page, 0).nth(5)).not.toHaveClass(/ on/);
  await expect(steps(page, 0).nth(0)).toHaveClass(/ on/);
  await undo.click();
  await expect(steps(page, 0).nth(0)).not.toHaveClass(/ on/);
  await redo.click(); await redo.click();
  await expect(steps(page, 0).nth(5)).toHaveClass(/ on/);
  await expect(redo).toBeDisabled();

  const before = (await save(page)).synths[2];
  const menu = page.locator('.synthrow').nth(2).locator('select');
  await menu.selectOption({ label: 'Kalimba' });
  await expect.poll(async () => (await save(page)).synths[2].presetName).toBe('Kalimba');
  await undo.click();
  await expect.poll(async () => (await save(page)).synths[2]).toEqual(before);
  expect(errors).toEqual([]);
});

test('instrument presets bring their wavetable; quick changes and undo', async ({ page }) => {
  const errors = await start(page);
  const row = page.locator('.synthrow').nth(2), menu = row.locator('select');
  const before = (await save(page)).synths[2];
  await menu.selectOption({ label: 'Solo Violin' });
  await expect.poll(async () => (await save(page)).synths[2].presetName).toBe('Solo Violin');
  const violin = (await save(page)).synths[2];
  expect(violin.tables[0].name).toBe('Violin');
  // quick changes: the last one wins
  await menu.selectOption({ label: 'Grand Piano' });
  await menu.selectOption({ label: 'Ney' });
  await expect.poll(async () => (await save(page)).synths[2].presetName).toBe('Ney');
  await page.waitForTimeout(500);
  const ney = (await save(page)).synths[2];
  expect([ney.presetName, ney.tables[0].name]).toEqual(['Ney', 'Ney']);
  await row.locator('.chname').click();
  await page.locator('[data-tab="synth"]').click();
  await expect(page.locator('#tab-synth [data-osc="0"] select').first()).toContainText('Ney');
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(async () => (await save(page)).synths[2]).toEqual(violin);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(async () => (await save(page)).synths[2]).toEqual(before);
  expect(errors).toEqual([]);
});

test('live starters open and export', async ({ page }) => {
  const errors = await start(page);
  page.on('dialog', (d) => void d.accept());
  for (const name of ['Canlı Grup', 'Anadolu Gecesi']) {
    const starters = page.getByLabel('Starter projects');
    await starters.selectOption({ label: (await starters.locator('option').allTextContents()).find((t) => t.startsWith(name))! });
    await expect.poll(async () => (await save(page)).name).toBe(name);
    await expect.poll(async () => (await save(page)).synths.every((s: any) => s.tables[0] !== null)).toBe(true); // eslint-disable-line
    const wav = readWav(readFileSync((await exportAs(page, '16')).path));
    expect(peak(wav.samples)).toBeGreaterThan(0.1);
    expect(peak(wav.samples)).toBeLessThanOrEqual(1);
  }
  expect(errors).toEqual([]);
});

test('every engine parameter has a control', async ({ page }) => {
  await start(page);
  await page.locator('[data-tab="synth"]').click();
  const knobs = await page.locator('#tab-synth').locator('.knob, .toggle, .segmented, .select, .hslider').count();
  expect(knobs).toBe(94 - 1 + 2); // all but "Voices", plus the preset and polyphony menus
  await page.getByLabel('Mod 3 Source').selectOption({ label: 'LFO 2' });
  await page.getByLabel('Mod 3 Destination').selectOption({ label: 'Cutoff' });
  await page.getByLabel('Mod 3 Amount').fill('0.5');
  const p = await save(page);
  expect(p.synths[0].values.filter((v: number) => v === 0.5).length).toBeGreaterThan(0);
});

test('a user wavetable is heard, saved in the project and restored after a reload', async ({ page }) => {
  const errors = await start(page);
  await page.locator('[data-tab="synth"]').click();
  const chooser = page.waitForEvent('filechooser');
  await page.locator('[data-osc="0"]').getByRole('button', { name: 'WAV…' }).click();
  await (await chooser).setFiles({ name: 'my cycles.wav', mimeType: 'audio/wav', buffer: testWav() });
  await expect(page.locator('[data-osc="0"] select').first()).toContainText('User: my cycles');
  await expect(page.locator('#tab-synth')).toContainText('4 frames, saved with the project');
  const wav = readWav(readFileSync((await exportAs(page, '24')).path));
  await expect(page.locator('.save-state')).toContainText('WAV');
  const saved = await save(page);
  expect(saved.synths[0].tables[0].name).toBe('my cycles');
  await page.waitForTimeout(800); // autosave

  await page.reload();
  await enter(page);
  expect(await save(page)).toEqual(saved);
  const again = readWav(readFileSync((await exportAs(page, '24')).path));
  let worst = 0; // same table, same sound (the browser's own compressor may round the last bit differently)
  wav.samples.forEach((v, i) => { worst = Math.max(worst, Math.abs(v - again.samples[i])); });
  expect(again.frames).toBe(wav.frames);
  expect(worst).toBeLessThan(1e-5);
  expect(errors).toEqual([]);
});

test('exports: WAV, stems that add up, MIDI', async ({ page }) => {
  const errors = await start(page);
  const mix16 = readWav(readFileSync((await exportAs(page, '16')).path));
  expect([mix16.channels, mix16.rate, mix16.bits]).toEqual([2, 48000, 16]);
  expect(mix16.frames).toBe(Math.ceil((32 * (60 / 140 / 4) + 2.5) * 48000));
  expect(peak(mix16.samples)).toBeGreaterThan(0.1);

  const stems = await exportAs(page, 'stems');
  const list = execFileSync('unzip', ['-Z1', stems.path]).toString().trim().split('\n');
  expect(list.length).toBe(10); // 9 channels + MIDI
  const sum = new Float32Array(mix16.samples.length);
  for (const name of list.filter((n) => n.endsWith('.wav'))) {
    const w = readWav(execFileSync('unzip', ['-p', stems.path, name], { maxBuffer: 1 << 28 }));
    expect([w.bits, w.frames, w.channels]).toEqual([24, mix16.frames, 2]);
    expect(peak(w.samples), name).toBeGreaterThan(0.001);
    w.samples.forEach((v, i) => { sum[i] += v; });
  }
  // The mix has the master compressor behind the same sum: strongly correlated, not equal, and
  // delayed by its look-ahead (about 6 ms), so find the best shift.
  let xy = 0, xx = 0, yy = 0, best = 0;
  for (let lag = 0; lag <= 480; lag++) {
    xy = xx = yy = 0;
    for (let i = 0; i + 2 * lag < sum.length; i += 2 * 7) { const x = sum[i], y = mix16.samples[i + 2 * lag]; xy += x * y; xx += x * x; yy += y * y; }
    best = Math.max(best, xy / Math.sqrt(xx * yy));
  }
  expect(best).toBeGreaterThan(0.95);

  const midi = readFileSync((await exportAs(page, 'midi')).path);
  expect(midi.toString('ascii', 0, 4)).toBe('MThd');
  expect(errors).toEqual([]);
});

test('records the computer keyboard into the pattern', async ({ page }) => {
  await start(page);
  await page.locator('.pat-tabs button').nth(6).click();
  await page.locator('.synthrow .chname').nth(2).click();
  await page.keyboard.press('r');
  await expect(page.locator('.rec-btn')).toHaveAttribute('aria-pressed', 'true');
  await page.waitForTimeout(500);
  await page.keyboard.down('a'); await page.waitForTimeout(250); await page.keyboard.up('a');
  await page.waitForTimeout(200);
  await page.keyboard.down('d'); await page.waitForTimeout(250); await page.keyboard.up('d');
  await page.keyboard.press('Space');
  await expect(page.locator('.rec-btn')).toHaveAttribute('aria-pressed', 'false');
  const notes = (await save(page)).patterns[6].notes[2];
  expect(notes.map((n: { note: number }) => n.note).sort()).toEqual([72, 76]);
  await page.keyboard.press('ControlOrMeta+z'); // the whole take
  await expect.poll(async () => (await save(page)).patterns[6].notes[2].length).toBe(0);
});

test('Web MIDI: notes, pitch bend and sustain reach the selected channel', async ({ page }) => {
  await page.addInitScript(() => {
    const input = { name: 'Fake keys', onmidimessage: null as null | ((e: { data: Uint8Array }) => void) };
    (window as unknown as { __midi: (d: number[]) => void }).__midi = (d) => input.onmidimessage?.({ data: new Uint8Array(d) });
    Object.defineProperty(navigator, 'requestMIDIAccess', { configurable: true, value: async () => ({ inputs: new Map([['1', input]]), onstatechange: null }) });
  });
  const errors = await start(page);
  await page.locator('.synthrow .chname').nth(1).click();
  await page.getByRole('button', { name: 'Connect MIDI keyboard' }).click();
  await expect(page.locator('.midi-status')).toHaveText('MIDI: Fake keys');
  const send = (d: number[]) => page.evaluate((x) => (window as unknown as { __midi: (d: number[]) => void }).__midi(x), d);
  const voices = async () => Number((await page.locator('.load').textContent())!.match(/(\d+)\/(\d+)\/(\d+)/)![2]);
  await send([0xe0, 0, 0x50]); await send([0xb0, 1, 100]); await send([0xd0, 60]);
  await send([0xb0, 64, 127]);
  const level = masterPeak(page, 800);
  await send([0x90, 60, 110]);
  expect(await level).toBeGreaterThan(0.01);
  await send([0x80, 60, 0]);
  await page.waitForTimeout(300);
  expect(await voices()).toBeGreaterThan(0); // held by the pedal
  await send([0xb0, 64, 0]);
  await expect.poll(voices, { timeout: 15_000 }).toBe(0);
  expect(errors).toEqual([]);
});

test('the piano roll opens at the notes of the selected channel', async ({ page }) => {
  await start(page);
  const top = () => page.locator('.roll-wrap').evaluate((w) => w.scrollTop);
  expect(await top()).toBeGreaterThan(200); // the bass is at the bottom of C2-C6
  await page.locator('.synthrow .chname').nth(2).click();
  expect(await top()).toBeLessThan(200);
});

test('language switch keeps the project', async ({ page }) => {
  await start(page);
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await page.getByLabel('Project name').fill('Dil testi');
  await page.getByLabel('Project name').press('Enter');
  await page.locator('#transport .lang').click();
  await expect(page.locator('#start')).toHaveText('Stüdyoyu Başlat');
  await enter(page);
  await expect(page.getByLabel('Proje adı')).toHaveValue('Dil testi');
  await expect(page.locator('body')).not.toContainText('Undo');
});

test('works offline after one visit', async ({ page, context, browserName }) => {
  test.skip(browserName !== 'chromium', 'Playwright emulates "offline" for service workers only in Chromium');
  await page.goto('./');
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await page.reload();
  await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null)).toBe(true);
  await context.setOffline(true);
  await page.reload();
  const errors = await start(page);
  await page.locator('.play-btn').click();
  expect(await masterPeak(page, 2000)).toBeGreaterThan(0.05);
  await page.locator('.play-btn').click();
  expect(readWav(readFileSync((await exportAs(page, '16')).path)).channels).toBe(2);
  expect(errors).toEqual([]);
});
