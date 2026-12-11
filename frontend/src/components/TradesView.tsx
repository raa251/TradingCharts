"use client";

import { formatDisplayDateTime } from "@/lib/format";
import { formatMoney } from "@/lib/risk";
import type { ReplayStats, ReplayTrade } from "@/lib/types";

const REASON: Record<ReplayTrade["exit_reason"], string> = {
  sl: "SL",
  tp: "TP",
  manual: "manuell",
  end: "Ende",
};

const num = (n: number | null | undefined, k = 2) =>
  n === null || n === undefined
    ? "–"
    : n.toLocaleString("de-AT", {
        minimumFractionDigits: k,
        maximumFractionDigits: k,
      });

export function StatsView({ stats }: { stats: ReplayStats }) {
  const cur = stats.currency;
  const rows: [string, string][] = [
    [
      "Trades",
      `${stats.trades} (${stats.wins} Gewinn / ${stats.losses} Verlust)`,
    ],
    [
      "Trefferquote",
      stats.win_rate === null ? "–" : `${num(stats.win_rate * 100, 1)} %`,
    ],
    ["Netto-Ergebnis", formatMoney(stats.net_profit, cur)],
    [
      "Kontostand",
      `${num(stats.initial_balance)} → ${num(stats.final_balance)} ${cur}`,
    ],
    ["Profit-Faktor", num(stats.profit_factor)],
    [
      "Ø Gewinn / Ø Verlust",
      `${stats.avg_win === null ? "–" : formatMoney(stats.avg_win, cur)} / ${stats.avg_loss === null ? "–" : formatMoney(stats.avg_loss, cur)}`,
    ],
    [
      "Erwartungswert je Trade",
      stats.expectancy === null ? "–" : formatMoney(stats.expectancy, cur),
    ],
    [
      "Bester / Schlechtester",
      `${stats.best_trade === null ? "–" : formatMoney(stats.best_trade, cur)} / ${stats.worst_trade === null ? "–" : formatMoney(stats.worst_trade, cur)}`,
    ],
    ["Ø R-Multiple", num(stats.avg_r)],
    [
      "Max. Drawdown",
      `${num(stats.max_drawdown)} ${cur} (${num(stats.max_drawdown_pct, 1)} %)`,
    ],
    ["Pips gesamt", num(stats.total_pips, 1)],
  ];
  return (
    <div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded border border-border bg-bg p-2 text-xs">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-muted">{k}</dt>
            <dd className="text-right tabular-nums">{v}</dd>
          </div>
        ))}
      </dl>
      {stats.approximate && (
        <p className="mt-1 text-[11px] text-muted">
          Kein Tickwert vom Broker: Geldwerte sind eine Näherung.
        </p>
      )}
    </div>
  );
}

export function TradesTable({
  trades,
  currency,
  onSelect,
  onDelete,
}: {
  trades: ReplayTrade[];
  currency: string;
  onSelect?: (t: ReplayTrade) => void;
  onDelete?: (t: ReplayTrade) => void;
}) {
  if (trades.length === 0)
    return (
      <p className="text-xs text-muted">Noch keine abgeschlossenen Trades.</p>
    );
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-[11px]">
        <thead className="text-left text-muted">
          <tr>
            <th className="py-1 pr-2">#</th>
            <th className="pr-2">Seite</th>
            <th className="pr-2">Lots</th>
            <th className="pr-2">Einstieg</th>
            <th className="pr-2">Ausstieg</th>
            <th className="pr-2">Grund</th>
            <th className="pr-2 text-right">Pips</th>
            <th className="pr-2 text-right">P/L ({currency})</th>
            <th className="text-right">R</th>
            {onDelete && <th />}
          </tr>
        </thead>
        <tbody>
          {trades.map((t, i) => (
            <tr
              key={`${t.id}-${t.exit_time}`}
              className={`border-t border-border tabular-nums ${onSelect ? "cursor-pointer hover:bg-hover" : ""}`}
              onClick={onSelect ? () => onSelect(t) : undefined}
              title={onSelect ? "Im Chart anzeigen" : undefined}
            >
              <td className="py-1 pr-2">{i + 1}</td>
              <td
                className={`pr-2 ${t.side === "long" ? "text-emerald-400" : "text-red-400"}`}
              >
                {t.side === "long" ? "Long" : "Short"}
              </td>
              <td className="pr-2">{num(t.lots)}</td>
              <td
                className="pr-2"
                title={`${formatDisplayDateTime(t.entry_time)}`}
              >
                {t.entry_price}
              </td>
              <td
                className="pr-2"
                title={`${formatDisplayDateTime(t.exit_time)}`}
              >
                {t.exit_price}
              </td>
              <td className="pr-2">{REASON[t.exit_reason]}</td>
              <td className="pr-2 text-right">{num(t.pips, 1)}</td>
              <td
                className={`pr-2 text-right ${t.pnl >= 0 ? "text-emerald-400" : "text-red-400"}`}
              >
                {num(t.pnl)}
              </td>
              <td className="text-right">{num(t.r_multiple)}</td>
              {onDelete && (
                <td className="pl-2 text-right">
                  <button
                    type="button"
                    aria-label="Trade löschen"
                    title="Trade löschen"
                    className="rounded px-1 text-muted hover:bg-hover hover:text-red-400"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (window.confirm("Diesen Trade aus dem Backtest löschen?")) onDelete(t);
                    }}
                  >
                    ✕
                  </button>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
