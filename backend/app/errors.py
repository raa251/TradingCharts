from __future__ import annotations


class ProviderError(Exception):
    """Allgemeiner Fehler einer Datenquelle."""

    code = "provider_error"
    http_status = 502


class ProviderUnavailable(ProviderError):
    """Datenquelle (z. B. MT5-Terminal) ist gerade nicht erreichbar."""

    code = "provider_unavailable"
    http_status = 503


class SymbolNotFound(ProviderError):
    code = "symbol_not_found"
    http_status = 404


class NotSupported(ProviderError):
    """Die Datenquelle kann diese Abfrage nicht beantworten."""

    code = "not_supported"
    http_status = 501


class ReplayError(ProviderError):
    """Basis der Backtest-Fehler. Sie sind erwartbare Eingabe-/Datenprobleme, keine Serverfehler."""

    code = "replay_error"
    http_status = 422


class ReplayNotFound(ReplayError):
    code = "replay_not_found"
    http_status = 404


class InvalidReplayStart(ReplayError):
    code = "invalid_start"


class NoReplayData(ReplayError):
    """Für den gewählten Zeitraum liegen keine (ausreichenden) Kursdaten im Terminal vor."""

    code = "no_data"


class InvalidOrder(ReplayError):
    """Ungültige Backtest-Order (z. B. Stopp auf der falschen Seite, Replay beendet, zu viele Positionen)."""

    code = "invalid_order"


class PositionNotFound(ReplayError):
    code = "position_not_found"
    http_status = 404
