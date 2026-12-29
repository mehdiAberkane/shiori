//! CPU concurrency budgeting and Windows background thread priority guards (SHI-80).
//!
//! When Shiori opens a large chapter or warms thumbnails, saturating 100% of logical
//! CPU cores at `THREAD_PRIORITY_NORMAL` starves real-time audio playback threads in
//! concurrent desktop apps (e.g. Kanade using `rodio`/`symphonia`/`cpal` WASAPI).
//!
//! This module enforces two complementary safeguards:
//! 1. **Concurrency headroom**: caps parallel image-decoding workers and background
//!    Rayon worker threads to at most half the logical cores (and hard ceilings),
//!    always leaving dedicated CPU headroom for the OS and real-time audio.
//! 2. **Windows thread priority lowering**: runs background Rayon workers, thumbnail
//!    decodes, view downscales, and cover warmup at `THREAD_PRIORITY_BELOW_NORMAL`
//!    (or `THREAD_PRIORITY_LOWEST`), with an RAII guard that restores the original
//!    priority before a Tokio blocking thread returns to its pool.

use std::sync::Once;

/// Maximum concurrent heavy image decodes (`/thumb` & `/view`) by default (SHI-136).
pub const MAX_DEFAULT_DECODE_CONCURRENCY: usize = 8;

/// Maximum background Rayon worker threads used for parallel folder inspection / scanning.
pub const MAX_DEFAULT_RAYON_THREADS: usize = 6;

static RAYON_POOL_INIT: Once = Once::new();

/// Background worker priority levels mapped to Windows thread priorities.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WorkerPriority {
    /// `THREAD_PRIORITY_BELOW_NORMAL` (-1): yields to normal-priority UI and audio threads.
    BelowNormal,
    /// `THREAD_PRIORITY_LOWEST` (-2): strictly opportunistic background warmup.
    Lowest,
}

#[cfg(windows)]
mod win_priority {
    use super::WorkerPriority;

    pub const THREAD_PRIORITY_BELOW_NORMAL: i32 = -1;
    pub const THREAD_PRIORITY_LOWEST: i32 = -2;
    pub const THREAD_PRIORITY_ERROR_RETURN: i32 = i32::MAX;

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetCurrentThread() -> *mut core::ffi::c_void;
        fn GetThreadPriority(h_thread: *mut core::ffi::c_void) -> i32;
        fn SetThreadPriority(h_thread: *mut core::ffi::c_void, n_priority: i32) -> i32;
    }

    pub const fn to_win32_priority(priority: WorkerPriority) -> i32 {
        match priority {
            WorkerPriority::BelowNormal => THREAD_PRIORITY_BELOW_NORMAL,
            WorkerPriority::Lowest => THREAD_PRIORITY_LOWEST,
        }
    }

    pub fn current_priority() -> Option<i32> {
        // SAFETY: `GetCurrentThread` returns a pseudo-handle valid for the calling thread,
        // and `GetThreadPriority` is safe to invoke on it.
        let prio = unsafe { GetThreadPriority(GetCurrentThread()) };
        if prio == THREAD_PRIORITY_ERROR_RETURN {
            None
        } else {
            Some(prio)
        }
    }

    pub fn set_current_priority(raw_priority: i32) -> bool {
        // SAFETY: `GetCurrentThread` returns a pseudo-handle for the calling thread and
        // `SetThreadPriority` updates only the calling thread's scheduling priority.
        unsafe { SetThreadPriority(GetCurrentThread(), raw_priority) != 0 }
    }
}

/// Computes the default maximum concurrent image decode workers (`/thumb` & `/view`)
/// for a host with `logical_cpus` logical processors.
///
/// Always reserves at least half of the logical cores for the OS, WebView2, and real-time
/// audio threads, clamped to `1..=MAX_DEFAULT_DECODE_CONCURRENCY`.
#[must_use]
pub fn compute_decode_concurrency(logical_cpus: usize) -> usize {
    (logical_cpus / 2).clamp(1, MAX_DEFAULT_DECODE_CONCURRENCY)
}

