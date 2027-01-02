"use client";

import { useEffect, useState } from "react";
import { SavedBacktests } from "@/components/SavedBacktests";
import { StatsView, TradesTable } from "@/components/TradesView";
import type { useReplay } from "@/hooks/useReplay";
import { formatDisplayDateTime } from "@/lib/format";
import {
  RANDOM_RANGES,
  dateDaysAgo,
  defaultSaveName,
  randomBounds,
  type RandomRange,
} from "@/lib/replay";
import { parseWallTime, tzLabel } from "@/lib/timezone";
import { formatMoney } from "@/lib/risk";
import { tpFromRr } from "@/lib/rr";
import type { Ticket } from "@/lib/ticket";
import type { ReplayPosition } from "@/lib/types";

type Tab = "start" | "trade" | "trades" | "saved";

interface Props {
  symbol: string | null;
  replay: ReturnType<typeof useReplay>;
  ticket: Ticket;
  onTicket: (t: Ticket) => void;
  riskPct: number;
  onRiskPct: (n: number) => void;
  onOrder: (side: "long" | "short") => void;
  /** Fixes Risk-Reward (TP folgt dem SL); null = aus */
  rr: number | null;
  onRr: (rr: number | null) => void;
  onModify: (positionId: string, change: { sl?: number | null; tp?: number | null }) => void;
}

const inputCls = "w-full rounded border border-border bg-bg px-2 py-1 text-sm";
const parseNum = (v: string): number | null => {
  const n = Number(v.replace(",", "."));
  return v.trim() !== "" && Number.isFinite(n) ? n : null;
};

export function ReplayPanel({
  symbol,
  replay,
  ticket,
  onTicket,
  riskPct,
  onRiskPct,
  onOrder,
  rr,
  onRr,
  onModify,
}: Props) {
  const { state } = replay;
  const [tab, setTab] = useState<Tab>(state ? "trade" : "start");
  const replayId = state?.id ?? null;
  useEffect(() => {
    setTab(replayId ? "trade" : "start");
  }, [replayId]);
  const [savedKey, setSavedKey] = useState(0);

  const tabBtn = (id: Tab, label: string, disabled = false) => (
    <button
      key={id}
      type="button"
      disabled={disabled}
      onClick={() => setTab(id)}
      className={`flex-1 px-2 py-1.5 text-xs disabled:opacity-40 ${tab === id ? "border-b-2 border-accent text-accent" : "text-muted hover:text-text"}`}
    >
      {label}
    </button>
  );

  return (
    <div className="text-sm">
      <div className="sticky top-0 z-10 flex border-b border-border bg-panel">
        {tabBtn("start", "Start")}
        {tabBtn("trade", "Handel", !state)}
        {tabBtn(
          "trades",
          `Trades${state?.trades_count ? ` (${state.trades_count})` : ""}`,
          !state,
        )}
        {tabBtn("saved", "Gespeichert")}
      </div>
      {replay.error && (
        <div
          role="alert"
          className="m-3 rounded border border-red-500/40 bg-red-500/10 p-2 text-xs text-red-300"
        >
          {replay.error}
        </div>
      )}
      {tab === "start" && <StartTab symbol={symbol} replay={replay} />}
      {tab === "trade" && state && (
        <TradeTab
          replay={replay}
          ticket={ticket}
          onTicket={onTicket}
          riskPct={riskPct}
          onRiskPct={onRiskPct}
          onOrder={onOrder}
          rr={rr}
          onRr={onRr}
          onModify={onModify}
        />
      )}
      {tab === "trades" && state && (
        <TradesTab
          replay={replay}
          onSaved={() => {
            setSavedKey((k) => k + 1);
            setTab("saved");
          }}
        />
      )}
      {tab === "saved" && (
        <SavedBacktests
          refreshKey={savedKey}
          onResume={(id) => replay.guardEnd(() => void replay.resume(id))}
          onReview={(id, time) => {
            const st = replay.state;
            if (st && st.run_id === id) return replay.focusTime(time); // läuft bereits
            replay.guardEnd(
              () => void replay.resume(id, { review: true, focus: time }),
            );
          }}
        />
      )}
    </div>
  );
}

