// Anode Studio project model: 3 Anode synth channels + 6 stock drum channels, 8 to 32 patterns
// of 1 or 2 bars, a song chain of 16 to 96 slots with filter automation, a mixer. Plain JSON (Save / Load / autosave).

import { L } from '../anode/web/src/ui/i18n';
import { KIT_DEFAULTS, KIT_NAMES, LIBRARY, NUM_DRUMS } from './audio/drums';
import { MAX_SAMPLE_SECONDS, SAMPLE_RATE } from './audio/samples';

export const SYNTH_NAMES = ['Bass', 'Chords', 'Lead'] as const;
export const NUM_SYNTHS = 3;
export const NUM_CHANNELS = NUM_SYNTHS + NUM_DRUMS; // mixer order: synths, then drums
/** A new project has this many patterns / song slots; both can grow up to the maximum. */
export const NUM_PATTERNS = 8, MAX_PATTERNS = 32;
export const SONG_SLOTS = 16, MAX_SONG_SLOTS = 96;
/** Range of the filter automation: octaves around the Cutoff knob. */
export const AUTO_MIN = -6, AUTO_MAX = 4;
export const MAX_STEPS = 32;
export const DEFAULT_VOICES = [2, 6, 4];
export const ROOT_NOTE = [36, 60, 72]; // what a click in the Channel Rack step grid plays
export const NOTE_MIN = 36, NOTE_MAX = 84; // C2 ... C6
export const VEL_NORMAL = 0.75, VEL_ACCENT = 1;

export interface Note { step: number; len: number; note: number; vel: number; }
export interface Pattern {
  name: string;
  length: 16 | 32;
  /** [drum channel][step]: 0 off, 1 normal, 2 accent. Always MAX_STEPS long. */
  drums: number[][];
  /** [synth channel] notes */
  notes: Note[][];
}
export interface Mix { gain: number; pan: number; mute: boolean; solo: boolean; delay: number; reverb: number; /** Sidechain depth 0 ... 1: how far each kick pushes this channel down (v1.2). */ duck: number; }
/** A user wavetable's source: mono 16-bit PCM (little endian, base64), at most 64 x 2048 samples.
    The mipmapped table is rebuilt from it when the project is loaded. Treated as immutable. */
export interface UserTable { name: string; pcm: string; }
/** `tables` (Osc A, Osc B) was added in v1.1; files without it load with no user tables. */
export interface SynthChannel { presetName: string; values: number[] | null; maxVoices: number; mix: Mix; tables: (UserTable | null)[]; }
/** A user sample of a drum channel (v1.2): mono 16-bit PCM at SAMPLE_RATE, little endian, base64,
    at most MAX_SAMPLE_SECONDS long. Treated as immutable. */
export interface UserSample { name: string; pcm: string; }
export interface DrumChannel { sound: number; pitch: number; decay: number; mix: Mix; sample: UserSample | null; }
export interface Master { gain: number; delayDiv: number; delayFeedback: number; delayReturn: number; reverbReturn: number; /** Sidechain release in seconds (v1.2). */ duckRelease: number; }
export interface Project {
  format: 'anode-studio';
  version: 1;
  name: string;
  bpm: number;
  swing: number;
  kit: number;
  mode: 'pattern' | 'song';
  current: number;
  patterns: Pattern[];
  song: (number | null)[];
  /** Filter automation in Song mode (v1.2): [synth][2 * slot] at the start and [2 * slot + 1] at the
      end of each slot, in octaves added to the Cutoff knob. */
  cutoff: number[][];
  synths: SynthChannel[];
  drums: DrumChannel[];
  master: Master;
}

export const DELAY_DIVS = [{ name: '1/8', beats: 0.5 }, { name: '3/16', beats: 0.75 }, { name: '1/4', beats: 1 },
  // added in v1.1, at the end: the index is what a project file stores
  { name: '1/16', beats: 0.25 }, { name: '1/8T', beats: 1 / 3 }, { name: '1/4T', beats: 2 / 3 }, { name: '3/8', beats: 1.5 }, { name: '1/2', beats: 2 }] as const;

const mix = (gain = 0.8, pan = 0, delay = 0, reverb = 0): Mix => ({ gain, pan, mute: false, solo: false, delay, reverb, duck: 0 });

