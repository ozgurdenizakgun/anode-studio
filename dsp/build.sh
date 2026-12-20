#!/usr/bin/env bash
# Builds public/studio.wasm (Anode Studio: 3 Anode engines sharing one pool of the 8 built-in
# wavetables, dsp/studio_wasm.cpp) from the Anode DSP sources in the anode/ submodule
# (anode/src/dsp/, anode/src/plugin/Presets.h). Standalone WebAssembly, no JS glue, single-threaded:
# works on GitHub Pages without COOP/COEP headers.
#
#   dsp/build.sh           -> public/studio.wasm and build/anode.wasm
#   dsp/build.sh studio    -> only public/studio.wasm
#   ANODE_FLUSH_DENORMALS=0 ...  -> without the subnormal flush (for comparison only)
#
# build/anode.wasm is Anode's own single-synth module (anode/web/dsp/anode_wasm.cpp). It is not
# published: dsp/bench-studio.mjs renders every preset with both and requires bit-identical output.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
ANODE="$ROOT/anode"
WHAT="${1:-all}"
[ -f "$ANODE/src/dsp/SynthEngine.h" ] || { echo "anode/ submodule missing: git submodule update --init"; exit 1; }
mkdir -p "$ROOT/public" "$ROOT/build"

# studio.wasm, 120 MiB initial memory: ONE pool of 8 tables (~42 MB) shared by 3 engines, plus room
# for a few user tables. Growth stays allowed as a safety net (bench-studio.mjs counts memory.grow).
# anode.wasm keeps Anode's own 96 MiB.
MAXIMUM_MEMORY=$((256 * 1024 * 1024))

em++ --version | head -1

build() { # src out initial-MiB
    local src="$1" out="$2" mem=$(( $3 * 1024 * 1024 ))
    em++ -std=c++17 -O3 -DNDEBUG -DANODE_FLUSH_DENORMALS=${ANODE_FLUSH_DENORMALS:-1} -fno-exceptions -fno-rtti \
        -Wall -Wextra -Wno-unused-parameter -Wno-unused-private-field \
        -I"$ANODE/src/dsp" \
        "$src" \
        -sSTANDALONE_WASM=1 --no-entry \
        -sINITIAL_MEMORY=$mem \
        -sALLOW_MEMORY_GROWTH=1 -sMAXIMUM_MEMORY=$MAXIMUM_MEMORY \
        -sFILESYSTEM=0 \
        -o "$out"
    local bytes gz
    bytes=$(wc -c < "$out" | tr -d ' ')
    gz=$(gzip -9 -c "$out" | wc -c | tr -d ' ')
    echo "built $out: $bytes bytes, gzip -9: $gz bytes"
}

case "$WHAT" in
    studio) build "$HERE/studio_wasm.cpp" "$ROOT/public/studio.wasm" 120 ;;
    all)    build "$HERE/studio_wasm.cpp" "$ROOT/public/studio.wasm" 120
            build "$ANODE/web/dsp/anode_wasm.cpp" "$ROOT/build/anode.wasm" 96 ;;
    *)      echo "usage: build.sh [studio|all]"; exit 1 ;;
esac
