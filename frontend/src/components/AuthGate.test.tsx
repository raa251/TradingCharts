import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthGate } from "./AuthGate";
import { ApiError, UNAUTHORIZED_EVENT, api } from "@/lib/api";

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return { ...actual, api: { me: vi.fn(), login: vi.fn(), logout: vi.fn(() => Promise.resolve()) } };
});

const me = { username: "raaa", auth_enabled: true };
const mocked = api as unknown as { me: ReturnType<typeof vi.fn>; login: ReturnType<typeof vi.fn>; logout: ReturnType<typeof vi.fn> };

function renderGate() {
  return render(<AuthGate>{({ me: m, logout }) => <button onClick={logout}>App für {m.username}</button>}</AuthGate>);
}

beforeEach(() => {
  mocked.me.mockReset();
  mocked.login.mockReset();
  mocked.logout.mockClear();
});

describe("<AuthGate />", () => {
  it("zeigt die App bei gültiger Sitzung", async () => {
    mocked.me.mockResolvedValue(me);
    renderGate();
    expect(await screen.findByText("App für raaa")).toBeTruthy();
  });

  it("zeigt die Anmeldung bei 401 und meldet danach an", async () => {
    mocked.me.mockRejectedValue(new ApiError(401, "unauthorized", "Nicht angemeldet"));
    mocked.login.mockResolvedValue(me);
    renderGate();

    const user = await screen.findByLabelText("Benutzername");
    fireEvent.change(user, { target: { value: " raaa " } });
    fireEvent.change(screen.getByLabelText("Passwort"), { target: { value: "geheim" } });
    fireEvent.click(screen.getByRole("button", { name: "Anmelden" }));

    expect(await screen.findByText("App für raaa")).toBeTruthy();
    expect(mocked.login).toHaveBeenCalledWith("raaa", "geheim"); // Benutzername getrimmt
  });

  it("zeigt Login-Fehler und leert das Passwort", async () => {
    mocked.me.mockRejectedValue(new ApiError(401, "unauthorized", "x"));
    mocked.login.mockRejectedValue(new ApiError(401, "invalid_credentials", "Benutzername oder Passwort falsch"));
    renderGate();
    fireEvent.change(await screen.findByLabelText("Benutzername"), { target: { value: "raaa" } });
    fireEvent.change(screen.getByLabelText("Passwort"), { target: { value: "falsch" } });
    fireEvent.click(screen.getByRole("button", { name: "Anmelden" }));

    expect((await screen.findByRole("alert")).textContent).toContain("falsch");
    expect((screen.getByLabelText("Passwort") as HTMLInputElement).value).toBe("");
  });

  it("zeigt bei nicht erreichbarem Backend einen Wiederholen-Button statt der Anmeldung", async () => {
    mocked.me.mockRejectedValueOnce(new ApiError(0, "network", "Backend nicht erreichbar")).mockResolvedValue(me);
    renderGate();
    fireEvent.click(await screen.findByRole("button", { name: "Erneut versuchen" }));
    expect(await screen.findByText("App für raaa")).toBeTruthy();
  });

  it("wechselt bei abgelaufener Sitzung zur Anmeldung", async () => {
    mocked.me.mockResolvedValue(me);
    renderGate();
    await screen.findByText("App für raaa");
    act(() => {
      window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
    });
    await waitFor(() => expect(screen.getByLabelText("Benutzername")).toBeTruthy());
  });

  it("Abmelden ruft die API und zeigt die Anmeldung", async () => {
    mocked.me.mockResolvedValue(me);
    renderGate();
    fireEvent.click(await screen.findByText("App für raaa"));
    expect(mocked.logout).toHaveBeenCalled();
    expect(await screen.findByLabelText("Benutzername")).toBeTruthy();
  });
});