export function emptyPattern(name: string, length: 16 | 32 = 16): Pattern {
  return { name, length, drums: Array.from({ length: NUM_DRUMS }, () => new Array<number>(MAX_STEPS).fill(0)), notes: [[], [], []] };
}

export function emptyProject(): Project {
  return {
    format: 'anode-studio', version: 1, name: L('Yeni proje', 'New project'), bpm: 120, swing: 50, kit: 0, mode: 'pattern', current: 0,
    patterns: Array.from({ length: NUM_PATTERNS }, (_, i) => emptyPattern(`P${i + 1}`)),
    song: new Array<number | null>(SONG_SLOTS).fill(null),
    cutoff: SYNTH_NAMES.map(() => new Array<number>(2 * SONG_SLOTS).fill(0)),
    synths: SYNTH_NAMES.map((_, i) => ({ presetName: 'Init', values: null, maxVoices: DEFAULT_VOICES[i], mix: mix(0.75), tables: [null, null] })),
    drums: KIT_DEFAULTS[0].map((sound) => ({ sound, pitch: 0, decay: 1, mix: mix(0.8), sample: null })),
    master: { gain: 0.85, delayDiv: 1, delayFeedback: 0.35, delayReturn: 0.6, reverbReturn: 0.7, duckRelease: 0.18 },
  };
}

/** Lengthens (or shortens) the song chain together with its automation. */
export function resizeSong(p: Project, slots: number): void {
  const n = Math.min(MAX_SONG_SLOTS, Math.max(SONG_SLOTS, slots));
  p.song = Array.from({ length: n }, (_, i) => p.song[i] ?? null);
  p.cutoff = p.cutoff.map((a) => Array.from({ length: 2 * n }, (_, i) => a[i] ?? 0));
}

/** Is channel k (mixer order) audible, given mute and solo of all channels? */
export function audible(p: Project, k: number): boolean {
  const all: Mix[] = [...p.synths.map((s) => s.mix), ...p.drums.map((d) => d.mix)];
  const anySolo = all.some((m) => m.solo);
  const m = all[k];
  return anySolo ? m.solo : !m.mute;
}

export function mixOf(p: Project, k: number): Mix { return k < NUM_SYNTHS ? p.synths[k].mix : p.drums[k - NUM_SYNTHS].mix; }

