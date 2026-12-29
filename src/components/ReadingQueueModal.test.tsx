import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ReadingQueueModal } from "./ReadingQueueModal";

const makeFolder = (id: string, name: string) => ({
  id,
  libraryId: "lib_1",
  parentId: "root",
  name,
  relativePath: name,
  imageCount: 12,
  subfolderCount: 0,
  totalImageCount: 12,
  coverImageId: `img_${id}`,
});

describe("ReadingQueueModal", () => {
  it("supports play, reorder, move up/down, remove, and clear actions", () => {
    const onClose = vi.fn();
    const onStartQueue = vi.fn();
    const onPlayItem = vi.fn();
    const onMoveItem = vi.fn();
    const onReorderItem = vi.fn();
    const onRemoveItem = vi.fn();
    const onClearQueue = vi.fn();

    const f1 = makeFolder("f1", "Chapitre 1");
    const f2 = makeFolder("f2", "Chapitre 2");

    render(
      <ReadingQueueModal
        items={[
          { folderId: "f1", folder: f1 },
          { folderId: "f2", folder: f2 },
        ]}
        onClose={onClose}
        onStartQueue={onStartQueue}
        onPlayItem={onPlayItem}
        onMoveItem={onMoveItem}
        onReorderItem={onReorderItem}
        onRemoveItem={onRemoveItem}
        onClearQueue={onClearQueue}
      />,
    );

    const buttons = screen.getAllByRole("button");
    for (const btn of buttons) {
      if (!btn.hasAttribute("disabled")) {
        fireEvent.click(btn);
      }
    }

    expect(onStartQueue).toHaveBeenCalled();
    expect(onPlayItem).toHaveBeenCalled();
    expect(onMoveItem).toHaveBeenCalled();
    expect(onRemoveItem).toHaveBeenCalled();
    expect(onClearQueue).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });
});
