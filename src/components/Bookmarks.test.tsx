import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "../App";
import { resetMockBackend } from "../dev/mockBackend";
import { resolveViewerKeyAction } from "../lib/viewerKeys";

describe("Page bookmarks and 'Mes marque-pages' view (SHI-31)", () => {
  beforeEach(() => {
    resetMockBackend();
  });

  afterEach(() => {
    cleanup();
  });

  it("maps the B key to toggle-bookmark outside text inputs", () => {
    expect(resolveViewerKeyAction({ key: "b" })).toBe("toggle-bookmark");
    expect(resolveViewerKeyAction({ key: "B" })).toBe("toggle-bookmark");
    expect(resolveViewerKeyAction({ key: "b", targetTagName: "INPUT" })).toBeNull();
  });

  it("bookmarks pages with B and note, shows slider markers and grid badges, and opens/removes from Mes marque-pages", async () => {
    const user = userEvent.setup();
    render(<App />);

    // Open Berserk -> first readable chapter -> Viewer
    const grid = await screen.findByTestId("virtualized-folder-grid");
    await user.dblClick(within(grid).getByRole("button", { name: /^Couverture de Berserk/i }));
    const subGrid = await screen.findByTestId("virtualized-folder-grid");
    const firstChapter = within(subGrid).getAllByRole("button", {
      name: /^Couverture de /i,
    })[0];
    await user.dblClick(firstChapter);
    await user.click(await screen.findByRole("button", { name: /Lire le chapitre/i }));

    const viewer = await screen.findByRole("dialog", { name: /Visionneuse/i });

    // Bookmark page 1 via keyboard shortcut B
    fireEvent.keyDown(window, { key: "b" });
    const noteInput = await within(viewer).findByRole("textbox", {
      name: /Note du marque-page/i,
    });
    await user.type(noteInput, "Planche iconique");
    fireEvent.blur(noteInput);

    // Move to page 2 and bookmark via toolbar button
    await user.click(within(viewer).getByRole("button", { name: /Avancer d'une page/i }));
    await user.click(
      within(viewer).getByRole("button", {
        name: /Ajouter un marque-page sur cette page/i,
      }),
    );

    // Two bookmark markers appear on the progress slider
    const markers = await within(viewer).findAllByTestId("slider-bookmark-marker");
    expect(markers).toHaveLength(2);

    // Jump back to previous bookmark (page 1)
    await user.click(
      within(viewer).getByRole("button", { name: /Marque-page précédent/i }),
    );
    expect(within(viewer).getByText(/^1 \/ /)).toBeTruthy();

    // Jump forward to next bookmark (page 2)
    await user.click(
      within(viewer).getByRole("button", { name: /Marque-page suivant/i }),
    );
    expect(within(viewer).getByText(/^2 \/ /)).toBeTruthy();

    // Close viewer -> page grid displays bookmark badges
    await user.click(within(viewer).getByRole("button", { name: /^Retour$/i }));
    const badges = await screen.findAllByTestId("page-bookmark-badge");
    expect(badges).toHaveLength(2);

    // Open "Mes marque-pages" modal from sidebar
    await user.click(screen.getByRole("button", { name: /Mes marque-pages/i }));
    const modal = await screen.findByRole("dialog", { name: /Mes marque-pages/i });
    expect(within(modal).getByText(/2 pages marquées/i)).toBeTruthy();
    expect(within(modal).getByText("Planche iconique")).toBeTruthy();

    // Filter bookmarks by note
    const filterInput = within(modal).getByRole("searchbox", {
      name: /Filtrer les marque-pages/i,
    });
    await user.type(filterInput, "iconique");
    expect(within(modal).getByText("Planche iconique")).toBeTruthy();
    await user.clear(filterInput);

    // Delete page 3 bookmark from modal
    const deleteButtons = within(modal).getAllByRole("button", {
      name: /Supprimer le marque-page/i,
    });
    await user.click(deleteButtons[0]);
    expect(await within(modal).findByText(/1 page marquée/i)).toBeTruthy();

    // Click remaining bookmark -> jumps directly into the viewer on page 1
    await user.click(within(modal).getByText("Planche iconique"));
    const reopenedViewer = await screen.findByRole("dialog", {
      name: /Visionneuse/i,
    });
    expect(within(reopenedViewer).getByText(/^1 \/ /)).toBeTruthy();
  }, 15_000);
});
