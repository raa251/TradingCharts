"""Alarme (Preis und Indikator, auch über mehrere Timeframes) und Web-Push-Abos."""

from __future__ import annotations

import logging
import time
from typing import Any, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, Field
from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from app.auth import AuthUser, get_db, require_user
from app.db_models import Alert, AlertEvent
from app.errors import ProviderError
from app.models import Timeframe

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api")

MAX_ALERTS_PER_USER = 100
MAX_TIMEFRAMES = 4
SIGNAL_KINDS = ("buy", "sell", "info")


def bad(message: str, code: str = "invalid_alert", status: int = 422) -> HTTPException:
    return HTTPException(status_code=status, detail={"error": code, "message": message})


# -- Schemas ------------------------------------------------------------------------------


class AlertIn(BaseModel):
    name: Optional[str] = Field(default=None, max_length=80)
    type: Literal["price", "indicator"]
    symbol: str = Field(min_length=1, max_length=64)
    #: nur für Indikator-Alarme: 1–4 Timeframes, jeder wird einzeln ausgewertet
    timeframes: list[Timeframe] = []
    #: price: {"direction": "above"|"below", "price": 1.1}
    #: indicator: {"indicator_id": "ma_cross", "params": {...}, "signals": ["buy", "sell"]}
    config: dict[str, Any]
    repeat: Literal["once", "every"] = "once"
    cooldown_s: int = Field(default=60, ge=0, le=86400)
    active: bool = True


class AlertPatch(BaseModel):
    name: Optional[str] = Field(default=None, max_length=80)
    active: Optional[bool] = None
    repeat: Optional[Literal["once", "every"]] = None
    cooldown_s: Optional[int] = Field(default=None, ge=0, le=86400)
    timeframes: Optional[list[Timeframe]] = None
    config: Optional[dict[str, Any]] = None


class AlertOut(BaseModel):
    id: int
    name: str
    type: str
    symbol: str
    timeframes: list[Timeframe]
    config: dict[str, Any]
    active: bool
    repeat: str
    cooldown_s: int
    created_at: int
    last_triggered_at: Optional[int]
    trigger_count: int


class AlertEventOut(BaseModel):
    id: int
    alert_id: Optional[int]
    alert_name: str
    triggered_at: int
    symbol: str
    timeframe: Optional[str]
    message: str
    pushed: int


class PushKeys(BaseModel):
    p256dh: str = Field(min_length=1, max_length=256)
    auth: str = Field(min_length=1, max_length=128)


class PushSubscribeIn(BaseModel):
    endpoint: str = Field(min_length=1, max_length=1024)
    keys: PushKeys


class PushUnsubscribeIn(BaseModel):
    endpoint: str = Field(min_length=1, max_length=1024)


def to_out(row: Alert) -> AlertOut:
    return AlertOut(
        id=row.id,
        name=row.name,
        type=row.type,
        symbol=row.symbol,
        timeframes=[Timeframe(t) for t in (row.timeframes or [])],
        config=dict(row.config or {}),
        active=row.active,
        repeat=row.repeat,
        cooldown_s=row.cooldown_s,
        created_at=row.created_at,
        last_triggered_at=row.last_triggered_at,
        trigger_count=row.trigger_count or 0,
    )


# -- Validierung ----------------------------------------------------------------------------


def normalize(request: Request, kind: str, timeframes: list[Timeframe], config: dict[str, Any]) -> tuple[list[Timeframe], dict[str, Any]]:
    """Prüft die Bedingung und gibt bereinigte Timeframes/Konfiguration zurück (Indikator-Parameter aufgelöst)."""
    if kind == "price":
        direction = config.get("direction")
        if direction not in ("above", "below"):
            raise bad("direction muss 'above' oder 'below' sein")
        try:
            price = float(config.get("price"))
        except (TypeError, ValueError):
            raise bad("price muss eine Zahl sein") from None
        if not price > 0 or price != price or price == float("inf"):
            raise bad("price muss größer als 0 sein")
        return [], {"direction": direction, "price": price}

    unique = list(dict.fromkeys(timeframes))
    if not 1 <= len(unique) <= MAX_TIMEFRAMES:
        raise bad(f"Indikator-Alarme brauchen 1 bis {MAX_TIMEFRAMES} Timeframes")
    indicator_id = config.get("indicator_id")
    if not isinstance(indicator_id, str):
        raise bad("indicator_id fehlt")
    try:
        indicator = request.app.state.indicators.get(indicator_id)
    except KeyError:
        raise bad(f"Unbekannter Indikator '{indicator_id}'", "indicator_not_found", 404) from None
    params = config.get("params") or {}
    if not isinstance(params, dict):
        raise bad("params muss ein Objekt sein")
    try:
        resolved = indicator.resolve_params(params)
    except ValueError as exc:
        raise bad(str(exc), "invalid_params") from None
    signals = config.get("signals") or ["buy", "sell"]
    if not isinstance(signals, list) or not signals or any(s not in SIGNAL_KINDS for s in signals):
        raise bad(f"signals darf nur {', '.join(SIGNAL_KINDS)} enthalten")
    return unique, {"indicator_id": indicator_id, "params": resolved, "signals": list(dict.fromkeys(signals))}


