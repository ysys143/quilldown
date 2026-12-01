#!/bin/sh
# Rebuilds the rhwp WASM engine used by the HWP/HWPX viewer (Quilldown/Resources/hwp).
#
# Result recorded on 2026-12-01 with rhwp v0.9.1 (commit 981ce66b4183b13c1a3b5907e04a8969c8c42034):
#   stock npm @rhwp/core 0.9.1   27,882,066 bytes (gzip 10.5 MB)
#   stock build from source      27,880,629 bytes
#   without PDF import           19,212,541 bytes (gzip 7.2 MB)
#   + opt-level=z                13,826,854 bytes
#   + wasm-opt -Oz               13,114,358 bytes (gzip 5.4 MB)   <- shipped
# SVG output and an edit + save round trip were compared against the stock build on 8 documents (.hwp and .hwpx)
# and were identical (SHA-256 of every page, and of the exported file).
#
# Needs: git, docker. The Docker VM needs about 16 GB of RAM: a 4 GB VM kills rustc (SIGKILL).
#   colima start --profile quilldown-build --cpu 8 --memory 20 --disk 40 --runtime docker
# On macOS with Colima the work folder must be under $HOME (the VM does not share /tmp).
set -eu
RHWP_TAG="${RHWP_TAG:-v0.9.1}"
WORK="${WORK:-$HOME/.cache/quilldown-rhwp}"
CTX="${DOCKER_CONTEXT:-colima-quilldown-build}"
export DOCKER_CONTEXT="$CTX"
OUT="$(cd "$(dirname "$0")/.." && pwd)/Quilldown/Resources/hwp"

mkdir -p "$WORK"
cd "$WORK"
if [ ! -d rhwp ]; then
  # The full repository is about 9 GB (sample documents, fonts). A blobless sparse clone needs under 1 GB.
  git clone --filter=blob:none --no-checkout --depth 1 --branch "$RHWP_TAG" https://github.com/edwardkim/rhwp.git rhwp
  (cd rhwp && git sparse-checkout init --cone &&
   git sparse-checkout set src crates vendor tools bindings scripts .cargo .config assets/fonts assets/font-rules \
     data/font-metrics saved/blank2010.hwp packaging/crates-io && git checkout)
fi
cd rhwp
echo "rhwp commit: $(git rev-parse HEAD)"
docker build -t rhwp-wasm --build-arg UID=1000 --build-arg GID=1000 .
docker run --rm --user 0:0 -e CARGO_TARGET_DIR=/build-target -e CARGO_PROFILE_RELEASE_OPT_LEVEL=z \
  -v "$PWD":/app -v rhwp-cargo-registry:/usr/local/cargo/registry -v rhwp-wasm-target-z:/build-target \
  -v rhwp-wasmpack-cache:/root/.cache/.wasm-pack -w /app rhwp-wasm sh -ec '
  rm -rf pkg-slim
  # no PDF import stack (pdf_oxide, JBIG2, JPEG 2000, ICC): not needed to read and edit HWP
  scripts/wasm-pack-locked.sh --target web --out-dir pkg-slim -- --no-default-features --features wasm-api,console_error_panic_hook
  W=$(find /root/.cache/.wasm-pack -name wasm-opt -type f | head -1)
  "$W" -Oz -all pkg-slim/rhwp_bg.wasm -o pkg-slim/rhwp_bg.opt.wasm'
cp pkg-slim/rhwp_bg.opt.wasm "$OUT/rhwp_bg.wasm"
cp pkg-slim/rhwp.js "$OUT/rhwp.js"
cp LICENSE "$OUT/LICENSE-rhwp.txt"
cp THIRD_PARTY_LICENSES.md "$OUT/THIRD_PARTY_LICENSES-rhwp.md"
ls -la "$OUT"
