"""Schnittstelle für austauschbare Marktdaten-Provider.

Das Frontend und der Service kennen nur dieses Interface. Neue Quellen
(ProjectX/TopstepX, andere Broker, ...) implementieren `MarketDataProvider`.
"""

from __future__ import annotations

import logging
from abc import ABC, abstractmethod
from dataclasses import dataclass
from typing import Callable, Optional

from app.errors import NotSupported
from app.models import ConnectionStatus, MarketEvent, SymbolInfo, Tick, Timeframe, Candle

logger = logging.getLogger(__name__)

# Listener werden im Event-Loop aufgerufen und dürfen nicht blockieren.
MarketListener = Callable[[MarketEvent], None]
StatusListener = Callable[[ConnectionStatus], None]


@dataclass(eq=False)
class Subscription:
    symbol: str
    timeframe: Timeframe
    listener: MarketListener
    cancelled: bool = False


class MarketDataProvider(ABC):
    name: str

    def __init__(self) -> None:
        self._status_listeners: list[StatusListener] = []
        # Wird gesetzt, solange die Quelle fehlende Historie nachlädt: {symbol, since (Unix s), max_s}
        self.history_loading: Optional[dict] = None

    # -- Lebenszyklus ---------------------------------------------------------
    @abstractmethod
    async def connect(self) -> None:
        """Verbindung starten. Darf nicht werfen, wenn die Quelle gerade fehlt;
        der Zustand ist über `status()` abfragbar, Wiederverbindung läuft intern."""

    @abstractmethod
    async def close(self) -> None:
        """Verbindung beenden und alle Hintergrundtasks stoppen."""

    @abstractmethod
    def status(self) -> ConnectionStatus: ...

    # -- Daten ----------------------------------------------------------------
    @abstractmethod
    async def list_symbols(self) -> list[SymbolInfo]: ...

    @abstractmethod
    async def get_candles(
        self, symbol: str, timeframe: Timeframe, count: int, before: Optional[int] = None
    ) -> list[Candle]:
        """Letzte `count` Kerzen aufsteigend sortiert. Mit `before` (Unix-Sekunden UTC)
        nur Kerzen, die davor geöffnet haben. Die letzte Kerze kann laufend sein."""

    async def get_candles_range(
        self, symbol: str, timeframe: Timeframe, start: int, end: int, limit: int = 50_000
    ) -> list[Candle]:
        """Kerzen im Zeitbereich [start, end) (Öffnungszeit, Unix-Sekunden UTC), aufsteigend, höchstens `limit`.

        Grundlage des Backtests (Vorwärtsabruf ab einem Zeitpunkt in der Vergangenheit). Eine leere Liste
        heißt: In diesem Zeitraum liegen keine Daten vor. Optional: Quellen ohne diese Funktion lassen den
        Backtest mit einer klaren Fehlermeldung scheitern, der Rest bleibt unberührt."""
        raise NotSupported("Diese Datenquelle unterstützt keine Kerzenabfrage nach Zeitbereich")

    @abstractmethod
    async def get_tick(self, symbol: str) -> Optional[Tick]: ...

    @abstractmethod
    async def subscribe(self, symbol: str, timeframe: Timeframe, listener: MarketListener) -> Subscription:
        """Live-Updates (Ticks + Kerzenänderungen) abonnieren."""

    @abstractmethod
    async def unsubscribe(self, subscription: Subscription) -> None: ...

    # -- Status-Listener ------------------------------------------------------
    def add_status_listener(self, listener: StatusListener) -> None:
        self._status_listeners.append(listener)

    def remove_status_listener(self, listener: StatusListener) -> None:
        if listener in self._status_listeners:
            self._status_listeners.remove(listener)

    def _emit_status(self, status: ConnectionStatus) -> None:
        for listener in list(self._status_listeners):
            try:
                listener(status)
            except Exception:  # Listener-Fehler dürfen den Provider nicht stören
                logger.exception("Status-Listener fehlgeschlagen")
