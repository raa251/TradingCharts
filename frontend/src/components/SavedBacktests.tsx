"use client";

import { useCallback, useEffect, useState } from "react";
import { StatsView, TradesTable } from "@/components/TradesView";
import { api } from "@/lib/api";
import { formatDisplayDateTime, formatDuration } from "@/lib/format";
import { UsageCard } from "@/components/UsageCard";
import { formatMoney } from "@/lib/risk";
import type { OverallStats, SavedBacktest } from "@/lib/types";

export function SavedBacktests({
  refreshKey,
  onResume,
  onReview,
}: {
  refreshKey: number;
  onResume: (id: number) => void;
  onReview: (id: number, time: number) => void;
}) {
  const [list, setList] = useState<SavedBacktest[] | null>(null);
  const [overall, setOverall] = useState<OverallStats[]>([]);
  const [detail, setDetail] = useState<SavedBacktest | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [l, o] = await Promise.all([
        api.savedBacktests(),
        api.backtestSummary(),
      ]);
      setList(l);
      setOverall(o);
      setError(null);
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Liste konnte nicht geladen werden",
      );
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  const open = async (id: number) => {
    try {
      setDetail(await api.savedBacktest(id));
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Backtest konnte nicht geladen werden",
      );
    }
  };

  const removeTrade = async (id: number, tradeId: string) => {
    try {
      setDetail(await api.deleteSavedTrade(id, tradeId));
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Löschen fehlgeschlagen");
    }
  };

  const remove = async (id: number) => {
    if (!window.confirm("Gespeicherten Backtest löschen?")) return;
    try {
      await api.deleteSavedBacktest(id);
      setDetail(null);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Löschen fehlgeschlagen");
    }
  };

  if (detail) {
    return (
      <div className="space-y-3 p-3 text-xs">
        <button
          type="button"
          onClick={() => setDetail(null)}
          className="text-accent hover:underline"
        >
          ← Zurück zur Liste
        </button>
        <div>
          <div className="text-sm font-semibold">{detail.name}</div>
          <div className="text-muted">
            {detail.symbol} · {formatDisplayDateTime(detail.start_time)} →{" "}
            {formatDisplayDateTime(detail.end_time)}
            {detail.seconds ? ` · Dauer ${formatDuration(detail.seconds)}` : ""}
          </div>
        </div>
        <StatsView stats={detail.stats} />
        <TradesTable
          trades={detail.trades ?? []}
          currency={detail.currency}
          onSelect={(t) => onReview(detail.id, t.entry_time)} onDelete={(t) => void removeTrade(detail.id, t.id)}
        />
        <button
          type="button"
          onClick={() => onResume(detail.id)}
          className="mr-2 rounded bg-accent px-2 py-1 font-medium text-white hover:opacity-90"
        >
          ▶ Hier fortsetzen
        </button>
        <button
          type="button"
          onClick={() => void remove(detail.id)}
          className="rounded px-2 py-1 text-red-300 hover:bg-hover"
        >
          Löschen
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-2 p-3 text-xs">
      {error && (
        <div
          role="alert"
          className="rounded border border-red-500/40 bg-red-500/10 p-2 text-red-300"
        >
          {error}
        </div>
      )}
      {overall.map((o) => (
        <OverallCard key={o.currency} o={o} />
      ))}
      <UsageCard refreshKey={refreshKey} />
      {list === null && !error && <p className="text-muted">Lade …</p>}
      {list?.length === 0 && (
        <p className="text-muted">
          Noch keine gespeicherten Backtests. Unter „Trades“ speichern.
        </p>
      )}
      {list?.map((r) => (
        <button
          key={r.id}
          type="button"
          onClick={() => void open(r.id)}
          className="block w-full rounded border border-border bg-bg p-2 text-left hover:bg-hover"
        >
          <div className="flex justify-between gap-2">
            <span className="font-medium">{r.name}</span>
            <span
              className={
                r.stats.net_profit >= 0 ? "text-emerald-400" : "text-red-400"
              }
            >
              {formatMoney(r.stats.net_profit, r.currency)}
            </span>
          </div>
          <div className="text-muted">
            {r.symbol} · {r.stats.trades} Trades ·{" "}
            {formatDisplayDateTime(r.start_time)}
            {r.seconds ? ` · ${formatDuration(r.seconds)}` : ""}
          </div>
        </button>
      ))}
    </div>
  );
}

function OverallCard({ o }: { o: OverallStats }) {
  const pct = (v: number | null) =>
    v === null ? "–" : `${(v * 100).toFixed(1)} %`;
  const rows: [string, string][] = [
    ["Backtests", `${o.runs} (${o.profitable_runs} im Plus)`],
    ["Trades", `${o.trades} (${o.wins} Gewinn / ${o.losses} Verlust)`],
    ["Trefferquote", pct(o.win_rate)],
    [
      "Profitfaktor",
      o.profit_factor === null ? "–" : o.profit_factor.toFixed(2),
    ],
    [
      "Ø pro Trade",
      o.avg_trade === null ? "–" : formatMoney(o.avg_trade, o.currency),
    ],
    [
      "Bester / Schlechtester",
      `${o.best_trade === null ? "–" : formatMoney(o.best_trade, o.currency)} / ${o.worst_trade === null ? "–" : formatMoney(o.worst_trade, o.currency)}`,
    ],
    ["Max. Drawdown (einzeln)", `${o.worst_drawdown_pct.toFixed(1)} %`],
    ["Pips gesamt", o.total_pips.toFixed(1)],
  ];
  return (
    <div
      className="rounded border border-border bg-bg p-2"
      data-testid="overall-stats"
    >
      <div className="mb-1 flex justify-between font-semibold">
        <span>Gesamtstatistik ({o.currency})</span>
        <span
          className={o.net_profit >= 0 ? "text-emerald-400" : "text-red-400"}
        >
          {formatMoney(o.net_profit, o.currency)}
        </span>
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-muted">{k}</dt>
            <dd className="text-right">{v}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
