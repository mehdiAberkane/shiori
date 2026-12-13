import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DuplicateGroup } from "../types/catalog";
import { DuplicatesView, formatDuplicateBytes } from "./DuplicatesView";

const SAMPLE_GROUPS: DuplicateGroup[] = [
  {
    contentHash: "abcdef0123456789abcdef0123456789",
    imageCount: 18,
    totalBytes: 4_500_000,
    items: [
      {
        folderId: "fld_dir",
        libraryId: "lib_1",
        libraryName: "Mangas",
        name: "Chapitre 1",
        relativePath: "Naruto/Chapitre 1",
        imageCount: 18,
        totalBytes: 4_500_000,
        isArchive: false,
        coverImageId: "img_1",
      },
      {
        folderId: "fld_cbz",
        libraryId: "lib_1",
        libraryName: "Mangas",
        name: "Chapitre 1.cbz",
        relativePath: "Naruto/Chapitre 1.cbz",
        imageCount: 18,
        totalBytes: 4_200_000,
        isArchive: true,
        coverImageId: null,
      },
    ],
  },
];

describe("DuplicatesView", () => {
  afterEach(() => {
    cleanup();
  });

  it("formats byte sizes cleanly", () => {
    expect(formatDuplicateBytes(512)).toBe("512 o");
    expect(formatDuplicateBytes(2048)).toBe("2.0 Ko");
    expect(formatDuplicateBytes(5 * 1024 * 1024)).toBe("5.0 Mo");
    expect(formatDuplicateBytes(2 * 1024 * 1024 * 1024)).toBe("2.00 Go");
  });

  it("shows side-by-side duplicates and requires explicit confirmation before trashing", () => {
    const onOpen = vi.fn();
    const onTrash = vi.fn();
    const onToggleScope = vi.fn();
    const onRescan = vi.fn();
    const onClose = vi.fn();

    render(
      <DuplicatesView
        groups={SAMPLE_GROUPS}
        scanning={false}
        scopeAllLibraries={false}
        onToggleScope={onToggleScope}
        onRescan={onRescan}
        onOpenItem={onOpen}
        onConfirmTrashItem={onTrash}
        onClose={onClose}
      />,
    );

    expect(screen.getByText("Chapitre 1")).toBeTruthy();
    expect(screen.getByText("Chapitre 1.cbz")).toBeTruthy();
    expect(screen.getByText("Dossier")).toBeTruthy();
    expect(screen.getByText("Archive")).toBeTruthy();

    fireEvent.click(screen.getAllByRole("button", { name: /Ouvrir/i })[0]);
    expect(onOpen).toHaveBeenCalledWith(SAMPLE_GROUPS[0].items[0]);

    // Clicking "Corbeille" must NOT delete immediately
    fireEvent.click(screen.getAllByRole("button", { name: /Corbeille/i })[1]);
    expect(onTrash).not.toHaveBeenCalled();

    // Cancel aborts deletion
    fireEvent.click(screen.getByRole("button", { name: "Annuler" }));
    expect(onTrash).not.toHaveBeenCalled();

    // Confirm triggers deletion
    fireEvent.click(screen.getAllByRole("button", { name: /Corbeille/i })[1]);
    fireEvent.click(screen.getByRole("button", { name: "Confirmer" }));
    expect(onTrash).toHaveBeenCalledWith(SAMPLE_GROUPS[0].items[1]);

    fireEvent.click(
      screen.getByRole("button", { name: "Toutes les bibliothèques" }),
    );
    expect(onToggleScope).toHaveBeenCalledWith(true);

    fireEvent.click(
      screen.getByRole("button", { name: "Bibliothèque active" }),
    );
    expect(onToggleScope).toHaveBeenCalledWith(false);

    fireEvent.click(screen.getByRole("button", { name: /Analyser/i }));
    expect(onRescan).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Fermer les doublons" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("renders loading and empty states", () => {
    const { rerender } = render(
      <DuplicatesView
        groups={[]}
        scanning={true}
        scopeAllLibraries={false}
        onToggleScope={vi.fn()}
        onRescan={vi.fn()}
        onOpenItem={vi.fn()}
        onConfirmTrashItem={vi.fn()}
      />,
    );
    expect(
      screen.getByText(/Analyse du contenu des dossiers et archives/i),
    ).toBeTruthy();

    rerender(
      <DuplicatesView
        groups={[]}
        scanning={false}
        scopeAllLibraries={true}
        onToggleScope={vi.fn()}
        onRescan={vi.fn()}
        onOpenItem={vi.fn()}
        onConfirmTrashItem={vi.fn()}
      />,
    );
    expect(screen.getByText("Aucun doublon identifié")).toBeTruthy();
  });

  it("opens Duplicates and Stats views from App sidebar cleanly", async () => {
    const { App } = await import("../App");
    render(<App />);
    const dupBtn = await screen.findByRole("button", { name: /Doublons/i });
    fireEvent.click(dupBtn);
    expect(await screen.findByText("Doublons détectés")).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Toutes les bibliothèques" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Fermer les doublons" }));

    const statsBtn = screen.getByRole("button", { name: /Statistiques/i });
    fireEvent.click(statsBtn);
    expect(await screen.findByText("Statistiques de lecture")).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Fermer les statistiques" }),
    );
  });
});
