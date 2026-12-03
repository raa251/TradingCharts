"""Hilfen für Multi-Timeframe-Indikatoren.

Wichtigste Regel: **kein Lookahead**. Eine Kerze eines höheren Timeframes (HTF) darf auf
einer Basiskerze erst verwendet werden, wenn sie zum Schlusszeitpunkt der Basiskerze
bereits abgeschlossen ist. Sonst "repainted" der Indikator: in der Historie sähe er besser
aus, als er live war, und Alarme würden anders auslösen als der Chart zeigt.
"""

from __future__ import annotations

from typing import Optional

from app.models import Candle, Timeframe


def align_htf(base: list[Candle], base_tf: Timeframe, htf: list[Candle], htf_tf: Timeframe) -> list[Optional[Candle]]:
    """Ordnet jeder Basiskerze die zuletzt abgeschlossene HTF-Kerze zu (None, falls noch keine).

    Abgeschlossen heißt: htf.time + htf_dauer <= base.time + base_dauer (Stand bei Schluss der Basiskerze).
    Beide Listen müssen aufsteigend sortiert sein. Laufzeit O(n + m).
    """
    result: list[Optional[Candle]] = []
    j = -1  # Index der letzten abgeschlossenen HTF-Kerze
    htf_sec, base_sec = htf_tf.seconds, base_tf.seconds
    for candle in base:
        known_at = candle.time + base_sec
        while j + 1 < len(htf) and htf[j + 1].time + htf_sec <= known_at:
            j += 1
        result.append(htf[j] if j >= 0 else None)
    return result


def htf_count_needed(base_count: int, base_tf: Timeframe, htf_tf: Timeframe, margin: int = 60, cap: int = 5000) -> int:
    """Wie viele HTF-Kerzen nötig sind, um `base_count` Basiskerzen abzudecken (plus Vorlauf)."""
    needed = -(-base_count * base_tf.seconds // htf_tf.seconds) + margin
    return max(margin, min(cap, needed))
