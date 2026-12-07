import { describe, expect, it } from "vitest";
import { getFolderViewMetrics } from "./folderViewModes";

describe("folderViewModes metrics (SHI-14)", () => {
  it("enables thumbnails only for thumbnail grid modes and disables them for compact/list modes", () => {
    expect(getFolderViewMetrics("grid-lg").loadsThumbnails).toBe(true);
    expect(getFolderViewMetrics("grid-md").loadsThumbnails).toBe(true);
    expect(getFolderViewMetrics("grid-sm").loadsThumbnails).toBe(true);
    expect(getFolderViewMetrics("compact-folders").loadsThumbnails).toBe(false);
    expect(getFolderViewMetrics("list").loadsThumbnails).toBe(false);
  });

  it("orders thumbnail card widths from large to small and uses 1 column for list mode", () => {
    const lg = getFolderViewMetrics("grid-lg");
    const md = getFolderViewMetrics("grid-md");
    const sm = getFolderViewMetrics("grid-sm");
    const list = getFolderViewMetrics("list");

    expect(lg.minCardWidth).toBeGreaterThan(md.minCardWidth);
    expect(md.minCardWidth).toBeGreaterThan(sm.minCardWidth);
    expect(lg.rowHeight).toBeGreaterThan(md.rowHeight);
    expect(md.rowHeight).toBeGreaterThan(sm.rowHeight);
    expect(list.defaultColumns).toBe(1);
    expect(list.isList).toBe(true);
  });

  it("scales grid sizes according to global gridDensity", () => {
    const compact = getFolderViewMetrics("grid-md", "compact");
    const normal = getFolderViewMetrics("grid-md", "normal");
    const comfortable = getFolderViewMetrics("grid-md", "comfortable");
    expect(compact.minCardWidth).toBeLessThan(normal.minCardWidth);
    expect(comfortable.minCardWidth).toBeGreaterThan(normal.minCardWidth);
  });
});
