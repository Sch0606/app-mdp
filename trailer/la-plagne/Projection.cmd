@echo off
setlocal
pushd "%~dp0"
title La Plagne x Clave
node projection.cjs
if errorlevel 1 pause
popd
endlocal
