// Procedural stock drum kit: every sound is synthesised at start-up / on first use into an
// AudioBuffer (no .wav files, nothing downloaded). Six channels; the first 98 sounds are drum
// machines, the live drums and percussion of live-drums.ts follow. A kit sets each channel's
// default sound and colours all of them:
//   Trap / 808   clean, long 808 bodies
//   909 Punch    harder transients, gentle tanh drive
//   Lo-Fi Dusty  ~16 kHz sample-and-hold, 10-bit grit, 6.5 kHz low-pass, a little crackle
//   Live Band, Jazz Brushes, Latin, Anatolian   live sounds in a room, no added drive
// Synthesis is deterministic (seeded noise), so live playback and the offline .wav export use the
// very same samples.

import { LIVE_LIBRARY, LIVE_VARIANTS, room } from './live-drums';
import type { UserSample } from '../project';
import { SAMPLE_RATE, decodeSample } from './samples';

export const DRUM_NAMES = ['Kick', 'Snare', 'Clap', 'Closed Hat', 'Open Hat', 'Rim / Perc'] as const;
export const NUM_DRUMS = DRUM_NAMES.length;
export const KIT_NAMES = ['Trap / 808', '909 Punch', 'Lo-Fi Dusty', 'Live Band', 'Jazz Brushes', 'Latin', 'Anatolian'] as const;
export const CH_INDEX = 3, OH_INDEX = 4;

// ------------------------------------------------------------------------------- tiny DSP kit
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (((t ^ (t >>> 14)) >>> 0) / 4294967296) * 2 - 1;
  };
}

type FilterType = 'lp' | 'hp' | 'bp';
/** RBJ biquad, in place. */
function biquad(x: Float32Array, sr: number, type: FilterType, f: number, q = 0.707): Float32Array {
  const w = (2 * Math.PI * Math.min(f, sr * 0.45)) / sr, cw = Math.cos(w), sw = Math.sin(w), al = sw / (2 * q);
  let b0: number, b1: number, b2: number;
  if (type === 'lp') { b0 = (1 - cw) / 2; b1 = 1 - cw; b2 = b0; }
  else if (type === 'hp') { b0 = (1 + cw) / 2; b1 = -(1 + cw); b2 = b0; }
  else { b0 = al; b1 = 0; b2 = -al; }
  const a0 = 1 + al, a1 = -2 * cw, a2 = 1 - al;
  b0 /= a0; b1 /= a0; b2 /= a0;
  const c1 = a1 / a0, c2 = a2 / a0;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const v = x[i], y = b0 * v + b1 * x1 + b2 * x2 - c1 * y1 - c2 * y2;
    x2 = x1; x1 = v; y2 = y1; y1 = y; x[i] = y;
  }
  return x;
}

const sat = (v: number, d: number) => (d <= 1 ? v : Math.tanh(v * d) / Math.tanh(d));
const sq = (ph: number) => (ph - Math.floor(ph) < 0.5 ? 1 : -1);

function normalise(x: Float32Array, peak = 0.9): Float32Array {
  let m = 0;
  for (let i = 0; i < x.length; i++) m = Math.max(m, Math.abs(x[i]));
  if (m > 1e-9) { const g = peak / m; for (let i = 0; i < x.length; i++) x[i] *= g; }
  // 2 ms fade-out so no sound ends on a click
  const f = Math.min(x.length, 96);
  for (let i = 0; i < f; i++) x[x.length - 1 - i] *= i / f;
  return x;
}

// ------------------------------------------------------------------------------ voice models
interface Kick { f0: number; f1: number; pd: number; ad: number; hold?: number; len: number; click: number; drive: number; noise?: number; }
function kick(p: Kick, sr: number, seed: number): Float32Array {
  const n = Math.round(p.len * sr), x = new Float32Array(n), r = rng(seed);
  let ph = 0;
  const hold = p.hold ?? 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const f = p.f1 + (p.f0 - p.f1) * Math.exp(-t / p.pd);
    ph += f / sr;
    const env = t < hold ? 1 : Math.exp(-(t - hold) / p.ad);
    let v = Math.sin(2 * Math.PI * ph) * env;
    v += (p.noise ?? 0) * r() * Math.exp(-t / 0.02);
    x[i] = sat(v, p.drive) * Math.min(1, t * sr / 8);
  }
  if (p.click > 0) {
    const c = new Float32Array(Math.round(0.006 * sr));
    for (let i = 0; i < c.length; i++) c[i] = r() * Math.exp(-i / (0.0012 * sr));
    biquad(c, sr, 'hp', 1500);
    for (let i = 0; i < c.length; i++) x[i] += p.click * 0.6 * c[i];
  }
  return x;
}

