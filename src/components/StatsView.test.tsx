import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { computeReadingStats } from "../lib/readingStats";
import { StatsView } from "./StatsView";

describe("StatsView", () => {
  afterEach(() => {
    cleanup();
  });
  it("renders 30-day metrics, streak, chart and top series", () => {
    const ref = new Date(2026, 11, 13, 12, 0, 0);
    const stats = computeReadingStats(
      [
        {
          day: "2026-12-12",
          folderId: "f1",
          folderName: "Ch 1",
          seriesName: "Monster",
          pagesRead: 18,
          chaptersCompleted: 1,
          durationMs: 300_000,
        },
        {
          day: "2026-12-13",
          folderId: "f2",
          folderName: "Ch 2",
          seriesName: "Monster",
          pagesRead: 24,
          chaptersCompleted: 1,
          durationMs: 420_000,
        },
      ],
      ref,
    );

    const onClear = vi.fn();
    const onClose = vi.fn();
    render(
      <StatsView stats={stats} onClearStats={onClear} onClose={onClose} />,
    );

    expect(screen.getByText("Statistiques de lecture")).toBeTruthy();
    expect(screen.getByText("Activité des 30 derniers jours")).toBeTruthy();
    expect(screen.getByText("Monster")).toBeTruthy();
    expect(screen.getByText(/Journal local : 2 \/ 1000/)).toBeTruthy();

    fireEvent.click(
      screen.getByRole("button", { name: "Fermer les statistiques" }),
    );
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(
      screen.getByRole("button", { name: /Réinitialiser les statistiques/i }),
    );
    expect(screen.getByText(/Effacer tout l'historique/i)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Annuler" }));
    expect(onClear).not.toHaveBeenCalled();

    fireEvent.click(
      screen.getByRole("button", { name: /Réinitialiser les statistiques/i }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Confirmer" }));
    expect(onClear).toHaveBeenCalledTimes(1);
  });

  it("shows empty state and disables reset when no log entries exist", () => {
    const stats = computeReadingStats([], new Date(2026, 11, 13, 12, 0, 0));
    render(<StatsView stats={stats} onClearStats={vi.fn()} />);

    expect(
      screen.getByText(/Aucune lecture enregistrée pour le moment/i),
    ).toBeTruthy();
    const resetBtn = screen.getByRole("button", {
      name: /Réinitialiser les statistiques/i,
    }) as HTMLButtonElement;
    expect(resetBtn.disabled).toBe(true);
  });
});
