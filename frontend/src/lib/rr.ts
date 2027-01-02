// Fixes Risk-Reward-Verhältnis im Backtest: das Ziel folgt dem Stopp (rein, testbar).

/** Ziel aus Einstieg und Stopp. null, wenn kein RR fixiert ist oder der Stopp nicht auf der Verlustseite liegt. */
export function tpFromRr(
  side: "long" | "short",
  entry: number,
  sl: number | null,
  rr: number | null | undefined,
  digits: number,
): number | null {
  if (!rr || !(rr > 0) || sl === null) return null;
  const dir = side === "long" ? 1 : -1;
  const risk = (entry - sl) * dir;
  // Break-even / Stopp im Gewinn: kein Risiko mehr, das Ziel bleibt wie es ist
  if (!(risk > 10 ** -digits / 2)) return null;
  return Number((entry + dir * risk * rr).toFixed(digits));
}

/**
 * Ergänzt eine Stopp-Änderung an einer offenen Position um das passende Ziel.
 * Läge das neue Ziel bereits hinter dem aktuellen Preis, bleibt es unverändert (sonst lehnt das Backend
 * auch den neuen Stopp ab).
 */
export function withFixedRr(
  pos: { side: "long" | "short"; entry_price: number },
  change: { sl?: number | null; tp?: number | null },
  rr: number | null,
  price: number,
  digits: number,
): { sl?: number | null; tp?: number | null } {
  if (change.sl === undefined) return change;
  const tp = tpFromRr(pos.side, pos.entry_price, change.sl, rr, digits);
  if (tp === null) return change;
  const ahead = pos.side === "long" ? tp > price : tp < price;
  return ahead ? { ...change, tp } : change;
}
