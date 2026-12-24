import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useExplorerSelection } from "./useExplorerSelection";

describe("useExplorerSelection (SHI-119)", () => {
  it("supports single click, Shift range, Ctrl toggle, Select All, prune, and clear", () => {
    const { result } = renderHook(() => useExplorerSelection());
    const visible = ["f1", "f2", "f3", "f4"];

    act(() => {
      result.current.selectFolderClick(visible, "f1", {});
    });
    expect(Array.from(result.current.folderSelection.selectedIds)).toEqual([
      "f1",
    ]);

    act(() => {
      result.current.selectFolderClick(visible, "f3", { shiftKey: true });
    });
    expect(Array.from(result.current.folderSelection.selectedIds)).toEqual([
      "f1",
      "f2",
      "f3",
    ]);

    act(() => {
      result.current.selectFolderClick(visible, "f2", { ctrlKey: true });
    });
    expect(Array.from(result.current.folderSelection.selectedIds)).toEqual([
      "f1",
      "f3",
    ]);

    act(() => {
      result.current.pruneFolders(new Set(["f1", "f4"]));
    });
    expect(Array.from(result.current.folderSelection.selectedIds)).toEqual([
      "f1",
    ]);

    act(() => {
      result.current.selectAllVisibleImages(["img1", "img2"]);
    });
    expect(result.current.folderSelection.selectedIds.size).toBe(0);
    expect(Array.from(result.current.imageSelection.selectedIds)).toEqual([
      "img1",
      "img2",
    ]);

    act(() => {
      result.current.selectImageClick(["img1", "img2"], "img1", {
        ctrlKey: true,
      });
    });
    expect(Array.from(result.current.imageSelection.selectedIds)).toEqual([
      "img2",
    ]);

    act(() => {
      result.current.pruneImages(new Set(["img1"]));
    });
    expect(result.current.imageSelection.selectedIds.size).toBe(0);

    act(() => {
      result.current.selectAllVisibleFolders(visible);
    });
    expect(result.current.folderSelection.selectedIds.size).toBe(4);

    act(() => {
      result.current.clearAllSelections();
    });
    expect(result.current.folderSelection.selectedIds.size).toBe(0);
    expect(result.current.imageSelection.selectedIds.size).toBe(0);
  });
});
