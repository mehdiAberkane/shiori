use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, RwLock, mpsc};
use std::time::{Duration, Instant};

use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use notify::event::ModifyKind;
use serde::Serialize;

use crate::catalog::CatalogService;

const DEFAULT_DEBOUNCE_DURATION: Duration = Duration::from_millis(600);
const DEFAULT_MAX_WAIT_DURATION: Duration = Duration::from_millis(2500);

#[derive(Debug, Clone)]
struct PendingWindow {
    first_at: Instant,
    last_at: Instant,
    touched_paths: HashSet<PathBuf>,
    force_full_rescan: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryChangedEvent {
    pub library_id: String,
    pub library_name: String,
    pub added_folder_ids: Vec<String>,
    pub touched_folder_ids: Vec<String>,
    pub folder_count: usize,
    pub image_count: usize,
    pub migrated_metadata_count: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WatcherStatusEvent {
    pub library_id: Option<String>,
    pub state: String,
    pub message: Option<String>,
    pub last_sync_ms: Option<u64>,
}

type StatusCallback = Arc<dyn Fn(WatcherStatusEvent) + Send + Sync>;

enum ControlMsg {
    FsEvent(PathBuf),
    RescanAll(String),
    Shutdown,
}

fn current_epoch_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
}

/// Real-time filesystem watcher for registered Shiori libraries (`ReadDirectoryChangesW` on Windows).
///
/// Coalesces rapid bursts of filesystem events (e.g. copying a large chapter folder) over a
/// debounce window before triggering a single incremental rescan per affected library.
pub struct LibraryWatcher {
    enabled: Arc<AtomicBool>,
    roots: Arc<RwLock<HashMap<String, PathBuf>>>,
    watcher: Mutex<Option<RecommendedWatcher>>,
    tx: mpsc::Sender<ControlMsg>,
    on_status: Arc<RwLock<Option<StatusCallback>>>,
    init_error: Option<String>,
}

impl LibraryWatcher {
    /// Creates and starts a background watcher attached to `catalog`.
    pub fn start<F>(catalog: Arc<CatalogService>, enabled: bool, on_change: F) -> Self
    where
        F: Fn(LibraryChangedEvent) + Send + Sync + 'static,
    {
        Self::start_with_timings(
            catalog,
            enabled,
            DEFAULT_DEBOUNCE_DURATION,
            DEFAULT_MAX_WAIT_DURATION,
            on_change,
        )
    }

    /// Creates a watcher with a custom debounce interval (useful in tests).
    #[cfg(test)]
    pub fn start_with_debounce<F>(
        catalog: Arc<CatalogService>,
        enabled: bool,
        debounce: Duration,
        on_change: F,
    ) -> Self
    where
        F: Fn(LibraryChangedEvent) + Send + Sync + 'static,
    {
        Self::start_with_timings(
            catalog,
            enabled,
            debounce,
            DEFAULT_MAX_WAIT_DURATION.max(debounce),
            on_change,
        )
    }

