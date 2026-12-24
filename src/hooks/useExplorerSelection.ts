import { useCallback, useState } from "react";
import {
  applyFolderSelectionClick,
  createEmptyFolderSelection,
  pruneFolderSelection,
  selectAllFolders,
  type FolderSelectionState,
} from "../lib/folderSelection";

export interface SelectionModifiers {
  shiftKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
}

/**
 * Encapsulates Windows-style folder & image selection state (single, Shift range,
 * Ctrl/Meta toggle, Select All, pruning and clearing).
 */
export function useExplorerSelection() {
  const [folderSelection, setFolderSelection] = useState<FolderSelectionState>(
    () => createEmptyFolderSelection(),
  );
  const [imageSelection, setImageSelection] = useState<FolderSelectionState>(
    () => createEmptyFolderSelection(),
  );

  const clearFolderSelection = useCallback(() => {
    setFolderSelection((prev) =>
      prev.selectedIds.size === 0 && prev.anchorId === null
        ? prev
        : createEmptyFolderSelection(),
    );
  }, []);

  const clearImageSelection = useCallback(() => {
    setImageSelection((prev) =>
      prev.selectedIds.size === 0 && prev.anchorId === null
        ? prev
        : createEmptyFolderSelection(),
    );
  }, []);

  const clearAllSelections = useCallback(() => {
    clearFolderSelection();
    clearImageSelection();
  }, [clearFolderSelection, clearImageSelection]);

  const selectFolderClick = useCallback(
    (
      orderedVisibleIds: readonly string[],
      clickedId: string,
      modifiers: SelectionModifiers,
    ) => {
      setFolderSelection((prev) =>
        applyFolderSelectionClick(prev, orderedVisibleIds, clickedId, modifiers),
      );
    },
    [],
  );

  const selectImageClick = useCallback(
    (
      orderedVisibleIds: readonly string[],
      clickedId: string,
      modifiers: SelectionModifiers,
    ) => {
      setImageSelection((prev) =>
        applyFolderSelectionClick(prev, orderedVisibleIds, clickedId, modifiers),
      );
    },
    [],
  );

  const selectAllVisibleFolders = useCallback(
    (visibleIds: readonly string[]) => {
      setImageSelection(createEmptyFolderSelection());
      setFolderSelection(selectAllFolders(visibleIds));
    },
    [],
  );

  const selectAllVisibleImages = useCallback(
    (visibleIds: readonly string[]) => {
      setFolderSelection(createEmptyFolderSelection());
      setImageSelection(selectAllFolders(visibleIds));
    },
    [],
  );

  const pruneFolders = useCallback((validIds: ReadonlySet<string>) => {
    setFolderSelection((prev) => pruneFolderSelection(prev, validIds));
  }, []);

  const pruneImages = useCallback((validIds: ReadonlySet<string>) => {
    setImageSelection((prev) => pruneFolderSelection(prev, validIds));
  }, []);

  return {
    folderSelection,
    setFolderSelection,
    imageSelection,
    setImageSelection,
    clearFolderSelection,
    clearImageSelection,
    clearAllSelections,
    selectFolderClick,
    selectImageClick,
    selectAllVisibleFolders,
    selectAllVisibleImages,
    pruneFolders,
    pruneImages,
  };
}
