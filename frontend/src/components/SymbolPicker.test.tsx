import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SymbolPicker } from "./SymbolPicker";
import { api } from "@/lib/api";

vi.mock("@/lib/api", () => ({ api: { symbols: vi.fn() } }));

const sym = (name: string) => ({ name, description: `${name} desc` }) as never;

describe("SymbolPicker Favoriten", () => {
  beforeEach(() => {
    vi.mocked(api.symbols).mockResolvedValue([sym("AUDUSD"), sym("EURUSD"), sym("XAUUSD")]);
  });

  it("zeigt Favoriten zuerst und schaltet per Stern, ohne das Symbol zu wählen", async () => {
    const onSelect = vi.fn();
    const onToggle = vi.fn();
    render(<SymbolPicker value="EURUSD" enabled onSelect={onSelect} favorites={["XAUUSD"]} onToggleFavorite={onToggle} />);
    fireEvent.click(screen.getByTestId("symbol-button"));
    await waitFor(() => expect(screen.getAllByRole("option")).toHaveLength(3));
    expect(screen.getAllByRole("option")[0].textContent).toContain("XAUUSD");

    fireEvent.click(screen.getByLabelText("AUDUSD zu Favoriten"));
    expect(onToggle).toHaveBeenCalledWith("AUDUSD");
    expect(onSelect).not.toHaveBeenCalled();
  });
});
