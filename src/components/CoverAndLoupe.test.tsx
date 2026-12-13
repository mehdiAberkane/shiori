import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ImageEntry } from "../types/catalog";
import { ImageViewer } from "./ImageViewer";
import { VirtualizedImageGrid } from "./VirtualizedImageGrid";

const HIGH_RES_IMAGES: ImageEntry[] = [
  {
    id: "img_4k_1",
    name: "001_4k.png",
    extension: "png",
    sizeBytes: 8_500_000,
    modifiedMs: 1_760_000_000_000,
    isAnimatedGif: false,
    width: 4000,
    height: 6000,
  },
  {
    id: "img_4k_2",
    name: "002_4k.png",
    extension: "png",
    sizeBytes: 8_200_000,
    modifiedMs: 1_760_000_000_000,
    isAnimatedGif: false,
    width: 4000,
    height: 6000,
  },
];

describe("Custom cover context menu & hold-key loupe (SHI-73)", () => {
  afterEach(() => {
    cleanup();
  });

  it("offers 'Utiliser comme couverture' and series cover on right-click in VirtualizedImageGrid", () => {
    const onSetFolderCover = vi.fn();
    const onSetSeriesCover = vi.fn();

    render(
      <VirtualizedImageGrid
        images={HIGH_RES_IMAGES}
        onOpenPage={vi.fn()}
        onSetFolderCover={onSetFolderCover}
        onSetSeriesCover={onSetSeriesCover}
      />,
    );

    const card = screen.getByText("002_4k.png").closest("div");
    expect(card).toBeTruthy();
    fireEvent.contextMenu(card!, { clientX: 120, clientY: 160 });

    fireEvent.click(
      screen.getByRole("menuitem", { name: "Utiliser comme couverture" }),
    );
    expect(onSetFolderCover).toHaveBeenCalledWith(HIGH_RES_IMAGES[1]);

    fireEvent.contextMenu(card!, { clientX: 120, clientY: 160 });
    fireEvent.click(
      screen.getByRole("menuitem", {
        name: "Utiliser comme couverture de la série",
      }),
    );
    expect(onSetSeriesCover).toHaveBeenCalledWith(HIGH_RES_IMAGES[1]);
  });

  it("shows hold-key loupe on 'L', tracks cursor smoothly on a 4000x6000 page without changing page zoom, and hides on keyup", () => {
    render(
      <ImageViewer
        folderName="4K Volume"
        images={HIGH_RES_IMAGES}
        initialIndex={0}
        onClose={vi.fn()}
      />,
    );

    expect(screen.queryByTestId("hold-loupe-lens")).toBeNull();
    expect(screen.getByText("100%")).toBeTruthy();

    // Hold 'l' to activate loupe
    fireEvent.keyDown(window, { key: "l" });
    const lens = screen.getByTestId("hold-loupe-lens");
    expect(lens).toBeTruthy();

    // Move cursor over stage -> lens translates via GPU transform, zoom stays at 100%
    const zoomLayer = screen.getByTestId("viewer-zoom-layer");
    const stage = zoomLayer.parentElement!;
    fireEvent.pointerMove(stage, { clientX: 300, clientY: 250 });
    expect(lens.style.transform).toContain("translate3d(");
    expect(screen.getByText("100%")).toBeTruthy();

    // Release 'l' -> loupe disappears
    fireEvent.keyUp(window, { key: "l" });
    expect(screen.queryByTestId("hold-loupe-lens")).toBeNull();
  });
});
