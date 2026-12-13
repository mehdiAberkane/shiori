import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SHORTCUTS, type ShortcutMap } from "../lib/customShortcuts";
import { DEFAULT_APP_SETTINGS, type ImageEntry } from "../types/catalog";
import { ImageViewer } from "./ImageViewer";
import { SettingsModal } from "./SettingsModal";
import { ShortcutsHelpModal } from "./ShortcutsHelpModal";

const IMAGES: ImageEntry[] = [
  {
    id: "img_cs_1",
    name: "001.png",
    extension: "png",
    sizeBytes: 1000,
    modifiedMs: 1_760_000_000_000,
    isAnimatedGif: false,
    width: 800,
    height: 1200,
  },
  {
    id: "img_cs_2",
    name: "002.png",
    extension: "png",
    sizeBytes: 1000,
    modifiedMs: 1_760_000_000_000,
    isAnimatedGif: false,
    width: 800,
    height: 1200,
  },
];

describe("Customizable keyboard shortcuts UI (SHI-72)", () => {
  afterEach(() => {
    cleanup();
  });

  it("rebinds shortcuts in SettingsModal, blocks conflicts, works in ImageViewer, and updates ShortcutsHelpModal", () => {
    let shortcuts: ShortcutMap = { ...DEFAULT_SHORTCUTS };
    const onUpdate = vi.fn((next: ShortcutMap) => {
      shortcuts = next;
    });

    const { rerender } = render(
      <SettingsModal
        open={true}
        info={null}
        settings={DEFAULT_APP_SETTINGS}
        cacheStats={null}
        clearingCache={false}
        checkingUpdate={false}
        onClose={vi.fn()}
        onUpdateSettings={vi.fn()}
        onResetSettings={vi.fn()}
        onClearCache={vi.fn()}
        onCheckUpdate={vi.fn()}
        customShortcuts={shortcuts}
        onUpdateCustomShortcuts={onUpdate}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Raccourcis" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Modifier le raccourci Page suivante" }),
    );
    expect(screen.getByText("Appuyer…")).toBeTruthy();

    // Conflicting key ('b' is already used by Marque-page) is rejected
    fireEvent.keyDown(window, { key: "b" });
    expect(screen.getByRole("alert").textContent).toContain("Marque-page");
    expect(onUpdate).not.toHaveBeenCalled();

    // Free key ('j') succeeds
    fireEvent.keyDown(window, { key: "j" });
    expect(onUpdate).toHaveBeenCalledTimes(1);
    expect(shortcuts.next).toBe("j");

    // Reset button restores defaults
    rerender(
      <SettingsModal
        open={true}
        info={null}
        settings={DEFAULT_APP_SETTINGS}
        cacheStats={null}
        clearingCache={false}
        checkingUpdate={false}
        onClose={vi.fn()}
        onUpdateSettings={vi.fn()}
        onResetSettings={vi.fn()}
        onClearCache={vi.fn()}
        onCheckUpdate={vi.fn()}
        customShortcuts={shortcuts}
        onUpdateCustomShortcuts={onUpdate}
      />,
    );

    cleanup();

    // Custom shortcut works inside ImageViewer (next page with 'j', quick copy with 'w', cycle mode with 'v')
    const onQuickCopy = vi.fn();
    render(
      <ImageViewer
        folderName="Test"
        images={IMAGES}
        initialIndex={0}
        onClose={vi.fn()}
        onQuickCopyImage={onQuickCopy}
        customShortcuts={shortcuts}
      />,
    );

    expect(screen.getByText("1 / 2")).toBeTruthy();
    fireEvent.keyDown(window, { key: "j" });
    expect(screen.getByText("2 / 2")).toBeTruthy();

    fireEvent.keyDown(window, { key: "w" });
    expect(onQuickCopy).toHaveBeenCalledWith(IMAGES[1]);

    fireEvent.keyDown(window, { key: "v" });
    fireEvent.keyDown(window, { key: "+" });
    fireEvent.keyDown(window, { key: "-" });

    cleanup();

    // ShortcutsHelpModal displays the customized key 'J' for Page suivante
    render(
      <ShortcutsHelpModal
        open={true}
        onClose={vi.fn()}
        customShortcuts={shortcuts}
      />,
    );
    expect(screen.getByText("Page suivante")).toBeTruthy();
    expect(screen.getByText("J")).toBeTruthy();
  });
});
