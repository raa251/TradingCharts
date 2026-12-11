"""ORM-Tabellen. (Pydantic-Datenmodelle für die Marktdaten liegen in app/models.py.)"""

from __future__ import annotations

from typing import Any, Optional

from sqlalchemy import JSON, Boolean, Float, ForeignKey, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.db import Base


class User(Base):
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    username: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    password_hash: Mapped[str] = mapped_column(String(256))
    created_at: Mapped[int] = mapped_column(Integer)


class AuthSession(Base):
    """Serverseitige Login-Session. Gespeichert wird nur der SHA-256-Hash des Cookie-Tokens."""

    __tablename__ = "auth_sessions"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    token_hash: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    created_at: Mapped[int] = mapped_column(Integer)
    expires_at: Mapped[int] = mapped_column(Integer)
    user_agent: Mapped[Optional[str]] = mapped_column(String(256), default=None)


class Favorite(Base):
    __tablename__ = "favorites"
    __table_args__ = (UniqueConstraint("user_id", "symbol", name="uq_favorite_user_symbol"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    symbol: Mapped[str] = mapped_column(String(64))
    position: Mapped[int] = mapped_column(Integer, default=0)


class UserSetting(Base):
    """Geräteübergreifende Einstellungen je Benutzer (z. B. aktive Indikatoren, letzte Ansicht)."""

    __tablename__ = "user_settings"

    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    key: Mapped[str] = mapped_column(String(64), primary_key=True)
    value: Mapped[Any] = mapped_column(JSON)
    updated_at: Mapped[int] = mapped_column(Integer)


class Alert(Base):
    """Alarm eines Benutzers. `config` hängt vom Typ ab:
    - price:     {"direction": "above"|"below", "price": float}   (Auslösung beim Kreuzen des Bid)
    - indicator: {"indicator_id": str, "params": {...}, "signals": ["buy","sell","info"]}
                 (Auslösung bei einem neuen Signal auf einer abgeschlossenen Kerze der gewählten Timeframes)
    """

    __tablename__ = "alerts"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(80))
    type: Mapped[str] = mapped_column(String(16))
    symbol: Mapped[str] = mapped_column(String(64), index=True)
    timeframes: Mapped[Any] = mapped_column(JSON, default=list)
    config: Mapped[Any] = mapped_column(JSON)
    active: Mapped[bool] = mapped_column(Boolean, default=True)
    repeat: Mapped[str] = mapped_column(String(8), default="once")  # once | every
    cooldown_s: Mapped[int] = mapped_column(Integer, default=60)
    created_at: Mapped[int] = mapped_column(Integer)
    last_triggered_at: Mapped[Optional[int]] = mapped_column(Integer, default=None)
    trigger_count: Mapped[int] = mapped_column(Integer, default=0)
    # Laufzeitzustand, damit nach einem Neustart nichts doppelt auslöst (je Timeframe: letzte verarbeitete Kerze)
    state: Mapped[Any] = mapped_column(JSON, default=dict)


class AlertEvent(Base):
    """Verlauf ausgelöster Alarme."""

    __tablename__ = "alert_events"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    alert_id: Mapped[Optional[int]] = mapped_column(ForeignKey("alerts.id", ondelete="SET NULL"), index=True, default=None)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    alert_name: Mapped[str] = mapped_column(String(80))
    triggered_at: Mapped[int] = mapped_column(Integer, index=True)
    symbol: Mapped[str] = mapped_column(String(64))
    timeframe: Mapped[Optional[str]] = mapped_column(String(4), default=None)
    message: Mapped[str] = mapped_column(Text)
    pushed: Mapped[int] = mapped_column(Integer, default=0)  # an wie viele Geräte gesendet


class PushSubscription(Base):
    __tablename__ = "push_subscriptions"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    endpoint: Mapped[str] = mapped_column(String(1024), unique=True)
    p256dh: Mapped[str] = mapped_column(String(256))
    auth: Mapped[str] = mapped_column(String(128))
    user_agent: Mapped[Optional[str]] = mapped_column(String(256), default=None)
    created_at: Mapped[int] = mapped_column(Integer)
    last_ok_at: Mapped[Optional[int]] = mapped_column(Integer, default=None)


class BacktestRun(Base):
    """Gespeicherte Backtest-Sitzung: Trade-Liste und Statistik (die Kerzen selbst werden nicht gespeichert)."""

    __tablename__ = "backtest_runs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(80))
    symbol: Mapped[str] = mapped_column(String(64))
    created_at: Mapped[int] = mapped_column(Integer, index=True)
    start_time: Mapped[int] = mapped_column(Integer)
    end_time: Mapped[int] = mapped_column(Integer)
    initial_balance: Mapped[float] = mapped_column(Float)
    currency: Mapped[str] = mapped_column(String(8))
    stats: Mapped[Any] = mapped_column(JSON)
    trades: Mapped[Any] = mapped_column(JSON)


class UsageDay(Base):
    """Nutzungszeit je Benutzer, Tag (Datum des Benutzers) und Art ("chart" normal, "backtest")."""

    __tablename__ = "usage_days"

    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    day: Mapped[str] = mapped_column(String(10), primary_key=True)  # YYYY-MM-DD
    kind: Mapped[str] = mapped_column(String(10), primary_key=True)
    seconds: Mapped[int] = mapped_column(Integer, default=0)


class RunTime(Base):
    """Aktive Zeit, die in einem gespeicherten Backtest verbracht wurde (eigene Tabelle: keine Migration nötig)."""

    __tablename__ = "backtest_run_times"

    run_id: Mapped[int] = mapped_column(ForeignKey("backtest_runs.id", ondelete="CASCADE"), primary_key=True)
    seconds: Mapped[int] = mapped_column(Integer, default=0)
