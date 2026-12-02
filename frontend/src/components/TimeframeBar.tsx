"use client";

import { TIMEFRAMES, type Timeframe } from "@/lib/types";

export function TimeframeBar({ value, onChange }: { value: Timeframe; onChange: (tf: Timeframe) => void }) {
  return (
    <div className="flex items-center gap-0.5" role="group" aria-label="Timeframe">
      {TIMEFRAMES.map((tf) => (
        <button
          key={tf}
          type="button"
          onClick={() => onChange(tf)}
          aria-pressed={tf === value}
          className={`rounded px-2 py-1 text-xs font-medium transition-colors ${
            tf === value ? "bg-accent/20 text-accent" : "text-text hover:bg-hover"
          }`}
        >
          {tf}
        </button>
      ))}
    </div>
  );
}