interface Snare { t1: number; t2: number; td: number; nd: number; hp: number; lp: number; tm: number; nm: number; len: number; snap?: number; attack?: number; gate?: number; drive?: number; }
function snare(p: Snare, sr: number, seed: number): Float32Array {
  const n = Math.round(p.len * sr), x = new Float32Array(n), noise = new Float32Array(n), r = rng(seed);
  for (let i = 0; i < n; i++) noise[i] = r();
  biquad(noise, sr, 'hp', p.hp); biquad(noise, sr, 'lp', p.lp);
  let a = 0, b = 0;
  const att = p.attack ?? 0.0005;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const bend = 1 + (p.snap ?? 0.3) * Math.exp(-t / 0.01);
    a += (p.t1 * bend) / sr; b += (p.t2 * bend) / sr;
    const tone = (Math.sin(2 * Math.PI * a) + (p.t2 > 0 ? 0.6 * Math.sin(2 * Math.PI * b) : 0)) * Math.exp(-t / p.td);
    let ne = Math.exp(-t / p.nd);
    if (p.gate !== undefined && t > p.gate) ne *= Math.exp(-(t - p.gate) / 0.006);
    const v = p.tm * tone + p.nm * noise[i] * ne;
    x[i] = sat(v, p.drive ?? 1) * Math.min(1, t / att);
  }
  return x;
}

interface Clap { n: number; gap: number; bd: number; tail: number; bp: number; q: number; len: number; gate?: number; }
function clap(p: Clap, sr: number, seed: number): Float32Array {
  const len = Math.round(p.len * sr), x = new Float32Array(len), r = rng(seed);
  for (let i = 0; i < len; i++) x[i] = r();
  biquad(x, sr, 'bp', p.bp, p.q); biquad(x, sr, 'hp', 500);
  const g = p.gap / 1000, last = (p.n - 1) * g;
  for (let i = 0; i < len; i++) {
    const t = i / sr;
    let env = 0;
    for (let k = 0; k < p.n - 1; k++) { const d = t - k * g; if (d >= 0) env = Math.max(env, Math.exp(-d / p.bd)); }
    const d = t - last;
    if (d >= 0) {
      let tail = Math.exp(-d / p.tail);
      if (p.gate !== undefined && d > p.gate) tail *= Math.exp(-(d - p.gate) / 0.008);
      env = Math.max(env, tail);
    }
    x[i] *= env;
  }
  return x;
}

interface Hat { metal: number; decay: number; hp: number; lp?: number; scale?: number; len: number; attack?: number; }
const HAT_FREQS = [205.3, 304.4, 369.6, 522.7, 540.0, 800.0];
function hat(p: Hat, sr: number, seed: number): Float32Array {
  const n = Math.round(p.len * sr), x = new Float32Array(n), r = rng(seed), s = p.scale ?? 1;
  const ph = HAT_FREQS.map(() => 0);
  for (let i = 0; i < n; i++) {
    let m = 0;
    for (let k = 0; k < 6; k++) { ph[k] += (HAT_FREQS[k] * s * 1.7) / sr; m += sq(ph[k]); }
    x[i] = p.metal * (m / 6) + (1 - p.metal) * r();
  }
  biquad(x, sr, 'hp', p.hp); biquad(x, sr, 'hp', p.hp);
  if (p.lp) biquad(x, sr, 'lp', p.lp);
  const att = p.attack ?? 0.0004;
  for (let i = 0; i < n; i++) { const t = i / sr; x[i] *= Math.exp(-t / p.decay) * Math.min(1, t / att); }
  return x;
}

type Perc =
  | { k: 'rim'; f: number; d: number; click: number }
  | { k: 'cow'; f1: number; f2: number; d: number }
  | { k: 'tom'; f0: number; f1: number; d: number; noise: number }
  | { k: 'shake'; d: number; attack: number; hp: number }
  | { k: 'tamb'; d: number }
  | { k: 'wood'; f: number; d: number }
  | { k: 'tri'; f: number; d: number }
  | { k: 'zap'; f0: number; f1: number; d: number }
  | { k: 'bell'; f: number; d: number }
  | { k: 'click'; d: number };