function StartTab({
  symbol,
  replay,
}: {
  symbol: string | null;
  replay: Props["replay"];
}) {
  const { state, busy } = replay;
  const [date, setDate] = useState(() => dateDaysAgo(30, Date.now() / 1000));
  const [time, setTime] = useState("09:00");
  const [range, setRange] = useState<RandomRange>("1y");
  const [localError, setLocalError] = useState<string | null>(null);

  const startAt = () => {
    if (!symbol) return;
    const start = parseWallTime(date, time);
    if (start === null)
      return setLocalError(
        `Ungültiges Datum oder Uhrzeit (Format JJJJ-MM-TT und HH:MM, ${tzLabel()}).`,
      );
    if (start > Date.now() / 1000 - 3600)
      return setLocalError("Der Zeitpunkt muss in der Vergangenheit liegen.");
    setLocalError(null);
    replay.guardEnd(() => void replay.start({ symbol, start }));
  };
  const startRandom = () => {
    if (!symbol) return;
    setLocalError(null);
    replay.guardEnd(
      () =>
        void replay.start({
          symbol,
          random: true,
          ...randomBounds(range, Date.now() / 1000),
        }),
    );
  };

  return (
    <div className="space-y-4 p-3">
      <p className="text-xs text-muted">
        Spielt die Vergangenheit Kerze für Kerze vor (M1-Auflösung, ohne Blick
        in die Zukunft). Alle Zeiten in {tzLabel()}.
      </p>
      {state && (
        <div className="rounded border border-border bg-bg p-2 text-xs">
          <div>
            Aktiv: <span className="font-medium">{state.symbol}</span> –{" "}
            {formatDisplayDateTime(state.now_time)}
          </div>
          {state.notice && (
            <div className="mt-1 text-muted">{state.notice}</div>
          )}
          {state.ended && (
            <div className="mt-1 text-amber-400">
              Gegenwart erreicht – keine weiteren Daten.
            </div>
          )}
          <button
            type="button"
            onClick={() => replay.guardEnd(replay.stop)}
            className="mt-2 rounded bg-hover px-2 py-1 hover:opacity-90"
          >
            Backtest beenden
          </button>
        </div>
      )}
      <section className="space-y-2">
        <h3 className="text-xs font-semibold uppercase text-muted">
          Startzeitpunkt wählen
        </h3>
        <div className="flex gap-2">
          <input
            type="date"
            aria-label="Datum"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            className={inputCls}
          />
          <input
            type="time"
            aria-label={`Uhrzeit (${tzLabel()})`}
            value={time}
            onChange={(e) => setTime(e.target.value)}
            className={`${inputCls} w-28`}
          />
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
        {busy && replay.loadingNote && (
          <p role="status" className="text-xs text-amber-300">
            {replay.loadingNote}
          </p>
        )}
      </section>
      <section className="space-y-2">
        <h3 className="text-xs font-semibold uppercase text-muted">
          Zufälliger Zeitpunkt
        </h3>
        <select
          aria-label="Zeitraum"
          value={range}
          onChange={(e) => setRange(e.target.value as RandomRange)}
          className={inputCls}
        >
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
      {localError && (
        <div
          role="alert"
          className="rounded border border-red-500/40 bg-red-500/10 p-2 text-xs text-red-300"
        >
          {localError}
        </div>
      )}
    </div>
  );
}

