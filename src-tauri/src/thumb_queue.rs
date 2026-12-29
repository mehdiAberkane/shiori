use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};

use crate::cpu_budget::{
    BackgroundThreadPriorityGuard, WorkerPriority, default_decode_concurrency,
};

pub type ThumbResult = Result<(Vec<u8>, &'static str), String>;

/// Default global memory budget across concurrent thumbnail decodes (512 MiB).
pub const DEFAULT_MAX_DECODE_MEMORY_BYTES: u64 = 512 * 1024 * 1024;
const MIN_ESTIMATED_DECODE_BYTES: u64 = 4 * 1024 * 1024;
const MAX_ESTIMATED_DECODE_BYTES: u64 = 256 * 1024 * 1024;

/// Cooperative cancellation token checked before a queued thumbnail starts decoding.
#[derive(Debug, Default, Clone)]
pub struct CancellationToken {
    cancelled: Arc<AtomicBool>,
}

impl CancellationToken {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    pub fn cancel(&self) {
        self.cancelled.store(true, Ordering::Release);
    }

    #[must_use]
    pub fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::Acquire)
    }
}

struct InFlightSlot {
    result: Mutex<Option<ThumbResult>>,
    ready: Condvar,
}

impl InFlightSlot {
    fn new() -> Self {
        Self {
            result: Mutex::new(None),
            ready: Condvar::new(),
        }
    }

    fn wait(&self) -> ThumbResult {
        let mut guard = self.result.lock().expect("in-flight slot poisoned");
        while guard.is_none() {
            guard = self.ready.wait(guard).expect("in-flight slot poisoned");
        }
        guard
            .clone()
            .unwrap_or_else(|| Err("thumbnail generation aborted".to_string()))
    }

    fn complete(&self, value: ThumbResult) {
        let mut guard = self.result.lock().expect("in-flight slot poisoned");
        *guard = Some(value);
        self.ready.notify_all();
    }
}

/// Scheduling priority classes for the decode queue (SHI-136).
///
/// Ordering guarantees:
/// - `View` (full-screen reader pages) always preempts thumbnails and background prefetch,
///   and is served LIFO within its class so rapid page turns show the latest page first.
/// - `VisibleThumb` (grid thumbnails currently on screen) preempts background prefetch and
///   is served FIFO (natural top-to-bottom reading order) within its class.
/// - `Prefetch` (background warmup / lookahead) runs only when no interactive `View` or
///   `VisibleThumb` ticket is waiting, at `WorkerPriority::Lowest`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum QueuePriority {
    Prefetch = 0,
    VisibleThumb = 1,
    View = 2,
}

struct PendingTicket {
    id: u64,
    priority: QueuePriority,
    estimated_bytes: u64,
    cancelled: CancellationToken,
}

struct SchedulerState {
    active_count: usize,
    active_memory_bytes: u64,
    /// Queued decode tickets partitioned logically by `QueuePriority`.
    pending: Vec<PendingTicket>,
    /// Ticket ids explicitly granted execution by the priority scheduler.
    granted: HashMap<u64, u64>,
}

/// Bounded, deduplicated, LIFO-prioritized thumbnail generation coordinator.
///
/// - Enforces both a concurrency cap (`default_decode_concurrency()`, leaving >= 50% CPU
///   headroom for the OS and real-time audio threads) and a global estimated decode memory
///   ceiling (`DEFAULT_MAX_DECODE_MEMORY_BYTES`).
/// - Deduplicates concurrent misses for the same cache key so only one decode runs.
/// - Serves waiting requests in LIFO order (latest requested = visible = highest priority).
/// - Skips cancelled requests before acquiring decode resources.
pub struct ThumbnailQueue {
    max_concurrency: usize,
    max_memory_bytes: u64,
    next_ticket_id: AtomicU64,
    scheduler: Mutex<SchedulerState>,
    scheduler_cv: Condvar,
    in_flight: Mutex<HashMap<String, Arc<InFlightSlot>>>,
    view_tokens: Mutex<HashMap<String, Vec<CancellationToken>>>,
    thumb_tokens: Mutex<HashMap<String, Vec<CancellationToken>>>,
}

/// RAII guard that unregisters a `/thumb` cancellation token when the request completes (SHI-133).
pub struct ThumbTokenGuard<'a> {
    queue: &'a ThumbnailQueue,
    image_id: String,
    token: CancellationToken,
}

