import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FolderEntry } from "../types/catalog";
import {
  FolderContextMenu,
  isArchiveFolderName,
} from "./FolderActionDialogs";

function makeFolder(name: string, imageCount = 12): FolderEntry {
  return {
    id: "fld_1",
    libraryId: "lib_1",
    parentId: "fld_root",
    name,
    relativePath: name,
    imageCount,
    totalImageCount: imageCount,
    subfolderCount: 0,
    coverImageId: null,
  };
}

describe("FolderContextMenu archive conversion actions (SHI-70)", () => {
  afterEach(() => {
    cleanup();
  });

  it("identifies archive filenames case-insensitively", () => {
    expect(isArchiveFolderName("Chapitre 1.cbz")).toBe(true);
    expect(isArchiveFolderName("TOME_01.CB7")).toBe(true);
    expect(isArchiveFolderName("pack.zip")).toBe(true);
    expect(isArchiveFolderName("pack.7z")).toBe(true);
    expect(isArchiveFolderName("Chapitre 1")).toBe(false);
  });

  it("offers 'Compresser en CBZ…' for image folders and 'Extraire en dossier…' for archives", () => {
    const onConvert = vi.fn();
    const onExtract = vi.fn();
    const onClose = vi.fn();

    const dirFolder = makeFolder("Chapitre 1", 10);
    const { rerender } = render(
      <FolderContextMenu
        menu={{ folder: dirFolder, x: 10, y: 10 }}
        hasClipboard={false}
        onClose={onClose}
        onCopy={vi.fn()}
        onCut={vi.fn()}
        onPasteInto={vi.fn()}
        onRename={vi.fn()}
        onExport={vi.fn()}
        onConvertToCbz={onConvert}
        onExtractArchive={onExtract}
        onTrash={vi.fn()}
      />,
    );

    const compressBtn = screen.getByRole("menuitem", {
      name: /Compresser en CBZ/i,
    });
    expect(
      screen.queryByRole("menuitem", { name: /Extraire en dossier/i }),
    ).toBeNull();
    fireEvent.click(compressBtn);
    expect(onConvert).toHaveBeenCalledWith(dirFolder);

    const archiveFolder = makeFolder("Chapitre 1.cbz", 10);
    rerender(
      <FolderContextMenu
        menu={{ folder: archiveFolder, x: 10, y: 10 }}
        hasClipboard={false}
        onClose={onClose}
        onCopy={vi.fn()}
        onCut={vi.fn()}
        onPasteInto={vi.fn()}
        onRename={vi.fn()}
        onExport={vi.fn()}
        onConvertToCbz={onConvert}
        onExtractArchive={onExtract}
        onTrash={vi.fn()}
      />,
    );

    const extractBtn = screen.getByRole("menuitem", {
      name: /Extraire en dossier/i,
    });
    expect(
      screen.queryByRole("menuitem", { name: /Compresser en CBZ/i }),
    ).toBeNull();
    fireEvent.click(extractBtn);
    expect(onExtract).toHaveBeenCalledWith(archiveFolder);
  });
});
