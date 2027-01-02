"""Backtest ("Replay"): einen Zeitpunkt in der Vergangenheit wählen und von dort vorwärts testen.

Vorbilder: TradingView "Bar Replay" und der MT5-Strategietester ("1-Minuten-OHLC"). Entscheidungen:

- **Auflösung = M1.** Der Replay läuft in M1-Schritten. Kerzen jedes Timeframes werden daraus aufgebaut, die
  laufende Kerze wächst also wie live ("intrabar"), ohne dass Zukunft sichtbar wird. Echte Ticks sind
  bewusst nicht die Grundlage: Die Tickhistorie eines Terminals ist lückenhaft, riesig und wird nur auf
  Anfrage nachgeladen; M1-Daten reichen deutlich weiter zurück und sind verlässlich.
- **Kein Zukunftsleck.** Das Backend lädt zwar M1-Kerzen vorab (Wochenblöcke), liefert aber nur bis zum
  Cursor aus. Für Timeframes vor dem Startpunkt kommt die echte Historie vom Provider (nur *vor* der Startkerze).
- **Datenverfügbarkeit wird vorab geprüft.** Fehlen Daten (zu weit zurück, Feiertag, Symbol ohne Historie),
  gibt es eine klare Fehlermeldung (HTTP 422, `no_data`), nie einen Absturz. Fällt der Startzeitpunkt in
  eine Marktlücke (Wochenende), wird auf die nächste vorhandene Kerze verschoben. Läuft der Replay in eine
  Lücke oder in die Gegenwart, endet er mit `ended=true` statt mit einem Fehler.
- **Begrenzte Ressourcen.** Wenige Sitzungen je Benutzer, Leerlauf-Ablauf, Obergrenze für geladene Kerzen.

Alle Zeiten sind UTC-Unix-Sekunden (Öffnungszeit der Kerze), wie überall im Backend.
"""

from __future__ import annotations

import asyncio
import bisect
import logging
import random
import time
import uuid
from datetime import datetime, timezone
from typing import Callable, Optional

from pydantic import BaseModel

from app.errors import (
    InvalidOrder,
    InvalidReplayStart,
    NoReplayData,
    ProviderError,
    ReplayNotFound,
)
from app.models import Candle, Timeframe
from app.providers.base import MarketDataProvider
from app.services.trading import ContractSpec, Position, Trade, Trader, spec_from

logger = logging.getLogger(__name__)

M1 = Timeframe.M1
MIN_START = 946_684_800  # 2000-01-01
MIN_AGE_S = 2 * 3600  # der Start muss mindestens so weit zurückliegen, damit es etwas zu replayen gibt
WARMUP_S = 86_400 + 3_600  # ein Tag M1 davor: vollständige Anfangskerzen bis D1
CHUNK_S = 7 * 86_400  # M1 wird wochenweise nachgeladen
SNAP_MAX_S = 5 * 86_400  # so weit darf der Start auf die nächste vorhandene Kerze rutschen (Wochenende/Feiertag)
MAX_GAP_WINDOWS = 3  # beim Nachladen so viele leere Wochen überspringen, bevor der Replay endet
MAX_M1_BARS = 200_000  # Obergrenze je Sitzung (~140 Tage Forex)
MAX_STEP_BARS = 1_500  # M1-Kerzen pro Schritt (reicht für eine D1-Kerze)
HIST_MAX = 20_000
LOAD_TIMEOUT_S = 25.0
MAX_PER_USER = 3
MAX_TOTAL = 30
IDLE_TTL_S = 6 * 3600
RANDOM_ATTEMPTS = 8
RANDOM_DEFAULT_SPAN_S = 2 * 365 * 86_400
RANDOM_MIN_AGE_S = 3 * 86_400


def bucket_start(t: int, tf: Timeframe, offset: int) -> int:
    """Öffnungszeit der Kerze von `tf`, die `t` enthält. H4/D1 richten sich nach der Broker-Serverzeit."""
    sec = tf.seconds
    return (t + offset) // sec * sec - offset


def fmt_utc(ts: int) -> str:
    return datetime.fromtimestamp(ts, timezone.utc).strftime("%Y-%m-%d %H:%M UTC")


