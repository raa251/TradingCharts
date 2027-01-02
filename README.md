# TradingCharts

Eigene Trading-Analyseplattform (TradingView-ähnlich) mit lokaler MetaTrader-5-Anbindung.

```
Browser (Next.js, Lightweight Charts)
        │  REST (History) + WebSocket (Live)
FastAPI-Backend  ──  MarketDataProvider (austauschbar)
                          └── MetaTrader5Provider  (MVP, nur lesend)
```

## Voraussetzungen (Windows-PC)

- Python 3.10+ (Windows, 64 Bit – das `MetaTrader5`-Paket gibt es nur für Windows)
- Node.js 20+
- MetaTrader 5 installiert, **gestartet und eingeloggt**

## Schnellinstallation (Windows-Server-PC)

`install.bat` doppelklicken. Es installiert fehlendes Python 3.12/Node.js per winget, richtet Backend und Frontend ein, legt Benutzer an, trägt die Tailscale-Adresse in `backend\.env` ein und bietet Tailscale-Veröffentlichung und Autostart an. Danach startet `start-server.bat` alles im Hintergrund. Nach einer winget-Installation das Fenster schließen und `install.bat` erneut starten.

## Start (manuell)

```powershell
# Backend
cd backend
python -m venv .venv
.venv\Scripts\activate
pip install -r requirements.txt
copy .env.example .env
python -m app

# Frontend (zweites Terminal)
cd frontend
npm install
npm run dev
```

Dann http://localhost:3000 öffnen. Alternativ: `.\start.ps1` im Projektroot (richtet beim ersten Lauf alles ein und startet beide Teile).

Ohne laufendes MT5 bleibt die Website benutzbar: Der Status zeigt „MT5 getrennt“, das Backend verbindet automatisch neu, sobald das Terminal verfügbar ist.

## Serverbetrieb (Windows-PC dauerhaft, Zugriff vom Handy/Laptop)

1. **Tailscale** auf dem PC, Smartphone und Laptop installieren (gleiches Konto). Der PC ist nur im Tailnet erreichbar, nicht im Internet.
2. Benutzer anlegen: `cd backend; .\.venv\Scripts\python.exe -m app.cli create-user <name>` (Passwort wird abgefragt).
3. `deploy\tailscale-serve.ps1` einmal ausführen (HTTPS auf Port 443: `/` → Frontend, `/api` und `/ws` → Backend) und die ausgegebene
   Adresse in `backend\.env` als `TC_CORS_ORIGINS` eintragen.
4. `deploy\run-server.ps1` startet Backend + Frontend im Hintergrund (Logs in `data\logs`).
   `deploy\install-autostart.ps1` startet das bei Windows-Anmeldung automatisch. MT5 muss im selben Benutzerkonto laufen (Autostart + Autologin).
5. Auf dem Handy die HTTPS-Adresse öffnen, einloggen, „Zum Home-Bildschirm“ (iPhone: nötig für Push) und unter 🔔 → Push aktivieren.

**Alarme** laufen im Backend rund um die Uhr (Preis- und Indikatoralarme, je 1–4 Timeframes) und kommen per Web-Push aufs Handy.
**Eigene Indikatoren**: Python-Dateien in `backend/user_indicators/` (Vorlage `_template.py`), Panel „Indikatoren“ → „Plugins neu laden“.
Ein Indikator fordert weitere Timeframes über `extra_timeframes()` an; das Backend holt sie und richtet sie ohne Lookahead aus.

## Version

Ganz unten in „⚙ Einstellungen“ stehen Commit und Commit-Datum von Oberfläche (Stand beim Build) und Server (Stand beim Start) zum Vergleich mit GitHub. Nach `git pull` das Frontend neu bauen (`cd frontend; npm run build`) und dann `start-server.bat` starten.

## Konfiguration

Siehe `backend/.env.example`. Wichtig:

- `TC_MT5_SERVER_UTC_OFFSET_HOURS`: UTC-Offset der Broker-Serverzeit. Standardmäßig wird er aus frischen Ticks erkannt; bei geschlossenem Markt ggf. manuell setzen.
- `TC_MT5_PATH`: Pfad zur `terminal64.exe` bei mehreren MT5-Installationen.

## Architektur

