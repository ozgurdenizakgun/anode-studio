import { expect, test } from '@playwright/test';
import { masterPeak, start } from './helpers';

test('starts, plays the starter project with sound, stops', async ({ page }) => {
  const errors = await start(page);
  const play = page.locator('.play-btn');
  await play.click();
  await expect(play).toHaveAttribute('aria-pressed', 'true');
  const level = await masterPeak(page, 3000);
  expect(level).toBeGreaterThan(0.05);
  expect(level).toBeLessThanOrEqual(1.0);
  const seen = new Set<string>();
  for (let i = 0; i < 10; i++) { seen.add((await page.locator('.pos').textContent())!); await page.waitForTimeout(100); }
  expect(seen.size).toBeGreaterThan(3); // the playhead moves
  await play.click();
  await page.waitForTimeout(3500); // delay and reverb tails
  expect(await masterPeak(page, 300)).toBeLessThan(0.01);
  expect(errors).toEqual([]);
});
