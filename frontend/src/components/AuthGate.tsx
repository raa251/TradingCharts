"use client";

import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { ApiError, UNAUTHORIZED_EVENT, api } from "@/lib/api";
import type { Me } from "@/lib/types";

type State =
  | { kind: "loading" }
  | { kind: "login" }
  | { kind: "offline"; message: string }
  | { kind: "ready"; me: Me };

interface Props {
  children: (session: { me: Me; logout: () => void }) => ReactNode;
}

/** Zeigt die Anmeldung, bis eine gültige Sitzung besteht. Danach die App. */
export function AuthGate({ children }: Props) {
  const [state, setState] = useState<State>({ kind: "loading" });

  const check = useCallback(async (signal?: AbortSignal) => {
    setState({ kind: "loading" });
    try {
      const me = await api.me(signal);
      setState({ kind: "ready", me });
    } catch (error) {
      if (signal?.aborted) return;
      if (error instanceof ApiError && error.status === 401) setState({ kind: "login" });
      else setState({ kind: "offline", message: error instanceof Error ? error.message : "Backend nicht erreichbar" });
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void check(controller.signal);
    return () => controller.abort();
  }, [check]);

  // Sitzung abgelaufen oder abgemeldet (API-Antwort 401 / WebSocket-Code 4401)
  useEffect(() => {
    const onUnauthorized = () => setState((s) => (s.kind === "ready" ? { kind: "login" } : s));
    window.addEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
  }, []);

  const logout = useCallback(() => {
    api.logout().catch(() => {});
    setState({ kind: "login" });
  }, []);

  if (state.kind === "ready") return <>{children({ me: state.me, logout })}</>;

  if (state.kind === "login") return <LoginForm onSuccess={(me) => setState({ kind: "ready", me })} />;

  return (
    <Centered>
      {state.kind === "loading" ? (
        <p className="text-sm text-muted">Lade …</p>
      ) : (
        <div className="text-center">
          <p className="text-sm font-medium">Backend nicht erreichbar</p>
          <p className="mt-1 text-xs text-muted">{state.message}</p>
          <button
            type="button"
            onClick={() => void check()}
            className="mt-4 rounded bg-accent px-4 py-2 text-sm font-medium text-white"
          >
            Erneut versuchen
          </button>
        </div>
      )}
    </Centered>
  );
}

function Centered({ children }: { children: ReactNode }) {
  return <div className="flex h-dvh items-center justify-center p-4">{children}</div>;
}

export function LoginForm({ onSuccess }: { onSuccess: (me: Me) => void }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      onSuccess(await api.login(username.trim(), password));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Anmeldung fehlgeschlagen");
      setPassword("");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Centered>
      <form onSubmit={submit} className="w-full max-w-sm rounded-lg border border-border bg-panel p-6 shadow-xl" aria-label="Anmeldung">
        <h1 className="mb-1 text-lg font-bold text-accent">TradingCharts</h1>
        <p className="mb-5 text-xs text-muted">Bitte anmelden</p>

        <label className="mb-1 block text-xs text-muted" htmlFor="username">
          Benutzername
        </label>
        <input
          id="username"
          name="username"
          autoComplete="username"
          autoCapitalize="none"
          autoCorrect="off"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          required
          autoFocus
          className="mb-4 w-full rounded border border-border bg-bg px-3 py-2 text-base outline-none focus:border-accent"
        />

        <label className="mb-1 block text-xs text-muted" htmlFor="password">
          Passwort
        </label>
        <input
          id="password"
          name="password"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
          className="mb-4 w-full rounded border border-border bg-bg px-3 py-2 text-base outline-none focus:border-accent"
        />

        {error && (
          <p role="alert" className="mb-4 text-sm text-down">
            {error}
          </p>
        )}

        <button
          type="submit"
          disabled={busy || !username || !password}
          className="w-full rounded bg-accent px-4 py-2.5 text-sm font-medium text-white disabled:opacity-50"
        >
          {busy ? "Anmelden …" : "Anmelden"}
        </button>
      </form>
    </Centered>
  );
}
