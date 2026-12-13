import { describe, expect, it } from "vitest";
import {
  applyFolderSelectionClick,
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
});
