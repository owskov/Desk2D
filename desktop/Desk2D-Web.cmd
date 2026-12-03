@echo off
REM Desk2D v1.0.0 — Zero-Dependency Local Web Edition Launcher (GPL-3.0-or-later)
REM Serves local dist/ on loopback and opens Desk2D in your default web browser.
setlocal
set "SCRIPT_DIR=%~dp0"
if "%~1"=="" (
  start "" /b powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "%SCRIPT_DIR%Launch-Desk2D-App.ps1" -Web
) else (
  start "" /b powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "%SCRIPT_DIR%Launch-Desk2D-App.ps1" -Web -FilePath "%~1"
)
endlocal
