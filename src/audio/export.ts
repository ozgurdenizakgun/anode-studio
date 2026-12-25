// Cross-browser .wav export:
//   1. the timeline (same evaluator as live playback) is converted to frames;
//   2. a Worker renders the 3 Anode channels with studio.wasm into stereo Float32Arrays;
//   3. an OfflineAudioContext (48 kHz, stereo) plays those arrays and the drums through the same
//      mixer graph (fader, pan, mute/solo, Delay, Reverb, limiter);
//   4. the result is written as 16-bit (TPDF dither) or 24-bit PCM.
// Stems repeat step 3 once per channel.

import { L } from '../../anode/web/src/ui/i18n';
import { DRUM_NAMES, DrumPlayer, prepareDrums } from './drums';
import type { ExportChannel, FromExportWorker, ToExportWorker } from './export-worker';
import { buildMixer } from './mixer';
import type { FrameEvent, ParamEvent } from './protocol';
import { NUM_CHANNELS, NUM_SYNTHS, SYNTH_NAMES, audible, type Project } from '../project';
import { AUTO_INTERVAL, automated, buildTimeline, cutoffAt } from '../timeline';

export const EXPORT_RATE = 48000;
const TAIL_SECONDS = 2.5;

export interface ExportResult { blob: Blob; seconds: number; synthMs: number; mixMs: number; peak: number; }

type Progress = (stage: string, done: number) => void;
export interface ExportInput { project: Project; wasm: ArrayBuffer; values: number[][]; /** Index of the Cutoff parameter. */ cutoffIndex: number; userTables: (Float32Array | null)[][]; }

/** Steps 1-2: every Anode channel as stereo Float32Arrays [bassL, bassR, chordsL, ...]. */
async function renderSynths(x: ExportInput, frames: number, progress: Progress): Promise<{ out: Float32Array[]; ms: number }> {
  const p = x.project, stage = L('Anode kanalları render ediliyor', 'Rendering the Anode channels');
  const tl = buildTimeline(p), params: ParamEvent[] = [], auto = p.synths.map((_, ch) => ch).filter((ch) => automated(p, ch));
  if (auto.length > 0) for (let k = 0; k * AUTO_INTERVAL < tl.length; k++) for (const ch of auto)
    params.push({ frame: Math.round(k * AUTO_INTERVAL * EXPORT_RATE), ch, index: x.cutoffIndex, value: cutoffAt(p, tl, ch, k * AUTO_INTERVAL, x.values[ch][x.cutoffIndex]) });
  const events: FrameEvent[] = tl.notes.map((n) => ({ frame: Math.round(n.t * EXPORT_RATE), ch: n.ch, on: n.on, note: n.note, vel: n.vel }));
  progress(stage, 0);
  const channels: ExportChannel[] = p.synths.map((s, ch) => ({ values: x.values[ch], maxVoices: s.maxVoices, userTables: x.userTables[ch].map((t) => (t ? t.slice() : null)) }));
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./export-worker.ts', import.meta.url), { type: 'module' });
    worker.onerror = (e) => { worker.terminate(); reject(new Error(e.message || 'export worker failed')); };
    worker.onmessage = (e: MessageEvent<FromExportWorker>) => {
      const m = e.data;
      if (m.type === 'progress') progress(stage, m.done);
      else if (m.type === 'done') { worker.terminate(); resolve(m); }
      else { worker.terminate(); reject(new Error(m.message)); }
    };
    const msg: ToExportWorker = { type: 'render', wasm: x.wasm.slice(0), sampleRate: EXPORT_RATE, frames, bpm: p.bpm, channels, events, params };
    worker.postMessage(msg, [msg.wasm, ...channels.flatMap((c) => c.userTables.filter((t): t is Float32Array => t !== null).map((t) => t.buffer))]);
  });
}

/** Step 3: the mixer graph on an OfflineAudioContext. `only` renders one channel (mixer order)
    with its own delay and reverb, before the master limiter. */
async function mixDown(p: Project, synths: Float32Array[], frames: number, only: number | null = null): Promise<AudioBuffer> {
  const tl = buildTimeline(p);
  const off = new OfflineAudioContext({ numberOfChannels: 2, length: frames, sampleRate: EXPORT_RATE });
  const mixer = buildMixer(off, p, false, only !== null);
  for (let ch = 0; ch < NUM_SYNTHS; ch++) {
    if (only !== null && only !== ch) continue;
    const b = off.createBuffer(2, frames, EXPORT_RATE);
    b.copyToChannel(synths[2 * ch] as Float32Array<ArrayBuffer>, 0);
    b.copyToChannel(synths[2 * ch + 1] as Float32Array<ArrayBuffer>, 1);
    const src = off.createBufferSource();
    src.buffer = b;
    src.connect(mixer.inputs[ch]);
    src.start(0);
  }
  prepareDrums(off, p.kit, p.drums);
  for (const d of tl.drums) if (d.ch === 0) mixer.duck(p, d.t, d.vel); // the stems dip like the mix
  const drums = new DrumPlayer(off);
  for (const d of tl.drums)
    // both hats are always played: a closed hat cuts the open hat off, in the stem as in the mix
    if (only === null || only === NUM_SYNTHS + d.ch || (only === NUM_SYNTHS + OPEN_HAT && d.ch === CLOSED_HAT))
      drums.play(only === null || only === NUM_SYNTHS + d.ch ? mixer.inputs[NUM_SYNTHS + d.ch] : off.createGain(), d.t, d.ch, p.kit, p.drums[d.ch], d.vel, d.take);
  return off.startRendering();
}

