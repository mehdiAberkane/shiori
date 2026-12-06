import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ImageEntry } from "../types/catalog";
import { ImageViewer } from "./ImageViewer";

const sampleImages: ImageEntry[] = [
  {
    id: "img_1",
    folderId: "fld_1",
    libraryId: "lib_1",
    name: "01.webp",
    extension: "webp",
    sizeBytes: 300_000,
    modifiedMs: 1_760_000_000_000,
    isAnimatedGif: false,
  },
  {
    id: "img_2",
    folderId: "fld_1",
    libraryId: "lib_1",
    name: "02.png",
    extension: "png",
    sizeBytes: 400_000,
    modifiedMs: 1_760_000_000_000,
    isAnimatedGif: false,
  },
  {
    id: "img_3",
    folderId: "fld_1",
    libraryId: "lib_1",
    name: "03-anim.gif",
    extension: "gif",
    sizeBytes: 1_200_000,
    modifiedMs: 1_760_000_000_000,
    isAnimatedGif: true,
  },
];

describe("ImageViewer", () => {
  afterEach(() => {
    cleanup();
  });

  it("navigates pages via keyboard and controls, and displays animated GIF badge", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();

    render(
      <ImageViewer
        folderName="Chapitre 1"
        images={sampleImages}
        initialIndex={0}
        onClose={onClose}
      />,
    );

    expect(screen.getByText("1 / 3")).toBeTruthy();
    expect(screen.getByText("01.webp")).toBeTruthy();

    // Keyboard next -> page 2
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(screen.getByText("2 / 3")).toBeTruthy();
    expect(screen.getByText("02.png")).toBeTruthy();

    // Button next -> page 3 (animated GIF)
    await user.click(screen.getByRole("button", { name: "Page suivante" }));
    expect(screen.getByText("3 / 3")).toBeTruthy();
    expect(screen.getByText("03-anim.gif")).toBeTruthy();
    expect(screen.getByText("GIF animé")).toBeTruthy();

    // Home returns to page 1
    fireEvent.keyDown(window, { key: "Home" });
    expect(screen.getByText("1 / 3")).toBeTruthy();
  });

  it("switches between all four fit modes and toggles fullscreen with Escape layered exit", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();

    render(
      <ImageViewer
        folderName="Chapitre 1"
        images={sampleImages}
        initialIndex={0}
        onClose={onClose}
      />,
    );

    const dialog = screen.getByRole("dialog", { name: /Visionneuse/i });
    expect(dialog.getAttribute("data-fit-mode")).toBe("contain");

    await user.click(screen.getByRole("button", { name: "Largeur" }));
    expect(dialog.getAttribute("data-fit-mode")).toBe("width");

    fireEvent.keyDown(window, { key: "3" });
    expect(dialog.getAttribute("data-fit-mode")).toBe("height");

    fireEvent.keyDown(window, { key: "4" });
    expect(dialog.getAttribute("data-fit-mode")).toBe("actual");

    // Toggle fullscreen via button
    await user.click(screen.getByRole("button", { name: "Plein écran" }));
    expect(dialog.getAttribute("data-fullscreen")).toBe("true");

    // First Escape exits fullscreen without closing viewer
    fireEvent.keyDown(window, { key: "Escape" });
    await vi.waitFor(() => {
      expect(dialog.getAttribute("data-fullscreen")).toBe("false");
    });
    expect(onClose).not.toHaveBeenCalled();

    // Second Escape closes the viewer
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
