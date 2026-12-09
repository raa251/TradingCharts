@echo off
setlocal EnableDelayedExpansion
chcp 65001 >nul
cd /d "%~dp0"
title TradingCharts Installation

echo ==============================================
echo   TradingCharts - Installation (Windows Server-PC)
echo ==============================================
echo.

rem ---------- 1. Python 3.10-3.13 (fuer das MetaTrader5-Paket; 3.14+ hat noch kein Paket) ----------
set "PYCMD="
for %%V in (3.13 3.12 3.11 3.10) do (
  if not defined PYCMD (
    py -%%V -c "import sys" >nul 2>&1 && set "PYCMD=py -%%V"
  )
)
if not defined PYCMD (
  echo [1/6] Python 3.12 fehlt - installiere ueber winget ...
  winget install -e --id Python.Python.3.12 --accept-source-agreements --accept-package-agreements
  echo.
  echo Python wurde installiert. Bitte dieses Fenster SCHLIESSEN und install.bat erneut starten
  echo ^(damit Windows den neuen Pfad kennt^).
  pause
  exit /b 0
)
echo [1/6] Python gefunden: %PYCMD%

rem ---------- 2. Node.js ----------
where node >nul 2>&1
if errorlevel 1 (
  echo [2/6] Node.js fehlt - installiere ueber winget ...
  winget install -e --id OpenJS.NodeJS.LTS --accept-source-agreements --accept-package-agreements
  echo.
  echo Node.js wurde installiert. Bitte dieses Fenster SCHLIESSEN und install.bat erneut starten.
  pause
  exit /b 0
)
echo [2/6] Node.js gefunden.

rem ---------- 3. Backend ----------
echo [3/6] Backend einrichten ...
if exist backend\.venv\Scripts\python.exe (
  backend\.venv\Scripts\python.exe -c "import sys; sys.exit(0 if sys.version_info < (3,14) else 1)" >nul 2>&1
  if errorlevel 1 (
    echo     Alte .venv mit nicht unterstuetzter Python-Version wird neu erstellt.
    rmdir /s /q backend\.venv
  )
)
if not exist backend\.venv\Scripts\python.exe (
  %PYCMD% -m venv backend\.venv
  if errorlevel 1 goto :fail
)
backend\.venv\Scripts\python.exe -m pip install --upgrade pip >nul
backend\.venv\Scripts\python.exe -m pip install -r backend\requirements.txt
if errorlevel 1 goto :fail
if not exist backend\.env copy backend\.env.example backend\.env >nul

rem ---------- 4. Frontend ----------
echo [4/6] Frontend einrichten und bauen (dauert einige Minuten) ...
pushd frontend
call npm install
if errorlevel 1 (popd & goto :fail)
call npm run build
if errorlevel 1 (popd & goto :fail)
popd

rem ---------- 5. Benutzer ----------
echo.
echo [5/6] Benutzer anlegen
set "UNAME="
set /p UNAME=Benutzername (leer = ueberspringen): 
if defined UNAME (
  pushd backend
  .venv\Scripts\python.exe -m app.cli create-user !UNAME!
  popd
)
:moreusers
set "UNAME="
set /p UNAME=Weiteren Benutzer anlegen (z. B. Kollege, leer = fertig): 
if defined UNAME (
  pushd backend
  .venv\Scripts\python.exe -m app.cli create-user !UNAME!
  popd
  goto :moreusers
)

rem ---------- 6. Tailscale, Autostart, Start ----------
echo.
echo [6/6] Zugriff und Autostart
where tailscale >nul 2>&1
if errorlevel 1 (
  echo Tailscale nicht gefunden - Zugriff von Handy/Laptop braucht es. Download: https://tailscale.com/download
  echo Nach der Installation und Anmeldung install.bat einfach erneut ausfuehren.
) else (
  choice /c JN /m "Per Tailscale (HTTPS im Tailnet) veroeffentlichen"
  if not errorlevel 2 (
    powershell -NoProfile -ExecutionPolicy Bypass -File deploy\tailscale-serve.ps1
  )
)
backend\.venv\Scripts\python.exe deploy\configure_env.py

choice /c JN /m "Automatisch bei Windows-Anmeldung starten (MT5 ebenfalls in den Autostart legen)"
if not errorlevel 2 (
  powershell -NoProfile -ExecutionPolicy Bypass -File deploy\install-autostart.ps1
)

choice /c JN /m "Jetzt starten"
if not errorlevel 2 (
  powershell -NoProfile -ExecutionPolicy Bypass -File deploy\run-server.ps1
  timeout /t 6 >nul
  start "" http://localhost:3000
)

echo.
echo Fertig. MetaTrader 5 muss gestartet und eingeloggt sein.
echo Ohne Autostart: start-server.bat doppelklicken.
pause
exit /b 0

:fail
echo.
echo FEHLER bei der Installation - bitte die Meldung oben lesen.
pause
exit /b 1
