import { describe, expect, it } from "vitest";
import { resolveViewerKeyAction } from "./viewerKeys";

describe("resolveViewerKeyAction", () => {
  it("maps navigation, fit mode and fullscreen shortcuts", () => {
    expect(resolveViewerKeyAction({ key: "ArrowRight" })).toBe("next");
    expect(resolveViewerKeyAction({ key: " " })).toBe("next");
    expect(resolveViewerKeyAction({ key: "PageDown" })).toBe("next");
    expect(resolveViewerKeyAction({ key: "ArrowLeft" })).toBe("prev");
    expect(resolveViewerKeyAction({ key: "q" })).toBe("prev");
    expect(resolveViewerKeyAction({ key: "Home" })).toBe("first");
    expect(resolveViewerKeyAction({ key: "End" })).toBe("last");
    expect(resolveViewerKeyAction({ key: "F11" })).toBe("toggle-fullscreen");
    expect(resolveViewerKeyAction({ key: "f" })).toBe("toggle-fullscreen");
    expect(resolveViewerKeyAction({ key: "1" })).toBe("fit-contain");
    expect(resolveViewerKeyAction({ key: "2" })).toBe("fit-width");
    expect(resolveViewerKeyAction({ key: "3" })).toBe("fit-height");
    expect(resolveViewerKeyAction({ key: "4" })).toBe("fit-actual");
    expect(resolveViewerKeyAction({ key: "Escape" })).toBe("escape");
  });

  it("ignores keys inside inputs (except Escape) and modifier combinations", () => {
    expect(
      resolveViewerKeyAction({ key: "ArrowRight", targetTagName: "INPUT" }),
    ).toBeNull();
    expect(
      resolveViewerKeyAction({ key: "Escape", targetTagName: "INPUT" }),
    ).toBe("escape");
    expect(resolveViewerKeyAction({ key: "f", ctrlKey: true })).toBeNull();
  });
});
