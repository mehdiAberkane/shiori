import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "../App";
import { resetMockBackend } from "../dev/mockBackend";

describe("Folder favorites and quick filtering (SHI-6)", () => {
  beforeEach(() => {
    resetMockBackend();
  });

  afterEach(() => {
    cleanup();
  });

  it("toggles folder favorites, filters the explorer to favorites only, and persists across remount", async () => {
    const user = userEvent.setup();
    const { unmount } = render(<App />);

    const grid = await screen.findByTestId("virtualized-folder-grid");
    const favBtn = within(grid).getByRole("button", {
      name: /Ajouter Berserk aux favoris/i,
    });
    await user.click(favBtn);

    await waitFor(() => {
      expect(
        within(grid).getByRole("button", {
          name: /Retirer Berserk des favoris/i,
        }),
      ).toBeTruthy();
    });

    // Enable the "Favoris" quick filter in the toolbar
    const filterBtn = screen.getByRole("button", { name: /^Favoris\b/i });
    await user.click(filterBtn);

    const filteredGrid = await screen.findByTestId("virtualized-folder-grid");
    expect(within(filteredGrid).getByText("Berserk")).toBeTruthy();
    expect(within(filteredGrid).queryByText("One Piece")).toBeNull();

    // Unmount and remount App: favorite state must be restored
    unmount();
    render(<App />);
    const remountedGrid = await screen.findByTestId("virtualized-folder-grid");
    await waitFor(() => {
      expect(
        within(remountedGrid).getByRole("button", {
          name: /Retirer Berserk des favoris/i,
        }),
      ).toBeTruthy();
    });

    // Remove from favorites
    await user.click(
      within(remountedGrid).getByRole("button", {
        name: /Retirer Berserk des favoris/i,
      }),
    );
    await waitFor(() => {
      expect(
        within(remountedGrid).getByRole("button", {
          name: /Ajouter Berserk aux favoris/i,
        }),
      ).toBeTruthy();
    });
  });
});
