// User wavetables: a .wav's mono samples <-> the 16-bit base64 text stored in the project, and the
// Worker that builds the mipmapped table (~5 MB) the engine plays.

import { L } from '../../anode/web/src/ui/i18n';
import type { UserTable } from '../project';
import type { FromStudioImport, ToStudioImport } from './import-worker';

const FRAME = 2048, MAX_FRAMES = 64;

/** Keeps only what the engine uses: whole 2048-sample frames (up to 64), or one shorter cycle. */
export function encodeTable(name: string, mono: Float32Array): UserTable {
  if (mono.length < 8) throw new Error(L('Dosya çok kısa (en az 8 örnek gerekir).', 'The file is too short (at least 8 samples needed).'));
  const n = mono.length < FRAME ? mono.length : Math.min(MAX_FRAMES, Math.floor(mono.length / FRAME)) * FRAME;
  const bytes = new Uint8Array(n * 2), v = new DataView(bytes.buffer);
  for (let i = 0; i < n; i++) v.setInt16(2 * i, Math.max(-32768, Math.min(32767, Math.round(mono[i] * 32768))), true);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { name, pcm: btoa(s) };
}

export function decodeTable(t: UserTable): Float32Array {
  const s = atob(t.pcm), n = s.length >> 1, out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const u = s.charCodeAt(2 * i) | (s.charCodeAt(2 * i + 1) << 8);
    out[i] = (u >= 32768 ? u - 65536 : u) / 32768;
  }
  return out;
}

function inWorker(msg: ToStudioImport, transfer: Transferable[]): Promise<FromStudioImport> {
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL('./import-worker.ts', import.meta.url), { type: 'module' });
    w.onerror = (ev) => { w.terminate(); reject(new Error(ev.message || 'import worker')); };
    w.onmessage = (ev: MessageEvent<FromStudioImport>) => { w.terminate(); if (ev.data.type === 'failed') reject(new Error(ev.data.message)); else resolve(ev.data); };
    w.postMessage(msg, transfer);
  });
}

/** Builds the playable table in a Worker, so neither the page nor the audio thread stalls. */
export async function buildTable(wasm: ArrayBuffer, t: UserTable): Promise<{ frames: number; samples: Float32Array }> {
  const msg = { type: 'build' as const, wasm: wasm.slice(0), mono: decodeTable(t) };
  const m = await inWorker(msg, [msg.wasm, msg.mono.buffer]);
  if (m.type !== 'built') throw new Error('import worker');
  return m;
}

const instruments = new Map<number, Promise<UserTable>>();
/** The instrument wavetable of a factory preset, in the form a project stores: the file then also
    opens in versions that do not know the preset. */
export function instrumentTable(wasm: ArrayBuffer, index: number, name: string): Promise<UserTable> {
  let t = instruments.get(index);
  if (t === undefined) {
    const copy = wasm.slice(0);
    t = inWorker({ type: 'instrument', wasm: copy, index }, [copy]).then((m) => {
      if (m.type !== 'frames') throw new Error('import worker');
      return encodeTable(name, m.mono);
    });
    t.catch(() => instruments.delete(index));
    instruments.set(index, t);
  }
  return t;
}
