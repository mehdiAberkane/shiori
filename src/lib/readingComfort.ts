export interface MarginCropRect {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export const ZERO_MARGIN_CROP: MarginCropRect = {
  top: 0,
  right: 0,
  bottom: 0,
  left: 0,
};

export interface ReadingComfortSettings {
  autoCropMargins: boolean;
  brightness: number; // 60..140 (%)
  contrast: number; // 70..150 (%)
  warmth: number; // 0..50 (%)
  nightMode: boolean;
}

export const DEFAULT_READING_COMFORT: ReadingComfortSettings = {
  autoCropMargins: false,
  brightness: 100,
  contrast: 100,
  warmth: 0,
  nightMode: false,
};

const GLOBAL_STORAGE_KEY = "shiori:comfort:global";
const FOLDER_KEYS_INDEX = "shiori:comfort:folder-keys";
const MAX_STORED_FOLDER_COMFORT = 200;

function folderStorageKey(folderKey: string): string {
  return `shiori:comfort:folder:${folderKey}`;
}

function recordFolderComfortKey(folderKey: string): void {
  try {
    const raw = window.localStorage.getItem(FOLDER_KEYS_INDEX);
    const prev: string[] = raw ? (JSON.parse(raw) as string[]) : [];
    const next = [folderKey, ...prev.filter((k) => k !== folderKey)];
    while (next.length > MAX_STORED_FOLDER_COMFORT) {
      const evicted = next.pop();
      if (evicted) {
        window.localStorage.removeItem(folderStorageKey(evicted));
      }
    }
    window.localStorage.setItem(FOLDER_KEYS_INDEX, JSON.stringify(next));
  } catch {
    // Ignore storage unavailability
  }
}

export function loadReadingComfort(folderKey?: string): ReadingComfortSettings {
  try {
    if (folderKey) {
      const perFolder = window.localStorage.getItem(folderStorageKey(folderKey));
      if (perFolder) {
        return { ...DEFAULT_READING_COMFORT, ...JSON.parse(perFolder) };
      }
    }
    const globalRaw = window.localStorage.getItem(GLOBAL_STORAGE_KEY);
    if (globalRaw) {
      return { ...DEFAULT_READING_COMFORT, ...JSON.parse(globalRaw) };
    }
  } catch {
    // Ignore storage unavailability
  }
  return { ...DEFAULT_READING_COMFORT };
}

export function saveReadingComfort(
  settings: ReadingComfortSettings,
  folderKey?: string,
): void {
  try {
    const serialized = JSON.stringify(settings);
    window.localStorage.setItem(GLOBAL_STORAGE_KEY, serialized);
    if (folderKey) {
      window.localStorage.setItem(folderStorageKey(folderKey), serialized);
      recordFolderComfortKey(folderKey);
    }
  } catch {
    // Ignore storage unavailability
  }
}

export function buildComfortCssFilter(
  settings: ReadingComfortSettings,
): string | undefined {
  const parts: string[] = [];
  if (settings.brightness !== 100) {
    parts.push(`brightness(${settings.brightness}%)`);
  }
  if (settings.contrast !== 100) {
    parts.push(`contrast(${settings.contrast}%)`);
  }
  if (settings.warmth > 0) {
    parts.push(`sepia(${settings.warmth}%)`);
  }
  if (settings.nightMode) {
    parts.push("invert(88%)", "hue-rotate(180deg)");
  }
  return parts.length > 0 ? parts.join(" ") : undefined;
}

export function buildCropStyle(
  crop: MarginCropRect | null | undefined,
): { clipPath?: string; transform?: string } {
  if (!crop) return {};
  const t = Math.max(0, Math.min(0.3, crop.top));
  const r = Math.max(0, Math.min(0.3, crop.right));
  const b = Math.max(0, Math.min(0.3, crop.bottom));
  const l = Math.max(0, Math.min(0.3, crop.left));
  if (t + r + b + l < 0.01) {
    return {};
  }
  const scaleX = 1 / Math.max(0.4, 1 - l - r);
  const scaleY = 1 / Math.max(0.4, 1 - t - b);
  const scale = Math.min(scaleX, scaleY, 1.5);
  return {
    clipPath: `inset(${(t * 100).toFixed(2)}% ${(r * 100).toFixed(2)}% ${(b * 100).toFixed(2)}% ${(l * 100).toFixed(2)}%)`,
    transform: scale > 1.01 ? `scale(${scale.toFixed(3)})` : undefined,
  };
}
