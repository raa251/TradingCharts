"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { DEFAULT_THEME, sanitizeTheme, type ChartTheme } from "@/lib/chartTheme";

const SETTINGS_KEY = "chartTheme";
const LOCAL_KEY = "tc-chart-theme";
const SAVE_DEBOUNCE_MS = 600;

/**
 * Chart-Darstellung des Benutzers. Lokal sofort verfügbar (kein Aufblitzen des Standards),
 * danach mit der geräteübergreifend gespeicherten Einstellung abgeglichen.
 */
export function useChartTheme() {
  const [theme, setThemeState] = useState<ChartTheme>(DEFAULT_THEME);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(LOCAL_KEY);
      if (raw) setThemeState(sanitizeTheme(JSON.parse(raw)));
    } catch {
      /* localStorage nicht verfügbar oder defekt */
    }
    const controller = new AbortController();
    api
      .settings(controller.signal)
      .then((settings) => {
        if (controller.signal.aborted) return;
        if (settings[SETTINGS_KEY] !== undefined) setThemeState(sanitizeTheme(settings[SETTINGS_KEY]));
      })
      .catch(() => {})
      .finally(() => {
        if (!controller.signal.aborted) setLoaded(true);
      });
    return () => controller.abort();
  }, []);

  const firstSave = useRef(true);
  useEffect(() => {
    if (!loaded) return;
    if (firstSave.current) {
      firstSave.current = false;
      return;
    }
    try {
      localStorage.setItem(LOCAL_KEY, JSON.stringify(theme));
    } catch {
      /* ignorieren */
    }
    const timer = setTimeout(() => {
      api.putSetting(SETTINGS_KEY, theme).catch(() => {});
    }, SAVE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [theme, loaded]);

  const setTheme = useCallback((next: ChartTheme) => setThemeState(sanitizeTheme(next)), []);
  const reset = useCallback(() => setThemeState(DEFAULT_THEME), []);
  return { theme, setTheme, reset };
}
