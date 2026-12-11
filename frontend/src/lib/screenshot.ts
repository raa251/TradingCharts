// Screenshot des Charts: wird nur lokal auf dem Endgerät gespeichert (kein Upload zum Server).
import { baseSymbol } from "./replay";
import { formatDateUnderscore, formatTime } from "./timezone";

/** Dateiname: Symbol_Datum_Uhrzeit_Timeframe (Zeit der letzten angezeigten Kerze, Anzeigezeit), z. B. XAUUSD_2026_12_11_0917_M1.png */
export function screenshotName(symbol: string, lastCandleTime: number, timeframe: string): string {
  const clean = (s: string) => s.replace(/[^A-Za-z0-9]/g, "");
  return `${clean(baseSymbol(symbol))}_${formatDateUnderscore(lastCandleTime)}_${formatTime(lastCandleTime).replace(":", "")}_${timeframe}.png`;
}

/** Speichert das Bild: auf Handys über das Teilen-Menü (u. a. "Bild sichern"), sonst als Download. */
export async function saveCanvas(canvas: HTMLCanvasElement, filename: string): Promise<void> {
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("Screenshot konnte nicht erzeugt werden");
  const file = new File([blob], filename, { type: "image/png" });
  const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean };
  const touch = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
  if (touch && nav.share && nav.canShare?.({ files: [file] })) {
    try {
      await nav.share({ files: [file], title: filename });
      return;
    } catch (e) {
      if ((e as Error).name === "AbortError") return; // vom Benutzer abgebrochen
      // sonst: Download versuchen
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