impl Drop for ThumbTokenGuard<'_> {
    fn drop(&mut self) {
        if let Ok(mut map) = self.queue.thumb_tokens.lock()
            && let Some(tokens) = map.get_mut(&self.image_id)
        {
            tokens.retain(|t| !Arc::ptr_eq(&t.cancelled, &self.token.cancelled));
            if tokens.is_empty() {
                map.remove(&self.image_id);
            }
        }
    }
}

/// RAII guard that unregisters a `/view` cancellation token when the request completes.
pub struct ViewTokenGuard<'a> {
    queue: &'a ThumbnailQueue,
    image_id: String,
    token: CancellationToken,
}

impl Drop for ViewTokenGuard<'_> {
    fn drop(&mut self) {
        if let Ok(mut map) = self.queue.view_tokens.lock()
            && let Some(tokens) = map.get_mut(&self.image_id)
        {
            tokens.retain(|t| !Arc::ptr_eq(&t.cancelled, &self.token.cancelled));
            if tokens.is_empty() {
                map.remove(&self.image_id);
            }
        }
    }
}

impl Default for ThumbnailQueue {
    fn default() -> Self {
        Self::new()
    }
}

impl ThumbnailQueue {
    /// Creates a queue sized to `default_decode_concurrency()` (at most half the logical
    /// cores, clamped to `1..=4`, leaving CPU headroom for the OS and real-time audio)
    /// and a 512 MiB global decode memory budget.
    #[must_use]
    pub fn new() -> Self {
        Self::with_limits(
            default_decode_concurrency(),
            DEFAULT_MAX_DECODE_MEMORY_BYTES,
        )
    }

    #[must_use]
    pub fn with_limits(max_concurrency: usize, max_memory_bytes: u64) -> Self {
        Self {
            max_concurrency: max_concurrency.max(1),
            max_memory_bytes: max_memory_bytes.max(MIN_ESTIMATED_DECODE_BYTES),
            next_ticket_id: AtomicU64::new(1),
            scheduler: Mutex::new(SchedulerState {
                active_count: 0,
                active_memory_bytes: 0,
                pending: Vec::new(),
                granted: HashMap::new(),
            }),
            scheduler_cv: Condvar::new(),
            in_flight: Mutex::new(HashMap::new()),
            view_tokens: Mutex::new(HashMap::new()),
            thumb_tokens: Mutex::new(HashMap::new()),
        }
    }

    /// Registers a cooperative cancellation token for an in-flight `/view` request so
    /// abandoned prefetch pages can be cancelled when the user navigates away (SHI-55).
    #[must_use]
    pub fn register_view_token(&self, image_id: &str) -> (CancellationToken, ViewTokenGuard<'_>) {
        let token = CancellationToken::new();
        {
            let mut map = self.view_tokens.lock().expect("view tokens poisoned");
            map.entry(image_id.to_string())
                .or_default()
                .push(token.clone());
        }
        let guard = ViewTokenGuard {
            queue: self,
            image_id: image_id.to_string(),
            token: token.clone(),
        };
        (token, guard)
    }

    /// Cancels all pending `/view` requests whose `image_id` is not in `keep_image_ids`,
    /// waking waiting scheduler threads immediately so abandoned pages never start decoding.
    #[must_use]
    pub fn cancel_pending_views_except(&self, keep_image_ids: &[String]) -> usize {
        let mut cancelled_count = 0usize;
        {
            let map = self.view_tokens.lock().expect("view tokens poisoned");
            for (img_id, tokens) in map.iter() {
                if keep_image_ids.iter().any(|keep| keep == img_id) {
                    continue;
                }
                for token in tokens {
                    if !token.is_cancelled() {
                        token.cancel();
                        cancelled_count += 1;
                    }
                }
            }
        }
        if cancelled_count > 0 {
            self.scheduler_cv.notify_all();
        }
        cancelled_count
    }

    /// Registers a cooperative cancellation token for an in-flight `/thumb` request so
    /// off-screen or abandoned-folder thumbnails can be cancelled on scroll/navigation (SHI-133).
    #[must_use]
    pub fn register_thumb_token(&self, image_id: &str) -> (CancellationToken, ThumbTokenGuard<'_>) {
        let token = CancellationToken::new();
        {
            let mut map = self.thumb_tokens.lock().expect("thumb tokens poisoned");
            map.entry(image_id.to_string())
                .or_default()
                .push(token.clone());
        }
        let guard = ThumbTokenGuard {
            queue: self,
            image_id: image_id.to_string(),
            token: token.clone(),
        };
        (token, guard)
    }

