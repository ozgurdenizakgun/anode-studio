// Measures public/studio.wasm under Node (V8, the same WebAssembly engine family as Chrome).
//   node web/dsp/bench-studio.mjs [--json out.json]
// Reports:
//   - module size; memory before / after building the ONE shared pool of 8 tables; memory.grow count
//   - equivalence: every factory preset rendered by studio.wasm channel 1 vs anode.wasm (single
//     engine, same notes, same polyphony): max |difference| (0 = bit-identical)
//   - CPU per 128-frame block with all 3 channels playing heavy patches (Thermion 4x and 8x)
//   - CPU per block once the 3 channels have gone to sleep (silence), and with sleep disabled
//   - subnormal floats rewritten by one silent block (ANODE_FLUSH_DENORMALS evidence)
import { readFileSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const jsonOut = args.includes('--json') ? args[args.indexOf('--json') + 1] : null;
const pub = (f) => fileURLToPath(new URL(f === 'anode.wasm' ? '../build/anode.wasm' : `../public/${f}`, import.meta.url));
const SR = 48000, BLOCK = 128, budgetMs = (BLOCK / SR) * 1000;
const MiB = (b) => (b / 1048576).toFixed(1);
const report = { node: process.version, arch: process.arch, budgetMs };

async function load(file) {
  const bytes = readFileSync(pub(file));
  const counter = { growths: 0 };
  const { instance } = await WebAssembly.instantiate(bytes, { env: { emscripten_notify_memory_growth: () => { counter.growths++; } } });
  const x = instance.exports; x._initialize?.();
  const cstr = (p) => { const u = new Uint8Array(x.memory.buffer, p); let n = 0; while (u[n]) n++; return new TextDecoder().decode(u.subarray(0, n)); };
  return { bytes, x, counter, cstr };
}

// ------------------------------------------------------------------ size, memory, shared tables
const S = await load('studio.wasm');
const s = S.x;
report.wasmBytes = S.bytes.length;
report.wasmGzipBytes = gzipSync(S.bytes, { level: 9 }).length;
report.memoryInitial = s.memory.buffer.byteLength;
s.studio_init(SR);
const afterInit = s.memory.buffer.byteLength;
let t0 = performance.now();
for (let i = 0; i < s.studio_num_tables(); i++) s.studio_build_table(i);
report.tablesMs = performance.now() - t0;
report.memoryAfterTables = s.memory.buffer.byteLength;
report.growthsAfterTables = S.counter.growths;
console.log(`studio.wasm: ${report.wasmBytes} B, gzip -9 ${report.wasmGzipBytes} B   (node ${process.version}, ${process.arch})`);
console.log(`memory: initial ${MiB(report.memoryInitial)} MiB, after 3 engines ${MiB(afterInit)} MiB, after 8 shared tables ${MiB(report.memoryAfterTables)} MiB; tables built in ${report.tablesMs.toFixed(0)} ms; memory.grow events: ${S.counter.growths}`);

// heap actually used (malloc high-water: sbrk end) for comparison with three separate instances
const probe = s.studio_alloc(16); report.heapEndAfterTables = probe; s.studio_free(probe);
console.log(`heap end after init + tables: ${MiB(probe)} MiB (one table pool + 3 engines)`);

const A = await load('anode.wasm');
const a = A.x;
a.anode_init(SR, 8);
for (let i = 0; i < a.anode_num_tables(); i++) a.anode_build_table(i);
const probeA = a.anode_alloc(16); a.anode_free(probeA);
report.singleHeapEnd = probeA;
console.log(`anode.wasm (single engine) heap end after tables: ${MiB(probeA)} MiB -> 3 separate instances would need ~${MiB(3 * probeA)} MiB`);

// ------------------------------------------------------------------------------ equivalence
const SL = s.studio_alloc(BLOCK * 4), SR_ = s.studio_alloc(BLOCK * 4);
const AL = a.anode_alloc(BLOCK * 4), AR = a.anode_alloc(BLOCK * 4);
const fS = () => new Float32Array(s.memory.buffer), fA = () => new Float32Array(a.memory.buffer);
// instrument presets bring a wavetable for the "User WAV" slot: install it on both sides
const monoA = a.anode_alloc(a.anode_instrument_length() * 4), monoS = s.studio_alloc(s.studio_instrument_length() * 4);
function installInstrument(c, p) {
  for (const osc of [0, 1]) {
    const t = a.anode_preset_table(p, osc), n = a.anode_instrument_length();
    if (t !== s.studio_preset_table(p, osc)) throw new Error(`preset ${p}: different instrument tables`);
    if (t < 0) continue;
    a.anode_instrument_frames(t, monoA); a.anode_import_wav(monoA, n, osc);
    s.studio_instrument_frames(t, monoS); s.studio_import_build(monoS, n);
    const count = s.studio_table_float_count(), from = s.studio_import_result() >> 2, to = s.studio_user_table_target(c, osc) >> 2;
    fS().copyWithin(to, from, from + count);
    s.studio_user_table_commit(c, osc);
  }
}
const blocks = (sec) => Math.round((sec * SR) / BLOCK);

{
  const C = 1;
  s.studio_set_max_voices(C, 8);
  s.studio_set_sleep_enabled(C, 0); // anode.wasm renders every block: compare like for like
  const chord = [48, 55, 60, 64, 67, 72];
  let worst = 0, worstName = '', compared = 0;
  for (let p = 0; p < a.anode_preset_count(); p++) {
    a.anode_panic(); s.studio_panic();
    for (let i = 0; i < blocks(0.3); i++) { a.anode_process(AL, AR, BLOCK); s.studio_process(C, SL, SR_, BLOCK); }
    a.anode_load_preset(p); installInstrument(C, p); s.studio_load_preset(C, p);
    let maxDiff = 0;
    for (let i = 0; i < blocks(2.5); i++) {
      if (i === 2) { chord.forEach((k, j) => { a.anode_note_on(k, 0.8); s.studio_note_on(C, k, 0.8, 0); }); }
      if (i === blocks(1.5)) { chord.forEach((k) => { a.anode_note_off(k); s.studio_note_off(C, k, 0); }); }
      a.anode_process(AL, AR, BLOCK); s.studio_process(C, SL, SR_, BLOCK);
      const x1 = fA(), x2 = fS();
      for (let k = 0; k < BLOCK; k++) {
        maxDiff = Math.max(maxDiff, Math.abs(x1[(AL >> 2) + k] - x2[(SL >> 2) + k]), Math.abs(x1[(AR >> 2) + k] - x2[(SR_ >> 2) + k]));
      }
    }
    compared++;
    if (maxDiff > worst) { worst = maxDiff; worstName = A.cstr(a.anode_preset_name(p)); }
  }
  report.equivalence = { presets: compared, maxAbsDiff: worst, worstPreset: worstName };
  console.log(`\nequivalence vs anode.wasm: ${compared} presets, 6-note chord, max |diff| = ${worst}${worst ? ` (${worstName})` : ' (bit-identical)'}`);
  s.studio_set_max_voices(C, 6);
  s.studio_set_sleep_enabled(C, 1);
}

// ------------------------------------------------------- sample-accurate offset (one event mid-block)
{
  const C = 2;
  s.studio_panic(); for (let i = 0; i < blocks(0.5); i++) s.studio_process(C, SL, SR_, BLOCK);
  s.studio_load_preset(C, 0); // Init: instant attack
  s.studio_set_sleep_enabled(C, 0);
  for (let i = 0; i < 4; i++) s.studio_process(C, SL, SR_, BLOCK);
  s.studio_note_on(C, 69, 1, 77);
  s.studio_process(C, SL, SR_, BLOCK);
  const f = fS(); let first = -1;
  for (let k = 0; k < BLOCK; k++) if (Math.abs(f[(SL >> 2) + k]) > 1e-7) { first = k; break; }
  report.offsetTest = { requested: 77, firstNonZero: first, latencySamples: s.studio_latency_samples(C) };
  console.log(`sample-accurate note-on: requested offset 77, first non-zero output sample ${first} (Thermion latency ${s.studio_latency_samples(C)} samples)`);
  s.studio_note_off(C, 69, 0); s.studio_set_sleep_enabled(C, 1);
}

// ---------------------------------------------------------------------------------------- CPU
const presetIndex = (name) => { for (let i = 0; i < s.studio_preset_count(); i++) if (S.cstr(s.studio_preset_name(i)) === name) return i; throw new Error(name); };
const paramIndex = (id) => { for (let i = 0; i < s.studio_param_count(); i++) if (S.cstr(s.studio_param_id(i)) === id) return i; throw new Error(id); };
const TH_OS = paramIndex('th_os');
const stats = (arr) => { const v = [...arr].sort((p, q) => p - q); return { mean: arr.reduce((p, q) => p + q, 0) / arr.length, p99: v[Math.floor(0.99 * (v.length - 1))], max: v[v.length - 1] }; };
const pct = (ms) => `${(100 * ms / budgetMs).toFixed(1)} %`;

function renderAll(n) {
  const dts = [];
  for (let i = 0; i < n; i++) {
    const t = performance.now();
    for (let c = 0; c < 3; c++) s.studio_process(c, SL, SR_, BLOCK);
    dts.push(performance.now() - t);
  }
  return stats(dts);
}

function activeSubnormalsInOneBlock() {
  const before = new Uint32Array(s.memory.buffer).slice();
  for (let c = 0; c < 3; c++) s.studio_process(c, SL, SR_, BLOCK);
  const after = new Uint32Array(s.memory.buffer);
  let n = 0;
  for (let i = 0; i < after.length; i++) { const v = after[i]; if ((v & 0x7f800000) === 0 && (v & 0x007fffff) !== 0 && v !== before[i]) n++; }
  return n;
}

const heavy = [
  { ch: 0, preset: 'Tube Reese Bass', notes: [36, 43] },
  { ch: 1, preset: 'Warm Saw Pad', notes: [48, 55, 60, 64, 67, 71] },
  { ch: 2, preset: 'Anode Supersaw', notes: [72, 76, 79, 84] },
];
report.cpu = {};
for (const os of [0, 1, 2]) {
  s.studio_panic(); renderAll(blocks(0.3));
  for (const h of heavy) { s.studio_load_preset(h.ch, presetIndex(h.preset)); s.studio_set_param(h.ch, TH_OS, os); s.studio_set_param(h.ch, paramIndex('th_on'), 1); }
  renderAll(blocks(0.1));
  for (const h of heavy) h.notes.forEach((k) => s.studio_note_on(h.ch, k, 0.85, 0));
  renderAll(blocks(0.5)); // warm-up
  const r = renderAll(blocks(4));
  const voices = [0, 1, 2].map((c) => s.studio_active_voices(c));
  const label = ['1x', '4x', '8x'][os];
  report.cpu[label] = { ...r, voices };
  console.log(`3 channels playing (Bass 2 + Chords 6 + Lead 4 notes, Thermion ${label}): mean ${r.mean.toFixed(3)} ms (${pct(r.mean)}), p99 ${r.p99.toFixed(3)} ms, max ${r.max.toFixed(3)} ms per block; voices ${voices.join('/')}`);
  for (const h of heavy) h.notes.forEach((k) => s.studio_note_off(h.ch, k, 0));
}

// silence: sleep on vs off
for (const h of heavy) s.studio_set_param(h.ch, TH_OS, 1);
renderAll(blocks(12)); // release tails, then >= 1 s of silence: channels fall asleep
const asleep = [0, 1, 2].map((c) => s.studio_is_asleep(c));
const sleeping = renderAll(blocks(4));
const subSleeping = activeSubnormalsInOneBlock();
for (let c = 0; c < 3; c++) s.studio_set_sleep_enabled(c, 0);
renderAll(blocks(1));
const awakeSilent = renderAll(blocks(4));
const subAwake = activeSubnormalsInOneBlock();
report.silence = { asleep, sleeping, awakeSilent, subnormalsSleeping: subSleeping, subnormalsAwake: subAwake };
console.log(`\nsilence, 3 channels asleep (${asleep.join('/')}): mean ${sleeping.mean.toFixed(4)} ms (${pct(sleeping.mean)}) per block`);
console.log(`silence, sleep disabled (rendered):  mean ${awakeSilent.mean.toFixed(4)} ms (${pct(awakeSilent.mean)}) per block`);
console.log(`subnormal words rewritten by one silent block: asleep ${subSleeping}, rendered ${subAwake}`);
for (let c = 0; c < 3; c++) s.studio_set_sleep_enabled(c, 1);

report.growthsTotal = S.counter.growths;
report.memoryFinal = s.memory.buffer.byteLength;
console.log(`\nstudio.wasm memory.grow events in total: ${S.counter.growths}; final memory ${MiB(report.memoryFinal)} MiB`);
if (jsonOut) writeFileSync(jsonOut, JSON.stringify(report, null, 2));
