import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  emitMockScanDone,
  emitMockScanProgress,
  resetMockBackend,
} from "./dev/mockBackend";
import * as backend from "./services/backend";
import type { ImageEntry } from "./types/catalog";
import { App, STATUS_BANNER_AUTO_HIDE_MS } from "./App";

afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
  resetMockBackend();
});

async function waitForLoadedExplorer() {
  await waitFor(() => {
    expect(screen.getByRole("button", { name: "Précédent" })).toBeTruthy();
  });
}

describe("App folder navigation history", () => {
  it("enables Back and Forward buttons when navigating across folders", async () => {
    render(<App />);
    await waitForLoadedExplorer();

    const backBtn = screen.getByRole("button", { name: "Précédent" }) as HTMLButtonElement;
    const forwardBtn = screen.getByRole("button", { name: "Suivant" }) as HTMLButtonElement;

    expect(backBtn.disabled).toBe(true);
    expect(forwardBtn.disabled).toBe(true);

    // Open a child folder from the sidebar tree ("Berserk")
    fireEvent.click(screen.getAllByRole("button", { name: /^Berserk\b/i })[0]);
    await waitFor(() => {
      expect(backBtn.disabled).toBe(false);
    });
    expect(forwardBtn.disabled).toBe(true);

    // Go back to root
    fireEvent.click(backBtn);
    await waitFor(() => {
      expect(backBtn.disabled).toBe(true);
      expect(forwardBtn.disabled).toBe(false);
    });

    // Go forward to Berserk again
    fireEvent.click(forwardBtn);
    await waitFor(() => {
      expect(backBtn.disabled).toBe(false);
      expect(forwardBtn.disabled).toBe(true);
    });
  });

  it("supports Alt+ArrowLeft / Alt+ArrowRight and mouse side buttons (3 and 4)", async () => {
    render(<App />);
    await waitForLoadedExplorer();

    const backBtn = screen.getByRole("button", { name: "Précédent" }) as HTMLButtonElement;
    const forwardBtn = screen.getByRole("button", { name: "Suivant" }) as HTMLButtonElement;

    fireEvent.click(screen.getAllByRole("button", { name: /^Berserk\b/i })[0]);
    await waitFor(() => {
      expect(backBtn.disabled).toBe(false);
    });

    // Alt+ArrowLeft navigates back
    fireEvent.keyDown(window, { key: "ArrowLeft", altKey: true });
    await waitFor(() => {
      expect(backBtn.disabled).toBe(true);
      expect(forwardBtn.disabled).toBe(false);
    });

    // Alt+ArrowRight navigates forward
    fireEvent.keyDown(window, { key: "ArrowRight", altKey: true });
    await waitFor(() => {
      expect(backBtn.disabled).toBe(false);
      expect(forwardBtn.disabled).toBe(true);
    });

    // Mouse Back button (button === 3) prevents default on mousedown and navigates back on mouseup
    const downEvent = new MouseEvent("mousedown", { button: 3, cancelable: true });
    window.dispatchEvent(downEvent);
    expect(downEvent.defaultPrevented).toBe(true);

    fireEvent.mouseUp(window, { button: 3 });
    await waitFor(() => {
      expect(backBtn.disabled).toBe(true);
      expect(forwardBtn.disabled).toBe(false);
    });

    // Mouse Forward button (button === 4) navigates forward on mouseup
    fireEvent.mouseUp(window, { button: 4 });
    await waitFor(() => {
      expect(backBtn.disabled).toBe(false);
      expect(forwardBtn.disabled).toBe(true);
    });
  });

  it("closes the image viewer when pressing mouse Back button (button === 3)", async () => {
    render(<App />);
    await waitForLoadedExplorer();

    // Navigate into a folder with images (One Piece -> Chapitre 1)
    fireEvent.click(screen.getAllByRole("button", { name: /^One Piece\b/i })[0]);
    await waitFor(() => {
      expect(screen.getAllByRole("button", { name: /^Chapitre 1\b/i }).length).toBeGreaterThan(0);
    });
    fireEvent.click(screen.getAllByRole("button", { name: /^Chapitre 1\b/i })[0]);

    const readBtn = await screen.findByRole("button", { name: /Lire le chapitre/i });
    fireEvent.click(readBtn);

    expect(await screen.findByRole("dialog")).toBeTruthy();

    // Mouse Back closes the viewer without leaving the current folder
    fireEvent.mouseUp(window, { button: 3 });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(screen.getByText(/Pages de « Chapitre 1 »/i)).toBeTruthy();
  });

  it("supports parent folder button, breadcrumb, search and sort controls alongside history", async () => {
    render(<App />);
    await waitForLoadedExplorer();

    const backBtn = screen.getByRole("button", { name: "Précédent" }) as HTMLButtonElement;
    const forwardBtn = screen.getByRole("button", { name: "Suivant" }) as HTMLButtonElement;
    const parentBtn = screen.getByRole("button", { name: "Dossier parent" }) as HTMLButtonElement;

    // Navigate into One Piece -> Chapitre 1
    fireEvent.click(screen.getAllByRole("button", { name: /^One Piece\b/i })[0]);
    await waitFor(() => {
      expect(parentBtn.disabled).toBe(false);
    });

    // Click Parent folder button -> returns to root and pushes into history
    fireEvent.click(parentBtn);
    await waitFor(() => {
      expect(parentBtn.disabled).toBe(true);
      expect(backBtn.disabled).toBe(false);
    });

    // Back returns to One Piece, Forward returns to root
    fireEvent.click(backBtn);
    await waitFor(() => {
      expect(parentBtn.disabled).toBe(false);
      expect(forwardBtn.disabled).toBe(false);
    });

    // Search and clear via Escape
    const searchInput = screen.getByRole("searchbox", { name: "Rechercher un dossier" });
    fireEvent.keyDown(window, { key: "f", ctrlKey: true });
    fireEvent.change(searchInput, { target: { value: "berserk" } });
    expect((searchInput as HTMLInputElement).value).toBe("berserk");
    fireEvent.keyDown(window, { key: "Escape" });
    expect((searchInput as HTMLInputElement).value).toBe("");

    // Sort controls
    fireEvent.change(screen.getByRole("combobox", { name: "Trier les dossiers" }), {
      target: { value: "pages" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Ordre croissant/i }));
    expect(screen.getByRole("button", { name: /Ordre décroissant/i })).toBeTruthy();

    // Expand/collapse tree node & Backspace to parent
    fireEvent.click(screen.getByRole("button", { name: /Replier One Piece/i }));
    fireEvent.click(screen.getByRole("button", { name: /Déplier One Piece/i }));
    fireEvent.keyDown(window, { key: "Backspace" });
    await waitFor(() => {
      expect(parentBtn.disabled).toBe(true);
    });
  });

  it("resets folder history when adding, rescanning, switching or removing a library", async () => {
    render(<App />);
    await waitForLoadedExplorer();

    const backBtn = screen.getByRole("button", { name: "Précédent" }) as HTMLButtonElement;
    const forwardBtn = screen.getByRole("button", { name: "Suivant" }) as HTMLButtonElement;

    // Navigate so history has an entry
    fireEvent.click(screen.getAllByRole("button", { name: /^Berserk\b/i })[0]);
    await waitFor(() => {
      expect(backBtn.disabled).toBe(false);
    });

    // Add a new library -> history resets on the new root
    fireEvent.click(screen.getByRole("button", { name: /Ajouter un dossier racine/i }));
    await waitFor(() => {
      expect(backBtn.disabled).toBe(true);
      expect(forwardBtn.disabled).toBe(true);
    });

    // Rescan & select the initial library
    const rescanBtn = screen.getByRole("button", { name: /Actualiser Collection Manga/i }) as HTMLButtonElement;
    fireEvent.click(rescanBtn);
    await waitFor(() => {
      expect(rescanBtn.disabled).toBe(false);
    });
    fireEvent.click(screen.getByRole("button", { name: /^Collection Manga \(Démo\)/i }));
    await waitFor(() => {
      expect(backBtn.disabled).toBe(true);
    });

    // Remove the demo library (two-step confirmation, SHI-113)
    fireEvent.click(screen.getByRole("button", { name: /Retirer Collection Manga/i }));
    fireEvent.click(
      await screen.findByRole("button", {
        name: /Confirmer le retrait de Collection Manga/i,
      }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: /Retirer Collection Manga/i })).toBeNull();
    });
  });

  it("ignores stale listFolderImages responses when switching folders rapidly", async () => {
    render(<App />);
    await waitForLoadedExplorer();

    // Open "One Piece" so "Chapitre 1" and "Chapitre 2" are visible
    fireEvent.click(screen.getAllByRole("button", { name: /^One Piece\b/i })[0]);
    await waitFor(() => {
      expect(screen.getAllByRole("button", { name: /^Chapitre 1\b/i }).length).toBeGreaterThan(0);
      expect(screen.getAllByRole("button", { name: /^Chapitre 2\b/i }).length).toBeGreaterThan(0);
    });

    let resolveFirst!: (value: ImageEntry[]) => void;
    let resolveSecond!: (value: ImageEntry[]) => void;

    const firstPromise = new Promise<ImageEntry[]>((resolve) => {
      resolveFirst = resolve;
    });
    const secondPromise = new Promise<ImageEntry[]>((resolve) => {
      resolveSecond = resolve;
    });

    const spy = vi
      .spyOn(backend, "listFolderImages")
      .mockImplementationOnce(() => firstPromise)
      .mockImplementationOnce(() => secondPromise);

    // Click Chapitre 1, then immediately click Chapitre 2 before Chapitre 1 responds
    fireEvent.click(screen.getAllByRole("button", { name: /^Chapitre 1\b/i })[0]);
    fireEvent.click(screen.getAllByRole("button", { name: /^Chapitre 2\b/i })[0]);

    expect(spy).toHaveBeenCalledTimes(2);

    // Resolve the second (latest) folder first
    resolveSecond([
      {
        id: "img_latest_1",
        name: "chap2-latest-page.webp",
        extension: "webp",
        sizeBytes: 120_000,
        modifiedMs: 1_760_000_000_000,
        isAnimatedGif: false,
        width: 800,
        height: 1200,
      },
    ]);

    expect(await screen.findByText("chap2-latest-page.webp")).toBeTruthy();

    // Now resolve the first (stale) folder afterwards -> must be ignored
    resolveFirst([
      {
        id: "img_stale_1",
        name: "chap1-stale-page.webp",
        extension: "webp",
        sizeBytes: 120_000,
        modifiedMs: 1_760_000_000_000,
        isAnimatedGif: false,
        width: 800,
        height: 1200,
      },
    ]);

    // Wait a tick and verify stale page never replaced latest folder pages
    await waitFor(() => {
      expect(screen.getByText("chap2-latest-page.webp")).toBeTruthy();
      expect(screen.queryByText("chap1-stale-page.webp")).toBeNull();
    });
  });

  it("displays background scan-progress and refreshes softly on scan-done without losing navigation", async () => {
    render(<App />);
    await waitForLoadedExplorer();

    // Navigate into Berserk so we have active navigation state
    fireEvent.click(screen.getAllByRole("button", { name: /^Berserk\b/i })[0]);
    const backBtn = screen.getByRole("button", { name: "Précédent" }) as HTMLButtonElement;
    await waitFor(() => {
      expect(backBtn.disabled).toBe(false);
    });

    // Background scan progress event appears in status bar
    emitMockScanProgress({
      libraryId: "lib_demo_mangas",
      libraryName: "Collection Manga (Démo)",
      scannedDirs: 12,
      totalDirs: 40,
    });
    expect(
      await screen.findByText(/Indexation de « Collection Manga \(Démo\) » \(12 \/ 40 dossiers\)/i),
    ).toBeTruthy();

    // Background scan done clears the indicator while preserving navigation history
    emitMockScanDone({
      libraryId: "lib_demo_mangas",
      libraryName: "Collection Manga (Démo)",
      available: true,
      folderCount: 6,
      imageCount: 8,
      scanDurationMs: 14,
      changed: true,
    });
    await waitFor(() => {
      expect(screen.queryByRole("status")).toBeNull();
    });
    expect(backBtn.disabled).toBe(false);
  });

  it("remembers reading progress, resumes at the last read page, toggles read status, and chains chapters", async () => {
    render(<App />);
    await waitForLoadedExplorer();

    // Open One Piece -> Chapitre 1 (3 pages)
    fireEvent.click(screen.getAllByRole("button", { name: /^One Piece\b/i })[0]);
    await waitFor(() => {
      expect(screen.getAllByRole("button", { name: /^Chapitre 1\b/i }).length).toBeGreaterThan(0);
    });
    fireEvent.click(screen.getAllByRole("button", { name: /^Chapitre 1\b/i })[0]);

    // Start reading from page 1, advance to page 2, then close viewer
    fireEvent.click(await screen.findByRole("button", { name: /Lire le chapitre/i }));
    expect(await screen.findByRole("dialog")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Page suivante" }));
    expect(screen.getByText("2 / 3")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /Retour/i }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    // Primary button now offers resuming at page 2/3
    const resumeBtn = await screen.findByRole("button", { name: /Reprendre \(p\. 2\/3\)/i });
    fireEvent.click(resumeBtn);
    expect(await screen.findByRole("dialog")).toBeTruthy();
    expect(screen.getByText("2 / 3")).toBeTruthy();

    // Advance to last page (3/3) -> "Chapitre suivant : Chapitre 2" appears
    fireEvent.click(screen.getByRole("button", { name: "Page suivante" }));
    expect(screen.getByText("3 / 3")).toBeTruthy();
    const nextChapterBtn = await screen.findByRole("button", {
      name: /Chapitre suivant : Chapitre 2/i,
    });
    fireEvent.click(nextChapterBtn);

    // Viewer switches directly to Chapitre 2 (page 1/2) with "Chapitre précédent : Chapitre 1"
    await waitFor(() => {
      expect(screen.getByRole("dialog", { name: /Visionneuse — Chapitre 2/i })).toBeTruthy();
      expect(screen.getByText("1 / 2")).toBeTruthy();
    });
    const prevChapterBtn = await screen.findByRole("button", {
      name: /Chapitre précédent : Chapitre 1/i,
    });
    fireEvent.click(prevChapterBtn);

    await waitFor(() => {
      expect(screen.getByRole("dialog", { name: /Visionneuse — Chapitre 1/i })).toBeTruthy();
    });

    // Close viewer and manually toggle read/unread status
    fireEvent.click(screen.getByRole("button", { name: /Retour/i }));
    const markUnreadBtn = await screen.findByRole("button", { name: /Marquer comme non lu/i });
    fireEvent.click(markUnreadBtn);
    expect(await screen.findByRole("button", { name: /Marquer comme lu/i })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Lire le chapitre/i })).toBeTruthy();
  });

  it("auto-hides status banner after delay and allows immediate manual dismissal (SHI-37)", async () => {
    render(<App />);
    await waitForLoadedExplorer();

    // Trigger status banner by removing library (with confirmation) -> can be dismissed immediately via close button
    fireEvent.click(
      screen.getByRole("button", { name: /Retirer Collection Manga/i }),
    );
    fireEvent.click(
      await screen.findByRole("button", {
        name: /Confirmer le retrait de Collection Manga/i,
      }),
    );
    expect(await screen.findByText("Bibliothèque retirée de Shiori.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Fermer le message" }));
    expect(screen.queryByText("Bibliothèque retirée de Shiori.")).toBeNull();

    // Trigger status banner again with fake timers -> auto-hides after STATUS_BANNER_AUTO_HIDE_MS
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      fireEvent.click(
        screen.getByRole("button", { name: /Ajouter un dossier racine/i }),
      );
      expect(await screen.findByText(/indexée en/i)).toBeTruthy();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(STATUS_BANNER_AUTO_HIDE_MS + 100);
      });
      expect(screen.queryByText(/indexée en/i)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("displays metadata load warning banner and supports backup restore and dismiss (SHI-85)", async () => {
    vi.spyOn(backend, "getMetadataLoadWarning").mockResolvedValue({
      kind: "corrupted",
      message: "Le fichier metadata.json est illisible. Vos données ont été protégées.",
      hasBackup: true,
      writesBlocked: true,
    });
    const restoreSpy = vi.spyOn(backend, "restoreLatestMetadataBackup");
    const dismissSpy = vi.spyOn(backend, "dismissMetadataLoadWarning");

    const { unmount } = render(<App />);
    await waitForLoadedExplorer();

    expect(
      await screen.findByText(/metadata\.json est illisible/i),
    ).toBeTruthy();

    fireEvent.click(
      screen.getByRole("button", { name: /Restaurer la dernière sauvegarde/i }),
    );
    await waitFor(() => {
      expect(restoreSpy).toHaveBeenCalledTimes(1);
    });
    expect(
      await screen.findByText(/Dernière sauvegarde restaurée/i),
    ).toBeTruthy();

    unmount();

    // Re-render to exercise the dismiss path too
    render(<App />);
    await waitForLoadedExplorer();
    expect(
      await screen.findByText(/metadata\.json est illisible/i),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", {
        name: "Ignorer l'avertissement métadonnées",
      }),
    );
    await waitFor(() => {
      expect(dismissSpy).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByText(/metadata\.json est illisible/i)).toBeNull();
  });

  it("keeps read/completed status when reopening and browsing a finished chapter (SHI-90)", async () => {
    render(<App />);
    await waitForLoadedExplorer();

    // Open One Piece -> Chapitre 1 (3 pages)
    fireEvent.click(screen.getAllByRole("button", { name: /^One Piece\b/i })[0]);
    const ch1Btn = await screen.findByRole("button", { name: /^Chapitre 1\b/i });
    fireEvent.click(ch1Btn);
    expect(await screen.findByText(/Pages de « Chapitre 1 »/i)).toBeTruthy();

    // Mark as read
    fireEvent.click(
      await screen.findByRole("button", { name: /Marquer comme lu/i }),
    );
    expect(
      await screen.findByRole("button", { name: /Marquer comme non lu/i }),
    ).toBeTruthy();

    // Reopen via "Relire" (starts at page 1/3) and close viewer
    fireEvent.click(await screen.findByRole("button", { name: /Relire/i }));
    expect(await screen.findByRole("dialog")).toBeTruthy();
    expect(screen.getByText("1 / 3")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /Retour/i }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    // Status MUST remain read ("Marquer comme non lu" & "Relire"), never demoted to "Reprendre"
    expect(
      await screen.findByRole("button", { name: /Marquer comme non lu/i }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: /Relire/i })).toBeTruthy();
  });

  it("flushes pending reading progress immediately on pagehide without waiting for debounce (SHI-91)", async () => {
    const updateSpy = vi.spyOn(backend, "updateReadingProgress");
    render(<App />);
    await waitForLoadedExplorer();

    // Open One Piece -> Chapitre 1 (3 pages) and open viewer
    fireEvent.click(screen.getAllByRole("button", { name: /^One Piece\b/i })[0]);
    const ch1Btn = await screen.findByRole("button", { name: /^Chapitre 1\b/i });
    fireEvent.click(ch1Btn);
    fireEvent.click(await screen.findByRole("button", { name: /Lire le chapitre/i }));
    expect(await screen.findByRole("dialog")).toBeTruthy();

    // Turn to page 2 -> debounce timer hasn't fired yet
    fireEvent.click(screen.getByRole("button", { name: "Page suivante" }));
    expect(screen.getByText("2 / 3")).toBeTruthy();

    // Simulate window closing via pagehide -> must flush immediately
    fireEvent(window, new Event("pagehide"));
    await waitFor(() => {
      expect(updateSpy).toHaveBeenCalledWith(expect.any(String), 1, 3);
    });
  });

  it("persists progress, updates UI state and exits fullscreen when closing viewer via mouse Back button (SHI-89)", async () => {
    render(<App />);
    await waitForLoadedExplorer();

    // Open One Piece -> Chapitre 1 (3 pages)
    fireEvent.click(screen.getAllByRole("button", { name: /^One Piece\b/i })[0]);
    const ch1Btn = await screen.findByRole("button", { name: /^Chapitre 1\b/i });
    fireEvent.click(ch1Btn);
    fireEvent.click(
      await screen.findByRole("button", { name: /Lire le chapitre/i }),
    );
    expect(await screen.findByRole("dialog")).toBeTruthy();

    // Go to page 2 and enter fullscreen
    fireEvent.click(screen.getByRole("button", { name: "Page suivante" }));
    expect(screen.getByText("2 / 3")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Plein écran" }));
    await waitFor(() => {
      expect(
        screen.getByRole("dialog").getAttribute("data-fullscreen"),
      ).toBe("true");
    });

    // Close viewer via mouse side Back button (button === 3)
    fireEvent.mouseUp(window, { button: 3 });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    // Progress must be reflected in the UI immediately ("Reprendre")
    expect(
      await screen.findByRole("button", { name: /Reprendre/i }),
    ).toBeTruthy();
    // Window fullscreen state must have been exited
    const { getWindowFullscreen } = await import("./services/window");
    await waitFor(async () => {
      expect(await getWindowFullscreen()).toBe(false);
    });
  });

  it("commits chapter progress to UI state when chaining chapters in the viewer (SHI-89)", async () => {
    render(<App />);
    await waitForLoadedExplorer();

    // Open One Piece -> Chapitre 1 (3 pages) and read to last page
    fireEvent.click(screen.getAllByRole("button", { name: /^One Piece\b/i })[0]);
    const ch1Btn = await screen.findByRole("button", { name: /^Chapitre 1\b/i });
    fireEvent.click(ch1Btn);
    fireEvent.click(
      await screen.findByRole("button", { name: /Lire le chapitre/i }),
    );
    expect(await screen.findByRole("dialog")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Page suivante" }));
    fireEvent.click(screen.getByRole("button", { name: "Page suivante" }));
    expect(screen.getByText("3 / 3")).toBeTruthy();

    // Chain to Chapitre 2 directly from the viewer
    fireEvent.click(screen.getByRole("button", { name: /Chapitre suivant/i }));
    expect(await screen.findByText("1 / 2")).toBeTruthy();

    // Close viewer and navigate back to Chapitre 1: it must already show as read ("Relire" & "Marquer comme non lu")
    fireEvent.click(screen.getByRole("button", { name: /Retour/i }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    fireEvent.click(
      screen.getAllByRole("button", { name: /^Chapitre 1\b/i })[0],
    );
    expect(
      await screen.findByRole("button", { name: /Marquer comme non lu/i }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: /Relire/i })).toBeTruthy();
  });

  it("reloads reading progress, metadata, favorites and bookmarks when library-changed reports migrated metadata (SHI-87)", async () => {
    let capturedHandler: ((ev: backend.LibraryChangedEvent) => void) | null =
      null;
    vi.spyOn(backend, "subscribeLibraryChangedEvents").mockImplementation(
      async (handler) => {
        capturedHandler = handler;
        return () => {};
      },
    );
    const progressSpy = vi.spyOn(backend, "listReadingProgress");
    const metadataSpy = vi.spyOn(backend, "listFolderMetadata");
    const favoritesSpy = vi.spyOn(backend, "listFavoriteFolders");
    const bookmarksSpy = vi.spyOn(backend, "listBookmarks");

    render(<App />);
    await waitForLoadedExplorer();
    expect(capturedHandler).not.toBeNull();

    const beforeProgress = progressSpy.mock.calls.length;
    const beforeMetadata = metadataSpy.mock.calls.length;
    const beforeFavorites = favoritesSpy.mock.calls.length;
    const beforeBookmarks = bookmarksSpy.mock.calls.length;

    capturedHandler!({
      libraryId: "lib_mock_manga",
      libraryName: "Manga",
      addedFolderIds: [],
      folderCount: 3,
      imageCount: 6,
      migratedMetadataCount: 1,
    });

    await waitFor(() => {
      expect(progressSpy.mock.calls.length).toBeGreaterThan(beforeProgress);
      expect(metadataSpy.mock.calls.length).toBeGreaterThan(beforeMetadata);
      expect(favoritesSpy.mock.calls.length).toBeGreaterThan(beforeFavorites);
      expect(bookmarksSpy.mock.calls.length).toBeGreaterThan(beforeBookmarks);
    });
  });

  it("surfaces watcher errors, triggers focus recovery rescan, and coalesces library-changed bursts (SHI-88)", async () => {
    let statusHandler: ((ev: backend.WatcherStatusEvent) => void) | null = null;
    let changedHandler: ((ev: backend.LibraryChangedEvent) => void) | null =
      null;
    vi.spyOn(backend, "subscribeWatcherStatusEvents").mockImplementation(
      async (handler) => {
        statusHandler = handler;
        return () => {};
      },
    );
    vi.spyOn(backend, "subscribeLibraryChangedEvents").mockImplementation(
      async (handler) => {
        changedHandler = handler;
        return () => {};
      },
    );
    const rescanSpy = vi.spyOn(backend, "rescanLibrary");
    const listFoldersSpy = vi.spyOn(backend, "listLibraryFolders");

    render(<App />);
    await waitForLoadedExplorer();
    expect(statusHandler).not.toBeNull();
    expect(changedHandler).not.toBeNull();

    // Emit watcher error -> banner must show error and window focus must trigger recovery rescan
    statusHandler!({
      libraryId: "lib_demo_mangas",
      state: "error",
      message: "Débordement tampon",
      lastSyncMs: null,
    });
    expect(await screen.findByText(/Débordement tampon/i)).toBeTruthy();

    fireEvent(window, new Event("focus"));
    await waitFor(() => {
      expect(rescanSpy).toHaveBeenCalledWith("lib_demo_mangas");
    });

    // Rapid burst of library-changed events must coalesce into a single soft refresh
    const callsBefore = listFoldersSpy.mock.calls.length;
    changedHandler!({
      libraryId: "lib_demo_mangas",
      libraryName: "Collection Manga (Démo)",
      addedFolderIds: ["fld_new_1"],
      folderCount: 6,
      imageCount: 8,
    });
    changedHandler!({
      libraryId: "lib_demo_mangas",
      libraryName: "Collection Manga (Démo)",
      addedFolderIds: ["fld_new_2"],
      folderCount: 6,
      imageCount: 8,
    });
    await waitFor(
      () => {
        expect(listFoldersSpy.mock.calls.length).toBe(callsBefore + 1);
      },
      { timeout: 1500 },
    );
  });
});
