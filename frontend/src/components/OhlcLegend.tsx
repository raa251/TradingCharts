"use client";

import type { ReactNode } from "react";
import { tzLabel } from "@/lib/timezone";
import { formatPrice, formatDisplayDateTime } from "@/lib/format";
import type { OhlcBar, Timeframe } from "@/lib/types";

interface Props {
  symbol: string | null;
  timeframe: Timeframe;
  bar: OhlcBar | null;
  digits: number;
  /** Zusätzliche, anklickbare Zeilen unter der OHLC-Anzeige (z. B. die Indikator-Legende) */
  children?: ReactNode;
}

/** OHLC-Anzeige oben links im Chart: Hover-Kerze oder – ohne Hover – die aktuelle Kerze. */
export function OhlcLegend({ symbol, timeframe, bar, digits, children }: Props) {
  const change = bar ? bar.close - bar.open : 0;
  const pct = bar && bar.open !== 0 ? (change / bar.open) * 100 : 0;
  const color = change >= 0 ? "text-up" : "text-down";
  const value = (v: number | undefined) => formatPrice(v, digits);

  return (
    <div className="pointer-events-none absolute left-3 top-2 z-10 select-none text-xs" data-testid="ohlc-legend">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 font-mono tabular-nums">
        <span className="font-sans text-sm font-semibold text-text">
          {symbol ?? "–"} · {timeframe}
        </span>
        {bar && (
          <>
            <span className="text-muted">
              O <span className={color}>{value(bar.open)}</span>
            </span>
            <span className="text-muted">
              H <span className={color}>{value(bar.high)}</span>
            </span>
            <span className="text-muted">
              L <span className={color}>{value(bar.low)}</span>
            </span>
            <span className="text-muted">
              C <span className={color}>{value(bar.close)}</span>
            </span>
            <span className={color}>
              {change >= 0 ? "+" : ""}
              {value(change)} ({pct >= 0 ? "+" : ""}
              {pct.toFixed(2)}%)
            </span>
          </>
        )}
      </div>
      <div className="mt-0.5 text-[11px] text-muted">{bar ? formatDisplayDateTime(bar.time) : `Zeiten in ${tzLabel()}`}</div>
      {children}
    </div>
  );
}
