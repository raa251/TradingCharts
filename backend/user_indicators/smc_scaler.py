"""SMC Scaler - Setup Alerts (Port des Pine-Indikators v13 Lite).

HTF-FVG + 1m-IFVG. Die Logik folgt dem Pine-Script Schritt für Schritt:

  1. Auf dem HTF (Standard M15) entsteht ein FVG, sobald die dritte HTF-Kerze schließt.
       Long  (bullisch): Mitte bullisch und High(älteste) <= Low(neueste)
       Short (bärisch):  Mitte bärisch  und High(neueste) <  Low(älteste)
  2. Berührt der Kurs die Zone (nur die neueste, oder ältere innerhalb ihrer Reservezeit),
     startet ein Setup (nur auf M1). Ein 1m-Close über/unter der Zone macht sie ungültig.
  3. Im Setup wird rückwärts über die letzten `lookback_fvg` Kerzen ein gegenläufiger 1m-FVG gesucht
     (Long -> bärischer FVG, Short -> bullischer FVG), der noch nicht abgeholt wurde.
  4. Danach: "IFVG found" -> "IFVG touched" (erste Berührung) -> "IFVG inversed" (Close über/unter dem FVG).

Chart-Timeframe:
  M1          HTF-FVG + IFVG (Setups und Alarme)
  M5 / M15    nur HTF-FVG-Zonen (die enthaltenen 1m-Kerzen werden für Touch/Ungültigkeit genutzt)
  darüber     keine Anzeige

Alarme:
  Das Backend löst Alarme aus den Markern dieses Indikators aus (Alarmtyp "indicator").
    - Marker "buy"  = LONG-Ereignis, Marker "sell" = SHORT-Ereignis, jeweils innerhalb der Session
    - Marker "info" = Ereignis außerhalb der Session: wird im Chart gezeigt, löst aber keinen Alarm aus
      (beim Alarm die Signale auf Buy/Sell beschränken, das ist der Standard)
  Der Text nennt das Ereignis: "LONG IFVG found" / "touched" / "inversed" (optional "refreshed").
  Einen Alarm für diesen Indikator auf M1 anlegen.

Hinweis: Der Indikator rechnet über alle übergebenen Kerzen (höchstens `max_bars`). Zonen, die vor
dem Fenster entstanden sind, sind unbekannt; die letzte HTF-Zone vor dem Fenster wird auf der ersten
Fenster-Kerze angelegt. Chart und Alarm-Engine laden unterschiedlich viele Kerzen, daher können
sich die Ergebnisse nur ganz am linken Rand des Fensters unterscheiden.
"""

from __future__ import annotations

import bisect
import logging
from dataclasses import dataclass
from datetime import datetime, timezone, tzinfo
from typing import Any, Optional

from app.indicators.base import (
    Indicator,
    IndicatorContext,
    IndicatorMeta,
    IndicatorParam,
    IndicatorResult,
    Marker,
    Zone,
)
from app.indicators.mtf import align_htf
from app.models import Candle, Timeframe

logger = logging.getLogger(__name__)

LONG = 1
SHORT = -1
MAX_STORED_ZONES = 100
IFVG_COLOR = "#2962ff"
_PAUSE_KEY = {"found": "found", "refreshed": "refresh", "touched": "touch", "inversed": "inversed"}


@dataclass
class _HtfZone:
    top: float
    bottom: float
    direction: int
    created: int  # Öffnungszeit der ältesten HTF-Kerze (linker Rand der Zone)
    reserve_until: Optional[int] = None
    end: Optional[int] = None
    available: bool = True
    claimed: bool = False
    invalid: bool = False


@dataclass
class _Ifvg:
    top: float
    bottom: float
    start_idx: int  # Index der linken FVG-Kerze
    found_idx: int  # Index der rechten (bestätigenden) FVG-Kerze


@dataclass
class _IfvgBox:
    left: int
    top: float
    bottom: float
    right: Optional[int]  # None = läuft bis zur aktuellen Kerze


def _load_timezone(name: str) -> tzinfo:
    try:
        from zoneinfo import ZoneInfo

        return ZoneInfo(name)
    except Exception:
        logger.warning("Zeitzone '%s' nicht verfügbar (unter Windows: pip install tzdata) – verwende UTC", name)
        return timezone.utc


