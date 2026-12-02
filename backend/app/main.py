from __future__ import annotations

import logging
from contextlib import asynccontextmanager
from typing import Optional

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app import __version__
from app.api import rest, ws
from app.config import Settings, get_settings
from app.errors import ProviderError
from app.indicators.registry import IndicatorRegistry, default_registry
from app.providers import MarketDataProvider, create_provider
from app.services.market import MarketService

logger = logging.getLogger("app")


def create_app(
    provider: Optional[MarketDataProvider] = None,
    settings: Optional[Settings] = None,
    indicators: Optional[IndicatorRegistry] = None,
) -> FastAPI:
    settings = settings or get_settings()
    logging.basicConfig(
        level=settings.log_level.upper(),
        format="%(asctime)s %(levelname)-7s %(name)s: %(message)s",
    )

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        market = MarketService(provider or create_provider(settings))
        app.state.market = market
        await market.start()  # wirft nicht, wenn MT5 fehlt; Wiederverbindung läuft im Hintergrund
        logger.info("TradingCharts-Backend %s gestartet (Provider: %s)", __version__, market.provider.name)
        try:
            yield
        finally:
            logger.info("Beende Backend …")
            await market.stop()

    app = FastAPI(title="TradingCharts API", version=__version__, lifespan=lifespan)
    app.state.settings = settings
    app.state.indicators = indicators or default_registry()

    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins,
        allow_methods=["GET", "POST"],
        allow_headers=["Content-Type"],
    )

    @app.exception_handler(ProviderError)
    async def provider_error_handler(_: Request, exc: ProviderError) -> JSONResponse:
        return JSONResponse(status_code=exc.http_status, content={"error": exc.code, "message": str(exc)})

    app.include_router(rest.router)
    app.include_router(ws.router)
    return app