function perc(p: Perc, sr: number, seed: number): Float32Array {
  const r = rng(seed);
  const mk = (sec: number) => new Float32Array(Math.round(sec * sr));
  switch (p.k) {
    case 'rim': {
      const x = mk(0.12);
      for (let i = 0; i < x.length; i++) { const t = i / sr; x[i] = (Math.sin(2 * Math.PI * p.f * t) + 0.5 * Math.sin(2 * Math.PI * p.f * 2.3 * t)) * Math.exp(-t / p.d) + p.click * r() * Math.exp(-t / 0.002); }
      return biquad(x, sr, 'hp', 400);
    }
    case 'cow': {
      const x = mk(0.6);
      let a = 0, b = 0;
      for (let i = 0; i < x.length; i++) { const t = i / sr; a += p.f1 / sr; b += p.f2 / sr; x[i] = (sq(a) + sq(b)) * (0.6 * Math.exp(-t / 0.015) + 0.4 * Math.exp(-t / p.d)); }
      return biquad(x, sr, 'bp', (p.f1 + p.f2) * 0.9, 2.5);
    }
    case 'tom': {
      const x = mk(Math.min(1.2, p.d * 5));
      let ph = 0;
      for (let i = 0; i < x.length; i++) { const t = i / sr; ph += (p.f1 + (p.f0 - p.f1) * Math.exp(-t / 0.04)) / sr; x[i] = Math.sin(2 * Math.PI * ph) * Math.exp(-t / p.d) + p.noise * r() * Math.exp(-t / 0.01); }
      return x;
    }
    case 'shake': {
      const x = mk(p.d * 5 + p.attack);
      for (let i = 0; i < x.length; i++) { const t = i / sr; x[i] = r() * Math.min(1, t / p.attack) * Math.exp(-Math.max(0, t - p.attack) / p.d); }
      return biquad(x, sr, 'hp', p.hp);
    }
    case 'tamb': {
      const x = hat({ metal: 0.5, decay: p.d, hp: 6000, scale: 1.9, len: p.d * 5 }, sr, seed);
      const jingle = mk(x.length / sr);
      for (let i = 0; i < jingle.length; i++) { const t = i / sr; jingle[i] = r() * Math.exp(-t / p.d) * (1 + 0.6 * Math.sin(2 * Math.PI * 28 * t)); }
      biquad(jingle, sr, 'bp', 7500, 2);
      for (let i = 0; i < x.length; i++) x[i] += 0.8 * jingle[i];
      return x;
    }
    case 'wood': {
      const x = mk(0.15);
      for (let i = 0; i < x.length; i++) { const t = i / sr; x[i] = Math.sin(2 * Math.PI * p.f * t) * Math.exp(-t / p.d); }
      return biquad(x, sr, 'bp', p.f, 3);
    }
    case 'tri': {
      const x = mk(p.d * 4);
      for (let i = 0; i < x.length; i++) { const t = i / sr; x[i] = (Math.sin(2 * Math.PI * p.f * t) + 0.4 * Math.sin(2 * Math.PI * p.f * 2.76 * t) + 0.2 * Math.sin(2 * Math.PI * p.f * 5.4 * t)) * Math.exp(-t / p.d); }
      return x;
    }
    case 'zap': {
      const x = mk(p.d * 4);
      let ph = 0;
      for (let i = 0; i < x.length; i++) { const t = i / sr; ph += (p.f1 + (p.f0 - p.f1) * Math.exp(-t / (p.d * 0.5))) / sr; x[i] = Math.sin(2 * Math.PI * ph) * Math.exp(-t / p.d); }
      return x;
    }
    case 'bell': {
      const x = mk(p.d * 4);
      const ratios = [1, 2.01, 2.74, 3.76, 5.2], amps = [1, 0.6, 0.45, 0.3, 0.2];
      for (let i = 0; i < x.length; i++) { const t = i / sr; let v = 0; for (let k = 0; k < 5; k++) v += amps[k] * Math.sin(2 * Math.PI * p.f * ratios[k] * t) * Math.exp(-t / (p.d / (1 + k * 0.5))); x[i] = v; }
      return x;
    }
    case 'click': {
      const x = mk(0.05);
      for (let i = 0; i < x.length; i++) x[i] = r() * Math.exp(-i / (p.d * sr));
      return biquad(x, sr, 'bp', 3500, 1.5);
    }
  }
}

