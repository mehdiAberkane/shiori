import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FolderLoadProgressEvent, ImageEntry } from "../types/catalog";

let progressListener: ((ev: FolderLoadProgressEvent) => void) | null = null;
let resolveImages: ((imgs: ImageEntry[]) => void) | null = null;

vi.mock("../services/backend", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../services/backend")>();
  return {
    ...actual,
    subscribeFolderLoadProgressEvents: vi.fn(
      async (handler: (ev: FolderLoadProgressEvent) => void) => {
        progressListener = handler;
        return () => {
          progressListener = null;
        };
      },
    ),
    listFolderImages: vi.fn(
      () =>
        new Promise<ImageEntry[]>((resolve) => {
          resolveImages = resolve;
        }),
    ),
  };
});

import { App } from "../App";

describe("Folder loading spinner & progress counter (SHI-76)", () => {
  afterEach(() => {
    cleanup();
    progressListener = null;
    resolveImages = null;
    vi.clearAllMocks();
  });

  it("displays a spinner with live 'X / Y fichiers chargés', ignores stale folder events, and clears on completion", async () => {
    render(<App />);

    // Open a chapter folder from the sidebar tree (demo library has readable chapters)
    const grid = await screen.findByTestId("virtualized-folder-grid");
    const firstSeriesBtn = grid.querySelector("button");
    expect(firstSeriesBtn).toBeTruthy();
    fireEvent.dblClick(firstSeriesBtn!);

    // Inside the series, open the first chapter folder (which has imageCount > 0)
    const chapterGrid = await screen.findByTestId("virtualized-folder-grid");
    const chapterBtn = chapterGrid.querySelector("button");
    expect(chapterBtn).toBeTruthy();
    fireEvent.dblClick(chapterBtn!);

    // Spinner & initial progress counter must appear immediately instead of a black screen
    const loader = await screen.findByTestId("folder-loading-indicator");
    expect(loader.textContent).toContain("0 /");
    expect(loader.textContent).toContain("fichiers chargés");

    // Emit stale event for another folder -> ignored
    act(() => {
      progressListener?.({
        folderId: "unrelated_folder",
        loaded: 99,
        total: 100,
      });
    });
    expect(loader.textContent).not.toContain("99 / 100");

    // Emit progress event for the active folder ("fld_demo_ch1")
    act(() => {
      progressListener?.({
        folderId: "fld_demo_ch1",
        loaded: 50,
        total: 100,
      });
    });

    // Resolve images -> loader disappears and page grid appears
    await act(async () => {
      resolveImages?.([
        {
          id: "img_loaded_1",
          name: "001.png",
          extension: "png",
          sizeBytes: 1000,
          modifiedMs: 1_760_000_000_000,
          isAnimatedGif: false,
          width: 800,
          height: 1200,
        },
      ]);
    });

    expect(screen.queryByTestId("folder-loading-indicator")).toBeNull();
    expect(await screen.findByTestId("virtualized-image-grid")).toBeTruthy();
  });
});
