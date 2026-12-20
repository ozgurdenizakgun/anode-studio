# Anode Studio

A light, FL Studio-style groovebox in the browser, built around three engines of
[**Anode**](https://github.com/ozgurdenizakgun/anode), the hybrid wavetable synth
(AU / VST3 / Standalone, and a single-synth web page at <https://ozgurdenizakgun.github.io/anode/>).

**<https://ozgurdenizakgun.github.io/anode-studio/>**: a light, FL Studio-style groovebox
around three Anode engines. Click **Stüdyoyu Başlat**, then **Play**: the last project (or the
first starter beat) plays at once.

- **3 Anode channels** (Bass, Chords, Lead) in **one** WebAssembly module (`dsp/studio_wasm.cpp`
  → `studio.wasm`) that shares **one** pool of the 8 built-in wavetables. Every channel has the 57
  presets and every `ParamSpec.h` parameter. Polyphony limits: Bass 2, Chords 6, Lead 4 (changeable).
  Thermion defaults to 4x; presets that ask for 8x are capped at 4x; 8x can be chosen, with a CPU
  warning. A silent channel goes to sleep after ~1 s and costs nothing until its next note.
- **6 procedural drum channels** (Kick, Snare, Clap, Closed Hat, Open Hat, Rim/Perc), synthesised at
  start-up, nothing downloaded: **98 sounds** (16–18 per channel), 3 kit characters (**Trap / 808**,
  **909 Punch**, **Lo-Fi Dusty**), closed hat chokes open hat, Volume / Pan / Pitch / Decay per channel.
- **Timing:** a lookahead scheduler on the AudioContext clock. Drums start with
  `AudioBufferSourceNode.start(when)`; synth notes reach the AudioWorklet stamped with a frame number
  and are applied at that sample inside the block. Swing 50–70 %. Live playback and the `.wav`
  export read the same timeline evaluator (`src/timeline.ts`).
- **Channel Rack** (16 or 32 steps, paint by dragging, right-click / Shift for accents),
  **Piano Roll** (C2–C6, move, resize, delete, velocity lane, live playhead), **Synth** panel,
  **Mixer** (9 strips: fader, pan, mute/solo, peak meter, post-fader sends; BPM-synced delay,
  convolution reverb with a procedural impulse, soft limiter), **8 patterns** and a **16-slot song
  chain**, 3 starter projects, Save / Load JSON and `localStorage` autosave.
- **Export WAV** (16-bit with TPDF dither, or 24-bit, 48 kHz stereo): a Worker renders the three Anode
  channels with its own `studio.wasm` faster than real time, then an `OfflineAudioContext` mixes them
  with the drums, sends and limiter through the same mixer graph.
- **Keyboard:** `A`–`K` / `W` `E` `T` `Y` `U` play the selected Anode channel, `Z` / `X` octave,
  `Space` Play / Stop.

Measured in Node 22 on Apple Silicon ([results/studio_wasm_bench.txt](results/studio_wasm_bench.txt)):
`studio.wasm` is 152 kB (66 kB gzip); after the 8 shared tables the heap ends at 40.8 MiB (one
`anode.wasm` alone: 40.4 MiB, so three separate instances would need ~121 MiB); 0 `memory.grow`
events with 120 MiB initial memory. All 57 presets rendered by a Studio channel are bit-identical to
`anode.wasm`. Three channels playing heavy patches (2 + 6 + 4 notes) average 11.5 % of the 2.667 ms
block budget at Thermion 1x, 34.7 % at 4x and 63.3 % at 8x; three sleeping channels ~0 % (13.4 %
if they were rendered). On the x86 GitHub runner 4x measured about 70 %: slower machines may need 1x.

Limits, stated plainly:
- **Tested:** only in the Chromium-based browser on an Apple Silicon
  Mac, served from a sub-path (as `/anode/studio.html` before the move to this repository, and again as
  `/anode-studio/` after it): start-up, the three starter projects, Play / Stop, Pattern
  and Song mode, the Channel Rack, adding and moving notes in the Piano Roll, the Synth and Mixer
  panels, Save / Load JSON, and Export WAV (pattern 16-bit, song 24-bit: headers, length and level
  checked in code). The worklet load shown in the page there was about 26–43 %.
- **Not tested / not judged:** nothing was listened to by ear (mix balance, drum sound quality,
  timing feel), and the drum kits were designed by reasoning, not tuned by listening. Safari, Firefox,
  phones and tablets (touch, iOS audio unlock) and output latency on other devices were not tried.
- The export starts the engines fresh, so free-running LFOs can start at a different phase than in
  the live take. User `.wav` wavetables are not stored in the JSON project.
- Thermion models are not calibrated against measurements of a real device. Licence: AGPLv3.

## Build

Requires Emscripten 7.0.5 and Node 22. The Anode DSP engine is not copied here: it comes from the
[`anode`](https://github.com/ozgurdenizakgun/anode) repository as a git submodule, so a Studio
channel and the plug-in run the same code.

```bash
git clone --recurse-submodules https://github.com/ozgurdenizakgun/anode-studio.git
cd anode-studio
npm ci && npm run wasm && npm run build && npx vite preview --base /anode-studio/
```

The page is then at `http://localhost:4173/anode-studio/`. `npm run wasm` (`dsp/build.sh`) writes
`public/studio.wasm`, and also `build/anode.wasm` (Anode's own single-synth module, not published)
for `npm run bench`, which renders every preset with both and reports memory and CPU
(`results/studio_wasm_bench.txt`). On every push to `main`, `.github/workflows/deploy-pages.yml`
does the same build with emsdk 7.0.5, fails if a Studio channel is not bit-identical to
`anode.wasm`, and publishes `dist/` to GitHub Pages.

To move to a newer Anode engine: `git -C anode pull origin main`, rebuild, run `npm run bench`,
then commit the new submodule pointer.

## Layout

```
anode/                  git submodule: Anode (src/dsp/ engine, src/plugin/Presets.h, and from
                        anode/web/src/ the shared UI controls, styles and wasm types)
dsp/studio_wasm.cpp     studio.wasm: 3 SynthEngine channels, one shared table pool, channel sleep
dsp/build.sh            Emscripten build
dsp/bench-studio.mjs    Node check: equivalence with anode.wasm, memory.grow, CPU
src/                    the page: audio/ (worklet, scheduler, drums, mixer, export), ui/, project, timeline
index.html
```

## Licence

AGPLv3 ([LICENSE](LICENSE)), like Anode. Moved here from `ozgurdenizakgun/anode` (`web/studio.html`,
`web/src/studio/`, `web/dsp/studio_wasm.cpp`; history up to commit `bdb7862` there).
