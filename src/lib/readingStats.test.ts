import { beforeEach, describe, expect, it } from "vitest";
import {
  READING_LOG_STORAGE_KEY,
  type ReadingLogEntry,
  appendReadingDelta,
  clearReadingLog,
  computeReadingStats,
  estimateReadingLogBytes,
  formatLocalDayKey,
  formatReadingDuration,
  loadReadingLog,
  pruneReadingLog,
  saveReadingLog,
} from "./readingStats";

describe("readingStats", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("merges reading deltas for the same day and folder without duplicating entries", () => {
    let log: ReadingLogEntry[] = [];
    log = appendReadingDelta(log, {
      day: "2026-12-10",
      folderId: "ch-1",
      folderName: "Chapitre 1",
      seriesName: "Naruto",
      pagesRead: 5,
      chaptersCompleted: 0,
      durationMs: 60_000,
    });
    log = appendReadingDelta(log, {
      day: "2026-12-10",
      folderId: "ch-1",
      folderName: "Chapitre 1",
      seriesName: "Naruto",
      pagesRead: 15,
      chaptersCompleted: 1,
      durationMs: 120_000,
    });

    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({
      day: "2026-12-10",
      folderId: "ch-1",
      pagesRead: 20,
      chaptersCompleted: 1,
      durationMs: 180_000,
    });
  });

  it("ignores empty or invalid deltas", () => {
    const base = appendReadingDelta([], {
      day: "invalid",
      folderId: "ch-1",
      folderName: "Ch 1",
      seriesName: "S",
      pagesRead: 10,
      chaptersCompleted: 1,
      durationMs: 1000,
    });
    expect(base).toHaveLength(0);

    const zero = appendReadingDelta([], {
      day: "2026-12-10",
      folderId: "ch-1",
      folderName: "Ch 1",
      seriesName: "S",
      pagesRead: 0,
      chaptersCompleted: 0,
      durationMs: 0,
    });
    expect(zero).toHaveLength(0);
  });

  it("strictly bounds the log by maxEntries and maxBytes, dropping oldest entries first", () => {
    let log: ReadingLogEntry[] = [];
    for (let i = 1; i <= 25; i++) {
      const day = `2026-11-${String(i).padStart(2, "0")}`;
      log = appendReadingDelta(
        log,
        {
          day,
          folderId: `f-${i}`,
          folderName: `Chapitre ${i}`,
          seriesName: "One Piece",
          pagesRead: 10,
          chaptersCompleted: 1,
          durationMs: 30_000,
        },
        10,
        100_000,
      );
    }

    expect(log).toHaveLength(10);
    expect(log[0].day).toBe("2026-11-16");
    expect(log[9].day).toBe("2026-11-25");

    const tightByteCap = 450;
    const pruned = pruneReadingLog(log, 100, tightByteCap);
    expect(estimateReadingLogBytes(pruned)).toBeLessThanOrEqual(tightByteCap);
    expect(pruned.length).toBeGreaterThan(0);
    expect(pruned[pruned.length - 1].day).toBe("2026-11-25");
  });

  it("computes today, week, 30-day totals, daily chart points, streaks and top series", () => {
    const ref = new Date(2026, 11, 13, 12, 0, 0); // 2026-12-13
    const entries: ReadingLogEntry[] = [
      // Outside 30-day window (2026-11-01) — counts in total & longest streak
      {
        day: "2026-11-01",
        folderId: "a1",
        folderName: "Ch 1",
        seriesName: "Berserk",
        pagesRead: 40,
        chaptersCompleted: 2,
        durationMs: 600_000,
      },
      {
        day: "2026-11-02",
        folderId: "a2",
        folderName: "Ch 2",
        seriesName: "Berserk",
        pagesRead: 25,
        chaptersCompleted: 1,
        durationMs: 300_000,
      },
      {
        day: "2026-11-03",
        folderId: "a3",
        folderName: "Ch 3",
        seriesName: "Berserk",
        pagesRead: 20,
        chaptersCompleted: 1,
        durationMs: 300_000,
      },
      {
        day: "2026-11-04",
        folderId: "a4",
        folderName: "Ch 4",
        seriesName: "Berserk",
        pagesRead: 15,
        chaptersCompleted: 1,
        durationMs: 300_000,
      },
      // Within 30 days, outside 7 days
      {
        day: "2026-12-01",
        folderId: "b1",
        folderName: "Ch 1",
        seriesName: "Vagabond",
        pagesRead: 30,
        chaptersCompleted: 1,
        durationMs: 420_000,
      },
      // Active streak: yesterday + today
      {
        day: "2026-12-12",
        folderId: "c1",
        folderName: "Ch 10",
        seriesName: "Kingdom",
        pagesRead: 18,
        chaptersCompleted: 1,
        durationMs: 240_000,
      },
      {
        day: "2026-12-13",
        folderId: "c2",
        folderName: "Ch 11",
        seriesName: "Kingdom",
        pagesRead: 22,
        chaptersCompleted: 1,
        durationMs: 360_000,
      },
    ];

    const stats = computeReadingStats(entries, ref);
    expect(stats.today).toEqual({
      pagesRead: 22,
      chaptersCompleted: 1,
      durationMs: 360_000,
    });
    expect(stats.week).toEqual({
      pagesRead: 40,
      chaptersCompleted: 2,
      durationMs: 600_000,
    });
    expect(stats.month).toEqual({
      pagesRead: 70,
      chaptersCompleted: 3,
      durationMs: 1_020_000,
    });
    expect(stats.total.pagesRead).toBe(170);
    expect(stats.currentStreakDays).toBe(2);
    expect(stats.longestStreakDays).toBe(4);
    expect(stats.daily30Days).toHaveLength(30);
    expect(stats.daily30Days[29].day).toBe("2026-12-13");
    expect(stats.daily30Days[29].pagesRead).toBe(22);
    expect(stats.topSeries[0].seriesName).toBe("Berserk");
    expect(stats.topSeries[0].pagesRead).toBe(100);
    expect(stats.topSeries[1].seriesName).toBe("Kingdom");
  });

  it("persists, reloads, handles corrupt storage, and clears the log", () => {
    const saved = saveReadingLog([
      {
        day: formatLocalDayKey(new Date(2026, 11, 13)),
        folderId: "f1",
        folderName: "Tome 1",
        seriesName: "Akira",
        pagesRead: 50,
        chaptersCompleted: 1,
        durationMs: 900_000,
      },
    ]);
    expect(saved).toHaveLength(1);
    expect(loadReadingLog()).toHaveLength(1);

    window.localStorage.setItem(READING_LOG_STORAGE_KEY, "{not-valid-json");
    expect(loadReadingLog()).toEqual([]);

    window.localStorage.setItem(
      READING_LOG_STORAGE_KEY,
      JSON.stringify([{ bad: true }, null]),
    );
    expect(loadReadingLog()).toEqual([]);

    clearReadingLog();
    expect(window.localStorage.getItem(READING_LOG_STORAGE_KEY)).toBeNull();
  });

  it("formats reading durations cleanly", () => {
    expect(formatReadingDuration(0)).toBe("0 min");
    expect(formatReadingDuration(45_000)).toBe("45 s");
    expect(formatReadingDuration(12 * 60_000)).toBe("12 min");
    expect(formatReadingDuration(65 * 60_000)).toBe("1 h 05");
    expect(formatReadingDuration(120 * 60_000)).toBe("2 h");
  });
});
