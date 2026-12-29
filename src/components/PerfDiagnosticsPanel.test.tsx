import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { PerfDiagnosticsPanel } from "./PerfDiagnosticsPanel";

describe("PerfDiagnosticsPanel (SHI-164)", () => {
  it("renders local metrics and triggers refresh and close callbacks", () => {
    const onRefresh = vi.fn();
    const onClose = vi.fn();

    render(
      <PerfDiagnosticsPanel
        metrics={{
          lastFolderOpenMs: 12.4,
          lastFolderOpenSource: "cache",
          lastScanDurationMs: 240,
          folderCount: 42,
          currentImageCount: 120,
          cachedFoldersCount: 5,
        }}
        cacheStats={{
          fileCount: 300,
          totalBytes: 15 * 1024 * 1024,
          maxBytes: 2 * 1024 * 1024 * 1024,
        }}
        onRefreshCacheStats={onRefresh}
        onClose={onClose}
      />,
    );

    expect(screen.getByTestId("perf-diagnostics-panel")).toBeTruthy();
    expect(screen.getByText(/12\.4 ms/)).toBeTruthy();
    expect(screen.getByText(/240 ms/)).toBeTruthy();
    expect(screen.getByText(/300 fich\./)).toBeTruthy();

    fireEvent.click(screen.getByTitle("Rafraîchir les métriques du cache"));
    expect(onRefresh).toHaveBeenCalledTimes(1);

    fireEvent.click(
      screen.getByRole("button", { name: "Fermer le panneau de diagnostic" }),
    );
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
