# Produktivbetrieb auf dem Windows-Server-PC: Backend (127.0.0.1:8000) + Frontend (Production, Port 3000).
# Von außen erreichbar nur über Tailscale Serve (HTTPS) – siehe deploy/tailscale-serve.ps1.
# MetaTrader 5 muss im selben Windows-Benutzerkonto gestartet und eingeloggt sein.
$ErrorActionPreference = "Stop"
$root = Split-Path $PSScriptRoot -Parent
$backend = Join-Path $root "backend"
$frontend = Join-Path $root "frontend"
$logs = Join-Path $root "data\logs"
New-Item -ItemType Directory -Force $logs | Out-Null

if (-not (Test-Path (Join-Path $backend ".venv"))) {
    python -m venv (Join-Path $backend ".venv")
    & (Join-Path $backend ".venv\Scripts\pip.exe") install -r (Join-Path $backend "requirements.txt")
}
if (-not (Test-Path (Join-Path $backend ".env"))) { Copy-Item (Join-Path $backend ".env.example") (Join-Path $backend ".env") }
if (-not (Test-Path (Join-Path $frontend "node_modules"))) { Push-Location $frontend; npm install; Pop-Location }
if (-not (Test-Path (Join-Path $frontend ".next\BUILD_ID"))) { Push-Location $frontend; npm run build; Pop-Location }

# Alte Instanzen auf den Ports 3000/8000 beenden (sonst startet der neue Prozess nicht: EADDRINUSE)
foreach ($port in 3000, 8000) {
    Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue |
        ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue }
}
Start-Sleep -Seconds 1

Start-Process -WindowStyle Hidden -WorkingDirectory $backend -FilePath (Join-Path $backend ".venv\Scripts\python.exe") `
    -ArgumentList "-m", "app" -RedirectStandardOutput (Join-Path $logs "backend.log") -RedirectStandardError (Join-Path $logs "backend.err.log")
Start-Process -WindowStyle Hidden -WorkingDirectory $frontend -FilePath "npm.cmd" `
    -ArgumentList "run", "start" -RedirectStandardOutput (Join-Path $logs "frontend.log") -RedirectStandardError (Join-Path $logs "frontend.err.log")
Write-Host "Gestartet. Logs: $logs"
