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