    /// Creates a watcher with custom debounce and max-wait durations.
    pub fn start_with_timings<F>(
        catalog: Arc<CatalogService>,
        enabled: bool,
        debounce: Duration,
        max_wait: Duration,
        on_change: F,
    ) -> Self
    where
        F: Fn(LibraryChangedEvent) + Send + Sync + 'static,
    {
        let enabled_flag = Arc::new(AtomicBool::new(enabled));
        let roots: Arc<RwLock<HashMap<String, PathBuf>>> = Arc::new(RwLock::new(HashMap::new()));
        let on_status: Arc<RwLock<Option<StatusCallback>>> = Arc::new(RwLock::new(None));
        let (tx, rx) = mpsc::channel::<ControlMsg>();

        let event_tx = tx.clone();
        let (watcher, init_error) = match notify::recommended_watcher(
            move |res: notify::Result<Event>| match res {
                Ok(event) => {
                    if event.need_rescan() {
                        eprintln!(
                            "[shiori-watcher] OS requested rescan (buffer overflow or missed events)"
                        );
                        let _ = event_tx.send(ControlMsg::RescanAll(
                            "Débordement du tampon d'évènements système — rattrapage en cours."
                                .to_string(),
                        ));
                        return;
                    }
                    if is_relevant_event_kind(event.kind) {
                        for path in event.paths {
                            let _ = event_tx.send(ControlMsg::FsEvent(path));
                        }
                    }
                }
                Err(err) => {
                    eprintln!("[shiori-watcher] OS watcher error: {err}");
                    let _ = event_tx.send(ControlMsg::RescanAll(format!(
                        "Erreur de surveillance système : {err}"
                    )));
                }
            },
        ) {
            Ok(w) => (Some(w), None),
            Err(err) => {
                let msg = format!("Impossible d'initialiser la surveillance système : {err}");
                eprintln!("[shiori-watcher] {msg}");
                (None, Some(msg))
            }
        };

        let worker_roots = Arc::clone(&roots);
        let worker_enabled = Arc::clone(&enabled_flag);
        let worker_status = Arc::clone(&on_status);
        let effective_max_wait = max_wait.max(debounce);
        let _ = std::thread::Builder::new()
            .name("shiori-fs-watcher".to_string())
            .spawn(move || {
                debounce_worker_loop(
                    &rx,
                    &catalog,
                    &worker_roots,
                    &worker_enabled,
                    &worker_status,
                    debounce,
                    effective_max_wait,
                    &on_change,
                );
            });

        Self {
            enabled: enabled_flag,
            roots,
            watcher: Mutex::new(watcher),
            tx,
            on_status,
            init_error,
        }
    }

    /// Registers a status listener invoked whenever watcher health or sync state changes.
    pub fn set_status_callback<S>(&self, callback: S)
    where
        S: Fn(WatcherStatusEvent) + Send + Sync + 'static,
    {
        let cb: StatusCallback = Arc::new(callback);
        if let Some(ref err_msg) = self.init_error {
            cb(WatcherStatusEvent {
                library_id: None,
                state: "error".to_string(),
                message: Some(err_msg.clone()),
                last_sync_ms: None,
            });
        }
        *self
            .on_status
            .write()
            .expect("watcher status lock poisoned") = Some(cb);
    }

    fn emit_status(&self, event: WatcherStatusEvent) {
        if let Ok(guard) = self.on_status.read()
            && let Some(ref cb) = *guard
        {
            cb(event);
        }
    }

    /// Triggers an asynchronous full rescan of all watched libraries (e.g. recovery).
    #[cfg(test)]
    pub fn trigger_rescan_all(&self, reason: &str) {
        let _ = self.tx.send(ControlMsg::RescanAll(reason.to_string()));
    }

    /// Synchronizes the watched directories with the current set of registered libraries.
    pub fn sync_roots(&self, desired: Vec<(String, PathBuf)>) {
        let mut desired_map: HashMap<String, PathBuf> = desired.into_iter().collect();
        let enabled = self.enabled.load(Ordering::Relaxed);

        let mut watcher_guard = self.watcher.lock().expect("watcher mutex poisoned");
        let mut roots_guard = self.roots.write().expect("watcher roots lock poisoned");

        // Unwatch removed roots or all roots if disabled
        let to_unwatch: Vec<PathBuf> = roots_guard
            .iter()
            .filter(|(id, path)| !enabled || desired_map.get(*id) != Some(*path))
            .map(|(_, path)| path.clone())
            .collect();

        if let Some(ref mut w) = *watcher_guard {
            for path in &to_unwatch {
                let _ = w.unwatch(path);
            }
        }

        if enabled {
            if let Some(ref mut w) = *watcher_guard {
                for (id, path) in &desired_map {
                    if roots_guard.get(id) != Some(path) {
                        if path.is_dir() {
                            match w.watch(path, RecursiveMode::Recursive) {
                                Ok(()) => {
                                    self.emit_status(WatcherStatusEvent {
                                        library_id: Some(id.clone()),
                                        state: "watching".to_string(),
                                        message: None,
                                        last_sync_ms: Some(current_epoch_ms()),
                                    });
                                }
                                Err(err) => {
                                    let msg =
                                        format!("Impossible de surveiller ce dossier : {err}");
                                    eprintln!("[shiori-watcher] watch failed for {id}: {err}");
                                    self.emit_status(WatcherStatusEvent {
                                        library_id: Some(id.clone()),
                                        state: "error".to_string(),
                                        message: Some(msg),
                                        last_sync_ms: None,
                                    });
                                }
                            }
                        } else {
                            self.emit_status(WatcherStatusEvent {
                                library_id: Some(id.clone()),
                                state: "error".to_string(),
                                message: Some("Dossier racine inaccessible.".to_string()),
                                last_sync_ms: None,
                            });
                        }
                    }
                }
            } else {
                self.emit_status(WatcherStatusEvent {
                    library_id: None,
                    state: "error".to_string(),
                    message: self
                        .init_error
                        .clone()
                        .or_else(|| Some("Surveillance système non disponible.".to_string())),
                    last_sync_ms: None,
                });
            }
            *roots_guard = desired_map;
        } else {
            // Remember desired roots for when watching is re-enabled, but keep OS watcher idle
            roots_guard.clear();
            desired_map.clear();
            self.emit_status(WatcherStatusEvent {
                library_id: None,
                state: "stopped".to_string(),
                message: None,
                last_sync_ms: None,
            });
        }
    }

