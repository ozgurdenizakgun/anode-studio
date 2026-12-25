// Web Audio mixer for 9 channels (3 Anode synths + 6 drums): per channel fader -> pan -> mute
// -> sidechain (every kick pushes the channel down by its `duck` amount), post-fader Delay and Reverb sends, a BPM-synced feedback delay, a procedural-impulse convolution
// reverb and a soft master limiter. Built the same way on the live AudioContext and on the
// OfflineAudioContext of the export, so the .wav matches what plays.

import { audible, DELAY_DIVS, mixOf, NUM_CHANNELS, NUM_SYNTHS, type Project } from '../project';

const KICK = NUM_SYNTHS; // mixer channel that drives the sidechain (muted or not: a ghost kick works too)

export interface Mixer {
  /** Channel inputs in mixer order (synths 0-2, drums 3-8). */
  readonly inputs: GainNode[];
  /** Post-fader analysers (live only). */
  readonly meters: AnalyserNode[];
  readonly master: AnalyserNode | null;
  update(p: Project, at?: number): void;
  /** Sidechain: a kick of strength `vel` sounds at `when`. */
  duck(p: Project, when: number, vel: number): void;
  /** Forgets every scheduled dip (Stop). */
  releaseDucks(): void;
}

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return (((t ^ (t >>> 14)) >>> 0) / 4294967296) * 2 - 1; };
}

/** RMS gain of the reverb for noise at full send and return. The raw noise burst had about 39
    (+32 dB), which buried the dry sound at ordinary send levels. */
const REVERB_GAIN = 1.6;

/** Stereo impulse response: decorrelated noise, exponential decay, progressively darker tail. */
export function impulse(ctx: BaseAudioContext, seconds = 2.4, decay = 2.6): AudioBuffer {
  const sr = ctx.sampleRate, n = Math.round(seconds * sr);
  const b = ctx.createBuffer(2, n, sr);
  for (let c = 0; c < 2; c++) {
    const r = rng(0xa11ce + c * 7919), d = new Float32Array(n);
    let lp = 0;
    const pre = Math.round(0.012 * sr);
    for (let i = pre; i < n; i++) {
      const t = (i - pre) / sr, k = 0.08 + 0.85 * (t / seconds); // one-pole low-pass that darkens with time
      lp += (1 - k) * (r() - lp);
      d[i] = lp * Math.pow(1 - t / seconds, decay);
    }
    let energy = 0;
    for (let i = 0; i < n; i++) energy += d[i] * d[i];
    const g = REVERB_GAIN / Math.sqrt(energy);
    for (let i = 0; i < n; i++) d[i] *= g;
    b.copyToChannel(d, c);
  }
  return b;
}

function softClipCurve(): Float32Array<ArrayBuffer> {
  const n = 2048, c = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1, a = Math.abs(x);
    c[i] = a < 0.8 ? x : Math.sign(x) * (0.8 + 0.2 * Math.tanh((a - 0.8) / 0.2));
  }
  return c;
}

/** `raw` leaves out the master compressor and soft clip (stems: they add up to the mix before the
    limiter). */