// --------------------------------------------------------------------------------- validation
const num = (v: unknown, lo: number, hi: number, d: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
const bool = (v: unknown) => v === true;

function cleanMix(m: unknown, d: Mix): Mix {
  const o = (m ?? {}) as Partial<Mix>;
  return { gain: num(o.gain, 0, 1.25, d.gain), pan: num(o.pan, -1, 1, d.pan), mute: bool(o.mute), solo: bool(o.solo), delay: num(o.delay, 0, 1, d.delay), reverb: num(o.reverb, 0, 1, d.reverb), duck: num(o.duck, 0, 1, d.duck) };
}

const MAX_PCM_CHARS = Math.ceil((64 * 2048 * 2) / 3) * 4;
function cleanTable(t: unknown): UserTable | null {
  const o = (t ?? {}) as Partial<UserTable>;
  if (typeof o.pcm !== 'string' || o.pcm.length < 24 || o.pcm.length > MAX_PCM_CHARS || !/^[A-Za-z0-9+/]+={0,2}$/.test(o.pcm)) return null;
  return { name: typeof o.name === 'string' ? o.name.slice(0, 80) : 'User WAV', pcm: o.pcm };
}

const MAX_SAMPLE_CHARS = Math.ceil((MAX_SAMPLE_SECONDS * SAMPLE_RATE * 2) / 3) * 4;
function cleanSample(t: unknown): UserSample | null {
  const o = (t ?? {}) as Partial<UserSample>;
  if (typeof o.pcm !== 'string' || o.pcm.length < 24 || o.pcm.length > MAX_SAMPLE_CHARS || !/^[A-Za-z0-9+/]+={0,2}$/.test(o.pcm)) return null;
  return { name: typeof o.name === 'string' ? o.name.slice(0, 80) : 'Sample', pcm: o.pcm };
}

/** Accepts any parsed JSON, returns a complete, legal project (throws if it is not a Studio file). */
export function cleanProject(raw: unknown): Project {
  const r = raw as Partial<Project> | null;
  if (r === null || typeof r !== 'object' || r.format !== 'anode-studio') throw new Error(L('Bu bir Anode Studio proje dosyası değil.', 'This is not an Anode Studio project file.'));
  const base = emptyProject();
  const p: Project = {
    ...base,
    name: typeof r.name === 'string' ? r.name.slice(0, 80) : base.name,
    bpm: Math.round(num(r.bpm, 60, 180, 120)),
    swing: num(r.swing, 50, 70, 50),
    kit: Math.round(num(r.kit, 0, KIT_NAMES.length - 1, 0)),
    mode: r.mode === 'song' ? 'song' : 'pattern',
    current: 0,
  };
  const count = (v: unknown, lo: number, hi: number) => Math.min(hi, Math.max(lo, Array.isArray(v) ? v.length : 0));
  p.patterns = Array.from({ length: count(r.patterns, NUM_PATTERNS, MAX_PATTERNS) }, (_, i) => {
    const q = (r.patterns?.[i] ?? {}) as Partial<Pattern>;
    const pat = emptyPattern(typeof q.name === 'string' ? q.name.slice(0, 24) : `P${i + 1}`, q.length === 32 ? 32 : 16);
    for (let ch = 0; ch < NUM_DRUMS; ch++)
      for (let s = 0; s < MAX_STEPS; s++) pat.drums[ch][s] = Math.round(num(q.drums?.[ch]?.[s], 0, 2, 0));
    for (let c = 0; c < NUM_SYNTHS; c++)
      pat.notes[c] = (q.notes?.[c] ?? []).filter((n) => n && typeof n === 'object').map((n) => ({
        step: Math.round(num(n.step, 0, MAX_STEPS - 1, 0)), len: Math.round(num(n.len, 1, MAX_STEPS, 1)),
        note: Math.round(num(n.note, NOTE_MIN, NOTE_MAX, 60)), vel: num(n.vel, 0.05, 1, VEL_NORMAL),
      }));
    return pat;
  });
  p.current = Math.round(num(r.current, 0, p.patterns.length - 1, 0));
  p.song = Array.from({ length: count(r.song, SONG_SLOTS, MAX_SONG_SLOTS) }, (_, i) => { const v = r.song?.[i]; return typeof v === 'number' && v >= 0 && v <= p.patterns.length - 1 ? Math.round(v) : null; });
  p.cutoff = SYNTH_NAMES.map((_, c) => Array.from({ length: 2 * p.song.length }, (_x, i) => num(r.cutoff?.[c]?.[i], AUTO_MIN, AUTO_MAX, 0)));
  p.synths = base.synths.map((d, i) => {
    const s = (r.synths?.[i] ?? {}) as Partial<SynthChannel>;
    return {
      presetName: typeof s.presetName === 'string' ? s.presetName : d.presetName,
      values: Array.isArray(s.values) && s.values.every((v) => typeof v === 'number' && Number.isFinite(v)) ? [...s.values] : null,
      maxVoices: Math.round(num(s.maxVoices, 1, 12, d.maxVoices)),
      mix: cleanMix(s.mix, d.mix),
      tables: [0, 1].map((o) => cleanTable(s.tables?.[o])),
    };
  });
  p.drums = base.drums.map((d, i) => {
    const s = (r.drums?.[i] ?? {}) as Partial<DrumChannel>;
    return { sound: Math.round(num(s.sound, 0, LIBRARY[i].length - 1, KIT_DEFAULTS[p.kit][i])), pitch: Math.round(num(s.pitch, -12, 12, 0)), decay: num(s.decay, 0.05, 1, 1), mix: cleanMix(s.mix, d.mix), sample: cleanSample(s.sample) };
  });
  const m = (r.master ?? {}) as Partial<Master>;
  p.master = {
    gain: num(m.gain, 0, 1.25, base.master.gain),
    delayDiv: Math.round(num(m.delayDiv, 0, DELAY_DIVS.length - 1, 1)),
    delayFeedback: num(m.delayFeedback, 0, 0.85, base.master.delayFeedback),
    delayReturn: num(m.delayReturn, 0, 1, base.master.delayReturn),
    reverbReturn: num(m.reverbReturn, 0, 1, base.master.reverbReturn),
    duckRelease: num(m.duckRelease, 0.05, 0.6, base.master.duckRelease),
  };
  return p;
}

// ------------------------------------------------------------------------------ starter beats
/** "x" normal, "X" accent, anything else off; spaces and "|" ignored. */
function steps(s: string): number[] {
  const v = s.replace(/[\s|]/g, '').split('').map((c) => (c === 'X' ? 2 : c === 'x' ? 1 : 0));
  while (v.length < MAX_STEPS) v.push(0);
  return v.slice(0, MAX_STEPS);
}

type DrumRows = Partial<Record<'kick' | 'snare' | 'clap' | 'ch' | 'oh' | 'perc', string>>;
function pat(name: string, length: 16 | 32, d: DrumRows, notes: Note[][] = [[], [], []]): Pattern {
  const p = emptyPattern(name, length);
  (['kick', 'snare', 'clap', 'ch', 'oh', 'perc'] as const).forEach((k, i) => { if (d[k]) p.drums[i] = steps(d[k]); });
  p.notes = notes.map((list) => list.map((n) => ({ ...n })));
  return p;
}

const n = (step: number, len: number, note: number, vel = VEL_NORMAL): Note => ({ step, len, note, vel });
/** One chord (several notes) starting at `step`. */
const chord = (step: number, len: number, notes: number[], vel = 0.7): Note[] => notes.map((k) => n(step, len, k, vel));

function starterTrap(): Project {
  const p = emptyProject();
  p.name = 'Trap Gecesi'; p.bpm = 140; p.swing = 52; p.kit = 0;
  p.drums = KIT_DEFAULTS[0].map((sound) => ({ sound, pitch: 0, decay: 1, mix: mix(0.8), sample: null }));
  p.drums[0].mix.gain = 0.9; p.drums[3].mix.gain = 0.55; p.drums[4].mix.gain = 0.5; p.drums[2].mix.reverb = 0.25; p.drums[5].mix.delay = 0.3;
  p.synths[0] = { presetName: 'Sub 808', values: null, maxVoices: 2, mix: mix(0.8), tables: [null, null] };
  p.synths[1] = { presetName: 'Dark Choir', values: null, maxVoices: 6, mix: mix(0.5, 0, 0.15, 0.45), tables: [null, null] };
  p.synths[2] = { presetName: 'Glass Pluck', values: null, maxVoices: 4, mix: mix(0.55, 0.15, 0.4, 0.3), tables: [null, null] };
  // C minor: Cm | Ab | Fm | G
  const chords = [...chord(0, 16, [60, 63, 67]), ...chord(16, 16, [56, 60, 63])];
  const chords2 = [...chord(0, 16, [53, 56, 60]), ...chord(16, 16, [55, 59, 62])];
  const bass = [n(0, 6, 36, 0.9), n(6, 4, 36), n(10, 6, 39), n(16, 6, 44, 0.9), n(22, 4, 44), n(26, 6, 46)];
  const bass2 = [n(0, 6, 41, 0.9), n(6, 4, 41), n(10, 6, 44), n(16, 8, 43, 0.9), n(24, 4, 43), n(28, 4, 47)];
  const lead = [n(0, 2, 72), n(3, 2, 75), n(6, 2, 79), n(10, 4, 77), n(16, 2, 75), n(19, 2, 72), n(22, 2, 70), n(26, 6, 72)];
  const lead2 = [n(0, 2, 77), n(3, 2, 75), n(6, 2, 72), n(10, 4, 75), n(16, 3, 74), n(20, 2, 71), n(24, 8, 67)];
  const hats = 'x.x.x.x.x.x.xxxx|x.x.x.x.x.xxx.x.';
  p.patterns[0] = pat('Intro', 32, { ch: 'x...x...x...x...|x...x...x...x.x.', perc: '..........x.....|..........x.....' }, [[], chords, []]);
  p.patterns[1] = pat('Verse', 32, { kick: 'X.....x...x.....|X.....x..x......', snare: '........X.......|........X.......', clap: '........x.......|........x.......', ch: hats, oh: '..............x.|..............x.', perc: '.....x..........|.....x.....x....' }, [bass, chords, []]);
  p.patterns[2] = pat('Drop', 32, { kick: 'X.....x...x...x.|X.....x..x....x.', snare: '........X.......|........X.....x.', clap: '........x.......|........x.......', ch: 'x.xxx.x.x.xxxxxx|x.x.xxx.x.x.xxxx', oh: '......x.......x.|......x.......x.', perc: '...x.....x......|...x.....x..x...' }, [bass, chords, lead]);
  p.patterns[3] = pat('Drop B', 32, { kick: 'X.....x...x...x.|X.....x..x....x.', snare: '........X.......|........X.....x.', clap: '........x.......|........x.......', ch: 'x.xxx.x.x.xxxxxx|x.x.xxx.x.x.xxxx', oh: '......x.......x.|......x.......x.', perc: '...x.....x......|...x.....x..x...' }, [bass2, chords2, lead2]);
  p.song = [0, 0, 1, 1, 2, 3, 2, 3, null, null, null, null, null, null, null, null];
  p.current = 2;
  return p;
}

function starterHouse(): Project {
  const p = emptyProject();
  p.name = '909 Ev Partisi'; p.bpm = 124; p.swing = 56; p.kit = 1;
  p.drums = KIT_DEFAULTS[1].map((sound) => ({ sound, pitch: 0, decay: 1, mix: mix(0.8), sample: null }));
  p.drums[0].mix.gain = 0.95; p.drums[2].mix.reverb = 0.35; p.drums[3].mix.gain = 0.5; p.drums[4].mix.gain = 0.55; p.drums[5].mix.pan = -0.3; p.drums[5].mix.delay = 0.35;
  p.synths[0] = { presetName: 'Rubber Bass', values: null, maxVoices: 2, mix: mix(0.7), tables: [null, null] };
  p.synths[1] = { presetName: 'Electric Keys', values: null, maxVoices: 6, mix: mix(0.5, -0.1, 0.25, 0.4), tables: [null, null] };
  p.synths[2] = { presetName: 'Saw Pluck', values: null, maxVoices: 4, mix: mix(0.45, 0.2, 0.45, 0.3), tables: [null, null] };
  // A minor: Am7 | Fmaj7 | Dm7 | Em7, offbeat stabs
  const stab = (step: number, notes: number[]) => chord(step, 2, notes, 0.65);
  const keys = [...stab(2, [57, 60, 64, 67]), ...stab(6, [57, 60, 64, 67]), ...stab(10, [57, 60, 64, 67]), ...stab(13, [57, 60, 64, 67]),
    ...stab(18, [53, 57, 60, 64]), ...stab(22, [53, 57, 60, 64]), ...stab(26, [53, 57, 60, 64]), ...stab(29, [53, 57, 60, 64])];
  const keys2 = [...stab(2, [50, 53, 57, 60]), ...stab(6, [50, 53, 57, 60]), ...stab(10, [50, 53, 57, 60]), ...stab(13, [50, 53, 57, 60]),
    ...stab(18, [52, 55, 59, 62]), ...stab(22, [52, 55, 59, 62]), ...stab(26, [52, 55, 59, 62]), ...stab(29, [52, 55, 59, 62])];
  const bass = [n(2, 2, 45), n(6, 2, 45), n(10, 2, 45), n(14, 2, 47), n(18, 2, 41), n(22, 2, 41), n(26, 2, 41), n(30, 2, 43)];
  const bass2 = [n(2, 2, 38), n(6, 2, 38), n(10, 2, 38), n(14, 2, 40), n(18, 2, 40), n(22, 2, 40), n(26, 2, 40), n(30, 2, 43)];
  const lead = [n(0, 1, 76), n(3, 1, 79), n(6, 1, 76), n(8, 2, 81), n(12, 1, 79), n(14, 2, 76), n(16, 1, 77), n(19, 1, 76), n(22, 1, 72), n(24, 4, 74), n(28, 2, 72)];
  const four = 'X...x...X...x...|X...x...X...x...';
  p.patterns[0] = pat('Intro', 32, { kick: four, ch: 'x.x.x.x.x.x.x.x.|x.x.x.x.x.x.x.x.', perc: '...x.......x....|...x.......x..x.' }, [[], keys, []]);
  p.patterns[1] = pat('Groove', 32, { kick: four, clap: '....x.......x...|....x.......x...', ch: 'xxxxxxxxxxxxxxxx|xxxxxxxxxxxxxxxx', oh: '..x...x...x...x.|..x...x...x...x.', perc: '...x.......x....|...x.......x..x.' }, [bass, keys, []]);
  p.patterns[2] = pat('Lead', 32, { kick: four, clap: '....x.......x...|....x.......x..x', snare: '................|............x.xx', ch: 'xxxxxxxxxxxxxxxx|xxxxxxxxxxxxxxxx', oh: '..x...x...x...x.|..x...x...x...x.', perc: '...x.......x....|...x.......x..x.' }, [bass, keys, lead]);
  p.patterns[3] = pat('Turn', 32, { kick: four, clap: '....x.......x...|....x.......x...', ch: 'xxxxxxxxxxxxxxxx|xxxxxxxxxxxxxxxx', oh: '..x...x...x...x.|..x...x...x...x.' }, [bass2, keys2, lead]);
  p.song = [0, 1, 1, 2, 3, 2, 3, 2, null, null, null, null, null, null, null, null];
  p.current = 2;
  return p;
}

function starterLofi(): Project {
  const p = emptyProject();
  p.name = 'Lo-Fi Toz'; p.bpm = 84; p.swing = 63; p.kit = 2;
  p.drums = KIT_DEFAULTS[2].map((sound) => ({ sound, pitch: 0, decay: 1, mix: mix(0.8), sample: null }));
  p.drums[0].mix.gain = 0.9; p.drums[1].mix.reverb = 0.2; p.drums[3].mix.gain = 0.5; p.drums[4].mix.gain = 0.45; p.drums[5].mix.gain = 0.5;
  p.synths[0] = { presetName: 'Deep Sine Sub', values: null, maxVoices: 2, mix: mix(0.75), tables: [null, null] };
  p.synths[1] = { presetName: 'Soft Piano', values: null, maxVoices: 6, mix: mix(0.55, -0.1, 0.1, 0.5), tables: [null, null] };
  p.synths[2] = { presetName: 'Kalimba', values: null, maxVoices: 4, mix: mix(0.45, 0.25, 0.35, 0.45), tables: [null, null] };
  // Fmaj7 | Em7 | Dm7 | Cmaj7
  const keys = [...chord(0, 15, [53, 57, 60, 64], 0.6), ...chord(16, 15, [52, 55, 59, 62], 0.6)];
  const keys2 = [...chord(0, 15, [50, 53, 57, 60], 0.6), ...chord(16, 15, [48, 52, 55, 59], 0.6)];
  const bass = [n(0, 6, 41), n(7, 3, 41, 0.6), n(10, 4, 43), n(16, 6, 40), n(23, 3, 40, 0.6), n(26, 4, 38)];
  const bass2 = [n(0, 6, 38), n(7, 3, 38, 0.6), n(10, 4, 40), n(16, 8, 36), n(26, 4, 43)];
  const lead = [n(2, 2, 76), n(5, 1, 79), n(6, 2, 77), n(10, 4, 72), n(18, 2, 74), n(21, 1, 76), n(22, 2, 71), n(26, 4, 67)];
  const groove = { kick: 'X......x..x.....|X......x..x..x..', snare: '....X.......X...|....X.......X..x', ch: 'x.x.x.x.x.x.x.x.|x.x.x.x.x.x.x.xx', perc: '..............x.|.......x......x.' };
  p.patterns[0] = pat('Intro', 32, { ch: 'x.x.x.x.x.x.x.x.|x.x.x.x.x.x.x.x.', perc: '..............x.|.......x......x.' }, [[], keys, []]);
  p.patterns[1] = pat('Beat', 32, groove, [bass, keys, []]);
  p.patterns[2] = pat('Melodi', 32, { ...groove, oh: '..............x.|..............x.' }, [bass, keys, lead]);
  p.patterns[3] = pat('Melodi B', 32, { ...groove, oh: '..............x.|..............x.' }, [bass2, keys2, lead.map((x) => ({ ...x, note: x.note - 2 }))]);
  p.song = [0, 1, 2, 3, 1, 2, 3, null, null, null, null, null, null, null, null, null];
  p.current = 2;
  return p;
}

/** Live band: acoustic drums, upright bass, steel guitar, violin. */
function starterBand(): Project {
  const p = emptyProject();
  p.name = 'Canlı Grup'; p.bpm = 96; p.swing = 54; p.kit = 3; p.master.gain = 0.5;
  p.drums = KIT_DEFAULTS[3].map((sound) => ({ sound, pitch: 0, decay: 1, mix: mix(0.75, 0, 0, 0.12), sample: null }));
  p.drums[3].mix.gain = 0.42; p.drums[3].mix.pan = 0.2; p.drums[4].mix.gain = 0.4; p.drums[4].mix.pan = 0.2; p.drums[5].mix.pan = -0.25; p.drums[2].mix.gain = 0.5;
  p.synths[0] = { presetName: 'Upright Bass', values: null, maxVoices: 2, mix: mix(0.8), tables: [null, null] };
  p.synths[1] = { presetName: 'Steel Guitar', values: null, maxVoices: 6, mix: mix(0.6, -0.2, 0, 0.25), tables: [null, null] };
  p.synths[2] = { presetName: 'Solo Violin', values: null, maxVoices: 2, mix: mix(0.45, 0.2, 0.1, 0.45), tables: [null, null] };
  // G | Em | C | D: a picked guitar
  const pick = (at: number, c: number[]) => [0, 2, 1, 3, 2, 1, 3, 2].map((k, i) => n(at + 2 * i, 4, c[k], i % 4 === 0 ? 0.8 : 0.58));
  const guitar = [...pick(0, [55, 59, 62, 67]), ...pick(16, [52, 59, 64, 67])], guitar2 = [...pick(0, [48, 60, 64, 67]), ...pick(16, [50, 57, 62, 66])];
  const bass = [n(0, 5, 43, 0.85), n(6, 2, 43, 0.6), n(8, 4, 38), n(12, 4, 42, 0.65), n(16, 5, 40, 0.85), n(22, 2, 40, 0.6), n(24, 4, 47), n(28, 4, 45, 0.65)];
  const bass2 = [n(0, 5, 36, 0.85), n(6, 2, 36, 0.6), n(8, 4, 43), n(12, 4, 40, 0.65), n(16, 5, 38, 0.85), n(22, 2, 38, 0.6), n(24, 4, 45), n(28, 4, 42, 0.65)];
  const violin = [n(0, 6, 71, 0.6), n(6, 2, 74, 0.65), n(8, 8, 79, 0.75), n(16, 4, 78, 0.7), n(20, 4, 76, 0.65), n(24, 8, 71, 0.6)];
  const violin2 = [n(0, 6, 72, 0.6), n(6, 2, 76, 0.65), n(8, 6, 79, 0.75), n(14, 2, 76, 0.6), n(16, 6, 74, 0.7), n(22, 2, 69, 0.6), n(24, 8, 66, 0.55)];
  const beat = { kick: 'X.....x.x.......|X.....x.x.x.....', snare: '....X..x.x..X...|....X..x.x..X..x', ch: 'X.x.X.x.X.x.X.x.|X.x.X.x.X.x.X...', oh: '................|..............x.' };
  p.patterns[0] = pat('Intro', 32, { ch: 'x...x...x...x...|x...x...x...x...' }, [[], guitar, []]);
  p.patterns[1] = pat('Verse', 32, beat, [bass, guitar, []]);
  p.patterns[2] = pat('Keman', 32, beat, [bass, guitar, violin]);
  p.patterns[3] = pat('Keman B', 32, { ...beat, clap: '....x.......x...|....x.......x...', perc: '................|............x.xx' }, [bass2, guitar2, violin2]);
  p.song = [0, 1, 2, 3, 2, 3, null, null, null, null, null, null, null, null, null, null];
  p.current = 2;
  return p;
}

/** Anatolian: darbuka, def and riq (duyek), ud, baglama and ney in Hicaz on D. */
function starterAnatolia(): Project {
  const p = emptyProject();
  p.name = 'Anadolu Gecesi'; p.bpm = 104; p.swing = 50; p.kit = 6; p.master.gain = 0.42;
  p.drums = KIT_DEFAULTS[6].map((sound) => ({ sound, pitch: 0, decay: 1, mix: mix(0.75, 0, 0, 0.18), sample: null }));
  p.drums[2].mix.gain = 0.5; p.drums[2].mix.pan = -0.3; p.drums[3].mix.gain = 0.5; p.drums[3].mix.pan = 0.3; p.drums[4].mix.gain = 0.35; p.drums[1].mix.gain = 0.4;
  p.synths[0] = { presetName: 'Ud', values: null, maxVoices: 2, mix: mix(0.75, 0, 0, 0.2), tables: [null, null] };
  p.synths[1] = { presetName: 'Baglama', values: null, maxVoices: 6, mix: mix(0.5, -0.2, 0.05, 0.25), tables: [null, null] };
  p.synths[2] = { presetName: 'Ney', values: null, maxVoices: 2, mix: mix(0.5, 0.15, 0.15, 0.5), tables: [null, null] };
  const ud = [n(0, 4, 38, 0.9), n(6, 2, 45, 0.65), n(8, 4, 38, 0.8), n(12, 2, 42, 0.65), n(14, 2, 39, 0.65), n(16, 4, 43, 0.9), n(22, 2, 50, 0.65), n(24, 4, 39, 0.8), n(28, 4, 38, 0.7)];
  const saz = [n(0, 2, 62, 0.8), n(2, 1, 63, 0.6), n(3, 1, 62, 0.55), n(4, 2, 66, 0.7), n(6, 2, 67, 0.65), n(8, 3, 69, 0.8), n(11, 1, 67, 0.55), n(12, 2, 66, 0.7), n(14, 2, 63, 0.6),
    n(16, 2, 67, 0.8), n(18, 1, 69, 0.6), n(19, 1, 67, 0.55), n(20, 2, 66, 0.7), n(22, 2, 63, 0.65), n(24, 4, 62, 0.8), n(28, 1, 62, 0.55), n(29, 1, 62, 0.55), n(30, 2, 62, 0.65)];
  const ney = [n(0, 8, 74, 0.55), n(8, 3, 75, 0.6), n(11, 5, 74, 0.55), n(16, 6, 70, 0.6), n(22, 2, 69, 0.55), n(24, 8, 69, 0.5)];
  const ney2 = [n(0, 6, 69, 0.55), n(6, 2, 70, 0.6), n(8, 4, 69, 0.6), n(12, 4, 67, 0.55), n(16, 4, 66, 0.6), n(20, 4, 63, 0.55), n(24, 8, 62, 0.55)];
  const duyek = { kick: 'X.......X.......|X.......X.....x.', perc: '..X...X.....X...|..X.x.X...x.X.xx', ch: 'x.x.x.x.x.x.x.x.|x.x.x.x.x.x.xxx.', clap: '....x.......x...|....x.......x.x.' };
  p.patterns[0] = pat('Taksim', 32, { oh: 'x...............|................' }, [[n(0, 16, 38, 0.6), n(16, 16, 38, 0.55)], [], ney]);
  p.patterns[1] = pat('Usul', 32, duyek, [ud, [], []]);
  p.patterns[2] = pat('Baglama', 32, duyek, [ud, saz, []]);
  p.patterns[3] = pat('Hepsi', 32, { ...duyek, snare: '......x.......x.|......x.......x.', oh: 'x...............|................' }, [ud, saz, ney2]);
  p.song = [0, 1, 2, 2, 3, 3, 2, 3, null, null, null, null, null, null, null, null];
  p.current = 3;
  return p;
}

export const STARTERS: { name: string; make: () => Project }[] = [
  { name: 'Trap Gecesi (140 BPM, Trap/808)', make: starterTrap },
  { name: '909 Ev Partisi (124 BPM, House)', make: starterHouse },
  { name: 'Lo-Fi Toz (84 BPM, swing %63)', make: starterLofi },
  { name: 'Canlı Grup (96 BPM, akustik)', make: starterBand },
  { name: 'Anadolu Gecesi (104 BPM, Hicaz)', make: starterAnatolia },
];
