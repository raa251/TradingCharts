import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { IndicatorPanel } from "./IndicatorPanel";
import type { ActiveIndicator, IndicatorMeta } from "@/lib/types";

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return { ...actual, api: { reloadIndicators: vi.fn(() => Promise.resolve({ indicators: [], issues: [{ file: "kaputt.py", message: "SyntaxError" }] })) } };
});

const metas: IndicatorMeta[] = [
  {
    id: "ema",
    name: "Exponential Moving Average",
    description: "EMA",
    overlay: true,
    source: "builtin",
    params: [{ name: "period", type: "int", default: 50, min: 1, max: 1000, label: "Periode" }],
  },
  { id: "mine", name: "Mein Indikator", description: "", overlay: false, source: "plugin", params: [] },
];

function setup(items: ActiveIndicator[] = [], extra: Partial<React.ComponentProps<typeof IndicatorPanel>> = {}) {
  const handlers = { onAdd: vi.fn(), onRemove: vi.fn(), onToggle: vi.fn(), onParams: vi.fn(), onReloaded: vi.fn(() => Promise.resolve()) };
  render(<IndicatorPanel metas={metas} items={items} errors={{}} busy={false} max={3} {...handlers} {...extra} />);
  return handlers;
}

describe("<IndicatorPanel />", () => {
  it("bietet Indikatoren zum Hinzufügen an und kennzeichnet eigene", () => {
    const h = setup();
    expect(screen.getByText("Noch kein Indikator aktiv.")).toBeTruthy();
    expect(screen.getByText("Eigener")).toBeTruthy();
    fireEvent.click(screen.getByText("Exponential Moving Average"));
    expect(h.onAdd).toHaveBeenCalledWith("ema");
  });

  it("zeigt aktive Indikatoren mit Parametern, schaltet sichtbar und entfernt", () => {
    const h = setup([{ uid: "u1", id: "ema", params: { period: 20 }, visible: true }]);
    expect(screen.getByText(/\(20\)/)).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Exponential Moving Average ausblenden"));
    expect(h.onToggle).toHaveBeenCalledWith("u1");
    fireEvent.click(screen.getByLabelText("Exponential Moving Average entfernen"));
    expect(h.onRemove).toHaveBeenCalledWith("u1");
  });

  it("ändert Parameter über das aufklappbare Formular", () => {
    const h = setup([{ uid: "u1", id: "ema", params: { period: 20 }, visible: true }]);
    fireEvent.click(screen.getByText(/Exponential Moving Average/, { selector: "button" }));
    fireEvent.change(screen.getByLabelText("Periode"), { target: { value: "34" } });
    expect(h.onParams).toHaveBeenCalledWith("u1", { period: 34 });
  });

  it("begrenzt die Anzahl aktiver Indikatoren", () => {
    const items = [1, 2, 3].map((n) => ({ uid: `u${n}`, id: "ema", params: {}, visible: true }));
    const h = setup(items);
    expect(screen.getByText(/Maximal 3/)).toBeTruthy();
    fireEvent.click(screen.getByText("Mein Indikator"));
    expect(h.onAdd).not.toHaveBeenCalled();
  });

  it("zeigt Berechnungsfehler und entfernt unbekannte Indikatoren", () => {
    const h = setup(
      [
        { uid: "u1", id: "ema", params: {}, visible: true },
        { uid: "u2", id: "geloescht", params: {}, visible: true },
      ],
      { errors: { u1: "Indikator fehlgeschlagen" } },
    );
    expect(screen.getByText("Indikator fehlgeschlagen")).toBeTruthy();
    fireEvent.click(screen.getByText("Entfernen"));
    expect(h.onRemove).toHaveBeenCalledWith("u2");
  });

  it("lädt Plugins neu und zeigt Ladefehler", async () => {
    const h = setup();
    fireEvent.click(screen.getByText("Plugins neu laden"));
    expect(await screen.findByText("SyntaxError", { exact: false })).toBeTruthy();
    expect(h.onReloaded).toHaveBeenCalled();
  });
});
