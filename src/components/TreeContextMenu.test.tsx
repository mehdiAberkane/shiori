import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { App } from "../App";

describe("FolderTree right-click context menu and quick copy (SHI-77)", () => {
  afterEach(() => {
    cleanup();
  });

  it("opens FolderContextMenu with 'Copie rapide' on right-click in the left sidebar tree", async () => {
    render(<App />);

    const treeNav = await screen.findByRole("navigation", {
      name: "Arborescence des dossiers",
    });

    // Find a non-root folder in the tree (e.g. "One Piece" or second folder button)
    const folderButtons = Array.from(treeNav.querySelectorAll("button")).filter(
      (btn) => !btn.getAttribute("aria-label")?.match(/^(Déplier|Replier)/),
    );
    expect(folderButtons.length).toBeGreaterThan(1);

    const targetBtn = folderButtons[1];
    fireEvent.contextMenu(targetBtn, { clientX: 80, clientY: 160 });

    const menu = await screen.findByRole("menu");
    expect(menu).toBeTruthy();

    const quickCopyItem = screen.getByRole("menuitem", {
      name: /Copie rapide/i,
    });
    expect(quickCopyItem).toBeTruthy();

    fireEvent.click(quickCopyItem);
    // Context menu closes after triggering quick copy
    expect(screen.queryByRole("menu")).toBeNull();
  });
});