// ------------------------------------------------------------------------------- sound library
/** `takes`: how many slightly different versions exist (1 for the drum machines). */
export interface DrumSound { name: string; make: (sr: number, seed: number) => Float32Array; takes: number; }
const K = (name: string, p: Kick): DrumSound => ({ name, make: (sr, s) => kick(p, sr, s), takes: 1 });
const S = (name: string, p: Snare): DrumSound => ({ name, make: (sr, s) => snare(p, sr, s), takes: 1 });
const C = (name: string, p: Clap): DrumSound => ({ name, make: (sr, s) => clap(p, sr, s), takes: 1 });
const H = (name: string, p: Hat): DrumSound => ({ name, make: (sr, s) => hat(p, sr, s), takes: 1 });
const P = (name: string, p: Perc): DrumSound => ({ name, make: (sr, s) => perc(p, sr, s), takes: 1 });

const snareBase = { t1: 185, t2: 330, td: 0.08, nd: 0.18, hp: 1200, lp: 9000, tm: 0.5, nm: 0.8, len: 0.45 };
const clapBase = { n: 4, gap: 9, bd: 0.006, tail: 0.18, bp: 1100, q: 1.2, len: 0.6 };

const MACHINES: DrumSound[][] = [
  [ // Kick (16)
    K('808 Long', { f0: 120, f1: 46, pd: 0.06, ad: 1.0, hold: 0.25, len: 1.8, click: 0.15, drive: 1.2 }),
    K('808 Short', { f0: 130, f1: 50, pd: 0.05, ad: 0.32, len: 0.8, click: 0.2, drive: 1.1 }),
    K('808 Distorted', { f0: 140, f1: 48, pd: 0.05, ad: 0.8, hold: 0.2, len: 1.5, click: 0.2, drive: 4 }),
    K('808 Low', { f0: 95, f1: 37, pd: 0.07, ad: 1.2, hold: 0.25, len: 1.9, click: 0.1, drive: 1.3 }),
    K('909 Kick', { f0: 260, f1: 52, pd: 0.025, ad: 0.3, len: 0.6, click: 0.5, drive: 1.6 }),
    K('909 Hard', { f0: 320, f1: 55, pd: 0.02, ad: 0.27, len: 0.55, click: 0.7, drive: 2.5 }),
    K('Punch', { f0: 220, f1: 60, pd: 0.03, ad: 0.2, len: 0.45, click: 0.4, drive: 2 }),
    K('Deep Sub', { f0: 90, f1: 40, pd: 0.08, ad: 0.7, len: 1.2, click: 0, drive: 1 }),
    K('Boom', { f0: 160, f1: 42, pd: 0.09, ad: 0.55, len: 1.0, click: 0.1, drive: 1.4 }),
    K('Tight', { f0: 240, f1: 70, pd: 0.015, ad: 0.11, len: 0.3, click: 0.6, drive: 1.5 }),
    K('Click Kick', { f0: 400, f1: 65, pd: 0.01, ad: 0.17, len: 0.35, click: 1, drive: 1.3 }),
    K('Thump', { f0: 150, f1: 55, pd: 0.04, ad: 0.24, len: 0.5, click: 0.1, drive: 1.2 }),
    K('Dusty Thud', { f0: 130, f1: 50, pd: 0.05, ad: 0.28, len: 0.55, click: 0.05, drive: 1.8, noise: 0.15 }),
    K('Rumble', { f0: 180, f1: 45, pd: 0.05, ad: 0.85, len: 1.4, click: 0.2, drive: 3 }),
    K('Soft Kick', { f0: 140, f1: 55, pd: 0.04, ad: 0.24, len: 0.5, click: 0, drive: 1 }),
    K('Hard Clip', { f0: 280, f1: 50, pd: 0.03, ad: 0.45, len: 0.8, click: 0.6, drive: 6 }),
  ],
  [ // Snare (16)
    S('909 Snare', snareBase),
    S('808 Snare', { ...snareBase, t1: 175, t2: 225, td: 0.12, nd: 0.12, hp: 900, lp: 7000, tm: 0.7, nm: 0.6 }),
    S('Trap Snare', { ...snareBase, t1: 200, t2: 0, td: 0.06, nd: 0.22, hp: 1800, lp: 12000, tm: 0.35, nm: 1, snap: 0.6 }),
    S('Tight Snare', { ...snareBase, td: 0.04, nd: 0.08, len: 0.25 }),
    S('Fat Snare', { ...snareBase, t1: 150, t2: 260, td: 0.12, nd: 0.3, lp: 6000, len: 0.6 }),
    S('Crack', { ...snareBase, hp: 2500, nd: 0.1, snap: 1, tm: 0.4 }),
    S('Deep Snare', { ...snareBase, t1: 120, t2: 190, td: 0.15, nd: 0.2, lp: 5000 }),
    S('Piccolo', { ...snareBase, t1: 320, t2: 520, td: 0.05, nd: 0.12, hp: 2200 }),
    S('Noise Snap', { ...snareBase, tm: 0.1, nm: 1, nd: 0.14, hp: 2000 }),
    S('Brush', { ...snareBase, tm: 0.05, nm: 0.9, nd: 0.25, hp: 3000, attack: 0.012 }),
    S('Lo-Fi Snare', { ...snareBase, lp: 4200, nd: 0.16, drive: 2 }),
    S('Gated', { ...snareBase, nd: 0.4, gate: 0.14, len: 0.4 }),
    S('Rimshot', { ...snareBase, t1: 400, t2: 820, td: 0.03, nd: 0.06, tm: 0.9, len: 0.25 }),
    S('Bright Snare', { ...snareBase, hp: 3500, lp: 15000 }),
    S('Dirty Snare', { ...snareBase, drive: 3.5, nd: 0.2 }),
    S('Soft Snare', { ...snareBase, attack: 0.005, nd: 0.15, lp: 5000, tm: 0.4 }),
  ],
  [ // Clap (16)
    C('909 Clap', clapBase),
    C('808 Clap', { ...clapBase, n: 3, gap: 11, tail: 0.22, bp: 950 }),
    C('Trap Clap', { ...clapBase, gap: 7, tail: 0.12, bp: 1500, q: 0.9 }),
    C('Tight Clap', { ...clapBase, tail: 0.07, len: 0.3 }),
    C('Wide Clap', { ...clapBase, gap: 14 }),
    C('Big Room', { ...clapBase, tail: 0.4, len: 1.1 }),
    C('Snappy', { ...clapBase, bp: 2200 }),
    C('Dusty Clap', { ...clapBase, bp: 800, q: 2 }),
    C('Finger Snap', { ...clapBase, n: 1, tail: 0.05, bp: 2800, q: 3, len: 0.25 }),
    C('Stack', { ...clapBase, n: 6, gap: 6 }),
    C('Room Clap', { ...clapBase, tail: 0.3, bp: 1200, len: 0.9 }),
    C('Low Clap', { ...clapBase, bp: 700 }),
    C('High Clap', { ...clapBase, bp: 2600 }),
    C('Short Clap', { ...clapBase, tail: 0.04, len: 0.2 }),
    C('Gated Clap', { ...clapBase, tail: 0.3, gate: 0.12 }),
    C('Slap', { ...clapBase, n: 2, gap: 5, tail: 0.1, bp: 1800 }),
  ],
  [ // Closed Hat (16)
    H('808 Closed', { metal: 0.8, decay: 0.04, hp: 7000, len: 0.25 }),
    H('909 Closed', { metal: 0.5, decay: 0.05, hp: 8000, len: 0.25 }),
    H('Trap Tick', { metal: 0.6, decay: 0.025, hp: 9000, len: 0.15 }),
    H('Tight Hat', { metal: 0.6, decay: 0.02, hp: 8000, len: 0.12 }),
    H('Loose Hat', { metal: 0.6, decay: 0.09, hp: 7500, len: 0.45 }),
    H('Noise Hat', { metal: 0, decay: 0.045, hp: 8000, len: 0.25 }),
    H('Metal Hat', { metal: 1, decay: 0.05, hp: 6500, len: 0.25 }),
    H('Dark Hat', { metal: 0.6, decay: 0.05, hp: 4000, lp: 7000, len: 0.25 }),
    H('Bright Hat', { metal: 0.5, decay: 0.04, hp: 10500, len: 0.2 }),
    H('Dusty Hat', { metal: 0.4, decay: 0.05, hp: 5000, lp: 8000, len: 0.25 }),
    H('Shaker Hat', { metal: 0, decay: 0.05, hp: 6000, attack: 0.008, len: 0.3 }),
    H('Crisp Hat', { metal: 0.6, decay: 0.035, hp: 9000, scale: 1.3, len: 0.2 }),
    H('Low Hat', { metal: 0.7, decay: 0.05, hp: 5000, scale: 0.7, len: 0.25 }),
    H('Pedal Hat', { metal: 0.7, decay: 0.06, hp: 6000, attack: 0.004, len: 0.3 }),
    H('Chick', { metal: 0.8, decay: 0.03, hp: 7000, scale: 0.85, len: 0.18 }),
    H('Sizzle Tick', { metal: 0.3, decay: 0.07, hp: 11000, len: 0.35 }),
  ],
  [ // Open Hat (16)
    H('808 Open', { metal: 0.8, decay: 0.45, hp: 7000, len: 2.0 }),
    H('909 Open', { metal: 0.5, decay: 0.35, hp: 8000, len: 1.6 }),
    H('Trap Open', { metal: 0.6, decay: 0.3, hp: 9000, len: 1.4 }),
    H('Long Open', { metal: 0.6, decay: 0.8, hp: 7500, len: 3.2 }),
    H('Short Open', { metal: 0.6, decay: 0.18, hp: 7500, len: 0.9 }),
    H('Noise Open', { metal: 0, decay: 0.35, hp: 8000, len: 1.6 }),
    H('Metal Open', { metal: 1, decay: 0.4, hp: 6500, len: 1.8 }),
    H('Dark Open', { metal: 0.6, decay: 0.4, hp: 4000, lp: 7000, len: 1.8 }),
    H('Bright Open', { metal: 0.5, decay: 0.35, hp: 10500, len: 1.6 }),
    H('Dusty Open', { metal: 0.4, decay: 0.35, hp: 5000, lp: 8000, len: 1.6 }),
    H('Ride', { metal: 1, decay: 1.0, hp: 3000, scale: 0.6, len: 3.5 }),
    H('Crash', { metal: 0.45, decay: 1.2, hp: 2500, len: 4.0 }),
    H('Sizzle Open', { metal: 0.3, decay: 0.5, hp: 11000, len: 2.2 }),
    H('Half Open', { metal: 0.6, decay: 0.14, hp: 7500, len: 0.7 }),
    H('Washy Open', { metal: 0.4, decay: 0.6, hp: 6000, len: 2.6 }),
    H('Low Open', { metal: 0.7, decay: 0.4, hp: 5000, scale: 0.7, len: 1.8 }),
  ],
  [ // Rim / Perc (18)
    P('808 Rim', { k: 'rim', f: 1700, d: 0.012, click: 0.3 }),
    P('909 Rim', { k: 'rim', f: 2200, d: 0.008, click: 0.6 }),
    P('Clave', { k: 'wood', f: 2500, d: 0.03 }),
    P('808 Cowbell', { k: 'cow', f1: 540, f2: 800, d: 0.18 }),
    P('High Cowbell', { k: 'cow', f1: 700, f2: 1040, d: 0.12 }),
    P('Low Tom', { k: 'tom', f0: 140, f1: 90, d: 0.22, noise: 0.15 }),
    P('Mid Tom', { k: 'tom', f0: 200, f1: 135, d: 0.18, noise: 0.15 }),
    P('High Tom', { k: 'tom', f0: 290, f1: 200, d: 0.15, noise: 0.15 }),
    P('Low Conga', { k: 'tom', f0: 260, f1: 200, d: 0.12, noise: 0.05 }),
    P('High Conga', { k: 'tom', f0: 380, f1: 320, d: 0.09, noise: 0.05 }),
    P('Bongo', { k: 'tom', f0: 520, f1: 440, d: 0.06, noise: 0.08 }),
    P('Shaker', { k: 'shake', d: 0.04, attack: 0.02, hp: 5000 }),
    P('Tambourine', { k: 'tamb', d: 0.12 }),
    P('Woodblock', { k: 'wood', f: 1100, d: 0.04 }),
    P('Triangle', { k: 'tri', f: 2200, d: 0.5 }),
    P('Zap', { k: 'zap', f0: 2400, f1: 120, d: 0.06 }),
    P('Bell', { k: 'bell', f: 880, d: 0.6 }),
    P('Vinyl Click', { k: 'click', d: 0.004 }),
  ],
];

