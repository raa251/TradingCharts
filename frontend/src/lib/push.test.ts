import { afterEach, describe, expect, it, vi } from "vitest";
import { pushSupport, urlBase64ToUint8Array } from "./push";

describe("urlBase64ToUint8Array", () => {
  it("wandelt base64url (ohne Padding) in Bytes um", () => {
    // "BPk-_w" = 04 f9 3e ff
    expect(Array.from(urlBase64ToUint8Array("BPk-_w"))).toEqual([0x04, 0xf9, 0x3e, 0xff]);
  });

  it("verarbeitet einen 65-Byte-VAPID-Schlüssel", () => {
    const bytes = new Uint8Array(65).map((_, i) => (i === 0 ? 4 : i * 3));
    const b64url = btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    expect(Array.from(urlBase64ToUint8Array(b64url))).toEqual(Array.from(bytes));
  });
});

describe("pushSupport", () => {
  afterEach(() => vi.unstubAllGlobals());

  const stub = (opts: { secure?: boolean; ua?: string; standalone?: boolean; full?: boolean }) => {
    vi.stubGlobal("isSecureContext", opts.secure ?? true);
    vi.stubGlobal("navigator", {
      userAgent: opts.ua ?? "Mozilla/5.0 (Linux; Android 14) Chrome/120",
      maxTouchPoints: 5,
      standalone: opts.standalone,
      ...(opts.full === false ? {} : { serviceWorker: {} }),
    });
    vi.stubGlobal("matchMedia", () => ({ matches: opts.standalone === true }));
    if (opts.full !== false) {
      vi.stubGlobal("PushManager", class {});
      vi.stubGlobal("Notification", class {});
    } else {
      vi.stubGlobal("PushManager", undefined);
      delete (window as unknown as Record<string, unknown>).PushManager;
    }
  };

  it("Android/Desktop-Chrome mit HTTPS: unterstützt", () => {
    stub({});
    expect(pushSupport()).toEqual({ supported: true });
  });

  it("ohne HTTPS: nicht unterstützt (insecure)", () => {
    stub({ secure: false });
    expect(pushSupport()).toEqual({ supported: false, reason: "insecure" });
  });

  it("iPhone im Browser: erst zum Home-Bildschirm hinzufügen", () => {
    stub({ ua: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Safari/605" });
    expect(pushSupport()).toEqual({ supported: false, reason: "ios-install" });
  });

  it("iPhone als installierte Web-App: unterstützt", () => {
    stub({ ua: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Safari/605", standalone: true });
    expect(pushSupport()).toEqual({ supported: true });
  });

  it("Browser ohne Push-API: nicht unterstützt", () => {
    stub({ full: false });
    expect(pushSupport()).toEqual({ supported: false, reason: "unsupported" });
  });
});
