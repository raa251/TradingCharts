from __future__ import annotations

from app.config import Settings
from app.providers.base import MarketDataProvider, Subscription


def create_provider(settings: Settings) -> MarketDataProvider:
    """Factory: wählt den Provider anhand der Konfiguration."""
    if settings.provider == "mt5":
        from app.providers.mt5 import Mt5Provider

        offset = settings.mt5_server_utc_offset_hours
        return Mt5Provider(
            path=settings.mt5_path,
            offset_override_seconds=None if offset is None else int(round(offset * 3600)),
            poll_interval_s=settings.mt5_poll_interval_ms / 1000,
            health_interval_s=settings.mt5_health_interval_s,
            max_backoff_s=settings.mt5_max_backoff_s,
            history_wait_s=settings.mt5_history_wait_s,
        )
    raise ValueError(f"Unbekannter Provider: {settings.provider!r}")


__all__ = ["MarketDataProvider", "Subscription", "create_provider"]
