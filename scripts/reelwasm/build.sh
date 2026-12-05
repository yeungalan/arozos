#!/bin/sh
# Builds the Reel Studio WebAssembly core into the web app folder.
# Run from anywhere: sh scripts/reelwasm/build.sh
set -eu
here=$(cd "$(dirname "$0")" && pwd)
out="$here/../../src/web/Reel Studio/wasm"
mkdir -p "$out"
cd "$here"
go test ./...
GOOS=js GOARCH=wasm go build -trimpath -ldflags="-s -w" -o "$out/reelcore.wasm" ./cmd/reelcore
cp "$(go env GOROOT)/lib/wasm/wasm_exec.js" "$out/wasm_exec.js"
echo "Built $out/reelcore.wasm"
