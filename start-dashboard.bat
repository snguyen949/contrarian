@echo off
REM Starts the BTF dashboard server and opens it in your browser.
REM Keep this window open while you use the dashboard (or install autostart — see SETUP-WINDOWS.md).
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Install it with:  winget install OpenJS.NodeJS.LTS
  pause
  exit /b 1
)
start "" http://localhost:8787
node server\server.js
pause