- `backend/app/providers/base.py` – `MarketDataProvider`-Interface (austauschbare Datenquellen). Neue Quellen (ProjectX, FTMO, …) implementieren dieses Interface und werden in `providers/__init__.py` registriert.
- `backend/app/providers/mt5.py` – MT5-Provider (nur lesend). MT5-Aufrufe laufen in einem einzelnen Worker-Thread; die Serverzeit wird nach UTC umgerechnet. Live-Daten per kurzem Polling (MT5 hat keine Push-Callbacks).
- `backend/app/services/market.py` – Fan-out (ein Provider-Abo pro Symbol/Timeframe), Konflation pro Client, Zusammenfassen gleichzeitiger Kerzenabfragen.
- `backend/app/indicators/` – Indikator-Schnittstelle (`Indicator`, `IndicatorResult` mit Linien, Markern, Zonen, Levels) und Registry; SMA als Referenz. Hier kommen später MA, RSI, SMC, FVG, Order Blocks usw. hinein.
- `frontend/` – Next.js 16, Tailwind 4, Lightweight Charts 5. Das Frontend kennt nur die REST-/WebSocket-API, nicht MT5.

### API

| Endpoint | Zweck |
|---|---|
| `GET /api/health` | Backend-Liveness |
| `GET /api/version` | Version und Git-Stand des laufenden Backends |
| `GET /api/market/status` | Verbindungsstatus der Datenquelle |
| `GET /api/market/symbols` | Symbole (`search`, `visible_only`, `limit`) |
| `GET /api/market/candles` | Historie (`symbol`, `timeframe`, `count`, `before`) |
| `GET /api/market/tick` | Letzter Tick |
| `GET /api/indicators`, `POST /api/indicators/{id}/compute` | Indikator-Struktur |
| `WS /ws/market` | Live: Ticks und laufende Kerze (`subscribe`/`unsubscribe`/`ping`) |

Zeitstempel sind überall UTC (Kerzen: Unix-Sekunden, Ticks: Millisekunden).

## Tests

```powershell
cd backend;  pip install -r requirements-dev.txt; pytest
cd frontend; npm test; npm run typecheck
```

Die Backend-Tests nutzen einen Fake des MT5-Moduls und laufen daher auch ohne MetaTrader.

## Backtest, Zeichentool, Darstellung