async def check_symbol(request: Request, symbol: str) -> None:
    """Prüft das Symbol, wenn die Datenquelle gerade erreichbar ist (sonst wird es akzeptiert)."""
    try:
        known = {s.name for s in await request.app.state.market.list_symbols()}
    except ProviderError:
        return
    if known and symbol not in known:
        raise bad(f"Symbol '{symbol}' ist unbekannt", "symbol_not_found", 404)


def default_name(request: Request, body: AlertIn, config: dict[str, Any], timeframes: list[Timeframe]) -> str:
    if body.type == "price":
        sign = ">" if config["direction"] == "above" else "<"
        return f"{body.symbol} {sign} {config['price']:g}"
    meta = request.app.state.indicators.get(config["indicator_id"]).meta
    return f"{meta.name} {body.symbol} {'/'.join(t.value for t in timeframes)}"[:80]


async def refresh_engine(request: Request) -> None:
    engine = getattr(request.app.state, "alerts", None)
    if engine is not None:
        await engine.refresh()


def _own(db: Session, user: AuthUser, alert_id: int) -> Alert:
    row = db.get(Alert, alert_id)
    if row is None or row.user_id != user.id:
        raise bad("Alarm nicht gefunden", "alert_not_found", 404)
    return row


# -- Alarme ---------------------------------------------------------------------------------


@router.get("/alerts", response_model=list[AlertOut])
def list_alerts(user: AuthUser = Depends(require_user), db: Session = Depends(get_db)) -> list[AlertOut]:
    rows = db.scalars(select(Alert).where(Alert.user_id == user.id).order_by(Alert.id.desc()))
    return [to_out(r) for r in rows]


@router.post("/alerts", response_model=AlertOut, status_code=201)
async def create_alert(
    body: AlertIn, request: Request, user: AuthUser = Depends(require_user), db: Session = Depends(get_db)
) -> AlertOut:
    timeframes, config = normalize(request, body.type, body.timeframes, body.config)
    symbol = body.symbol.strip()
    await check_symbol(request, symbol)

    def work() -> AlertOut:
        count = db.scalar(select(func.count()).select_from(Alert).where(Alert.user_id == user.id)) or 0
        if count >= MAX_ALERTS_PER_USER:
            raise bad(f"Maximal {MAX_ALERTS_PER_USER} Alarme", "too_many")
        row = Alert(
            user_id=user.id,
            name=(body.name or "").strip() or default_name(request, body, config, timeframes),
            type=body.type,
            symbol=symbol,
            timeframes=[t.value for t in timeframes],
            config=config,
            active=body.active,
            repeat=body.repeat,
            cooldown_s=body.cooldown_s,
            created_at=int(time.time()),
            state={},
        )
        db.add(row)
        db.commit()  # vor dem Engine-Refresh sichtbar machen
        db.refresh(row)
        return to_out(row)

    out = await run_in_threadpool(work)
    await refresh_engine(request)
    return out


