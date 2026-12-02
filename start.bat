@echo off
setlocal enabledelayedexpansion
cd /d "%~dp0"

echo ============================================
echo   CS2 Demo Analyzer
echo ============================================

if exist ".venv\Scripts\python.exe" goto run

echo [1/3] looking for Python 3.11+ (awpy 2.0.1 requires it)

set "PYCAND="
for %%V in (3.13 3.12 3.11) do (
  if not defined PYCAND (
    py -%%V -c "import sys;sys.exit(0 if sys.version_info>=(3,11) else 1)" >nul 2>nul
    if not errorlevel 1 set "PYCAND=py -%%V"
  )
)

if not defined PYCAND (
  python -c "import sys;sys.exit(0 if sys.version_info>=(3,11) else 1)" >nul 2>nul
  if not errorlevel 1 set "PYCAND=python"
)

if not defined PYCAND (
  if exist "C:\Users\%USERNAME%\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\python\python.exe" (
    "C:\Users\%USERNAME%\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\python\python.exe" -c "import sys;sys.exit(0 if sys.version_info>=(3,11) else 1)" >nul 2>nul
    if not errorlevel 1 set "PYCAND=C:\Users\%USERNAME%\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\python\python.exe"
  )
)

if not defined PYCAND (
  echo.
  echo [ERROR] No Python 3.11+ found.
  echo   awpy 2.0.1 needs Python 3.11 - 3.13; your default python is probably 3.10.
  echo   Install Python 3.12 from python.org, then run this file again.
  echo.
  pause
  exit /b 1
)

echo   using: !PYCAND!
echo [2/3] creating .venv and installing dependencies (first run can take a few minutes)
!PYCAND! -m venv .venv
if errorlevel 1 (
  echo [ERROR] venv creation failed.
  pause
  exit /b 1
)
".venv\Scripts\python.exe" -m pip install --upgrade pip --quiet
".venv\Scripts\python.exe" -m pip install -r server\requirements.txt
if errorlevel 1 (
  echo [ERROR] dependency install failed - see the messages above.
  pause
  exit /b 1
)

:run
echo [3/3] starting server on http://127.0.0.1:8765
".venv\Scripts\python.exe" server\app.py
pause