function TradeTab({
  replay,
  ticket,
  onTicket,
  riskPct,
  onRiskPct,
  onOrder,
  rr,
  onRr,
  onModify,
}: Omit<Props, "symbol">) {
  const state = replay.state!;
  const stats = replay.tradesInfo?.stats;
  const floating = state.positions.reduce((s, p) => s + p.pnl, 0);
  const balance = (stats?.final_balance ?? state.initial_balance) + floating;
  const set = (patch: Partial<Ticket>) => onTicket({ ...ticket, ...patch });

  return (
    <div className="space-y-4 p-3 text-xs">
      <section className="rounded border border-border bg-bg p-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-muted">Kontostand (inkl. offener P/L)</span>
          <span className="font-medium tabular-nums">
            {balance.toLocaleString("de-AT", {
              minimumFractionDigits: 2,
              maximumFractionDigits: 2,
            })}{" "}
            {state.currency}
          </span>
        </div>
        <label className="mt-2 flex items-center justify-between gap-2">
          <span className="text-muted">Startkapital</span>
          <input
            key={state.initial_balance}
            className="w-28 rounded border border-border bg-panel px-2 py-0.5 text-right"
            inputMode="decimal"
            defaultValue={state.initial_balance}
            onBlur={(e) => {
              const n = parseNum(e.target.value);
              if (n !== null && n > 0 && n !== state.initial_balance)
                void replay.setBalance(n);
              else e.target.value = String(state.initial_balance);
            }}
          />
        </label>
      </section>

      <section className="space-y-2">
        <h3 className="font-semibold uppercase text-muted">
          Order (Marktausführung)
        </h3>
        <div className="flex gap-3">
          <label className="flex items-center gap-1">
            <input
              type="radio"
              name="sltp-mode"
              checked={ticket.slTpMode === "pips"}
              onChange={() => set({ slTpMode: "pips" })}
            />
            SL/TP in Pips
          </label>
          <label
            className="flex items-center gap-1"
            title="Entwurf mit Start-Abständen; Stopp und Ziel werden vor dem Eröffnen im Chart per Drag-and-drop gesetzt"
          >
            <input
              type="radio"
              name="sltp-mode"
              checked={ticket.slTpMode === "chart"}
              onChange={() => set({ slTpMode: "chart" })}
            />
            SL/TP im Chart ziehen
          </label>
        </div>
        {ticket.slTpMode === "chart" && (
          <p className="text-[11px] text-muted">
            Buy/Sell öffnet noch keine Position: Es erscheint ein Entwurf mit Stopp- und Ziellinie (Start-Abstand siehe Felder, sonst 10 / 20 Pips). Ziehe beide im Chart; bei „Lotsize aus Risiko“ passt sich die Lotsize live am SL an. Dann „Position eröffnen“.
          </p>
        )}
        <div className="grid grid-cols-3 gap-2">
          <label>
            Lots
            <input
              className={inputCls}
              inputMode="decimal"
              disabled={ticket.autoLots}
              value={ticket.lots}
              onChange={(e) => set({ lots: parseNum(e.target.value) ?? 0 })}
            />
          </label>
          <label>
            {ticket.slTpMode === "chart" ? "Start-SL (Pips)" : "SL (Pips)"}
            <input
              className={inputCls}
              inputMode="decimal"
              placeholder="–"
              value={ticket.slPips ?? ""}
              onChange={(e) => set({ slPips: parseNum(e.target.value) })}
            />
          </label>
          <label>
            {ticket.slTpMode === "chart" ? "Start-TP (Pips)" : "TP (Pips)"}
            <input
              className={inputCls}
              inputMode="decimal"
              placeholder="–"
              disabled={rr !== null}
              value={
                rr === null
                  ? (ticket.tpPips ?? "")
                  : ticket.slPips
                    ? Number((ticket.slPips * rr).toFixed(1))
                    : ""
              }
              onChange={(e) => set({ tpPips: parseNum(e.target.value) })}
            />
          </label>
        </div>
        <div className="flex items-center gap-2">
          <label className="flex items-center gap-1">
            <input
              type="checkbox"
              checked={rr !== null}
              onChange={(e) => onRr(e.target.checked ? 2 : null)}
            />
            Fixes RR 1 :
          </label>
          <input
            aria-label="Risk-Reward-Verhältnis"
            className="w-14 rounded border border-border bg-bg px-1 py-0.5 text-right disabled:opacity-40"
            inputMode="decimal"
            disabled={rr === null}
            defaultValue={rr ?? 2}
            key={rr ?? "off"}
            onBlur={(e) => {
              const n = parseNum(e.target.value);
              if (n !== null && n > 0 && n <= 100) onRr(n);
              else e.target.value = String(rr ?? 2);
            }}
            onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
          />
          <span className="text-muted">TP folgt dem SL</span>
        </div>
        <div className="flex items-center gap-2">
          <label className="flex items-center gap-1">
            <input
              type="checkbox"
              checked={ticket.autoLots}
              onChange={(e) => set({ autoLots: e.target.checked })}
            />
            Lots aus Risiko
          </label>
          <input
            aria-label="Risiko in Prozent"
            className="w-14 rounded border border-border bg-bg px-1 py-0.5 text-right"
            inputMode="decimal"
            defaultValue={riskPct}
            key={riskPct}
            onBlur={(e) => {
              const n = parseNum(e.target.value);
              if (n !== null && n > 0 && n <= 100) onRiskPct(n);
              else e.target.value = String(riskPct);
            }}
          />
          <span className="text-muted">% vom Kontostand, nach SL</span>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            disabled={state.ended}
            onClick={() => onOrder("long")}
            className="rounded bg-emerald-600 px-3 py-2 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-40"
          >
            Buy / Long
          </button>
          <button
            type="button"
            disabled={state.ended}
            onClick={() => onOrder("short")}
            className="rounded bg-red-600 px-3 py-2 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-40"
          >
            Sell / Short
          </button>
        </div>
        <p className="text-[11px] text-muted">
          Ausführung sofort zum aktuellen Preis ({state.price}). SL/TP lassen
          sich auch im Chart per Ziehen der Linien ändern.
        </p>
      </section>

      <section className="space-y-2">
        <h3 className="font-semibold uppercase text-muted">
          Offene Positionen ({state.positions.length})
        </h3>
        {state.positions.length === 0 && (
          <p className="text-muted">Keine offene Position.</p>
        )}
        {state.positions.map((p) => (
          <PositionRow
            key={p.id}
            p={p}
            currency={state.currency}
            digits={state.digits}
            replay={replay}
            rr={rr}
            onModify={onModify}
          />
        ))}
      </section>
    </div>
  );
}

