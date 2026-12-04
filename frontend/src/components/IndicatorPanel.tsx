"use client";

import { useState } from "react";
import { ParamFields, describeParams } from "@/components/ParamFields";
import { api } from "@/lib/api";
import type { ActiveIndicator, IndicatorMeta } from "@/lib/types";

interface Props {
  metas: IndicatorMeta[];
  items: ActiveIndicator[];
  errors: Record<string, string>;
  busy: boolean;
  max: number;
  onAdd: (id: string) => void;
  onRemove: (uid: string) => void;
  onToggle: (uid: string) => void;
  onParams: (uid: string, params: Record<string, unknown>) => void;
  onReloaded: () => Promise<void>;
}

export function IndicatorPanel({ metas, items, errors, busy, max, onAdd, onRemove, onToggle, onParams, onReloaded }: Props) {
  const [open, setOpen] = useState<string | null>(null);
  const [issues, setIssues] = useState<{ file: string; message: string }[]>([]);
  const [reloading, setReloading] = useState(false);
  const [reloadError, setReloadError] = useState<string | null>(null);
  const byId = new Map(metas.map((m) => [m.id, m]));

  const reload = async () => {
    setReloading(true);
    setReloadError(null);
    try {
      const res = await api.reloadIndicators();
      setIssues(res.issues);
      await onReloaded();
    } catch (e) {
      setReloadError(e instanceof Error ? e.message : "Neuladen fehlgeschlagen");
    } finally {
      setReloading(false);
    }
  };

  return (
    <div className="flex flex-col gap-5" data-testid="indicator-panel">
      <section>
        <h3 className="mb-2 flex items-center justify-between text-xs font-semibold uppercase tracking-wide text-muted">
          Im Chart
          {busy && <span className="font-normal normal-case text-muted">berechne …</span>}
        </h3>
        {items.length === 0 ? (
          <p className="text-sm text-muted">Noch kein Indikator aktiv.</p>
        ) : (
          <ul className="grid gap-2">
            {items.map((item) => {
              const meta = byId.get(item.id);
              if (!meta) {
                return (
                  <li key={item.uid} className="flex items-center justify-between rounded border border-border px-3 py-2 text-sm">
                    <span className="text-down">Unbekannter Indikator „{item.id}“</span>
                    <button type="button" onClick={() => onRemove(item.uid)} className="text-xs text-muted hover:text-text">
                      Entfernen
                    </button>
                  </li>
                );
              }
              const expanded = open === item.uid;
              return (
                <li key={item.uid} className="rounded border border-border">
                  <div className="flex items-center gap-1 px-2 py-1.5">
                    <button
                      type="button"
                      onClick={() => onToggle(item.uid)}
                      aria-pressed={item.visible}
                      aria-label={item.visible ? `${meta.name} ausblenden` : `${meta.name} einblenden`}
                      className={`rounded px-2 py-1 text-xs ${item.visible ? "text-accent" : "text-muted"} hover:bg-hover`}
                    >
                      {item.visible ? "●" : "○"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setOpen(expanded ? null : item.uid)}
                      aria-expanded={expanded}
                      className="min-w-0 flex-1 truncate text-left text-sm hover:text-accent"
                    >
                      {meta.name}
                      {meta.params.length > 0 && <span className="text-muted"> ({describeParams(meta.params, item.params)})</span>}
                    </button>
                    <button
                      type="button"
                      onClick={() => onRemove(item.uid)}
                      aria-label={`${meta.name} entfernen`}
                      className="rounded px-2 py-1 text-xs text-muted hover:bg-hover hover:text-down"
                    >
                      ✕
                    </button>
                  </div>
                  {errors[item.uid] && <p className="px-3 pb-2 text-xs text-down">{errors[item.uid]}</p>}
                  {expanded && (
                    <div className="border-t border-border px-3 py-3">
                      <ParamFields
                        idPrefix={`ind-${item.uid}`}
                        params={meta.params}
                        values={item.params}
                        onChange={(values) => onParams(item.uid, values)}
                      />
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section>
        <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">Hinzufügen</h3>
        {items.length >= max && <p className="mb-2 text-xs text-warn">Maximal {max} Indikatoren gleichzeitig.</p>}
        <ul className="grid gap-1">
          {metas.map((m) => (
            <li key={m.id}>
              <button
                type="button"
                disabled={items.length >= max}
                onClick={() => onAdd(m.id)}
                className="flex w-full items-start justify-between gap-3 rounded px-3 py-2 text-left hover:bg-hover disabled:opacity-50"
              >
                <span className="min-w-0">
                  <span className="block text-sm">{m.name}</span>
                  {m.description && <span className="block text-xs text-muted">{m.description}</span>}
                </span>
                <span className="shrink-0 text-[10px] uppercase text-muted">
                  {m.source === "plugin" ? "Eigener" : m.overlay ? "Overlay" : "Panel"}
                </span>
              </button>
            </li>
          ))}
          {metas.length === 0 && <li className="text-sm text-muted">Keine Indikatoren verfügbar.</li>}
        </ul>
      </section>

      <section>
        <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">Eigene Indikatoren</h3>
        <p className="mb-2 text-xs text-muted">
          Python-Dateien im Ordner <code className="font-mono">backend/user_indicators/</code> werden hier angeboten (Vorlage: <code className="font-mono">_template.py</code>).
        </p>
        <button
          type="button"
          onClick={reload}
          disabled={reloading}
          className="rounded border border-border px-3 py-1.5 text-xs hover:bg-hover disabled:opacity-50"
        >
          {reloading ? "Lade …" : "Plugins neu laden"}
        </button>
        {reloadError && <p className="mt-2 text-xs text-down">{reloadError}</p>}
        {issues.map((i) => (
          <p key={i.file} className="mt-2 break-words text-xs text-down">
            <span className="font-mono">{i.file}</span>: {i.message}
          </p>
        ))}
      </section>
    </div>
  );
}
