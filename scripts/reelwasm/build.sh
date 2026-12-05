#!/bin/sh
# Builds the Reel Studio WebAssembly core into the web app folder.
# Run from anywhere: sh scripts/reelwasm/build.sh  (Windows: scripts\reelwasm\build.bat)
# The work is done by the portable Go program in cmd/build; flags are passed on.
set -eu
cd "$(dirname "$0")"
exec go run ./cmd/build "$@"
