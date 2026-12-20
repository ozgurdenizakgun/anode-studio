// Cross-browser .wav export:
//   1. the timeline (same evaluator as live playback) is converted to frames;
//   2. a Worker renders the 3 Anode channels with studio.wasm into stereo Float32Arrays;
//   3. an OfflineAudioContext (48 kHz, stereo) plays those arrays and the drums through the same
//      mixer graph (fader, pan, mute/solo, Delay, Reverb, limiter);
//   4. the result is written as 16-bit (TPDF dither) or 24-bit PCM.

import { DrumPlayer, prepareDrums } from './drums';
import type { ExportChannel, FromExportWorker, ToExportWorker } from './export-worker';
import { buildMixer } from './mixer';
import type { FrameEvent } from './protocol';
import { NUM_SYNTHS, type Project } from '../project';
import { buildTimeline } from '../timeline';

export const EXPORT_RATE = 48000;
const TAIL_SECONDS = 2.5;

export interface ExportResult { blob: Blob; seconds: number; synthMs: number; mixMs: number; peak: number; }

export async function renderProject(
  p: Project, wasm: ArrayBuffer, values: number[][], userTables: (Float32Array | null)[][],
  bits: 16 | 24, progress: (stage: string, done: number) => void,
): Promise<ExportResult> {
  const tl = buildTimeline(p);
  const seconds = tl.length + TAIL_SECONDS;
  const frames = Math.ceil(seconds * EXPORT_RATE);
  const events: FrameEvent[] = tl.notes.map((n) => ({ frame: Math.round(n.t * EXPORT_RATE), ch: n.ch, on: n.on, note: n.note, vel: n.vel }));

  // 1-2. synths in a Worker
  progress('Anode kanalları render ediliyor', 0);
  const channels: ExportChannel[] = p.synths.map((s, ch) => ({ values: values[ch], maxVoices: s.maxVoices, userTables: userTables[ch].map((t) => (t ? t.slice() : null)) }));
  const synth = await new Promise<{ out: Float32Array[]; ms: number }>((resolve, reject) => {
    const worker = new Worker(new URL('./export-worker.ts', import.meta.url), { type: 'module' });
    worker.onerror = (e) => { worker.terminate(); reject(new Error(e.message || 'export worker failed')); };
    worker.onmessage = (e: MessageEvent<FromExportWorker>) => {
      const m = e.data;
      if (m.type === 'progress') progress('Anode kanalları render ediliyor', m.done);
      else if (m.type === 'done') { worker.terminate(); resolve(m); }
      else { worker.terminate(); reject(new Error(m.message)); }
    };
    const msg: ToExportWorker = { type: 'render', wasm: wasm.slice(0), sampleRate: EXPORT_RATE, frames, bpm: p.bpm, channels, events };
    worker.postMessage(msg, [msg.wasm, ...channels.flatMap((c) => c.userTables.filter((t): t is Float32Array => t !== null).map((t) => t.buffer))]);
  });

  // 3. mix offline
  progress('Davullar ve efektler miksleniyor', 0);
  const t0 = performance.now();
  const off = new OfflineAudioContext({ numberOfChannels: 2, length: frames, sampleRate: EXPORT_RATE });
  const mixer = buildMixer(off, p, false);
  for (let ch = 0; ch < NUM_SYNTHS; ch++) {
    const b = off.createBuffer(2, frames, EXPORT_RATE);
    b.copyToChannel(synth.out[2 * ch] as Float32Array<ArrayBuffer>, 0);
    b.copyToChannel(synth.out[2 * ch + 1] as Float32Array<ArrayBuffer>, 1);
    const src = off.createBufferSource();
    src.buffer = b;
    src.connect(mixer.inputs[ch]);
    src.start(0);
  }
  prepareDrums(off, p.kit, p.drums.map((d) => d.sound));
  const drums = new DrumPlayer(off);
  for (const d of tl.drums) drums.play(mixer.inputs[NUM_SYNTHS + d.ch], d.t, d.ch, p.kit, p.drums[d.ch], d.vel);
  const rendered = await off.startRendering();
  const mixMs = performance.now() - t0;

  // 4. encode
  progress('WAV yazılıyor', 1);
  const L = rendered.getChannelData(0), R = rendered.getChannelData(1);
  let peak = 0;
  for (let i = 0; i < L.length; i++) peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
  return { blob: encodeWav([L, R], EXPORT_RATE, bits), seconds, synthMs: synth.ms, mixMs, peak };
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
