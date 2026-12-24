import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ImagePrefetchCache, type PrefetchableImage } from "../lib/prefetch";
import * as backend from "../services/backend";
import type { ImageEntry } from "../types/catalog";
import { ImageViewer } from "./ImageViewer";

const sampleImages: ImageEntry[] = [
  {
    id: "img_1",
    name: "01-cover.webp",
    extension: "webp",
    sizeBytes: 300_000,
    modifiedMs: 1_760_000_000_000,
    isAnimatedGif: false,
    width: 800,
    height: 1200,
  },
  {
    id: "img_2",
    name: "02.png",
    extension: "png",
    sizeBytes: 400_000,
    modifiedMs: 1_760_000_000_000,
    isAnimatedGif: false,
    width: 800,
    height: 1200,
  },
  {
    id: "img_3",
    name: "03.png",
    extension: "png",
    sizeBytes: 420_000,
    modifiedMs: 1_760_000_000_000,
    isAnimatedGif: false,
    width: 800,
    height: 1200,
  },
  {
    id: "img_4",
    name: "04-wide-anim.gif",
    extension: "gif",
    sizeBytes: 1_200_000,
    modifiedMs: 1_760_000_000_000,
    isAnimatedGif: true,
    width: 1600,
    height: 1100,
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

    expect(screen.getByText("1 / 4")).toBeTruthy();
    expect(screen.getByText("01-cover.webp")).toBeTruthy();

    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(screen.getByText("2 / 4")).toBeTruthy();
    expect(screen.getByText("02.png")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Dernière page" }));
    expect(screen.getByText("4 / 4")).toBeTruthy();
    expect(screen.getByText("04-wide-anim.gif")).toBeTruthy();
    expect(screen.getByText("GIF animé")).toBeTruthy();

    fireEvent.keyDown(window, { key: "Home" });
    expect(screen.getByText("1 / 4")).toBeTruthy();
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

    await user.click(screen.getByRole("button", { name: "Plein écran" }));
    expect(dialog.getAttribute("data-fullscreen")).toBe("true");

    fireEvent.keyDown(window, { key: "Escape" });
    await vi.waitFor(() => {
      expect(dialog.getAttribute("data-fullscreen")).toBe("false");
    });
    expect(onClose).not.toHaveBeenCalled();

    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("supports double-page mode (RTL Manga vs LTR BD, isolated cover, wide spread solo)", async () => {
    const user = userEvent.setup();
    render(
      <ImageViewer
        folderName="Chapitre 1"
        images={sampleImages}
        initialIndex={0}
        onClose={vi.fn()}
      />,
    );

    const dialog = screen.getByRole("dialog", { name: /Visionneuse/i });
    await user.click(screen.getByRole("button", { name: "Double" }));
    expect(dialog.getAttribute("data-reading-mode")).toBe("double");
    expect(dialog.getAttribute("data-reading-direction")).toBe("rtl");

    // Cover page 1 is isolated solo
    let spread = screen.getByTestId("double-page-spread");
    expect(within(spread).getAllByRole("img")).toHaveLength(1);

    // Move to next spread -> pages 2 and 3 displayed RTL (03 on left, 02 on right)
    await user.click(screen.getByRole("button", { name: "Page suivante" }));
    expect(screen.getByText("2–3 / 4")).toBeTruthy();
    spread = screen.getByTestId("double-page-spread");
    const rtlAlts = within(spread)
      .getAllByRole("img")
      .map((img) => img.getAttribute("alt"));
    expect(rtlAlts).toEqual(["Chapitre 1 — 03.png", "Chapitre 1 — 02.png"]);

    // Switch to BD LTR -> 02 on left, 03 on right
    await user.click(screen.getByRole("button", { name: /Sens Manga/i }));
    expect(dialog.getAttribute("data-reading-direction")).toBe("ltr");
    const ltrAlts = within(screen.getByTestId("double-page-spread"))
      .getAllByRole("img")
      .map((img) => img.getAttribute("alt"));
    expect(ltrAlts).toEqual(["Chapitre 1 — 02.png", "Chapitre 1 — 03.png"]);

    // Next spread -> wide panoramic GIF shown solo with "Planche double" badge
    await user.click(screen.getByRole("button", { name: "Page suivante" }));
    expect(screen.getByText("Planche double")).toBeTruthy();
    expect(
      within(screen.getByTestId("double-page-spread")).getAllByRole("img"),
    ).toHaveLength(1);
  });

  it("virtualizes Webtoon continuous vertical scroll on a 200-page chapter", async () => {
    const user = userEvent.setup();
    const longChapter: ImageEntry[] = Array.from({ length: 200 }, (_, i) => ({
      id: `w_${i + 1}`,
      name: `${String(i + 1).padStart(3, "0")}.webp`,
      extension: "webp",
      sizeBytes: 250_000,
      modifiedMs: 1_760_000_000_000,
      isAnimatedGif: false,
      width: 800,
      height: 1200,
    }));

    render(
      <ImageViewer
        folderName="Webtoon Épisode 1"
        images={longChapter}
        initialIndex={0}
        onClose={vi.fn()}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Webtoon" }));
    const strip = screen.getByTestId("webtoon-strip");
    const mountedImages = within(strip).getAllByRole("img");
    expect(mountedImages.length).toBeGreaterThan(0);
    expect(mountedImages.length).toBeLessThan(15);
  });

  it("ignores stale out-of-order page decodes when turning pages rapidly", async () => {
    const viewSpy = vi
      .spyOn(backend, "getViewImageUrl")
      .mockImplementation((id) => `http://shiori.localhost/view/${id}`);
    const rawSpy = vi
      .spyOn(backend, "getImageUrl")
      .mockImplementation((id) => `http://shiori.localhost/image/${id}`);

    const resolvers = new Map<string, Array<() => void>>();

    const controlledCache = new ImagePrefetchCache(64 * 1024 * 1024, () => {
      const fake: PrefetchableImage = {
        src: "",
        decode() {
          const key = fake.src;
          return new Promise<void>((resolve) => {
            const list = resolvers.get(key) ?? [];
            list.push(resolve);
            resolvers.set(key, list);
          });
        },
      };
      return fake;
    });

    const resolveUrl = (id: string) => {
      for (const prefix of [
        "http://shiori.localhost/view/",
        "http://shiori.localhost/image/",
      ]) {
        const key = `${prefix}${id}`;
        const list = resolvers.get(key) ?? [];
        for (const fn of list) fn();
        resolvers.delete(key);
      }
    };

    try {
      render(
        <ImageViewer
          folderName="Course PNG"
          images={sampleImages}
          initialIndex={0}
          onClose={vi.fn()}
          prefetchCache={controlledCache}
        />,
      );

      expect(screen.getByRole("img", { name: /01-cover\.webp/i })).toBeTruthy();

      // Rapidly turn to page 2, then page 3 before page 2 finishes decoding
      fireEvent.click(screen.getByRole("button", { name: "Page suivante" }));
      fireEvent.click(screen.getByRole("button", { name: "Page suivante" }));
      expect(screen.getByText("3 / 4")).toBeTruthy();

      // Resolve page 3 first -> page 3 is displayed
      resolveUrl("img_3");
      await waitFor(() => {
        expect(screen.getByRole("img", { name: /03\.png/i })).toBeTruthy();
      });

      // Now resolve the stale page 2 decode -> page 3 MUST remain displayed
      resolveUrl("img_2");
      await waitFor(() => {
        expect(screen.getByRole("img", { name: /03\.png/i })).toBeTruthy();
        expect(screen.queryByRole("img", { name: /02\.png/i })).toBeNull();
      });
    } finally {
      viewSpy.mockRestore();
      rawSpy.mockRestore();
    }
  });

  it("opens directly in webtoon mode at initialIndex without resetting progress to page 0 (SHI-83)", async () => {
    const longChapter: ImageEntry[] = Array.from({ length: 100 }, (_, i) => ({
      id: `wt_${i + 1}`,
      name: `${String(i + 1).padStart(3, "0")}.webp`,
      extension: "webp",
      sizeBytes: 250_000,
      modifiedMs: 1_760_000_000_000,
      isAnimatedGif: false,
      width: 800,
      height: 1200,
    }));

    const reportedPages: number[] = [];
    render(
      <ImageViewer
        folderName="Webtoon Reprise"
        images={longChapter}
        initialIndex={49}
        defaultReadingMode="webtoon"
        onPageChange={(idx) => reportedPages.push(idx)}
        onClose={vi.fn()}
      />,
    );

    const strip = screen.getByTestId("webtoon-strip");
    await waitFor(() => {
      expect(strip.scrollTop).toBeGreaterThan(0);
    });
    expect(screen.getByText("50 / 100")).toBeTruthy();
    expect(reportedPages).not.toContain(0);
    expect(reportedPages).toContain(49);
  });

  it("preserves current page when switching to webtoon mode via keyboard shortcut (SHI-83)", async () => {
    const longChapter: ImageEntry[] = Array.from({ length: 40 }, (_, i) => ({
      id: `wtk_${i + 1}`,
      name: `${String(i + 1).padStart(3, "0")}.webp`,
      extension: "webp",
      sizeBytes: 250_000,
      modifiedMs: 1_760_000_000_000,
      isAnimatedGif: false,
      width: 800,
      height: 1200,
    }));

    const reportedPages: number[] = [];
    render(
      <ImageViewer
        folderName="Webtoon Clavier"
        images={longChapter}
        initialIndex={14}
        defaultReadingMode="single"
        onPageChange={(idx) => reportedPages.push(idx)}
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByText("15 / 40")).toBeTruthy();

    // Press V twice: single -> double -> webtoon
    fireEvent.keyDown(window, { key: "v" });
    fireEvent.keyDown(window, { key: "v" });

    const strip = await screen.findByTestId("webtoon-strip");
    await waitFor(() => {
      expect(strip.scrollTop).toBeGreaterThan(0);
    });
    expect(screen.getByText("15 / 40")).toBeTruthy();
    expect(reportedPages).not.toContain(0);
  });

  it("restores actual window fullscreen state on remount (chapter switch) so Escape exits fullscreen instead of leaving it orphaned (SHI-89)", async () => {
    const onClose = vi.fn();
    const { unmount } = render(
      <ImageViewer
        folderName="Chapitre 1"
        images={sampleImages}
        initialIndex={0}
        onClose={onClose}
      />,
    );

    // Enter fullscreen
    fireEvent.click(screen.getByRole("button", { name: "Plein écran" }));
    await waitFor(() => {
      expect(
        screen.getByRole("dialog").getAttribute("data-fullscreen"),
      ).toBe("true");
    });

    // Remount viewer (simulating switching to Chapitre 2 while in fullscreen)
    unmount();
    render(
      <ImageViewer
        folderName="Chapitre 2"
        images={sampleImages}
        initialIndex={0}
        onClose={onClose}
      />,
    );

    await waitFor(() => {
      expect(
        screen.getByRole("dialog").getAttribute("data-fullscreen"),
      ).toBe("true");
    });

    // First Escape must exit fullscreen without closing the viewer
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => {
      expect(
        screen.getByRole("dialog").getAttribute("data-fullscreen"),
      ).toBe("false");
    });
    expect(onClose).not.toHaveBeenCalled();
  });
});
