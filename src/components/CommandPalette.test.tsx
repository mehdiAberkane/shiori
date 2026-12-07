import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "../App";
import { resetMockBackend } from "../dev/mockBackend";

describe("CommandPalette (Ctrl+K) and ShortcutsHelpModal (?) (SHI-34)", () => {
  beforeEach(() => {
    resetMockBackend();
  });

  afterEach(() => {
    cleanup();
  });

  it("opens with Ctrl+K, navigates with keyboard, executes actions and searches folders globally", async () => {
    const user = userEvent.setup();
    render(<App />);

    await screen.findByTestId("virtualized-folder-grid");

    // Open Command Palette via Ctrl+K
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    const palette = await screen.findByRole("dialog", {
      name: /Palette de commandes/i,
    });

    const input = within(palette).getByRole("textbox", {
      name: /Rechercher dans la palette/i,
    });

    // Search for a folder with a typo ("bersrk" -> "Berserk")
    await user.type(input, "bersrk");
    await waitFor(() => {
      expect(within(palette).getByText("Berserk")).toBeTruthy();
    });

    // Clear and search for an action ("paramètres"), navigate and execute with Enter
    await user.clear(input);
    await user.type(input, "paramètres");
    await waitFor(() => {
      expect(
        within(palette).getByText(/Ouvrir les paramètres globaux/i),
      ).toBeTruthy();
    });
    fireEvent.keyDown(input, { key: "Enter" });

    // Settings modal should open after executing the palette action
    expect(
      await screen.findByRole("dialog", { name: /Paramètres globaux/i }),
    ).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });

    // Open keyboard shortcuts help with "?" and close with Escape
    fireEvent.keyDown(window, { key: "?" });
    expect(
      await screen.findByRole("dialog", { name: /Raccourcis clavier/i }),
    ).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: /Raccourcis clavier/i }),
      ).toBeNull();
    });

    // Reopen palette, test ArrowDown/ArrowUp, image filename search, and random folder action
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    const palette2 = await screen.findByRole("dialog", {
      name: /Palette de commandes/i,
    });
    const input2 = within(palette2).getByRole("textbox", {
      name: /Rechercher dans la palette/i,
    });
    fireEvent.keyDown(input2, { key: "ArrowDown" });
    fireEvent.keyDown(input2, { key: "ArrowUp" });

    // Enable image filename search and find a page
    const includeImagesCheckbox = within(palette2).getByRole("checkbox");
    await user.click(includeImagesCheckbox);
    await user.type(input2, "01");
    await waitFor(() => {
      expect(within(palette2).getAllByText(/01\./i).length).toBeGreaterThan(0);
    });
    await user.click(within(palette2).getAllByText(/01\./i)[0]);

    // Viewer should open on the matched image; close it
    await screen.findByRole("dialog", { name: /Visionneuse/i });
    fireEvent.keyDown(window, { key: "Escape" });

    // Test "Ouvrir un dossier au hasard" and "Mode de lecture : Webtoon"
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    const palette3 = await screen.findByRole("dialog", {
      name: /Palette de commandes/i,
    });
    await user.click(
      within(palette3).getByText(/Mode de lecture : Webtoon continu/i),
    );
    expect(
      await screen.findByText(/Mode de lecture par défaut : webtoon/i),
    ).toBeTruthy();

    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    const palette4 = await screen.findByRole("dialog", {
      name: /Palette de commandes/i,
    });
    await user.click(
      within(palette4).getByText(/Ouvrir un dossier au hasard/i),
    );
  });
});
