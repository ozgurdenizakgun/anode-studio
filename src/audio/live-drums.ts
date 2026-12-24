// Live drums and percussion, synthesised like the electronic library in drums.ts (no recordings):
// struck membranes as sums of decaying drumhead modes, wood and metal as inharmonic resonators,
// cymbals as a cloud of partials plus a noise wash, hands and brushes as shaped noise.
//
// A real player never hits the same way twice, so every live sound exists in LIVE_VARIANTS
// slightly different takes (tuning, strike position, noise) that the timeline rotates through.

export const LIVE_VARIANTS = 3;

export type Rng = () => number;
export interface LiveSound { name: string; make: (sr: number, r: Rng) => Float32Array; }

const TAU = 2 * Math.PI;
const buf = (sec: number, sr: number) => new Float32Array(Math.round(sec * sr));

/** Two-pole band-pass / low-pass / high-pass (RBJ), in place. */
function filt(x: Float32Array, sr: number, type: 'lp' | 'hp' | 'bp', f: number, q = 0.707): Float32Array {
  const w = (TAU * Math.min(f, sr * 0.45)) / sr, c = Math.cos(w), al = Math.sin(w) / (2 * q), a0 = 1 + al;
  const b0 = (type === 'lp' ? (1 - c) / 2 : type === 'hp' ? (1 + c) / 2 : al) / a0;
  const b1 = (type === 'lp' ? 1 - c : type === 'hp' ? -(1 + c) : 0) / a0, b2 = type === 'bp' ? -b0 : b0;
  const a1 = (-2 * c) / a0, a2 = (1 - al) / a0;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) { const v = x[i], y = b0 * v + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2; x2 = x1; x1 = v; y2 = y1; y1 = y; x[i] = y; }
  return x;
}

/** Adds a decaying partial. `bend` raises the pitch at the strike (a tightened skin). */
function partial(x: Float32Array, sr: number, f: number, amp: number, decay: number, start = 0, bend = 0): void {
  if (f > sr * 0.45 || amp === 0) return;
  const from = Math.round(start * sr), n = Math.min(x.length - from, Math.round(decay * 7 * sr)), k = Math.exp(-1 / (decay * sr)), rise = 0.0004 * sr;
  if (bend === 0) { // rotating phasor: no sine per sample
    const c = Math.cos((TAU * f) / sr), s = Math.sin((TAU * f) / sr);
    let re = 1, im = 0;
    for (let i = 0; i < n; i++) { x[from + i] += amp * im * Math.min(1, i / rise); const t = (re * c - im * s) * k; im = (re * s + im * c) * k; re = t; }
    return;
  }
  let ph = 0, env = 1, b = bend;
  const kb = Math.exp(-1 / (0.028 * sr));
  for (let i = 0; i < n; i++) { x[from + i] += amp * env * Math.sin(ph) * Math.min(1, i / rise); ph += (TAU * f * (1 + b)) / sr; env *= k; b *= kb; }
}

interface Burst { amp: number; d: number; hp?: number; lp?: number; at?: number; attack?: number; bp?: number; q?: number; }
function burst(x: Float32Array, sr: number, r: Rng, p: Burst): void {
  const from = Math.round((p.at ?? 0) * sr), att = p.attack ?? 0.0004, n = Math.min(x.length - from, Math.round((p.d * 7 + att) * sr));
  if (n <= 0) return;
  const y = new Float32Array(n);
  for (let i = 0; i < n; i++) y[i] = r();
  if (p.hp) filt(y, sr, 'hp', p.hp);
  if (p.lp) filt(y, sr, 'lp', p.lp);
  if (p.bp) filt(y, sr, 'bp', p.bp, p.q ?? 1);
  let e = 0;
  for (let i = 0; i < n; i++) e += y[i] * y[i];
  const g = p.amp / (Math.sqrt(e / n) * 3 + 1e-9); // level independent of the band width
  for (let i = 0; i < n; i++) { const t = i / sr; x[from + i] += g * y[i] * Math.min(1, t / att) * Math.exp(-Math.max(0, t - att) / p.d); }
}