    /// Enables or disables filesystem watching at runtime.
    pub fn set_enabled(&self, enabled: bool, current_roots: Vec<(String, PathBuf)>) {
        self.enabled.store(enabled, Ordering::Relaxed);
        self.sync_roots(current_roots);
    }
}

impl Drop for LibraryWatcher {
    fn drop(&mut self) {
        let _ = self.tx.send(ControlMsg::Shutdown);
        if let Ok(mut guard) = self.watcher.lock() {
            *guard = None;
        }
    }
}

fn is_relevant_event_kind(kind: EventKind) -> bool {
    match kind {
        EventKind::Create(_) | EventKind::Remove(_) => true,
        // Ignore pure metadata/atime changes (SHI-144) that don't alter folder contents.
        EventKind::Modify(ModifyKind::Metadata(_)) => false,
        EventKind::Modify(_) => true,
        _ => false,
    }
}

fn normalize_path_for_prefix_match(path: &Path) -> String {
    let raw = path.to_string_lossy();
    let stripped = raw.strip_prefix(r"\\?\").unwrap_or(&raw);
    let normalized = stripped.replace('/', "\\");
    let trimmed = normalized.trim_end_matches('\\');
    if cfg!(windows) {
        trimmed.to_ascii_lowercase()
    } else {
        trimmed.to_string()
    }
}

fn match_library_for_path(roots: &HashMap<String, PathBuf>, path: &Path) -> Option<String> {
    let target_norm = normalize_path_for_prefix_match(path);
    for (lib_id, root) in roots {
        let root_norm = normalize_path_for_prefix_match(root);
        if target_norm == root_norm
            || (target_norm.starts_with(&root_norm)
                && target_norm
                    .as_bytes()
                    .get(root_norm.len())
                    .is_some_and(|b| *b == b'\\'))
        {
            return Some(lib_id.clone());
        }
    }
    None
}

#[allow(clippy::too_many_arguments)]
fn debounce_worker_loop<F>(
    rx: &mpsc::Receiver<ControlMsg>,
    catalog: &CatalogService,
    roots: &RwLock<HashMap<String, PathBuf>>,
    enabled: &AtomicBool,
    on_status: &RwLock<Option<StatusCallback>>,
    debounce: Duration,
    max_wait: Duration,
    on_change: &F,
) where
    F: Fn(LibraryChangedEvent),
{
    let emit_status = |event: WatcherStatusEvent| {
        if let Ok(guard) = on_status.read()
            && let Some(ref cb) = *guard
        {
            cb(event);
        }
    };
    let mut pending: HashMap<String, PendingWindow> = HashMap::new();

    loop {
        let timeout = if pending.is_empty() {
            Duration::from_secs(60)
        } else {
            Duration::from_millis(50)
        };

        match rx.recv_timeout(timeout) {
            Ok(ControlMsg::Shutdown) | Err(mpsc::RecvTimeoutError::Disconnected) => break,
            Ok(ControlMsg::RescanAll(reason)) => {
                if !enabled.load(Ordering::Relaxed) {
                    continue;
                }
                emit_status(WatcherStatusEvent {
                    library_id: None,
                    state: "error".to_string(),
                    message: Some(reason),
                    last_sync_ms: None,
                });
                let all_ids: Vec<String> = roots
                    .read()
                    .expect("watcher roots lock poisoned")
                    .keys()
                    .cloned()
                    .collect();
                let now = Instant::now();
                for lib_id in all_ids {
                    pending
                        .entry(lib_id)
                        .and_modify(|w| {
                            w.last_at = now;
                            w.force_full_rescan = true;
                        })
                        .or_insert_with(|| PendingWindow {
                            first_at: now,
                            last_at: now,
                            touched_paths: HashSet::new(),
                            force_full_rescan: true,
                        });
                }
            }
            Ok(ControlMsg::FsEvent(path)) => {
                if !enabled.load(Ordering::Relaxed) {
                    continue;
                }
                let matched = {
                    let guard = roots.read().expect("watcher roots lock poisoned");
                    match_library_for_path(&guard, &path)
                };
                if let Some(lib_id) = matched {
                    let now = Instant::now();
                    pending
                        .entry(lib_id)
                        .and_modify(|w| {
                            w.last_at = now;
                            if w.touched_paths.len() >= 64 {
                                w.force_full_rescan = true;
                            } else {
                                w.touched_paths.insert(path.clone());
                            }
                        })
                        .or_insert_with(|| {
                            let mut set = HashSet::new();
                            set.insert(path);
                            PendingWindow {
                                first_at: now,
                                last_at: now,
                                touched_paths: set,
                                force_full_rescan: false,
                            }
                        });
                }
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
        }

        if pending.is_empty() {
            continue;
        }

        let now = Instant::now();
        let ready: Vec<String> = pending
            .iter()
            .filter(|(_, w)| {
                now.duration_since(w.last_at) >= debounce
                    || now.duration_since(w.first_at) >= max_wait
            })
            .map(|(id, _)| id.clone())
            .collect();

        for lib_id in ready {
            let Some(window) = pending.remove(&lib_id) else {
                continue;
            };
            if !enabled.load(Ordering::Relaxed) {
                continue;
            }
            emit_status(WatcherStatusEvent {
                library_id: Some(lib_id.clone()),
                state: "syncing".to_string(),
                message: None,
                last_sync_ms: None,
            });
            let before_ids: HashSet<String> = catalog.folder_ids_for_library(&lib_id);
            let rescan_result = if !window.force_full_rescan && !window.touched_paths.is_empty() {
                catalog.rescan_touched_paths(&lib_id, &window.touched_paths)
            } else {
                catalog
                    .rescan_library_with_progress(&lib_id, |_| {})
                    .map(|(s, c)| (s, c, Vec::new()))
            };
            match rescan_result {
                Ok((summary, changed, touched_folder_ids)) => {
                    emit_status(WatcherStatusEvent {
                        library_id: Some(lib_id.clone()),
                        state: "watching".to_string(),
                        message: None,
                        last_sync_ms: Some(current_epoch_ms()),
                    });
                    let after_ids: HashSet<String> = catalog.folder_ids_for_library(&lib_id);
                    let mut added: Vec<String> =
                        after_ids.difference(&before_ids).cloned().collect();
                    added.sort();
                    if !changed
                        && added.is_empty()
                        && after_ids.len() == before_ids.len()
                        && summary.migrated_metadata_count == 0
                    {
                        continue;
                    }
                    on_change(LibraryChangedEvent {
                        library_id: summary.library.id,
                        library_name: summary.library.name,
                        added_folder_ids: added,
                        touched_folder_ids,
                        folder_count: summary.library.folder_count,
                        image_count: summary.library.image_count,
                        migrated_metadata_count: summary.migrated_metadata_count,
                    });
                }
                Err(err) => {
                    eprintln!("[shiori-watcher] rescan failed for {lib_id}: {err}");
                    emit_status(WatcherStatusEvent {
                        library_id: Some(lib_id.clone()),
                        state: "error".to_string(),
                        message: Some(err),
                        last_sync_ms: None,
                    });
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::sync::Mutex as StdMutex;

    use tempfile::tempdir;

    use super::*;
    use crate::catalog::FolderPicker;

    struct StaticPicker(StdMutex<Option<PathBuf>>);
    impl FolderPicker for StaticPicker {
        fn pick_folder(&self) -> Option<PathBuf> {
            self.0.lock().expect("picker").take()
        }
    }

    fn write_tiny_png(path: &Path) {
        let img = image::RgbImage::from_pixel(4, 4, image::Rgb([120, 40, 200]));
        img.save(path).expect("save tiny png");
    }

    #[test]
    fn detects_added_deleted_renamed_folders_and_debounces_bursts() {
        let workspace = tempdir().expect("workspace");
        let data_dir = workspace.path().join("data");
        let lib_root = workspace.path().join("WatchLib");
        let ch1 = lib_root.join("Chapitre 1");
        fs::create_dir_all(&ch1).expect("ch1");
        write_tiny_png(&ch1.join("01.png"));

        let catalog = Arc::new(
            CatalogService::new(
                data_dir,
                Box::new(StaticPicker(StdMutex::new(Some(lib_root.clone())))),
            )
            .expect("catalog"),
        );
        let added = catalog
            .add_library_via_dialog()
            .expect("add")
            .expect("picked");
        let lib_id = added.library.id.clone();

        let (ev_tx, ev_rx) = mpsc::channel::<LibraryChangedEvent>();
        let watcher = LibraryWatcher::start_with_debounce(
            Arc::clone(&catalog),
            true,
            Duration::from_millis(180),
            move |ev| {
                let _ = ev_tx.send(ev);
            },
        );
        watcher.sync_roots(catalog.list_library_roots());

        // Give OS watcher a moment to arm on Windows
        std::thread::sleep(Duration::from_millis(150));

        // Burst: create a new chapter with 10 images rapidly -> coalesced into a single event
        let ch2 = lib_root.join("Chapitre 2");
        fs::create_dir_all(&ch2).expect("ch2");
        for i in 1..=10u32 {
            write_tiny_png(&ch2.join(format!("{i:02}.png")));
        }

        let first_event = ev_rx
            .recv_timeout(Duration::from_secs(5))
            .expect("should receive debounced event for burst");
        assert_eq!(first_event.library_id, lib_id);
        assert_eq!(first_event.added_folder_ids.len(), 1);
        assert_eq!(first_event.image_count, 11);

        // Wait briefly and ensure burst was coalesced (not 10 separate events)
        let mut extra_count = 0usize;
        while ev_rx.recv_timeout(Duration::from_millis(250)).is_ok() {
            extra_count += 1;
        }
        assert!(
            extra_count <= 1,
            "burst of 10 files should be coalesced, got {} extra events",
            extra_count
        );

        // Delete Chapitre 2 and confirm removal is reflected automatically
        fs::remove_dir_all(&ch2).expect("remove ch2");
        let remove_event = ev_rx
            .recv_timeout(Duration::from_secs(5))
            .expect("should receive removal event");
        assert_eq!(remove_event.image_count, 1);

        drop(watcher);
    }

    #[test]
    fn suppresses_event_when_rescan_finds_no_content_change() {
        let workspace = tempdir().expect("workspace");
        let data_dir = workspace.path().join("app-data");
        let lib_root = workspace.path().join("NoOpWatchLib");
        let ch1 = lib_root.join("Chapitre 1");
        fs::create_dir_all(&ch1).expect("ch1");
        write_tiny_png(&ch1.join("01.png"));

        let catalog = Arc::new(
            CatalogService::new(
                data_dir,
                Box::new(StaticPicker(StdMutex::new(Some(lib_root.clone())))),
            )
            .expect("init catalog"),
        );
        let _added = catalog
            .add_library_via_dialog()
            .expect("add")
            .expect("picked");

        let (ev_tx, ev_rx) = mpsc::channel::<LibraryChangedEvent>();
        let watcher = LibraryWatcher::start_with_debounce(
            Arc::clone(&catalog),
            true,
            Duration::from_millis(80),
            move |ev| {
                let _ = ev_tx.send(ev);
            },
        );
        watcher.sync_roots(catalog.list_library_roots());
        std::thread::sleep(Duration::from_millis(120));

        // Write an ignored non-image file inside the library -> watcher rescans,
        // detects zero catalog changes, and must not emit a LibraryChangedEvent.
        fs::write(lib_root.join("notes.txt"), b"hello").expect("write ignored txt");
        assert!(
            ev_rx.recv_timeout(Duration::from_millis(600)).is_err(),
            "no-op rescan must not emit a library-changed event"
        );

        drop(watcher);
    }

    #[test]
    fn forces_rescan_after_max_wait_during_continuous_write_burst() {
        let workspace = tempdir().expect("workspace");
        let data_dir = workspace.path().join("app-data");
        let lib_root = workspace.path().join("BurstWatchLib");
        let ch1 = lib_root.join("Chapitre 1");
        fs::create_dir_all(&ch1).expect("ch1");
        write_tiny_png(&ch1.join("01.png"));

        let catalog = Arc::new(
            CatalogService::new(
                data_dir,
                Box::new(StaticPicker(StdMutex::new(Some(lib_root.clone())))),
            )
            .expect("init catalog"),
        );
        let added = catalog
            .add_library_via_dialog()
            .expect("add")
            .expect("picked");
        let lib_id = added.library.id.clone();

        let (ev_tx, ev_rx) = mpsc::channel::<LibraryChangedEvent>();
        // Debounce = 300ms, max_wait = 500ms.
        // We write a new file every 80ms (< 300ms debounce) for ~1.6s:
        // without max_wait, no event could fire until after all writes stop.
        let watcher = LibraryWatcher::start_with_timings(
            Arc::clone(&catalog),
            true,
            Duration::from_millis(300),
            Duration::from_millis(500),
            move |ev| {
                let _ = ev_tx.send(ev);
            },
        );
        watcher.sync_roots(catalog.list_library_roots());
        std::thread::sleep(Duration::from_millis(150));

        let ch2 = lib_root.join("Chapitre 2");
        fs::create_dir_all(&ch2).expect("ch2");

        let mut received_mid_burst = false;
        for i in 1..=20u32 {
            write_tiny_png(&ch2.join(format!("{i:02}.png")));
            std::thread::sleep(Duration::from_millis(80));
            if let Ok(ev) = ev_rx.try_recv()
                && ev.library_id == lib_id
                && ev.image_count > 1
            {
                received_mid_burst = true;
                break;
            }
        }

        assert!(
            received_mid_burst,
            "watcher must emit a library-changed event before continuous write burst ends"
        );

        drop(watcher);
    }

    #[test]
    fn watcher_reports_migrated_metadata_count_on_external_rename() {
        let dir = tempdir().expect("tempdir");
        let data_dir = dir.path().join("data");
        let lib_root = dir.path().join("library");
        let ch1 = lib_root.join("Chapitre 1");
        fs::create_dir_all(&ch1).expect("ch1");
        write_tiny_png(&ch1.join("01.png"));
        write_tiny_png(&ch1.join("02.png"));

        let metadata =
            Arc::new(crate::metadata_store::MetadataStore::new(&data_dir).expect("metadata"));
        let catalog = Arc::new(
            CatalogService::new(
                data_dir,
                Box::new(StaticPicker(StdMutex::new(Some(lib_root.clone())))),
            )
            .expect("catalog")
            .with_metadata_store(Arc::clone(&metadata)),
        );
        let added = catalog
            .add_library_via_dialog()
            .expect("add")
            .expect("picked");
        let lib_id = added.library.id.clone();
        let ch1_entry = added
            .folders
            .iter()
            .find(|f| f.name == "Chapitre 1")
            .expect("ch1 entry");
        metadata
            .update_progress(&ch1_entry.id, 1, 2)
            .expect("progress");
        metadata
            .set_favorite(&ch1_entry.id, true)
            .expect("favorite");

        let (ev_tx, ev_rx) = mpsc::channel::<LibraryChangedEvent>();
        let watcher = LibraryWatcher::start_with_debounce(
            Arc::clone(&catalog),
            true,
            Duration::from_millis(120),
            move |ev| {
                let _ = ev_tx.send(ev);
            },
        );
        watcher.sync_roots(catalog.list_library_roots());
        std::thread::sleep(Duration::from_millis(150));

        // Externally rename the chapter on disk
        let renamed = lib_root.join("Chapitre 1 Renomme");
        fs::rename(&ch1, &renamed).expect("rename ch1");

        let mut migrated = 0usize;
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline {
            if let Ok(ev) = ev_rx.recv_timeout(Duration::from_millis(200))
                && ev.library_id == lib_id
                && ev.migrated_metadata_count > 0
            {
                migrated = ev.migrated_metadata_count;
                break;
            }
        }
        assert!(
            migrated >= 1,
            "external rename of a folder with metadata must report migrated_metadata_count >= 1"
        );
        drop(watcher);
    }

    #[test]
    fn watcher_recovers_on_rescan_all_and_emits_status_events() {
        let workspace = tempdir().expect("workspace");
        let data_dir = workspace.path().join("data");
        let lib_root = workspace.path().join("RecoverLib");
        let ch1 = lib_root.join("Chapitre 1");
        fs::create_dir_all(&ch1).expect("ch1");
        write_tiny_png(&ch1.join("01.png"));

        let catalog = Arc::new(
            CatalogService::new(
                data_dir,
                Box::new(StaticPicker(StdMutex::new(Some(lib_root.clone())))),
            )
            .expect("catalog"),
        );
        let added = catalog
            .add_library_via_dialog()
            .expect("add")
            .expect("picked");
        let lib_id = added.library.id.clone();

        let (ev_tx, ev_rx) = mpsc::channel::<LibraryChangedEvent>();
        let (st_tx, st_rx) = mpsc::channel::<WatcherStatusEvent>();
        let watcher = LibraryWatcher::start_with_debounce(
            Arc::clone(&catalog),
            true,
            Duration::from_millis(80),
            move |ev| {
                let _ = ev_tx.send(ev);
            },
        );
        watcher.set_status_callback(move |st| {
            let _ = st_tx.send(st);
        });
        watcher.sync_roots(catalog.list_library_roots());

        // Add a chapter and simulate an OS watcher overflow / error via trigger_rescan_all
        let ch2 = lib_root.join("Chapitre 2");
        fs::create_dir_all(&ch2).expect("ch2");
        write_tiny_png(&ch2.join("01.png"));
        watcher.trigger_rescan_all("simulated overflow");

        let mut saw_error = false;
        let mut saw_watching = false;
        let mut saw_change = false;
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline && (!saw_error || !saw_watching || !saw_change) {
            if let Ok(st) = st_rx.recv_timeout(Duration::from_millis(100)) {
                if st.state == "error" {
                    saw_error = true;
                } else if st.state == "watching" && st.library_id.as_deref() == Some(&lib_id) {
                    saw_watching = true;
                }
            }
            if let Ok(ev) = ev_rx.try_recv()
                && ev.library_id == lib_id
                && ev.folder_count >= 3
            {
                saw_change = true;
            }
        }

        assert!(saw_error, "rescan-all must report error status");
        assert!(
            saw_watching,
            "recovery rescan must return to watching status"
        );
        assert!(saw_change, "recovery rescan must detect new folder");
        drop(watcher);
    }

    #[test]
    fn ignores_metadata_only_events_and_rescans_only_touched_folder() {
        use notify::event::{DataChange, MetadataKind};
        assert!(!is_relevant_event_kind(EventKind::Modify(
            ModifyKind::Metadata(MetadataKind::AccessTime)
        )));
        assert!(is_relevant_event_kind(EventKind::Modify(ModifyKind::Data(
            DataChange::Content
        ))));

        let workspace = tempdir().expect("workspace");
        let data_dir = workspace.path().join("data");
        let lib_root = workspace.path().join("TargetedLib");
        let ch1 = lib_root.join("Chapter 1");
        let ch2 = lib_root.join("Chapter 2");
        fs::create_dir_all(&ch1).expect("ch1");
        fs::create_dir_all(&ch2).expect("ch2");
        write_tiny_png(&ch1.join("01.png"));
        write_tiny_png(&ch2.join("01.png"));

        let catalog = CatalogService::new(
            data_dir,
            Box::new(StaticPicker(StdMutex::new(Some(lib_root.clone())))),
        )
        .expect("catalog");
        let added = catalog
            .add_library_via_dialog()
            .expect("add")
            .expect("picked");
        let lib_id = added.library.id;

        // Add a new page inside Chapter 1 only
        let new_page = ch1.join("02.png");
        write_tiny_png(&new_page);
        let mut touched = HashSet::new();
        touched.insert(new_page);

        let (summary, changed, touched_ids) = catalog
            .rescan_touched_paths(&lib_id, &touched)
            .expect("targeted rescan");
        assert!(changed);
        assert_eq!(touched_ids.len(), 1);
        assert_eq!(summary.library.image_count, 3);
    }
}
