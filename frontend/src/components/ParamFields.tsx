"use client";

import { TIMEFRAMES, type IndicatorParam } from "@/lib/types";

interface Props {
  params: IndicatorParam[];
  values: Record<string, unknown>;
  onChange: (values: Record<string, unknown>) => void;
  idPrefix: string;
}

const inputClass = "w-full rounded border border-border bg-bg px-2 py-1.5 text-base outline-none focus:border-accent md:text-sm";

/** Formular für Indikator-Parameter (Zahl, Ja/Nein, Timeframe, Text), erzeugt aus den Metadaten des Backends. */
export function ParamFields({ params, values, onChange, idPrefix }: Props) {
  if (params.length === 0) return <p className="text-xs text-muted">Keine Parameter.</p>;
  const set = (name: string, value: unknown) => onChange({ ...values, [name]: value });

  return (
    <div className="grid gap-2">
      {params.map((p) => {
        const id = `${idPrefix}-${p.name}`;
        const label = p.label ?? p.name;
        const value = values[p.name] ?? p.default;
        return (
          <div key={p.name} className="grid grid-cols-[7rem_1fr] items-center gap-2">
            <label htmlFor={id} className="text-xs text-muted">
              {label}
            </label>
            {p.type === "bool" ? (
              <input id={id} type="checkbox" checked={Boolean(value)} onChange={(e) => set(p.name, e.target.checked)} className="h-4 w-4 justify-self-start" />
            ) : p.type === "color" ? (
              <input id={id} type="color" value={String(value)} onChange={(e) => set(p.name, e.target.value)} className="h-7 w-14 cursor-pointer justify-self-start rounded border border-border bg-bg" />
            ) : p.type === "timeframe" ? (
              <select id={id} value={String(value)} onChange={(e) => set(p.name, e.target.value)} className={inputClass}>
                {TIMEFRAMES.map((tf) => (
                  <option key={tf} value={tf}>
                    {tf}
                  </option>
                ))}
              </select>
            ) : p.type === "int" || p.type === "float" ? (
              <input
                id={id}
                type="number"
                inputMode="decimal"
                step={p.type === "int" ? 1 : "any"}
                min={p.min ?? undefined}
                max={p.max ?? undefined}
                value={value === undefined || value === null ? "" : String(value)}
                onChange={(e) => {
                  const raw = e.target.value;
                  if (raw === "") return set(p.name, p.default);
                  const n = p.type === "int" ? Math.trunc(Number(raw)) : Number(raw);
                  if (Number.isFinite(n)) set(p.name, n);
                }}
                className={inputClass}
              />
            ) : (
              <input id={id} type="text" value={String(value ?? "")} onChange={(e) => set(p.name, e.target.value)} className={inputClass} />
            )}
          </div>
        );
      })}
    </div>
  );
}

export function describeParams(params: IndicatorParam[], values: Record<string, unknown>): string {
  return params.map((p) => String(values[p.name] ?? p.default)).join(", ");
}
