# Anode Studio

[![test](https://github.com/ozgurdenizakgun/anode-studio/actions/workflows/test.yml/badge.svg)](https://github.com/ozgurdenizakgun/anode-studio/actions/workflows/test.yml)
[![release](https://img.shields.io/github/v/release/ozgurdenizakgun/anode-studio?color=FF7A2F)](https://github.com/ozgurdenizakgun/anode-studio/releases/latest)
[![licence](https://img.shields.io/badge/licence-AGPLv3-38BDF8)](LICENSE)

A groovebox that runs in the browser: three [Anode](https://github.com/ozgurdenizakgun/anode)
wavetable synths, six drum channels, a piano roll, a mixer and a song mode. Nothing to install, no
account, no samples to download.

**[Open Anode Studio](https://ozgurdenizakgun.github.io/anode-studio/)** ·
[Download for offline use](https://github.com/ozgurdenizakgun/anode-studio/releases/latest) ·
[Anode, the plug-in](https://github.com/ozgurdenizakgun/anode)

![Anode Studio](docs/studio.png)

*Türkçe: Tarayıcıda çalışan bir groovebox. Üç Anode synth'i, altı davul kanalı, piano roll, mixer ve
şarkı modu. Sayfayı aç, **Stüdyoyu Başlat**, sonra **Play**. Arayüz Türkçe ve İngilizce.*

## What you can do

| | |
|---|---|
| **Synths** | Bass, Chords and Lead, each a full Anode: 118 presets (61 of them live instruments), every parameter including the 6-slot mod matrix, your own `.wav` as a wavetable (saved inside the project) |
| **Drums** | Kick, snare, clap, closed / open hat and rim: 98 drum-machine sounds and 76 live ones (acoustic kit, brushes, congas, darbuka, def, davul ...), all synthesised, in 7 kits. Live sounds alternate between 3 takes and get darker when played softly. With volume, pan, pitch and decay, or **your own sound** (up to 12 s, saved inside the project) |
| **Write** | 16 / 32-step rack with accents, piano roll (C2–C6) with velocity, 8 to 32 patterns, song chain of 16 to 96 slots with **filter automation** per synth, swing, undo / redo |
| **Play** | Computer keyboard, on-screen piano, or a MIDI keyboard (velocity, bend, mod wheel, sustain, aftertouch); **live recording** quantised to 16ths, metronome |
| **Mix** | Fader, pan, mute / solo, meter and two sends per channel; **sidechain** from the kick; tempo-synced delay, reverb, soft limiter |
| **Export** | WAV 16 / 24-bit, **stems** (nine 24-bit WAVs + MIDI in a ZIP), **MIDI file**, project as JSON |
| **Everywhere** | Turkish and English, phone layout, works **offline** after the first visit and can be installed as an app from the browser's menu |

<img src="docs/synth.png" alt="Synth panel" width="69%"> <img src="docs/phone.png" alt="Phone layout" width="21%">

**Keys:** `A`–`K` / `W` `E` `T` `Y` `U` play, `Z` / `X` octave, `Space` play / stop, `R` record,
`Ctrl/⌘ Z` undo, `Shift Ctrl/⌘ Z` redo, `Ctrl/⌘ S` save.

## Offline copy

`Anode-Studio-<version>.zip` from the [releases](https://github.com/ozgurdenizakgun/anode-studio/releases/latest)
holds the whole app. Double-click **Anode Studio (Mac).command** or **Anode Studio (Windows).bat**: a
small local server starts (reachable only from your own computer) and the browser opens. It uses what
macOS and Windows already have, so there is nothing else to install. The launchers are not signed:
macOS asks once under System Settings → Privacy & Security.

## How it works

- **One WebAssembly module for three synths.** `dsp/studio_wasm.cpp` holds three `SynthEngine`
  channels that share one pool of wavetables: 40.8 MiB of heap instead of about 121 MiB for three
  separate engines. A silent channel sleeps and costs nothing.
- **The same engine as the plug-in.** Anode is a git submodule. All 118 presets rendered by a Studio
  channel are **bit-identical** to Anode's own module; CI fails otherwise.
- **Sample-accurate timing.** A lookahead scheduler stamps every note with a frame number, applied at
  that sample inside the AudioWorklet block. Playback and all exports read the same timeline
  (`src/timeline.ts`).
- **Small.** `studio.wasm` is 203 kB (76 kB gzip). No frameworks.

## Measured

Node 22 on Apple Silicon, three channels playing 2 + 6 + 4 notes
([results](results/studio_wasm_bench.txt)):

| Thermion oversampling | Share of the 2.667 ms block budget |
|---|---|
| 1x | 12 % |
| 4x (default) | 35 % |
| 8x | 66 % |

On an x86 GitHub runner 4x took about 70 %, so slower computers may need 1x.

## Tested, and not tested

Automated in [CI](.github/workflows/test.yml): project files from v1.0, undo, recording, MIDI and ZIP
output (unit tests); start-up, sound output, exports, stems, wavetables, MIDI input, both languages in
**Chromium, Firefox and WebKit**, and the phone layout in two emulated phones; the offline launchers
on **Windows** and **macOS** runners.

Not tested:
- real phones and tablets, and Safari itself (WebKit is its engine, not the same program);
- a real MIDI keyboard (the tests send MIDI messages through a stand-in);
- latency on other devices;
- how it **sounds**: levels are checked by code, but kits, presets and mix balance were not tuned by ear.

The Thermion tube and tape models are not calibrated against measurements of a real device. Exports
start the engines fresh, so free-running LFOs can begin at another phase than in the live take.

## Build

Needs Emscripten 7.0.5 and Node 22.

```bash
git clone --recurse-submodules https://github.com/ozgurdenizakgun/anode-studio.git && cd anode-studio
```

```bash
npm ci && npm run wasm && npm run build && npx vite preview --base /anode-studio/
```

| Command | |
|---|---|
| `npm run bench` | every preset against `anode.wasm`, memory, CPU |
| `npm test` | unit tests |
| `npm run test:browser` | browser tests (first: `npx playwright install`) |
| `npm run zip` | the offline zip |

To move to a newer Anode: `git -C anode pull origin main`, rebuild, run the bench and the tests, commit
the submodule pointer.

```
anode/      submodule: DSP engine, presets, shared UI controls
dsp/        studio.wasm (three channels), build script, bench
src/        the page: audio/ (worklet, scheduler, drums, mixer, export), ui/, project, timeline
offline/    launchers and packing of the offline zip
tests/      unit/ and e2e/
```

## Licence

[AGPLv3](LICENSE), like Anode. By Özgür Deniz Akgün.