function PositionRow({
  p,
  currency,
  digits,
  replay,
  rr,
  onModify,
}: {
  rr: number | null;
  onModify: Props["onModify"];
  p: ReplayPosition;
  currency: string;
  digits: number;
  replay: Props["replay"];
}) {
  const level = (field: "sl" | "tp", label: string) => (
    <label className="flex-1">
      {label}
      <input
        key={`${p.id}-${field}-${p[field]}`}
        className={inputCls}
        inputMode="decimal"
        placeholder="–"
        disabled={field === "tp" && tpFromRr(p.side, p.entry_price, p.sl, rr, digits) !== null}
        defaultValue={p[field] ?? ""}
        onBlur={(e) => {
          const raw = e.target.value.trim();
          const next = raw === "" ? null : parseNum(raw);
          if (raw !== "" && next === null) {
            e.target.value = String(p[field] ?? "");
            return;
          }
          if (next !== p[field])
            onModify(p.id, { [field]: next });
        }}
      />
    </label>
  );
  return (
    <div className="rounded border border-border bg-bg p-2">
      <div className="flex items-center justify-between gap-2">
        <span
          className={
            p.side === "long"
              ? "font-semibold text-emerald-400"
              : "font-semibold text-red-400"
          }
        >
          {p.side === "long" ? "Long" : "Short"} {p.lots} @{" "}
          {p.entry_price.toFixed(digits)}
        </span>
        <span
          className={`tabular-nums ${p.pnl >= 0 ? "text-emerald-400" : "text-red-400"}`}
        >
          {formatMoney(p.pnl, currency)} · {p.pips.toFixed(1)} Pips
        </span>
      </div>
      <div className="mt-2 flex gap-2">
        {level("sl", "Stopp (Preis)")}
        {level("tp", "Ziel (Preis)")}
        <button
          type="button"
          onClick={() => void replay.closePosition(p.id)}
          className="self-end rounded bg-hover px-2 py-1 hover:opacity-90"
        >
          Schließen
        </button>
      </div>
    </div>
  );
}

function TradesTab({
  replay,
  onSaved,
}: {
  replay: Props["replay"];
  onSaved: () => void;
}) {
  const state = replay.state!;
  const info = replay.tradesInfo;
  const [name, setName] = useState(() =>
    defaultSaveName(state.symbol, state.start_time, state.now_time),
  );
  const [saving, setSaving] = useState(false);

  const save = async () => {
    setSaving(true);
    const saved = await replay.save(name.trim() || state.symbol);
    setSaving(false);
    if (saved) onSaved();
  };

  return (
    <div className="space-y-3 p-3 text-xs">
      {info ? (
        <StatsView stats={info.stats} />
      ) : (
        <p className="text-muted">Lade …</p>
      )}
      <TradesTable
        trades={info?.trades ?? []}
        currency={state.currency}
        onSelect={(t) => replay.focusTime(t.entry_time)} onDelete={(t) => void replay.deleteTrade(t.id)}
      />
      <section className="space-y-2 border-t border-border pt-3">
        <h3 className="font-semibold uppercase text-muted">
          Session speichern
        </h3>
        <input
          className={inputCls}
          maxLength={80}
          value={name}
          onChange={(e) => setName(e.target.value)}
          aria-label="Name"
        />
        <button
          type="button"
          disabled={
            saving || (state.trades_count === 0 && state.positions.length === 0)
          }
          onClick={() => void save()}
          className="w-full rounded bg-accent px-3 py-1.5 font-medium text-white disabled:opacity-50"
        >
          {saving ? "Speichere …" : "Backtest speichern"}
        </button>
        <p className="text-[11px] text-muted">
          Offene Positionen werden dabei zum aktuellen Preis geschlossen.
          Gespeichert werden Trades und Statistik.
        </p>
      </section>
    </div>
  );
}
