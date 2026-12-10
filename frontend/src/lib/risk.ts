// Pips, Gewinn/Verlust, RR und Lotsize für Long-/Short-Positionen (rein, testbar).

import type { SymbolInfo } from "./types";

export interface Account {
  balance: number;
  /** Risiko je Trade in Prozent des Kontostands */
  riskPct: number;
  currency: string;
}

export const DEFAULT_ACCOUNT: Account = { balance: 10_000, riskPct: 1, currency: "USD" };

export type ContractInfo = Pick<
  SymbolInfo,
  "digits" | "point" | "tick_size" | "tick_value" | "contract_size" | "volume_min" | "volume_step" | "volume_max"
>;

export function sanitizeAccount(raw: unknown): Account {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const balance = typeof r.balance === "number" && Number.isFinite(r.balance) && r.balance > 0 ? Math.min(r.balance, 1e9) : DEFAULT_ACCOUNT.balance;
  const riskPct = typeof r.riskPct === "number" && Number.isFinite(r.riskPct) && r.riskPct > 0 ? Math.min(r.riskPct, 100) : DEFAULT_ACCOUNT.riskPct;
  const currency = typeof r.currency === "string" && /^[A-Za-z]{2,5}$/.test(r.currency) ? r.currency.toUpperCase() : DEFAULT_ACCOUNT.currency;
  return { balance, riskPct, currency };
}

/** Größe eines Pips als Preisdifferenz: bei 3-/5-stelligen Kursen 10 Punkte, sonst 1 Punkt (wie in MT5/TradingView üblich). */
export function pipSize(info: Pick<ContractInfo, "digits" | "point">): number {
  const point = info.point && info.point > 0 ? info.point : 1 / 10 ** info.digits;
  return info.digits === 3 || info.digits === 5 ? point * 10 : point;
}

/** Geldwert (Kontowährung) einer Preisänderung von 1,0 bei 1 Lot. Näherung, wenn der Provider keinen Tickwert liefert. */
export function valuePerUnitPerLot(info: ContractInfo): { value: number; approximate: boolean } {
  if (info.tick_value && info.tick_size && info.tick_value > 0 && info.tick_size > 0) {
    return { value: info.tick_value / info.tick_size, approximate: false };
  }
  return { value: info.contract_size && info.contract_size > 0 ? info.contract_size : 100_000, approximate: true };
}

export function roundLots(lots: number, info: ContractInfo): number {
  const step = info.volume_step && info.volume_step > 0 ? info.volume_step : 0.01;
  const min = info.volume_min && info.volume_min > 0 ? info.volume_min : step;
  const max = info.volume_max && info.volume_max > 0 ? info.volume_max : 1000;
  const stepped = Math.floor(lots / step + 1e-9) * step;
  const decimals = Math.max(0, Math.ceil(-Math.log10(step) - 1e-9));
  return Number(Math.min(max, Math.max(min, stepped)).toFixed(decimals));
}

/** Lotsize, bei der ein Stopp genau `riskPct` des Kontostands kostet (abgerundet auf den Lot-Schritt). */
export function lotsForRisk(account: Account, slDistance: number, info: ContractInfo): number | null {
  if (!(slDistance > 0)) return null;
  const { value } = valuePerUnitPerLot(info);
  const riskMoney = (account.balance * account.riskPct) / 100;
  return roundLots(riskMoney / (slDistance * value), info);
}

export interface PositionMetrics {
  side: "long" | "short";
  lots: number | null;
  slDistance: number;
  tpDistance: number;
  slPips: number;
  tpPips: number;
  /** Verlust (negativ) / Gewinn bei Stopp bzw. Ziel in Kontowährung; null ohne Lotsize */
  slMoney: number | null;
  tpMoney: number | null;
  rr: number | null;
  approximate: boolean;
  /** Stopp liegt auf der falschen Seite des Einstiegs */
  invalid: boolean;
}

export function positionMetrics(entry: number, tp: number, sl: number, account: Account, info: ContractInfo): PositionMetrics {
  const side = tp >= entry ? "long" : "short";
  const slDistance = side === "long" ? entry - sl : sl - entry;
  const tpDistance = Math.abs(tp - entry);
  const pip = pipSize(info);
  const { value, approximate } = valuePerUnitPerLot(info);
  const invalid = !(slDistance > 0);
  const lots = invalid ? null : lotsForRisk(account, slDistance, info);
  return {
    side,
    lots,
    slDistance,
    tpDistance,
    slPips: Math.abs(entry - sl) / pip,
    tpPips: tpDistance / pip,
    slMoney: lots === null ? null : -slDistance * value * lots,
    tpMoney: lots === null ? null : tpDistance * value * lots,
    rr: invalid ? null : tpDistance / slDistance,
    approximate,
    invalid,
  };
}

export function formatMoney(value: number, currency: string): string {
  const sign = value < 0 ? "−" : value > 0 ? "+" : "";
  return `${sign}${Math.abs(value).toLocaleString("de-AT", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency}`;
}
