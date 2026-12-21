#!/bin/bash
# Packs dist/ (npm run build) with the launchers: build/Anode-Studio-<version>.zip
set -euo pipefail
cd "$(dirname "$0")/.."
V=$(node -p "require('./package.json').version"); N="Anode-Studio-$V"; D="build/zip/$N"
test -f dist/studio.wasm || { echo "run npm run build first"; exit 1; }
rm -rf build/zip; mkdir -p "$D/tools"
cp -R dist "$D/app"
cp offline/*.command offline/*.bat "$D/"; cp offline/serve.pl offline/serve.ps1 "$D/tools/"
sed "s/@VERSION@/$V/" offline/README.txt > "$D/README.txt"; cp LICENSE "$D/LICENSE.txt"
rm -f "build/$N.zip"; (cd build/zip && zip -qrX "../$N.zip" "$N")
echo "build/$N.zip"
