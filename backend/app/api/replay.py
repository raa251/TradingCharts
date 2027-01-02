"""Backtest-API: Sitzung anlegen, vorwärts bewegen, Kerzen und Indikatoren zum Replay-Zeitpunkt abrufen.

Der Zustand liegt im Backend; das Frontend steuert nur (Schritt-Anfragen im Takt der Wiedergabe). Alle
Antworten enthalten ausschließlich Daten bis zum aktuellen Replay-Zeitpunkt.
"""

from __future__ import annotations

import logging
from typing import Annotated, Any, Literal, Optional

import time

from fastapi import APIRouter, Depends, Query, Request, Response
from pydantic import BaseModel, BeforeValidator, Field, model_validator
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.auth import AuthUser, get_db, require_user
from app.db_models import BacktestRun, RunTime
from app.errors import InvalidOrder, ReplayNotFound
from app.indicators.base import IndicatorResult
from app.models import CandlesResponse, Timeframe
from app.services.replay import PauseEvent, ReplayService, ReplayState, StepResult
from app.services.trading import Position, Stats, Trade, compute_stats

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/replay", dependencies=[Depends(require_user)])


def _service(request: Request) -> ReplayService:
    return request.app.state.replay


def _whole_seconds(v: Any) -> Any:
    """Brüche (z. B. Date.now()/1000 aus dem Browser) auf ganze Sekunden abrunden statt abzulehnen."""
    if isinstance(v, float) and v == v and abs(v) != float("inf"):
        return int(v // 1)
    return v


Seconds = Annotated[Optional[int], BeforeValidator(_whole_seconds)]


class ReplayCreate(BaseModel):
    symbol: str = Field(min_length=1, max_length=64)
    start: Seconds = Field(default=None, ge=0, description="Startzeitpunkt, Unix-Sekunden UTC")
    random: bool = Field(default=False, description="Zufälligen Zeitpunkt wählen (statt `start`)")
    range_from: Seconds = Field(default=None, ge=0, description="Zufallsbereich ab (Unix-Sekunden UTC)")
    range_to: Seconds = Field(default=None, ge=0, description="Zufallsbereich bis (Unix-Sekunden UTC)")


class WatchSpec(BaseModel):
    """Indikator, dessen Pause-Marker den Backtest anhalten sollen."""

    id: str = Field(min_length=1, max_length=64)
    params: dict[str, Any] = {}


class StepRequest(BaseModel):
    steps: int = Field(default=1, ge=1, le=1500, description="Anzahl M1-Kerzen (bei unit=m1)")
    unit: Literal["m1", "candle"] = "m1"
    timeframe: Timeframe = Timeframe.M1
    watch: list[WatchSpec] = Field(default=[], max_length=5)


class RewindRequest(BaseModel):
    steps: int = Field(default=1, ge=1, le=1500, description="Anzahl M1-Kerzen (bei unit=m1)")
    unit: Literal["m1", "candle", "to"] = "m1"
    timeframe: Timeframe = Timeframe.M1
    to: Seconds = Field(default=None, ge=0, description="Öffnungszeit der gewählten Kerze (bei unit=to)")

    @model_validator(mode="after")
    def _needs_target(self) -> "RewindRequest":
        if self.unit == "to" and self.to is None:
            raise ValueError("Für unit=to fehlt die Zielkerze (to)")
        return self


class ReplayComputeRequest(BaseModel):
    timeframe: Timeframe = Timeframe.M1
    count: int = Field(default=1000, ge=1, le=5000)
    params: dict[str, Any] = {}


@router.post("", response_model=ReplayState, status_code=201)
async def create_replay(body: ReplayCreate, request: Request, user: AuthUser = Depends(require_user)) -> ReplayState:
    session = await _service(request).create(
        user.id,
        body.symbol,
        start=body.start,
        random_start=body.random,
        range_from=body.range_from,
        range_to=body.range_to,
    )
    return session.state()


class HistoryStatus(BaseModel):
    loading: bool
    symbol: Optional[str] = None
    elapsed_s: float = 0
    max_s: float = 0


@router.get("/history-status", response_model=HistoryStatus)
async def history_status(request: Request, user: AuthUser = Depends(require_user)) -> HistoryStatus:
    return HistoryStatus(**_service(request).history_status())


@router.get("", response_model=list[ReplayState])
async def list_replays(request: Request, user: AuthUser = Depends(require_user)) -> list[ReplayState]:
    return [s.state() for s in _service(request).list(user.id)]


@router.get("/{replay_id}", response_model=ReplayState)
async def get_replay(replay_id: str, request: Request, user: AuthUser = Depends(require_user)) -> ReplayState:
    return _service(request).get(user.id, replay_id).state()


@router.delete("/{replay_id}", status_code=204)
async def delete_replay(replay_id: str, request: Request, user: AuthUser = Depends(require_user)) -> Response:
    _service(request).delete(user.id, replay_id)
    return Response(status_code=204)


@router.post("/{replay_id}/step", response_model=StepResult)
async def step_replay(
    replay_id: str, body: StepRequest, request: Request, user: AuthUser = Depends(require_user)
) -> StepResult:
    session = _service(request).get(user.id, replay_id)
    before = session.now_time
    result = await session.step(body.steps, body.unit, body.timeframe)
    if body.watch and result.advanced > 0:
        result.pauses = await _pauses(request, session, body, before, result.state.now_time)
    return result


async def _pauses(request: Request, session: Any, body: "StepRequest", before: int, after: int) -> list[PauseEvent]:
    """Pause-Marker, die auf in diesem Schritt abgeschlossenen Kerzen des Chart-Timeframes entstanden sind."""
    found: list[PauseEvent] = []
    tf_s = body.timeframe.seconds
    for w in body.watch:
        try:
            async with session.lock:
                res = await request.app.state.indicator_service.compute(
                    w.id, session.symbol, body.timeframe, 400, w.params, source=session
                )
        except Exception:  # noqa: BLE001 - ein fehlerhafter Indikator darf den Schritt nicht verhindern
            logger.warning("Pause-Prüfung für %s fehlgeschlagen", w.id, exc_info=True)
            continue
        for m in res.markers:
            if m.pause and before < m.time + tf_s <= after:
                found.append(PauseEvent(indicator_id=w.id, time=m.time, text=m.text))
    return sorted(found, key=lambda e: e.time)


@router.post("/{replay_id}/rewind", response_model=StepResult)
async def rewind_replay(
    replay_id: str, body: RewindRequest, request: Request, user: AuthUser = Depends(require_user)
) -> StepResult:
    session = _service(request).get(user.id, replay_id)
    return await session.rewind(body.steps, body.unit, body.timeframe, body.to)


@router.get("/{replay_id}/candles", response_model=CandlesResponse)
async def replay_candles(
    replay_id: str,
    request: Request,
    timeframe: Timeframe = Timeframe.M1,
    count: Optional[int] = Query(None, ge=1),
    before: Optional[int] = Query(None, ge=0),
    user: AuthUser = Depends(require_user),
) -> CandlesResponse:
    session = _service(request).get(user.id, replay_id)
    settings = request.app.state.settings
    n = min(count or settings.candles_default_count, settings.candles_max_count)
    async with session.lock:  # nie mitten in einem Schritt lesen
        candles = await session.get_candles(session.symbol, timeframe, n, before)
    return CandlesResponse(
        symbol=session.symbol, timeframe=timeframe, candles=candles, server_utc_offset_seconds=session.offset
    )


@router.post("/{replay_id}/indicators/{indicator_id}/compute", response_model=IndicatorResult)
async def replay_indicator(
    replay_id: str,
    indicator_id: str,
    body: ReplayComputeRequest,
    request: Request,
    user: AuthUser = Depends(require_user),
) -> IndicatorResult:
    """Indikator auf den Replay-Kerzen berechnen: nur Daten bis zum Replay-Zeitpunkt, laufende Kerze unfertig."""
    session = _service(request).get(user.id, replay_id)
    async with session.lock:
        return await request.app.state.indicator_service.compute(
            indicator_id, session.symbol, body.timeframe, body.count, body.params, source=session
        )


# ---- Handel im Backtest -------------------------------------------------------------------


class OrderRequest(BaseModel):
    side: Literal["long", "short"]
    lots: float = Field(gt=0, le=10_000)
    sl: Optional[float] = Field(default=None, gt=0)
    tp: Optional[float] = Field(default=None, gt=0)


class ModifyRequest(BaseModel):
    """Nur gesendete Felder ändern sich; `null` entfernt Stopp bzw. Ziel."""

    sl: Optional[float] = Field(default=None, gt=0)
    tp: Optional[float] = Field(default=None, gt=0)


class AccountRequest(BaseModel):
    initial_balance: float = Field(gt=0, le=1_000_000_000)


class SaveRequest(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    close_open: bool = Field(default=True, description="Offene Positionen zum aktuellen Preis schließen (Grund: end)")


class TradesResponse(BaseModel):
    state: ReplayState
    trades: list[Trade]
    stats: Stats


def _trades_response(session) -> TradesResponse:  # noqa: ANN001
    return TradesResponse(state=session.state(), trades=session.trader.trades, stats=session.trader.stats())


@router.post("/{replay_id}/positions", response_model=Position, status_code=201)
async def open_position(
    replay_id: str, body: OrderRequest, request: Request, user: AuthUser = Depends(require_user)
) -> Position:
    session = _service(request).get(user.id, replay_id)
    async with session.lock:
        return session.open_position(body.side, body.lots, body.sl, body.tp)


@router.patch("/{replay_id}/positions/{position_id}", response_model=Position)
async def modify_position(
    replay_id: str, position_id: str, body: ModifyRequest, request: Request, user: AuthUser = Depends(require_user)
) -> Position:
    session = _service(request).get(user.id, replay_id)
    async with session.lock:
        return session.trader.modify(
            position_id,
            session.price,
            set_sl="sl" in body.model_fields_set,
            sl=body.sl,
            set_tp="tp" in body.model_fields_set,
            tp=body.tp,
        )


@router.post("/{replay_id}/positions/{position_id}/close", response_model=Trade)
async def close_position(
    replay_id: str, position_id: str, request: Request, user: AuthUser = Depends(require_user)
) -> Trade:
    session = _service(request).get(user.id, replay_id)
    async with session.lock:
        return session.close_position(position_id)


@router.get("/{replay_id}/trades", response_model=TradesResponse)
async def get_trades(replay_id: str, request: Request, user: AuthUser = Depends(require_user)) -> TradesResponse:
    session = _service(request).get(user.id, replay_id)
    async with session.lock:
        return _trades_response(session)


@router.delete("/{replay_id}/trades/{trade_id}", response_model=TradesResponse)
async def delete_trade(
    replay_id: str, trade_id: str, request: Request, user: AuthUser = Depends(require_user)
) -> TradesResponse:
    session = _service(request).get(user.id, replay_id)
    async with session.lock:
        if not session.trader.delete_trade(trade_id):
            raise ReplayNotFound("Trade nicht gefunden")
        return _trades_response(session)


@router.post("/{replay_id}/account", response_model=TradesResponse)
async def set_account(
    replay_id: str, body: AccountRequest, request: Request, user: AuthUser = Depends(require_user)
) -> TradesResponse:
    session = _service(request).get(user.id, replay_id)
    async with session.lock:
        session.trader.initial_balance = body.initial_balance
        return _trades_response(session)


MAX_SAVED_RUNS = 100


class SavedRunSummary(BaseModel):
    id: int
    name: str
    symbol: str
    created_at: int
    start_time: int
    end_time: int
    initial_balance: float
    currency: str
    stats: Stats
    seconds: int = 0  # aktiv im Backtest verbrachte Zeit


class SavedRun(SavedRunSummary):
    trades: list[Trade]


def _run_seconds(db: Session, run_id: int) -> int:
    rt = db.get(RunTime, run_id)
    return rt.seconds if rt else 0


def _saved(row: BacktestRun, with_trades: bool, seconds: int = 0) -> SavedRunSummary:
    data = dict(
        id=row.id, name=row.name, symbol=row.symbol, created_at=row.created_at, start_time=row.start_time,
        end_time=row.end_time, initial_balance=row.initial_balance, currency=row.currency, stats=row.stats, seconds=seconds,
    )
    return SavedRun(**data, trades=row.trades) if with_trades else SavedRunSummary(**data)


@router.post("/{replay_id}/save", response_model=SavedRun, status_code=201)
async def save_run(
    replay_id: str,
    body: SaveRequest,
    request: Request,
    user: AuthUser = Depends(require_user),
    db: Session = Depends(get_db),
) -> SavedRun:
    session = _service(request).get(user.id, replay_id)
    existing = db.get(BacktestRun, session.run_id) if session.run_id else None
    if existing is not None and existing.user_id != user.id:
        existing = None
    if existing is None and db.scalar(select(func.count()).select_from(BacktestRun).where(BacktestRun.user_id == user.id)) >= MAX_SAVED_RUNS:
        raise InvalidOrder(f"Höchstens {MAX_SAVED_RUNS} gespeicherte Backtests – bitte alte löschen")
    async with session.lock:
        if body.close_open:
            session.trader.close_all(session.price, session.now_time, "end")
        trades = session.trader.trades
        if not trades and not session.trader.positions:
            raise InvalidOrder("Es gibt noch keine Trades zum Speichern")
        stats = session.trader.stats()
        fields = dict(
            name=body.name.strip(),
            symbol=session.symbol,
            start_time=session.start_time,
            end_time=session.now_time,
            initial_balance=session.trader.initial_balance,
            currency=session.trader.spec.currency,
            stats=stats.model_dump(mode="json"),
            trades=[t.model_dump(mode="json") for t in trades],
        )
        if existing is not None:  # fortgesetzte Sitzung: gespeicherten Lauf aktualisieren
            row = existing
            for k, v in fields.items():
                setattr(row, k, v)
        else:
            row = BacktestRun(user_id=user.id, created_at=int(time.time()), **fields)
            db.add(row)
    db.flush()
    session.run_id = row.id
    total = int(session.base_seconds + session.active_seconds)
    rt = db.get(RunTime, row.id)
    if rt is None:
        db.add(RunTime(run_id=row.id, seconds=total))
    else:
        rt.seconds = max(rt.seconds, total)
    session.base_seconds, session.active_seconds = total, 0.0
    return _saved(row, True, total)  # type: ignore[return-value]


saved_router = APIRouter(prefix="/api/backtests", dependencies=[Depends(require_user)])


@saved_router.get("", response_model=list[SavedRunSummary])
def list_saved(user: AuthUser = Depends(require_user), db: Session = Depends(get_db)) -> list[SavedRunSummary]:
    rows = db.scalars(select(BacktestRun).where(BacktestRun.user_id == user.id).order_by(BacktestRun.created_at.desc()))
    times = dict(db.execute(select(RunTime.run_id, RunTime.seconds)).all())
    return [_saved(r, False, times.get(r.id, 0)) for r in rows]


class OverallStats(BaseModel):
    """Gesamtstatistik über alle gespeicherten Backtests einer Währung."""

    currency: str
    runs: int
    trades: int
    wins: int
    losses: int
    win_rate: Optional[float] = None
    net_profit: float
    gross_profit: float
    gross_loss: float
    profit_factor: Optional[float] = None
    avg_trade: Optional[float] = None
    best_trade: Optional[float] = None
    worst_trade: Optional[float] = None
    worst_drawdown_pct: float = 0.0
    profitable_runs: int = 0
    total_pips: float = 0.0


def summarize(rows: list[BacktestRun]) -> list[OverallStats]:
    groups: dict[str, list[BacktestRun]] = {}
    for r in rows:
        groups.setdefault(r.currency, []).append(r)
    out: list[OverallStats] = []
    for cur, rs in sorted(groups.items()):
        st = [Stats(**r.stats) for r in rs]
        trades = sum(x.trades for x in st)
        wins = sum(x.wins for x in st)
        gp = sum(x.gross_profit for x in st)
        gl = sum(x.gross_loss for x in st)
        net = sum(x.net_profit for x in st)
        bests = [x.best_trade for x in st if x.best_trade is not None]
        worsts = [x.worst_trade for x in st if x.worst_trade is not None]
        out.append(
            OverallStats(
                currency=cur, runs=len(rs), trades=trades, wins=wins, losses=sum(x.losses for x in st),
                win_rate=(wins / trades) if trades else None, net_profit=round(net, 2),
                gross_profit=round(gp, 2), gross_loss=round(gl, 2),
                profit_factor=(gp / abs(gl)) if gl else None,
                avg_trade=(net / trades) if trades else None,
                best_trade=max(bests) if bests else None, worst_trade=min(worsts) if worsts else None,
                worst_drawdown_pct=max((x.max_drawdown_pct for x in st), default=0.0),
                profitable_runs=sum(1 for x in st if x.net_profit > 0),
                total_pips=round(sum(x.total_pips for x in st), 1),
            )
        )
    return out


@saved_router.get("/summary", response_model=list[OverallStats])
def saved_summary(user: AuthUser = Depends(require_user), db: Session = Depends(get_db)) -> list[OverallStats]:
    return summarize(list(db.scalars(select(BacktestRun).where(BacktestRun.user_id == user.id))))


def _row(db: Session, user: AuthUser, run_id: int) -> BacktestRun:
    row = db.get(BacktestRun, run_id)
    if row is None or row.user_id != user.id:
        raise ReplayNotFound("Gespeicherter Backtest nicht gefunden")
    return row


@saved_router.get("/{run_id}", response_model=SavedRun)
def get_saved(run_id: int, user: AuthUser = Depends(require_user), db: Session = Depends(get_db)) -> SavedRun:
    row = _row(db, user, run_id)
    return _saved(row, True, _run_seconds(db, row.id))  # type: ignore[return-value]


@saved_router.post("/{run_id}/resume", response_model=ReplayState, status_code=201)
async def resume_saved(
    run_id: int, request: Request, user: AuthUser = Depends(require_user), db: Session = Depends(get_db)
) -> ReplayState:
    row = _row(db, user, run_id)
    session = await _service(request).resume(
        user.id,
        symbol=row.symbol,
        start_time=row.start_time,
        end_time=row.end_time,
        trades=[Trade(**t) for t in row.trades],
        initial_balance=row.initial_balance,
        run_id=row.id,
        base_seconds=_run_seconds(db, row.id),
    )
    return session.state()


@saved_router.delete("/{run_id}/trades/{trade_id}", response_model=SavedRun)
def delete_saved_trade(
    run_id: int, trade_id: str, user: AuthUser = Depends(require_user), db: Session = Depends(get_db)
) -> SavedRun:
    row = _row(db, user, run_id)
    trades = [Trade(**t) for t in row.trades]
    kept = [t for t in trades if t.id != trade_id]
    if len(kept) == len(trades):
        raise ReplayNotFound("Trade nicht gefunden")
    row.trades = [t.model_dump(mode="json") for t in kept]
    row.stats = compute_stats(kept, row.initial_balance, row.currency, Stats(**row.stats).approximate).model_dump(mode="json")
    db.flush()
    return _saved(row, True, _run_seconds(db, row.id))  # type: ignore[return-value]


@saved_router.delete("/{run_id}", status_code=204)
def delete_saved(run_id: int, user: AuthUser = Depends(require_user), db: Session = Depends(get_db)) -> Response:
    db.delete(_row(db, user, run_id))
    return Response(status_code=204)
