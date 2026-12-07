import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { App } from "../App";
import {
  mockDismissTemporarySession,
  mockListLibraries,
  mockRemoveLibrary,
  triggerMockExternalOpen,
} from "../dev/mockBackend";

describe("External open & temporary session (SHI-33)", () => {
  afterEach(() => {
    mockDismissTemporarySession();
    for (const lib of mockListLibraries()) {
      if (lib.id.startsWith("lib_promoted_")) {
        mockRemoveLibrary(lib.id);
      }
    }
    cleanup();
  });

  it("opens an external folder in temporary session and allows promoting it to a library", async () => {
    render(<App />);

    await waitFor(() => {
      expect(screen.getByText("Shiori")).toBeTruthy();
    });

    await act(async () => {
      triggerMockExternalOpen("OneShotExterne", 1);
    });

    const banner = await screen.findByRole("status", {
      name: "Session temporaire",
    });
    expect(within(banner).getByText("OneShotExterne")).toBeTruthy();

    // Viewer should be opened directly on page 2 (index 1)
    expect(screen.getByRole("dialog", { name: /Visionneuse/i })).toBeTruthy();

    // Close viewer to click the banner button cleanly
    fireEvent.keyDown(window, { key: "Escape" });

    const promoteBtn = screen.getByRole("button", {
      name: "Ajouter comme bibliothèque",
    });
    fireEvent.click(promoteBtn);

    await waitFor(() => {
      expect(
        screen.queryByRole("status", { name: "Session temporaire" }),
      ).toBeNull();
    });
    expect(
      screen.getByText(/ajoutée de façon permanente/i),
    ).toBeTruthy();
  });

  it("allows dismissing a temporary session cleanly", async () => {
    render(<App />);

    await waitFor(() => {
      expect(screen.getByText("Shiori")).toBeTruthy();
    });

    await act(async () => {
      triggerMockExternalOpen("DossierEphemeral", null);
    });

    await waitFor(() => {
      expect(screen.getByRole("status", { name: "Session temporaire" })).toBeTruthy();
    });

    const dismissBtn = screen.getByRole("button", {
      name: "Fermer la session temporaire",
    });
    fireEvent.click(dismissBtn);

    await waitFor(() => {
      expect(
        screen.queryByRole("status", { name: "Session temporaire" }),
      ).toBeNull();
    });
  });
});
