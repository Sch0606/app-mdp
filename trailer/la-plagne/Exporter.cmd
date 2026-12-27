@echo off
setlocal
pushd "%~dp0"
title La Plagne x Clave - Mixage
if "%~1"=="" (
  python mixage.py
) else (
  python mixage.py "%~f1"
)
popd
pause
endlocal