const vary = (r: Rng, amount: number) => 1 + amount * r();

// ---------------------------------------------------------------------------------- membranes
/** Modes of a circular drumhead relative to the lowest one, and how strongly a stroke near the
    middle (0) or near the rim (1) sounds them. */
const HEAD: [number, number, number][] = [[1, 1, 0.55], [1.594, 0.25, 1], [2.136, 0.18, 0.8], [2.296, 0.45, 0.4], [2.653, 0.1, 0.6], [2.918, 0.12, 0.5], [3.156, 0.06, 0.4], [3.6, 0.2, 0.3], [4.06, 0.05, 0.25], [4.83, 0.08, 0.2]];
interface Skin {
  f: number; d: number; len: number;
  /** strike position 0 middle ... 1 rim */ at?: number;
  /** pitch rise at the strike */ bend?: number;
  /** how much faster the higher modes die (1 = in proportion to their frequency) */ damp?: number;
  /** level of the modes above the lowest */ ring?: number;
  hit?: Burst; hit2?: Burst; shell?: [number, number, number][]; lp?: number;
}
const skin = (p: Skin) => (sr: number, r: Rng): Float32Array => {
  const x = buf(p.len, sr), f = p.f * vary(r, 0.012), at = Math.min(1, Math.max(0, (p.at ?? 0.3) + 0.08 * r()));
  HEAD.forEach(([ratio, middle, rim], k) => {
    const a = (middle + (rim - middle) * at) * (k === 0 ? 1 : p.ring ?? 1) * vary(r, 0.1);
    partial(x, sr, f * ratio, a, p.d / Math.pow(ratio, p.damp ?? 1), 0, p.bend ?? 0);
  });
  for (const [sf, sa, sd] of p.shell ?? []) partial(x, sr, sf * vary(r, 0.01), sa, sd);
  if (p.hit) burst(x, sr, r, { ...p.hit, amp: p.hit.amp * vary(r, 0.12) });
  if (p.hit2) burst(x, sr, r, p.hit2);
  return p.lp ? filt(x, sr, 'lp', p.lp) : x;
};

interface SnareP { f: number; d: number; wires: number; wd: number; hp: number; lp: number; stick: number; at?: number; ring?: number; shell?: [number, number, number][]; }
/** Batter head, shell, and the wires under the drum: noise that starts with the head and dies with it. */
const snare = (p: SnareP) => (sr: number, r: Rng): Float32Array => {
  const x = skin({ f: p.f, d: p.d, len: Math.max(0.35, p.wd * 7), at: p.at ?? 0.35, ring: p.ring ?? 1, bend: 0.06, damp: 0.8, shell: p.shell, hit: { amp: p.stick, d: 0.0035, hp: 1800, lp: 12000 } })(sr, r);
  burst(x, sr, r, { amp: p.wires, d: p.wd, hp: p.hp, lp: p.lp, attack: 0.0015 });
  burst(x, sr, r, { amp: p.wires * 0.5, d: p.wd * 0.35, bp: 3300 * vary(r, 0.05), q: 0.8, at: 0.002 });
  return x;
};

// ----------------------------------------------------------------------------- cymbals, metal
interface Cym { len: number; d: number; lo: number; hi: number; n: number; wash: number; washD: number; hp: number; stick?: number; bell?: [number, number, number][]; swell?: number; shape?: number; }
/** The partials of a cymbal are so dense that only their cloud matters: `n` of them between lo and
    hi Hz (log-spread, the high ones dying first) under a noise wash. `shape` 0: fixed per size. */
