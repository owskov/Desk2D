@echo off
REM Desk2D v1.0.0 — Zero-Dependency Windows & RDS Desktop App Launcher (GPL-3.0-or-later)
REM Double-click or publish as an RDS RemoteApp. Supports passing a .f2d / .dxf / .dwg / .dwt file path.
setlocal
set "SCRIPT_DIR=%~dp0"
if "%~1"=="" (
  start "" /b powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "%SCRIPT_DIR%Launch-Desk2D-App.ps1"
) else (
  start "" /b powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "%SCRIPT_DIR%Launch-Desk2D-App.ps1" -FilePath "%~1"
)
endlocal
