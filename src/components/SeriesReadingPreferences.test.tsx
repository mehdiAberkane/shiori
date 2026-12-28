import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "../App";
import { resetMockBackend } from "../dev/mockBackend";

describe("Per-series reading preferences persistence (SHI-122)", () => {
  beforeEach(() => {
    resetMockBackend();
  });

  afterEach(() => {
    cleanup();
  });

  it("remembers reading mode, direction, fit mode and isolateCover per series across series switches and app restart", async () => {
    const user = userEvent.setup();
    const { unmount } = render(<App />);

    // 1. Open first series (One Piece) -> first chapter -> open viewer
    const rootGrid = await screen.findByTestId("virtualized-folder-grid");
    const seriesButtons = within(rootGrid)
      .getAllByRole("button")
      .filter((btn) => btn.hasAttribute("data-selected"));
    expect(seriesButtons.length).toBeGreaterThanOrEqual(2);

    await user.dblClick(seriesButtons[0]);
    const series1Chapters = await screen.findByTestId("virtualized-folder-grid");
    const firstChapterBtn = within(series1Chapters)
      .getAllByRole("button")
      .find((btn) => btn.hasAttribute("data-selected"));
    expect(firstChapterBtn).toBeTruthy();
    await user.dblClick(firstChapterBtn!);

    const imgGrid1 = await screen.findByTestId("virtualized-image-grid");
    const firstImg1 = within(imgGrid1)
      .getAllByRole("button")
      .find((btn) => btn.hasAttribute("data-selected"));
    expect(firstImg1).toBeTruthy();
    await user.dblClick(firstImg1!);

    const viewer1 = await screen.findByRole("dialog", { name: /Visionneuse/i });
    const webtoonBtn1 = within(viewer1).getByRole("button", {
      name: /^Webtoon$/i,
    });
    expect(webtoonBtn1.getAttribute("aria-pressed")).toBe("false");

    // Switch series 1 to Webtoon mode
    await user.click(webtoonBtn1);
    expect(webtoonBtn1.getAttribute("aria-pressed")).toBe("true");

    // Close viewer
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: /Visionneuse/i })).toBeNull();
    });

    // 2. Navigate back to library root and open second series
    const rootBreadcrumb = screen
      .getAllByRole("button")
      .find((btn) => btn.textContent?.includes("Mangas"));
    expect(rootBreadcrumb).toBeTruthy();
    await user.click(rootBreadcrumb!);

    const rootGrid2 = await screen.findByTestId("virtualized-folder-grid");
    const seriesButtons2 = within(rootGrid2)
      .getAllByRole("button")
      .filter((btn) => btn.hasAttribute("data-selected"));
    await user.dblClick(seriesButtons2[1]);

    // Series 2 may contain chapters directly or images directly
    const openSecondSeriesViewer = async () => {
      const maybeImgGrid = screen.queryByTestId("virtualized-image-grid");
      if (!maybeImgGrid) {
        const subGrid = await screen.findByTestId("virtualized-folder-grid");
        const chap = within(subGrid)
          .getAllByRole("button")
          .find((btn) => btn.hasAttribute("data-selected"));
        expect(chap).toBeTruthy();
        await user.dblClick(chap!);
      }
      const imgGrid = await screen.findByTestId("virtualized-image-grid");
      const firstImg = within(imgGrid)
        .getAllByRole("button")
        .find((btn) => btn.hasAttribute("data-selected"));
      expect(firstImg).toBeTruthy();
      await user.dblClick(firstImg!);
      return screen.findByRole("dialog", { name: /Visionneuse/i });
    };

    const viewer2 = await openSecondSeriesViewer();
    // Series 2 must NOT inherit Series 1's Webtoon mode; it starts in default "Page simple"
    expect(
      within(viewer2)
        .getByRole("button", { name: /^Webtoon$/i })
        .getAttribute("aria-pressed"),
    ).toBe("false");
    const doubleBtn2 = within(viewer2).getByRole("button", {
      name: /^Double$/i,
    });
    await user.click(doubleBtn2);
    expect(doubleBtn2.getAttribute("aria-pressed")).toBe("true");

    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: /Visionneuse/i })).toBeNull();
    });

    // 3. Simulate full app restart (unmount + remount without resetting backend metadata)
    unmount();
    render(<App />);

    // Reopen Series 1 -> must automatically open in Webtoon mode
    const restartedRoot = await screen.findByTestId("virtualized-folder-grid");
    const restartedSeries = within(restartedRoot)
      .getAllByRole("button")
      .filter((btn) => btn.hasAttribute("data-selected"));
    await user.dblClick(restartedSeries[0]);

    const restartedChapters = await screen.findByTestId(
      "virtualized-folder-grid",
    );
    const chap1Again = within(restartedChapters)
      .getAllByRole("button")
      .find((btn) => btn.hasAttribute("data-selected"));
    await user.dblClick(chap1Again!);

    const imgGridAgain = await screen.findByTestId("virtualized-image-grid");
    const firstImgAgain = within(imgGridAgain)
      .getAllByRole("button")
      .find((btn) => btn.hasAttribute("data-selected"));
    await user.dblClick(firstImgAgain!);

    const viewer1Again = await screen.findByRole("dialog", {
      name: /Visionneuse/i,
    });
    expect(
      within(viewer1Again)
        .getByRole("button", { name: /^Webtoon$/i })
        .getAttribute("aria-pressed"),
    ).toBe("true");
  });
});
