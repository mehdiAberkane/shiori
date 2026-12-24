import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as backend from "../services/backend";
import { useReadingProgressSync } from "./useReadingProgressSync";

describe("useReadingProgressSync (SHI-119)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("debounces updates, caps maximum wait at 3s, preserves sticky completed status, and flushes on pagehide", async () => {
    const updateSpy = vi
      .spyOn(backend, "updateReadingProgress")
      .mockResolvedValue({
        folderId: "fld_1",
        lastPageIndex: 1,
        totalPages: 10,
        completed: false,
        updatedAtMs: Date.now(),
      });

    const { result } = renderHook(() => useReadingProgressSync());

    // Pre-seed fld_1 as already completed
    act(() => {
      result.current.setProgressByFolder({
        fld_1: {
          folderId: "fld_1",
          lastPageIndex: 9,
          totalPages: 10,
          completed: true,
          updatedAtMs: 1000,
        },
      });
    });

    // Reopen at page 0 -> completed must stay sticky true
    act(() => {
      result.current.scheduleProgressUpdate("fld_1", 0, 10);
    });
    expect(result.current.lastViewerProgressRef.current?.completed).toBe(true);
    expect(updateSpy).not.toHaveBeenCalled();

    // Flush immediately on pagehide
    act(() => {
      window.dispatchEvent(new Event("pagehide"));
    });
    expect(updateSpy).toHaveBeenCalledTimes(1);
    expect(updateSpy).toHaveBeenCalledWith("fld_1", 0, 10);

    // Rapid page turns every 450ms (< 600ms debounce) must flush at 3000ms cap
    for (let i = 1; i <= 8; i += 1) {
      act(() => {
        vi.advanceTimersByTime(450);
        result.current.scheduleProgressUpdate("fld_1", i, 10);
      });
    }
    expect(updateSpy.mock.calls.length).toBeGreaterThanOrEqual(2);

    // Committing UI state on flush updates progressByFolder
    act(() => {
      result.current.flushPendingProgress(true);
    });
    expect(result.current.progressByFolder.fld_1?.lastPageIndex).toBe(8);
    expect(result.current.progressByFolder.fld_1?.completed).toBe(true);
  });

  it("reports persistence errors via onPersistError callback", async () => {
    vi.spyOn(backend, "updateReadingProgress").mockRejectedValue(
      new Error("disk full"),
    );
    const onPersistError = vi.fn();

    const { result } = renderHook(() =>
      useReadingProgressSync({ onPersistError }),
    );

    act(() => {
      result.current.scheduleProgressUpdate("fld_2", 2, 5);
      result.current.flushPendingProgress(true);
    });

    await vi.runAllTimersAsync();
    expect(onPersistError).toHaveBeenCalledTimes(1);
  });
});
