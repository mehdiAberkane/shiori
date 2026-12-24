import { useCallback, useEffect, useRef, useState } from "react";
import { updateReadingProgress } from "../services/backend";
import type { ReadingProgress } from "../types/catalog";

const PROGRESS_DEBOUNCE_MS = 600;
const PROGRESS_MAX_WAIT_MS = 3000;

interface PendingProgress {
  folderId: string;
  pageIndex: number;
  totalPages: number;
}

export interface UseReadingProgressSyncOptions {
  onPersistError?: (error: unknown) => void;
}

/**
 * Manages persisted reading progress state, debounced/capped IPC writes,
 * sticky `completed` status preservation, and immediate flushing on pagehide/beforeunload.
 */
export function useReadingProgressSync(
  options?: UseReadingProgressSyncOptions,
) {
  const [progressByFolder, setProgressByFolder] = useState<
    Record<string, ReadingProgress>
  >({});
  const progressByFolderRef = useRef(progressByFolder);
  progressByFolderRef.current = progressByFolder;

  const onPersistErrorRef = useRef(options?.onPersistError);
  onPersistErrorRef.current = options?.onPersistError;

  const pendingProgressRef = useRef<PendingProgress | null>(null);
  const lastViewerProgressRef = useRef<ReadingProgress | null>(null);
  const progressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const progressFirstPendingAtRef = useRef<number | null>(null);

  const flushPendingProgress = useCallback((commitUiState = false) => {
    if (progressTimerRef.current !== null) {
      clearTimeout(progressTimerRef.current);
      progressTimerRef.current = null;
    }
    progressFirstPendingAtRef.current = null;

    const latestUi = lastViewerProgressRef.current;
    if (commitUiState && latestUi) {
      lastViewerProgressRef.current = null;
      setProgressByFolder((prev) => {
        const existing = prev[latestUi.folderId];
        if (
          existing &&
          existing.lastPageIndex === latestUi.lastPageIndex &&
          existing.totalPages === latestUi.totalPages &&
          existing.completed === latestUi.completed
        ) {
          return prev;
        }
        return { ...prev, [latestUi.folderId]: latestUi };
      });
    }

    const pending = pendingProgressRef.current;
    if (!pending) {
      return;
    }
    pendingProgressRef.current = null;
    void updateReadingProgress(
      pending.folderId,
      pending.pageIndex,
      pending.totalPages,
    ).catch((err: unknown) => {
      onPersistErrorRef.current?.(err);
    });
  }, []);

  const scheduleProgressUpdate = useCallback(
    (folderId: string, pageIndex: number, totalPages: number) => {
      const clampedPage =
        totalPages > 0 ? Math.min(pageIndex, totalPages - 1) : 0;
      const existing = progressByFolderRef.current[folderId];
      const wasCompleted =
        existing?.completed === true ||
        (lastViewerProgressRef.current?.folderId === folderId &&
          lastViewerProgressRef.current.completed);
      const completed =
        wasCompleted || (totalPages > 0 && clampedPage + 1 >= totalPages);

      lastViewerProgressRef.current = {
        folderId,
        lastPageIndex: clampedPage,
        totalPages,
        completed,
        updatedAtMs: Date.now(),
      };
      pendingProgressRef.current = {
        folderId,
        pageIndex: clampedPage,
        totalPages,
      };

      const now = Date.now();
      if (progressFirstPendingAtRef.current === null) {
        progressFirstPendingAtRef.current = now;
      }
      if (now - progressFirstPendingAtRef.current >= PROGRESS_MAX_WAIT_MS) {
        flushPendingProgress(false);
        return;
      }
      if (progressTimerRef.current !== null) {
        clearTimeout(progressTimerRef.current);
      }
      const remaining = Math.max(
        0,
        PROGRESS_MAX_WAIT_MS - (now - progressFirstPendingAtRef.current),
      );
      progressTimerRef.current = setTimeout(
        () => flushPendingProgress(false),
        Math.min(PROGRESS_DEBOUNCE_MS, remaining),
      );
    },
    [flushPendingProgress],
  );

  useEffect(() => {
    const flushNow = () => flushPendingProgress(false);
    window.addEventListener("pagehide", flushNow);
    window.addEventListener("beforeunload", flushNow);
    return () => {
      window.removeEventListener("pagehide", flushNow);
      window.removeEventListener("beforeunload", flushNow);
      flushPendingProgress(false);
    };
  }, [flushPendingProgress]);

  return {
    progressByFolder,
    progressByFolderRef,
    setProgressByFolder,
    lastViewerProgressRef,
    scheduleProgressUpdate,
    flushPendingProgress,
  };
}
