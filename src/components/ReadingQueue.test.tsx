import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "../App";
import { resetMockBackend } from "../dev/mockBackend";
import {
  enqueueFolders,
  moveQueueItem,
  removeFromQueue,
  reorderQueueItem,
  resolveNextQueuedFolderId,
} from "../lib/readingQueue";

describe("readingQueue pure helpers (SHI-126)", () => {
  it("enqueues without duplicates, reorders, moves, removes and resolves next item", () => {
    let q = enqueueFolders([], ["ch_1", "ch_2", "ch_1", "ch_3"]);
    expect(q).toEqual(["ch_1", "ch_2", "ch_3"]);

    q = moveQueueItem(q, 2, -1);
    expect(q).toEqual(["ch_1", "ch_3", "ch_2"]);

    q = reorderQueueItem(q, 0, 2);
    expect(q).toEqual(["ch_3", "ch_2", "ch_1"]);

    expect(resolveNextQueuedFolderId(q, "ch_3", true)).toBe("ch_2");
    expect(resolveNextQueuedFolderId(q, "ch_1", true)).toBeNull();

    q = removeFromQueue(q, "ch_3");
    expect(q).toEqual(["ch_2", "ch_1"]);
    // When ch_3 was auto-removed on completion during queue playback, next is head (ch_2)
    expect(resolveNextQueuedFolderId(q, "ch_3", true)).toBe("ch_2");
    expect(resolveNextQueuedFolderId(q, "ch_3", false)).toBeNull();
  });
});

describe("Reading Queue 'À lire ensuite' integration (SHI-126)", () => {
  beforeEach(() => {
    resetMockBackend();
  });

  afterEach(() => {
    cleanup();
  });

  it("adds folders from context menu, reorders in modal, plays in order, advances to next queued chapter and auto-removes when completed", async () => {
    const user = userEvent.setup();
    render(<App />);

    // Open One Piece to access its chapters
    const rootGrid = await screen.findByTestId("virtualized-folder-grid");
    const onePieceBtn = within(rootGrid).getByRole("button", {
      name: /^Couverture de One Piece/i,
    });
    await user.dblClick(onePieceBtn);

    const chaptersGrid = await screen.findByTestId("virtualized-folder-grid");
    const chapterCards = within(chaptersGrid)
      .getAllByRole("button")
      .filter((btn) => btn.hasAttribute("data-selected"));
    expect(chapterCards.length).toBeGreaterThanOrEqual(2);

    // Right-click chapter 1 -> "Ajouter à la file"
    fireEvent.contextMenu(chapterCards[0], { clientX: 120, clientY: 120 });
    await user.click(
      await screen.findByRole("menuitem", { name: /^Ajouter à la file$/i }),
    );

    // Right-click chapter 2 -> "Ajouter à la file"
    fireEvent.contextMenu(chapterCards[1], { clientX: 120, clientY: 160 });
    await user.click(
      await screen.findByRole("menuitem", { name: /^Ajouter à la file$/i }),
    );

    // Sidebar badge shows 2 items
    await waitFor(() => {
      expect(screen.getByTestId("sidebar-queue-badge").textContent).toBe("2");
    });

    // Open the "À lire ensuite" modal
    await user.click(screen.getByRole("button", { name: /À lire ensuite/i }));
    const modal = await screen.findByRole("dialog", {
      name: /File À lire ensuite/i,
    });
    const queueItems = within(modal).getAllByTestId("reading-queue-item");
    expect(queueItems).toHaveLength(2);

    // Move second item up -> order flips
    const moveUpBtn = within(queueItems[1]).getByRole("button", {
      name: /^Monter /i,
    });
    await user.click(moveUpBtn);

    // Launch the queue
    await user.click(
      within(modal).getByRole("button", { name: /Lancer la file/i }),
    );

    // Viewer opens on the first queued chapter
    const viewer = await screen.findByRole("dialog", { name: /Visionneuse/i });
    expect(viewer).toBeTruthy();

    // Advance to the last page -> chapter is auto-removed from queue (badge drops to 1)
    await user.click(
      within(viewer).getByRole("button", { name: "Dernière page" }),
    );

    // Click "Chapitre suivant" (which points to the next queued chapter)
    const nextChapterBtn = await within(viewer).findByRole("button", {
      name: /Chapitre suivant : File :/i,
    });
    await user.click(nextChapterBtn);

    // Reach last page of the second chapter -> queue is now empty
    const viewerAfter = await screen.findByRole("dialog", {
      name: /Visionneuse/i,
    });
    await user.click(
      within(viewerAfter).getByRole("button", { name: "Dernière page" }),
    );

    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: /Visionneuse/i })).toBeNull();
    });

    await waitFor(() => {
      expect(screen.queryByTestId("sidebar-queue-badge")).toBeNull();
    });
  });
});
