# Richtet den automatischen Start bei Anmeldung ein (MT5 läuft in derselben Sitzung; Windows-Autologin empfohlen).
$script = Join-Path $PSScriptRoot "run-server.ps1"
$action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$script`""
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$trigger.Delay = "PT45S"   # MT5 Zeit zum Starten geben
Register-ScheduledTask -TaskName "TradingCharts" -Action $action -Trigger $trigger -RunLevel Limited -Force
Write-Host "Aufgabe 'TradingCharts' angelegt. MT5 ebenfalls in den Autostart legen (Verknüpfung in shell:startup)."
