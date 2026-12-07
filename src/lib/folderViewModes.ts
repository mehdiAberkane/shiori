import type { FolderViewMode, GridDensity } from "../types/catalog";

export interface FolderViewMetrics {
  mode: FolderViewMode;
  label: string;
  minCardWidth: number;
  rowHeight: number;
  gap: number;
  defaultColumns: number;
  loadsThumbnails: boolean;
  isList: boolean;
}

export const FOLDER_VIEW_MODE_OPTIONS: ReadonlyArray<{
  mode: FolderViewMode;
  label: string;
}> = [
  { mode: "grid-lg", label: "Grandes miniatures" },
  { mode: "grid-md", label: "Miniatures moyennes" },
  { mode: "grid-sm", label: "Petites miniatures" },
  { mode: "compact-folders", label: "Petits dossiers" },
  { mode: "list", label: "Liste détaillée" },
];

const BASE_METRICS: Record<FolderViewMode, FolderViewMetrics> = {
  "grid-lg": {
    mode: "grid-lg",
    label: "Grandes miniatures",
    minCardWidth: 230,
    rowHeight: 356,
    gap: 18,
    defaultColumns: 3,
    loadsThumbnails: true,
    isList: false,
  },
  "grid-md": {
    mode: "grid-md",
    label: "Miniatures moyennes",
    minCardWidth: 178,
    rowHeight: 296,
    gap: 16,
    defaultColumns: 4,
    loadsThumbnails: true,
    isList: false,
  },
  "grid-sm": {
    mode: "grid-sm",
    label: "Petites miniatures",
    minCardWidth: 136,
    rowHeight: 234,
    gap: 12,
    defaultColumns: 5,
    loadsThumbnails: true,
    isList: false,
  },
  "compact-folders": {
    mode: "compact-folders",
    label: "Petits dossiers",
    minCardWidth: 186,
    rowHeight: 68,
    gap: 10,
    defaultColumns: 4,
    loadsThumbnails: false,
    isList: false,
  },
  list: {
    mode: "list",
    label: "Liste détaillée",
    minCardWidth: 100_000,
    rowHeight: 46,
    gap: 4,
    defaultColumns: 1,
    loadsThumbnails: false,
    isList: true,
  },
};

export function getFolderViewMetrics(
  mode: FolderViewMode,
  density: GridDensity = "normal",
): FolderViewMetrics {
  const base = BASE_METRICS[mode];
  if (mode === "list" || mode === "compact-folders" || density === "normal") {
    return base;
  }
  const factor = density === "compact" ? 0.88 : 1.12;
  return {
    ...base,
    minCardWidth: Math.round(base.minCardWidth * factor),
    rowHeight: Math.round(base.rowHeight * factor),
    gap: Math.max(8, Math.round(base.gap * factor)),
  };
}
