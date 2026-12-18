@echo off
rem romva update: the newest code, built; the database changes; this server's settings (Caddy, backup);
rem romva restarted. Copied to C:\romva\update.bat by every update. Run as administrator (it asks).
net session >nul 2>&1
if errorlevel 1 (
  echo Asking for administrator rights...
  powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  exit /b
)
cd /d C:\romva\backend && git pull
powershell -NoProfile -ExecutionPolicy Bypass -File C:\romva\backend\deploy\windows\romva-update.ps1
pause