class ReplayState(BaseModel):
    id: str
    symbol: str
    requested_start: int
    start_time: int
    cursor_time: int  # Öffnungszeit der letzten sichtbaren M1-Kerze
    now_time: int  # aktueller Replay-Zeitpunkt (= cursor_time + 60)
    ended: bool
    end_reason: Optional[str] = None
    notice: Optional[str] = None
    server_utc_offset_seconds: int
    created_at: int
    price: float = 0.0  # aktueller Replay-Preis (Schluss der letzten sichtbaren M1-Kerze)
    positions: list[Position] = []
    trades_count: int = 0
    initial_balance: float = 10_000.0
    currency: str = "USD"
    run_id: Optional[int] = None  # gespeicherter Backtest, der hier fortgesetzt/aktualisiert wird
    pip_size: float = 0.0001
    digits: int = 5
    value_per_unit_lot: float = 100_000.0  # Geldwert einer Preisänderung von 1,0 bei 1 Lot


class PauseEvent(BaseModel):
    indicator_id: str
    time: int  # Öffnungszeit der Kerze, auf der der Stopppunkt entstand
    text: str = ""


class StepResult(BaseModel):
    state: ReplayState
    advanced: int
    candles: list[Candle]
    closed: list[Trade] = []  # in diesem Schritt durch Stopp/Ziel geschlossene Trades
    pauses: list["PauseEvent"] = []  # Indikator-Stopppunkte, die in diesem Schritt ausgelöst wurden


