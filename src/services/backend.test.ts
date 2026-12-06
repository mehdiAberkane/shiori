import { describe, expect, it } from "vitest";
import { buildShioriAssetUrl, getImageUrl } from "./backend";

describe("backend protocol URLs", () => {
  it("builds safe shiori:// custom protocol URLs for thumbnails and full images", () => {
    expect(buildShioriAssetUrl("thumb", "img_abc123")).toBe(
      "http://shiori.localhost/thumb/img_abc123",
    );
    expect(buildShioriAssetUrl("thumb", "img_abc123", "compact")).toBe(
      "http://shiori.localhost/thumb/compact/img_abc123",
    );
    expect(buildShioriAssetUrl("image", "img_abc123")).toBe(
      "http://shiori.localhost/image/img_abc123",
    );
  });

  it("falls back to SVG data URIs outside Tauri runtime", () => {
    expect(getImageUrl("img_demo_ch1_1").startsWith("data:image/svg+xml")).toBe(
      true,
    );
  });
});
