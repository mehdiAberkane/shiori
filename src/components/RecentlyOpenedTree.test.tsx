import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "../App";
import {
  RECENTLY_OPENED_STORAGE_KEY,
  RECENTLY_OPENED_TTL_MS,
} from "../lib/recentlyOpenedFolders";

describe("Recently opened 24h indicator in FolderTree (SHI-79)", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    window.localStorage.clear();
  });

  it("marks an opened folder in the left tree, persists across remount within 24h, and hides expired entries", async () => {
    const { unmount } = render(<App />);

    const treeNav = await screen.findByRole("navigation", {
      name: "Arborescence des dossiers",
    });
    expect(screen.queryAllByTestId("tree-recently-opened-dot")).toHaveLength(0);

    const folderButtons = Array.from(treeNav.querySelectorAll("button")).filter(
      (btn) => !btn.getAttribute("aria-label")?.match(/^(Déplier|Replier)/),
    );
    expect(folderButtons.length).toBeGreaterThan(1);

    // Open first non-root folder from tree -> indicator dot appears immediately
    fireEvent.click(folderButtons[1]);
    expect(
      (await screen.findAllByTestId("tree-recently-opened-dot")).length,
    ).toBeGreaterThanOrEqual(1);

    // Remount within 24h -> indicator persists
    unmount();
    render(<App />);
    expect(
      (await screen.findAllByTestId("tree-recently-opened-dot")).length,
    ).toBeGreaterThanOrEqual(1);

    // Backdate stored timestamp beyond 24h and remount -> indicator disappears
    cleanup();
    const raw = window.localStorage.getItem(RECENTLY_OPENED_STORAGE_KEY);
    expect(raw).toBeTruthy();
    const parsed = JSON.parse(raw!) as Record<string, number>;
    const expired: Record<string, number> = {};
    for (const key of Object.keys(parsed)) {
      expired[key] = Date.now() - RECENTLY_OPENED_TTL_MS - 60_000;
    }
    window.localStorage.setItem(
      RECENTLY_OPENED_STORAGE_KEY,
      JSON.stringify(expired),
    );

    render(<App />);
    await screen.findByRole("navigation", {
      name: "Arborescence des dossiers",
    });
    expect(screen.queryAllByTestId("tree-recently-opened-dot")).toHaveLength(0);
  });
});