const CLOSED_HAT = 3, OPEN_HAT = 4;
const framesOf = (p: Project) => Math.ceil((buildTimeline(p).length + TAIL_SECONDS) * EXPORT_RATE);
const channelsOf = (b: AudioBuffer) => [b.getChannelData(0), b.getChannelData(1)];

function peakOf(ch: Float32Array[]): number {
  let peak = 0;
  for (const c of ch) for (let i = 0; i < c.length; i++) peak = Math.max(peak, Math.abs(c[i]));
  return peak;
}

export async function renderProject(x: ExportInput, bits: 16 | 24, progress: Progress): Promise<ExportResult> {
  const frames = framesOf(x.project);
  const synth = await renderSynths(x, frames, progress);
  progress(L('Davullar ve efektler miksleniyor', 'Mixing drums and effects'), 0);
  const t0 = performance.now();
  const ch = channelsOf(await mixDown(x.project, synth.out, frames));
  const mixMs = performance.now() - t0;
  progress(L('WAV yazılıyor', 'Writing the WAV'), 1);
  return { blob: encodeWav(ch, EXPORT_RATE, bits), seconds: frames / EXPORT_RATE, synthMs: synth.ms, mixMs, peak: peakOf(ch) };
}

/** One 24-bit file per channel that is audible and plays something. Each has its fader, pan and
    effects but no master limiter, so together they add up to the mix before the limiter. */
export async function renderStems(x: ExportInput, progress: Progress): Promise<{ name: string; data: Blob; peak: number }[]> {
  const p = x.project, tl = buildTimeline(p), frames = framesOf(p);
  const used = Array.from({ length: NUM_CHANNELS }, (_, k) => k).filter((k) => audible(p, k) && (k < NUM_SYNTHS ? tl.notes.some((n) => n.ch === k) : tl.drums.some((d) => d.ch === k - NUM_SYNTHS)));
  if (used.length === 0) throw new Error(L('Duyulan ve nota içeren kanal yok.', 'No audible channel has any notes.'));
  const synth = await renderSynths(x, frames, progress);
  const files: { name: string; data: Blob; peak: number }[] = [];
  for (const [i, k] of used.entries()) {
    const name = k < NUM_SYNTHS ? SYNTH_NAMES[k] : DRUM_NAMES[k - NUM_SYNTHS];
    progress(name, i / used.length);
    const ch = channelsOf(await mixDown(p, synth.out, frames, k));
    files.push({ name: `${String(k + 1).padStart(2, '0')}-${name.replace(/[^A-Za-z0-9]+/g, '-')}.wav`, data: encodeWav(ch, EXPORT_RATE, 24), peak: peakOf(ch) });
  }
  return files;
}

export function encodeWav(ch: Float32Array[], rate: number, bits: 16 | 24): Blob {
  const n = ch[0].length, nc = ch.length, bps = bits / 8, dataLen = n * nc * bps;
  const buf = new ArrayBuffer(44 + dataLen), v = new DataView(buf);
  const str = (o: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + dataLen, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, nc, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * nc * bps, true); v.setUint16(32, nc * bps, true); v.setUint16(34, bits, true);
  str(36, 'data'); v.setUint32(40, dataLen, true);
  let o = 44, seed = 22222;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  for (let i = 0; i < n; i++)
    for (let c = 0; c < nc; c++) {
      const s = Math.max(-1, Math.min(1, ch[c][i]));
      if (bits === 16) {
        const q = Math.round(s * 32767 + (rnd() - rnd())); // TPDF dither, 1 LSB
        v.setInt16(o, Math.max(-32768, Math.min(32767, q)), true); o += 2;
      } else {
        const q = Math.max(-8388608, Math.min(8388607, Math.round(s * 8388607)));
        v.setUint8(o, q & 0xff); v.setUint8(o + 1, (q >> 8) & 0xff); v.setUint8(o + 2, (q >> 16) & 0xff); o += 3;
      }
    }
  return new Blob([buf], { type: 'audio/wav' });
}
