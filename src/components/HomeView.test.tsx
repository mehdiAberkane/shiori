import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "../App";
import { mockUpdateReadingProgress, resetMockBackend } from "../dev/mockBackend";
import { buildHomeDashboard, findNextUnreadChapter } from "../lib/homeDashboard";
import type { FolderEntry, ReadingProgress } from "../types/catalog";

function makeFolder(
  id: string,
  name: string,
  parentId: string | null,
  imageCount: number,
  addedAtMs: number,
): FolderEntry {
  return {
    id,
    libraryId: "lib_1",
    parentId,
    name,
    relativePath: name,
    imageCount,
    subfolderCount: 0,
    totalImageCount: imageCount,
    coverImageId: imageCount > 0 ? `cov_${id}` : null,
    addedAtMs,
  };
}

describe("Home screen: Continue reading, Recently added & Recently read (SHI-30)", () => {
  beforeEach(() => {
    resetMockBackend();
  });

  afterEach(() => {
    cleanup();
  });

  it("builds dashboard rows and finds the next unread chapter in natural order", () => {
    const folders: FolderEntry[] = [
      makeFolder("root", "Mangas", null, 0, 100),
      makeFolder("ch1", "Chapitre 1", "series", 10, 200),
      makeFolder("ch2", "Chapitre 2", "series", 10, 300),
      makeFolder("ch10", "Chapitre 10", "series", 10, 500),
    ];
    const progress: Record<string, ReadingProgress> = {
      ch1: {
        folderId: "ch1",
        lastPageIndex: 3,
        totalPages: 10,
        completed: false,
        updatedAtMs: 1000,
      },
      ch2: {
        folderId: "ch2",
        lastPageIndex: 9,
        totalPages: 10,
        completed: true,
        updatedAtMs: 900,
      },
    };

    expect(findNextUnreadChapter(folders, folders[1], progress)?.id).toBe("ch10");

    const dash = buildHomeDashboard(folders, progress);
    expect(dash.continueReading.map((i) => i.folder.id)).toEqual(["ch1"]);
    expect(dash.continueReading[0].resumePageIndex).toBe(3);
    expect(dash.continueReading[0].nextUnreadChapter?.id).toBe("ch10");
    expect(dash.recentlyAdded.map((f) => f.id)).toEqual(["ch10", "ch2", "ch1"]);
    expect(dash.recentlyRead.map((r) => r.folder.id)).toEqual(["ch1", "ch2"]);
  });

  it("opens Home with Alt+H, shows empty state when no reading started, and resumes or opens next unread chapter", async () => {
    const user = userEvent.setup();
    render(<App />);

    // Open Home via Alt+H shortcut -> shows empty continue-reading message + recently added
    await screen.findByTestId("virtualized-folder-grid");
    fireEvent.keyDown(window, { key: "h", altKey: true });
    const homeSection = await screen.findByRole("region", { name: /Accueil Shiori/i });
    expect(within(homeSection).getByText(/Aucune lecture en cours/i)).toBeTruthy();
    expect(within(homeSection).getByText(/Récemment ajoutés/i)).toBeTruthy();

    // Seed an in-progress chapter (One Piece / Chapitre 1 on page 2 of 3) and remount
    cleanup();
    resetMockBackend();
    mockUpdateReadingProgress("fld_demo_ch1", 1, 3);
    render(<App />);

    await screen.findByTestId("virtualized-folder-grid");
    await user.click(screen.getByRole("button", { name: /^Accueil$/i }));
    const populatedHome = await screen.findByRole("region", { name: /Accueil Shiori/i });

    // Next unread chapter button (Chapitre 2) is shown
    expect(
      within(populatedHome).getByRole("button", {
        name: /Chapitre suivant non lu : Chapitre 2/i,
      }),
    ).toBeTruthy();

    // Clicking the in-progress card resumes directly in the viewer at page 2
    await user.click(within(populatedHome).getByText(/Page 2 \/ 3/i));
    const viewer = await screen.findByRole("dialog", { name: /Visionneuse — Chapitre 1/i });
    expect(within(viewer).getByText(/^2 \/ 3$/)).toBeTruthy();
  }, 15_000);
});