const cymbal = (p: Cym) => (sr: number, r: Rng): Float32Array => {
  const x = buf(p.len, sr);
  let s = 7919 + (p.shape ?? 0) * 104729; // the same cymbal for every take: only the stroke varies
  const own = () => { s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff; return s / 0x7fffffff; };
  for (let k = 0; k < p.n; k++) {
    const u = (k + own()) / p.n, f = p.lo * Math.pow(p.hi / p.lo, u), a = (0.4 + own()) * vary(r, 0.35) / Math.sqrt(p.n);
    partial(x, sr, f, a, p.d * (0.5 + own()) * Math.pow(p.lo / f, 0.35), 0);
  }
  burst(x, sr, r, { amp: p.wash, d: p.washD, hp: p.hp, attack: p.swell ?? 0.001 });
  burst(x, sr, r, { amp: p.wash * 0.6, d: p.washD * 0.4, hp: p.hp * 1.8, attack: 0.0005 });
  if (p.stick) burst(x, sr, r, { amp: p.stick, d: 0.004, bp: 5200, q: 0.7 });
  for (const [f, a, d] of p.bell ?? []) partial(x, sr, f * vary(r, 0.002), a, d);
  return filt(x, sr, 'hp', p.lo * 0.7);
};

/** Bars, blocks and bells: a few inharmonic partials and the contact noise. */
const bar = (parts: [number, number, number][], hit: Burst, len: number, detune = 0.006) => (sr: number, r: Rng): Float32Array => {
  const x = buf(len, sr), v = vary(r, detune);
  for (const [f, a, d] of parts) partial(x, sr, f * v, a * vary(r, 0.12), d);
  burst(x, sr, r, hit);
  return x;
};

// ------------------------------------------------------------------------- hands, shaken things
/** `people` pairs of hands, each a little early or late, with their own palm resonance. */
const hands = (people: number, spread: number, f: number, d: number, len: number) => (sr: number, r: Rng): Float32Array => {
  const x = buf(len, sr);
  for (let k = 0; k < people; k++) {
    const at = people === 1 ? 0 : spread * (0.5 + 0.5 * r()), own = f * (1 + 0.28 * r());
    burst(x, sr, r, { amp: 0.8 + 0.2 * r(), d: d * vary(r, 0.2), bp: own, q: 1.6, at });
    burst(x, sr, r, { amp: 0.45, d: d * 0.4, bp: own * 2.3, q: 1.2, at });
    burst(x, sr, r, { amp: 0.5, d: 0.0015, hp: 2500, at });
  }
  return x;
};

/** Many small grains: beads, jingles, seeds. `f` rings each grain. */
const grains = (count: number, time: number, f: number, q: number, hp: number, gd: number, len: number, back = 0) => (sr: number, r: Rng): Float32Array => {
  const x = buf(len, sr);
  for (let k = 0; k < count; k++) {
    const u = (k + 0.5 + 0.5 * r()) / count, at = Math.max(0, u * time), swell = back > 0 ? 0.35 + 0.65 * Math.sin(Math.PI * Math.min(1, u * 1.1)) : Math.exp(-2.5 * u);
    burst(x, sr, r, { amp: 0.5 * swell * vary(r, 0.4), d: gd, bp: f * vary(r, 0.12), q, at });
  }
  return filt(x, sr, 'hp', hp);
};
const layer = (...parts: ((sr: number, r: Rng) => Float32Array)[]) => (sr: number, r: Rng): Float32Array => {
  const all = parts.map((p) => p(sr, r)), out = new Float32Array(Math.max(...all.map((a) => a.length)));
  for (const a of all) for (let i = 0; i < a.length; i++) out[i] += a[i];
  return out;
};
const gain = (g: number, make: (sr: number, r: Rng) => Float32Array) => (sr: number, r: Rng): Float32Array => { const x = make(sr, r); for (let i = 0; i < x.length; i++) x[i] *= g; return x; };

// -------------------------------------------------------------------------------- the library
const L = (name: string, make: (sr: number, r: Rng) => Float32Array): LiveSound => ({ name, make });

