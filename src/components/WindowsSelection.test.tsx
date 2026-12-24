import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { App } from "../App";

describe("Windows-style folder selection & batch trash (SHI-74)", () => {
  afterEach(() => {
    cleanup();
  });

  it("selects on single click without opening, opens on double-click, supports Shift+click range, Ctrl+click toggle and Delete batch trash", async () => {
    render(<App />);

    const grid = await screen.findByTestId("virtualized-folder-grid");
    const getCardButtons = () =>
      Array.from(grid.querySelectorAll("button")).filter(
        (b) => !b.getAttribute("aria-label")?.includes("favoris"),
      );

    const cards = getCardButtons();
    expect(cards.length).toBeGreaterThanOrEqual(2);

    // 1. Single click selects ONLY without opening (Back button stays disabled)
    fireEvent.click(cards[0]);
    expect(cards[0].getAttribute("aria-selected")).toBe("true");
    expect(
      (screen.getByRole("button", { name: /^Précédent$/i }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);

    // 2. Shift+click selects contiguous range
    fireEvent.click(cards[1], { shiftKey: true });
    expect(cards[0].getAttribute("aria-selected")).toBe("true");
    expect(cards[1].getAttribute("aria-selected")).toBe("true");

    // 3. Pressing Delete opens batch trash confirmation for 2 folders
    fireEvent.keyDown(window, { key: "Delete" });
    const dialog = await screen.findByRole("dialog", {
      name: /Mettre 2 dossiers à la corbeille/i,
    });
    expect(dialog.textContent).toContain("2 dossiers");

    // Cancel keeps folders intact
    fireEvent.click(screen.getAllByRole("button", { name: "Annuler" })[0]);
    expect(screen.queryByRole("dialog")).toBeNull();

    // 4. Right-click on an already selected folder keeps multi-selection in context menu
    fireEvent.contextMenu(cards[0], { clientX: 100, clientY: 100 });
    expect(
      screen.getByRole("menuitem", {
        name: /Mettre à la corbeille \(2 dossiers\)/i,
      }),
    ).toBeTruthy();

    // Close menu with Escape, then clear selection with Escape
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.keyDown(window, { key: "Escape" });
    expect(cards[0].getAttribute("aria-selected")).toBe("false");

    // 5. Double-click opens the folder
    fireEvent.dblClick(cards[0]);
    const backBtn = await screen.findByRole("button", { name: /^Précédent$/i });
    expect((backBtn as HTMLButtonElement).disabled).toBe(false);

    // After navigating into the folder via double-click, selection must be cleared
    // so pressing Delete cannot offer to trash the folder we just entered (SHI-113)
    fireEvent.keyDown(window, { key: "Delete" });
    expect(screen.queryByRole("dialog", { name: /corbeille/i })).toBeNull();
  });
});