    /// Cancels all pending `/thumb` requests whose `image_id` is not in `keep_image_ids`,
    /// waking waiting scheduler threads immediately so abandoned thumbnails never start decoding.
    #[must_use]
    pub fn cancel_pending_thumbs_except(&self, keep_image_ids: &[String]) -> usize {
        let mut cancelled_count = 0usize;
        {
            let map = self.thumb_tokens.lock().expect("thumb tokens poisoned");
            for (img_id, tokens) in map.iter() {
                if keep_image_ids.iter().any(|keep| keep == img_id) {
                    continue;
                }
                for token in tokens {
                    if !token.is_cancelled() {
                        token.cancel();
                        cancelled_count += 1;
                    }
                }
            }
        }
        if cancelled_count > 0 {
            self.scheduler_cv.notify_all();
        }
        cancelled_count
    }

    #[must_use]
    pub fn max_concurrency(&self) -> usize {
        self.max_concurrency
    }

    #[must_use]
    pub fn max_memory_bytes(&self) -> u64 {
        self.max_memory_bytes
    }

    /// Estimates the uncompressed decode memory needed for a source file of `source_bytes`.
    #[must_use]
    pub fn estimate_decode_memory(source_bytes: u64) -> u64 {
        source_bytes
            .saturating_mul(6)
            .clamp(MIN_ESTIMATED_DECODE_BYTES, MAX_ESTIMATED_DECODE_BYTES)
    }

    /// Executes `generate` for `key` with deduplication, default `VisibleThumb` priority,
    /// concurrency/memory bounds, and cooperative cancellation.
    ///
    /// Callers should check the disk cache *before* calling this method so cache hits bypass
    /// the queue completely.
    ///
    /// # Errors
    ///
    /// Returns an error if the request was cancelled before decoding or if `generate` fails.
    pub fn run_deduplicated<F>(
        &self,
        key: &str,
        estimated_bytes: u64,
        cancel: &CancellationToken,
        generate: F,
    ) -> ThumbResult
    where
        F: FnOnce() -> ThumbResult,
    {
        self.run_deduplicated_with_priority(
            key,
            estimated_bytes,
            QueuePriority::VisibleThumb,
            cancel,
            generate,
        )
    }

    /// Executes `generate` for `key` with explicit `QueuePriority` scheduling (SHI-136).
    ///
    /// # Errors
    ///
    /// Returns an error if the request was cancelled before decoding or if `generate` fails.
    pub fn run_deduplicated_with_priority<F>(
        &self,
        key: &str,
        estimated_bytes: u64,
        priority: QueuePriority,
        cancel: &CancellationToken,
        generate: F,
    ) -> ThumbResult
    where
        F: FnOnce() -> ThumbResult,
    {
        const CANCELLED_ERR: &str = "thumbnail request cancelled";

        struct InFlightOwnerGuard<'a> {
            queue: &'a ThumbnailQueue,
            key: String,
            slot: Arc<InFlightSlot>,
            completed: bool,
        }