/** What a project file stores is the index in this list: new sounds are only ever appended. */
export const LIBRARY: DrumSound[][] = MACHINES.map((list, ch) => [
  ...list, ...LIVE_LIBRARY[ch].map((l) => ({ name: l.name, make: (sr: number, seed: number) => l.make(sr, rng(seed)), takes: LIVE_VARIANTS })),
]);
/** Index of the first live sound of every channel (menus put a heading there). */
export const LIVE_FROM = MACHINES.map((list) => list.length);
const live = (...names: string[]) => names.map((n, ch) => LIVE_FROM[ch] + LIVE_LIBRARY[ch].findIndex((l) => l.name === n));

/** Default sound per channel for each kit. */
export const KIT_DEFAULTS: number[][] = [
  [0, 2, 2, 2, 2, 0],   // Trap / 808: 808 Long, Trap Snare, Trap Clap, Trap Tick, Trap Open, 808 Rim
  [4, 0, 0, 1, 1, 1],   // 909 Punch
  [12, 10, 7, 9, 9, 17], // Lo-Fi Dusty
  live('Live 22" Kick', 'Maple Snare', 'Small Group', 'Live Closed 14"', 'Live Open 14"', 'Live Mid Tom'),
  live('Jazz 18" Kick', 'Brush Tap', 'Live Snap', 'Foot Chick', 'Live Ride 20"', 'Live High Tom'),
  live('Surdo', 'Rim Shot', 'Flamenco Palmas', 'Egg Shaker', 'Ride Bell', 'Conga Open'),
  live('Darbuka Dum', 'Davul Cubuk', 'Kasik', 'Riq Jingles', 'Zil Open', 'Darbuka Tek'),
];