def _session_ok(ts: int, start: int, end: int, tz: tzinfo) -> bool:
    hour = datetime.fromtimestamp(ts, tz).hour
    return (start <= hour < end) if start <= end else (hour >= start or hour < end)


def _search_fvg(
    candles: list[Candle], cur: int, is_long: bool, lookback: int, held_start: Optional[int]
) -> Optional[tuple[float, float, int, int]]:
    """Jüngster noch nicht abgeholter 1m-FVG in den letzten `lookback` Kerzen (rechte Kerze = `cur - off`).

    Rückgabe: (top, bottom, start_idx, confirm_idx) oder None.
    Long -> bärischer FVG (Low(links) > High(rechts)), Short -> bullischer FVG (High(links) < Low(rechts)).
    Abgeholt = eine spätere Kerze ist bereits in die Lücke gelaufen (schließt auch invertierte FVGs aus).
    """
    max_h = -1e10  # höchstes High aller Kerzen NACH der rechten FVG-Kerze
    min_l = 1e10  # tiefstes Low aller Kerzen NACH der rechten FVG-Kerze
    for off in range(lookback):
        idx = cur - off
        if idx < 0:
            break
        if idx >= 2:
            left, right = candles[idx - 2], candles[idx]
            candidate = False
            top = bottom = 0.0
            if is_long:
                if left.low > right.high:
                    top, bottom, candidate = left.low, right.high, True
            elif left.high < right.low:
                top, bottom, candidate = right.low, left.high, True
            not_mitigated = max_h < bottom if is_long else min_l > top
            if candidate and not_mitigated and (held_start is None or idx >= held_start):
                return top, bottom, idx - 2, idx
        max_h = max(max_h, candles[idx].high)
        min_l = min(min_l, candles[idx].low)
    return None


