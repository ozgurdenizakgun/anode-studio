import { defineConfig } from 'vite';
import { offline } from './anode/web/offline-plugin.ts';

// Relative base: the site is served from a sub-path (https://<user>.github.io/anode-studio/), so
// every URL in the build must be relative. The AudioWorklet and the Workers are separate chunks;
// studio.wasm is copied from public/ and fetched relative to the page.
// The shared UI controls, styles and wasm types come from the anode/ submodule (anode/web/src/).
export default defineConfig({
  base: './',
  build: {
    outDir: 'dist',
    target: 'es2022',
    assetsInlineLimit: 0, // never inline the worklet / workers as data: URLs
    sourcemap: false,
  },
  plugins: [offline({ prefix: 'anode-studio-', name: 'Anode Studio', shortName: 'Studio', description: 'A light groovebox around three Anode synth engines' })],
  worker: {
    format: 'es',
  },
});
