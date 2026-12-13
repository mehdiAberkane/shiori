import { describe, expect, it } from "vitest";
import { readScrollPosition, recordScrollPosition } from "./scrollMemory";

describe("scrollMemory (SHI-75)", () => {
  it("records, reads, normalizes and evicts LRU entries past maxEntries", () => {
    const store = new Map<string, number>();
    expect(readScrollPosition(store, "a")).toBe(0);

    recordScrollPosition(store, "a", 420.6, 3);
    recordScrollPosition(store, "b", 800, 3);
    recordScrollPosition(store, "c", 1200, 3);
    expect(readScrollPosition(store, "a")).toBe(421);

    // Refresh "a" so "b" becomes the oldest entry
    recordScrollPosition(store, "a", 500, 3);
    recordScrollPosition(store, "d", 950, 3);

    expect(store.size).toBe(3);
    expect(readScrollPosition(store, "b")).toBe(0);
    expect(readScrollPosition(store, "a")).toBe(500);
    expect(readScrollPosition(store, "d")).toBe(950);

    // Negative / non-finite values are clamped or ignored safely
    recordScrollPosition(store, "d", -50, 3);
    expect(readScrollPosition(store, "d")).toBe(0);
    recordScrollPosition(store, "d", Number.NaN, 3);
    expect(readScrollPosition(store, "d")).toBe(0);
  });
});
