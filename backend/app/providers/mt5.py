"""MetaTrader-5-Provider (nur lesend).

Wichtige Entscheidungen:
- Das MT5-Python-Paket ist nicht thread-sicher und blockierend. Alle Aufrufe laufen
  daher über EINEN dedizierten Worker-Thread (serialisiert, blockiert nie den Event-Loop).
- MT5 liefert Zeitstempel in Broker-Serverzeit (als Epoch maskiert). Wir rechnen
  intern nach UTC um: utc = server_epoch - server_offset.
- Live-Daten: MT5 hat keine Push-Callbacks -> kurzes Polling von symbol_info_tick();
  die laufende Kerze wird nur bei geändertem Tick direkt von MT5 abgefragt.
  So stimmen OHLC/Volumen exakt mit MT5 überein, es entsteht keine eigene Aggregation.
- Es werden ausschließlich lesende MT5-Funktionen verwendet.
"""

from __future__ import annotations

import asyncio
import functools
import logging
import time
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, Callable, Iterable, Optional

from app.errors import ProviderError, ProviderUnavailable, SymbolNotFound
from app.models import (
    Candle,
    CandleEvent,
    ConnectionState,
    ConnectionStatus,
    ErrorEvent,
    OffsetSource,
    SymbolInfo,
    Tick,
    TickEvent,
    Timeframe,
)
from app.providers.base import MarketDataProvider, MarketListener, Subscription

logger = logging.getLogger(__name__)

SYMBOL_CACHE_TTL_S = 60.0
OFFSET_REFRESH_S = 600.0
OFFSET_RETRY_S = 30.0


def estimate_server_offset(
    server_tick_times: Iterable[int],
    now_utc: float,
    *,
    step: int = 1800,
    tolerance: float = 30.0,
    max_abs: int = 14 * 3600,
) -> Optional[int]:
    """Schätzt den UTC-Offset der Broker-Serverzeit (Sekunden).

    Ein frischer Tick hat server_time ≈ utc_now + offset. Der Offset ist ein Vielfaches
    von 30 Minuten. Alte Ticks (Markt geschlossen) liefern krumme Differenzen und werden
    verworfen; mindestens zwei übereinstimmende Symbole sind nötig (sofern verfügbar).
    """
    times = [t for t in server_tick_times if t]
    votes: Counter[int] = Counter()
    for t in times:
        delta = t - now_utc
        rounded = round(delta / step) * step
        if abs(delta - rounded) <= tolerance and abs(rounded) <= max_abs:
            votes[rounded] += 1
    if not votes:
        return None
    offset, count = votes.most_common(1)[0]
    if count < min(2, len(times)):
        return None
    return int(offset)


@dataclass(eq=False)
class _Sub(Subscription):
    last_tick_key: Optional[tuple] = None
    last_bar: Optional[Candle] = None
    error_sent: bool = False


@dataclass
class _Probe:
    state: ConnectionState
    message: Optional[str] = None
    server: Optional[str] = None


OLD_RANGE_S = 3 * 86_400  # ältere Bereiche gelten als "Historie fehlt", nicht als Wochenende


