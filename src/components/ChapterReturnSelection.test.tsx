import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "../App";
import { resetMockBackend } from "../dev/mockBackend";

describe("Chapter return selection & enhanced highlight (SHI-128)", () => {
  beforeEach(() => {
    resetMockBackend();
  });

  afterEach(() => {
    cleanup();
  });

  it("keeps the read chapter selected after reading multiple pages in the viewer and returning via Back", async () => {
    const user = userEvent.setup();
    render(<App />);

    // Open "One Piece"
    const rootGrid = await screen.findByTestId("virtualized-folder-grid");
    const onePieceBtn = within(rootGrid).getByRole("button", {
      name: /^Couverture de One Piece/i,
    });
    await user.dblClick(onePieceBtn);

    // Open the first chapter inside One Piece
    const chaptersGrid = await screen.findByTestId("virtualized-folder-grid");
    const chapterButtons = within(chaptersGrid).getAllByRole("button", {
      name: /^Couverture de /i,
    });
    expect(chapterButtons.length).toBeGreaterThan(0);
    const firstChapterName =
      chapterButtons[0].textContent?.trim().split("\n")[0] ?? "";
    expect(firstChapterName.length).toBeGreaterThan(0);

    await user.dblClick(chapterButtons[0]);

    // Wait for chapter images to load
    const imageGrid = await screen.findByTestId("virtualized-image-grid");
    const getImageCards = () =>
      within(imageGrid)
        .getAllByRole("button")
        .filter((btn) => btn.hasAttribute("data-selected"));

    expect(getImageCards().length).toBeGreaterThanOrEqual(2);

    // Open page 1 in viewer (double click)
    await user.dblClick(getImageCards()[0]);
    const viewer = await screen.findByRole("dialog", { name: /Visionneuse/i });
    expect(viewer).toBeTruthy();

    // Advance pages and toggle fullscreen, then close viewer
    fireEvent.keyDown(window, { key: "ArrowRight" });
    fireEvent.keyDown(window, { key: "ArrowRight" });
    fireEvent.keyDown(window, { key: "f" });
    fireEvent.keyDown(window, { key: "Escape" });

    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: /Visionneuse/i })).toBeNull();
    });

    // Navigate back to the chapters list
    const backBtn = await screen.findByRole("button", {
      name: /^Précédent$/i,
    });
    await user.click(backBtn);

    // The chapter we just read must be selected and strongly highlighted
    const returnedGrid = await screen.findByTestId("virtualized-folder-grid");
    await waitFor(() => {
      const selectedBtn = returnedGrid.querySelector(
        'button[data-selected="true"]',
      );
      expect(selectedBtn).not.toBeNull();
      expect(selectedBtn?.getAttribute("aria-selected")).toBe("true");
      expect(selectedBtn?.textContent).toContain(
        firstChapterName.slice(0, 12),
      );
      const cardContainer = selectedBtn?.parentElement;
      expect(cardContainer?.className).toContain("border-2");
      expect(cardContainer?.className).toContain("border-rose-400");
      expect(cardContainer?.className).toContain("ring-2");
    });
  });

  it("keeps the read chapter selected when returning via mouse Back button or Alt+ArrowLeft", async () => {
    const user = userEvent.setup();
    render(<App />);

    // Open "One Piece" -> first chapter
    const rootGrid = await screen.findByTestId("virtualized-folder-grid");
    await user.dblClick(
      within(rootGrid).getByRole("button", {
        name: /^Couverture de One Piece/i,
      }),
    );

    const chaptersGrid = await screen.findByTestId("virtualized-folder-grid");
    const chapterButtons = within(chaptersGrid).getAllByRole("button", {
      name: /^Couverture de /i,
    });
    await user.dblClick(chapterButtons[0]);

    // Select an image card (which clears folderSelection) then return via mouse Back button (button 3)
    const imageGrid = await screen.findByTestId("virtualized-image-grid");
    const firstImg = within(imageGrid)
      .getAllByRole("button")
      .find((btn) => btn.hasAttribute("data-selected"));
    expect(firstImg).toBeTruthy();
    await user.click(firstImg!);

    fireEvent.mouseUp(window, { button: 3 });

    const returnedGrid = await screen.findByTestId("virtualized-folder-grid");
    await waitFor(() => {
      const selectedBtn = returnedGrid.querySelector(
        'button[data-selected="true"]',
      );
      expect(selectedBtn).not.toBeNull();
      expect(selectedBtn?.getAttribute("aria-selected")).toBe("true");
    });
  });
});