class ReplaySession:
    """Ein laufender Backtest: geladene M1-Kerzen, Cursor und daraus abgeleitete Kerzen je Timeframe."""

    def __init__(
        self,
        sid: str,
        user_id: int,
        symbol: str,
        provider: MarketDataProvider,
        offset: int,
        requested_start: int,
        m1: list[Candle],
        pos: int,
        clock: Callable[[], float],
        notice: Optional[str] = None,
        spec: Optional[ContractSpec] = None,
    ) -> None:
        self.id = sid
        self.user_id = user_id
        self.symbol = symbol
        self.provider = provider
        self.offset = offset
        self.requested_start = requested_start
        self.m1 = m1
        self.pos = pos  # Anzahl sichtbarer M1-Kerzen
        self.min_pos = pos  # nicht vor den Startpunkt zurückspringen
        self.start_time = m1[pos - 1].time
        self.notice = notice
        self.clock = clock
        self.created_at = int(clock())
        self.last_used = clock()
        self.exhausted = False
        self.end_reason: Optional[str] = None
        self.run_id: Optional[int] = None
        self.base_seconds = 0  # bereits gespeicherte Zeit eines fortgesetzten Backtests
        self.active_seconds = 0.0  # Zeit seit dem Start/Fortsetzen (Heartbeat des Frontends)
        self.lock = asyncio.Lock()
        self.trader = Trader(spec or ContractSpec())
        self._closed: list[Trade] = []
        self._agg: dict[Timeframe, list[Candle]] = {}
        self._hist: dict[Timeframe, list[Candle]] = {}
        self._hist_done: dict[Timeframe, bool] = {}

    # -- Zustand ----------------------------------------------------------------------
    @property
    def cursor_time(self) -> int:
        return self.m1[self.pos - 1].time

    @property
    def price(self) -> float:
        return self.m1[self.pos - 1].close

    @property
    def now_time(self) -> int:
        return self.cursor_time + M1.seconds

    @property
    def ended(self) -> bool:
        return self.exhausted and self.pos >= len(self.m1)

    def state(self) -> ReplayState:
        return ReplayState(
            id=self.id,
            symbol=self.symbol,
            requested_start=self.requested_start,
            start_time=self.start_time,
            cursor_time=self.cursor_time,
            now_time=self.now_time,
            ended=self.ended,
            end_reason=self.end_reason if self.ended else None,
            notice=self.notice,
            server_utc_offset_seconds=self.offset,
            created_at=self.created_at,
            price=self.price,
            positions=self.trader.mark(self.price),
            trades_count=len(self.trader.trades),
            initial_balance=self.trader.initial_balance,
            currency=self.trader.spec.currency,
            run_id=self.run_id,
            pip_size=self.trader.spec.pip_size,
            digits=self.trader.spec.digits,
            value_per_unit_lot=self.trader.spec.value_per_unit_lot,
        )

    # -- Kerzen je Timeframe (aus M1 aufgebaut, nur bis zum Cursor) --------------------------
    def _agg_from(self, tf: Timeframe) -> int:
        """Ab dieser Kerze wird aus M1 aufgebaut; alles davor ist echte Historie vom Provider."""
        return bucket_start(self.start_time, tf, self.offset)

    def _fold(self, lst: list[Candle], tf: Timeframe, bar: Candle) -> None:
        b = bucket_start(bar.time, tf, self.offset)
        if lst and lst[-1].time == b:
            c = lst[-1]
            lst[-1] = Candle(
                time=b,
                open=c.open,
                high=max(c.high, bar.high),
                low=min(c.low, bar.low),
                close=bar.close,
                volume=c.volume + bar.volume,
                closed=False,
            )
        else:
            if lst:
                lst[-1] = lst[-1].model_copy(update={"closed": True})
            lst.append(
                Candle(time=b, open=bar.open, high=bar.high, low=bar.low, close=bar.close, volume=bar.volume, closed=False)
            )

    def _seal(self, lst: list[Candle], tf: Timeframe) -> None:
        """Die letzte Kerze ist erst abgeschlossen, wenn der Replay-Zeitpunkt ihr Ende erreicht hat."""
        if lst:
            last = lst[-1]
            closed = self.now_time >= last.time + tf.seconds
            if last.closed != closed:
                lst[-1] = last.model_copy(update={"closed": closed})

    def _agg_for(self, tf: Timeframe) -> list[Candle]:
        lst = self._agg.get(tf)
        if lst is None:
            lst = []
            origin = self._agg_from(tf)
            for bar in self.m1[: self.pos]:
                if bar.time >= origin:
                    self._fold(lst, tf, bar)
            self._seal(lst, tf)
            self._agg[tf] = lst
        return lst

    async def _history(self, tf: Timeframe, need: int, before: int) -> list[Candle]:
        """Echte Kerzen von `tf` vor der Startkerze (Kontext links vom Startpunkt), gecacht."""
        origin = self._agg_from(tf)
        cache = self._hist.get(tf)

        def usable(items: list[Candle]) -> list[Candle]:
            return [c for c in items if c.time < before]

        if cache is None or (len(usable(cache)) < need and not self._hist_done.get(tf)):
            want = min(HIST_MAX, max(need + 200, 1500, 2 * len(cache or [])))
            got = await asyncio.wait_for(self.provider.get_candles(self.symbol, tf, want, origin), LOAD_TIMEOUT_S)
            cache = [c.model_copy(update={"closed": True}) for c in got if c.time < origin]
            self._hist[tf] = cache
            self._hist_done[tf] = len(got) < want
        return usable(cache)[-need:] if need > 0 else []

    async def get_candles(
        self, symbol: str, timeframe: Timeframe, count: int, before: Optional[int] = None
    ) -> list[Candle]:
        """Kerzenquelle für Chart und Indikatoren (gleiche Signatur wie MarketService.get_candles)."""
        if symbol != self.symbol:
            raise ProviderError(f"Der Backtest läuft für {self.symbol}, nicht für {symbol}")
        agg = self._agg_for(timeframe)
        items = [c for c in agg if before is None or c.time < before]
        if len(items) >= count:
            return items[-count:]
        cut = self._agg_from(timeframe) if before is None else min(before, self._agg_from(timeframe))
        older = await self._history(timeframe, count - len(items), cut)
        return (older + items)[-count:]

    # -- Vorwärtsbewegung ---------------------------------------------------------------------
    async def _load_range(self, start: int, end: int) -> list[Candle]:
        try:
            bars = await asyncio.wait_for(
                self.provider.get_candles_range(self.symbol, M1, start, end), LOAD_TIMEOUT_S
            )
        except asyncio.TimeoutError:
            raise ProviderError("Zeitüberschreitung beim Laden der Kursdaten") from None
        return sorted({b.time: b for b in bars if b.closed}.values(), key=lambda b: b.time)

    async def _load_more(self) -> None:
        """Nächsten M1-Block nachladen. Leere Wochen (Feiertage) werden übersprungen; sonst endet der Replay."""
        if len(self.m1) >= MAX_M1_BARS:
            self.exhausted, self.end_reason = True, "Maximale Replay-Länge erreicht"
            return
        cap = int(self.clock()) // 60 * 60  # erste noch nicht abgeschlossene Minute (exklusiv)
        start = self.m1[-1].time + M1.seconds
        for _ in range(MAX_GAP_WINDOWS):
            if start >= cap:
                break
            end = min(start + CHUNK_S, cap)
            bars = await self._load_range(start, end)
            if bars:
                self.m1.extend(bars)
                return
            start = end
        self.exhausted = True
        self.end_reason = (
            "Gegenwart erreicht" if start >= cap else "Keine weiteren Kursdaten im Terminal verfügbar"
        )

    async def _ensure(self, upto: int) -> None:
        while len(self.m1) < upto and not self.exhausted:
            await self._load_more()

    def _reveal(self, count: int) -> None:
        for bar in self.m1[self.pos : self.pos + count]:
            for tf, lst in self._agg.items():
                self._fold(lst, tf, bar)
            self._closed.extend(self.trader.on_bar(bar))
        self.pos += count
        for tf, lst in self._agg.items():
            self._seal(lst, tf)

    # -- Handel (alle unter dem Sitzungs-Lock aufgerufen) --------------------------------------
    def open_position(self, side: str, lots: float, sl: Optional[float], tp: Optional[float]) -> Position:
        if self.ended:
            raise InvalidOrder("Der Replay ist beendet – keine neuen Positionen möglich")
        return self.trader.open(side, lots, self.price, self.now_time, sl, tp)  # type: ignore[arg-type]

    def close_position(self, pid: str) -> Trade:
        return self.trader.close(pid, self.price, self.now_time, "manual")

    async def rewind(self, steps: int, unit: str, timeframe: Timeframe, to: Optional[int] = None) -> StepResult:
        """Replay zurücksetzen: `steps` M1-Kerzen, (unit="candle") zum Beginn der aktuellen/vorigen Kerze von `timeframe`
        oder (unit="to") zu der Kerze von `timeframe`, die `to` enthält; sie ist danach die letzte sichtbare, fertige Kerze.

        Nicht möglich vor den Startpunkt und nicht vor den letzten Handelsvorgang (Einstieg/Ausstieg), weil sonst
        bereits ausgeführte Trades ungültig würden. Die Kerzen werden aus M1 neu aufgebaut (Client lädt sie neu).
        """
        async with self.lock:
            self.last_used = self.clock()
            self._closed = []
            if unit == "to":
                assert to is not None
                end = bucket_start(to, timeframe, self.offset) + timeframe.seconds
                target_pos = bisect.bisect_left([b.time for b in self.m1[: self.pos]], end)
                if target_pos >= self.pos:
                    raise InvalidOrder("Bitte eine Kerze vor dem aktuellen Replay-Zeitpunkt wählen")
                if target_pos < self.min_pos:
                    raise InvalidOrder(f"Diese Kerze liegt vor dem Startpunkt des Backtests ({fmt_utc(self.start_time)})")
            elif unit == "candle":
                target_now = bucket_start(self.now_time - 1, timeframe, self.offset)
                target_pos = bisect.bisect_left([b.time for b in self.m1[: self.pos]], target_now)
            else:
                target_pos = self.pos - min(steps, MAX_STEP_BARS)
            target_pos = max(target_pos, self.min_pos)
            if target_pos >= self.pos:
                raise InvalidOrder("Weiter zurück geht es nicht – das ist der Startpunkt des Backtests")
            new_now = self.m1[target_pos - 1].time + M1.seconds
            if new_now < self.trader.last_event_time():
                raise InvalidOrder("Zurückspringen vor den letzten Trade (Einstieg/Ausstieg) ist nicht möglich")
            advanced = target_pos - self.pos
            self.pos = target_pos
            self._agg = {}  # wird beim nächsten Abruf aus M1 neu aufgebaut
            return StepResult(state=self.state(), advanced=advanced, candles=[], closed=[])

    async def step(self, steps: int, unit: str, timeframe: Timeframe) -> StepResult:
        """Replay vorwärts bewegen: `steps` M1-Kerzen oder (unit="candle") bis zum Ende der nächsten Kerze von `timeframe`."""
        async with self.lock:
            self.last_used = self.clock()
            before_time = self.cursor_time
            self._closed = []
            await self._ensure(self.pos + 1)
            if self.pos >= len(self.m1):
                return StepResult(state=self.state(), advanced=0, candles=[])

            if unit == "candle":
                nxt = self.m1[self.pos]
                boundary = bucket_start(nxt.time, timeframe, self.offset) + timeframe.seconds
                count = 0
                while count < MAX_STEP_BARS:
                    await self._ensure(self.pos + count + 1)
                    if self.pos + count >= len(self.m1) or self.m1[self.pos + count].time >= boundary:
                        break
                    count += 1
                count = max(count, 1)
            else:
                count = min(steps, MAX_STEP_BARS)
                await self._ensure(self.pos + count)
                count = min(count, len(self.m1) - self.pos)

            self._agg_for(timeframe)  # Timeframe aufbauen, damit die Änderung mitgeführt wird
            self._reveal(count)
            changed_from = bucket_start(before_time, timeframe, self.offset)
            changed = [c for c in self._agg_for(timeframe) if c.time >= changed_from]
            return StepResult(state=self.state(), advanced=count, candles=changed, closed=self._closed)