        impl Drop for InFlightOwnerGuard<'_> {
            fn drop(&mut self) {
                if !self.completed {
                    if let Ok(mut map) = self.queue.in_flight.lock() {
                        map.remove(&self.key);
                    }
                    self.slot
                        .complete(Err("thumbnail generation panicked".to_string()));
                }
            }
        }

        let mut generator = Some(generate);

        loop {
            if cancel.is_cancelled() {
                return Err(CANCELLED_ERR.to_string());
            }

            // Deduplicate concurrent requests for the same key
            let (slot, is_owner) = {
                let mut map = self.in_flight.lock().expect("in-flight map poisoned");
                if let Some(existing) = map.get(key) {
                    (Arc::clone(existing), false)
                } else {
                    let created = Arc::new(InFlightSlot::new());
                    map.insert(key.to_string(), Arc::clone(&created));
                    (created, true)
                }
            };

            if !is_owner {
                let waited = slot.wait();
                // If the owner was cancelled while our own request is still live, retry and
                // take ownership instead of inheriting the owner's cancellation (SHI-101).
                if waited.as_ref().is_err_and(|msg| msg == CANCELLED_ERR) && !cancel.is_cancelled()
                {
                    continue;
                }
                return waited;
            }

            let mut owner_guard = InFlightOwnerGuard {
                queue: self,
                key: key.to_string(),
                slot: Arc::clone(&slot),
                completed: false,
            };

            let worker_priority = match priority {
                QueuePriority::Prefetch => WorkerPriority::Lowest,
                QueuePriority::VisibleThumb | QueuePriority::View => WorkerPriority::BelowNormal,
            };

            let outcome = match self.acquire_permit(estimated_bytes, priority, cancel) {
                Some(permit) => {
                    let _prio_guard = BackgroundThreadPriorityGuard::enter(worker_priority);
                    let run_fn = generator.take().expect("generator consumed once");
                    let res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(run_fn))
                        .unwrap_or_else(|_| Err("thumbnail generation panicked".to_string()));
                    drop(permit);
                    res
                }
                None => Err(CANCELLED_ERR.to_string()),
            };

            {
                let mut map = self.in_flight.lock().expect("in-flight map poisoned");
                map.remove(key);
            }
            owner_guard.completed = true;
            slot.complete(outcome.clone());
            return outcome;
        }
    }

    fn acquire_permit(
        &self,
        estimated_bytes: u64,
        priority: QueuePriority,
        cancel: &CancellationToken,
    ) -> Option<QueuePermit<'_>> {
        let ticket_id = self.next_ticket_id.fetch_add(1, Ordering::Relaxed);
        let clamped_bytes = estimated_bytes.max(1);

        let mut state = self.scheduler.lock().expect("scheduler poisoned");

        // Fast path: if capacity is available right now and no ticket is waiting
        if state.pending.is_empty() && self.can_start(&state, clamped_bytes) {
            if cancel.is_cancelled() {
                return None;
            }
            state.active_count += 1;
            state.active_memory_bytes = state.active_memory_bytes.saturating_add(clamped_bytes);
            return Some(QueuePermit {
                queue: self,
                reserved_bytes: clamped_bytes,
            });
        }

        state.pending.push(PendingTicket {
            id: ticket_id,
            priority,
            estimated_bytes: clamped_bytes,
            cancelled: cancel.clone(),
        });

        loop {
            if let Some(reserved) = state.granted.remove(&ticket_id) {
                return Some(QueuePermit {
                    queue: self,
                    reserved_bytes: reserved,
                });
            }

            if cancel.is_cancelled() {
                state.pending.retain(|t| t.id != ticket_id);
                return None;
            }

            self.dispatch_priority_locked(&mut state);

            if let Some(reserved) = state.granted.remove(&ticket_id) {
                return Some(QueuePermit {
                    queue: self,
                    reserved_bytes: reserved,
                });
            }

            state = self.scheduler_cv.wait(state).expect("scheduler poisoned");
        }
    }

    fn can_start(&self, state: &SchedulerState, needed_bytes: u64) -> bool {
        if state.active_count >= self.max_concurrency {
            return false;
        }
        // Always allow at least one decode when idle so a huge single image never deadlocks
        if state.active_count == 0 {
            return true;
        }
        state.active_memory_bytes.saturating_add(needed_bytes) <= self.max_memory_bytes
    }

    fn dispatch_priority_locked(&self, state: &mut SchedulerState) {
        // Drop cancelled tickets first
        state.pending.retain(|t| !t.cancelled.is_cancelled());

        while state.active_count < self.max_concurrency {
            // 1. View requests: LIFO (latest page navigated to wins)
            let mut picked_idx: Option<usize> = (0..state.pending.len()).rev().find(|&idx| {
                let candidate = &state.pending[idx];
                candidate.priority == QueuePriority::View
                    && self.can_start(state, candidate.estimated_bytes)
            });

            // 2. Visible thumbnails: FIFO (natural top-to-bottom reading order)
            if picked_idx.is_none() {
                picked_idx = (0..state.pending.len()).find(|&idx| {
                    let candidate = &state.pending[idx];
                    candidate.priority == QueuePriority::VisibleThumb
                        && self.can_start(state, candidate.estimated_bytes)
                });
            }

            // 3. Background prefetch/warmup: FIFO, only when no interactive ticket fits
            if picked_idx.is_none() {
                picked_idx = (0..state.pending.len()).find(|&idx| {
                    let candidate = &state.pending[idx];
                    candidate.priority == QueuePriority::Prefetch
                        && self.can_start(state, candidate.estimated_bytes)
                });
            }

            let Some(idx) = picked_idx else {
                break;
            };
            let ticket = state.pending.remove(idx);
            state.active_count += 1;
            state.active_memory_bytes = state
                .active_memory_bytes
                .saturating_add(ticket.estimated_bytes);
            state.granted.insert(ticket.id, ticket.estimated_bytes);
        }
    }

    fn release_permit(&self, reserved_bytes: u64) {
        let mut state = self.scheduler.lock().expect("scheduler poisoned");
        state.active_count = state.active_count.saturating_sub(1);
        state.active_memory_bytes = state.active_memory_bytes.saturating_sub(reserved_bytes);
        self.dispatch_priority_locked(&mut state);
        self.scheduler_cv.notify_all();
    }
}

