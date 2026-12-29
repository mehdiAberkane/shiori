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
  missingChapters: number[];
}

const ARCHIVE_EXT_RE = /\.(cbz|cbr|cb7|zip|rar|7z)$/i;
const BRACKET_TAG_RE = /\[[^\]]*\]|\([^)]*\)/g;
const EXPLICIT_CHAPTER_RE =
  /(?:^|[\s._-])(?:chapitre|chap|ch|épisode|episode|ep|c)\.?\s*#?\s*0*(\d+(?:[.,]\d+)?)/i;
const EXPLICIT_VOLUME_RE =
  /(?:^|[\s._-])(?:tome|volume|vol|t|v|#)\.?\s*0*(\d+(?:[.,]\d+)?)/i;
const STANDALONE_NUMBER_RE = /(?:^|[^\d])0*(\d+(?:[.,]\d+)?)(?!\d)/g;
const MAX_CHAPTER_SPAN = 2000;

/**
 * Extracts a chapter (or volume) number from a chapter folder/archive name (SHI-125).
 * Returns `null` when no reliable number can be identified.
 */
export function extractChapterNumber(name: string): number | null {
  const withoutExt = name.replace(ARCHIVE_EXT_RE, "").trim();
  if (!withoutExt) return null;

  const cleaned = withoutExt.replace(BRACKET_TAG_RE, " ").trim();
  const target = cleaned.length > 0 ? cleaned : withoutExt;

  const explicitChapter = target.match(EXPLICIT_CHAPTER_RE);
  if (explicitChapter?.[1]) {
    const parsed = Number.parseFloat(explicitChapter[1].replace(",", "."));
    return Number.isFinite(parsed) ? parsed : null;
  }

  const explicitVolume = target.match(EXPLICIT_VOLUME_RE);
  if (explicitVolume?.[1]) {
    const parsed = Number.parseFloat(explicitVolume[1].replace(",", "."));
    return Number.isFinite(parsed) ? parsed : null;
  }

  let lastNumber: number | null = null;
  let match: RegExpExecArray | null;
  STANDALONE_NUMBER_RE.lastIndex = 0;
  while ((match = STANDALONE_NUMBER_RE.exec(target)) !== null) {
    const parsed = Number.parseFloat(match[1].replace(",", "."));
    if (Number.isFinite(parsed)) {
      lastNumber = parsed;
    }
  }
  return lastNumber;
}

/**
 * Detects missing integer chapter numbers between the lowest and highest
 * detected chapter numbers in a series (SHI-125). Fractional bonus chapters
 * (e.g. 12.5) are ignored so they never trigger false gaps.
 */
export function detectMissingChapterNumbers(
  chapters: readonly FolderEntry[],
): number[] {
  if (chapters.length < 2) {
    return [];
  }

  const integerNumbers = new Set<number>();
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;

  for (const chapter of chapters) {
    const num = extractChapterNumber(chapter.name);
    if (num === null || num <= 0) continue;
    // Ignore fractional bonus chapters (e.g. 12.5) when checking integer continuity
    if (!Number.isInteger(num)) continue;
    integerNumbers.add(num);
    if (num < min) min = num;
    if (num > max) max = num;
  }

  if (integerNumbers.size < 2 || max - min > MAX_CHAPTER_SPAN) {
    return [];
  }

  const missing: number[] = [];
  for (let n = min + 1; n < max; n += 1) {
    if (!integerNumbers.has(n)) {
      missing.push(n);
    }
  }
  return missing;
}

/**
 * Formats a sorted list of missing chapter numbers concisely, collapsing
 * runs of 3+ consecutive numbers into ranges (e.g. `[3, 4, 5, 12]` -> `"3-5, 12"`).
 */
export function formatMissingChaptersList(
  missing: readonly number[],
): string {
  if (missing.length === 0) return "";
  const parts: string[] = [];
  let start = missing[0];
  let end = missing[0];

  const flush = () => {
    if (end - start >= 2) {
      parts.push(`${start}-${end}`);
    } else if (end === start + 1) {
      parts.push(`${start}`, `${end}`);
    } else {
      parts.push(`${start}`);
    }
  };

  for (let i = 1; i < missing.length; i += 1) {
    const current = missing[i];
    if (current === end + 1) {
      end = current;
    } else {
      flush();
      start = current;
      end = current;
    }
  }
  flush();
  return parts.join(", ");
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
      missingChapters: detectMissingChapterNumbers(chapters),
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

/**
 * Computes a map `parentFolderId -> missing chapter numbers` across the entire
 * folder index so the classic folder grid and tree can display missing-chapter
 * badges without opening Series view (SHI-166).
 */
export function buildMissingChaptersByFolderMap(
  childrenByParent: ReadonlyMap<string | null, readonly FolderEntry[]>,
): Map<string, number[]> {
  const result = new Map<string, number[]>();
  for (const [parentId, children] of childrenByParent.entries()) {
    if (parentId === null || children.length < 2) continue;
    const chapterChildren = children.filter((c) => c.imageCount > 0);
    if (chapterChildren.length < 2) continue;
    const missing = detectMissingChapterNumbers(chapterChildren);
    if (missing.length > 0) {
      result.set(parentId, missing);
    }
  }
  return result;
}
