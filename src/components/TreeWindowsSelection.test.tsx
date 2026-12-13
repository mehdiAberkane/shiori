import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { App } from "../App";

describe("Sidebar FolderTree Windows-style multi-selection & batch trash (SHI-78)", () => {
  afterEach(() => {
    cleanup();
  });

  it("supports Shift+click range, Ctrl+click toggle, Delete batch confirmation and root protection in the left tree", async () => {
    render(<App />);

    const treeNav = await screen.findByRole("navigation", {
      name: "Arborescence des dossiers",
    });
    const getTreeFolderButtons = () =>
      Array.from(treeNav.querySelectorAll("button")).filter(
        (btn) => !btn.getAttribute("aria-label")?.match(/^(Déplier|Replier)/),
      );

    const nodes = getTreeFolderButtons();
    // nodes[0] is library root, nodes[1] and nodes[2] are top-level folders
    expect(nodes.length).toBeGreaterThanOrEqual(3);

    // Click first non-root folder to set anchor, then re-query visible nodes (since clicking may expand it)
    fireEvent.click(nodes[1]);
    const updatedNodes = getTreeFolderButtons();
    fireEvent.click(updatedNodes[2], { shiftKey: true });

    expect(updatedNodes[1].getAttribute("aria-selected")).toBe("true");
    expect(updatedNodes[2].getAttribute("aria-selected")).toBe("true");

    // Ctrl+click on root adds it visually to selection, but Delete must ignore root and only propose the 2 non-root folders
    fireEvent.click(updatedNodes[0], { ctrlKey: true });
    fireEvent.keyDown(window, { key: "Delete" });

    const dialog = await screen.findByRole("dialog", {
      name: /Mettre 2 dossiers à la corbeille/i,
    });
    expect(dialog.textContent).toContain("2 dossiers");

    // Cancel keeps folders intact
    fireEvent.click(screen.getAllByRole("button", { name: "Annuler" })[0]);
    expect(screen.queryByRole("dialog")).toBeNull();

    // Right-click on a selected tree folder proposes batch trash
    fireEvent.contextMenu(updatedNodes[1], { clientX: 60, clientY: 140 });
    expect(
      screen.getByRole("menuitem", {
        name: /Mettre à la corbeille \(3 dossiers\)|Mettre à la corbeille \(2 dossiers\)/i,
      }),
    ).toBeTruthy();
  });
});
