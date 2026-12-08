/** Darstellung des Charts (Kerzenfarben, Hintergrund, Gitter). Wird pro Benutzer gespeichert. */
export interface ChartTheme {
  upColor: string;
  downColor: string;
  borderUpColor: string;
  borderDownColor: string;
  wickUpColor: string;
  wickDownColor: string;
  background: string;
  gridColor: string;
  textColor: string;
  borderColor: string;
  gridVisible: boolean;
}

export const DEFAULT_THEME: ChartTheme = {
  upColor: "#26a69a",
  downColor: "#ef5350",
  borderUpColor: "#26a69a",
  borderDownColor: "#ef5350",
  wickUpColor: "#26a69a",
  wickDownColor: "#ef5350",
  background: "#131722",
  gridColor: "#1e222d",
  textColor: "#d1d4dc",
  borderColor: "#2a2e39",
  gridVisible: true,
};

export interface ThemePreset {
  id: string;
  name: string;
  theme: ChartTheme;
}

const candles = (up: string, down: string) => ({
  upColor: up,
  downColor: down,
  borderUpColor: up,
  borderDownColor: down,
  wickUpColor: up,
  wickDownColor: down,
});

export const THEME_PRESETS: ThemePreset[] = [
  { id: "dark", name: "Dunkel", theme: DEFAULT_THEME },
  {
    id: "light",
    name: "Hell",
    theme: {
      ...DEFAULT_THEME,
      ...candles("#089981", "#f23645"),
      background: "#ffffff",
      gridColor: "#e0e3eb",
      textColor: "#131722",
      borderColor: "#d1d4dc",
    },
  },
  {
    id: "black",
    name: "Schwarz",
    theme: {
      ...DEFAULT_THEME,
      ...candles("#00e676", "#ff1744"),
      background: "#000000",
      gridColor: "#161616",
      textColor: "#c8c8c8",
      borderColor: "#262626",
    },
  },
  {
    id: "blue",
    name: "Blau/Grau",
    theme: {
      ...DEFAULT_THEME,
      ...candles("#2962ff", "#9598a1"),
      background: "#0f1520",
      gridColor: "#1a2233",
      borderColor: "#26314a",
    },
  },
];

const HEX = /^#[0-9a-f]{6}$/i;
const COLOR_KEYS = [
  "upColor",
  "downColor",
  "borderUpColor",
  "borderDownColor",
  "wickUpColor",
  "wickDownColor",
  "background",
  "gridColor",
  "textColor",
  "borderColor",
] as const;

/** Prüft gespeicherte Werte (nur #rrggbb), fehlende/ungültige fallen auf den Standard zurück. */
export function sanitizeTheme(value: unknown): ChartTheme {
  const out: ChartTheme = { ...DEFAULT_THEME };
  if (!value || typeof value !== "object") return out;
  const src = value as Record<string, unknown>;
  for (const key of COLOR_KEYS) {
    const v = src[key];
    if (typeof v === "string" && HEX.test(v)) out[key] = v.toLowerCase();
  }
  if (typeof src.gridVisible === "boolean") out.gridVisible = src.gridVisible;
  return out;
}

/** Kerzenfarbe setzen und Rand/Docht gleich mitziehen (der häufigste Fall). */
export function withCandleColors(theme: ChartTheme, up: string, down: string): ChartTheme {
  return { ...theme, ...candles(up, down) };
}

export function sameTheme(a: ChartTheme, b: ChartTheme): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