class Mt5Provider(MarketDataProvider):
    name = "metatrader5"

    def __init__(
        self,
        *,
        path: Optional[str] = None,
        offset_override_seconds: Optional[int] = None,
        poll_interval_s: float = 0.2,
        health_interval_s: float = 2.0,
        max_backoff_s: float = 15.0,
        history_wait_s: float = 25.0,
        mt5_module: Any = None,
        clock: Callable[[], float] = time.time,
    ) -> None:
        super().__init__()
        self._mt5 = mt5_module
        self._path = path
        self._override = offset_override_seconds
        self._poll_interval = poll_interval_s
        self._health_interval = health_interval_s
        self._max_backoff = max_backoff_s
        self._history_wait = history_wait_s
        self._clock = clock

        self._exec = ThreadPoolExecutor(max_workers=1, thread_name_prefix="mt5")
        self._initialized = False  # nur im Worker-Thread verwendet
        self._selected: set[str] = set()  # nur im Worker-Thread verwendet

        self._offset: Optional[int] = offset_override_seconds
        self._offset_source = OffsetSource.OVERRIDE if offset_override_seconds is not None else OffsetSource.UNKNOWN
        self._offset_checked_at = 0.0

        self._status = ConnectionStatus(
            provider=self.name,
            state=ConnectionState.DISCONNECTED,
            message="Noch nicht verbunden",
            server_utc_offset_seconds=self._offset,
            offset_source=self._offset_source,
        )
        self._subs: list[_Sub] = []
        self._tasks: list[asyncio.Task] = []
        self._closing = False
        self._symbols_cache: Optional[tuple[float, list[SymbolInfo]]] = None

    # ------------------------------------------------------------------ Lebenszyklus
    async def connect(self) -> None:
        if self._tasks:
            return
        self._closing = False
        if self._mt5 is None:
            try:
                import MetaTrader5 as mt5  # type: ignore[import-not-found]

                self._mt5 = mt5
            except ImportError:
                self._set_status(
                    ConnectionState.DISCONNECTED,
                    "Python-Paket 'MetaTrader5' nicht installiert (nur unter Windows verfügbar: pip install MetaTrader5)",
                )
                logger.error("MetaTrader5-Paket fehlt; Provider bleibt getrennt")
                return
        self._set_status(ConnectionState.CONNECTING, "Verbinde mit MetaTrader 5 …")
        self._tasks = [
            asyncio.create_task(self._supervise(), name="mt5-supervisor"),
            asyncio.create_task(self._poll_loop(), name="mt5-poller"),
        ]

    async def close(self) -> None:
        self._closing = True
        for task in self._tasks:
            task.cancel()
        await asyncio.gather(*self._tasks, return_exceptions=True)
        self._tasks = []
        self._subs.clear()
        if self._mt5 is not None:
            try:
                await self._run(self._shutdown_sync)
            except Exception:
                logger.exception("Fehler beim Beenden der MT5-Verbindung")
        self._exec.shutdown(wait=False, cancel_futures=True)
        self._set_status(ConnectionState.DISCONNECTED, "Beendet")

    def status(self) -> ConnectionStatus:
        return self._status

    # ------------------------------------------------------------------ Hilfen
    async def _run(self, fn: Callable, *args: Any) -> Any:
        loop = asyncio.get_running_loop()
        return await loop.run_in_executor(self._exec, functools.partial(fn, *args))

    def _set_status(
        self, state: ConnectionState, message: Optional[str] = None, server: Optional[str] = None
    ) -> None:
        new = ConnectionStatus(
            provider=self.name,
            state=state,
            message=message,
            server=server if state == ConnectionState.CONNECTED else None,
            server_utc_offset_seconds=self._offset,
            offset_source=self._offset_source,
        )
        if new.same_as(self._status):
            return
        self._status = new
        self._emit_status(new)

    def _require_connected(self) -> None:
        if self._status.state != ConnectionState.CONNECTED:
            raise ProviderUnavailable(self._status.message or "MetaTrader 5 ist nicht verbunden")

    def _tf(self, timeframe: Timeframe) -> int:
        return getattr(self._mt5, f"TIMEFRAME_{timeframe.value}")

    # ------------------------------------------------------------------ Verbindungs-Supervisor
    async def _supervise(self) -> None:
        backoff = 1.0
        while not self._closing:
            try:
                probe: _Probe = await self._run(self._probe_sync)
            except Exception as exc:  # defensiv: Supervisor darf nie sterben
                logger.exception("MT5-Probe fehlgeschlagen")
                probe = _Probe(ConnectionState.DISCONNECTED, f"Unerwarteter Fehler: {exc}")

            if probe.state == ConnectionState.CONNECTED:
                was_connected = self._status.state == ConnectionState.CONNECTED
                if not was_connected:
                    logger.info("MT5 verbunden (Server: %s)", probe.server)
                    await self._run(self._reset_selection_sync)
                    self._offset_checked_at = 0.0
                await self._maybe_refresh_offset()
                self._set_status(ConnectionState.CONNECTED, None, probe.server)
                backoff = 1.0
                delay = self._health_interval
            else:
                if self._status.state == ConnectionState.CONNECTED:
                    logger.warning("MT5-Verbindung verloren: %s", probe.message)
                self._set_status(probe.state, probe.message)
                delay = backoff
                backoff = min(backoff * 2, self._max_backoff)
            await asyncio.sleep(delay)

    def _probe_sync(self) -> _Probe:
        """Prüft/initialisiert die Verbindung. Läuft im MT5-Worker-Thread."""
        mt5 = self._mt5
        try:
            if not self._initialized:
                kwargs = {"path": self._path} if self._path else {}
                if not mt5.initialize(**kwargs):
                    code, msg = mt5.last_error()
                    return _Probe(
                        ConnectionState.DISCONNECTED,
                        f"MT5-Terminal nicht erreichbar ({code}: {msg}). Ist MetaTrader 5 gestartet?",
                    )
                self._initialized = True
            info = mt5.terminal_info()
            if info is None:
                self._shutdown_sync()
                return _Probe(ConnectionState.DISCONNECTED, "Verbindung zum MT5-Terminal verloren")
            if not info.connected:
                return _Probe(ConnectionState.CONNECTING, "MT5-Terminal läuft, aber keine Verbindung zum Broker-Server")
            account = mt5.account_info()
            return _Probe(ConnectionState.CONNECTED, None, getattr(account, "server", None))
        except Exception as exc:
            logger.exception("Fehler bei der MT5-Verbindungsprüfung")
            self._shutdown_sync()
            return _Probe(ConnectionState.DISCONNECTED, f"MT5-Fehler: {exc}")

    def _shutdown_sync(self) -> None:
        try:
            if self._initialized:
                self._mt5.shutdown()
        except Exception:
            logger.debug("mt5.shutdown() fehlgeschlagen", exc_info=True)
        finally:
            self._initialized = False
            self._selected.clear()

    def _reset_selection_sync(self) -> None:
        self._selected.clear()

    # ------------------------------------------------------------------ Zeitumrechnung
    async def _maybe_refresh_offset(self) -> None:
        if self._override is not None:
            return
        age = self._clock() - self._offset_checked_at
        interval = OFFSET_REFRESH_S if self._offset is not None else OFFSET_RETRY_S
        if age < interval:
            return
        self._offset_checked_at = self._clock()
        try:
            times, now = await self._run(self._collect_tick_times_sync)
        except Exception:
            logger.exception("Server-Offset konnte nicht ermittelt werden")
            return
        estimate = estimate_server_offset(times, now)
        if estimate is not None:
            if estimate != self._offset:
                logger.info("MT5-Server-Offset erkannt: UTC%+.1fh", estimate / 3600)
            self._offset = estimate
            self._offset_source = OffsetSource.DETECTED
        elif self._offset is None:
            logger.warning(
                "MT5-Server-Offset nicht ermittelbar (Markt geschlossen?). "
                "Zeiten sind evtl. verschoben; ggf. TC_MT5_SERVER_UTC_OFFSET_HOURS setzen."
            )

    def _collect_tick_times_sync(self) -> tuple[list[int], float]:
        mt5 = self._mt5
        symbols = mt5.symbols_get() or []
        names = [s.name for s in symbols if getattr(s, "visible", False)][:15]
        times: list[int] = []
        for name in names:
            tick = mt5.symbol_info_tick(name)
            if tick is not None and tick.time:
                times.append(int(tick.time))
        return times, self._clock()

    # ------------------------------------------------------------------ Daten (REST)
    async def list_symbols(self) -> list[SymbolInfo]:
        self._require_connected()
        cached = self._symbols_cache
        if cached and self._clock() - cached[0] < SYMBOL_CACHE_TTL_S:
            return cached[1]
        symbols = await self._run(self._symbols_sync)
        self._symbols_cache = (self._clock(), symbols)
        return symbols

    def _symbols_sync(self) -> list[SymbolInfo]:
        raw = self._mt5.symbols_get()
        if raw is None:
            code, msg = self._mt5.last_error()
            raise ProviderError(f"symbols_get() fehlgeschlagen ({code}: {msg})")
        return [
            SymbolInfo(
                name=s.name,
                description=getattr(s, "description", "") or "",
                path=getattr(s, "path", "") or "",
                digits=int(getattr(s, "digits", 5)),
                visible=bool(getattr(s, "visible", False)),
                point=_opt_float(s, "point"),
                tick_size=_opt_float(s, "trade_tick_size"),
                tick_value=_opt_float(s, "trade_tick_value"),
                contract_size=_opt_float(s, "trade_contract_size"),
                volume_min=_opt_float(s, "volume_min"),
                volume_step=_opt_float(s, "volume_step"),
                volume_max=_opt_float(s, "volume_max"),
                currency_profit=getattr(s, "currency_profit", None) or None,
            )
            for s in raw
        ]

    async def get_candles(
        self, symbol: str, timeframe: Timeframe, count: int, before: Optional[int] = None
    ) -> list[Candle]:
        self._require_connected()
        return await self._run(self._candles_sync, symbol, timeframe, count, before)

    def _ensure_symbol_sync(self, symbol: str) -> None:
        if symbol in self._selected:
            return
        mt5 = self._mt5
        info = mt5.symbol_info(symbol)
        if info is None:
            raise SymbolNotFound(f"Symbol '{symbol}' ist im MT5-Terminal nicht bekannt")
        if not info.visible and not mt5.symbol_select(symbol, True):
            code, msg = mt5.last_error()
            raise ProviderError(f"Symbol '{symbol}' konnte nicht aktiviert werden ({code}: {msg})")
        self._selected.add(symbol)

    def _candles_sync(self, symbol: str, timeframe: Timeframe, count: int, before: Optional[int]) -> list[Candle]:
        mt5 = self._mt5
        self._ensure_symbol_sync(symbol)
        tf = self._tf(timeframe)
        offset = self._offset or 0

        if before is None:
            fetch = lambda: mt5.copy_rates_from_pos(symbol, tf, 0, count)  # noqa: E731
        else:
            until = datetime.fromtimestamp(before + offset - 1, tz=timezone.utc)
            fetch = lambda: mt5.copy_rates_from(symbol, tf, until, count)  # noqa: E731

        rates = None
        for attempt in range(4):
            rates = fetch()
            if rates is not None and (len(rates) > 0 or before is not None):
                break
            time.sleep(0.25)  # frisch aktivierte Symbole synchronisieren ihre Historie asynchron
        if rates is None:
            code, msg = mt5.last_error()
            raise ProviderError(f"Kerzenabruf fehlgeschlagen für {symbol} {timeframe.value} ({code}: {msg})")
        return self._rates_to_candles(rates, timeframe, offset)

    async def get_candles_range(
        self, symbol: str, timeframe: Timeframe, start: int, end: int, limit: int = 50_000
    ) -> list[Candle]:
        self._require_connected()
        if end <= start:
            return []
        return await self._run(self._candles_range_sync, symbol, timeframe, start, end, limit)

    def _await_history(self, symbol: str, tf: int, date_from: datetime, date_to: datetime, *, old_range: bool) -> Any:
        """Fehlende Historie vom Broker nachladen lassen und darauf warten.

        Das Terminal lädt Historie nur asynchron nach. Ein Zugriff auf `copy_rates_from` ab dem
        Bereichsanfang stößt den Download an. Bei weit zurückliegenden Bereichen warten wir bis
        `history_wait_s`, sonst nur kurz (Wochenenden/Feiertage haben legitim keine Kerzen).
        """
        mt5 = self._mt5
        deadline = time.monotonic() + (self._history_wait if old_range else 0.75)
        if old_range:
            logger.info("Historie %s %s ab %s fehlt, lade nach (bis zu %.0f s)", symbol, tf, date_from, self._history_wait)
        rates = None
        if old_range:
            self.history_loading = {"symbol": symbol, "since": time.time(), "max_s": self._history_wait}
        try:
            while True:
                try:
                    mt5.copy_rates_from(symbol, tf, date_from, 1)  # stößt den Download an
                except Exception:  # noqa: BLE001 - nur Anstoß, Fehler sind hier unkritisch
                    pass
                rates = mt5.copy_rates_range(symbol, tf, date_from, date_to)
                if rates is not None and len(rates) > 0:
                    return rates
                if time.monotonic() >= deadline:
                    return rates
                time.sleep(0.5 if old_range else 0.25)
        finally:
            if old_range:
                self.history_loading = None

    def _candles_range_sync(self, symbol: str, timeframe: Timeframe, start: int, end: int, limit: int) -> list[Candle]:
        mt5 = self._mt5
        self._ensure_symbol_sync(symbol)
        tf = self._tf(timeframe)
        offset = self._offset or 0
        date_from = datetime.fromtimestamp(start + offset, tz=timezone.utc)
        date_to = datetime.fromtimestamp(end + offset - 1, tz=timezone.utc)  # MT5: Ende ist inklusive

        rates = mt5.copy_rates_range(symbol, tf, date_from, date_to)
        if rates is None or len(rates) == 0:
            rates = self._await_history(symbol, tf, date_from, date_to, old_range=end < self._clock() - OLD_RANGE_S)
        if rates is None:
            code, msg = mt5.last_error()
            if code not in (1, 0):  # 1 = "Success": keine Daten, aber kein Fehler
                raise ProviderError(f"Kerzenabruf fehlgeschlagen für {symbol} {timeframe.value} ({code}: {msg})")
            return []
        candles = self._rates_to_candles(rates, timeframe, offset)
        return [c for c in candles if start <= c.time < end][:limit]

    def _rates_to_candles(self, rates: Any, timeframe: Timeframe, offset: int) -> list[Candle]:
        now_server = self._clock() + offset
        candles: list[Candle] = []
        for r in rates:
            t = int(r["time"])
            candles.append(
                Candle(
                    time=t - offset,
                    open=float(r["open"]),
                    high=float(r["high"]),
                    low=float(r["low"]),
                    close=float(r["close"]),
                    volume=float(r["tick_volume"]),
                    closed=now_server >= t + timeframe.seconds,
                )
            )
        return candles

    async def get_tick(self, symbol: str) -> Optional[Tick]:
        self._require_connected()
        return await self._run(self._tick_sync, symbol)

    def _tick_sync(self, symbol: str) -> Optional[Tick]:
        self._ensure_symbol_sync(symbol)
        raw = self._mt5.symbol_info_tick(symbol)
        if raw is None:
            return None
        offset = self._offset or 0
        msc = int(getattr(raw, "time_msc", 0) or 0) or int(raw.time) * 1000
        last = float(getattr(raw, "last", 0.0) or 0.0)
        return Tick(
            symbol=symbol,
            time_ms=msc - offset * 1000,
            bid=float(raw.bid),
            ask=float(raw.ask),
            last=last or None,
        )

    # ------------------------------------------------------------------ Live-Updates
    async def subscribe(self, symbol: str, timeframe: Timeframe, listener: MarketListener) -> Subscription:
        sub = _Sub(symbol=symbol, timeframe=timeframe, listener=listener)
        self._subs.append(sub)
        return sub

    async def unsubscribe(self, subscription: Subscription) -> None:
        subscription.cancelled = True
        if subscription in self._subs:
            self._subs.remove(subscription)  # type: ignore[arg-type]

    def _deliver(self, sub: _Sub, event: Any) -> None:
        if sub.cancelled:
            return
        try:
            sub.listener(event)
        except Exception:
            logger.exception("Market-Listener fehlgeschlagen")

    async def _poll_loop(self) -> None:
        while not self._closing:
            started = time.monotonic()
            if self._status.state == ConnectionState.CONNECTED and self._subs:
                try:
                    await self._poll_once()
                except asyncio.CancelledError:
                    raise
                except Exception:
                    logger.exception("Fehler im MT5-Polling")
            await asyncio.sleep(max(0.01, self._poll_interval - (time.monotonic() - started)))

    async def _poll_once(self) -> None:
        by_symbol: dict[str, list[_Sub]] = defaultdict(list)
        for sub in list(self._subs):
            by_symbol[sub.symbol].append(sub)

        for symbol, group in by_symbol.items():
            try:
                tick = await self._run(self._tick_sync, symbol)
            except SymbolNotFound as exc:
                for sub in group:
                    if not sub.error_sent:
                        sub.error_sent = True
                        self._deliver(sub, ErrorEvent(symbol=symbol, code=exc.code, message=str(exc)))
                continue
            except ProviderError:
                logger.debug("Tick-Abruf für %s fehlgeschlagen", symbol, exc_info=True)
                continue
            if tick is None or (tick.bid == 0 and tick.ask == 0):
                continue

            key = (tick.time_ms, tick.bid, tick.ask)
            for sub in group:
                if sub.cancelled or sub.last_tick_key == key:
                    continue
                sub.last_tick_key = key
                self._deliver(sub, TickEvent(symbol=symbol, data=tick))
                await self._poll_candle(sub)

    async def _poll_candle(self, sub: _Sub) -> None:
        try:
            bars: list[Candle] = await self._run(self._current_bars_sync, sub.symbol, sub.timeframe)
        except ProviderError:
            logger.debug("Kerzen-Poll für %s fehlgeschlagen", sub.symbol, exc_info=True)
            return
        if not bars:
            return
        current = bars[-1]
        previous = sub.last_bar
        if previous is not None and current.time > previous.time:
            # Die vorherige Kerze ist abgeschlossen: finalen Stand nachliefern.
            final = next((b for b in bars if b.time == previous.time), None)
            if final is not None:
                self._deliver(
                    sub,
                    CandleEvent(symbol=sub.symbol, timeframe=sub.timeframe, data=final.model_copy(update={"closed": True})),
                )
        if previous is None or current != previous:
            self._deliver(sub, CandleEvent(symbol=sub.symbol, timeframe=sub.timeframe, data=current))
        sub.last_bar = current

    def _current_bars_sync(self, symbol: str, timeframe: Timeframe) -> list[Candle]:
        rates = self._mt5.copy_rates_from_pos(symbol, self._tf(timeframe), 0, 2)
        if rates is None:
            code, msg = self._mt5.last_error()
            raise ProviderError(f"Aktuelle Kerze nicht abrufbar ({code}: {msg})")
        return self._rates_to_candles(rates, timeframe, self._offset or 0)


def _opt_float(obj: object, attr: str) -> Optional[float]:
    value = getattr(obj, attr, None)
    try:
        number = float(value)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return None
    return number if number == number and number > 0 else None
