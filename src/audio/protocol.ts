// Messages between the Studio page and its AudioWorklet (port.postMessage).

import type { StudioMeta } from './studio-wasm';

/** A synth event at an absolute frame of the AudioContext clock (currentFrame). */
export interface FrameEvent { frame: number; ch: number; on: boolean; note: number; vel: number; }

/** A parameter value from an absolute frame on (filter automation). */
export interface ParamEvent { frame: number; ch: number; index: number; value: number; }

export type ToStudioWorklet =
  | { type: 'init'; wasm: ArrayBuffer }
  | { type: 'build-table'; index: number }
  | { type: 'param'; ch: number; index: number; value: number }
  | { type: 'values'; ch: number; values: number[] }
  | { type: 'preset'; ch: number; index: number }
  | { type: 'max-voices'; ch: number; value: number }
  | { type: 'note-on'; ch: number; note: number; velocity: number }
  | { type: 'note-off'; ch: number; note: number }
  | { type: 'cc'; ch: number; cc: number; value: number }
  | { type: 'bend'; ch: number; value: number }
  | { type: 'pressure'; ch: number; value: number }
  | { type: 'events'; list: FrameEvent[] }
  | { type: 'param-events'; list: ParamEvent[] }
  | { type: 'stop' }
  | { type: 'panic' }
  | { type: 'bpm'; bpm: number }
  | { type: 'user-table'; ch: number; osc: number; samples: Float32Array };

export type FromStudioWorklet =
  | { type: 'meta'; meta: StudioMeta }
  | { type: 'table-built'; index: number; ms: number }
  | { type: 'values'; ch: number; values: number[] }
  | { type: 'user-table-ok'; ch: number; osc: number }
  | { type: 'tick'; peaks: number[]; voices: number[]; asleep: boolean[]; load: number }
  | { type: 'error'; message: string };
