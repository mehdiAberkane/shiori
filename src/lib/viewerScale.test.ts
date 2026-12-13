import { describe, expect, it } from "vitest";
import { computeTargetDisplayWidth } from "./viewerScale";

describe("computeTargetDisplayWidth (SHI-55)", () => {
  it("targets height-constrained display width for portrait pages in height and contain modes", () => {
    // 2500x3600 manga page on 1920x1080 (1x DPR): displayed width = 1080 * 2500/3600 = 750 px
    const fitPage = computeTargetDisplayWidth(
      { width: 2500, height: 3600 },
      "contain",
      "single",
      1920,
      1080,
      1,
    );
    expect(fitPage).toBe(750);

    const fitHeight = computeTargetDisplayWidth(
      { width: 2500, height: 3600 },
      "height",
      "single",
      1920,
      1080,
      1,
    );
    expect(fitHeight).toBe(750);
  });

  it("uses full viewport width in width and webtoon modes", () => {
    const fitWidth = computeTargetDisplayWidth(
      { width: 2500, height: 3600 },
      "width",
      "single",
      1920,
      1080,
      1,
    );
    expect(fitWidth).toBe(1920);

    const webtoon = computeTargetDisplayWidth(
      { width: 2500, height: 3600 },
      "contain",
      "webtoon",
      1920,
      1080,
      1.5,
    );
    expect(webtoon).toBe(2880);
  });

  it("halves available width in double-page mode and respects DPR", () => {
    // Wide double-spread image (3000x1500) in double mode on 1920x1080 @ 2x DPR:
    // column width = 1920*2/2 = 1920, height-bounded = 1080*2*(3000/1500) = 4320 -> min = 1920
    const width = computeTargetDisplayWidth(
      { width: 3000, height: 1500 },
      "contain",
      "double",
      1920,
      1080,
      2,
    );
    expect(width).toBe(1920);
  });

  it("falls back cleanly to viewport width when image dimensions are missing", () => {
    const width = computeTargetDisplayWidth(
      { width: null, height: null },
      "contain",
      "single",
      1600,
      900,
      1,
    );
    expect(width).toBe(1600);
  });
});
