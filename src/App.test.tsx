import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import App from "./App";
import { resetMockBackend } from "./dev/mockBackend";

describe("App (library indexing & mockIPC)", () => {
  beforeEach(() => {
    resetMockBackend(false);
  });

  afterEach(() => {
    cleanup();
  });

  it("displays indexed libraries and naturally sorted chapters with GIF detection", async () => {
    const user = userEvent.setup();
    render(<App />);

    expect(await screen.findByText("Collection Manga (Démo)")).toBeTruthy();

    const chaptersSection = await screen.findByRole("region", {
      name: "Dossiers indexés",
    });
    const chapterButtons = within(chaptersSection).getAllByRole("button");
    const chapterTitles = chapterButtons.map((btn) => btn.textContent ?? "");

    // Natural sort check: Chapitre 1 -> Chapitre 2 -> Chapitre 10
    expect(chapterTitles[0]).toContain("Chapitre 1");
    expect(chapterTitles[1]).toContain("Chapitre 2");
    expect(chapterTitles[2]).toContain("Chapitre 10");

    // Animated GIF badge is visible in Chapitre 1
    expect(await screen.findByText("10-bonus.gif")).toBeTruthy();
    expect(screen.getByText("GIF")).toBeTruthy();

    // Selecting Chapitre 2 loads its naturally sorted images
    await user.click(chapterButtons[1]);
    expect(await screen.findByText("1.jpg")).toBeTruthy();
    expect(screen.getByText("2.jpg")).toBeTruthy();
  });

  it("adds, rescans and removes libraries through the backend service", async () => {
    const user = userEvent.setup();
    render(<App />);

    expect(await screen.findByText("Collection Manga (Démo)")).toBeTruthy();

    // Add a new root folder via simulated native dialog
    await user.click(
      screen.getByRole("button", { name: /Ajouter un dossier racine/i }),
    );
    expect(await screen.findByText("Artbooks & GIFs")).toBeTruthy();
    expect(screen.getByText(/indexée en 12 ms/i)).toBeTruthy();

    // Rescan existing library
    await user.click(
      screen.getByRole("button", { name: "Actualiser Artbooks & GIFs" }),
    );
    expect(await screen.findByText(/Index actualisé en 8 ms/i)).toBeTruthy();

    // Remove libraries down to empty state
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
