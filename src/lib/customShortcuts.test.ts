import { beforeEach, describe, expect, it } from "vitest";
import {
  CUSTOM_SHORTCUTS_STORAGE_KEY,
  DEFAULT_SHORTCUTS,
  assignShortcut,
  formatShortcutKey,
  loadCustomShortcuts,
  resetCustomShortcuts,
  saveCustomShortcuts,
} from "./customShortcuts";
import { resolveViewerKeyAction } from "./viewerKeys";

describe("customShortcuts (SHI-72)", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("assigns a new key, prevents two actions from sharing the same key, and rejects forbidden keys", () => {
    const res1 = assignShortcut(DEFAULT_SHORTCUTS, "next", "j");
    expect(res1.ok).toBe(true);
    if (!res1.ok) return;
    expect(res1.shortcuts.next).toBe("j");

    // Trying to assign "j" to another action must be rejected as a conflict
    const conflict = assignShortcut(res1.shortcuts, "prev", "J");
    expect(conflict.ok).toBe(false);
    if (!conflict.ok) {
      expect(conflict.conflictWith).toBe("next");
      expect(conflict.reason).toContain("Page suivante");
    }

    // Forbidden modifier / Escape keys are rejected
    const forbidden = assignShortcut(res1.shortcuts, "prev", "Escape");
    expect(forbidden.ok).toBe(false);
  });

  it("persists, reloads, deduplicates corrupt storage, and resets to defaults", () => {
    const updated = { ...DEFAULT_SHORTCUTS, "toggle-bookmark": "k" };
    saveCustomShortcuts(updated);
    expect(loadCustomShortcuts()["toggle-bookmark"]).toBe("k");

    // Corrupt JSON falls back to defaults
    window.localStorage.setItem(CUSTOM_SHORTCUTS_STORAGE_KEY, "{broken");
    expect(loadCustomShortcuts()).toEqual(DEFAULT_SHORTCUTS);

    // Duplicate keys in storage are deduplicated safely
    window.localStorage.setItem(
      CUSTOM_SHORTCUTS_STORAGE_KEY,
      JSON.stringify({ next: "z", prev: "z" }),
    );
    const loaded = loadCustomShortcuts();
    expect(loaded.next).toBe("z");
    expect(loaded.prev).not.toBe("z");

    expect(resetCustomShortcuts()).toEqual(DEFAULT_SHORTCUTS);
  });

  it("formats keys readably and resolves custom shortcuts in viewerKeys", () => {
    expect(formatShortcutKey("ArrowRight")).toBe("→");
    expect(formatShortcutKey("ArrowLeft")).toBe("←");
    expect(formatShortcutKey("ArrowUp")).toBe("↑");
    expect(formatShortcutKey("ArrowDown")).toBe("↓");
    expect(formatShortcutKey(" ")).toBe("Espace");
    expect(formatShortcutKey("PageUp")).toBe("Pg. préc.");
    expect(formatShortcutKey("PageDown")).toBe("Pg. suiv.");
    expect(formatShortcutKey("k")).toBe("K");

    const custom = { ...DEFAULT_SHORTCUTS, next: "j", "quick-copy": "p" };
    expect(resolveViewerKeyAction({ key: "j" }, custom)).toBe("next");
    expect(resolveViewerKeyAction({ key: "p" }, custom)).toBe("quick-copy");
  });
});
