import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { VirtualizedFolderGrid } from "./VirtualizedFolderGrid";

describe("VirtualizedFolderGrid missing pages badge (SHI-167)", () => {
  it("displays missing pages badge with formatted hover tooltip", () => {
    render(
      <VirtualizedFolderGrid
        folders={[
          {
            id: "fld_ch1",
            libraryId: "lib_1",
            parentId: "fld_root",
            name: "Chapitre 1",
            relativePath: "Chapitre 1",
            imageCount: 10,
            subfolderCount: 0,
            totalImageCount: 10,
            coverImageId: "img_1",
            missingPages: [3, 7, 8, 9],
          },
        ]}
        selectedFolderId={null}
        showRelativePath={false}
        onOpenFolder={vi.fn()}
      />,
    );

    const badge = screen.getByTestId("folder-missing-pages-badge");
    expect(badge.textContent).toContain("4 pages manquantes");
    expect(badge.getAttribute("title")).toBe("Pages manquantes : 3, 7-9");
  });

  it("displays missing chapters badge on series folders in classic grid (SHI-166)", () => {
    render(
      <VirtualizedFolderGrid
        folders={[
          {
            id: "fld_series",
            libraryId: "lib_1",
            parentId: "fld_root",
            name: "One Piece",
            relativePath: "One Piece",
            imageCount: 0,
            subfolderCount: 5,
            totalImageCount: 100,
            coverImageId: "img_1",
          },
        ]}
        selectedFolderId={null}
        showRelativePath={false}
        missingChaptersByFolder={new Map([["fld_series", [2, 5, 6, 7]]])}
        onOpenFolder={vi.fn()}
      />,
    );

    const badge = screen.getByTestId("folder-missing-chapters-badge");
    expect(badge.textContent).toContain("4 manquants");
    expect(badge.getAttribute("title")).toBe("Chapitres manquants : 2, 5-7");
  });
});
