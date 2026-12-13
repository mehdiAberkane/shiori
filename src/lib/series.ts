import { getFolderReadingStatus } from "./readingProgress";
import type { FolderEntry, ReadingProgress } from "../types/catalog";

export interface SeriesSummary {
  folder: FolderEntry;
  chapters: FolderEntry[];
  readCount: number;
  inProgressCount: number;
  totalChapters: number;
  progressPercent: number;
  coverImageId: string | null;
  nextChapter: FolderEntry | null;
  isCompleted: boolean;
}

export interface ReadStatusUndoEntry {
  folderId: string;
  totalPages: number;
  wasRead: boolean;
}

export interface ReadStatusUndoBatch {
  label: string;
  entries: ReadStatusUndoEntry[];
}

/**
 * Groups readable chapters (`imageCount > 0`) under their parent series folder.
 *
 * - Any non-root folder that has at least one direct readable child chapter (or nested
 *   readable descendants when intermediate folders exist) becomes a series card.
 * - Direct readable leaf folders sitting straight under the library root (standalone
 *   volumes with no subfolders) are also included as 1-chapter series so nothing disappears.
 */
export function buildSeriesList(
  folders: readonly FolderEntry[],
  progressByFolder: Readonly<Record<string, ReadingProgress>>,
): SeriesSummary[] {
  if (folders.length === 0) {
    return [];
  }

  const byId = new Map<string, FolderEntry>();
  const childrenByParent = new Map<string | null, FolderEntry[]>();
  for (const folder of folders) {
    byId.set(folder.id, folder);
    const list = childrenByParent.get(folder.parentId);
    if (list) {
      list.push(folder);
    } else {
      childrenByParent.set(folder.parentId, [folder]);
    }
  }

  const rootFolder = folders.find((f) => f.parentId === null) ?? null;
  const rootId = rootFolder?.id ?? null;

  const collectReadableChapters = (parentId: string): FolderEntry[] => {
    const out: FolderEntry[] = [];
    const stack = [...(childrenByParent.get(parentId) ?? [])].reverse();
    while (stack.length > 0) {
      const node = stack.pop()!;
      if (node.imageCount > 0) {
        out.push(node);
      }
      const sub = childrenByParent.get(node.id);
      if (sub && sub.length > 0) {
        for (let i = sub.length - 1; i >= 0; i--) {
          stack.push(sub[i]);
        }
      }
    }
    return out;
  };

  const candidates = rootId
    ? (childrenByParent.get(rootId) ?? [])
    : folders.filter((f) => f.parentId === null);

  const series: SeriesSummary[] = [];

  for (const candidate of candidates) {
    const nestedChapters = collectReadableChapters(candidate.id);
    const chapters =
      nestedChapters.length > 0
        ? nestedChapters
        : candidate.imageCount > 0
          ? [candidate]
          : [];

    if (chapters.length === 0) {
      continue;
    }

    let readCount = 0;
    let inProgressCount = 0;
    let firstUnread: FolderEntry | null = null;
    let latestInProgress: { folder: FolderEntry; updatedAtMs: number } | null =
      null;

    for (const chapter of chapters) {
      const progress = progressByFolder[chapter.id];
      const status = getFolderReadingStatus(progress, chapter.imageCount);
      if (status === "read") {
        readCount += 1;
      } else if (status === "in_progress") {
        inProgressCount += 1;
        const ts = progress?.updatedAtMs ?? 0;
        if (!latestInProgress || ts > latestInProgress.updatedAtMs) {
          latestInProgress = { folder: chapter, updatedAtMs: ts };
        }
        if (!firstUnread) {
          firstUnread = chapter;
        }
      } else if (!firstUnread) {
        firstUnread = chapter;
      }
    }

    const totalChapters = chapters.length;
    const progressPercent = Math.round((readCount / totalChapters) * 100);
    const nextChapter = latestInProgress?.folder ?? firstUnread;
    const coverImageId =
      candidate.coverImageId ??
      chapters.find((c) => c.coverImageId)?.coverImageId ??
      null;

    series.push({
      folder: candidate,
      chapters,
      readCount,
      inProgressCount,
      totalChapters,
      progressPercent,
      coverImageId,
      nextChapter,
      isCompleted: readCount === totalChapters,
    });
  }

  return series;
}

/**
 * Captures the prior read/unread status of every chapter in a batch so a bulk
 * "mark series as read/unread" action can be undone in one click.
 */
export function buildReadStatusUndoBatch(
  label: string,
  chapters: readonly FolderEntry[],
  progressByFolder: Readonly<Record<string, ReadingProgress>>,
): ReadStatusUndoBatch {
  return {
    label,
    entries: chapters.map((chapter) => ({
      folderId: chapter.id,
      totalPages: Math.max(1, chapter.imageCount),
      wasRead:
        getFolderReadingStatus(
          progressByFolder[chapter.id],
          chapter.imageCount,
        ) === "read",
    })),
  };
}
