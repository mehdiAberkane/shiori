import { describe, expect, it } from "vitest";
import { buildFolderIndex } from "./explorer";
import {
  applyFolderSelectionClick,
  collectVisibleTreeFolderIds,
  createEmptyFolderSelection,
  pruneFolderSelection,
  selectAllFolders,
} from "./folderSelection";

describe("folderSelection (SHI-74)", () => {
  const ordered = ["f1", "f2", "f3", "f4", "f5"];

  it("handles plain click, Shift+click range, Ctrl+click toggle, Ctrl+A and pruning", () => {
    let state = createEmptyFolderSelection();

    // Plain click selects only f2 and sets anchor
    state = applyFolderSelectionClick(state, ordered, "f2");
    expect(Array.from(state.selectedIds)).toEqual(["f2"]);
    expect(state.anchorId).toBe("f2");

    // Shift+click on f4 selects f2..f4 and keeps anchor at f2
    state = applyFolderSelectionClick(state, ordered, "f4", { shiftKey: true });
    expect(Array.from(state.selectedIds)).toEqual(["f2", "f3", "f4"]);
    expect(state.anchorId).toBe("f2");

    // Shift+click backwards on f1 selects f1..f2 from anchor f2
    state = applyFolderSelectionClick(state, ordered, "f1", { shiftKey: true });
    expect(Array.from(state.selectedIds)).toEqual(["f1", "f2"]);

    // Ctrl+click toggles f5 in and f1 out
    state = applyFolderSelectionClick(state, ordered, "f5", { ctrlKey: true });
    expect(Array.from(state.selectedIds).sort()).toEqual(["f1", "f2", "f5"]);
    state = applyFolderSelectionClick(state, ordered, "f1", { ctrlKey: true });
    expect(Array.from(state.selectedIds).sort()).toEqual(["f2", "f5"]);

    // Select all
    state = selectAllFolders(ordered);
    expect(state.selectedIds.size).toBe(5);

    // Prune drops missing IDs
    const pruned = pruneFolderSelection(state, new Set(["f2", "f4"]));
    expect(Array.from(pruned.selectedIds).sort()).toEqual(["f2", "f4"]);
    expect(pruned.anchorId).toBeNull();
  });

  it("collects visible tree folder IDs in visual pre-order respecting expandedIds (SHI-78)", () => {
    const folders = [
      { id: "root", libraryId: "l", parentId: null, name: "Root", relativePath: "", imageCount: 0, totalImageCount: 0, subfolderCount: 2, coverImageId: null },
      { id: "a", libraryId: "l", parentId: "root", name: "A", relativePath: "A", imageCount: 0, totalImageCount: 0, subfolderCount: 1, coverImageId: null },
      { id: "a1", libraryId: "l", parentId: "a", name: "A1", relativePath: "A/A1", imageCount: 2, totalImageCount: 2, subfolderCount: 0, coverImageId: null },
      { id: "b", libraryId: "l", parentId: "root", name: "B", relativePath: "B", imageCount: 2, totalImageCount: 2, subfolderCount: 0, coverImageId: null },
    ];
    const index = buildFolderIndex(folders);
    expect(collectVisibleTreeFolderIds(index, new Set(["root"]))).toEqual([
      "root",
      "a",
      "b",
    ]);
    expect(collectVisibleTreeFolderIds(index, new Set(["root", "a"]))).toEqual([
      "root",
      "a",
      "a1",
      "b",
    ]);
  });
});
