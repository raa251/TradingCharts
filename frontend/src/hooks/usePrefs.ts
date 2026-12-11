"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/api";
import { DEFAULT_PREFS, sanitizePrefs, type Prefs } from "@/lib/prefs";
import { setTzMode } from "@/lib/timezone";

const KEY = "prefs";
const LOCAL = "tc-prefs";

/** Allgemeine Einstellungen: lokal sofort, danach mit den Benutzer-Einstellungen abgeglichen. */
export function usePrefs() {
  const [prefs, setPrefsState] = useState<Prefs>(DEFAULT_PREFS);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(LOCAL);
      if (raw) {
        const p = sanitizePrefs(JSON.parse(raw));
        setPrefsState(p);
        setTzMode(p.timezone);
      }
    } catch {
      /* ignorieren */
    }
    const controller = new AbortController();
    api
      .settings(controller.signal)
      .then((s) => {
        if (controller.signal.aborted || s[KEY] === undefined) return;
        const p = sanitizePrefs(s[KEY]);
        setPrefsState(p);
        setTzMode(p.timezone);
      })
      .catch(() => {});
    return () => controller.abort();
  }, []);

  const setPrefs = useCallback((next: Prefs) => {
    const clean = sanitizePrefs(next);
    setPrefsState(clean);
    setTzMode(clean.timezone);
    try {
      localStorage.setItem(LOCAL, JSON.stringify(clean));
    } catch {
      /* ignorieren */
    }
    api.putSetting(KEY, clean).catch(() => {});
  }, []);

  return { prefs, setPrefs };
}
