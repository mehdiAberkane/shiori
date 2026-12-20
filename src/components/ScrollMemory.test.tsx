import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { App } from "../App";

describe("Folder listing scroll position persistence (SHI-75)", () => {
  afterEach(() => {
    cleanup();
  });

  it("remembers exact scrollTop when opening a subfolder and restores it when navigating back", async () => {
    render(<App />);

    // Wait for initial folder grid to mount in demo library
    const grid = await screen.findByTestId("virtualized-folder-grid");
    expect(grid.scrollTop).toBe(0);

    // Simulate scrolling halfway down the folder listing and flush the rAF scroll handler
    grid.scrollTop = 640;
    fireEvent.scroll(grid);
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    expect(grid.scrollTop).toBe(640);

    // Open a subfolder (e.g. "One Piece" or first folder card inside the grid)
    const folderButtons = grid.querySelectorAll("button");
    expect(folderButtons.length).toBeGreaterThan(0);
    fireEvent.dblClick(folderButtons[0]);

    // Wait for navigation (Back button becomes enabled)
    const backBtn = await screen.findByRole("button", {
      name: /^Précédent$/i,
    });
    expect((backBtn as HTMLButtonElement).disabled).toBe(false);

    // Navigate back -> scrollTop must be restored to 640
    fireEvent.click(backBtn);
    await waitFor(() => {
      expect(screen.getByTestId("virtualized-folder-grid").scrollTop).toBe(640);
    });
  });
});
