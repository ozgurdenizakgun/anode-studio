// Web Worker that turns mono PCM into a finished Anode wavetable with its own studio.wasm
// instance (same code path as the single-synth page's import Worker), so the AudioWorklet only
// copies the result in.

import { StudioWasm } from './studio-wasm';

export type ToStudioImport = { type: 'build'; wasm: ArrayBuffer; mono: Float32Array };
export type FromStudioImport = { type: 'built'; frames: number; samples: Float32Array } | { type: 'failed'; message: string };

interface WorkerScope { postMessage(m: FromStudioImport, transfer?: Transferable[]): void; onmessage: ((e: MessageEvent<ToStudioImport>) => void) | null; }
const scope = self as unknown as WorkerScope;
let wasm: StudioWasm | null = null;

scope.onmessage = async (e) => {
  try {
    wasm ??= await StudioWasm.create(e.data.wasm);
    const x = wasm.x, mono = e.data.mono;
    const p = x.studio_alloc(mono.length * 4);
    wasm.f32.set(mono, p >> 2);
    const frames = x.studio_import_build(p, mono.length);
    x.studio_free(p);
    if (frames <= 0) { scope.postMessage({ type: 'failed', message: 'the file is too short (at least 8 samples needed)' }); return; }
    const count = x.studio_table_float_count();
    const samples = wasm.f32.slice(x.studio_import_result() >> 2, (x.studio_import_result() >> 2) + count);
    scope.postMessage({ type: 'built', frames, samples }, [samples.buffer]);
  } catch (err) {
    scope.postMessage({ type: 'failed', message: err instanceof Error ? err.message : String(err) });
  }
};
