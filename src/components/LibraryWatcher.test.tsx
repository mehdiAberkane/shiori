import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "../App";
import { emitMockLibraryChanged, resetMockBackend } from "../dev/mockBackend";

describe("Real-time library watcher badges and notifications (SHI-29)", () => {
  beforeEach(() => {
    resetMockBackend();
  });

  afterEach(() => {
    cleanup();
  });

  it("displays 'Nouveau' badge on newly detected folders and library counter, and clears on open", async () => {
    const user = userEvent.setup();
    render(<App />);

    const grid = await screen.findByTestId("virtualized-folder-grid");
    expect(within(grid).queryByTestId("folder-new-badge")).toBeNull();

    // Simulate real-time filesystem watcher event reporting Berserk as newly added
    act(() => {
      emitMockLibraryChanged({
        libraryId: "lib_demo_mangas",
        libraryName: "Collection Manga (Démo)",
        addedFolderIds: ["fld_demo_berserk"],
        folderCount: 6,
        imageCount: 8,
      });
    });

    // Library badge (+1) and folder "Nouveau" badge appear automatically
    const libCounter = await screen.findByTestId("library-new-count-lib_demo_mangas");
    expect(libCounter.textContent).toBe("+1");
    const newBadges = await within(grid).findAllByTestId("folder-new-badge");
    expect(newBadges).toHaveLength(1);
    expect(newBadges[0].textContent).toBe("Nouveau");

    // Opening the folder clears its "Nouveau" badge and library counter
    await user.dblClick(
      within(grid).getByRole("button", { name: /^Couverture de Berserk/i }),
    );
    expect(screen.queryByTestId("library-new-count-lib_demo_mangas")).toBeNull();
  });

  it("keeps the image viewer and current folder open on library-changed events (SHI-46)", async () => {
    const user = userEvent.setup();
    render(<App />);

    // Navigate into Berserk -> Tome 01 and open the viewer
    const grid = await screen.findByTestId("virtualized-folder-grid");
    await user.dblClick(
      within(grid).getByRole("button", { name: /^Couverture de Berserk/i }),
    );
    const berserkGrid = await screen.findByTestId("virtualized-folder-grid");
    await user.dblClick(
      within(berserkGrid).getByRole("button", { name: /^Couverture de Arc Âge d'Or/i }),
    );
    const readBtn = await screen.findByRole("button", { name: /^Lire/i });
    await user.click(readBtn);

    // Viewer dialog is open
    expect(await screen.findByRole("dialog", { name: /Visionneuse/i })).toBeTruthy();

    // Emit a real-time library-changed event for the active library while reading
    act(() => {
      emitMockLibraryChanged({
        libraryId: "lib_demo_mangas",
        libraryName: "Collection Manga (Démo)",
        addedFolderIds: ["fld_demo_onepiece"],
        folderCount: 6,
        imageCount: 8,
      });
    });

    // Viewer must remain open and breadcrumb must stay on Arc Âge d'Or
    expect(screen.getByRole("dialog", { name: /Visionneuse/i })).toBeTruthy();
    const breadcrumb = screen.getByRole("navigation", { name: "Fil d'Ariane" });
    expect(within(breadcrumb).getByText("Arc Âge d'Or")).toBeTruthy();
  });
});
