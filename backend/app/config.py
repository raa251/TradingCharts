from __future__ import annotations

from functools import lru_cache
from typing import Optional

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Konfiguration aus Umgebungsvariablen / .env (Präfix TC_). Keine Secrets im Code."""

    model_config = SettingsConfigDict(env_file=".env", env_prefix="TC_", extra="ignore")

    # Server: standardmäßig nur lokal erreichbar
    host: str = "127.0.0.1"
    port: int = 8000
    log_level: str = "INFO"
    cors_origins: list[str] = ["http://localhost:3000", "http://127.0.0.1:3000"]

    # Datenbank (SQLite im MVP, später z. B. postgresql+psycopg://...)
    database_url: str = "sqlite:///./data/tradingcharts.db"

    # Login (Einzelbenutzer). Nur für lokale Entwicklung/Tests abschaltbar.
    auth_enabled: bool = True
    session_ttl_days: int = 30
    login_max_failures: int = 5
    login_window_s: int = 300

    # Eigene Indikatoren (Python-Plugins), relativ zum Backend-Verzeichnis
    indicators_dir: str = "user_indicators"

    # Alarme und Web-Push
    alerts_enabled: bool = True
    # Der VAPID-Schlüssel wird beim ersten Start erzeugt (nicht ins Repository einchecken!).
    vapid_key_file: str = "data/vapid_private.pem"
    # Muss für Apple-Geräte eine gültige mailto:- oder https:-Adresse sein.
    vapid_subject: str = "mailto:tradingcharts@example.com"

    # Datenquelle
    provider: str = "mt5"

    # MetaTrader 5
    mt5_path: Optional[str] = None
    mt5_server_utc_offset_hours: Optional[float] = None
    mt5_poll_interval_ms: int = 200
    mt5_health_interval_s: float = 2.0
    mt5_max_backoff_s: float = 15.0
    mt5_history_wait_s: float = 25.0  # max. Wartezeit auf nachgeladene Historie

    # Kerzen-Limits
    candles_default_count: int = 1500
    candles_max_count: int = 5000


@lru_cache
def get_settings() -> Settings:
    return Settings()
