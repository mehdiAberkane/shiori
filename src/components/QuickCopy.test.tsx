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

  it("asks for confirmation when quick-copying a folder that already exists in destination", async () => {
    const user = userEvent.setup();
    render(<App />);

    // Configure quick-copy destination
    await user.click(await screen.findByRole("button", { name: /^Paramètres$/i }));
    const dialog = await screen.findByRole("dialog", { name: /Paramètres globaux/i });
    await user.click(within(dialog).getByRole("button", { name: /^Application$/i }));
    await user.click(
      within(dialog).getByRole("button", {
        name: /Choisir le dossier de copie rapide/i,
      }),
    );
    await user.click(within(dialog).getByRole("button", { name: /Fermer les paramètres/i }));

    const triggerQuickCopyBerserk = async () => {
      const grid = await screen.findByTestId("virtualized-folder-grid");
      const berserkBtn = within(grid).getByRole("button", {
        name: /^Couverture de Berserk/i,
      });
      fireEvent.contextMenu(berserkBtn);
      const menu = await screen.findByRole("menu", { name: /Actions pour Berserk/i });
      await user.click(within(menu).getByRole("menuitem", { name: /Copie rapide/i }));
    };

    // First quick-copy succeeds directly
    await triggerQuickCopyBerserk();
    expect(
      await screen.findByText(/Copie rapide réussie : « Berserk »/i),
    ).toBeTruthy();

    // Second quick-copy opens the duplicate confirmation dialog
    await triggerQuickCopyBerserk();
    const conflictDialog = await screen.findByRole("dialog", {
      name: /Confirmer la copie rapide de Berserk/i,
    });
    expect(within(conflictDialog).getByText(/existe déjà dans le dossier de copie rapide/i)).toBeTruthy();

    // Clicking Cancel closes the dialog without duplicating
    await user.click(within(conflictDialog).getByRole("button", { name: /^Annuler$/i }));
    expect(
      screen.queryByRole("dialog", { name: /Confirmer la copie rapide de Berserk/i }),
    ).toBeNull();
    expect(screen.queryByText(/« Berserk \(2\) »/i)).toBeNull();

    // Triggering again and confirming creates the renamed duplicate
    await triggerQuickCopyBerserk();
    const confirmDialog = await screen.findByRole("dialog", {
      name: /Confirmer la copie rapide de Berserk/i,
    });
    await user.click(
      within(confirmDialog).getByRole("button", { name: /Copier quand même/i }),
    );
    expect(
      await screen.findByText(/Copie rapide réussie : « Berserk \(2\) »/i),
    ).toBeTruthy();
  });
});