- **Backtest** (Button „⏪ Backtest“): Startzeitpunkt (UTC) wählen oder zufällig aus den letzten 3 Monaten / 1 / 2 Jahren ziehen und ab dort vorwärts spielen (Play/Pause, +1 Min, +1 Kerze, 1–300 Min/s; Leertaste und Pfeil rechts). Das Backend rechnet in **M1-Auflösung** (wie Bar Replay bei TradingView bzw. „1-Minuten-OHLC“ im MT5-Tester) und baut höhere Timeframes daraus ohne Blick in die Zukunft. Echte Ticks werden bewusst nicht verwendet (Historie lückenhaft und riesig). Fehlen Daten für den gewählten Zeitraum, kommt eine klare Meldung (HTTP 422) – das Backend bleibt stabil. Indikatoren (inkl. `smc_scaler`) rechnen im Backtest nur auf den bis dahin sichtbaren Kerzen.
- **Handel im Backtest** (Tab „Handel“ und Buy/Sell in der Steuerleiste): nur Marktausführung zum aktuellen Replay-Preis, optional mit Stopp/Ziel in Pips. SL/TP sind während des Trades beliebig änderbar (Eingabefelder oder Linien im Chart ziehen). Stopp/Ziel werden an den M1-Kerzen geprüft (bei beiden in einer Kerze gilt der Stopp, Gap → Eröffnungskurs); kein Spread. Lotsize optional aus Risiko (% vom Kontostand) und Stopp. Tab „Trades“: Liste und Statistik (Trefferquote, Profit-Faktor, Drawdown, R usw.); „Backtest speichern“ legt Trades und Statistik in der Datenbank ab, Tab „Gespeichert“ zeigt sie wieder an. Geldwerte nutzen Tickwert/Ticksize aus MT5 (ohne diese Daten eine markierte Näherung).
- **Weitere Backtest-Funktionen**: Panel dockt neben/unter dem Chart an (verdeckt die Skala nicht); Einstiegs-/Ausstiegsmarker im Chart (wie MetaTrader); −1 Min / −1 Kerze (Pfeil links) bis zum Startpunkt bzw. letzten Trade; **„⇤ Zu Kerze“**: Kerze im Chart anklicken und direkt dorthin zurückspringen (gleiche Grenzen, Esc bricht ab); Anzeige in **Lokalzeit** (umschaltbar auf UTC); **Gesamtstatistik** über alle gespeicherten Backtests (Tab „Gespeichert“); gespeicherte Sessions per „▶ Hier fortsetzen“ an der Speicherstelle weiterspielen (erneutes Speichern aktualisiert denselben Eintrag); Standardname `SYMBOL_JJJJ_MM_TT_JJJJ_MM_TT`.
- **Pausen & Einstellungen** („⚙ Einstellungen“): Backtest pausiert nach TP/SL und an Indikator-Stopppunkten (Marker mit `pause`; SMC Scaler: Parameter „Backtest pausieren“ je Ereignis, Standard IFVG inversed) – beides abschaltbar; außerdem Standard-Geschwindigkeit, Zeitzone und Chart-Darstellung. Indikator-Parameter vom Typ `color` (z. B. FVG-/IFVG-Farben).
- **Weitere Bedienung**: SL/TP optional im Chart per Drag-and-drop (Handel-Tab „SL/TP im Chart ziehen“: Buy/Sell zeigt einen Entwurf, SL/TP vor dem Eröffnen ziehen, Lotsize folgt live aus dem SL); Positionszeichnungen öffnen ihr Faceplate per Doppelklick; Checkbox „Auto“ unten rechts an der Preisskala; Klick auf einen Trade (Tab „Trades“) springt im Chart dorthin; Klick auf einen Trade eines gespeicherten Backtests lädt ihn im **Review-Modus** (kein Weiterspielen, bis „▶ Hier fortsetzen“ gedrückt wird); Hintergrund-Markierung aktiver Trades (Farbe/An-Aus in den Einstellungen); Restzeit der Kerze an der Preisskala; Trades löschen (✕ in der Trade-Liste); Hotkeys ←/→ Kerze, P Play/Pause, ↑/↓ Geschwindigkeit; Zeitstatistik (Dauer je Backtest, gesamt, letzte 7 Tage, Tab „Gespeichert“); 📷 Screenshot wird lokal auf dem Gerät gespeichert (`SYMBOL_JJJJ_MM_TT_HHMM_TF.png`); Smartphone: Statusleisten-Polster (Safe-Area) statt Unschärfe.
- **Zeichnungen wie TradingView**: Boxen lassen sich an allen vier Ecken und an jeder Kante einzeln skalieren (Anfasser, Kante auch über die ganze Länge ziehbar); Long/Short-Positionen: Ziel-/Stopp-Kante ziehen (Preis), Einstiegs-Anfasser (Einstiegspreis), linke/rechte Kante (Breite), Fläche ziehen verschiebt alles. Der Mauszeiger zeigt die passende Richtung. Einstellung „Auto-Skalierung bei Symbol-/Timeframe-Wechsel“; bei jedem Wechsel wird immer einmal automatisch skaliert. Alarme: Marker außerhalb der Indikator-Session-Zeiten sind „stumm“ und lösen nie aus.
- **Zeichentool** (linke Leiste, ausblendbar): Trendlinie, Strahl, horizontale/vertikale Linie, Box, Fibonacci, Text sowie **Long/Short-Position** (Entry/SL/TP wie bei TradingView mit Gewinn/Verlust, Pips und RR; Klick darauf öffnet Kontostand und Risiko, daraus ergibt sich die Lotsize). Auswählen, verschieben (Ankerpunkte ziehen), Entf löscht, Esc bricht ab. Zeichnungen werden je Symbol gespeichert und sind timeframe-unabhängig.
- **Darstellung** (🎨): Kerzenfarben, Hintergrund, Gitter, Presets; wird pro Benutzer gespeichert.
- **Autostart/Wächter:** `install.bat` (Option Autostart) bzw. `deploy\install-autostart.ps1` legt eine geplante Aufgabe an, die bei Anmeldung und danach alle 5 Minuten prüft, ob Backend und Frontend laufen, und sie bei Bedarf neu startet (Log: `data\logs\watchdog.log`). Mit `TC_MT5_PATH` in `backend\.env` startet sie auch MetaTrader 5. Nach Windows-Updates/Neustarts braucht der PC Autologin (`netplwiz`), weil MT5 eine angemeldete Sitzung benötigt.
- Aktive Indikatoren stehen als Legende oben links im Chart (ein-/ausblenden, entfernen).

## Sicherheit

- Backend bindet standardmäßig nur an `127.0.0.1`.
- Es werden keine Zugangsdaten im Code gespeichert; MT5 nutzt das bereits eingeloggte Terminal.
- Rein lesender Zugriff: keine Orders, keine Kontoänderungen.
