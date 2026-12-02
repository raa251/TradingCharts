# Startet Backend und Frontend lokal (Windows PowerShell).
# Voraussetzung: MetaTrader 5 ist gestartet und eingeloggt.
$ErrorActionPreference = "Stop"
$root = $PSScriptRoot

# --- Backend-Setup (einmalig) ---
$backend = Join-Path $root "backend"
if (-not (Test-Path (Join-Path $backend ".venv"))) {
    python -m venv (Join-Path $backend ".venv")
    & (Join-Path $backend ".venv\Scripts\pip.exe") install -r (Join-Path $backend "requirements.txt")
}
if (-not (Test-Path (Join-Path $backend ".env"))) {
    Copy-Item (Join-Path $backend ".env.example") (Join-Path $backend ".env")
}

# --- Frontend-Setup (einmalig) ---
$frontend = Join-Path $root "frontend"
if (-not (Test-Path (Join-Path $frontend "node_modules"))) {
    Push-Location $frontend; npm install; Pop-Location
}

# --- Start in zwei Fenstern ---
Start-Process powershell -WorkingDirectory $backend -ArgumentList "-NoExit", "-Command", ".\.venv\Scripts\python.exe -m app"
Start-Process powershell -WorkingDirectory $frontend -ArgumentList "-NoExit", "-Command", "npm run dev"

Start-Sleep -Seconds 5
Start-Process "http://localhost:3000"
