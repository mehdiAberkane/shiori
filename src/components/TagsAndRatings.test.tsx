import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "../App";
import { resetMockBackend } from "../dev/mockBackend";
import { sortFolders } from "../lib/explorer";
import { getTagBadgeClass, pickRandomFolder } from "../lib/folderTags";
import type { FolderEntry, FolderMetadata, ReadingProgress } from "../types/catalog";

function makeFolder(id: string, name: string, pages: number): FolderEntry {
  return {
    id,
    libraryId: "lib_1",
    parentId: "root",
    name,
    relativePath: name,
    imageCount: pages,
    subfolderCount: 0,
    totalImageCount: pages,
    coverImageId: null,
  };
}

describe("Custom tags, 5-star ratings, multi-criteria sort and filtered random folder (SHI-10)", () => {
  beforeEach(() => {
    resetMockBackend();
  });

  afterEach(() => {
    cleanup();
  });

  it("sorts folders by rating, progress and updated timestamp and picks random folder from filtered pool", () => {
    const folders = [
      makeFolder("f1", "Alpha", 10),
      makeFolder("f2", "Beta", 20),
      makeFolder("f3", "Gamma", 30),
    ];
    const metadataByFolder: Record<string, FolderMetadata> = {
      f1: { folderId: "f1", favorite: false, tags: ["Seinen"], rating: 2, updatedAtMs: 300 },
      f2: { folderId: "f2", favorite: true, tags: ["Action"], rating: 5, updatedAtMs: 100 },
      f3: { folderId: "f3", favorite: false, tags: ["Seinen"], rating: 4, updatedAtMs: 200 },
    };
    const progressByFolder: Record<string, ReadingProgress> = {
      f1: { folderId: "f1", lastPageIndex: 9, totalPages: 10, completed: true, updatedAtMs: 10 },
      f2: { folderId: "f2", lastPageIndex: 4, totalPages: 20, completed: false, updatedAtMs: 10 },
    };

    expect(
      sortFolders(folders, "rating", "desc", undefined, { metadataByFolder }).map((f) => f.id),
    ).toEqual(["f2", "f3", "f1"]);

    expect(
      sortFolders(folders, "progress", "desc", undefined, { progressByFolder }).map((f) => f.id),
    ).toEqual(["f1", "f2", "f3"]);

    expect(
      sortFolders(folders, "updated", "desc", undefined, { metadataByFolder }).map((f) => f.id),
    ).toEqual(["f1", "f3", "f2"]);

    expect(getTagBadgeClass("Seinen", { Seinen: "amber" })).toContain("amber");
    expect(getTagBadgeClass("AutoColor")).toContain("border-");

    // pickRandomFolder excludes current folder when other candidates exist
    expect(pickRandomFolder(folders, "f1", () => 0)?.id).toBe("f2");
    expect(pickRandomFolder([], null)).toBeNull();
  });

  it("rates folders via mouse and keyboard, edits colored tags, filters by tag/unread, and opens a random filtered folder", async () => {
    const user = userEvent.setup();
    render(<App />);

    // Open Berserk folder
    const grid = await screen.findByTestId("virtualized-folder-grid");
    await user.dblClick(within(grid).getByRole("button", { name: /^Couverture de Berserk/i }));

    // Rate 4 stars via mouse
    const ratingGroup = await screen.findByRole("radiogroup", {
      name: /Note de Berserk sur 5 étoiles/i,
    });
    await user.click(within(ratingGroup).getByRole("radio", { name: /^4 étoiles$/i }));
    expect(
      within(ratingGroup)
        .getByRole("radio", { name: /^4 étoiles$/i })
        .getAttribute("aria-checked"),
    ).toBe("true");

    // Keyboard navigation on rating group (ArrowRight -> 5, 0 -> clear, 5 -> 5)
    fireEvent.keyDown(ratingGroup, { key: "ArrowRight" });
    await waitFor(() => {
      expect(
        within(ratingGroup)
          .getByRole("radio", { name: /^5 étoiles$/i })
          .getAttribute("aria-checked"),
      ).toBe("true");
    });
    fireEvent.keyDown(ratingGroup, { key: "0" });
    await waitFor(() => {
      expect(
        within(ratingGroup)
          .getByRole("radio", { name: /^5 étoiles$/i })
          .getAttribute("aria-checked"),
      ).toBe("false");
    });
    fireEvent.keyDown(ratingGroup, { key: "5" });
    await waitFor(() => {
      expect(
        within(ratingGroup)
          .getByRole("radio", { name: /^5 étoiles$/i })
          .getAttribute("aria-checked"),
      ).toBe("true");
    });

    // Add a colored tag "Seinen"
    await user.click(screen.getByRole("button", { name: /Couleur Ambre/i }));
    const tagInput = screen.getByRole("textbox", { name: /Nouveau tag/i });
    await user.type(tagInput, "Seinen{Enter}");
    expect(await screen.findByText("Seinen")).toBeTruthy();

    // Add and remove a temporary tag
    await user.type(tagInput, "TempTag");
    await user.click(screen.getByRole("button", { name: /Ajouter le tag/i }));
    expect(await screen.findByText("TempTag")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /Retirer le tag TempTag/i }));
    expect(screen.queryByText("TempTag")).toBeNull();

    // Return to parent, filter by tag "Seinen", sort by rating, toggle Unread, and click Random
    await user.click(screen.getByRole("button", { name: /Dossier parent/i }));
    const tagFilter = await screen.findByRole("combobox", { name: /Filtrer par tag/i });
    await user.selectOptions(tagFilter, "Seinen");

    const filteredGrid = await screen.findByTestId("virtualized-folder-grid");
    expect(
      within(filteredGrid).getByRole("button", { name: /^Couverture de Berserk/i }),
    ).toBeTruthy();

    await user.selectOptions(
      screen.getByRole("combobox", { name: /Trier les dossiers/i }),
      "rating",
    );
    await user.click(screen.getByRole("button", { name: /^Non lus$/i }));

    // Open random folder from the filtered pool (only Berserk matches Seinen)
    await user.click(
      screen.getByRole("button", { name: /Ouvrir un dossier au hasard/i }),
    );
    expect(
      await screen.findByText(/Dossier aléatoire ouvert : « Berserk »/i),
    ).toBeTruthy();
  });
});