/// Computes the default Rayon background worker thread count for a host with
/// `logical_cpus` logical processors.
///
/// Always reserves at least half of the logical cores, clamped to
/// `1..=MAX_DEFAULT_RAYON_THREADS`.
#[must_use]
pub fn compute_rayon_thread_count(logical_cpus: usize) -> usize {
    (logical_cpus / 2).clamp(1, MAX_DEFAULT_RAYON_THREADS)
}

/// Returns the default decode concurrency for the current machine.
#[must_use]
pub fn default_decode_concurrency() -> usize {
    let cpus = std::thread::available_parallelism().map_or(2, std::num::NonZeroUsize::get);
    compute_decode_concurrency(cpus)
}

/// Returns the default Rayon background thread count for the current machine.
#[must_use]
pub fn default_rayon_thread_count() -> usize {
    let cpus = std::thread::available_parallelism().map_or(2, std::num::NonZeroUsize::get);
    compute_rayon_thread_count(cpus)
}

/// Permanently lowers the calling thread's scheduling priority (Windows only; no-op elsewhere).
/// Returns `true` if the priority was applied or on non-Windows platforms.
pub fn lower_current_thread_priority(priority: WorkerPriority) -> bool {
    #[cfg(windows)]
    {
        win_priority::set_current_priority(win_priority::to_win32_priority(priority))
    }
    #[cfg(not(windows))]
    {
        let _ = priority;
        true
    }
}

/// RAII guard that temporarily lowers the calling thread's Windows scheduling priority
/// and restores its previous priority on drop.
///
/// Intended for shared pool threads (such as Tokio `spawn_blocking` threads) so image
/// decoding runs at below-normal priority without permanently downgrading the thread
/// for subsequent fast IPC commands.
pub struct BackgroundThreadPriorityGuard {
    #[cfg(windows)]
    previous_priority: Option<i32>,
}

impl BackgroundThreadPriorityGuard {
    /// Lowers the current thread priority to `priority` until the returned guard is dropped.
    #[must_use]
    pub fn enter(priority: WorkerPriority) -> Self {
        #[cfg(windows)]
        {
            let target = win_priority::to_win32_priority(priority);
            let prev = win_priority::current_priority();
            // Only lower priority; never raise a thread that is already at an even lower priority.
            let should_apply = prev.is_none_or(|p| p > target);
            if should_apply && win_priority::set_current_priority(target) {
                Self {
                    previous_priority: prev,
                }
            } else {
                Self {
                    previous_priority: None,
                }
            }
        }
        #[cfg(not(windows))]
        {
            let _ = priority;
            Self {}
        }
    }
}

impl Drop for BackgroundThreadPriorityGuard {
    fn drop(&mut self) {
        #[cfg(windows)]
        if let Some(prev) = self.previous_priority {
            let _ = win_priority::set_current_priority(prev);
        }
    }
}

/// Initializes the global Rayon thread pool once with bounded worker concurrency and
/// `THREAD_PRIORITY_BELOW_NORMAL` on every worker thread.
///
/// Safe to call multiple times; if another caller already initialized the global pool
/// (e.g. inside test harnesses), the call is a harmless no-op.
pub fn init_background_rayon_pool() {
    RAYON_POOL_INIT.call_once(|| {
        let threads = default_rayon_thread_count();
        let _ = rayon::ThreadPoolBuilder::new()
            .num_threads(threads)
            .thread_name(|idx| format!("shiori-worker-{idx}"))
            .start_handler(|_| {
                let _ = lower_current_thread_priority(WorkerPriority::BelowNormal);
            })
            .build_global();
    });
}

