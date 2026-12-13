import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { buildSeriesList } from "../lib/series";
import type { FolderEntry, ReadingProgress } from "../types/catalog";
import { SeriesView } from "./SeriesView";

function makeFolder(
  overrides: Partial<FolderEntry> & { id: string; name: string },
): FolderEntry {
  return {
    libraryId: "lib_1",
    parentId: null,
    relativePath: overrides.name,
    imageCount: 0,
    subfolderCount: 0,
    totalImageCount: 0,
    coverImageId: null,
    ...overrides,
  };
}

describe("SeriesView (SHI-64)", () => {
  it("renders '12 / 40', opens next unread chapter, and supports mark-all-read + undo", () => {
    const root = makeFolder({ id: "root", name: "Mangas", relativePath: "" });
    const seriesFolder = makeFolder({
      id: "s_berserk",
      name: "Berserk",
      parentId: "root",
      coverImageId: "img_1",
    });
    const chapters = Array.from({ length: 40 }, (_, i) =>
      makeFolder({
        id: `ch_${i + 1}`,
        name: `Chapitre ${i + 1}`,
        parentId: "s_berserk",
        imageCount: 15,
      }),
    );
    const progress: Record<string, ReadingProgress> = {};
    for (let i = 1; i <= 12; i++) {
      progress[`ch_${i}`] = {
        folderId: `ch_${i}`,
        lastPageIndex: 14,
        totalPages: 15,
        completed: true,
        updatedAtMs: 1000 + i,
      };
    }

    const seriesList = buildSeriesList(
      [root, seriesFolder, ...chapters],
      progress,
    );
    const onOpenNextChapter = vi.fn();
    const onOpenSeriesFolder = vi.fn();
    const onMarkSeriesReadStatus = vi.fn();
    const onUndoReadStatus = vi.fn();
    const onDismissUndo = vi.fn();

    render(
      <SeriesView
        seriesList={seriesList}
        onOpenNextChapter={onOpenNextChapter}
        onOpenSeriesFolder={onOpenSeriesFolder}
        onMarkSeriesReadStatus={onMarkSeriesReadStatus}
        undoBatch={{
          label: "Berserk marquée comme lue (40 chapitres)",
          entries: [{ folderId: "ch_13", totalPages: 15, wasRead: false }],
        }}
        onUndoReadStatus={onUndoReadStatus}
        onDismissUndo={onDismissUndo}
      />,
    );

    expect(screen.getByText("12 / 40")).toBeTruthy();
    expect(screen.getByText("Prochain : Chapitre 13")).toBeTruthy();

    fireEvent.click(screen.getByTitle("Lire Chapitre 13"));
    expect(onOpenNextChapter).toHaveBeenCalledWith(
      expect.objectContaining({ id: "ch_13" }),
    );

    fireEvent.click(screen.getByRole("button", { name: /Tout marquer lu/i }));
    expect(onMarkSeriesReadStatus).toHaveBeenCalledWith(seriesList[0], true);

    fireEvent.click(screen.getByRole("button", { name: /Annuler/i }));
    expect(onUndoReadStatus).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: /Chapitres/i }));
    expect(onOpenSeriesFolder).toHaveBeenCalledWith(seriesFolder);

    fireEvent.click(
      screen.getByRole("button", { name: "Fermer la notification" }),
    );
    expect(onDismissUndo).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "En cours" }));
    expect(screen.getByText("Berserk")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Filtrer les séries"), {
      target: { value: "Inexistant" },
    });
    expect(screen.getByText("Aucune série correspondante")).toBeTruthy();
  });
});
