"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { formatDuration } from "@/lib/format";
import { formatDate } from "@/lib/timezone";
import type { UsageSummary } from "@/lib/types";

/** Zeitnutzung: gesamt (normal/Backtest) und je Tag der letzten 7 Tage. */
export function UsageCard({ refreshKey }: { refreshKey: number }) {
  const [u, setU] = useState<UsageSummary | null>(null);
  useEffect(() => {
    api
      .usageSummary(formatDate(Date.now() / 1000))
      .then(setU)
      .catch(() => setU(null));
  }, [refreshKey]);
  if (!u) return null;
  return (
    <div className="rounded border border-border bg-bg p-2 text-xs" data-testid="usage-card">
      <div className="mb-1 font-semibold">Zeitnutzung</div>
      <div className="mb-2 grid grid-cols-[auto_1fr] gap-x-3">
        <span className="text-muted">Backtesting gesamt</span>
        <span className="text-right">{formatDuration(u.total_backtest)}</span>
        <span className="text-muted">Normal (Chart) gesamt</span>
        <span className="text-right">{formatDuration(u.total_chart)}</span>
      </div>
      <table className="w-full tabular-nums">
        <thead className="text-left text-muted">
          <tr>
            <th className="font-normal">Tag</th>
            <th className="text-right font-normal">Backtest</th>
            <th className="text-right font-normal">Normal</th>
          </tr>
        </thead>
        <tbody>
          {[...u.days].reverse().map((d) => (
            <tr key={d.day} className="border-t border-border">
              <td>{d.day.slice(5).replace("-", ".")}.</td>
              <td className="text-right">{d.backtest ? formatDuration(d.backtest) : "–"}</td>
              <td className="text-right">{d.chart ? formatDuration(d.chart) : "–"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