const DARBUKA: Record<'dum' | 'tek' | 'ka', (sr: number, r: Rng) => Float32Array> = {
  dum: skin({ f: 92, d: 0.2, len: 0.8, at: 0.05, bend: 0.12, ring: 0.45, shell: [[240, 0.18, 0.05]], hit: { amp: 0.3, d: 0.006, hp: 500, lp: 4000 } }),
  tek: skin({ f: 370, d: 0.075, len: 0.45, at: 0.95, ring: 1.5, damp: 0.5, bend: 0.02, shell: [[1650, 0.35, 0.035], [2780, 0.28, 0.025]], hit: { amp: 0.75, d: 0.004, hp: 2200 } }),
  ka: skin({ f: 350, d: 0.05, len: 0.35, at: 0.85, ring: 1.3, damp: 0.6, shell: [[1500, 0.25, 0.022]], hit: { amp: 0.6, d: 0.005, hp: 1500, lp: 8000 } }),
};
const jingle = (level: number, time: number, count = 9) => gain(level, grains(count, time, 7400, 9, 4500, 0.03, time + 0.35));

/** Sounds appended to each of the six drum channels (order = saved in project files: only append). */
export const LIVE_LIBRARY: LiveSound[][] = [
  [ // Kick
    L('Live 22" Kick', skin({ f: 54, d: 0.17, len: 0.8, at: 0, bend: 0.5, ring: 0.35, hit: { amp: 0.42, d: 0.005, bp: 2900, q: 0.8 }, hit2: { amp: 0.22, d: 0.03, bp: 420, q: 0.8 } })),
    L('Live 20" Tight', skin({ f: 62, d: 0.1, len: 0.5, at: 0, bend: 0.6, ring: 0.3, hit: { amp: 0.6, d: 0.004, bp: 3600, q: 0.8 }, hit2: { amp: 0.25, d: 0.02, bp: 500, q: 0.8 } })),
    L('Jazz 18" Kick', skin({ f: 72, d: 0.3, len: 1.3, at: 0.1, bend: 0.12, ring: 0.7, hit: { amp: 0.16, d: 0.006, lp: 1800, hp: 200 } })),
    L('Rock Kick', skin({ f: 50, d: 0.2, len: 0.9, at: 0, bend: 0.8, ring: 0.3, hit: { amp: 0.85, d: 0.005, bp: 4200, q: 0.7 }, hit2: { amp: 0.35, d: 0.035, bp: 320, q: 0.9 } })),
    L('Felt Beater', skin({ f: 57, d: 0.2, len: 0.9, at: 0, bend: 0.3, ring: 0.3, hit: { amp: 0.18, d: 0.01, lp: 900 } })),
    L('Cajon Bass', skin({ f: 78, d: 0.09, len: 0.5, at: 0.1, bend: 0.2, ring: 0.5, shell: [[210, 0.3, 0.035], [330, 0.15, 0.025]], hit: { amp: 0.25, d: 0.008, lp: 2500, hp: 200 } })),
    L('Davul', skin({ f: 63, d: 0.4, len: 1.8, at: 0.2, bend: 0.22, ring: 0.8, shell: [[172, 0.25, 0.1]], hit: { amp: 0.4, d: 0.008, hp: 300, lp: 3500 } })),
    L('Darbuka Dum', DARBUKA.dum),
    L('Bendir Dum', skin({ f: 84, d: 0.3, len: 1.2, at: 0.25, bend: 0.08, ring: 0.9, hit: { amp: 0.25, d: 0.008, hp: 300, lp: 3000 }, hit2: { amp: 0.22, d: 0.12, bp: 950, q: 0.8 } })),
    L('Surdo', skin({ f: 68, d: 0.55, len: 2.2, at: 0.15, bend: 0.1, ring: 0.5, hit: { amp: 0.14, d: 0.01, lp: 1200 } })),
  ],
  [ // Snare
    L('Maple Snare', snare({ f: 188, d: 0.085, wires: 0.8, wd: 0.075, hp: 1500, lp: 11000, stick: 0.8, shell: [[410, 0.2, 0.04]] })),
    L('Steel Snare', snare({ f: 205, d: 0.12, wires: 0.8, wd: 0.085, hp: 1800, lp: 15000, stick: 0.9, ring: 1.4, shell: [[965, 0.25, 0.12], [1720, 0.15, 0.09]] })),
    L('Fat Snare', snare({ f: 148, d: 0.11, wires: 0.75, wd: 0.1, hp: 900, lp: 7500, stick: 0.6 })),
    L('Rim Shot', snare({ f: 215, d: 0.1, wires: 0.65, wd: 0.075, hp: 1600, lp: 14000, stick: 1.2, at: 0.9, ring: 1.6, shell: [[1180, 0.6, 0.05], [2350, 0.3, 0.03]] })),
    L('Ghost Note', snare({ f: 196, d: 0.05, wires: 0.5, wd: 0.045, hp: 1800, lp: 8000, stick: 0.25, at: 0.6 })),
    L('Cross Stick', bar([[1180, 1, 0.014], [1760, 0.6, 0.01], [430, 0.4, 0.02], [2900, 0.25, 0.006]], { amp: 0.5, d: 0.002, hp: 1500 }, 0.2)),
    L('Brush Tap', layer(gain(0.35, skin({ f: 185, d: 0.05, len: 0.4, at: 0.4 })), (sr, r) => { const x = buf(0.4, sr); burst(x, sr, r, { amp: 0.8, d: 0.045, hp: 1200, lp: 8000, attack: 0.003 }); return x; })),
    L('Brush Sweep', (sr, r) => { const x = buf(0.6, sr); burst(x, sr, r, { amp: 0.8, d: 0.09, hp: 1500, lp: 7000, attack: 0.11 }); return x; }),
    L('Cajon Slap', layer(skin({ f: 235, d: 0.045, len: 0.35, at: 0.9, ring: 1.2, hit: { amp: 0.8, d: 0.004, hp: 1800 } }), (sr, r) => { const x = buf(0.35, sr); burst(x, sr, r, { amp: 0.5, d: 0.045, hp: 2600, lp: 9000, attack: 0.001 }); return x; })),
    L('Trampet', snare({ f: 260, d: 0.06, wires: 0.95, wd: 0.06, hp: 2200, lp: 13000, stick: 0.9 })),
    L('Davul Cubuk', skin({ f: 330, d: 0.06, len: 0.4, at: 1, ring: 1.4, damp: 0.6, shell: [[1950, 0.4, 0.02]], hit: { amp: 0.9, d: 0.004, hp: 2500 } })),
    L('Darbuka Slap', skin({ f: 410, d: 0.04, len: 0.3, at: 0.8, ring: 1.6, damp: 0.5, hit: { amp: 1.1, d: 0.007, hp: 1500, lp: 9000 } })),
  ],
  [ // Clap
    L('One Pair of Hands', hands(1, 0, 1300, 0.012, 0.25)),
    L('Two Friends', hands(2, 0.014, 1250, 0.013, 0.3)),
    L('Small Group', hands(6, 0.024, 1250, 0.014, 0.35)),
    L('Crowd Claps', hands(18, 0.05, 1200, 0.016, 0.45)),
    L('Flamenco Palmas', hands(3, 0.008, 1900, 0.007, 0.25)),
    L('Live Snap', bar([[2350, 0.8, 0.009], [3300, 0.4, 0.006]], { amp: 0.8, d: 0.004, bp: 2600, q: 1.5 }, 0.15, 0.03)),
    L('Kasik', layer(bar([[1720, 1, 0.014], [2650, 0.7, 0.01], [4100, 0.3, 0.006]], { amp: 0.5, d: 0.0015, hp: 2500 }, 0.2, 0.02), gain(0.5, bar([[1830, 1, 0.012], [2790, 0.6, 0.009]], { amp: 0.4, d: 0.0015, hp: 2500, at: 0.004 }, 0.2, 0.02)))),
    L('Foot Stomp', layer(skin({ f: 74, d: 0.06, len: 0.4, at: 0.1, bend: 0.3, ring: 0.6, hit: { amp: 0.6, d: 0.012, lp: 1200 } }), gain(0.2, hands(1, 0, 900, 0.01, 0.2)))),
  ],
  [ // Closed Hat
    L('Live Closed 14"', cymbal({ len: 0.35, d: 0.05, lo: 480, hi: 13000, n: 44, wash: 0.5, washD: 0.03, hp: 6000, stick: 0.35 })),
    L('Live Tight', cymbal({ len: 0.2, d: 0.022, lo: 520, hi: 14000, n: 36, wash: 0.5, washD: 0.014, hp: 6500, stick: 0.5 })),
    L('Live Loose', cymbal({ len: 0.7, d: 0.13, lo: 450, hi: 13000, n: 44, wash: 0.55, washD: 0.09, hp: 5200, stick: 0.3 })),
    L('Foot Chick', cymbal({ len: 0.3, d: 0.03, lo: 400, hi: 9000, n: 36, wash: 0.55, washD: 0.02, hp: 3500, swell: 0.006 })),
    L('Brush Hat', cymbal({ len: 0.35, d: 0.03, lo: 700, hi: 11000, n: 24, wash: 0.8, washD: 0.035, hp: 4500, swell: 0.006 })),
    L('Egg Shaker', grains(26, 0.075, 7000, 1.2, 3800, 0.004, 0.2, 1)),
    L('Riq Jingles', grains(9, 0.045, 7600, 10, 4500, 0.022, 0.3)),
    L('Maracas', grains(12, 0.04, 5200, 1.5, 2800, 0.005, 0.15)),
  ],
  [ // Open Hat
    L('Live Open 14"', cymbal({ len: 2.2, d: 0.45, lo: 420, hi: 13500, n: 60, wash: 0.55, washD: 0.35, hp: 4800, stick: 0.25 })),
    L('Live Half Open', cymbal({ len: 1.2, d: 0.22, lo: 440, hi: 13000, n: 52, wash: 0.6, washD: 0.16, hp: 5000, stick: 0.25 })),
    L('Live Ride 20"', cymbal({ len: 3.2, d: 0.95, lo: 360, hi: 11000, n: 60, wash: 0.16, washD: 0.5, hp: 3500, stick: 1.0, shape: 1 })),
    L('Ride Bell', cymbal({ len: 3.0, d: 0.8, lo: 420, hi: 10000, n: 40, wash: 0.08, washD: 0.4, hp: 3500, stick: 0.8, shape: 1, bell: [[742, 0.5, 0.9], [1395, 0.6, 0.8], [2130, 0.4, 0.55], [3280, 0.25, 0.4]] })),
    L('Brush Ride', cymbal({ len: 2.4, d: 0.7, lo: 380, hi: 10000, n: 48, wash: 0.4, washD: 0.22, hp: 3200, swell: 0.008, shape: 1 })),
    L('Live Crash 16"', cymbal({ len: 3.6, d: 1.0, lo: 330, hi: 14000, n: 64, wash: 0.8, washD: 0.7, hp: 2800, stick: 0.2, swell: 0.006, shape: 2 })),
    L('Splash 10"', cymbal({ len: 1.6, d: 0.35, lo: 620, hi: 15000, n: 48, wash: 0.8, washD: 0.22, hp: 4200, swell: 0.003, shape: 3 })),
    L('China', cymbal({ len: 2.6, d: 0.6, lo: 280, hi: 9500, n: 60, wash: 0.9, washD: 0.45, hp: 1900, swell: 0.004, shape: 4 })),
    L('Mallet Swell', cymbal({ len: 4.0, d: 1.2, lo: 300, hi: 9000, n: 56, wash: 0.7, washD: 0.8, hp: 2500, swell: 0.6, shape: 2 })),
    L('Zil Open', bar([[2620, 0.8, 0.5], [2668, 0.7, 0.45], [5470, 0.5, 0.3], [8150, 0.3, 0.2]], { amp: 0.3, d: 0.003, hp: 5000 }, 2.4, 0.004)),
  ],
  [ // Rim / Perc
    L('Darbuka Dum', DARBUKA.dum),
    L('Darbuka Tek', DARBUKA.tek),
    L('Darbuka Ka', DARBUKA.ka),
    L('Def Dum', layer(skin({ f: 118, d: 0.16, len: 0.7, at: 0.1, bend: 0.1, ring: 0.6, hit: { amp: 0.3, d: 0.006, hp: 400, lp: 4000 } }), jingle(0.25, 0.05))),
    L('Def Tek', layer(skin({ f: 420, d: 0.05, len: 0.4, at: 1, ring: 1.3, damp: 0.6, hit: { amp: 0.7, d: 0.003, hp: 2500 } }), jingle(0.55, 0.05))),
    L('Bendir', skin({ f: 128, d: 0.2, len: 0.9, at: 0.7, bend: 0.05, ring: 1, hit: { amp: 0.45, d: 0.005, hp: 1200 }, hit2: { amp: 0.25, d: 0.1, bp: 1300, q: 0.8 } })),
    L('Kasik', bar([[1720, 1, 0.014], [2650, 0.7, 0.01], [4100, 0.3, 0.006]], { amp: 0.5, d: 0.0015, hp: 2500 }, 0.2, 0.02)),
    L('Finger Zil', bar([[2740, 0.8, 0.22], [2795, 0.7, 0.2], [5630, 0.5, 0.14], [8420, 0.3, 0.1]], { amp: 0.5, d: 0.002, hp: 5000 }, 1.2, 0.004)),
    L('Conga Open', skin({ f: 208, d: 0.17, len: 0.8, at: 0.45, bend: 0.03, ring: 0.7, hit: { amp: 0.3, d: 0.005, hp: 700, lp: 5000 } })),
    L('Conga Low Open', skin({ f: 156, d: 0.2, len: 0.9, at: 0.45, bend: 0.03, ring: 0.7, hit: { amp: 0.28, d: 0.005, hp: 600, lp: 4500 } })),
    L('Conga Slap', skin({ f: 232, d: 0.05, len: 0.35, at: 0.9, ring: 1.4, damp: 0.5, hit: { amp: 1.0, d: 0.006, hp: 1400, lp: 9000 } })),
    L('Conga Mute', skin({ f: 200, d: 0.03, len: 0.25, at: 0.3, ring: 0.7, hit: { amp: 0.4, d: 0.006, hp: 400, lp: 3500 } })),
    L('Bongo High', skin({ f: 405, d: 0.08, len: 0.4, at: 0.6, bend: 0.02, ring: 1, hit: { amp: 0.6, d: 0.004, hp: 1500 } })),
    L('Bongo Low', skin({ f: 300, d: 0.1, len: 0.5, at: 0.5, bend: 0.02, ring: 0.9, hit: { amp: 0.45, d: 0.005, hp: 1200 } })),
    L('Djembe Tone', skin({ f: 265, d: 0.11, len: 0.6, at: 0.6, ring: 1.1, bend: 0.03, hit: { amp: 0.5, d: 0.005, hp: 1200 } })),
    L('Timbale', skin({ f: 330, d: 0.15, len: 0.9, at: 0.8, ring: 1.5, damp: 0.55, shell: [[1420, 0.35, 0.12], [2310, 0.25, 0.09]], hit: { amp: 0.7, d: 0.003, hp: 2500 } })),
    L('Live High Tom', skin({ f: 168, d: 0.22, len: 1.1, at: 0.3, bend: 0.1, ring: 0.7, hit: { amp: 0.45, d: 0.005, bp: 2800, q: 0.7 } })),
    L('Live Mid Tom', skin({ f: 124, d: 0.27, len: 1.3, at: 0.3, bend: 0.1, ring: 0.7, hit: { amp: 0.42, d: 0.006, bp: 2500, q: 0.7 } })),
    L('Live Floor Tom', skin({ f: 82, d: 0.36, len: 1.8, at: 0.3, bend: 0.1, ring: 0.7, hit: { amp: 0.38, d: 0.007, bp: 2200, q: 0.7 } })),
    L('Live Cowbell', bar([[562, 1, 0.07], [845, 0.9, 0.06], [1690, 0.4, 0.035], [2620, 0.3, 0.025], [3900, 0.15, 0.015]], { amp: 0.4, d: 0.003, hp: 2000 }, 0.5)),
    L('Agogo High', bar([[1210, 1, 0.14], [2480, 0.5, 0.09], [3990, 0.35, 0.06]], { amp: 0.3, d: 0.002, hp: 3000 }, 0.9)),
    L('Agogo Low', bar([[905, 1, 0.16], [1870, 0.5, 0.1], [3010, 0.35, 0.07]], { amp: 0.3, d: 0.002, hp: 2500 }, 1.0)),
    L('Claves', bar([[2480, 1, 0.022], [5100, 0.2, 0.01]], { amp: 0.25, d: 0.001, hp: 3000 }, 0.25)),
    L('Castanets', bar([[1950, 0.8, 0.008], [3150, 0.7, 0.006], [1420, 0.4, 0.01]], { amp: 0.7, d: 0.002, hp: 1800 }, 0.12, 0.03)),
    L('Guiro', grains(17, 0.17, 3100, 2.5, 1400, 0.0035, 0.3, 1)),
    L('Cabasa', grains(22, 0.06, 8200, 1.5, 4500, 0.004, 0.18, 1)),
    L('Live Tambourine', layer(grains(12, 0.05, 7800, 9, 4500, 0.045, 0.5), gain(0.3, skin({ f: 300, d: 0.03, len: 0.2, at: 0.8 })))),
    L('Cajon Tap', skin({ f: 260, d: 0.035, len: 0.25, at: 0.7, ring: 1.1, hit: { amp: 0.6, d: 0.004, hp: 1500, lp: 8000 } })),
  ],
];

