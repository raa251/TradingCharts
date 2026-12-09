@echo off
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File deploy\run-server.ps1
timeout /t 6 >nul
start "" http://localhost:3000
