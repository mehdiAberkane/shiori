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

export function findNextUnreadChapter(
  folders: readonly FolderEntry[],
  currentFolder: FolderEntry,
  progressByFolder: Readonly<Record<string, ReadingProgress>>,
): FolderEntry | null {
  if (!currentFolder.parentId) return null;
  const siblings = folders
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
): HomeDashboardData {
  const readable = folders.filter((f) => f.imageCount > 0);

  const continueReading: ContinueReadingItem[] = [];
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
      continueReading.push({
        folder,
        progress,
        resumePageIndex,
        percent,
        nextUnreadChapter: findNextUnreadChapter(
          folders,
          folder,
          progressByFolder,
        ),
      });
    }
  }

  continueReading.sort(
    (a, b) => b.progress.updatedAtMs - a.progress.updatedAtMs,
  );
  recentlyRead.sort((a, b) => b.progress.updatedAtMs - a.progress.updatedAtMs);

  const recentlyAdded = [...readable]
    .sort(
      (a, b) =>
        (b.addedAtMs ?? 0) - (a.addedAtMs ?? 0) ||
        compareNatural(a.name, b.name),
    )
    .slice(0, limit);

  return {
    continueReading: continueReading.slice(0, limit),
    recentlyAdded,
    recentlyRead: recentlyRead.slice(0, limit),
  };
}
