import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "../App";
import { resetMockBackend } from "../dev/mockBackend";

describe("Folder view modes and sizes (SHI-14)", () => {
  beforeEach(() => {
    resetMockBackend();
  });

  afterEach(() => {
    cleanup();
  });

  it("switches between thumbnail grid sizes, compact folders without images, and list view, and persists choice", async () => {
    const user = userEvent.setup();
    const { unmount } = render(<App />);

    const grid = await screen.findByTestId("virtualized-folder-grid");
    // Default grid-md renders cover thumbnails
    expect(within(grid).getAllByRole("img").length).toBeGreaterThan(0);

    const viewSelect = screen.getByRole("combobox", {
      name: /Mode d'affichage des dossiers/i,
    }) as HTMLSelectElement;
    expect(viewSelect.value).toBe("grid-md");

    // Switch to large thumbnails
    await user.selectOptions(viewSelect, "grid-lg");
    expect(within(grid).getAllByRole("img").length).toBeGreaterThan(0);

    // Switch to small thumbnails
    await user.selectOptions(viewSelect, "grid-sm");
    expect(within(grid).getAllByRole("img").length).toBeGreaterThan(0);

    // Switch to compact folders: zero <img> tags mounted
    await user.selectOptions(viewSelect, "compact-folders");
    expect(within(grid).queryAllByRole("img")).toHaveLength(0);
    expect(within(grid).getByText("Berserk")).toBeTruthy();

    // Switch to detailed list: zero <img> tags mounted and displays counts
    await user.selectOptions(viewSelect, "list");
    expect(within(grid).queryAllByRole("img")).toHaveLength(0);
    expect(within(grid).getByText("Berserk")).toBeTruthy();

    // Unmount and remount App: persisted "list" mode must be restored
    unmount();
    render(<App />);
    const remountedSelect = (await screen.findByRole("combobox", {
      name: /Mode d'affichage des dossiers/i,
    })) as HTMLSelectElement;
    await waitFor(() => {
      expect(remountedSelect.value).toBe("list");
    });
    const remountedGrid = screen.getByTestId("virtualized-folder-grid");
    expect(within(remountedGrid).queryAllByRole("img")).toHaveLength(0);
  });
});
