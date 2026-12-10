"use client";

import { useState } from "react";
import type { Drawing } from "@/lib/drawings";
import { formatMoney, positionMetrics, type Account, type ContractInfo } from "@/lib/risk";

interface Props {
  drawing: Drawing;
  account: Account;
  contract: ContractInfo;
  onSave: (a: Account) => void;
  onDelete: () => void;
  onClose: () => void;
}

const field = "w-full rounded border border-border bg-bg px-2 py-1 text-sm";

export function PositionDialog({ drawing, account, contract, onSave, onDelete, onClose }: Props) {
  const [balance, setBalance] = useState(String(account.balance));
  const [risk, setRisk] = useState(String(account.riskPct));
  const [currency, setCurrency] = useState(account.currency);

  const draft: Account = {
    balance: Number(balance.replace(",", ".")) || account.balance,
    riskPct: Number(risk.replace(",", ".")) || account.riskPct,
    currency: currency.trim() || account.currency,
  };
  const [e, tp, sl] = drawing.points;
  const m = positionMetrics(e.price, tp.price, sl.price, draft, contract);
  const num = (n: number, k = 2) => n.toLocaleString("de-AT", { minimumFractionDigits: k, maximumFractionDigits: k });

  return (
    <div className="absolute inset-0 z-40 flex items-center justify-center bg-black/40" onClick={onClose}>
      <div role="dialog" aria-label="Position berechnen" className="w-80 max-w-[92%] rounded-lg border border-border bg-panel p-4 shadow-2xl" onClick={(ev) => ev.stopPropagation()}>
        <h3 className="mb-3 text-sm font-semibold">{drawing.type === "long" ? "Long" : "Short"}-Position</h3>
        <div className="space-y-2 text-xs">
          <label className="block">
            Kontostand
            <input className={field} inputMode="decimal" value={balance} onChange={(ev) => setBalance(ev.target.value)} />
          </label>
          <div className="flex gap-2">
            <label className="block flex-1">
              Risiko je Trade (%)
              <input className={field} inputMode="decimal" value={risk} onChange={(ev) => setRisk(ev.target.value)} />
            </label>
            <label className="block w-20">
              Währung
              <input className={field} maxLength={5} value={currency} onChange={(ev) => setCurrency(ev.target.value)} />
            </label>
          </div>
        </div>
        <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-1 rounded border border-border bg-bg p-2 text-xs">
          <dt className="text-muted">Lotsize</dt>
          <dd className="text-right font-medium">{m.lots === null ? "–" : num(m.lots)}</dd>
          <dt className="text-muted">Risiko</dt>
          <dd className="text-right">{m.slMoney === null ? "–" : formatMoney(m.slMoney, draft.currency)}</dd>
          <dt className="text-muted">Gewinn bei Ziel</dt>
          <dd className="text-right">{m.tpMoney === null ? "–" : formatMoney(m.tpMoney, draft.currency)}</dd>
          <dt className="text-muted">Stopp / Ziel (Pips)</dt>
          <dd className="text-right">
            {num(m.slPips, 1)} / {num(m.tpPips, 1)}
          </dd>
          <dt className="text-muted">RR</dt>
          <dd className="text-right">{m.rr === null ? "–" : num(m.rr)}</dd>
        </dl>
        {m.invalid && <p className="mt-2 text-xs text-red-300">Der Stopp liegt auf der falschen Seite des Einstiegs.</p>}
        {m.approximate && <p className="mt-2 text-[11px] text-muted">Kein Tickwert vom Broker: Werte sind eine Näherung (Kontowährung = Gewinnwährung).</p>}
        <div className="mt-3 flex justify-between gap-2">
          <button type="button" onClick={onDelete} className="rounded px-2 py-1 text-xs text-red-300 hover:bg-hover">
            Löschen
          </button>
          <div className="flex gap-2">
            <button type="button" onClick={onClose} className="rounded px-3 py-1 text-xs hover:bg-hover">
              Schließen
            </button>
            <button
              type="button"
              onClick={() => {
                onSave(draft);
                onClose();
              }}
              className="rounded bg-accent px-3 py-1 text-xs font-medium text-white"
            >
              Speichern
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
