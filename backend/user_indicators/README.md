# Eigene Indikatoren

Jede `.py`-Datei in diesem Ordner wird beim Start des Backends geladen
(Dateien mit führendem `_` werden ignoriert). Starte mit `_template.py`.

- Schnittstelle: `app/indicators/base.py`
- Multi-Timeframe-Hilfen: `app/indicators/mtf.py` (`align_htf`, kein Lookahead)
- Berechnungen: `app/indicators/calc.py` (SMA, EMA, RSI)
- Neu laden ohne Neustart: `POST /api/indicators/reload`, Ladefehler: `GET /api/indicators/issues`

Achtung: Plugins sind normaler Python-Code und laufen mit den Rechten des Backends.
Nur eigenen, geprüften Code hier ablegen.
