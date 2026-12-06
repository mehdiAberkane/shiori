import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";

export async function setWindowFullscreen(enabled: boolean): Promise<boolean> {
  if (isTauri()) {
    const win = getCurrentWindow();
    await win.setFullscreen(enabled);
    return win.isFullscreen();
  }

  if (typeof document !== "undefined") {
    try {
      if (enabled && !document.fullscreenElement) {
        if (typeof document.documentElement.requestFullscreen === "function") {
          await document.documentElement.requestFullscreen();
        }
      } else if (!enabled && document.fullscreenElement) {
        if (typeof document.exitFullscreen === "function") {
          await document.exitFullscreen();
        }
      }
    } catch {
      // Browser environments without user gesture or jsdom still keep logical fullscreen state
    }
  }

  return enabled;
}
