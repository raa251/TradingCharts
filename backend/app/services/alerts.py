"""Alarm-Engine: läuft im Backend dauerhaft, auch wenn kein Browser offen ist.

Alarmtypen:
- price:     löst aus, wenn der Bid den Preis *kreuzt* (above = von unten nach oben, below = umgekehrt).
             Gibt es noch keinen Vorwert (erster Tick nach Start), wird nur der Vorwert gemerkt.
- indicator: löst aus, wenn ein Indikator auf einer neu abgeschlossenen Kerze ein Signal (Marker) erzeugt.
             Ein Alarm kann mehrere Timeframes überwachen; jeder wird getrennt ausgewertet.
             Multi-Timeframe-Indikatoren holen ihre weiteren Timeframes selbst (siehe IndicatorService).

Verlässlichkeit:
- Pro Alarm und Timeframe wird die zuletzt verarbeitete Kerze in der DB gespeichert: kein Doppelalarm
  nach Neustart, und Signale während eines kurzen Ausfalls werden nachgeholt (es zählt das neueste).
- Beim Anlegen wird zuerst eine Basislinie gesetzt (alte Signale lösen nichts aus).
- Wiederholung: `once` deaktiviert den Alarm nach dem Auslösen, `every` wartet `cooldown_s` Sekunden.
"""

from __future__ import annotations

import asyncio
import functools
import json
import logging
import time
from dataclasses import dataclass, field
from typing import Any, Awaitable, Callable, Optional

from sqlalchemy import delete, select

from app.db import Database
from app.db_models import Alert, AlertEvent
from app.indicators.base import Marker
from app.models import CandleEvent, MarketEvent, TickEvent, Timeframe
from app.services.indicators import IndicatorService
from app.services.market import MarketService
from app.services.push import PushService

logger = logging.getLogger(__name__)

PRICE_STREAM_TF = Timeframe.M1  # Ticks kommen über diesen Stream
MAX_EVENTS_PER_USER = 500
Handle = tuple[tuple[str, Timeframe], Callable[[MarketEvent], None]]


def fresh_markers(markers: list[Marker], last_seen: int, target: int, signals: set[str]) -> list[Marker]:
    """Neue, alarmrelevante Marker: im Zeitfenster, gewünschte Signalart und nicht stumm (außerhalb der Indikator-Zeiten)."""
    return [m for m in markers if last_seen < m.time <= target and m.kind in signals and not m.silent]


@dataclass
class AlertSnapshot:
    id: int
    user_id: int
    name: str
    type: str
    symbol: str
    timeframes: list[Timeframe]
    config: dict[str, Any]
    active: bool
    repeat: str
    cooldown_s: int
    last_triggered_at: Optional[int]
    state: dict[str, int] = field(default_factory=dict)

    @property
    def identity(self) -> str:
        """Ändert sich die Bedingung, werden Laufzeitzustände zurückgesetzt."""
        return json.dumps([self.symbol, [t.value for t in self.timeframes], self.config], sort_keys=True)


def snapshot(row: Alert) -> AlertSnapshot:
    return AlertSnapshot(
        id=row.id,
        user_id=row.user_id,
        name=row.name,
        type=row.type,
        symbol=row.symbol,
        timeframes=[Timeframe(t) for t in (row.timeframes or [])],
        config=dict(row.config or {}),
        active=row.active,
        repeat=row.repeat,
        cooldown_s=row.cooldown_s,
        last_triggered_at=row.last_triggered_at,
        state=dict(row.state or {}),
    )


