import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { readWav, start, testWav } from './helpers';

type P = any; // eslint-disable-line
async function load(page: Page, p: P): Promise<void> {
  await page.locator('#transport input[type=file]').setInputFiles({ name: 'p.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(p)) });
  await expect(page.getByLabel('Project name')).toHaveValue(p.name);
}
async function save(page: Page): Promise<P> {
  const d = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  return JSON.parse(readFileSync((await (await d).path())!, 'utf8'));
}
async function wav(page: Page) {
  await page.getByLabel('Export format').selectOption('24');
  const d = page.waitForEvent('download', { timeout: 80_000 });
  await page.locator('.export-btn').click();
  return readWav(readFileSync((await (await d).path())!));
}
/** RMS of the left channel between two times. */
const rms = (w: { samples: Float32Array; rate: number }, a: number, b: number) => {
  let e = 0, n = 0;
  for (let i = Math.round(a * w.rate); i < Math.round(b * w.rate); i++) { e += w.samples[2 * i] ** 2; n++; }
  return Math.sqrt(e / n);
};
const steps = (...on: number[]) => Array.from({ length: 32 }, (_, i) => (on.includes(i) ? 2 : 0));
/** One held note on the Chords channel, 120 BPM (a bar is 2 s), no effects. */
const pad = (name: string): P => ({ format: 'anode-studio', version: 1, name, bpm: 120, mode: 'song', song: [0],
  patterns: [{ name: 'a', length: 16, drums: [steps(8)], notes: [[], [{ step: 0, len: 16, note: 48, vel: 0.8 }], []] }],
  synths: [{}, { presetName: 'Init', mix: { gain: 0.6 } }] });

test('sidechain: a (muted) kick pushes the channel down and it comes back', async ({ page }) => {
  const errors = await start(page);
  const p = pad('sc');
  p.drums = [{ mix: { mute: true } }];
  p.synths[1].mix.duck = 1; p.master = { duckRelease: 0.2 };
  await load(page, p);
  const w = await wav(page); // the kick is at 1 s
  const before = rms(w, 0.7, 0.95);
  expect(before).toBeGreaterThan(0.01);
  expect(rms(w, 1.025, 1.045)).toBeLessThan(before * 0.1);
  expect(rms(w, 1.5, 1.75) / before).toBeGreaterThan(0.85);
  await page.locator('[data-tab="mixer"]').click();
  await expect(page.locator('#tab-mixer .mini[aria-label="SC"]')).toHaveCount(8); // every channel but the kick
  expect(errors).toEqual([]);
});

test('filter automation closes the sound in the export and can be drawn', async ({ page }) => {
  const errors = await start(page);
  const p = pad('auto');
  p.patterns[0].drums = []; p.synths[1].presetName = 'Warm Saw Pad';
  p.song = [0, 0]; p.cutoff = [[], [0, 0, -6, -6]];
  await load(page, p);
  const w = await wav(page);
  // energy of the differences = brightness
  const bright = (a: number, b: number) => { let e = 0; for (let i = Math.round(a * w.rate); i < Math.round(b * w.rate); i++) e += (w.samples[2 * i] - w.samples[2 * i - 2]) ** 2; return Math.sqrt(e); };
  expect(bright(2.3, 3.7)).toBeLessThan(bright(0.3, 1.7) * 0.5);

  await page.locator('[data-tab="song"]').click();
  await page.locator('.lane-tab').nth(2).click();
  const box = (await page.locator('.auto-lane').boundingBox())!;
  await page.mouse.move(box.x + 2, box.y + box.height - 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 2, box.y + 2, { steps: 5 });
  await page.mouse.up();
  const c = (await save(page)).cutoff[2];
  expect(c[0]).toBeLessThan(-5); expect(c[31]).toBeGreaterThan(3);
  expect([...c].sort((a: number, b: number) => a - b)).toEqual(c); // a rising line
  expect(errors).toEqual([]);
});

test('more patterns and slots', async ({ page }) => {
  await start(page);
  await page.getByRole('button', { name: 'New pattern' }).click();
  await expect(page.locator('.pat-tabs button[aria-pressed="true"]')).toHaveText('P9');
  await page.locator('.drumrow').first().locator('.step').first().click();
  await page.locator('[data-tab="song"]').click();
  await page.getByRole('button', { name: '+16 slots' }).click();
  await page.getByLabel('Slot 32').selectOption({ label: 'P9' });
  const p = await save(page);
  expect([p.patterns.length, p.song.length, p.song[31]]).toEqual([9, 32, 8]);
  await expect(page.getByRole('button', { name: '−16' })).toBeDisabled(); // slot 32 is in use
});

test('a user sample replaces a drum sound, is saved and can be removed', async ({ page }) => {
  const errors = await start(page);
  const p = pad('sample');
  p.patterns[0].notes = [[], [], []]; p.drums = [{}, {}, {}, {}, {}, {}];
  await load(page, p);
  const row = page.locator('.drumrow').first(), menu = row.locator('select');
  const chooser = page.waitForEvent('filechooser');
  await menu.selectOption('pick');
  await (await chooser).setFiles({ name: 'my kick.wav', mimeType: 'audio/wav', buffer: testWav() });
  await expect(menu.locator('option:checked')).toHaveText('♪ my kick');
  const w = await wav(page);
  expect(rms(w, 1.01, 1.15)).toBeGreaterThan(0.05); // 8192 samples from 1 s on
  expect(rms(w, 1.3, 1.8)).toBeLessThan(0.005); // and nothing of the kit's kick after it
  expect((await save(page)).drums[0].sample.name).toBe('my kick');
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(async () => (await save(page)).drums[0].sample).toBeNull();
  expect(errors).toEqual([]);
});

test('light mode changes what plays, not the project', async ({ page }) => {
  await start(page);
  const before = await save(page);
  const light = page.getByRole('button', { name: 'Light', exact: true });
  if (await light.getAttribute('aria-pressed') === 'false') await light.click();
  await expect(light).toHaveAttribute('aria-pressed', 'true');
  expect(await save(page)).toEqual(before);
});
