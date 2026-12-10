"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/api";
import { DEFAULT_ACCOUNT, sanitizeAccount, type Account } from "@/lib/risk";

const KEY = "riskAccount";
const LOCAL = "tc-risk-account";

/** Kontostand/Risiko für den Positionsrechner: lokal sofort, danach mit den Benutzer-Einstellungen abgeglichen. */
export function useRiskAccount() {
  const [account, setAccountState] = useState<Account>(DEFAULT_ACCOUNT);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(LOCAL);
      if (raw) setAccountState(sanitizeAccount(JSON.parse(raw)));
    } catch {
      /* ignorieren */
    }
    const controller = new AbortController();
    api
      .settings(controller.signal)
      .then((s) => {
        if (!controller.signal.aborted && s[KEY] !== undefined) setAccountState(sanitizeAccount(s[KEY]));
      })
      .catch(() => {});
    return () => controller.abort();
  }, []);

  const setAccount = useCallback((next: Account) => {
    const clean = sanitizeAccount(next);
    setAccountState(clean);
    try {
      localStorage.setItem(LOCAL, JSON.stringify(clean));
    } catch {
      /* ignorieren */
    }
    api.putSetting(KEY, clean).catch(() => {});
  }, []);

  return { account, setAccount };
}