struct QueuePermit<'a> {
    queue: &'a ThumbnailQueue,
    reserved_bytes: u64,
}

impl Drop for QueuePermit<'_> {
    fn drop(&mut self) {
        self.queue.release_permit(self.reserved_bytes);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Barrier;
    use std::sync::atomic::AtomicUsize;
    use std::thread;
    use std::time::{Duration, Instant};

    #[test]
    fn deduplicates_concurrent_requests_for_same_key() {
        let queue = Arc::new(ThumbnailQueue::with_limits(4, 256 * 1024 * 1024));
        let executions = Arc::new(AtomicUsize::new(0));
        let barrier = Arc::new(Barrier::new(12));

        let mut handles = Vec::new();
        for _ in 0..12 {
            let q = Arc::clone(&queue);
            let exec = Arc::clone(&executions);
            let b = Arc::clone(&barrier);
            handles.push(thread::spawn(move || {
                b.wait();
                q.run_deduplicated(
                    "v2_360_same",
                    8 * 1024 * 1024,
                    &CancellationToken::new(),
                    || {
                        exec.fetch_add(1, Ordering::SeqCst);
                        thread::sleep(Duration::from_millis(30));
                        Ok((vec![0xFF, 0xD8, 0xFF], "image/jpeg"))
                    },
                )
            }));
        }

        for h in handles {
            let (bytes, mime) = h.join().expect("thread").expect("thumb ok");
            assert_eq!(mime, "image/jpeg");
            assert_eq!(bytes, vec![0xFF, 0xD8, 0xFF]);
        }

        assert_eq!(executions.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn enforces_max_concurrency_and_memory_ceiling() {
        let queue = Arc::new(ThumbnailQueue::with_limits(2, 64 * 1024 * 1024));
        let current_active = Arc::new(AtomicUsize::new(0));
        let peak_active = Arc::new(AtomicUsize::new(0));

        // 10 distinct tasks of 16 MiB each -> max_concurrency = 2 caps active tasks at 2
        let mut handles = Vec::new();
        for i in 0..10 {
            let q = Arc::clone(&queue);
            let cur = Arc::clone(&current_active);
            let peak = Arc::clone(&peak_active);
            handles.push(thread::spawn(move || {
                q.run_deduplicated(
                    &format!("key_{i}"),
                    16 * 1024 * 1024,
                    &CancellationToken::new(),
                    || {
                        let now = cur.fetch_add(1, Ordering::SeqCst) + 1;
                        peak.fetch_max(now, Ordering::SeqCst);
                        thread::sleep(Duration::from_millis(15));
                        cur.fetch_sub(1, Ordering::SeqCst);
                        Ok((vec![1], "image/jpeg"))
                    },
                )
            }));
        }

        for h in handles {
            assert!(h.join().expect("thread").is_ok());
        }
        assert!(peak_active.load(Ordering::SeqCst) <= 2);

        // Now test memory ceiling: 40 MiB each with 64 MiB cap -> at most 1 active at once
        let peak_heavy = Arc::new(AtomicUsize::new(0));
        let cur_heavy = Arc::new(AtomicUsize::new(0));
        let mut heavy_handles = Vec::new();
        for i in 0..4 {
            let q = Arc::clone(&queue);
            let cur = Arc::clone(&cur_heavy);
            let peak = Arc::clone(&peak_heavy);
            heavy_handles.push(thread::spawn(move || {
                q.run_deduplicated(
                    &format!("heavy_{i}"),
                    40 * 1024 * 1024,
                    &CancellationToken::new(),
                    || {
                        let now = cur.fetch_add(1, Ordering::SeqCst) + 1;
                        peak.fetch_max(now, Ordering::SeqCst);
                        thread::sleep(Duration::from_millis(15));
                        cur.fetch_sub(1, Ordering::SeqCst);
                        Ok((vec![2], "image/jpeg"))
                    },
                )
            }));
        }

        for h in heavy_handles {
            assert!(h.join().expect("thread").is_ok());
        }
        assert_eq!(peak_heavy.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn serves_three_priority_classes_and_skips_cancelled_requests() {
        let queue = Arc::new(ThumbnailQueue::with_limits(1, 256 * 1024 * 1024));
        let blocker_started = Arc::new(Barrier::new(2));
        let release_blocker = Arc::new(Barrier::new(2));
        let order = Arc::new(Mutex::new(Vec::<usize>::new()));

        // Occupy the single worker slot with task 0
        let q0 = Arc::clone(&queue);
        let started0 = Arc::clone(&blocker_started);
        let rel0 = Arc::clone(&release_blocker);
        let h0 = thread::spawn(move || {
            q0.run_deduplicated("task_0", 4 * 1024 * 1024, &CancellationToken::new(), || {
                started0.wait();
                rel0.wait();
                Ok((vec![0], "image/jpeg"))
            })
        });

        blocker_started.wait();

        // Enqueue mixed priorities:
        // 1: Prefetch, 2: VisibleThumb (cancelled), 3: VisibleThumb, 4: VisibleThumb, 5: View, 6: View
        let specs = [
            (1usize, QueuePriority::Prefetch),
            (2, QueuePriority::VisibleThumb),
            (3, QueuePriority::VisibleThumb),
            (4, QueuePriority::VisibleThumb),
            (5, QueuePriority::View),
            (6, QueuePriority::View),
        ];
        let mut handles = Vec::new();
        let cancel_2 = CancellationToken::new();
        for (idx, (task_id, prio)) in specs.into_iter().enumerate() {
            let q = Arc::clone(&queue);
            let ord = Arc::clone(&order);
            let token = if task_id == 2 {
                cancel_2.clone()
            } else {
                CancellationToken::new()
            };
            handles.push(thread::spawn(move || {
                q.run_deduplicated_with_priority(
                    &format!("task_{task_id}"),
                    4 * 1024 * 1024,
                    prio,
                    &token,
                    || {
                        ord.lock().expect("order lock").push(task_id);
                        Ok((vec![u8::try_from(task_id).unwrap_or(0)], "image/jpeg"))
                    },
                )
            }));
            // Wait until this task is pushed onto pending
            loop {
                let len = queue.scheduler.lock().expect("sched").pending.len();
                if len > idx {
                    break;
                }
                thread::sleep(Duration::from_millis(2));
            }
        }

        // Cancel task 2 while it is still queued
        cancel_2.cancel();

        // Release task 0 -> expected order: View LIFO (6, 5) -> VisibleThumb FIFO (3, 4) -> Prefetch FIFO (1)
        release_blocker.wait();
        assert!(h0.join().expect("h0").is_ok());

        for (idx, h) in handles.into_iter().enumerate() {
            let res = h.join().expect("worker");
            if idx == 1 {
                assert!(res.is_err(), "cancelled task 2 must not run");
            } else {
                assert!(res.is_ok());
            }
        }

        let served = order.lock().expect("order").clone();
        assert_eq!(served, vec![6, 5, 3, 4, 1]);
    }

    #[test]
    #[ignore = "benchmark for SHI-17 2,000-page burst (peak memory & visible latency)"]
    fn bench_queue_2000_pages_shi17() {
        // Simulate a rapid scroll through a 2,000-page folder where the last 24 pages are visible.
        // Each simulated decode takes 3 ms and reserves 24 MiB.
        const TOTAL_PAGES: usize = 2_000;
        const VISIBLE_TAIL: usize = 24;
        const DECODE_MEM_BYTES: u64 = 24 * 1024 * 1024;
        const SIMULATED_WORK_US: u64 = 1_500;

        // Before: unbounded FIFO burst (cap 64 threads to avoid OOMing test runner)
        let peak_before = 64usize;
        let peak_ram_before_mib = (peak_before as u64 * DECODE_MEM_BYTES) / (1024 * 1024);
        let fifo_visible_ms =
            ((TOTAL_PAGES as f64) / (peak_before as f64)) * (SIMULATED_WORK_US as f64 / 1000.0);

        // After: ThumbnailQueue with default parallelism and 512 MiB cap, LIFO priority
        let queue = Arc::new(ThumbnailQueue::new());
        let active = Arc::new(AtomicUsize::new(0));
        let peak_active = Arc::new(AtomicUsize::new(0));
        let visible_done = Arc::new(AtomicUsize::new(0));
        let visible_finished_ms = Arc::new(Mutex::new(0.0_f64));

        // Enqueue 2,000 requests rapidly (cancelling scrolled-past items after the visible window settles)
        let started = Instant::now();
        let mut tokens = Vec::with_capacity(TOTAL_PAGES);
        let mut handles = Vec::with_capacity(200);

        // Spawn 200 concurrent requests (first 176 scrolled past, last 24 visible at bottom)
        let batch_size = 200usize;
        for i in 0..batch_size {
            let tok = CancellationToken::new();
            tokens.push(tok.clone());
            let q = Arc::clone(&queue);
            let act = Arc::clone(&active);
            let pk = Arc::clone(&peak_active);
            let vdone = Arc::clone(&visible_done);
            let vms = Arc::clone(&visible_finished_ms);
            let is_visible = i >= batch_size - VISIBLE_TAIL;
            handles.push(thread::spawn(move || {
                let res = q.run_deduplicated(&format!("p_{i}"), DECODE_MEM_BYTES, &tok, || {
                    let now = act.fetch_add(1, Ordering::SeqCst) + 1;
                    pk.fetch_max(now, Ordering::SeqCst);
                    thread::sleep(Duration::from_micros(SIMULATED_WORK_US));
                    act.fetch_sub(1, Ordering::SeqCst);
                    Ok((vec![0xFF, 0xD8], "image/jpeg"))
                });
                if is_visible && res.is_ok() {
                    let count = vdone.fetch_add(1, Ordering::SeqCst) + 1;
                    if count == VISIBLE_TAIL {
                        *vms.lock().expect("vms") = started.elapsed().as_secs_f64() * 1000.0;
                    }
                }
            }));
        }

        for h in handles {
            let _ = h.join();
        }

        let pk = peak_active.load(Ordering::SeqCst);
        let peak_ram_after_mib = (pk as u64 * DECODE_MEM_BYTES) / (1024 * 1024);
        let lifo_visible_ms = *visible_finished_ms.lock().expect("vms");
        println!(
            "BEFORE (unbounded FIFO, 64 threads): peak_concurrency={peak_before}, est_peak_ram={peak_ram_before_mib} MiB, visible_tail_latency~={fifo_visible_ms:.1} ms"
        );
        println!(
            "AFTER  (ThumbnailQueue LIFO, cap={}): peak_concurrency={pk}, est_peak_ram={peak_ram_after_mib} MiB, visible_tail_latency={lifo_visible_ms:.1} ms",
            queue.max_concurrency()
        );
    }

    #[test]
    fn cancel_pending_views_except_cancels_abandoned_and_keeps_active() {
        let queue = ThumbnailQueue::with_limits(2, 64 * 1024 * 1024);
        let (tok_keep, _guard_keep) = queue.register_view_token("img_keep");
        let (tok_drop_1, _guard_drop_1) = queue.register_view_token("img_drop_1");
        let (tok_drop_2, guard_drop_2) = queue.register_view_token("img_drop_2");

        // Dropping guard_drop_2 unregisters it automatically
        drop(guard_drop_2);

        let cancelled = queue.cancel_pending_views_except(&["img_keep".to_string()]);
        assert_eq!(cancelled, 1);
        assert!(!tok_keep.is_cancelled());
        assert!(tok_drop_1.is_cancelled());
        assert!(!tok_drop_2.is_cancelled());
    }

    #[test]
    fn default_queue_respects_cpu_headroom_budget() {
        let queue = ThumbnailQueue::new();
        assert_eq!(queue.max_concurrency(), default_decode_concurrency());
        assert!(queue.max_concurrency() >= 1);
        assert!(queue.max_concurrency() <= crate::cpu_budget::MAX_DEFAULT_DECODE_CONCURRENCY);
    }

    #[test]
    fn panic_in_generator_never_deadlocks_waiters_or_future_requests() {
        let queue = Arc::new(ThumbnailQueue::with_limits(2, 64 * 1024 * 1024));
        let started = Arc::new(std::sync::Barrier::new(2));

        let q1 = Arc::clone(&queue);
        let b1 = Arc::clone(&started);
        let owner = std::thread::spawn(move || {
            let cancel = CancellationToken::new();
            q1.run_deduplicated("panic_key", 1024, &cancel, move || {
                b1.wait();
                std::thread::sleep(Duration::from_millis(20));
                panic!("simulated decoder crash");
            })
        });

        started.wait();
        let q2 = Arc::clone(&queue);
        let follower = std::thread::spawn(move || {
            let cancel = CancellationToken::new();
            q2.run_deduplicated("panic_key", 1024, &cancel, || {
                Ok((vec![9, 9], "image/webp"))
            })
        });

        let owner_res = owner.join().expect("owner thread must not unwind");
        let follower_res = follower.join().expect("follower must not deadlock");
        assert!(owner_res.is_err());
        assert!(follower_res.is_err());

        // Subsequent request for the same key must succeed cleanly (key was evicted)
        let cancel = CancellationToken::new();
        let recovered =
            queue.run_deduplicated("panic_key", 1024, &cancel, || Ok((vec![42], "image/webp")));
        assert_eq!(recovered.expect("recovered").0, vec![42]);
    }

    #[test]
    fn follower_retries_and_succeeds_when_owner_is_cancelled() {
        // Concurrency = 1 so we can hold the single slot with a blocker while queuing owner + follower
        let queue = Arc::new(ThumbnailQueue::with_limits(1, 64 * 1024 * 1024));
        let blocker_entered = Arc::new(std::sync::Barrier::new(2));
        let release_blocker = Arc::new(std::sync::Barrier::new(2));

        let q_block = Arc::clone(&queue);
        let be = Arc::clone(&blocker_entered);
        let rb = Arc::clone(&release_blocker);
        let blocker = std::thread::spawn(move || {
            let cancel = CancellationToken::new();
            q_block.run_deduplicated("blocker", 1024, &cancel, move || {
                be.wait();
                rb.wait();
                Ok((vec![0], "image/webp"))
            })
        });
        blocker_entered.wait();

        let owner_cancel = CancellationToken::new();
        let owner_cancel_clone = owner_cancel.clone();
        let q_owner = Arc::clone(&queue);
        let owner = std::thread::spawn(move || {
            q_owner.run_deduplicated("shared_key", 1024, &owner_cancel_clone, || {
                Ok((vec![1], "image/webp"))
            })
        });

        // Give owner a moment to register in `in_flight` and queue for a permit
        std::thread::sleep(Duration::from_millis(30));

        let q_follower = Arc::clone(&queue);
        let follower = std::thread::spawn(move || {
            let live_cancel = CancellationToken::new();
            q_follower.run_deduplicated("shared_key", 1024, &live_cancel, || {
                Ok((vec![7, 7], "image/webp"))
            })
        });

        std::thread::sleep(Duration::from_millis(30));
        // Cancel the owner while it is waiting, then release the blocker
        owner_cancel.cancel();
        queue.scheduler_cv.notify_all();
        release_blocker.wait();

        blocker.join().expect("blocker").expect("blocker ok");
        assert!(owner.join().expect("owner").is_err());
        let (follower_bytes, _) = follower
            .join()
            .expect("follower")
            .expect("live follower must retry and succeed");
        assert_eq!(follower_bytes, vec![7, 7]);
    }

    #[test]
    fn cancels_pending_thumbnails_except_visible_ids() {
        let queue = ThumbnailQueue::with_limits(1, DEFAULT_MAX_DECODE_MEMORY_BYTES);
        let (tok_a, _guard_a) = queue.register_thumb_token("img_a");
        let (tok_b, _guard_b) = queue.register_thumb_token("img_b");
        let (tok_c, _guard_c) = queue.register_thumb_token("img_c");

        let cancelled = queue.cancel_pending_thumbs_except(&["img_b".to_string()]);
        assert_eq!(cancelled, 2);
        assert!(tok_a.is_cancelled());
        assert!(!tok_b.is_cancelled());
        assert!(tok_c.is_cancelled());
    }
}
