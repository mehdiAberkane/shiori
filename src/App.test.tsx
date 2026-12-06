import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import App from "./App";
import { resetMockBackend, seedLargeMockLibrary } from "./dev/mockBackend";

describe("App (folder explorer, breadcrumb, search, sort & virtualization)", () => {
  beforeEach(() => {
    resetMockBackend(false);
  });

  afterEach(() => {
    cleanup();
  });

  it("navigates folder by folder with breadcrumb, natural sort, adjacent chapter buttons and GIF badge", async () => {
    const user = userEvent.setup();
    render(<App />);

    const gridRegion = await screen.findByRole("region", {
      name: "Dossiers indexés",
    });

    // Root shows the two series in natural order: Berserk, One Piece
    const rootButtons = within(gridRegion).getAllByRole("button");
    expect(rootButtons.map((b) => b.textContent ?? "")).toEqual([
      expect.stringContaining("Berserk"),
      expect.stringContaining("One Piece"),
    ]);

    // Enter One Piece -> displays Chapitre 1, Chapitre 2, Chapitre 10 in natural order
    await user.click(rootButtons[1]);
    const opButtons = within(gridRegion).getAllByRole("button");
    expect(opButtons.map((b) => b.textContent ?? "")).toEqual([
      expect.stringContaining("Chapitre 1"),
      expect.stringContaining("Chapitre 2"),
      expect.stringContaining("Chapitre 10"),
    ]);

    // Breadcrumb reflects Collection Manga (Démo) > One Piece
    const breadcrumbNav = screen.getByRole("navigation", {
      name: "Fil d'Ariane",
    });
    expect(breadcrumbNav.textContent).toContain("One Piece");

    // Open Chapitre 1 -> displays its pages including animated GIF badge
    await user.click(opButtons[0]);
    expect(await screen.findByText("10-bonus.gif")).toBeTruthy();
    expect(screen.getByText("GIF")).toBeTruthy();

    // Open high-performance viewer directly on the chapter and close it cleanly
    await user.click(screen.getByRole("button", { name: /Lire le chapitre/i }));
    expect(
      await screen.findByRole("dialog", { name: "Visionneuse — Chapitre 1" }),
    ).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Retour" }));
    expect(
      screen.queryByRole("dialog", { name: "Visionneuse — Chapitre 1" }),
    ).toBeNull();

    // Jump to next sibling chapter (Chapitre 2) via button
    await user.click(screen.getByRole("button", { name: "Dossier suivant" }));
    expect(await screen.findByText("1.jpg")).toBeTruthy();
    expect(screen.getByText("2.jpg")).toBeTruthy();

    // Return to One Piece via breadcrumb and sort by page count descending
    await user.click(within(breadcrumbNav).getByRole("button", { name: "One Piece" }));
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Trier les dossiers" }),
      "pages",
    );
    await user.click(
      screen.getByRole("button", { name: /Ordre croissant/i }),
    );
    const sortedButtons = within(
      await screen.findByRole("region", { name: "Dossiers indexés" }),
    ).getAllByRole("button");
    // Chapitre 1 (3 pages) > Chapitre 2 (2 pages) > Chapitre 10 (1 page)
    expect(sortedButtons[0].textContent).toContain("Chapitre 1");
    expect(sortedButtons[1].textContent).toContain("Chapitre 2");
    expect(sortedButtons[2].textContent).toContain("Chapitre 10");
  });

  it("filters folders instantly across the whole library ignoring accents", async () => {
    const user = userEvent.setup();
    render(<App />);

    const searchInput = await screen.findByRole("searchbox", {
      name: "Rechercher un dossier",
    });
    await user.type(searchInput, "age dor");

    const gridRegion = await screen.findByRole("region", {
      name: "Dossiers indexés",
    });
    const matches = within(gridRegion).getAllByRole("button");
    expect(matches).toHaveLength(1);
    expect(matches[0].textContent).toContain("Arc Âge d'Or");

    await user.click(
      screen.getByRole("button", { name: "Effacer la recherche" }),
    );
    expect(searchInput.getAttribute("value")).toBe("");
  });

  it("virtualizes rendering when exploring 3000 simulated folders", async () => {
    seedLargeMockLibrary(3000);
    render(<App />);

    expect(
      await screen.findByText(/Méga Archive \(3000\) · 3000 dossiers/i),
    ).toBeTruthy();

    const gridRegion = screen.getByRole("region", { name: "Dossiers indexés" });
    const renderedCards = within(gridRegion).getAllByRole("button");
    // Only the visible viewport slice + overscan rows should be mounted in the DOM
    expect(renderedCards.length).toBeGreaterThan(0);
    expect(renderedCards.length).toBeLessThan(60);
    expect(renderedCards[0].textContent).toContain("Chapitre 1");
  });

  it("adds, rescans and removes libraries through the backend service", async () => {
    const user = userEvent.setup();
    render(<App />);

    expect(
      await screen.findByRole("button", {
        name: "Retirer Collection Manga (Démo)",
      }),
    ).toBeTruthy();

    await user.click(
      screen.getByRole("button", { name: /Ajouter un dossier racine/i }),
    );
    expect(
      await screen.findByRole("button", { name: "Actualiser Artbooks & GIFs" }),
    ).toBeTruthy();
    expect(screen.getByText(/indexée en 12 ms/i)).toBeTruthy();

    await user.click(
      screen.getByRole("button", { name: "Actualiser Artbooks & GIFs" }),
    );
    expect(await screen.findByText(/Index actualisé en 8 ms/i)).toBeTruthy();

    await user.click(
      screen.getByRole("button", { name: "Retirer Artbooks & GIFs" }),
    );
    await user.click(
      screen.getByRole("button", { name: "Retirer Collection Manga (Démo)" }),
    );
    expect(
      await screen.findByText(/Aucun dossier racine enregistré/i),
    ).toBeTruthy();
  });
});
