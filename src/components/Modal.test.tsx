import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Modal } from "./Modal";
import { RenameFolderDialog, TrashConfirmDialog } from "./FolderActionDialogs";
import { BookmarksModal } from "./BookmarksModal";
import type { FolderEntry } from "../types/catalog";

const sampleFolder: FolderEntry = {
  id: "folder_1",
  libraryId: "lib_1",
  name: "Chapitre 1",
  parentId: "root_1",
  relativePath: "Chapitre 1",
  imageCount: 12,
  subfolderCount: 0,
  totalImageCount: 12,
  coverImageId: null,
};

describe("Modal accessibility & focus management (SHI-112)", () => {
  afterEach(() => {
    cleanup();
  });

  it("focuses initial target, traps Tab/Shift+Tab, closes on Escape, and restores previous focus", () => {
    const onClose = vi.fn();
    const trigger = document.createElement("button");
    trigger.textContent = "Open";
    document.body.appendChild(trigger);
    trigger.focus();
    expect(document.activeElement).toBe(trigger);

    const { unmount } = render(
      <Modal ariaLabel="Test modal" onClose={onClose}>
        <div>
          <button type="button">First</button>
          <button type="button" data-autofocus="true">
            Primary
          </button>
        </div>
      </Modal>,
    );

    const first = screen.getByRole("button", { name: "First" });
    const primary = screen.getByRole("button", { name: "Primary" });
    expect(document.activeElement).toBe(primary);

    // Tab from last wraps to first
    fireEvent.keyDown(window, { key: "Tab" });
    expect(document.activeElement).toBe(first);

    // Shift+Tab from first wraps to last
    fireEvent.keyDown(window, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(primary);

    // Escape closes modal
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);

    // Unmount restores focus to trigger
    unmount();
    expect(document.activeElement).toBe(trigger);
    trigger.remove();
  });

  it("closes RenameFolderDialog, TrashConfirmDialog and BookmarksModal on Escape and autofocuses confirm button on TrashConfirmDialog", () => {
    const onCancel = vi.fn();
    const onConfirm = vi.fn();

    const { unmount: unmountRename } = render(
      <RenameFolderDialog
        folder={sampleFolder}
        onCancel={onCancel}
        onConfirm={onConfirm}
      />,
    );
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onCancel).toHaveBeenCalledTimes(1);
    unmountRename();

    const onCancelTrash = vi.fn();
    const { unmount: unmountTrash } = render(
      <TrashConfirmDialog
        folder={sampleFolder}
        onCancel={onCancelTrash}
        onConfirm={onConfirm}
      />,
    );
    const confirmBtn = screen.getByRole("button", {
      name: "Mettre à la corbeille",
    });
    expect(document.activeElement).toBe(confirmBtn);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onCancelTrash).toHaveBeenCalledTimes(1);
    unmountTrash();

    const onCloseBookmarks = vi.fn();
    render(
      <BookmarksModal
        bookmarks={[]}
        onClose={onCloseBookmarks}
        onOpenBookmark={vi.fn()}
        onRemoveBookmark={vi.fn()}
      />,
    );
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onCloseBookmarks).toHaveBeenCalledTimes(1);
  });
});