export function buildMixer(ctx: BaseAudioContext, p: Project, live: boolean, raw = false): Mixer {
  const bus = ctx.createGain();
  const masterGain = ctx.createGain();
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -6; limiter.knee.value = 6; limiter.ratio.value = 12;
  limiter.attack.value = 0.003; limiter.release.value = 0.15;
  const clip = ctx.createWaveShaper();
  clip.curve = softClipCurve();
  clip.oversample = '2x';
  bus.connect(masterGain);
  if (raw) masterGain.connect(ctx.destination);
  else masterGain.connect(limiter).connect(clip);
  let master: AnalyserNode | null = null;
  if (live) { master = ctx.createAnalyser(); master.fftSize = 1024; clip.connect(master); }
  if (!raw) clip.connect(ctx.destination);

  // delay (feedback loop with a low-pass) and reverb
  const delayIn = ctx.createGain(), delay = ctx.createDelay(2), fb = ctx.createGain(), damp = ctx.createBiquadFilter(), delayOut = ctx.createGain();
  damp.type = 'lowpass'; damp.frequency.value = 4200;
  delayIn.connect(delay).connect(damp).connect(fb).connect(delay);
  damp.connect(delayOut).connect(bus);
  const revIn = ctx.createGain(), conv = ctx.createConvolver(), revOut = ctx.createGain();
  conv.normalize = false;
  conv.buffer = impulse(ctx);
  revIn.connect(conv).connect(revOut).connect(bus);

  const inputs: GainNode[] = [], pans: StereoPannerNode[] = [], mutes: GainNode[] = [], ducks: GainNode[] = [], dSends: GainNode[] = [], rSends: GainNode[] = [], meters: AnalyserNode[] = [];
  for (let k = 0; k < NUM_CHANNELS; k++) {
    const fader = ctx.createGain(), pan = ctx.createStereoPanner(), mute = ctx.createGain(), duck = ctx.createGain(), ds = ctx.createGain(), rs = ctx.createGain();
    fader.channelCountMode = 'explicit'; fader.channelCount = 2;
    fader.connect(pan).connect(mute).connect(duck);
    duck.connect(bus); duck.connect(ds).connect(delayIn); duck.connect(rs).connect(revIn);
    if (live) { const a = ctx.createAnalyser(); a.fftSize = 512; duck.connect(a); meters.push(a); }
    inputs.push(fader); pans.push(pan); mutes.push(mute); ducks.push(duck); dSends.push(ds); rSends.push(rs);
  }

  const set = (param: AudioParam, v: number, at: number) => {
    if (live) param.setTargetAtTime(v, at, 0.015); else param.setValueAtTime(v, at);
  };
  const update = (q: Project, at = ctx.currentTime) => {
    for (let k = 0; k < NUM_CHANNELS; k++) {
      const m = mixOf(q, k);
      set(inputs[k].gain, m.gain * m.gain, at); // fader law: squared (about -12 dB at 0.5)
      set(pans[k].pan, m.pan, at);
      set(mutes[k].gain, audible(q, k) ? 1 : 0, at);
      set(dSends[k].gain, m.delay, at);
      set(rSends[k].gain, m.reverb, at);
    }
    set(masterGain.gain, q.master.gain * q.master.gain, at);
    set(delay.delayTime, (DELAY_DIVS[q.master.delayDiv].beats * 60) / q.bpm, at);
    set(fb.gain, q.master.delayFeedback, at);
    set(delayOut.gain, q.master.delayReturn, at);
    set(revOut.gain, q.master.reverbReturn, at);
  };
  update(p, 0);
  if (live) { // first values without a glide
    for (let k = 0; k < NUM_CHANNELS; k++) { const m = mixOf(p, k); inputs[k].gain.value = m.gain * m.gain; pans[k].pan.value = m.pan; mutes[k].gain.value = audible(p, k) ? 1 : 0; dSends[k].gain.value = m.delay; rSends[k].gain.value = m.reverb; }
    delay.delayTime.value = (DELAY_DIVS[p.master.delayDiv].beats * 60) / p.bpm;
  }
  const duck = (q: Project, when: number, vel: number) => {
    for (let k = 0; k < NUM_CHANNELS; k++) {
      const depth = k === KICK ? 0 : mixOf(q, k).duck * vel;
      if (depth <= 0) continue;
      const g = ducks[k].gain;
      g.setTargetAtTime(1 - depth, when, 0.004); // down within about 12 ms
      g.setTargetAtTime(1, when + 0.04, q.master.duckRelease / 3); // 95 % back after the release time
    }
  };
  const releaseDucks = () => { for (const d of ducks) { d.gain.cancelScheduledValues(ctx.currentTime); d.gain.setTargetAtTime(1, ctx.currentTime, 0.01); } };
  return { inputs, meters, master, update, duck, releaseDucks };
}

/** Peak of an analyser's current window (0 ... 1+). */
export function analyserPeak(a: AnalyserNode, scratch: Float32Array<ArrayBuffer>): number {
  a.getFloatTimeDomainData(scratch);
  let m = 0;
  for (let i = 0; i < scratch.length; i++) m = Math.max(m, Math.abs(scratch[i]));
  return m;
}
