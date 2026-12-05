@echo off
rem Builds the Reel Studio WebAssembly core into the web app folder.
rem Run from anywhere: scripts\reelwasm\build.bat  (macOS / Linux: sh scripts/reelwasm/build.sh)
rem The work is done by the portable Go program in cmd\build; flags are passed on.
setlocal
pushd "%~dp0" || exit /b 1
go run ./cmd/build %*
set "rc=%errorlevel%"
popd
exit /b %rc%
