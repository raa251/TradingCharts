import type { SymbolInfo } from "./types";

export const PREFERRED_SYMBOL = "XAUUSD";

/** Standard-Symbol, wenn noch keines gespeichert ist: XAUUSD (auch mit Broker-Suffix wie "XAUUSD.r"), sonst erster Favorit, EURUSD, erstes Symbol. */
export function pickDefaultSymbol(list: readonly SymbolInfo[], favorites: readonly string[] = []): SymbolInfo | null {
  const byName = (name: string) => list.find((s) => s.name === name);
  const gold = byName(PREFERRED_SYMBOL) ?? list.find((s) => s.name.toUpperCase().startsWith(PREFERRED_SYMBOL));
  if (gold) return gold;
  for (const f of favorites) {
    const hit = byName(f);
    if (hit) return hit;
  }
  return byName("EURUSD") ?? list[0] ?? null;
}