class SmcScalerIndicator(Indicator):
    meta = IndicatorMeta(
        id="smc_scaler",
        name="SMC Scaler (HTF-FVG + 1m-IFVG)",
        description="HTF-FVG-Touch, 1m-IFVG found/touched/inversed; Alarme über die Buy/Sell-Marker",
        overlay=True,
        params=[
            IndicatorParam(name="htf", type="timeframe", default="M15", label="HTF für Liquidity-Suche"),
            IndicatorParam(name="lookback_fvg", type="int", default=10, min=1, max=97, label="Kerzen Rückblick für IFVG"),
            IndicatorParam(name="max_candles_inverse", type="int", default=0, min=0, max=10000, label="Max. Kerzen bis zur Inversion (0 = aus)"),
            IndicatorParam(name="max_outside_candles", type="int", default=10, min=0, max=1000, label="Max. Kerzen außerhalb der HTF-Zone bei IFVG-Suche (0 = aus)"),
            IndicatorParam(name="old_htf_minutes", type="int", default=0, min=0, max=100000, label="Ältere HTF-FVGs behalten (Minuten, 0 = nur neuester)"),
            IndicatorParam(name="max_bars", type="int", default=1000, min=20, max=20000, label="Nur die letzten X Kerzen berechnen"),
            IndicatorParam(name="session_start", type="int", default=6, min=0, max=23, label="Session-Start (Stunde)"),
            IndicatorParam(name="session_end", type="int", default=20, min=0, max=23, label="Session-Ende (Stunde)"),
            IndicatorParam(name="session_tz", type="string", default="Europe/Vienna", label="Session-Zeitzone"),
            IndicatorParam(name="alert_found", type="bool", default=True, label="Ereignis: IFVG found"),
            IndicatorParam(name="alert_refresh", type="bool", default=False, label="Ereignis: IFVG refreshed"),
            IndicatorParam(name="alert_touch", type="bool", default=True, label="Ereignis: IFVG touched"),
            IndicatorParam(name="alert_inversed", type="bool", default=True, label="Ereignis: IFVG inversed"),
            IndicatorParam(name="pause_found", type="bool", default=False, label="Backtest pausieren: IFVG found"),
            IndicatorParam(name="pause_refresh", type="bool", default=False, label="Backtest pausieren: IFVG refreshed"),
            IndicatorParam(name="pause_touch", type="bool", default=False, label="Backtest pausieren: IFVG touched"),
            IndicatorParam(name="pause_inversed", type="bool", default=True, label="Backtest pausieren: IFVG inversed"),
            IndicatorParam(name="color_fvg_bull", type="color", default="#26a69a", label="Farbe HTF-FVG Long"),
            IndicatorParam(name="color_fvg_bear", type="color", default="#ef5350", label="Farbe HTF-FVG Short"),
            IndicatorParam(name="color_ifvg", type="color", default=IFVG_COLOR, label="Farbe IFVG-Box"),
            IndicatorParam(name="show_zones", type="bool", default=True, label="HTF-FVG / IFVG-Zonen zeichnen"),
            IndicatorParam(name="show_fvg_labels", type="bool", default=False, label="Beschriftung der Zonen"),
        ],
    )

    def extra_timeframes(self, base: Timeframe, params: dict[str, Any]) -> list[Timeframe]:
        htf = Timeframe(params["htf"])
        if htf.seconds < base.seconds:
            return []
        extra: list[Timeframe] = []
        if htf != base:
            extra.append(htf)
        if base != Timeframe.M1:
            extra.append(Timeframe.M1)  # exakte Touches/Ungültigkeit innerhalb der Chart-Kerze
        return extra

    # ------------------------------------------------------------------------------------
    def compute(self, ctx: IndicatorContext) -> IndicatorResult:
        p = ctx.params
        result = IndicatorResult(indicator_id=self.meta.id, params=ctx.params)
        base_tf = ctx.timeframe
        htf_tf = Timeframe(p["htf"])
        if htf_tf.seconds < base_tf.seconds:  # Chart-TF größer als HTF: keine Logik
            return result

        candles = ctx.candles[-p["max_bars"] :]
        if not candles:
            return result
        allow_ifvg = base_tf == Timeframe.M1
        base_sec = base_tf.seconds

        htf = ctx.candles_for(htf_tf)
        aligned = align_htf(candles, base_tf, htf, htf_tf)
        htf_index = {c.time: k for k, c in enumerate(htf)}

        ltf: list[Candle] = []
        ltf_times: list[int] = []
        if not allow_ifvg:
            ltf = ctx.candles_for(Timeframe.M1)
            ltf_times = [c.time for c in ltf]

        def sub_candles(c: Candle) -> tuple[list[Candle], int]:
            """Abgeschlossene 1m-Kerzen innerhalb der Chart-Kerze und ihre Dauer."""
            if allow_ifvg:
                return [c], base_sec
            lo = bisect.bisect_left(ltf_times, c.time)
            hi = bisect.bisect_left(ltf_times, c.time + base_sec)
            return [x for x in ltf[lo:hi] if x.closed], Timeframe.M1.seconds

        tz = _load_timezone(p["session_tz"])
        lookback = p["lookback_fvg"]
        old_sec = p["old_htf_minutes"] * 60

        markers: list[Marker] = []
        zones: list[_HtfZone] = []
        boxes: list[_IfvgBox] = []

        last_event_t: Optional[int] = None
        create_idx: Optional[int] = None
        # aktives Setup
        tracking = False
        active_idx = -1
        touch_bar = -1
        active_long = True
        fvg: Optional[_Ifvg] = None
        fvg_seen = -1
        touch_alerted = False
        outside_count = 0
        current_box: Optional[_IfvgBox] = None

        def reset_setup() -> None:
            nonlocal tracking, active_idx, touch_bar, fvg, fvg_seen, outside_count, touch_alerted, current_box
            tracking = False
            active_idx = -1
            touch_bar = -1
            fvg = None
            fvg_seen = -1
            outside_count = 0
            touch_alerted = False
            current_box = None

        for i, c in enumerate(candles):
            if not c.closed:  # Zustandsänderungen nur auf abgeschlossenen Kerzen (wie barstate.isconfirmed)
                continue
            subs, sub_sec = sub_candles(c)

            def emit(enabled: bool, label: str, price: float) -> None:
                in_session = _session_ok(c.time, p["session_start"], p["session_end"], tz)
                # Pause nur innerhalb der eingestellten Uhrzeit (wie die Alarme)
                pause = bool(p.get(f"pause_{_PAUSE_KEY[label]}", False)) and in_session
                if not enabled and not pause:
                    return
                direction = "LONG" if active_long else "SHORT"
                # Ist nur die Backtest-Pause aktiv (Alarm aus), bleibt der Marker ein reiner Hinweis ohne Alarm.
                kind = ("buy" if active_long else "sell") if in_session and enabled else "info"
                markers.append(Marker(time=c.time, kind=kind, text=f"{direction} IFVG {label}", price=price, pause=pause, silent=not in_session))

            # -- neuer HTF-FVG (sobald die dritte HTF-Kerze geschlossen ist) -------------------
            htf_c = aligned[i]
            if htf_c is not None and (last_event_t is None or htf_c.time != last_event_t):
                last_event_t = htf_c.time
                j = htf_index[htf_c.time]
                if j >= 2:
                    newest, mid, oldest = htf[j], htf[j - 1], htf[j - 2]
                    new_long = mid.open < mid.close and oldest.high <= newest.low
                    new_short = mid.open > mid.close and newest.high < oldest.low
                    if new_long or new_short:
                        create_idx = i  # die Entstehungskerze darf ihre eigene Zone nicht touchen
                        for z in zones:  # ein neuer FVG setzt ein laufendes Setup NICHT zurück
                            if z.claimed or z.invalid:
                                continue
                            if old_sec > 0 and z.reserve_until is None:
                                z.reserve_until = c.time + old_sec
                                z.available = True
                            elif old_sec == 0:
                                z.available = False
                                if z.end is None:
                                    z.end = c.time
                        zones.append(
                            _HtfZone(
                                top=newest.low if new_long else oldest.low,
                                bottom=oldest.high if new_long else newest.high,
                                direction=LONG if new_long else SHORT,
                                created=oldest.time,
                            )
                        )
                        while len(zones) > MAX_STORED_ZONES:
                            delete_idx = 1 if active_idx == 0 else 0
                            zones.pop(delete_idx)
                            if active_idx > delete_idx:
                                active_idx -= 1

            # -- Reserve abgelaufen ------------------------------------------------------------
            for z in zones:
                if z.available and not z.claimed and not z.invalid and z.reserve_until is not None and c.time >= z.reserve_until:
                    z.available = False
                    if z.end is None:
                        z.end = z.reserve_until

            # -- HTF-FVG ungültig: 1m-Close durch die Zone -----------------------------------------
            active_break = False
            for k, z in enumerate(zones):
                if z.invalid or not (z.available or z.claimed or k == active_idx):
                    continue
                for s in subs:
                    broke = s.close <= z.bottom if z.direction == LONG else s.close >= z.top
                    if broke:
                        z.invalid = True
                        z.available = False
                        if z.end is None:
                            z.end = s.time + sub_sec
                        if k == active_idx:
                            active_break = True
                        break
            if active_break:
                reset_setup()

            # -- HTF-Touch: Zone wird abgeholt, das neueste Touch-Ereignis startet ein Setup ----------
            first_touched = -1
            count = len(zones)
            for k in range(count - 1, -1, -1):
                z = zones[k]
                is_latest = k == count - 1
                reserve_active = old_sec > 0 and z.reserve_until is not None and c.time < z.reserve_until
                on_create_bar = is_latest and i == create_idx
                if z.claimed or z.invalid or not z.available or not (is_latest or reserve_active) or on_create_bar:
                    continue
                touch_time = None
                for s in subs:
                    if s.low <= z.top and s.high >= z.bottom:
                        touch_time = s.time + sub_sec
                        break
                if touch_time is None:
                    continue
                z.claimed = True
                z.available = False
                if z.end is None:
                    z.end = touch_time
                if allow_ifvg and not tracking and first_touched == -1:
                    first_touched = k
            if allow_ifvg and first_touched >= 0 and not tracking:
                tracking = True
                active_idx = first_touched
                touch_bar = i
                active_long = zones[first_touched].direction == LONG
                fvg = None
                fvg_seen = -1
                outside_count = 0
                touch_alerted = False

            pending_end = False
            draw_ifvg = False
            edge = c.low if active_long else c.high  # Position der Signal-Marker

            # -- Schritt 2: IFVG suchen (rückwärts, die rechte Kerze darf vor dem Touch liegen) -----
            if allow_ifvg and tracking and fvg is None:
                found = _search_fvg(candles, i, active_long, lookback, None)
                if found is not None:
                    fvg = _Ifvg(top=found[0], bottom=found[1], start_idx=found[2], found_idx=found[3])
                    fvg_seen = i
                    touch_alerted = False
                    draw_ifvg = True
                    emit(p["alert_found"], "found", edge)
                elif i > touch_bar:
                    # Kein sofortiger Abbruch beim Verlassen der Zone: gezählt werden aufeinanderfolgende
                    # Kerzen komplett außerhalb; berührt eine Kerze die Zone wieder, startet der Zähler neu.
                    zone = zones[active_idx]
                    outside = c.low > zone.top if active_long else c.high < zone.bottom
                    outside_count = outside_count + 1 if outside else 0
                    if p["max_outside_candles"] > 0 and outside_count > p["max_outside_candles"]:
                        pending_end = True

            # -- Schritt 3: IFVG verwalten (refresh / touched / inversed) ---------------------------
            if allow_ifvg and tracking and fvg is not None:
                already_inverted = c.close > fvg.top if active_long else c.close < fvg.bottom

                if not already_inverted and i > fvg_seen:
                    newer = _search_fvg(candles, i, active_long, lookback, fvg.found_idx)
                    if newer is not None and newer[3] > fvg.found_idx and newer[2] > fvg.start_idx:
                        fvg = _Ifvg(top=newer[0], bottom=newer[1], start_idx=newer[2], found_idx=newer[3])
                        fvg_seen = i
                        touch_alerted = False
                        draw_ifvg = True
                        emit(p["alert_refresh"], "refreshed", edge)

                # Berührung nur bei echter Überlappung von Kerze und IFVG-Zone
                if not touch_alerted and i > fvg_seen and c.low <= fvg.top and c.high >= fvg.bottom:
                    touch_alerted = True
                    emit(p["alert_touch"], "touched", fvg.top if active_long else fvg.bottom)

                if p["max_candles_inverse"] != 0 and i - fvg.start_idx > p["max_candles_inverse"]:
                    pending_end = True
                elif i > fvg_seen and already_inverted:
                    emit(p["alert_inversed"], "inversed", edge)
                    pending_end = True

            # -- IFVG-Box zeichnen / fortschreiben ---------------------------------------------------
            if allow_ifvg and tracking and fvg is not None and draw_ifvg:
                if current_box is not None:
                    current_box.right = c.time
                current_box = _IfvgBox(left=max(fvg.start_idx - 1, 0), top=fvg.top, bottom=fvg.bottom, right=c.time)
                boxes.append(current_box)
            if allow_ifvg and tracking and current_box is not None and not pending_end:
                current_box.right = c.time

            if pending_end:
                reset_setup()

        # Box eines noch laufenden Setups reicht bis zur aktuellen Kerze
        if current_box is not None:
            current_box.right = None

        result.markers = markers
        if p["show_zones"]:
            label = f"HTF FVG ({htf_tf.value})" if p["show_fvg_labels"] else ""
            result.zones = [
                Zone(
                    kind="fvg_bull" if z.direction == LONG else "fvg_bear",
                    time_from=z.created,
                    time_to=z.end,
                    price_top=z.top,
                    price_bottom=z.bottom,
                    label=label,
                    color=p["color_fvg_bull"] if z.direction == LONG else p["color_fvg_bear"],
                )
                for z in zones
            ]
            if allow_ifvg:
                ifvg_label = f"IFVG ({base_tf.value})" if p["show_fvg_labels"] else ""
                result.zones += [
                    Zone(
                        kind="ifvg",
                        time_from=candles[b.left].time,
                        time_to=b.right,
                        price_top=b.top,
                        price_bottom=b.bottom,
                        label=ifvg_label,
                        color=p["color_ifvg"],
                    )
                    for b in boxes
                ]
        return result
