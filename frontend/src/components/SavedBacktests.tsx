"use client";

import { useCallback, useEffect, useState } from "react";
import { StatsView, TradesTable } from "@/components/TradesView";
import { api } from "@/lib/api";
import { formatDisplayDateTime } from "@/lib/format";
import { formatMoney } from "@/lib/risk";
import type { SavedBacktest } from "@/lib/types";

export function SavedBacktests({ refreshKey }: { refreshKey: number }) {
  const [list, setList] = useState<SavedBacktest[] | null>(null);
  const [detail, setDetail] = useState<SavedBacktest | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setList(await api.savedBacktests());
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Liste konnte nicht geladen werden");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  const open = async (id: number) => {
    try {
      setDetail(await api.savedBacktest(id));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Backtest konnte nicht geladen werden");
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
        <button type="button" onClick={() => setDetail(null)} className="text-accent hover:underline">
          ← Zurück zur Liste
        </button>
        <div>
          <div className="text-sm font-semibold">{detail.name}</div>
          <div className="text-muted">
            {detail.symbol} · {formatDisplayDateTime(detail.start_time)} → {formatDisplayDateTime(detail.end_time)} UTC
          </div>
        </div>
        <StatsView stats={detail.stats} />
        <TradesTable trades={detail.trades ?? []} currency={detail.currency} />
        <button type="button" onClick={() => void remove(detail.id)} className="rounded px-2 py-1 text-red-300 hover:bg-hover">
          Löschen
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-2 p-3 text-xs">
      {error && <div role="alert" className="rounded border border-red-500/40 bg-red-500/10 p-2 text-red-300">{error}</div>}
      {list === null && !error && <p className="text-muted">Lade …</p>}
      {list?.length === 0 && <p className="text-muted">Noch keine gespeicherten Backtests. Unter „Trades“ speichern.</p>}
      {list?.map((r) => (
        <button
          key={r.id}
          type="button"
          onClick={() => void open(r.id)}
          className="block w-full rounded border border-border bg-bg p-2 text-left hover:bg-hover"
        >
          <div className="flex justify-between gap-2">
            <span className="font-medium">{r.name}</span>
            <span className={r.stats.net_profit >= 0 ? "text-emerald-400" : "text-red-400"}>{formatMoney(r.stats.net_profit, r.currency)}</span>
          </div>
          <div className="text-muted">
            {r.symbol} · {r.stats.trades} Trades · {formatDisplayDateTime(r.start_time)} UTC
          </div>
        </button>
      ))}
    </div>
  );
}
