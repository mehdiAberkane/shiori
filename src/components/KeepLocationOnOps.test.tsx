import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../App";
import { resetMockBackend } from "../dev/mockBackend";
import * as backend from "../services/backend";

describe("Keep current folder location after file/folder operations (SHI-81)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    cleanup();
    resetMockBackend();
  });

  it("stays in the current deep folder after renaming a child, trashing a sibling, and deleting images", async () => {
    render(<App />);
    await screen.findByText(/Collection Manga \(Démo\) · 2 dossiers/i);

    // Navigate into One Piece (subfolders: Chapitre 1, Chapitre 2)
    fireEvent.click(screen.getAllByRole("button", { name: /^One Piece\b/i })[0]);
    await waitFor(() => {
      expect(
        within(screen.getByTestId("virtualized-folder-grid")).getByRole(
          "button",
          { name: /^Couverture de Chapitre 2/i },
        ),
      ).toBeTruthy();
    });

    const backBtn = screen.getByRole("button", {
      name: "Précédent",
    }) as HTMLButtonElement;
    expect(backBtn.disabled).toBe(false);

    // 1. Rename "Chapitre 2" while inside "One Piece" -> stays in "One Piece", history intact
    const grid = screen.getByTestId("virtualized-folder-grid");
    const ch2Btn = within(grid).getByRole("button", {
      name: /^Couverture de Chapitre 2/i,
    });
    fireEvent.contextMenu(ch2Btn);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Renommer" }));
    const renameInput = await screen.findByRole("textbox", {
      name: "Nouveau nom du dossier",
    });
    fireEvent.change(renameInput, { target: { value: "Chapitre 2 Bis" } });
    fireEvent.click(screen.getByRole("button", { name: "Renommer" }));
    expect(
      await screen.findByText(/Dossier renommé en « Chapitre 2 Bis »/i),
    ).toBeTruthy();
    expect(
      within(screen.getByTestId("virtualized-folder-grid")).getByRole(
        "button",
        { name: /^Couverture de Chapitre 2 Bis/i },
      ),
    ).toBeTruthy();
    expect(backBtn.disabled).toBe(false);

    // 2. Trash sibling "Chapitre 2 Bis" while inside "One Piece" -> stays in "One Piece"
    const ch2BisBtn = within(
      screen.getByTestId("virtualized-folder-grid"),
    ).getByRole("button", { name: /^Couverture de Chapitre 2 Bis/i });
    fireEvent.contextMenu(ch2BisBtn);
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Mettre à la corbeille" }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Mettre à la corbeille" }),
    );
    expect(
      await screen.findByText(/déplacé vers la corbeille/i),
    ).toBeTruthy();
    expect(
      within(screen.getByTestId("virtualized-folder-grid")).getByRole(
        "button",
        { name: /^Couverture de Chapitre 1\b/i },
      ),
    ).toBeTruthy();
    expect(backBtn.disabled).toBe(false);

    // 3. Open deep chapter "Chapitre 1" and trash an image -> stays inside "Chapitre 1"
    fireEvent.doubleClick(
      within(screen.getByTestId("virtualized-folder-grid")).getByRole(
        "button",
        { name: /^Couverture de Chapitre 1\b/i },
      ),
    );
    expect(await screen.findByText(/Pages de « Chapitre 1 »/i)).toBeTruthy();

    const imageGrid = screen.getByTestId("virtualized-image-grid");
    const firstPage = within(imageGrid).getAllByRole("button")[0];
    fireEvent.contextMenu(firstPage);
    fireEvent.click(
      await screen.findByRole("menuitem", { name: /Mettre à la corbeille/i }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: /Mettre à la corbeille/i }),
    );
    expect(
      await screen.findByText(/envoyée à la corbeille Windows/i),
    ).toBeTruthy();
    expect(screen.getByText(/Pages de « Chapitre 1 »/i)).toBeTruthy();
    expect(backBtn.disabled).toBe(false);
  });

  it("stays in current folder after quick-copy in the same library and falls back to nearest parent when current folder is trashed", async () => {
    render(<App />);
    await screen.findByText(/Collection Manga \(Démo\) · 2 dossiers/i);

    // Navigate into One Piece -> Chapitre 1
    fireEvent.click(screen.getAllByRole("button", { name: /^One Piece\b/i })[0]);
    await waitFor(() => {
      expect(
        within(screen.getByTestId("virtualized-folder-grid")).getByRole(
          "button",
          { name: /^Couverture de Chapitre 1\b/i },
        ),
      ).toBeTruthy();
    });

    // Quick-copy Chapitre 1 into the same library (mock returns affectedLibraryIds)
    vi.spyOn(backend, "quickCopyFolder").mockResolvedValueOnce({
      operation: "quick-copy",
      sourceFolderId: "fld_op_ch1",
      affectedLibraryIds: ["lib_demo"],
      filesProcessed: 3,
      skipped: false,
      finalName: "Chapitre 1",
    });

    const ch1Btn = within(
      screen.getByTestId("virtualized-folder-grid"),
    ).getByRole("button", { name: /^Couverture de Chapitre 1\b/i });
    fireEvent.contextMenu(ch1Btn);
    const quickCopyItem = await screen.findByRole("menuitem", {
      name: /Copie rapide/i,
    });
    fireEvent.click(quickCopyItem);
    expect(
      await screen.findByText(/Copie rapide réussie : « Chapitre 1 »/i),
    ).toBeTruthy();
    // Still inside "One Piece", not bounced to root
    expect(
      within(screen.getByTestId("virtualized-folder-grid")).getByRole(
        "button",
        { name: /^Couverture de Chapitre 1\b/i },
      ),
    ).toBeTruthy();

    // Open Chapitre 1, then trash Chapitre 1 from the sidebar tree -> should fall back to parent "One Piece", NOT root
    fireEvent.doubleClick(
      within(screen.getByTestId("virtualized-folder-grid")).getByRole(
        "button",
        { name: /^Couverture de Chapitre 1\b/i },
      ),
    );
    expect(await screen.findByText(/Pages de « Chapitre 1 »/i)).toBeTruthy();

    // Right-click Chapitre 1 in the sidebar tree and trash it
    const treeCh1 = screen.getAllByRole("button", { name: /^Chapitre 1\b/i })[0];
    fireEvent.contextMenu(treeCh1);
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Mettre à la corbeille" }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Mettre à la corbeille" }),
    );

    await waitFor(() => {
      expect(
        within(screen.getByTestId("virtualized-folder-grid")).getByRole(
          "button",
          { name: /^Couverture de Chapitre 2/i },
        ),
      ).toBeTruthy();
    });
    expect(screen.queryByRole("button", { name: /^Couverture de Berserk/i })).toBeNull();
  });
});
