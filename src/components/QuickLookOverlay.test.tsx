import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../App";
import { resetMockBackend } from "../dev/mockBackend";
import type { FolderEntry, ImageEntry } from "../types/catalog";
import { QuickLookOverlay } from "./QuickLookOverlay";

const TEST_IMAGES: ImageEntry[] = [
  {
    id: "ql_img_1",
    name: "001.jpg",
    extension: "jpg",
    sizeBytes: 204_800,
    modifiedMs: 1_700_000_000_000,
    isAnimatedGif: false,
    width: 1200,
    height: 1800,
  },
  {
    id: "ql_img_2",
    name: "002.jpg",
    extension: "jpg",
    sizeBytes: 307_200,
    modifiedMs: 1_700_000_000_000,
    isAnimatedGif: false,
    width: 1200,
    height: 1800,
  },
];

const TEST_FOLDERS: FolderEntry[] = [
  {
    id: "ql_fld_1",
    libraryId: "lib_1",
    parentId: "root",
    name: "Chapitre 1",
    relativePath: "Chapitre 1",
    imageCount: 2,
    subfolderCount: 0,
    totalImageCount: 2,
    coverImageId: "ql_img_1",
  },
];

describe("Spacebar Quick Look overlay (SHI-157)", () => {
  beforeEach(() => {
    resetMockBackend();
  });

  afterEach(() => {
    cleanup();
  });

  it("navigates items with arrow keys, shows first pages for folders, and closes on Space or Escape", async () => {
    const onClose = vi.fn();
    const onChangeState = vi.fn();
    const loader = vi.fn().mockResolvedValue(TEST_IMAGES);

    const { rerender } = render(
      <QuickLookOverlay
        state={{ kind: "image", index: 0 }}
        images={TEST_IMAGES}
        folders={TEST_FOLDERS}
        onChangeState={onChangeState}
        onClose={onClose}
      />,
    );

    expect(screen.getByTestId("quick-look-overlay")).toBeTruthy();
    expect(screen.getByText("001.jpg")).toBeTruthy();

    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(onChangeState).toHaveBeenCalledWith({ kind: "image", index: 1 });

    fireEvent.keyDown(window, { key: " " });
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(2);

    rerender(
      <QuickLookOverlay
        state={{ kind: "folder", index: 0 }}
        images={TEST_IMAGES}
        folders={TEST_FOLDERS}
        onChangeState={onChangeState}
        onClose={onClose}
        loadFolderPreviewImages={loader}
      />,
    );

    const strip = await screen.findByTestId("quick-look-folder-pages");
    expect(within(strip).getAllByRole("button").length).toBe(2);
  });

  it("opens Quick Look from a selected folder in App with Space without opening the viewer", async () => {
    const user = userEvent.setup();
    render(<App />);

    const rootGrid = await screen.findByTestId("virtualized-folder-grid");
    const firstFolderBtn = within(rootGrid)
      .getAllByRole("button")
      .find((btn) => btn.hasAttribute("data-selected"));
    expect(firstFolderBtn).toBeTruthy();

    // Single click selects folder
    await user.click(firstFolderBtn!);

    // Press Space -> opens Quick Look overlay, NOT ImageViewer
    fireEvent.keyDown(window, { key: " " });
    expect(await screen.findByTestId("quick-look-overlay")).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: /Visionneuse/i })).toBeNull();

    // Press Space again -> closes Quick Look
    fireEvent.keyDown(window, { key: " " });
    await waitFor(() => {
      expect(screen.queryByTestId("quick-look-overlay")).toBeNull();
    });
  });
});
