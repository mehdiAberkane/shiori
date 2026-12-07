import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { App } from "../App";
import { resetMockBackend } from "../dev/mockBackend";

describe("Folder management UI: context menu, clipboard, rename and trash (SHI-7)", () => {
  afterEach(() => {
    cleanup();
    resetMockBackend();
  });

  it("supports copy/paste via context menu, rename dialog, and trash confirmation with file count", async () => {
    render(<App />);
    await screen.findByText(/Collection Manga \(Démo\) · 2 dossiers/i);

    // Right-click on Berserk card inside the folder grid -> context menu opens
    const grid = screen.getByTestId("virtualized-folder-grid");
    const berserkBtn = within(grid).getByRole("button", {
      name: /^Couverture de Berserk/i,
    });
    fireEvent.contextMenu(berserkBtn);
    const menu = await screen.findByRole("menu", { name: /Actions pour Berserk/i });
    expect(menu).toBeTruthy();

    // Copy Berserk -> clipboard banner appears with paste action
    fireEvent.click(screen.getByRole("menuitem", { name: "Copier" }));
    expect(
      await screen.findByText(/Presse-papiers :/i),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: /Coller dans/i })).toBeTruthy();

    // Paste into current folder -> creates "Berserk (2)"
    fireEvent.click(screen.getByRole("button", { name: /Coller dans/i }));
    expect(await screen.findByText(/Copié : « Berserk \(2\) »/i)).toBeTruthy();

    // Right-click -> Rename dialog
    const targetCard = within(
      screen.getByTestId("virtualized-folder-grid"),
    ).getAllByRole("button", { name: /Berserk/i })[0];
    fireEvent.contextMenu(targetCard);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Renommer" }));
    const input = await screen.findByRole("textbox", {
      name: "Nouveau nom du dossier",
    });
    fireEvent.change(input, { target: { value: "Berserk Deluxe" } });
    fireEvent.click(screen.getByRole("button", { name: "Renommer" }));
    expect(await screen.findByText(/Dossier renommé en « Berserk Deluxe »/i)).toBeTruthy();

    // Right-click -> Trash confirmation shows file count before deleting
    const renamedCard = within(
      screen.getByTestId("virtualized-folder-grid"),
    ).getByRole("button", { name: /^Couverture de Berserk Deluxe/i });
    fireEvent.contextMenu(renamedCard);
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Mettre à la corbeille" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: /Mettre Berserk Deluxe à la corbeille/i,
    });
    expect(dialog.textContent).toMatch(/fichiers images|fichier image/i);
    fireEvent.click(screen.getByRole("button", { name: "Mettre à la corbeille" }));
    expect(
      await screen.findByText(/déplacé vers la corbeille/i),
    ).toBeTruthy();
  });
});
