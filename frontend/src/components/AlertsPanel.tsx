"use client";

import { useMemo, useState } from "react";
import { ParamFields } from "@/components/ParamFields";
import { useAlerts } from "@/hooks/useAlerts";
import { usePush } from "@/hooks/usePush";
import { buildAlertInput, defaultParams, describeAlert, emptyDraft, toggleTimeframe, type AlertDraft } from "@/lib/alertForm";
import { api } from "@/lib/api";
import { TIMEFRAMES, type IndicatorMeta, type SignalKind, type Timeframe } from "@/lib/types";

interface Props {
  symbol: string | null;
  timeframe: Timeframe;
  lastPrice: number | null;
}

type Tab = "alerts" | "history" | "push";

const field = "w-full rounded border border-border bg-bg px-2 py-1.5 text-base outline-none focus:border-accent md:text-sm";
const chip = (on: boolean) =>
  `rounded border px-2 py-1 text-xs ${on ? "border-accent bg-accent/20 text-fg" : "border-border text-muted hover:text-fg"}`;

function fmtTime(ts: number): string {
  return new Date(ts * 1000).toLocaleString("de-DE", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
}

export function AlertsPanel({ symbol, timeframe, lastPrice }: Props) {
  const [tab, setTab] = useState<Tab>("alerts");
  const { alerts, events, loading, error, create, setActive, remove, clearEvents } = useAlerts();
  const push = usePush();
  const [metas, setMetas] = useState<IndicatorMeta[]>([]);
  const [draft, setDraft] = useState<AlertDraft | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const openForm = async () => {
    setFormError(null);
    const d = emptyDraft(symbol ?? "", timeframe);
    if (lastPrice) d.price = String(lastPrice);
    setDraft(d);
    if (metas.length === 0) {
      try {
        setMetas(await api.indicators());
      } catch {
        /* Preisalarme gehen trotzdem */
      }
    }
  };

  const meta = useMemo(() => metas.find((m) => m.id === draft?.indicatorId), [metas, draft?.indicatorId]);
  const patch = (p: Partial<AlertDraft>) => setDraft((d) => (d ? { ...d, ...p } : d));

  const submit = async () => {
    if (!draft) return;
    const r = buildAlertInput(draft);
    if (!r.ok) return setFormError(r.error);
    if (await create(r.input)) setDraft(null);
  };

  const toggleSignal = (s: SignalKind) =>
    patch({ signals: draft!.signals.includes(s) ? draft!.signals.filter((x) => x !== s) : [...draft!.signals, s] });

  return (
    <div className="flex h-full flex-col text-sm">
      <div role="tablist" className="flex border-b border-border">
        {(
          [
            ["alerts", "Alarme"],
            ["history", "Verlauf"],
            ["push", "Push"],
          ] as const
        ).map(([id, label]) => (
          <button key={id} role="tab" aria-selected={tab === id} onClick={() => setTab(id)} className={`flex-1 px-3 py-2 ${tab === id ? "border-b-2 border-accent text-fg" : "text-muted"}`}>
            {label}
          </button>
        ))}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {error && <p role="alert" className="mb-2 text-xs text-down">{error}</p>}

        {tab === "alerts" && (
          <>
            {!draft && (
              <button onClick={openForm} disabled={!symbol} className="mb-3 w-full rounded bg-accent px-3 py-2 font-medium text-white disabled:opacity-50">
                + Neuer Alarm
              </button>
            )}
            {draft && (
              <form
                className="mb-3 grid gap-3 rounded border border-border p-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  void submit();
                }}
              >
                <div className="flex gap-2">
                  {(["price", "indicator"] as const).map((t) => (
                    <button type="button" key={t} className={chip(draft.type === t)} onClick={() => patch({ type: t })}>
                      {t === "price" ? "Preis" : "Indikator"}
                    </button>
                  ))}
                </div>
                <input aria-label="Name" placeholder={`Name (optional) · ${draft.symbol}`} value={draft.name} onChange={(e) => patch({ name: e.target.value })} className={field} />

                {draft.type === "price" ? (
                  <div className="grid grid-cols-2 gap-2">
                    <select aria-label="Richtung" value={draft.direction} onChange={(e) => patch({ direction: e.target.value as "above" | "below" })} className={field}>
                      <option value="above">steigt über</option>
                      <option value="below">fällt unter</option>
                    </select>
                    <input aria-label="Preis" inputMode="decimal" value={draft.price} onChange={(e) => patch({ price: e.target.value })} className={field} />
                  </div>
                ) : (
                  <>
                    <select
                      aria-label="Indikator"
                      value={draft.indicatorId}
                      onChange={(e) => patch({ indicatorId: e.target.value, params: defaultParams(metas.find((m) => m.id === e.target.value)) })}
                      className={field}
                    >
                      <option value="">Indikator wählen…</option>
                      {metas.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.name}
                        </option>
                      ))}
                    </select>
                    {meta && <ParamFields idPrefix="alert" params={meta.params} values={draft.params} onChange={(params) => patch({ params })} />}
                    <div>
                      <p className="mb-1 text-xs text-muted">Timeframes (bis 4, jeder wird einzeln geprüft)</p>
                      <div className="flex flex-wrap gap-1">
                        {TIMEFRAMES.map((tf) => (
                          <button type="button" key={tf} className={chip(draft.timeframes.includes(tf))} onClick={() => patch({ timeframes: toggleTimeframe(draft.timeframes, tf, TIMEFRAMES) })}>
                            {tf}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div>
                      <p className="mb-1 text-xs text-muted">Signale</p>
                      <div className="flex gap-1">
                        {(["buy", "sell", "info"] as const).map((s) => (
                          <button type="button" key={s} className={chip(draft.signals.includes(s))} onClick={() => toggleSignal(s)}>
                            {s === "buy" ? "Kauf" : s === "sell" ? "Verkauf" : "Info"}
                          </button>
                        ))}
                      </div>
                    </div>
                  </>
                )}

                <div className="grid grid-cols-2 gap-2">
                  <select aria-label="Wiederholung" value={draft.repeat} onChange={(e) => patch({ repeat: e.target.value as "once" | "every" })} className={field}>
                    <option value="once">Einmalig</option>
                    <option value="every">Jedes Mal</option>
                  </select>
                  {draft.repeat === "every" && (
                    <input aria-label="Pause in Minuten" type="number" min={0} value={draft.cooldownMin} onChange={(e) => patch({ cooldownMin: Number(e.target.value) })} className={field} />
                  )}
                </div>
                {formError && <p role="alert" className="text-xs text-down">{formError}</p>}
                <div className="flex gap-2">
                  <button type="submit" className="flex-1 rounded bg-accent px-3 py-2 font-medium text-white">
                    Speichern
                  </button>
                  <button type="button" onClick={() => setDraft(null)} className="rounded border border-border px-3 py-2">
                    Abbrechen
                  </button>
                </div>
              </form>
            )}

            {loading ? (
              <p className="text-muted">Lade…</p>
            ) : alerts.length === 0 ? (
              <p className="text-muted">Noch keine Alarme.</p>
            ) : (
              <ul className="grid gap-2">
                {alerts.map((a) => (
                  <li key={a.id} className={`rounded border border-border p-2 ${a.active ? "" : "opacity-60"}`}>
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="truncate font-medium">{a.name}</p>
                        <p className="text-xs text-muted">{describeAlert(a, metas)}</p>
                        <p className="text-xs text-muted">
                          {a.repeat === "once" ? "einmalig" : "wiederholt"} · {a.trigger_count}× ausgelöst
                        </p>
                      </div>
                      <div className="flex shrink-0 gap-1">
                        <button onClick={() => setActive(a.id, !a.active)} className={chip(a.active)} aria-label={a.active ? "Pausieren" : "Aktivieren"}>
                          {a.active ? "Aktiv" : "Pausiert"}
                        </button>
                        <button onClick={() => remove(a.id)} className="rounded border border-border px-2 py-1 text-xs text-down" aria-label={`Alarm ${a.name} löschen`}>
                          ✕
                        </button>
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}

        {tab === "history" && (
          <>
            {events.length > 0 && (
              <button onClick={clearEvents} className="mb-2 text-xs text-muted underline">
                Verlauf leeren
              </button>
            )}
            {events.length === 0 ? (
              <p className="text-muted">Noch nichts ausgelöst.</p>
            ) : (
              <ul className="grid gap-2">
                {events.map((e) => (
                  <li key={e.id} className="rounded border border-border p-2">
                    <p className="text-xs text-muted">
                      {fmtTime(e.triggered_at)} · {e.symbol}
                      {e.timeframe ? ` · ${e.timeframe}` : ""}
                    </p>
                    <p>{e.message}</p>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}

        {tab === "push" && (
          <div className="grid gap-3">
            {!push.config?.enabled && <p className="text-muted">Web-Push ist auf dem Server nicht aktiviert.</p>}
            {!push.support.supported && (
              <p className="text-xs text-muted">
                {push.support.reason === "insecure" && "Push braucht HTTPS (z. B. über Tailscale Serve). Über http://IP ist es nicht möglich."}
                {push.support.reason === "ios-install" && "Auf dem iPhone: In Safari „Teilen → Zum Home-Bildschirm“ wählen und die App von dort öffnen."}
                {push.support.reason === "unsupported" && "Dieser Browser unterstützt kein Web-Push."}
              </p>
            )}
            {push.support.supported && push.config?.enabled && (
              <>
                <p>
                  Dieses Gerät: <strong>{push.subscribed ? "empfängt Push" : "nicht angemeldet"}</strong>
                  {push.permission === "denied" && " (im Browser blockiert)"}
                </p>
                <p className="text-xs text-muted">Angemeldete Geräte insgesamt: {push.config.devices}</p>
                <div className="flex gap-2">
                  {push.subscribed ? (
                    <button disabled={push.busy} onClick={push.disable} className="rounded border border-border px-3 py-2">
                      Auf diesem Gerät deaktivieren
                    </button>
                  ) : (
                    <button disabled={push.busy} onClick={push.enable} className="rounded bg-accent px-3 py-2 font-medium text-white">
                      Push aktivieren
                    </button>
                  )}
                  <button disabled={push.busy || push.config.devices === 0} onClick={push.test} className="rounded border border-border px-3 py-2">
                    Test senden
                  </button>
                </div>
              </>
            )}
            {push.error && <p role="alert" className="text-xs text-down">{push.error}</p>}
            {push.testResult && <p className="text-xs text-up">{push.testResult}</p>}
          </div>
        )}
      </div>
    </div>
  );
}
