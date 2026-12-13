import { beforeEach, describe, expect, it } from "vitest";
import {
  RECENTLY_OPENED_STORAGE_KEY,
  RECENTLY_OPENED_TTL_MS,
  getRecentlyOpenedFolderIds,
  loadRecentlyOpenedFolders,
  markFolderRecentlyOpened,
  pruneRecentlyOpened,
  saveRecentlyOpenedFolders,
} from "./recentlyOpenedFolders";

describe("recentlyOpenedFolders (SHI-79)", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("marks folders as recently opened, expires entries older than 24h, and caps max entries", () => {
    const baseNow = 1_800_000_000_000;
    let map = markFolderRecentlyOpened({}, "fld_1", baseNow);
    map = markFolderRecentlyOpened(map, "fld_2", baseNow + 1000);

    expect(getRecentlyOpenedFolderIds(map, baseNow + 60_000).has("fld_1")).toBe(
      true,
    );
    expect(getRecentlyOpenedFolderIds(map, baseNow + 60_000).has("fld_2")).toBe(
      true,
    );

    // 23h59 later -> still present
    const almostExpired = baseNow + RECENTLY_OPENED_TTL_MS - 60_000;
    expect(getRecentlyOpenedFolderIds(map, almostExpired).has("fld_1")).toBe(
      true,
    );

    // 24h01 later -> expired and purged
    const after24h = baseNow + RECENTLY_OPENED_TTL_MS + 60_000;
    expect(getRecentlyOpenedFolderIds(map, after24h).size).toBe(0);

    // Max entry cap keeps most recent
    const capped = pruneRecentlyOpened(
      { a: baseNow, b: baseNow + 10, c: baseNow + 20 },
      baseNow + 30,
      RECENTLY_OPENED_TTL_MS,
      2,
    );
    expect(Object.keys(capped).sort()).toEqual(["b", "c"]);
  });

  it("persists to localStorage, purges expired entries on reload, and recovers from corrupt JSON", () => {
    const now = 1_800_000_000_000;
    saveRecentlyOpenedFolders(
      {
        fresh: now - 1000,
        expired: now - RECENTLY_OPENED_TTL_MS - 5000,
      },
      now,
    );
    const loaded = loadRecentlyOpenedFolders(now);
    expect(Object.keys(loaded)).toEqual(["fresh"]);

    window.localStorage.setItem(RECENTLY_OPENED_STORAGE_KEY, "{corrupt");
    expect(loadRecentlyOpenedFolders(now)).toEqual({});
  });
});
