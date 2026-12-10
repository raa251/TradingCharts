# Wächter: startet fehlende Teile (Backend, Frontend, optional MT5) neu, ohne laufende zu stören.
# Wird alle 5 Minuten von der geplanten Aufgabe "TradingCharts" aufgerufen (siehe install-autostart.ps1).
$ErrorActionPreference = "SilentlyContinue"
$root = Split-Path $PSScriptRoot -Parent
$backend = Join-Path $root "backend"
$frontend = Join-Path $root "frontend"
$logs = Join-Path $root "data\logs"
New-Item -ItemType Directory -Force $logs | Out-Null
$log = Join-Path $logs "watchdog.log"
function Log($m) { Add-Content $log ("{0:yyyy-MM-dd HH:mm:ss} {1}" -f (Get-Date), $m) }
if ((Test-Path $log) -and (Get-Item $log).Length -gt 1MB) { Remove-Item $log }

# MetaTrader 5: nur starten, wenn TC_MT5_PATH in backend\.env gesetzt ist und das Terminal nicht läuft
if (-not (Get-Process terminal64 -ErrorAction SilentlyContinue)) {
    $line = Select-String -Path (Join-Path $backend ".env") -Pattern '^\s*TC_MT5_PATH\s*=\s*(.+)$' | Select-Object -First 1
    if ($line) {
        $exe = $line.Matches[0].Groups[1].Value.Trim().Trim('"')
        if (Test-Path $exe) { Start-Process $exe; Log "MT5 gestartet"; Start-Sleep -Seconds 20 }
    }
}

$backendOk = $false
try { $backendOk = (Invoke-WebRequest -UseBasicParsing -TimeoutSec 5 "http://127.0.0.1:8000/api/health").StatusCode -eq 200 } catch {}
if (-not $backendOk) {
    Get-NetTCPConnection -LocalPort 8000 -State Listen | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force }
    Start-Process -WindowStyle Hidden -WorkingDirectory $backend -FilePath (Join-Path $backend ".venv\Scripts\python.exe") `
        -ArgumentList "-m", "app" -RedirectStandardOutput (Join-Path $logs "backend.log") -RedirectStandardError (Join-Path $logs "backend.err.log")
    Log "Backend war nicht erreichbar - neu gestartet"
}

if (-not (Get-NetTCPConnection -LocalPort 3000 -State Listen)) {
    Start-Process -WindowStyle Hidden -WorkingDirectory $frontend -FilePath "npm.cmd" `
        -ArgumentList "run", "start" -RedirectStandardOutput (Join-Path $logs "frontend.log") -RedirectStandardError (Join-Path $logs "frontend.err.log")
    Log "Frontend lief nicht - neu gestartet"
}
