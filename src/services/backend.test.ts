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

  it("appends version query parameter and changes URL when file mtime or size changes", () => {
    const v1 = buildShioriAssetUrl("thumb", "img_abc123", "grid", {
      modifiedMs: 1_760_000_000_000,
      sizeBytes: 42_000,
    });
    const v2 = buildShioriAssetUrl("thumb", "img_abc123", "grid", {
      modifiedMs: 1_760_000_005_000,
      sizeBytes: 42_000,
    });
    const v3 = buildShioriAssetUrl("image", "img_abc123", "grid", {
      modifiedMs: 1_760_000_000_000,
      sizeBytes: 43_000,
    });

    expect(v1).toBe(
      "http://shiori.localhost/thumb/img_abc123?v=1760000000000-42000",
    );
    expect(v2).not.toBe(v1);
    expect(v3).toBe(
      "http://shiori.localhost/image/img_abc123?v=1760000000000-43000",
    );
  });

  it("falls back to SVG data URIs outside Tauri runtime", () => {
    expect(getImageUrl("img_demo_ch1_1").startsWith("data:image/svg+xml")).toBe(
      true,
    );
  });
});
