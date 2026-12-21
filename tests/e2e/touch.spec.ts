import { expect, test } from '@playwright/test';
import { masterPeak, start } from './helpers';

test('phone layout: nothing scrolls sideways, steps cycle by tapping, the piano plays', async ({ page }) => {
  await start(page);
  for (const tab of ['roll', 'synth', 'mixer', 'song']) {
    await page.locator(`[data-tab="${tab}"]`).tap();
    const extra = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(extra, `${tab} tab`).toBeLessThanOrEqual(1);
  }
  await page.locator('.pat-tabs button').nth(6).tap(); // an empty pattern
  const step = page.locator('.drumrow .step').nth(2);
  await step.tap(); await expect(step).toHaveClass(/ on/);
  await step.tap(); await expect(step).toHaveClass(/ acc/);
  await step.tap(); await expect(step).not.toHaveClass(/ on/);
  const box = (await step.boundingBox())!;
  expect(box.width).toBeGreaterThan(16);
  await page.waitForTimeout(1500);

  const key = page.locator('.keybar .key.white').nth(3);
  await key.scrollIntoViewIfNeeded();
  const level = masterPeak(page, 1500);
  await key.tap();
  expect(await level).toBeGreaterThan(0.005);
});
