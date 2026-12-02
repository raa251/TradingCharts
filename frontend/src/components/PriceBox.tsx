"use client";

import { useRef } from "react";
import { formatPrice } from "@/lib/format";
import type { Tick } from "@/lib/types";

/** Aktueller Bid/Ask; Bid färbt sich nach der letzten Kursrichtung. */
export function PriceBox({ tick, digits }: { tick: Tick | null; digits: number }) {
  const prevBid = useRef<number | null>(null);
  const direction = useRef<"up" | "down" | "flat">("flat");
  if (tick) {
    if (prevBid.current !== null && tick.bid !== prevBid.current) {
      direction.current = tick.bid > prevBid.current ? "up" : "down";
    }
    prevBid.current = tick.bid;
  } else {
    prevBid.current = null;
    direction.current = "flat";
  }
  const color = direction.current === "up" ? "text-up" : direction.current === "down" ? "text-down" : "text-text";
  const spread = tick ? Math.round((tick.ask - tick.bid) * 10 ** digits) : null;

  return (
    <div className="flex items-center gap-4 font-mono text-sm tabular-nums" data-testid="price-box">
      <div className="flex flex-col leading-tight">
        <span className="text-[10px] uppercase text-muted">Bid</span>
        <span className={color} data-testid="bid">
          {formatPrice(tick?.bid, digits)}
        </span>
      </div>
      <div className="flex flex-col leading-tight">
        <span className="text-[10px] uppercase text-muted">Ask</span>
        <span className="text-text" data-testid="ask">
          {formatPrice(tick?.ask, digits)}
        </span>
      </div>
      <div className="flex flex-col leading-tight">
        <span className="text-[10px] uppercase text-muted">Spread</span>
        <span className="text-muted">{spread ?? "–"}</span>
      </div>
    </div>
  );
}
