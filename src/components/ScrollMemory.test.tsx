import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../App";
import { resetMockBackend } from "../dev/mockBackend";
import type { ImageEntry } from "../types/catalog";
import { VirtualizedImageGrid } from "./VirtualizedImageGrid";

describe("Folder & chapter scroll position persistence (SHI-75)", () => {
  beforeEach(() => {
    resetMockBackend();
  });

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

  it("scrolls VirtualizedImageGrid to the exact row of the last viewed page", () => {
    const pages: ImageEntry[] = Array.from({ length: 60 }, (_, i) => ({
      id: `p_${i + 1}`,
      name: `${String(i + 1).padStart(3, "0")}.png`,
      extension: "png",
      sizeBytes: 120_000,
      modifiedMs: 1_760_000_000_000,
      isAnimatedGif: false,
      width: 800,
      height: 1200,
    }));

    const onScrollTopChange = vi.fn();
    const { rerender } = render(
      <VirtualizedImageGrid
        images={pages}
        onOpenPage={vi.fn()}
        onScrollTopChange={onScrollTopChange}
      />,
    );

    const grid = screen.getByTestId("virtualized-image-grid");
    expect(grid.scrollTop).toBe(0);

    // Default 6 columns, normal rowHeight = 252 -> page index 30 is row 5 -> scrollTop = 5 * 252 = 1260
    rerender(
      <VirtualizedImageGrid
        images={pages}
        onOpenPage={vi.fn()}
        onScrollTopChange={onScrollTopChange}
        scrollToIndexRequest={{ index: 30, token: 1 }}
      />,
    );

    expect(grid.scrollTop).toBe(5 * 252);
    expect(onScrollTopChange).toHaveBeenCalledWith(5 * 252);
  });

  it("highlights and positions the chapter grid on the page where the user closed the viewer", async () => {
    const user = userEvent.setup();
    render(<App />);

    // Open One Piece -> first chapter (3 images)
    const folderGrid = await screen.findByTestId("virtualized-folder-grid");
    const onePieceBtn = within(folderGrid).getByRole("button", {
      name: /^Couverture de One Piece/i,
    });
    await user.dblClick(onePieceBtn);

    const subGrid = await screen.findByTestId("virtualized-folder-grid");
    const firstChapter = within(subGrid).getAllByRole("button", {
      name: /^Couverture de /i,
    })[0];
    await user.dblClick(firstChapter);

    const imageGrid = await screen.findByTestId("virtualized-image-grid");
    const getImageCards = () =>
      within(imageGrid)
        .getAllByRole("button")
        .filter((btn) => btn.hasAttribute("data-selected"));

    // Open page 1 (index 0) in viewer
    await user.dblClick(getImageCards()[0]);
    expect(
      await screen.findByRole("dialog", { name: /Visionneuse/i }),
    ).toBeTruthy();

    // Advance two pages to page 3 (index 2), then close viewer with Escape
    fireEvent.keyDown(window, { key: "ArrowRight" });
    fireEvent.keyDown(window, { key: "ArrowRight" });
    await waitFor(() => {
      expect(screen.getByText(/3 \/ 3/)).toBeTruthy();
    });

    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: /Visionneuse/i })).toBeNull();
    });

    // The 3rd image card (index 2) must now be selected as the stopped position
    await waitFor(() => {
      const cards = getImageCards();
      expect(cards[2].getAttribute("data-selected")).toBe("true");
      expect(cards[0].getAttribute("data-selected")).toBe("false");
    });

    // Re-open page 1, navigate to page 2 (index 1), and close with mouse Back button (button === 3)
    await user.dblClick(getImageCards()[0]);
    expect(
      await screen.findByRole("dialog", { name: /Visionneuse/i }),
    ).toBeTruthy();

    fireEvent.keyDown(window, { key: "ArrowRight" });
    await waitFor(() => {
      expect(screen.getByText(/2 \/ 3/)).toBeTruthy();
    });

    fireEvent.mouseUp(window, { button: 3 });
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: /Visionneuse/i })).toBeNull();
    });

    // The 2nd image card (index 1) must be selected when exiting via mouse Back button
    await waitFor(() => {
      const cards = getImageCards();
      expect(cards[1].getAttribute("data-selected")).toBe("true");
      expect(cards[0].getAttribute("data-selected")).toBe("false");
    });
  });
});
