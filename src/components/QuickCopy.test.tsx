import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "../App";
import { resetMockBackend } from "../dev/mockBackend";

describe("Quick copy for folders and images (SHI-41)", () => {
  beforeEach(() => {
    resetMockBackend();
  });

  afterEach(() => {
    cleanup();
  });

  it("configures quick-copy destination in settings, quick-copies a folder via right-click, and quick-copies an image from viewer", async () => {
    const user = userEvent.setup();
    render(<App />);

    // Open settings -> Application -> pick quick-copy destination
    await user.click(await screen.findByRole("button", { name: /^Paramètres$/i }));
    const dialog = await screen.findByRole("dialog", { name: /Paramètres globaux/i });
    await user.click(within(dialog).getByRole("button", { name: /^Application$/i }));
    await user.click(
      within(dialog).getByRole("button", {
        name: /Choisir le dossier de copie rapide/i,
      }),
    );
    expect(await within(dialog).findByText("D:\\CopieRapide")).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: /Fermer les paramètres/i }));

    // Right-click on Berserk folder -> "Copie rapide"
    const grid = await screen.findByTestId("virtualized-folder-grid");
    const berserkBtn = within(grid).getByRole("button", {
      name: /^Couverture de Berserk/i,
    });
    fireEvent.contextMenu(berserkBtn);
    const menu = await screen.findByRole("menu", { name: /Actions pour Berserk/i });
    await user.click(within(menu).getByRole("menuitem", { name: /Copie rapide/i }));
    expect(
      await screen.findByText(/Copie rapide réussie : « Berserk »/i),
    ).toBeTruthy();

    // Open Berserk -> first child folder -> Viewer -> click "Copie rapide de l'image"
    await user.dblClick(berserkBtn);
    const subGrid = await screen.findByTestId("virtualized-folder-grid");
    const firstSubFolder = within(subGrid).getAllByRole("button", {
      name: /^Couverture de /i,
    })[0];
    await user.dblClick(firstSubFolder);
    const readBtn = await screen.findByRole("button", { name: /Lire le chapitre/i });
    await user.click(readBtn);

    const viewer = await screen.findByRole("dialog", { name: /Visionneuse/i });
    await user.click(
      within(viewer).getByRole("button", { name: /Copie rapide de l'image/i }),
    );
    expect(await screen.findByText(/Image copiée rapidement/i)).toBeTruthy();
  });
});