/** The room a live kit stands in: a few early reflections and a short dark tail. */
export function room(x: Float32Array, sr: number, amount: number, seconds: number, tone: number): Float32Array {
  const taps: [number, number][] = [[0.0071, 0.5], [0.0113, -0.42], [0.0172, 0.36], [0.0237, -0.3], [0.0311, 0.25], [0.0419, 0.2]];
  const out = new Float32Array(x.length + Math.round(seconds * sr)), send = filt(x.slice(), sr, 'lp', tone);
  out.set(x);
  for (const [t, g] of taps) { const d = Math.round(t * sr); for (let i = 0; i < send.length && i + d < out.length; i++) out[i + d] += amount * g * send[i]; }
  // four comb filters with co-prime lengths, summed: enough diffusion under a drum
  for (const ms of [29.7, 37.1, 41.1, 43.7]) {
    const d = Math.round((ms / 1000) * sr), fb = Math.pow(10, (-3 * ms) / 1000 / seconds), line = new Float32Array(d);
    let lp = 0;
    for (let i = 0; i < out.length; i++) { const v = line[i % d]; lp += 0.35 * (v - lp); line[i % d] = (i < send.length ? send[i] : 0) + fb * lp; out[i] += amount * 0.16 * v; }
  }
  const fade = Math.min(out.length, Math.round(0.03 * sr));
  for (let i = 0; i < fade; i++) out[out.length - 1 - i] *= i / fade;
  return out;
}
