"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/api";
import { currentSubscription, disablePush, enablePush, pushSupport, registerServiceWorker, type PushSupport } from "@/lib/push";
import type { PushConfig } from "@/lib/types";

export interface PushState {
  support: PushSupport;
  /** Dieses Gerät empfängt Push */
  subscribed: boolean;
  permission: NotificationPermission | "unsupported";
  config: PushConfig | null;
  busy: boolean;
  error: string | null;
  testResult: string | null;
  enable: () => Promise<void>;
  disable: () => Promise<void>;
  test: () => Promise<void>;
}

export function usePush(): PushState {
  const [support, setSupport] = useState<PushSupport>({ supported: false, reason: "unsupported" });
  const [subscribed, setSubscribed] = useState(false);
  const [permission, setPermission] = useState<NotificationPermission | "unsupported">("unsupported");
  const [config, setConfig] = useState<PushConfig | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const s = pushSupport();
    setSupport(s);
    setPermission(typeof Notification !== "undefined" ? Notification.permission : "unsupported");
    try {
      setConfig(await api.pushConfig());
    } catch {
      setConfig(null);
    }
    if (s.supported) {
      try {
        setSubscribed((await currentSubscription()) !== null);
      } catch {
        setSubscribed(false);
      }
    }
  }, []);

  useEffect(() => {
    void refresh();
    // Der Service Worker wird früh registriert, damit Push auch ohne geöffnete Einstellungen ankommt.
    if (pushSupport().supported) registerServiceWorker().catch(() => {});
  }, [refresh]);

  const run = useCallback(
    async (fn: () => Promise<void>) => {
      setBusy(true);
      setError(null);
      setTestResult(null);
      try {
        await fn();
      } catch (e) {
        setError(e instanceof Error ? e.message : "Fehlgeschlagen");
      } finally {
        await refresh();
        setBusy(false);
      }
    },
    [refresh],
  );

  const enable = useCallback(
    () =>
      run(async () => {
        const key = config?.public_key;
        if (!key) throw new Error("Der Server hat Web-Push nicht aktiviert.");
        await enablePush(key);
      }),
    [run, config],
  );

  const disable = useCallback(() => run(disablePush), [run]);

  const test = useCallback(
    () =>
      run(async () => {
        const res = await api.pushTest();
        setTestResult(
          res.sent > 0
            ? `Testnachricht an ${res.sent} Gerät${res.sent === 1 ? "" : "e"} gesendet.`
            : "Kein Gerät erreicht. Bitte Push auf diesem Gerät aktivieren.",
        );
      }),
    [run],
  );

  return { support, subscribed, permission, config, busy, error, testResult, enable, disable, test };
}