/// Dedicated normal-priority Rayon pool for directory scanning so filesystem traversal
/// is never queued behind lower-priority image/thumbnail decoding tasks (SHI-93).
pub fn scan_rayon_pool() -> &'static rayon::ThreadPool {
    static SCAN_POOL: std::sync::OnceLock<rayon::ThreadPool> = std::sync::OnceLock::new();
    SCAN_POOL.get_or_init(|| {
        let cpus = std::thread::available_parallelism().map_or(2, std::num::NonZeroUsize::get);
        let threads = cpus.clamp(2, 4);
        rayon::ThreadPoolBuilder::new()
            .num_threads(threads)
            .thread_name(|idx| format!("shiori-scan-{idx}"))
            .build()
            .expect("failed to build dedicated scan rayon thread pool")
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compute_decode_concurrency_always_leaves_cpu_headroom() {
        assert_eq!(compute_decode_concurrency(1), 1);
        assert_eq!(compute_decode_concurrency(2), 1);
        assert_eq!(compute_decode_concurrency(4), 2);
        assert_eq!(compute_decode_concurrency(6), 3);
        assert_eq!(compute_decode_concurrency(8), 4);
        assert_eq!(compute_decode_concurrency(12), 6);
        assert_eq!(compute_decode_concurrency(16), 8);
        assert_eq!(compute_decode_concurrency(32), 8);

        for cpus in 2..=64 {
            let workers = compute_decode_concurrency(cpus);
            assert!(workers >= 1);
            assert!(workers <= cpus / 2);
            assert!(workers <= MAX_DEFAULT_DECODE_CONCURRENCY);
        }
    }

    #[test]
    fn compute_rayon_thread_count_always_leaves_cpu_headroom() {
        assert_eq!(compute_rayon_thread_count(1), 1);
        assert_eq!(compute_rayon_thread_count(2), 1);
        assert_eq!(compute_rayon_thread_count(4), 2);
        assert_eq!(compute_rayon_thread_count(8), 4);
        assert_eq!(compute_rayon_thread_count(12), 6);
        assert_eq!(compute_rayon_thread_count(16), 6);
        assert_eq!(compute_rayon_thread_count(32), 6);

        for cpus in 2..=64 {
            let threads = compute_rayon_thread_count(cpus);
            assert!(threads >= 1);
            assert!(threads <= cpus / 2);
            assert!(threads <= MAX_DEFAULT_RAYON_THREADS);
        }
    }

    #[cfg(windows)]
    #[test]
    fn priority_guard_lowers_and_restores_windows_thread_priority() {
        let handle = std::thread::spawn(|| {
            let initial = win_priority::current_priority().expect("initial priority");
            assert_eq!(initial, 0, "fresh thread should start at NORMAL (0)");

            {
                let _guard = BackgroundThreadPriorityGuard::enter(WorkerPriority::BelowNormal);
                assert_eq!(
                    win_priority::current_priority(),
                    Some(win_priority::THREAD_PRIORITY_BELOW_NORMAL)
                );

                // Nested Lowest lowers further and restores back to BelowNormal
                {
                    let _inner = BackgroundThreadPriorityGuard::enter(WorkerPriority::Lowest);
                    assert_eq!(
                        win_priority::current_priority(),
                        Some(win_priority::THREAD_PRIORITY_LOWEST)
                    );
                }
                assert_eq!(
                    win_priority::current_priority(),
                    Some(win_priority::THREAD_PRIORITY_BELOW_NORMAL)
                );
            }

            assert_eq!(
                win_priority::current_priority(),
                Some(initial),
                "priority must be restored when guard drops"
            );
        });
        handle.join().expect("priority guard thread");
    }

    #[cfg(windows)]
    #[test]
    fn lower_current_thread_priority_applies_below_normal_and_lowest() {
        let handle = std::thread::spawn(|| {
            assert!(lower_current_thread_priority(WorkerPriority::BelowNormal));
            assert_eq!(
                win_priority::current_priority(),
                Some(win_priority::THREAD_PRIORITY_BELOW_NORMAL)
            );
            assert!(lower_current_thread_priority(WorkerPriority::Lowest));
            assert_eq!(
                win_priority::current_priority(),
                Some(win_priority::THREAD_PRIORITY_LOWEST)
            );
        });
        handle.join().expect("lower priority thread");
    }
}
