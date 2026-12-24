import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../App";
import { resetMockBackend } from "../dev/mockBackend";
import * as backend from "../services/backend";

describe("In-app updater UI (SHI-39)", () => {
  afterEach(() => {
    cleanup();
    resetMockBackend();
    vi.restoreAllMocks();
  });

  it("shows update banner when a newer version is available and installs on click", async () => {
    vi.spyOn(backend, "checkForUpdate").mockResolvedValue({
      currentVersion: "0.2.0",
      latestVersion: "0.3.0",
      updateAvailable: true,
      releaseNotes: "- Nouveautés",
      releaseUrl: "https://github.com/mehdiAberkane/shiori/releases/tag/v0.3.0",
      installerName: "Shiori_0.3.0_x64-setup.exe",
      installerUrl:
        "https://github.com/mehdiAberkane/shiori/releases/download/v0.3.0/Shiori_0.3.0_x64-setup.exe",
      checksumsUrl:
        "https://github.com/mehdiAberkane/shiori/releases/download/v0.3.0/SHA256SUMS.txt",
    });
    const installSpy = vi
      .spyOn(backend, "installLatestUpdate")
      .mockResolvedValue({
        currentVersion: "0.2.0",
        latestVersion: "0.3.0",
        updateAvailable: true,
        releaseNotes: "",
        releaseUrl: "",
        installerName: "Shiori_0.3.0_x64-setup.exe",
        installerUrl: null,
        checksumsUrl: null,
      });

    render(<App />);

    expect(
      await screen.findByRole("status", { name: "Mise à jour disponible" }),
    ).toBeTruthy();
    expect(screen.getByText(/v0\.3\.0/i)).toBeTruthy();

    fireEvent.click(
      screen.getByRole("button", { name: "Télécharger et installer" }),
    );
    expect(installSpy).toHaveBeenCalledTimes(1);
    expect(
      await screen.findByText(
        /Mise à jour v0\.3\.0 vérifiée — installation silencieuse et redémarrage automatique/i,
      ),
    ).toBeTruthy();
  });

  it("reports up-to-date status and handles manual check network errors gracefully", async () => {
    const checkSpy = vi
      .spyOn(backend, "checkForUpdate")
      .mockResolvedValueOnce({
        currentVersion: "0.2.0",
        latestVersion: "0.2.0",
        updateAvailable: false,
        releaseNotes: "",
        releaseUrl: "",
        installerName: null,
        installerUrl: null,
        checksumsUrl: null,
      })
      .mockResolvedValueOnce({
        currentVersion: "0.2.0",
        latestVersion: "0.2.0",
        updateAvailable: false,
        releaseNotes: "",
        releaseUrl: "",
        installerName: null,
        installerUrl: null,
        checksumsUrl: null,
      })
      .mockRejectedValueOnce(new Error("offline"));

    render(<App />);
    const btn = await screen.findByRole("button", {
      name: "Rechercher une mise à jour",
    });

    fireEvent.click(btn);
    expect(await screen.findByText(/Shiori est à jour \(v0\.2\.0\)/i)).toBeTruthy();

    fireEvent.click(btn);
    expect(
      await screen.findByText(/Impossible de vérifier les mises à jour/i),
    ).toBeTruthy();
    expect(checkSpy).toHaveBeenCalledTimes(3);
  });
});
