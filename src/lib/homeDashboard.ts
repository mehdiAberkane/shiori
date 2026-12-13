import { compareNatural } from "./explorer";
import { getFolderReadingStatus, getResumePageIndex } from "./readingProgress";
import type { FolderEntry, ReadingProgress } from "../types/catalog";

export interface ContinueReadingItem {
  folder: FolderEntry;
  progress: ReadingProgress;
  resumePageIndex: number;
  percent: number;
  nextUnreadChapter: FolderEntry | null;
}

export interface HomeDashboardData {
  continueReading: ContinueReadingItem[];
  recentlyAdded: FolderEntry[];
  recentlyRead: Array<{ folder: FolderEntry; progress: ReadingProgress }>;
}

export const EMPTY_HOME_DASHBOARD: HomeDashboardData = {
  continueReading: [],
  recentlyAdded: [],
  recentlyRead: [],
};

export function findNextUnreadChapter(
  folders: readonly FolderEntry[],
  currentFolder: FolderEntry,
  progressByFolder: Readonly<Record<string, ReadingProgress>>,
  childrenByParent?: ReadonlyMap<string | null, readonly FolderEntry[]>,
): FolderEntry | null {
  if (!currentFolder.parentId) return null;
  const rawSiblings = childrenByParent?.get(currentFolder.parentId);
  const siblings = rawSiblings
    ? rawSiblings.filter((f) => f.imageCount > 0)
    : folders
        .filter(
          (f) => f.parentId === currentFolder.parentId && f.imageCount > 0,
        )
        .sort((a, b) => compareNatural(a.name, b.name));
  const idx = siblings.findIndex((f) => f.id === currentFolder.id);
  if (idx < 0) return null;
  for (let i = idx + 1; i < siblings.length; i += 1) {
    const candidate = siblings[i];
    const status = getFolderReadingStatus(
      progressByFolder[candidate.id],
      candidate.imageCount,
    );
    if (status !== "read") {
      return candidate;
    }
  }
  return null;
}

export function buildHomeDashboard(
  folders: readonly FolderEntry[],
  progressByFolder: Readonly<Record<string, ReadingProgress>>,
  limit = 12,
  childrenByParent?: ReadonlyMap<string | null, readonly FolderEntry[]>,
): HomeDashboardData {
  const readable = folders.filter((f) => f.imageCount > 0);

  const inProgressRaw: Array<{
    folder: FolderEntry;
    progress: ReadingProgress;
    resumePageIndex: number;
    percent: number;
  }> = [];
  const recentlyRead: Array<{ folder: FolderEntry; progress: ReadingProgress }> = [];

  for (const folder of readable) {
    const progress = progressByFolder[folder.id];
    if (!progress) continue;
    recentlyRead.push({ folder, progress });

    const status = getFolderReadingStatus(progress, folder.imageCount);
    if (status === "in_progress") {
      const total = Math.max(1, progress.totalPages || folder.imageCount);
      const resumePageIndex = getResumePageIndex(progress, folder.imageCount);
      const percent = Math.min(
        100,
        Math.round(((progress.lastPageIndex + 1) / total) * 100),
      );
      inProgressRaw.push({
        folder,
        progress,
        resumePageIndex,
        percent,
      });
    }
  }

  inProgressRaw.sort(
    (a, b) => b.progress.updatedAtMs - a.progress.updatedAtMs,
  );
  recentlyRead.sort((a, b) => b.progress.updatedAtMs - a.progress.updatedAtMs);

  // Only resolve nextUnreadChapter for the top `limit` displayed items (using the pre-sorted
  // childrenByParent index when provided, avoiding O(N * K log N) work on large libraries).
  const continueReading: ContinueReadingItem[] = inProgressRaw
    .slice(0, limit)
    .map((item) => ({
      ...item,
      nextUnreadChapter: findNextUnreadChapter(
        folders,
        item.folder,
        progressByFolder,
        childrenByParent,
      ),
    }));

  const recentlyAdded = [...readable]
    .sort(
      (a, b) =>
        (b.addedAtMs ?? 0) - (a.addedAtMs ?? 0) ||
        compareNatural(a.name, b.name),
    )
    .slice(0, limit);

  return {
    continueReading,
    recentlyAdded,
    recentlyRead: recentlyRead.slice(0, limit),
  };
}