class ReplayService:
    def __init__(
        self,
        provider_getter: Callable[[], MarketDataProvider],
        *,
        clock: Callable[[], float] = time.time,
        rng: Optional[random.Random] = None,
    ) -> None:
        self._provider = provider_getter
        self._clock = clock
        self._rng = rng or random.Random()
        self._sessions: dict[str, ReplaySession] = {}

    # -- Verwaltung -------------------------------------------------------------------------
    def _gc(self) -> None:
        now = self._clock()
        for sid in [s for s, x in self._sessions.items() if now - x.last_used > IDLE_TTL_S]:
            del self._sessions[sid]

    def list(self, user_id: int) -> list[ReplaySession]:
        self._gc()
        return sorted((s for s in self._sessions.values() if s.user_id == user_id), key=lambda s: s.created_at)

    def get(self, user_id: int, sid: str) -> ReplaySession:
        self._gc()
        session = self._sessions.get(sid)
        if session is None or session.user_id != user_id:
            raise ReplayNotFound("Backtest-Sitzung nicht gefunden (abgelaufen oder Backend neu gestartet)")
        session.last_used = self._clock()
        return session

    def peek(self, user_id: int, sid: str) -> Optional[ReplaySession]:
        """Sitzung ohne Aktivitätsvermerk (für den Zeit-Heartbeat; hält die Sitzung nicht am Leben)."""
        session = self._sessions.get(sid)
        return session if session is not None and session.user_id == user_id else None

    def delete(self, user_id: int, sid: str) -> None:
        self._sessions.pop(self.get(user_id, sid).id, None)

    def close_all(self) -> None:
        self._sessions.clear()

    # -- Erzeugen ---------------------------------------------------------------------------------
    def history_status(self) -> dict:
        """Fortschritt des Historien-Nachladens (für die Anzeige im Frontend)."""
        info = getattr(self._provider(), "history_loading", None)
        if not info:
            return {"loading": False}
        return {
            "loading": True,
            "symbol": info["symbol"],
            "elapsed_s": max(0.0, round(time.time() - info["since"], 1)),
            "max_s": info["max_s"],
        }

    async def create(
        self,
        user_id: int,
        symbol: str,
        *,
        start: Optional[int] = None,
        random_start: bool = False,
        range_from: Optional[int] = None,
        range_to: Optional[int] = None,
    ) -> ReplaySession:
        self._gc()
        symbol = symbol.strip()
        if not symbol:
            raise InvalidReplayStart("Kein Symbol angegeben")
        if (start is None) == (not random_start):
            raise InvalidReplayStart("Entweder einen Startzeitpunkt angeben oder den Zufallsmodus wählen")

        if random_start:
            session = await self._create_random(user_id, symbol, range_from, range_to)
        else:
            assert start is not None
            session = await self._create_at(user_id, symbol, start)

        self._register(user_id, session)
        logger.info("Backtest %s gestartet: %s ab %s", session.id, symbol, fmt_utc(session.start_time))
        return session

    async def resume(
        self,
        user_id: int,
        *,
        symbol: str,
        start_time: int,
        end_time: int,
        trades: list[Trade],
        initial_balance: float,
        run_id: int,
        base_seconds: int = 0,
    ) -> ReplaySession:
        """Gespeicherten Backtest dort fortsetzen, wo er gespeichert wurde (ohne offene Positionen)."""
        self._gc()
        # Wie beim ursprünglichen Start aufsetzen und still bis zum gespeicherten Endpunkt vorspulen,
        # damit die Kerzen zwischen Start und Endpunkt im Chart vorhanden sind (nicht nur Historie davor).
        session = await self._create_at(user_id, symbol, start_time)
        while session.m1[-1].time < end_time - M1.seconds and not session.exhausted:
            await session._load_more()
        times = [b.time for b in session.m1]
        idx = bisect.bisect_left(times, end_time)  # erste Kerze ab dem Endpunkt
        if idx >= len(times) or idx < session.pos or session.m1[idx - 1].time + M1.seconds != end_time:
            raise InvalidReplayStart(
                f"Der gespeicherte Endpunkt ({fmt_utc(end_time)}) ist in den Kursdaten nicht mehr vorhanden"
            )
        session.pos = idx
        session.min_pos = idx
        session.start_time = start_time
        session.trader.preload(trades, initial_balance)
        session.run_id = run_id
        session.base_seconds = base_seconds
        self._register(user_id, session)
        return session

    def _register(self, user_id: int, session: ReplaySession) -> None:
        mine = [s for s in self._sessions.values() if s.user_id == user_id]
        for old in sorted(mine, key=lambda s: s.last_used)[: max(0, len(mine) - MAX_PER_USER + 1)]:
            del self._sessions[old.id]  # älteste Sitzung weicht der neuen
        while len(self._sessions) >= MAX_TOTAL:
            del self._sessions[min(self._sessions.values(), key=lambda s: s.last_used).id]
        self._sessions[session.id] = session

    def _offset(self) -> int:
        return int(self._provider().status().server_utc_offset_seconds or 0)

    async def _create_at(self, user_id: int, symbol: str, start: int) -> ReplaySession:
        provider = self._provider()
        now = int(self._clock())
        if start < MIN_START:
            raise InvalidReplayStart("Der Startzeitpunkt liegt vor dem Jahr 2000")
        if start > now - MIN_AGE_S:
            raise InvalidReplayStart(
                f"Der Startzeitpunkt muss mindestens {MIN_AGE_S // 3600} Stunden in der Vergangenheit liegen, "
                "sonst gibt es nichts zu replayen"
            )
        cap = now // 60 * 60
        try:
            bars = await asyncio.wait_for(
                provider.get_candles_range(symbol, M1, start - WARMUP_S, min(start + CHUNK_S, cap)), LOAD_TIMEOUT_S
            )
        except asyncio.TimeoutError:
            raise ProviderError("Zeitüberschreitung beim Laden der Kursdaten") from None
        bars = sorted({b.time: b for b in bars if b.closed}.values(), key=lambda b: b.time)

        times = [b.time for b in bars]
        idx = bisect.bisect_left(times, start)
        if idx >= len(bars) or bars[idx].time - start > SNAP_MAX_S:
            raise NoReplayData(await self._no_data_message(provider, symbol, start))

        notice = None
        if bars[idx].time != start:
            notice = f"Zu diesem Zeitpunkt gibt es keine Kerze (Markt geschlossen?). Start verschoben auf {fmt_utc(bars[idx].time)}."
        return ReplaySession(
            spec=await self._spec_for(provider, symbol),
            sid=uuid.uuid4().hex[:12],
            user_id=user_id,
            symbol=symbol,
            provider=provider,
            offset=self._offset(),
            requested_start=start,
            m1=bars,
            pos=idx + 1,
            clock=self._clock,
            notice=notice,
        )

    async def _spec_for(self, provider: MarketDataProvider, symbol: str) -> ContractSpec:
        """Kontraktdaten (Tickwert, Pip-Größe, Lot-Schritte); bei Fehlern Näherungswerte statt Abbruch."""
        try:
            infos = await asyncio.wait_for(provider.list_symbols(), 10.0)
            return spec_from(next((i for i in infos if i.name == symbol), None))
        except Exception:  # noqa: BLE001 - Kontraktdaten sind nicht kritisch
            logger.warning("Kontraktdaten für %s nicht verfügbar, verwende Näherung", symbol)
            return ContractSpec()

    async def _first_daily(self, provider: MarketDataProvider, symbol: str) -> Optional[int]:
        """Älteste Tageskerze (günstig: wenige tausend Kerzen) als Anhaltspunkt für den Beginn der Historie."""
        try:
            bars = await asyncio.wait_for(
                provider.get_candles_range(symbol, Timeframe.D1, MIN_START, int(self._clock()), limit=1), LOAD_TIMEOUT_S
            )
        except Exception:
            return None
        return bars[0].time if bars else None

    async def _no_data_message(self, provider: MarketDataProvider, symbol: str, start: int) -> str:
        msg = f"Für {symbol} sind ab {fmt_utc(start)} keine M1-Kursdaten im Terminal vorhanden."
        first = await self._first_daily(provider, symbol)
        if first is not None and start >= first:
            msg += f" Tageskerzen gibt es ab {fmt_utc(first)[:10]}, die Minutenhistorie beginnt meist später."
        elif first is not None:
            msg += f" Die Historie beginnt erst am {fmt_utc(first)[:10]}."
        msg += (
            " Das Terminal hat die Historie vom Broker angefordert, aber nicht rechtzeitig erhalten. "
            "Prüfe in MetaTrader unter Extras → Optionen → Charts, ob „Max. Bars in der Historie“ und "
            "„Max. Bars im Chart“ auf „Unbegrenzt“ stehen (danach MT5 neu starten) und versuche es erneut, "
            "oder wähle einen späteren Zeitraum."
        )
        return msg

    async def _create_random(
        self, user_id: int, symbol: str, range_from: Optional[int], range_to: Optional[int]
    ) -> ReplaySession:
        provider = self._provider()
        now = int(self._clock())
        hi = min(range_to if range_to is not None else now - RANDOM_MIN_AGE_S, now - MIN_AGE_S)
        lo = max(range_from if range_from is not None else now - RANDOM_DEFAULT_SPAN_S, MIN_START)
        first = await self._first_daily(provider, symbol)
        if first is not None:
            if hi <= first:  # der Bereich liegt komplett vor dem Beginn der Historie: Datenproblem, kein Eingabefehler
                raise NoReplayData(await self._no_data_message(provider, symbol, lo))
            lo = max(lo, first + 7 * 86_400)
        if lo >= hi:
            raise InvalidReplayStart("Der gewählte Zeitraum für den Zufallsstart ist leer oder zu kurz")

        last_error: Optional[NoReplayData] = None
        for _ in range(RANDOM_ATTEMPTS):
            ts = self._rng.randint(lo, hi)
            day = ts - ts % 86_400
            if datetime.fromtimestamp(day, timezone.utc).weekday() >= 5:  # Wochenende überspringen
                continue
            pick = day + self._rng.randint(6 * 3600, 18 * 3600)  # üblicher Handelstag, UTC
            try:
                return await self._create_at(user_id, symbol, min(pick, hi))
            except NoReplayData as exc:
                last_error = exc
                lo = max(lo, pick + 86_400)  # Daten beginnen vermutlich später
                if lo >= hi:
                    break
        raise last_error or NoReplayData(
            f"Im gewählten Zeitraum wurde für {symbol} kein geeigneter Zeitpunkt mit Kursdaten gefunden."
        )
