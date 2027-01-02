// Order-Ticket im Backtest: aus Pips/Risiko konkrete Lotsize, Stopp- und Zielpreise berechnen (rein, testbar).

import { tpFromRr } from "./rr";
import { lotsForRisk, type ContractInfo } from "./risk";

export interface Ticket {
  lots: number;
  /** Abstände in Pips vom aktuellen Preis; null = kein Stopp / kein Ziel */
  slPips: number | null;
  tpPips: number | null;
  /** Lotsize aus Risiko (Kontostand * Risiko%) und Stopp-Abstand berechnen */
  autoLots: boolean;
  /** "pips": Abstände exakt wie eingegeben; "chart": Position öffnet mit Start-Abständen, SL/TP werden danach im Chart per Drag-and-drop gesetzt */
  slTpMode: "pips" | "chart";
  /** fixes Risk-Reward-Verhältnis: das Ziel folgt dem Stopp; null/fehlt = frei */
  rr?: number | null;
}

export const DEFAULT_TICKET: Ticket = {
  lots: 0.1,
  slPips: null,
  tpPips: null,
  autoLots: false,
  slTpMode: "pips",
};

/** Start-Abstand (Pips) für den Chart-Modus, wenn nichts eingegeben ist */
export const CHART_MODE_DEFAULT_SL_PIPS = 10;

export interface BuiltOrder {
  side: "long" | "short";
  lots: number;
  sl: number | null;
  tp: number | null;
}

export function buildOrder(
  side: "long" | "short",
  ticket: Ticket,
  price: number,
  pipSize: number,
  digits: number,
  contract: ContractInfo,
  balance: number,
  riskPct: number,
): BuiltOrder | { error: string } {
  const dir = side === "long" ? 1 : -1;
  const chartMode = ticket.slTpMode === "chart";
  const slPips =
    ticket.slPips && ticket.slPips > 0
      ? ticket.slPips
      : chartMode
        ? CHART_MODE_DEFAULT_SL_PIPS
        : null;
  const tpPips =
    ticket.tpPips && ticket.tpPips > 0
      ? ticket.tpPips
      : chartMode
        ? slPips! * 2
        : null;
  const slDist = slPips === null ? null : slPips * pipSize;
  const tpDist = tpPips === null ? null : tpPips * pipSize;
  const round = (p: number) => Number(p.toFixed(digits));
  let lots = ticket.lots;
  if (ticket.autoLots) {
    if (slDist === null)
      return {
        error: "Für die Lotsize aus Risiko wird ein Stopp (Pips) benötigt.",
      };
    const auto = lotsForRisk(
      { balance, riskPct, currency: "" },
      slDist,
      contract,
    );
    if (auto === null)
      return { error: "Lotsize konnte nicht berechnet werden." };
    lots = auto;
  }
  if (!(lots > 0) || !Number.isFinite(lots))
    return { error: "Bitte eine gültige Lotsize eingeben." };
  return {
    side,
    lots,
    sl: slDist === null ? null : round(price - dir * slDist),
    tp: ticket.rr
      ? tpFromRr(side, price, slDist === null ? null : round(price - dir * slDist), ticket.rr, digits)
      : tpDist === null ? null : round(price + dir * tpDist),
  };
}