class AlertEngine:
    def __init__(
        self,
        market: MarketService,
        indicators: IndicatorService,
        db: Database,
        push: PushService,
        *,
        clock: Callable[[], float] = time.time,
        lookback: int = 500,
        refresh_interval_s: float = 60.0,
    ) -> None:
        self.market = market
        self.indicators = indicators
        self.db = db
        self.push = push
        self._clock = clock
        self._lookback = lookback
        self._refresh_interval = refresh_interval_s

        self._alerts: dict[int, AlertSnapshot] = {}
        self._identity: dict[int, str] = {}
        self._handles: dict[tuple[str, Timeframe], Handle] = {}
        self._prev_price: dict[int, float] = {}
        self._locks: dict[tuple[int, str], asyncio.Lock] = {}
        self._tasks: set[asyncio.Task] = set()
        self._refresh_lock = asyncio.Lock()
        self._periodic_task: Optional[asyncio.Task] = None
        self._running = False

    # -- Lebenszyklus ---------------------------------------------------------------
    async def start(self) -> None:
        self._running = True
        await self.refresh()
        self._periodic_task = asyncio.create_task(self._periodic(), name="alert-refresh")

    async def stop(self) -> None:
        self._running = False
        if self._periodic_task:
            self._periodic_task.cancel()
        for task in list(self._tasks):
            task.cancel()
        await asyncio.gather(*(self._tasks | ({self._periodic_task} if self._periodic_task else set())), return_exceptions=True)
        self._tasks.clear()
        for handle in list(self._handles.values()):
            await self.market.remove_listener(handle)
        self._handles.clear()

    async def _periodic(self) -> None:
        while True:
            await asyncio.sleep(self._refresh_interval)
            try:
                await self.refresh()
            except Exception:
                logger.exception("Alarm-Aktualisierung fehlgeschlagen")

    def _spawn(self, coro: Awaitable[Any]) -> None:
        if not self._running:
            if asyncio.iscoroutine(coro):
                coro.close()
            return
        task = asyncio.ensure_future(coro)
        self._tasks.add(task)

        def _done(t: asyncio.Task) -> None:
            self._tasks.discard(t)
            if not t.cancelled() and t.exception() is not None:
                logger.error("Alarm-Task fehlgeschlagen", exc_info=t.exception())

        task.add_done_callback(_done)

    # -- Alarme laden / Streams abgleichen ------------------------------------------------
    def _load(self) -> list[AlertSnapshot]:
        with self.db.session() as s:
            return [snapshot(r) for r in s.scalars(select(Alert).where(Alert.active.is_(True)))]

    async def refresh(self) -> None:
        """Lädt aktive Alarme aus der DB neu und gleicht die Marktdaten-Abos ab. Nach jeder Änderung aufrufen."""
        async with self._refresh_lock:
            loaded = await asyncio.to_thread(self._load)
            merged: dict[int, AlertSnapshot] = {}
            for fresh in loaded:
                current = self._alerts.get(fresh.id)
                if current is not None and self._identity.get(fresh.id) == fresh.identity:
                    # Bedingung unverändert: Laufzeitzustand aus dem Speicher behalten (ist evtl. neuer als die DB)
                    for attr in ("name", "repeat", "cooldown_s", "active"):
                        setattr(current, attr, getattr(fresh, attr))
                    merged[fresh.id] = current
                else:
                    merged[fresh.id] = fresh
                    self._identity[fresh.id] = fresh.identity
                    self._prev_price.pop(fresh.id, None)
            for gone in set(self._alerts) - set(merged):
                self._prev_price.pop(gone, None)
                self._identity.pop(gone, None)
            self._alerts = merged

            wanted: set[tuple[str, Timeframe]] = set()
            for a in merged.values():
                if a.type == "price":
                    wanted.add((a.symbol, PRICE_STREAM_TF))
                else:
                    wanted.update((a.symbol, tf) for tf in a.timeframes)
            for key in wanted - set(self._handles):
                self._handles[key] = await self.market.add_listener(key[0], key[1], functools.partial(self._on_event, key))
            for key in set(self._handles) - wanted:
                await self.market.remove_listener(self._handles.pop(key))

            for a in merged.values():  # Basislinie für neue Indikator-Alarme
                if a.type == "indicator":
                    for tf in a.timeframes:
                        if tf.value not in a.state:
                            self._spawn(self._evaluate(a, tf, baseline=True))

    # -- Ereignisse ----------------------------------------------------------------------
    def _on_event(self, key: tuple[str, Timeframe], event: MarketEvent) -> None:
        symbol, timeframe = key
        if isinstance(event, TickEvent) and timeframe == PRICE_STREAM_TF:
            self._on_tick(event)
        elif isinstance(event, CandleEvent) and event.data.closed:
            self._spawn(self._on_candle_closed(symbol, timeframe))

    def _on_tick(self, event: TickEvent) -> None:
        price = event.data.bid
        for alert in list(self._alerts.values()):
            if alert.type != "price" or not alert.active or alert.symbol != event.symbol:
                continue
            previous = self._prev_price.get(alert.id)
            self._prev_price[alert.id] = price
            if previous is None:
                continue
            level = float(alert.config["price"])
            direction = alert.config["direction"]
            crossed = (previous < level <= price) if direction == "above" else (previous > level >= price)
            if crossed:
                word = "über" if direction == "above" else "unter"
                message = f"{alert.symbol} {word} {level:g} (Bid {price:g})"
                self._spawn(self._fire(alert, message, None))

    async def _on_candle_closed(self, symbol: str, timeframe: Timeframe) -> None:
        for alert in [
            a
            for a in list(self._alerts.values())
            if a.type == "indicator" and a.active and a.symbol == symbol and timeframe in a.timeframes
        ]:
            try:
                await self._evaluate(alert, timeframe, baseline=False)
            except Exception:
                logger.exception("Auswertung von Alarm %s (%s %s) fehlgeschlagen", alert.id, symbol, timeframe.value)

    async def _evaluate(self, alert: AlertSnapshot, timeframe: Timeframe, *, baseline: bool) -> None:
        lock = self._locks.setdefault((alert.id, timeframe.value), asyncio.Lock())
        async with lock:
            if not alert.active:
                return
            cfg = alert.config
            ctx = await self.indicators.fetch(cfg["indicator_id"], alert.symbol, timeframe, self._lookback, cfg.get("params"))
            result = await self.indicators.run(cfg["indicator_id"], ctx)
            closed = [c for c in ctx.candles if c.closed]
            if not closed:
                return
            target = closed[-1].time
            last_seen = alert.state.get(timeframe.value)

            if baseline or last_seen is None:
                await self._save_state(alert, timeframe, target)
                return

            signals = set(cfg.get("signals") or ["buy", "sell"])
            new = fresh_markers(result.markers, last_seen, target, signals)
            await self._save_state(alert, timeframe, target)
            if new:
                marker = new[-1]
                name = self.indicators.registry.get(cfg["indicator_id"]).meta.name
                price = marker.price if marker.price is not None else closed[-1].close
                label = marker.text or marker.kind
                # Verlauf: ausführlich; Push: Überschrift "Symbol · Indikator", Text = Ausgabe des Indikators
                await self._fire(
                    alert,
                    f"{alert.symbol} {timeframe.value}: {label} ({name}) @ {price:g}",
                    timeframe.value,
                    push_title=f"{alert.symbol} · {name}",
                    push_body=label,
                )

    # -- Auslösen ------------------------------------------------------------------------
    def _persist_state(self, alert_id: int, state: dict[str, int]) -> None:
        with self.db.session() as s:
            row = s.get(Alert, alert_id)
            if row is not None:
                row.state = dict(state)

    async def _save_state(self, alert: AlertSnapshot, timeframe: Timeframe, candle_time: int) -> None:
        alert.state[timeframe.value] = candle_time
        await asyncio.to_thread(self._persist_state, alert.id, alert.state)

    def _persist_trigger(
        self, alert: AlertSnapshot, message: str, timeframe: Optional[str], now: int, deactivate: bool
    ) -> Optional[int]:
        with self.db.session() as s:
            row = s.get(Alert, alert.id)
            if row is None:  # zwischenzeitlich gelöscht
                return None
            row.last_triggered_at = now
            row.trigger_count = (row.trigger_count or 0) + 1
            row.state = dict(alert.state)
            if deactivate:
                row.active = False
            event = AlertEvent(
                alert_id=alert.id,
                user_id=alert.user_id,
                alert_name=alert.name,
                triggered_at=now,
                symbol=alert.symbol,
                timeframe=timeframe,
                message=message,
            )
            s.add(event)
            s.flush()
            event_id = event.id
            keep = list(
                s.scalars(
                    select(AlertEvent.id).where(AlertEvent.user_id == alert.user_id).order_by(AlertEvent.id.desc()).limit(MAX_EVENTS_PER_USER)
                )
            )
            if len(keep) == MAX_EVENTS_PER_USER:
                s.execute(delete(AlertEvent).where(AlertEvent.user_id == alert.user_id, AlertEvent.id < min(keep)))
            return event_id

    def _persist_pushed(self, event_id: int, pushed: int) -> None:
        with self.db.session() as s:
            row = s.get(AlertEvent, event_id)
            if row is not None:
                row.pushed = pushed

    async def _fire(
        self,
        alert: AlertSnapshot,
        message: str,
        timeframe: Optional[str],
        *,
        push_title: Optional[str] = None,
        push_body: Optional[str] = None,
    ) -> bool:
        now = int(self._clock())
        if not alert.active:
            return False
        if alert.repeat == "every" and alert.last_triggered_at and now - alert.last_triggered_at < alert.cooldown_s:
            return False
        # Zustand sofort (vor dem ersten await) ändern: schnelle Folgeticks dürfen nicht doppelt auslösen.
        alert.last_triggered_at = now
        deactivate = alert.repeat == "once"
        if deactivate:
            alert.active = False

        event_id = await asyncio.to_thread(self._persist_trigger, alert, message, timeframe, now, deactivate)
        if event_id is None:
            return False
        logger.info("Alarm '%s' ausgelöst: %s", alert.name, message)
        payload = {
            "title": push_title or alert.name,
            "body": push_body or message,
            "url": f"/?symbol={alert.symbol}&tf={timeframe or 'M5'}",
            "tag": f"alert-{alert.id}",
            "alertId": alert.id,
            "ts": now,
        }
        try:
            ok, _failed = await self.push.send_to_user(alert.user_id, payload)
            await asyncio.to_thread(self._persist_pushed, event_id, ok)
        except Exception:
            logger.exception("Push für Alarm %s fehlgeschlagen", alert.id)
        return True