@router.patch("/alerts/{alert_id}", response_model=AlertOut)
async def update_alert(
    alert_id: int,
    body: AlertPatch,
    request: Request,
    user: AuthUser = Depends(require_user),
    db: Session = Depends(get_db),
) -> AlertOut:
    def load() -> tuple[str, list[Timeframe], dict[str, Any]]:
        row = _own(db, user, alert_id)
        return row.type, [Timeframe(t) for t in (row.timeframes or [])], dict(row.config or {})

    kind, current_tf, current_cfg = await run_in_threadpool(load)
    new_tf, new_cfg = current_tf, current_cfg
    if body.config is not None or body.timeframes is not None:
        new_tf, new_cfg = normalize(
            request, kind, body.timeframes if body.timeframes is not None else current_tf, body.config if body.config is not None else current_cfg
        )

    def work() -> AlertOut:
        row = _own(db, user, alert_id)
        if body.name is not None:
            row.name = body.name.strip() or row.name
        if body.repeat is not None:
            row.repeat = body.repeat
        if body.cooldown_s is not None:
            row.cooldown_s = body.cooldown_s
        if body.config is not None or body.timeframes is not None:
            row.timeframes = [t.value for t in new_tf]
            row.config = new_cfg
            row.state = {}  # neue Bedingung: Basislinie neu setzen, nichts Altes nachholen
        if body.active is not None:
            if body.active and not row.active:
                row.state = {}  # beim Reaktivieren keine verpassten Signale nachholen
            row.active = body.active
        db.commit()
        db.refresh(row)
        return to_out(row)

    out = await run_in_threadpool(work)
    await refresh_engine(request)
    return out


@router.delete("/alerts/{alert_id}", status_code=204)
async def delete_alert(
    alert_id: int, request: Request, user: AuthUser = Depends(require_user), db: Session = Depends(get_db)
) -> None:
    def work() -> None:
        row = _own(db, user, alert_id)
        db.delete(row)
        db.commit()

    await run_in_threadpool(work)
    await refresh_engine(request)


@router.get("/alert-events", response_model=list[AlertEventOut])
def list_events(
    limit: int = Query(50, ge=1, le=500), user: AuthUser = Depends(require_user), db: Session = Depends(get_db)
) -> list[AlertEventOut]:
    rows = db.scalars(select(AlertEvent).where(AlertEvent.user_id == user.id).order_by(AlertEvent.id.desc()).limit(limit))
    return [
        AlertEventOut(
            id=r.id,
            alert_id=r.alert_id,
            alert_name=r.alert_name,
            triggered_at=r.triggered_at,
            symbol=r.symbol,
            timeframe=r.timeframe,
            message=r.message,
            pushed=r.pushed,
        )
        for r in rows
    ]


@router.delete("/alert-events", status_code=204)
def clear_events(user: AuthUser = Depends(require_user), db: Session = Depends(get_db)) -> None:
    db.execute(delete(AlertEvent).where(AlertEvent.user_id == user.id))


# -- Web-Push --------------------------------------------------------------------------------


def _push(request: Request):
    push = getattr(request.app.state, "push", None)
    if push is None or push.public_key is None:
        raise HTTPException(
            status_code=503, detail={"error": "push_unavailable", "message": "Web-Push ist auf dem Server nicht verfügbar"}
        )
    return push


@router.get("/push/config")
async def push_config(request: Request, user: AuthUser = Depends(require_user)) -> dict[str, Any]:
    push = getattr(request.app.state, "push", None)
    if push is None or push.public_key is None:
        return {"enabled": False, "public_key": None, "devices": 0}
    devices = await run_in_threadpool(push.count, user.id)
    return {"enabled": True, "public_key": push.public_key, "devices": devices}


@router.post("/push/subscribe", status_code=204)
async def push_subscribe(body: PushSubscribeIn, request: Request, user: AuthUser = Depends(require_user)) -> None:
    push = _push(request)
    if not body.endpoint.startswith("https://"):
        raise bad("Ungültiger Push-Endpoint", "invalid_subscription")
    await run_in_threadpool(
        push.subscribe, user.id, body.endpoint, body.keys.p256dh, body.keys.auth, request.headers.get("user-agent")
    )


@router.post("/push/unsubscribe", status_code=204)
async def push_unsubscribe(body: PushUnsubscribeIn, request: Request, user: AuthUser = Depends(require_user)) -> None:
    push = _push(request)
    await run_in_threadpool(push.unsubscribe, user.id, body.endpoint)


@router.post("/push/test")
async def push_test(request: Request, user: AuthUser = Depends(require_user)) -> dict[str, int]:
    """Sendet eine Testnachricht an alle Geräte des Benutzers."""
    push = _push(request)
    ok, failed = await push.send_to_user(
        user.id, {"title": "TradingCharts", "body": "Testbenachrichtigung – Push funktioniert.", "url": "/", "tag": "test", "ts": int(time.time())}
    )
    return {"sent": ok, "failed": failed}
