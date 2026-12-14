@echo off
rem Makes C:\romva\romva-move-YYYY-MM-DD_HHMM.zip: everything a new VPS needs (see make-move-kit.ps1).
net session >nul 2>&1
if errorlevel 1 (
  echo Asking for administrator rights...
  powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  exit /b
)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0make-move-kit.ps1"
pause