// ---------------------------------------------------------------------------- kit character
/** Live kits: reflections, tail in seconds, tone in Hz. */
const ROOMS: [number, number, number][] = [[0.5, 0.45, 6500], [0.4, 0.6, 4500], [0.35, 0.3, 7000], [0.45, 0.55, 5500]];
function character(x: Float32Array, sr: number, kit: number, seed: number): Float32Array {
  if (kit === 0) {
    for (let i = 0; i < x.length; i++) x[i] = sat(x[i], 1.15);
  } else if (kit === 1) {
    for (let i = 0; i < x.length; i++) x[i] = sat(x[i] * 1.1, 1.8);
  } else if (kit === 2) {
    const hold = Math.max(1, Math.round(sr / 16000)), q = 512, r = rng(seed ^ 0x5eed);
    let held = 0;
    for (let i = 0; i < x.length; i++) {
      if (i % hold === 0) held = Math.round(x[i] * q) / q;
      const crackle = r() > 0.9993 ? r() * 0.25 : 0;
      x[i] = sat(held + 0.006 * r() + crackle, 1.6);
    }
    biquad(x, sr, 'lp', 6500, 0.6);
    biquad(x, sr, 'hp', 35);
  } else {
    const [amount, seconds, tone] = ROOMS[kit - 3];
    return normalise(room(x, sr, amount, seconds, tone));
  }
  return normalise(x);
}

