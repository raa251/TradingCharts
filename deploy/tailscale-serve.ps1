# Einmalig: veröffentlicht die App per HTTPS im Tailnet (nicht im Internet).
# Eine Origin für alles -> Cookies/CORS/WebSocket funktionieren ohne Sonderfälle, Web-Push braucht HTTPS.
$ErrorActionPreference = "Stop"
tailscale serve --bg --https=443 --set-path=/    http://127.0.0.1:3000
tailscale serve --bg --https=443 --set-path=/api http://127.0.0.1:8000/api
tailscale serve --bg --https=443 --set-path=/ws  http://127.0.0.1:8000/ws
tailscale serve status
Write-Host "`nTrage die angezeigte https://<rechner>.<tailnet>.ts.net-Adresse in backend\.env ein:"
Write-Host '  TC_CORS_ORIGINS=["https://<rechner>.<tailnet>.ts.net"]'
