export const READING_LOG_STORAGE_KEY = "shiori.readingLog.v1";
export const MAX_READING_LOG_ENTRIES = 1000;
export const MAX_READING_LOG_BYTES = 128 * 1024;
export const MAX_PAGE_DWELL_MS = 120_000;
export const STATS_WINDOW_DAYS = 30;

export interface ReadingLogEntry {
  /** Local calendar date in YYYY-MM-DD format. */
  day: string;
  folderId: string;
  folderName: string;
  seriesName: string;
  pagesRead: number;
  chaptersCompleted: number;
  durationMs: number;
}

export interface ReadingDelta {
  day: string;
  folderId: string;
  folderName: string;
  seriesName: string;
  pagesRead: number;
  chaptersCompleted: number;
  durationMs: number;
}

export interface PeriodStats {
  pagesRead: number;
  chaptersCompleted: number;
  durationMs: number;
}

export interface DailyStatPoint {
  day: string;
  label: string;
  pagesRead: number;
  chaptersCompleted: number;
  durationMs: number;
}

export interface SeriesStatRow {
  seriesName: string;
  pagesRead: number;
  chaptersCompleted: number;
  durationMs: number;
}

export interface ReadingStatsSummary {
  today: PeriodStats;
  week: PeriodStats;
  month: PeriodStats;
  total: PeriodStats;
  currentStreakDays: number;
  longestStreakDays: number;
  daily30Days: DailyStatPoint[];
  topSeries: SeriesStatRow[];
  entryCount: number;
  maxEntries: number;
  approxBytes: number;
  maxBytes: number;
}