const cache = new Map<string, Float32Array>();
/** Mono samples of `sound` on drum channel `ch` with the kit's character (cached). */
export function drumSamples(ch: number, sound: number, kit: number, sr: number, take = 0): Float32Array {
  const key = `${sr}|${kit}|${ch}|${sound}|${take}`;
  let x = cache.get(key);
  if (x === undefined) {
    const lib = LIBRARY[ch];
    const s = lib[Math.max(0, Math.min(lib.length - 1, sound))];
    const seed = 1000 * (ch + 1) + sound * 17 + 7 + take * 7717;
    x = character(normalise(s.make(sr, seed)), sr, kit, seed);
    cache.set(key, x);
  }
  return x;
}

const buffers = new WeakMap<BaseAudioContext, Map<string, AudioBuffer>>();
function bufferFor(ctx: BaseAudioContext, ch: number, sound: number, kit: number, take: number): AudioBuffer {
  let m = buffers.get(ctx);
  if (m === undefined) { m = new Map(); buffers.set(ctx, m); }
  const key = `${kit}|${ch}|${sound}|${take}`;
  let b = m.get(key);
  if (b === undefined) {
    const x = drumSamples(ch, sound, kit, ctx.sampleRate, take);
    b = ctx.createBuffer(1, x.length, ctx.sampleRate);
    b.copyToChannel(x as Float32Array<ArrayBuffer>, 0);
    m.set(key, b);
  }
  return b;
}

/** Warms the cache for the sounds a project uses (no audible effect). */
export function prepareDrums(ctx: BaseAudioContext, kit: number, drums: readonly DrumVoiceSettings[]): void {
  drums.forEach((d, ch) => { if (d.sample) sampleBuffer(ctx, d.sample); else bufferFor(ctx, ch, d.sound, kit, 0); });
  // the other takes of live sounds one by one, between frames (at most ~50 ms each)
  const rest = drums.flatMap((d, ch) => (d.sample ? [] : Array.from({ length: takesOf(ch, d.sound) - 1 }, (_, k) => () => { bufferFor(ctx, ch, d.sound, kit, k + 1); })));
  const next = () => { rest.shift()?.(); if (rest.length > 0) setTimeout(next, 0); };
  if (rest.length > 0) setTimeout(next, 0);
}

export const takesOf = (ch: number, sound: number): number => LIBRARY[ch][sound]?.takes ?? 1;

