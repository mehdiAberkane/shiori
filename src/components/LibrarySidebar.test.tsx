import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildFolderIndex } from "../lib/explorer";
import {
  DEFAULT_SIDEBAR_WIDTH,
  LibrarySidebar,
  MAX_SIDEBAR_WIDTH,
  MIN_SIDEBAR_WIDTH,
  SIDEBAR_WIDTH_STORAGE_KEY,
} from "./LibrarySidebar";

function renderSidebar() {
  return render(
    <LibrarySidebar
      info={{
        name: "Shiori",
        version: "0.7.0",
        supportedFormats: ["png", "jpg"],
      }}
      libraries={[]}
      selectedLibraryId={null}
      busy={false}
      folderIndex={buildFolderIndex([])}
      currentFolderId={null}
      expandedIds={new Set()}
      onAddLibrary={vi.fn()}
      onSelectLibrary={vi.fn()}
      onRescanLibrary={vi.fn()}
      onRemoveLibrary={vi.fn()}
      onToggleExpand={vi.fn()}
      onSelectFolder={vi.fn()}
    />,
  );
}

describe("LibrarySidebar mouse resizing", () => {
  beforeEach(() => {
    window.localStorage.clear();
    Object.defineProperty(window, "innerWidth", {
      writable: true,
      configurable: true,
      value: 1440,
    });
  });

  afterEach(() => {
    cleanup();
    window.localStorage.clear();
  });

  it("resizes via mouse drag, clamps to bounds, persists in localStorage, and resets on double-click", () => {
    const { container, unmount } = renderSidebar();
    const aside = container.querySelector("aside");
    expect(aside?.style.width).toBe(`${DEFAULT_SIDEBAR_WIDTH}px`);

    const handle = screen.getByRole("separator", {
      name: "Redimensionner la barre latérale",
    });

    // Drag right by +80px -> 400px
    fireEvent.mouseDown(handle, { button: 0, clientX: 320 });
    fireEvent.mouseMove(window, { clientX: 400 });
    fireEvent.mouseUp(window);
    expect(aside?.style.width).toBe("400px");
    expect(window.localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY)).toBe("400");

    // Drag far left -> clamps to MIN_SIDEBAR_WIDTH
    fireEvent.mouseDown(handle, { button: 0, clientX: 400 });
    fireEvent.mouseMove(window, { clientX: 50 });
    fireEvent.mouseUp(window);
    expect(aside?.style.width).toBe(`${MIN_SIDEBAR_WIDTH}px`);

    // Drag far right -> clamps to MAX_SIDEBAR_WIDTH
    fireEvent.mouseDown(handle, { button: 0, clientX: 220 });
    fireEvent.mouseMove(window, { clientX: 1200 });
    fireEvent.mouseUp(window);
    expect(aside?.style.width).toBe(`${MAX_SIDEBAR_WIDTH}px`);

    // Remount restores persisted width
    unmount();
    const remounted = renderSidebar();
    expect(remounted.container.querySelector("aside")?.style.width).toBe(
      `${MAX_SIDEBAR_WIDTH}px`,
    );

    // Double-click resets to default width
    const handle2 = screen.getByRole("separator", {
      name: "Redimensionner la barre latérale",
    });
    fireEvent.doubleClick(handle2);
    expect(remounted.container.querySelector("aside")?.style.width).toBe(
      `${DEFAULT_SIDEBAR_WIDTH}px`,
    );
    expect(window.localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY)).toBe(
      String(DEFAULT_SIDEBAR_WIDTH),
    );
  });

  it("supports keyboard resizing on the separator handle", () => {
    const { container } = renderSidebar();
    const aside = container.querySelector("aside");
    const handle = screen.getByRole("separator", {
      name: "Redimensionner la barre latérale",
    });

    fireEvent.keyDown(handle, { key: "ArrowRight" });
    expect(aside?.style.width).toBe(`${DEFAULT_SIDEBAR_WIDTH + 16}px`);

    fireEvent.keyDown(handle, { key: "ArrowLeft" });
    expect(aside?.style.width).toBe(`${DEFAULT_SIDEBAR_WIDTH}px`);

    fireEvent.keyDown(handle, { key: "Home" });
    expect(aside?.style.width).toBe(`${MIN_SIDEBAR_WIDTH}px`);

    fireEvent.keyDown(handle, { key: "End" });
    expect(aside?.style.width).toBe(`${MAX_SIDEBAR_WIDTH}px`);

    fireEvent.keyDown(handle, { key: "Enter" });
    expect(aside?.style.width).toBe(`${DEFAULT_SIDEBAR_WIDTH}px`);
  });

  it("renders saved filters and supports applying and deleting them", () => {
    const onApply = vi.fn();
    const onDelete = vi.fn();
    const saved = [
      {
        id: "flt_1",
        name: "Non lus 4★+",
        criteria: {
          status: "unread" as const,
          tags: ["Seinen"],
          minRating: 4,
          favoritesOnly: false,
          addedWithinDays: null,
        },
      },
    ];
    render(
      <LibrarySidebar
        info={null}
        libraries={[]}
        selectedLibraryId={null}
        busy={false}
        folderIndex={buildFolderIndex([])}
        currentFolderId={null}
        expandedIds={new Set()}
        onAddLibrary={vi.fn()}
        onSelectLibrary={vi.fn()}
        onRescanLibrary={vi.fn()}
        onRemoveLibrary={vi.fn()}
        onToggleExpand={vi.fn()}
        onSelectFolder={vi.fn()}
        savedFilters={saved}
        activeSavedFilterId="flt_1"
        onApplySavedFilter={onApply}
        onDeleteSavedFilter={onDelete}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Non lus 4★+" }));
    expect(onApply).toHaveBeenCalledWith(saved[0]);

    fireEvent.click(
      screen.getByRole("button", { name: "Supprimer le filtre Non lus 4★+" }),
    );
    expect(onDelete).toHaveBeenCalledWith("flt_1");
  });

  it("displays per-library watcher sync status dot with last sync tooltip and F5 refresh button (SHI-120)", () => {
    const onRescan = vi.fn();
    render(
      <LibrarySidebar
        info={null}
        libraries={[
          {
            id: "lib_1",
            name: "Mangas",
            rootDisplay: "D:\\Mangas",
            available: true,
            folderCount: 10,
            imageCount: 120,
            addedAtMs: 1_760_000_000_000,
          },
          {
            id: "lib_2",
            name: "Comics",
            rootDisplay: "D:\\Comics",
            available: true,
            folderCount: 5,
            imageCount: 60,
            addedAtMs: 1_760_000_000_000,
          },
        ]}
        selectedLibraryId="lib_1"
        busy={false}
        folderIndex={buildFolderIndex([])}
        currentFolderId={null}
        expandedIds={new Set()}
        onAddLibrary={vi.fn()}
        onSelectLibrary={vi.fn()}
        onRescanLibrary={onRescan}
        onRemoveLibrary={vi.fn()}
        onToggleExpand={vi.fn()}
        onSelectFolder={vi.fn()}
        watchEnabled={true}
        syncStatusByLibrary={{
          lib_1: {
            state: "watching",
            lastSyncMs: new Date(2026, 11, 24, 10, 15, 30).getTime(),
          },
          lib_2: {
            state: "error",
            lastSyncMs: null,
            message: "Accès refusé",
          },
        }}
      />,
    );

    const dot1 = screen.getByTestId("library-sync-dot-lib_1");
    expect(dot1.getAttribute("data-sync-state")).toBe("watching");
    expect(dot1.getAttribute("title")).toMatch(/Dernière synchro à/i);
    expect(screen.getByTestId("library-sync-time-lib_1").textContent).toMatch(
      /Synchro 10:15/,
    );

    const dot2 = screen.getByTestId("library-sync-dot-lib_2");
    expect(dot2.getAttribute("data-sync-state")).toBe("error");
    expect(dot2.getAttribute("title")).toMatch(/Accès refusé/i);

    const refreshBtn = screen.getByRole("button", { name: "Actualiser Mangas" });
    expect(refreshBtn.getAttribute("title")).toMatch(/F5/);
    fireEvent.click(refreshBtn);
    expect(onRescan).toHaveBeenCalledWith("lib_1");
  });
});
