"""Backtest-API: Sitzung anlegen, vorwärts bewegen, Kerzen und Indikatoren zum Replay-Zeitpunkt abrufen.

Der Zustand liegt im Backend; das Frontend steuert nur (Schritt-Anfragen im Takt der Wiedergabe). Alle
Antworten enthalten ausschließlich Daten bis zum aktuellen Replay-Zeitpunkt.
"""

from __future__ import annotations

from typing import Annotated, Any, Literal, Optional

from fastapi import APIRouter, Depends, Query, Request, Response
from pydantic import BaseModel, BeforeValidator, Field

from app.auth import AuthUser, require_user
from app.indicators.base import IndicatorResult
from app.models import CandlesResponse, Timeframe
from app.services.replay import ReplayService, ReplayState, StepResult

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


class StepRequest(BaseModel):
    steps: int = Field(default=1, ge=1, le=1500, description="Anzahl M1-Kerzen (bei unit=m1)")
    unit: Literal["m1", "candle"] = "m1"
    timeframe: Timeframe = Timeframe.M1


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
    return await session.step(body.steps, body.unit, body.timeframe)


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
