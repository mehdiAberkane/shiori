import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "../App";
import { resetMockBackend } from "../dev/mockBackend";

describe("Global settings modal (SHI-40)", () => {
  beforeEach(() => {
    resetMockBackend();
    delete document.documentElement.dataset.theme;
    delete document.documentElement.dataset.accent;
  });

  afterEach(() => {
    cleanup();
  });

  it("applies theme and accent immediately, persists across remount, clears thumbnail cache, and resets to defaults", async () => {
    const user = userEvent.setup();
    const { unmount } = render(<App />);

    // Open global settings from sidebar
    const openBtn = await screen.findByRole("button", { name: /^Paramètres$/i });
    await user.click(openBtn);

    const dialog = await screen.findByRole("dialog", { name: /Paramètres globaux/i });
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.documentElement.dataset.accent).toBe("rose");

    // Switch to Light theme and Indigo accent
    await user.click(within(dialog).getByRole("button", { name: /^Clair$/i }));
    await user.click(within(dialog).getByRole("button", { name: /^Indigo$/i }));
    await user.click(within(dialog).getByRole("button", { name: /^Compacte$/i }));

    await waitFor(() => {
      expect(document.documentElement.dataset.theme).toBe("light");
      expect(document.documentElement.dataset.accent).toBe("indigo");
    });

    // Clear thumbnail cache from Performance tab
    await user.click(within(dialog).getByRole("button", { name: /Cache & Perf\./i }));
    expect(await within(dialog).findByText(/142 fichiers/i)).toBeTruthy();
    await user.click(
      within(dialog).getByRole("button", { name: /Vider le cache des miniatures/i }),
    );
    expect(await within(dialog).findByText(/0 o · 0 fichiers/i)).toBeTruthy();

    // Unmount and remount App: persisted light + indigo settings must be restored
    unmount();
    delete document.documentElement.dataset.theme;
    delete document.documentElement.dataset.accent;

    render(<App />);
    await waitFor(() => {
      expect(document.documentElement.dataset.theme).toBe("light");
      expect(document.documentElement.dataset.accent).toBe("indigo");
    });

    // Reopen settings, switch to Application tab, and reset to defaults
    await user.click(await screen.findByRole("button", { name: /^Paramètres$/i }));
    const reopened = await screen.findByRole("dialog", { name: /Paramètres globaux/i });
    await user.click(within(reopened).getByRole("button", { name: /^Application$/i }));
    await user.click(
      within(reopened).getByRole("button", {
        name: /Réinitialiser les paramètres par défaut/i,
      }),
    );

    await waitFor(() => {
      expect(document.documentElement.dataset.theme).toBe("dark");
      expect(document.documentElement.dataset.accent).toBe("rose");
    });
  });
});
