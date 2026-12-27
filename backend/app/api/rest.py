from __future__ import annotations

from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field

from app import __version__
from app.auth import require_user
from app.build_info import BUILD_INFO, BuildInfo
from app.indicators.base import IndicatorMeta, IndicatorResult
import asyncio

from app.models import CandlesResponse, ConnectionStatus, MultiCandlesResponse, SymbolInfo, Tick, Timeframe
from app.services.market import MarketService

router = APIRouter(prefix="/api")  # öffentlich: nur Health
protected = APIRouter(prefix="/api", dependencies=[Depends(require_user)])


def _service(request: Request) -> MarketService:
    return request.app.state.market


@router.get("/health")
async def health() -> dict[str, str]:
    """Liveness des Backends (unabhängig von MT5)."""
    return {"status": "ok", "version": __version__}


@protected.get("/version", response_model=BuildInfo)
async def version() -> BuildInfo:
    """Git-Stand des laufenden Backends."""
    return BUILD_INFO


@protected.get("/market/status", response_model=ConnectionStatus)
async def market_status(request: Request) -> ConnectionStatus:
    return _service(request).status()


@protected.get("/market/timeframes", response_model=list[Timeframe])
async def market_timeframes() -> list[Timeframe]:
    return list(Timeframe)


@protected.get("/market/symbols", response_model=list[SymbolInfo])
async def market_symbols(
    request: Request,
    search: str = Query("", max_length=64),
    visible_only: bool = False,
    limit: int = Query(0, ge=0, le=20000),
) -> list[SymbolInfo]:
    return await _service(request).list_symbols(search=search, visible_only=visible_only, limit=limit)


@protected.get("/market/candles", response_model=CandlesResponse)
async def market_candles(
    request: Request,
    symbol: str = Query(..., min_length=1, max_length=64),
    timeframe: Timeframe = Timeframe.M1,
    count: Optional[int] = Query(None, ge=1),
    before: Optional[int] = Query(None, ge=0, description="Nur Kerzen vor diesem Zeitpunkt (Unix-Sekunden UTC)"),
) -> CandlesResponse:
    settings = request.app.state.settings
    n = min(count or settings.candles_default_count, settings.candles_max_count)
    service = _service(request)
    candles = await service.get_candles(symbol, timeframe, n, before)
    return CandlesResponse(
        symbol=symbol,
        timeframe=timeframe,
        candles=candles,
        server_utc_offset_seconds=service.status().server_utc_offset_seconds,
    )


@protected.get("/market/candles/multi", response_model=MultiCandlesResponse)
async def market_candles_multi(
    request: Request,
    symbol: str = Query(..., min_length=1, max_length=64),
    timeframes: str = Query(..., description="Kommagetrennt, z. B. M5,H1,H4"),
    count: Optional[int] = Query(None, ge=1),
) -> MultiCandlesResponse:
    """Kerzen mehrerer Timeframes eines Symbols in einer Abfrage (parallel geladen)."""
    try:
        tfs = list(dict.fromkeys(Timeframe(t.strip().upper()) for t in timeframes.split(",") if t.strip()))
    except ValueError:
        raise HTTPException(
            status_code=422,
            detail={"error": "invalid_timeframe", "message": f"Ungültiger Timeframe. Erlaubt: {', '.join(t.value for t in Timeframe)}"},
        ) from None
    if not tfs:
        raise HTTPException(status_code=422, detail={"error": "invalid_timeframe", "message": "Kein Timeframe angegeben"})
    settings = request.app.state.settings
    n = min(count or settings.candles_default_count, settings.candles_max_count)
    service = _service(request)
    results = await asyncio.gather(*(service.get_candles(symbol, tf, n) for tf in tfs))
    return MultiCandlesResponse(
        symbol=symbol,
        candles=dict(zip(tfs, results)),
        server_utc_offset_seconds=service.status().server_utc_offset_seconds,
    )


@protected.get("/market/tick", response_model=Tick)
async def market_tick(request: Request, symbol: str = Query(..., min_length=1, max_length=64)) -> Tick:
    tick = await _service(request).get_tick(symbol)
    if tick is None:
        raise HTTPException(status_code=404, detail={"error": "no_tick", "message": f"Kein Tick für {symbol} verfügbar"})
    return tick


# -- Indikatoren (Struktur für spätere Erweiterungen) ---------------------------


class ComputeRequest(BaseModel):
    symbol: str = Field(min_length=1, max_length=64)
    timeframe: Timeframe = Timeframe.M1
    count: int = Field(default=1000, ge=1, le=5000)
    params: dict[str, Any] = {}


@protected.get("/indicators", response_model=list[IndicatorMeta])
async def indicators_list(request: Request) -> list[IndicatorMeta]:
    return request.app.state.indicators.list()


@protected.get("/indicators/issues")
async def indicators_issues(request: Request) -> list[dict[str, str]]:
    """Plugin-Dateien, die nicht geladen werden konnten (Datei + Fehlermeldung)."""
    return [{"file": i.file, "message": i.message} for i in request.app.state.indicators.issues]


@protected.post("/indicators/reload")
async def indicators_reload(request: Request) -> dict[str, Any]:
    """Liest das Plugin-Verzeichnis neu ein (ohne Neustart)."""
    registry = request.app.state.indicators
    await asyncio.to_thread(registry.reload_plugins)
    return {
        "indicators": [m.id for m in registry.list() if m.source == "plugin"],
        "issues": [{"file": i.file, "message": i.message} for i in registry.issues],
    }


@protected.post("/indicators/{indicator_id}/compute", response_model=IndicatorResult)
async def indicators_compute(indicator_id: str, body: ComputeRequest, request: Request) -> IndicatorResult:
    return await request.app.state.indicator_service.compute(
        indicator_id, body.symbol, body.timeframe, body.count, body.params
    )
