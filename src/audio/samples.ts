// User samples of the drum channels: any audio file the browser can decode (WAV, MP3, FLAC, OGG, M4A)
// -> mono 48 kHz, 16 bit, base64 inside the project, so a saved project is complete on its own.

import { L } from '../../anode/web/src/ui/i18n';
import type { UserSample } from '../project';

export const SAMPLE_RATE = 48000, MAX_SAMPLE_SECONDS = 12;

export function encodeSample(name: string, mono: Float32Array): UserSample {
  if (mono.length < 64) throw new Error(L('Dosya çok kısa.', 'The file is too short.'));
  const n = Math.min(mono.length, MAX_SAMPLE_SECONDS * SAMPLE_RATE), cut = n < mono.length ? 480 : 0; // 10 ms fade where it was cut
  const bytes = new Uint8Array(n * 2), v = new DataView(bytes.buffer);
  for (let i = 0; i < n; i++) v.setInt16(2 * i, Math.max(-32768, Math.min(32767, Math.round(mono[i] * (n - i < cut ? (n - i) / cut : 1) * 32768))), true);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { name, pcm: btoa(s) };
}

export function decodeSample(t: UserSample): Float32Array<ArrayBuffer> {
  const s = atob(t.pcm), n = s.length >> 1, out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const u = s.charCodeAt(2 * i) | (s.charCodeAt(2 * i + 1) << 8);
    out[i] = (u >= 32768 ? u - 65536 : u) / 32768;
  }
  return out;
}

export const AUDIO_FILE = /\.(wav|mp3|flac|ogg|m4a|aac|aif|aiff)$/i;

export async function readSample(file: File): Promise<{ sample: UserSample; cut: boolean }> {
  const ctx = new OfflineAudioContext(1, 1, SAMPLE_RATE); // decodes and resamples to its own rate
  let b: AudioBuffer;
  try { b = await ctx.decodeAudioData(await file.arrayBuffer()); }
  catch { throw new Error(L('Bu ses dosyası okunamadı.', 'This audio file could not be read.')); }
  const mono = new Float32Array(b.length);
  for (let c = 0; c < b.numberOfChannels; c++) { const x = b.getChannelData(c); for (let i = 0; i < x.length; i++) mono[i] += x[i] / b.numberOfChannels; }
  return { sample: encodeSample(file.name.replace(/\.[^.]+$/, ''), mono), cut: b.length > MAX_SAMPLE_SECONDS * SAMPLE_RATE };
}
