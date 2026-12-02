@echo off
setlocal
cd /d "%~dp0"

set "PY="
if exist ".venv\Scripts\python.exe" set "PY=.venv\Scripts\python.exe"
if not defined PY (
  py -3.12 -c "import sys" >nul 2>nul && set "PY=py -3.12"
)
if not defined PY (
  python -c "import sys" >nul 2>nul && set "PY=python"
)
if not defined PY (
  echo [ERROR] Python not found.
  pause
  exit /b 1
)

echo Building release zip...
%PY% tools\package_release.py %*
if errorlevel 1 (
  echo [ERROR] packaging failed.
  pause
  exit /b 1
)
echo.
echo Done. Zip is under dist\
pause