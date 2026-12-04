"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/api";
import type { AlertEventItem, AlertInput, AlertItem } from "@/lib/types";

const POLL_MS = 15_000;

/** Alarme und Verlauf des Benutzers. Ausgelöst wird serverseitig; hier nur Anzeige (Polling + Refresh bei Fokus). */
export function useAlerts(enabled = true) {
  const [alerts, setAlerts] = useState<AlertItem[]>([]);
  const [events, setEvents] = useState<AlertEventItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [a, e] = await Promise.all([api.alerts(), api.alertEvents(50)]);
      setAlerts(a);
      setEvents(e);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Alarme konnten nicht geladen werden.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    void refresh();
    const timer = setInterval(() => void refresh(), POLL_MS);
    const onVisible = () => document.visibilityState === "visible" && void refresh();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [enabled, refresh]);

  const mutate = useCallback(
    async (fn: () => Promise<unknown>) => {
      setError(null);
      try {
        await fn();
        await refresh();
        return true;
      } catch (err) {
        setError(err instanceof Error ? err.message : "Fehlgeschlagen");
        return false;
      }
    },
    [refresh],
  );

  return {
    alerts,
    events,
    loading,
    error,
    refresh,
    create: (input: AlertInput) => mutate(() => api.createAlert(input)),
    setActive: (id: number, active: boolean) => mutate(() => api.updateAlert(id, { active })),
    remove: (id: number) => mutate(() => api.deleteAlert(id)),
    clearEvents: () => mutate(() => api.clearAlertEvents()),
  };
}