/** A user sample plays as it is: no kit character, no normalising. */
export interface DrumVoiceSettings { sound: number; pitch: number; decay: number; sample?: UserSample | null; }

const sampleBuffers = new WeakMap<BaseAudioContext, WeakMap<UserSample, AudioBuffer>>();
function sampleBuffer(ctx: BaseAudioContext, s: UserSample): AudioBuffer {
  let m = sampleBuffers.get(ctx);
  if (m === undefined) { m = new WeakMap(); sampleBuffers.set(ctx, m); }
  let b = m.get(s);
  if (b === undefined) {
    const x = decodeSample(s);
    b = ctx.createBuffer(1, x.length, SAMPLE_RATE);
    b.copyToChannel(x, 0);
    m.set(s, b);
  }
  return b;
}

interface Voice { src: AudioBufferSourceNode; gain: GainNode; start: number; end: number; ch: number; sample: boolean; }

/** Plays drum hits at exact AudioContext times (AudioBufferSourceNode.start(when)). The same class
    drives the live context and the OfflineAudioContext of the .wav export. */
export class DrumPlayer {
  private readonly ctx: BaseAudioContext;
  private openHats: Voice[] = [];
  private voices: Voice[] = [];

  constructor(ctx: BaseAudioContext) { this.ctx = ctx; }

  play(dest: AudioNode, when: number, ch: number, kit: number, s: DrumVoiceSettings, vel: number, take = 0): void {
    const ctx = this.ctx;
    const buf = s.sample ? sampleBuffer(ctx, s.sample) : bufferFor(ctx, ch, s.sound, kit, take % takesOf(ch, s.sound));
    const rate = Math.pow(2, s.pitch / 12);
    const natural = buf.duration / rate;
    const decay = Math.max(0.05, Math.min(1, s.decay));
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = rate;
    const gain = ctx.createGain();
    const v = Math.max(0, Math.min(1, vel));
    gain.gain.setValueAtTime(v * v * 0.9 + 0.1 * v, when);
    let end = when + natural;
    if (decay < 0.999) {
      const hold = when + natural * decay * 0.35;
      gain.gain.setTargetAtTime(0, hold, Math.max(0.004, natural * decay * 0.18));
      end = Math.min(end, hold + natural * decay * 0.9 + 0.02);
    }
    if (takesOf(ch, s.sound) > 1 && v < 0.95) { // a softer stroke is a darker one
      const tone = ctx.createBiquadFilter();
      tone.type = 'lowpass'; tone.Q.value = 0.5; tone.frequency.value = 1800 * Math.pow(2, 3 * v);
      src.connect(tone).connect(gain).connect(dest);
    } else src.connect(gain).connect(dest);

    // choke group: a closed hat, or a new open hat, cuts the open hats that started before it
    if (ch === CH_INDEX || ch === OH_INDEX) {
      for (const o of this.openHats) {
        if (o.start < when && o.end > when) {
          o.gain.gain.cancelScheduledValues(when);
          o.gain.gain.setTargetAtTime(0, when, 0.006);
          try { o.src.stop(when + 0.05); } catch { /* already stopped */ }
          o.end = when + 0.05;
        }
      }
      this.openHats = this.openHats.filter((o) => o.end > when);
    }

    // a user sample (often a loop or a vocal) is cut off by the next hit of its own channel
    for (const o of this.voices) if (o.sample && o.ch === ch && o.start < when && o.end > when) {
      o.gain.gain.cancelScheduledValues(when);
      o.gain.gain.setTargetAtTime(0, when, 0.004);
      try { o.src.stop(when + 0.04); } catch { /* already stopped */ }
      o.end = when + 0.04;
    }

    src.start(when);
    src.stop(end + 0.01);
    const voice = { src, gain, start: when, end, ch, sample: !!s.sample };
    if (ch === OH_INDEX) this.openHats.push(voice);
    this.voices.push(voice);
    if (this.voices.length > 64) {
      const now = ctx.currentTime;
      this.voices = this.voices.filter((x) => x.end > now);
    }
  }

  /** Stops everything that is playing or scheduled (live Stop / Panic). */
  stopAll(): void {
    const t = this.ctx.currentTime;
    for (const v of this.voices) {
      try { v.gain.gain.cancelScheduledValues(t); v.gain.gain.setTargetAtTime(0, t, 0.005); v.src.stop(t + 0.04); } catch { /* ended */ }
    }
    this.voices = [];
    this.openHats = [];
  }
}