export function formatLocalDayKey(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function shiftLocalDay(referenceDate: Date, offsetDays: number): Date {
  const shifted = new Date(
    referenceDate.getFullYear(),
    referenceDate.getMonth(),
    referenceDate.getDate(),
  );
  shifted.setDate(shifted.getDate() + offsetDays);
  return shifted;
}

function isValidDayKey(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function sanitizeCount(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : 0;
}

function sanitizeLabel(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  if (!trimmed) return fallback;
  return trimmed.length > 120 ? trimmed.slice(0, 120) : trimmed;
}

export function estimateReadingLogBytes(
  entries: readonly ReadingLogEntry[],
): number {
  return JSON.stringify(entries).length;
}

/**
 * Enforces both the entry count cap and the serialized byte cap by dropping
 * the oldest entries (sorted chronologically by day).
 */
export function pruneReadingLog(
  entries: readonly ReadingLogEntry[],
  maxEntries = MAX_READING_LOG_ENTRIES,
  maxBytes = MAX_READING_LOG_BYTES,
): ReadingLogEntry[] {
  const sorted = [...entries].sort((a, b) => a.day.localeCompare(b.day));
  let trimmed =
    sorted.length > maxEntries
      ? sorted.slice(sorted.length - maxEntries)
      : sorted;

  while (trimmed.length > 0 && estimateReadingLogBytes(trimmed) > maxBytes) {
    const dropCount = Math.max(1, Math.ceil(trimmed.length * 0.1));
    trimmed = trimmed.slice(dropCount);
  }
  return trimmed;
}

/**
 * Merges a reading delta into the bounded log, aggregating by `(day, folderId)`
 * so repeated page turns on the same chapter/day never bloat the log.
 */
export function appendReadingDelta(
  entries: readonly ReadingLogEntry[],
  delta: ReadingDelta,
  maxEntries = MAX_READING_LOG_ENTRIES,
  maxBytes = MAX_READING_LOG_BYTES,
): ReadingLogEntry[] {
  const pages = sanitizeCount(delta.pagesRead);
  const chapters = sanitizeCount(delta.chaptersCompleted);
  const duration = sanitizeCount(delta.durationMs);
  if (pages === 0 && chapters === 0 && duration === 0) {
    return [...entries];
  }
  if (!isValidDayKey(delta.day) || !delta.folderId) {
    return [...entries];
  }

  const folderName = sanitizeLabel(delta.folderName, "Chapitre");
  const seriesName = sanitizeLabel(delta.seriesName, folderName);

  const next = entries.map((entry) => ({ ...entry }));
  const existing = next.find(
    (item) => item.day === delta.day && item.folderId === delta.folderId,
  );
  if (existing) {
    existing.pagesRead += pages;
    existing.chaptersCompleted += chapters;
    existing.durationMs += duration;
    existing.folderName = folderName;
    existing.seriesName = seriesName;
  } else {
    next.push({
      day: delta.day,
      folderId: delta.folderId,
      folderName,
      seriesName,
      pagesRead: pages,
      chaptersCompleted: chapters,
      durationMs: duration,
    });
  }

  return pruneReadingLog(next, maxEntries, maxBytes);
}

export function loadReadingLog(): ReadingLogEntry[] {
  try {
    const raw = window.localStorage.getItem(READING_LOG_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const valid: ReadingLogEntry[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const candidate = item as Record<string, unknown>;
      if (!isValidDayKey(candidate.day) || typeof candidate.folderId !== "string") {
        continue;
      }
      const pagesRead = sanitizeCount(candidate.pagesRead);
      const chaptersCompleted = sanitizeCount(candidate.chaptersCompleted);
      const durationMs = sanitizeCount(candidate.durationMs);
      if (pagesRead === 0 && chaptersCompleted === 0 && durationMs === 0) {
        continue;
      }
      const folderName = sanitizeLabel(candidate.folderName, "Chapitre");
      const seriesName = sanitizeLabel(candidate.seriesName, folderName);
      valid.push({
        day: candidate.day,
        folderId: candidate.folderId,
        folderName,
        seriesName,
        pagesRead,
        chaptersCompleted,
        durationMs,
      });
    }
    return pruneReadingLog(valid);
  } catch {
    return [];
  }
}

export function saveReadingLog(entries: readonly ReadingLogEntry[]): ReadingLogEntry[] {
  const bounded = pruneReadingLog(entries);
  try {
    window.localStorage.setItem(READING_LOG_STORAGE_KEY, JSON.stringify(bounded));
  } catch {
    // Ignore storage quota or private mode errors
  }
  return bounded;
}

export function clearReadingLog(): void {
  try {
    window.localStorage.removeItem(READING_LOG_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

function parseDayKeyToUtcMs(day: string): number {
  const [y, m, d] = day.split("-").map(Number);
  return Date.UTC(y, m - 1, d);
}

function computeStreaks(
  activeDays: ReadonlySet<string>,
  todayKey: string,
  yesterdayKey: string,
): { currentStreakDays: number; longestStreakDays: number } {
  if (activeDays.size === 0) {
    return { currentStreakDays: 0, longestStreakDays: 0 };
  }

  const sortedDays = Array.from(activeDays).sort();
  let longest = 1;
  let run = 1;
  for (let i = 1; i < sortedDays.length; i++) {
    const diffDays = Math.round(
      (parseDayKeyToUtcMs(sortedDays[i]) - parseDayKeyToUtcMs(sortedDays[i - 1])) /
        86_400_000,
    );
    if (diffDays === 1) {
      run += 1;
      if (run > longest) longest = run;
    } else if (diffDays > 1) {
      run = 1;
    }
  }

  let current = 0;
  let anchorKey = activeDays.has(todayKey)
    ? todayKey
    : activeDays.has(yesterdayKey)
      ? yesterdayKey
      : null;

  while (anchorKey && activeDays.has(anchorKey)) {
    current += 1;
    const prevUtc = new Date(parseDayKeyToUtcMs(anchorKey) - 86_400_000);
    const y = prevUtc.getUTCFullYear();
    const m = String(prevUtc.getUTCMonth() + 1).padStart(2, "0");
    const d = String(prevUtc.getUTCDate()).padStart(2, "0");
    anchorKey = `${y}-${m}-${d}`;
  }

  return { currentStreakDays: current, longestStreakDays: longest };
}

export function computeReadingStats(
  entries: readonly ReadingLogEntry[],
  referenceDate: Date = new Date(),
): ReadingStatsSummary {
  const todayKey = formatLocalDayKey(referenceDate);
  const yesterdayKey = formatLocalDayKey(shiftLocalDay(referenceDate, -1));
  const weekStartKey = formatLocalDayKey(shiftLocalDay(referenceDate, -6));
  const monthStartKey = formatLocalDayKey(
    shiftLocalDay(referenceDate, -(STATS_WINDOW_DAYS - 1)),
  );

  const today: PeriodStats = { pagesRead: 0, chaptersCompleted: 0, durationMs: 0 };
  const week: PeriodStats = { pagesRead: 0, chaptersCompleted: 0, durationMs: 0 };
  const month: PeriodStats = { pagesRead: 0, chaptersCompleted: 0, durationMs: 0 };
  const total: PeriodStats = { pagesRead: 0, chaptersCompleted: 0, durationMs: 0 };

  const byDay = new Map<string, PeriodStats>();
  const bySeries = new Map<string, SeriesStatRow>();
  const activeDays = new Set<string>();

  for (const entry of entries) {
    total.pagesRead += entry.pagesRead;
    total.chaptersCompleted += entry.chaptersCompleted;
    total.durationMs += entry.durationMs;

    if (entry.pagesRead > 0 || entry.chaptersCompleted > 0) {
      activeDays.add(entry.day);
    }

    if (entry.day === todayKey) {
      today.pagesRead += entry.pagesRead;
      today.chaptersCompleted += entry.chaptersCompleted;
      today.durationMs += entry.durationMs;
    }
    if (entry.day >= weekStartKey && entry.day <= todayKey) {
      week.pagesRead += entry.pagesRead;
      week.chaptersCompleted += entry.chaptersCompleted;
      week.durationMs += entry.durationMs;
    }
    if (entry.day >= monthStartKey && entry.day <= todayKey) {
      month.pagesRead += entry.pagesRead;
      month.chaptersCompleted += entry.chaptersCompleted;
      month.durationMs += entry.durationMs;

      const dayBucket = byDay.get(entry.day) ?? {
        pagesRead: 0,
        chaptersCompleted: 0,
        durationMs: 0,
      };
      dayBucket.pagesRead += entry.pagesRead;
      dayBucket.chaptersCompleted += entry.chaptersCompleted;
      dayBucket.durationMs += entry.durationMs;
      byDay.set(entry.day, dayBucket);
    }

    const seriesKey = entry.seriesName || entry.folderName;
    const seriesRow = bySeries.get(seriesKey) ?? {
      seriesName: seriesKey,
      pagesRead: 0,
      chaptersCompleted: 0,
      durationMs: 0,
    };
    seriesRow.pagesRead += entry.pagesRead;
    seriesRow.chaptersCompleted += entry.chaptersCompleted;
    seriesRow.durationMs += entry.durationMs;
    bySeries.set(seriesKey, seriesRow);
  }

  const daily30Days: DailyStatPoint[] = [];
  for (let offset = -(STATS_WINDOW_DAYS - 1); offset <= 0; offset++) {
    const date = shiftLocalDay(referenceDate, offset);
    const dayKey = formatLocalDayKey(date);
    const bucket = byDay.get(dayKey);
    daily30Days.push({
      day: dayKey,
      label: `${String(date.getDate()).padStart(2, "0")}/${String(
        date.getMonth() + 1,
      ).padStart(2, "0")}`,
      pagesRead: bucket?.pagesRead ?? 0,
      chaptersCompleted: bucket?.chaptersCompleted ?? 0,
      durationMs: bucket?.durationMs ?? 0,
    });
  }

  const topSeries = Array.from(bySeries.values())
    .sort(
      (a, b) =>
        b.pagesRead - a.pagesRead ||
        b.chaptersCompleted - a.chaptersCompleted ||
        a.seriesName.localeCompare(b.seriesName, "fr"),
    )
    .slice(0, 8);

  const { currentStreakDays, longestStreakDays } = computeStreaks(
    activeDays,
    todayKey,
    yesterdayKey,
  );

  return {
    today,
    week,
    month,
    total,
    currentStreakDays,
    longestStreakDays,
    daily30Days,
    topSeries,
    entryCount: entries.length,
    maxEntries: MAX_READING_LOG_ENTRIES,
    approxBytes: estimateReadingLogBytes(entries),
    maxBytes: MAX_READING_LOG_BYTES,
  };
}

export function formatReadingDuration(durationMs: number): string {
  const totalMinutes = Math.floor(Math.max(0, durationMs) / 60_000);
  if (totalMinutes < 1) {
    const seconds = Math.floor(Math.max(0, durationMs) / 1000);
    return seconds > 0 ? `${seconds} s` : "0 min";
  }
  if (totalMinutes < 60) {
    return `${totalMinutes} min`;
  }
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  return mins > 0 ? `${hours} h ${String(mins).padStart(2, "0")}` : `${hours} h`;
}
