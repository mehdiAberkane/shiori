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

describe("Windows-style image selection, double-click open & batch trash", () => {
  beforeEach(() => {
    resetMockBackend();
  });

  afterEach(() => {
    cleanup();
  });

  it("selects on single click without opening, opens on double-click, supports Shift+click range, Ctrl+click toggle and Delete batch trash", async () => {
    const user = userEvent.setup();
    render(<App />);

    // Open One Piece -> first chapter with 3 images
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

    const initialCards = getImageCards();
    expect(initialCards.length).toBeGreaterThanOrEqual(3);
    const initialCount = initialCards.length;

    // 1. Single click selects the image without opening the viewer
    await user.click(initialCards[0]);
    expect(initialCards[0].getAttribute("data-selected")).toBe("true");
    expect(screen.queryByRole("dialog", { name: /Visionneuse/i })).toBeNull();

    // 2. Double-click opens the viewer, Escape closes it
    await user.dblClick(initialCards[0]);
    expect(
      await screen.findByRole("dialog", { name: /Visionneuse/i }),
    ).toBeTruthy();
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: /Visionneuse/i })).toBeNull();
    });

    // 3. Shift+click selects contiguous range [0..2] (3 images)
    const cardsAfterClose = getImageCards();
    await user.click(cardsAfterClose[0]);
    fireEvent.click(cardsAfterClose[2], { shiftKey: true });
    expect(cardsAfterClose[0].getAttribute("data-selected")).toBe("true");
    expect(cardsAfterClose[1].getAttribute("data-selected")).toBe("true");
    expect(cardsAfterClose[2].getAttribute("data-selected")).toBe("true");

    // 4. Ctrl+click toggles image 1 off -> 2 images selected (0 and 2)
    fireEvent.click(cardsAfterClose[1], { ctrlKey: true });
    expect(cardsAfterClose[0].getAttribute("data-selected")).toBe("true");
    expect(cardsAfterClose[1].getAttribute("data-selected")).toBe("false");
    expect(cardsAfterClose[2].getAttribute("data-selected")).toBe("true");

    // 5. Press Delete -> opens batch confirmation dialog -> confirm removes 2 images
    fireEvent.keyDown(window, { key: "Delete" });
    const confirmDialog = await screen.findByRole("dialog", {
      name: /Mettre 2 images à la corbeille/i,
    });
    await user.click(
      within(confirmDialog).getByRole("button", {
        name: /Mettre à la corbeille/i,
      }),
    );

    await waitFor(() => {
      expect(getImageCards().length).toBe(initialCount - 2);
    });
    expect(
      await screen.findByText(/2 images envoyées à la corbeille Windows/i),
    ).toBeTruthy();
  });
});
