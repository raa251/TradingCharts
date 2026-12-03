const DEV_API_PORT = 8000;
const DEV_FRONTEND_PORT = "3000";

/**
 * Basis-URL des Backends.
 * - `NEXT_PUBLIC_API_URL` hat Vorrang.
 * - Läuft die Seite auf dem Next-Port 3000 (Entwicklung / LAN ohne Proxy), liegt das Backend auf demselben Host, Port 8000.
 * - Sonst (Betrieb hinter Tailscale Serve o. ä.) laufen Frontend und API unter derselben Origin.
 */
export function apiBaseUrl(): string {
  const fromEnv = process.env.NEXT_PUBLIC_API_URL;
  if (fromEnv) return fromEnv.replace(/\/$/, "");
  if (typeof window !== "undefined") {
    const { protocol, hostname, port, origin } = window.location;
    return port === DEV_FRONTEND_PORT ? `${protocol}//${hostname}:${DEV_API_PORT}` : origin;
  }
  return `http://localhost:${DEV_API_PORT}`;
}

export function wsUrl(path: string, params: Record<string, string> = {}): string {
  const url = new URL(apiBaseUrl());
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.pathname = path;
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return url.toString();
}
