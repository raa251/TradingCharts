"use client";

import { useState } from "react";
import { formatUtcDateTime } from "@/lib/format";
import { RANDOM_RANGES, dateDaysAgo, parseUtcInput, randomBounds, type RandomRange } from "@/lib/replay";
import type { ReplayStartInput, ReplayState } from "@/lib/types";

interface Props {
  symbol: string | null;
  state: ReplayState | null;
  busy: boolean;
  error: string | null;
  onStart: (input: ReplayStartInput) => Promise<boolean>;
  onStop: () => void;
}

const inputCls = "w-full rounded border border-border bg-bg px-2 py-1 text-sm";

export function ReplayPanel({ symbol, state, busy, error, onStart, onStop }: Props) {
  const [date, setDate] = useState(() => dateDaysAgo(30, Date.now() / 1000));
  const [time, setTime] = useState("09:00");
  const [range, setRange] = useState<RandomRange>("1y");
  const [localError, setLocalError] = useState<string | null>(null);

  const startAt = () => {
    if (!symbol) return;
    const start = parseUtcInput(date, time);
    if (start === null) {
      setLocalError("Ungültiges Datum oder Uhrzeit (Format JJJJ-MM-TT und HH:MM, UTC).");
      return;
    }
    if (start > Date.now() / 1000 - 3600) {
      setLocalError("Der Zeitpunkt muss in der Vergangenheit liegen.");
      return;
    }
    setLocalError(null);
    void onStart({ symbol, start });
  };

  const startRandom = () => {
    if (!symbol) return;
    setLocalError(null);
    void onStart({ symbol, random: true, ...randomBounds(range, Date.now() / 1000) });
  };

  const shown = localError ?? error;

  return (
    <div className="space-y-4 p-3 text-sm">
      <p className="text-xs text-muted">
        Spielt die Vergangenheit Kerze für Kerze vor (M1-Auflösung, ohne Blick in die Zukunft). Alle Zeiten in UTC.
      </p>

      {state && (
        <div className="rounded border border-border bg-bg p-2 text-xs">
          <div>
            Aktiv: <span className="font-medium">{state.symbol}</span> – {formatUtcDateTime(state.now_time)} UTC
          </div>
          {state.notice && <div className="mt-1 text-muted">{state.notice}</div>}
          {state.ended && <div className="mt-1 text-amber-400">Gegenwart erreicht – keine weiteren Daten.</div>}
          <button type="button" onClick={onStop} className="mt-2 rounded bg-hover px-2 py-1 hover:opacity-90">
            Backtest beenden
          </button>
        </div>
      )}

      <section className="space-y-2">
        <h3 className="text-xs font-semibold uppercase text-muted">Startzeitpunkt wählen</h3>
        <div className="flex gap-2">
          <input type="date" aria-label="Datum" value={date} onChange={(e) => setDate(e.target.value)} className={inputCls} />
          <input type="time" aria-label="Uhrzeit (UTC)" value={time} onChange={(e) => setTime(e.target.value)} className={`${inputCls} w-28`} />
        </div>
        <div className="flex flex-wrap gap-1">
          {[7, 30, 90, 365].map((d) => (
            <button
              key={d}
              type="button"
              onClick={() => setDate(dateDaysAgo(d, Date.now() / 1000))}
              className="rounded bg-hover px-2 py-0.5 text-xs hover:opacity-90"
            >
              vor {d === 365 ? "1 Jahr" : `${d} Tagen`}
            </button>
          ))}
        </div>
        <button
          type="button"
          disabled={!symbol || busy}
          onClick={startAt}
          className="w-full rounded bg-accent px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
        >
          {busy ? "Starte …" : "Backtest starten"}
        </button>
      </section>

      <section className="space-y-2">
        <h3 className="text-xs font-semibold uppercase text-muted">Zufälliger Zeitpunkt</h3>
        <select aria-label="Zeitraum" value={range} onChange={(e) => setRange(e.target.value as RandomRange)} className={inputCls}>
          {RANDOM_RANGES.map((r) => (
            <option key={r.id} value={r.id}>
              {r.label}
            </option>
          ))}
        </select>
        <button
          type="button"
          disabled={!symbol || busy}
          onClick={startRandom}
          className="w-full rounded bg-hover px-3 py-1.5 text-xs font-medium disabled:opacity-50"
        >
          🎲 Zufällig starten
        </button>
      </section>

      {shown && (
        <div role="alert" className="rounded border border-red-500/40 bg-red-500/10 p-2 text-xs text-red-300">
          {shown}
        </div>
      )}
    </div>
  );
}
