import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { VersionInfo } from "./VersionInfo";
import { api } from "@/lib/api";

const server = {
  version: "0.1.0",
  commit: "abc1234",
  commit_date: "2026-12-17T13:00:33+01:00",
  dirty: false,
};

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("VersionInfo", () => {
  it("zeigt Oberfläche und Server und warnt bei unterschiedlichem Stand", async () => {
    vi.stubEnv("NEXT_PUBLIC_BUILD_COMMIT", "def5678");
    vi.spyOn(api, "version").mockResolvedValue(server);
    render(<VersionInfo />);
    expect(await screen.findByText(/Server: abc1234/)).toBeTruthy();
    expect(screen.getByText(/Oberfläche: def5678/)).toBeTruthy();
    expect(screen.getByText(/verschiedenem Stand/)).toBeTruthy();
  });

  it("warnt nicht bei gleichem Stand", async () => {
    vi.stubEnv("NEXT_PUBLIC_BUILD_COMMIT", "abc1234");
    vi.spyOn(api, "version").mockResolvedValue(server);
    render(<VersionInfo />);
    await screen.findByText(/Server: abc1234/);
    expect(screen.queryByText(/verschiedenem Stand/)).toBeNull();
  });
});
