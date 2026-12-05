@echo off
rem Builds the Cine Studio WebAssembly core into the web app folder.
rem Run from anywhere: scripts\cinewasm\build.bat  (macOS / Linux: sh scripts/cinewasm/build.sh)
rem The work is done by the portable Go program in cmd\build; flags are passed on.
setlocal
pushd "%~dp0" || exit /b 1
go run ./cmd/build %*
set "rc=%errorlevel%"
popd
exit /b %rc%
