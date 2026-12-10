# Richtet den automatischen Start ein:
#  - bei Anmeldung (nach 45 s, MT5 braucht Zeit) und danach alle 5 Minuten als Wächter (deploy\ensure-running.ps1),
#    der Backend/Frontend (und bei gesetztem TC_MT5_PATH auch MT5) neu startet, falls sie nicht laufen
#  - Akku-/Energiespar-Einstellungen so, dass die Aufgabe immer laufen darf
# Wichtig: MT5 braucht eine angemeldete Windows-Sitzung. Für Neustarts (z. B. Windows-Update) Autologin einrichten
# (netplwiz) und den Ruhezustand abschalten (powercfg /change standby-timeout-ac 0).
$script = Join-Path $PSScriptRoot "ensure-running.ps1"
$action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$script`""
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$trigger.Delay = "PT45S"
$trigger.Repetition = (New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes 5)).Repetition
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 10)
Register-ScheduledTask -TaskName "TradingCharts" -Action $action -Trigger $trigger -Settings $settings -RunLevel Limited -Force | Out-Null
powercfg /change standby-timeout-ac 0 | Out-Null
powercfg /change hibernate-timeout-ac 0 | Out-Null
Write-Host "Aufgabe 'TradingCharts' angelegt (Anmeldung + alle 5 Minuten Prüfung). Ruhezustand am Netzteil deaktiviert."
Write-Host "Bitte: Windows-Autologin einrichten (netplwiz) und TC_MT5_PATH in backend\.env setzen, damit MT5 nach einem Neustart mitstartet."
