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

## Start

```powershell
# Backend
cd backend
python -m venv .venv
.venv\Scripts\activate
pip install -r requirements.txt
copy .env.example .env
uvicorn app.main:app --host 127.0.0.1 --port 8000

# Frontend (zweites Terminal)
cd frontend
npm install
npm run dev
```

Dann http://localhost:3000 öffnen. Alternativ: `start.ps1` im Projektroot.

## Sicherheit

- Backend bindet standardmäßig nur an `127.0.0.1`.
- Es werden keine Zugangsdaten im Code gespeichert; MT5 nutzt das bereits eingeloggte Terminal.
- Rein lesender Zugriff: keine Orders, keine Kontoänderungen.
