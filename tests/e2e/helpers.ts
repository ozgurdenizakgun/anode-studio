import { expect, type Page } from '@playwright/test';

/** Opens the page, starts the engine and collects page errors. */
export async function start(page: Page, path = './'): Promise<string[]> {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.addInitScript(() => {
    // the first analyser the page creates is the master meter
    const w = window as unknown as { __analysers: AnalyserNode[] };
    w.__analysers = [];
    const create = BaseAudioContext.prototype.createAnalyser;
    BaseAudioContext.prototype.createAnalyser = function () { const a = create.call(this); w.__analysers.push(a); return a; };
  });
  await page.goto(path);
  await enter(page);
  return errors;
}

export async function enter(page: Page): Promise<void> {
  await page.locator('#start').click();
  await expect(page.locator('#studio')).toBeVisible({ timeout: 60_000 });
}

/** Loudest master sample seen while waiting. */
export function masterPeak(page: Page, ms: number): Promise<number> {
  return page.evaluate(async (time) => {
    const a = (window as unknown as { __analysers: AnalyserNode[] }).__analysers[0], b = new Float32Array(a.fftSize);
    let peak = 0;
    const end = performance.now() + time;
    while (performance.now() < end) {
      a.getFloatTimeDomainData(b);
      for (const v of b) peak = Math.max(peak, Math.abs(v));
      await new Promise((r) => setTimeout(r, 10));
    }
    return peak;
  }, ms);
}

/** A mono 16-bit WAV with a few different 2048-sample cycles. */
export function testWav(frames = 4): Buffer {
  const n = frames * 2048, b = Buffer.alloc(44 + 2 * n);
  b.write('RIFF', 0); b.writeUInt32LE(36 + 2 * n, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(48000, 24); b.writeUInt32LE(96000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36); b.writeUInt32LE(2 * n, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(26000 * Math.sin((2 * Math.PI * (1 + Math.floor(i / 2048)) * i) / 2048)), 44 + 2 * i);
  return b;
}

export function readWav(b: Buffer): { channels: number; rate: number; bits: number; frames: number; samples: Float32Array } {
  expect(b.toString('ascii', 0, 4) + b.toString('ascii', 8, 12)).toBe('RIFFWAVE');
  const channels = b.readUInt16LE(22), rate = b.readUInt32LE(24), bits = b.readUInt16LE(34), len = b.readUInt32LE(40);
  expect(b.length).toBe(44 + len);
  const n = len / (bits / 8), samples = new Float32Array(n);
  for (let i = 0; i < n; i++) samples[i] = bits === 16 ? b.readInt16LE(44 + 2 * i) / 32768 : b.readIntLE(44 + 3 * i, 3) / 8388608;
  return { channels, rate, bits, frames: n / channels, samples };
}

export const peak = (s: Float32Array) => s.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
