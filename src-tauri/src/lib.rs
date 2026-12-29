pub mod archives;
pub mod catalog;
pub mod catalog_index;
pub mod comic_info;
mod command_rules;
pub mod cpu_budget;
pub mod external_open;
pub mod folder_ops;
pub mod margin_crop;
pub mod metadata_store;
pub mod models;
pub mod natural_sort;
pub mod protocol;
pub mod settings;
pub mod thumb_queue;
pub mod thumbnails;
pub mod updater;
pub mod view_cache;
pub mod watcher;
pub mod window_state;

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use catalog::{CatalogService, NativeFolderPicker};
use comic_info::ComicInfo;
use external_open::{ExternalOpenEvent, extract_first_cli_arg, validate_external_open_arg};
use folder_ops::{ConflictPolicy, FolderOpMode, FolderOpResult};
use margin_crop::MarginCropRect;
use metadata_store::{
    BackupSummary, FolderMetadata, MetadataLoadWarning, MetadataStore, PageBookmark,
    SeriesReadingPreferences,
};
use models::{
    AppInfo, DuplicateGroup, FolderEntry, ImageEntry, ImageSearchHit, LibraryScanSummary,
    LibrarySummary, ReadingProgress, SUPPORTED_IMAGE_EXTENSIONS, ScanDoneEvent,
};
use protocol::{
    ProtocolRequest, X_CONTENT_TYPE_OPTIONS_NOSNIFF, handle_protocol_request_with_headers,
    resolve_allowed_cors_origin,
};
use settings::{AppSettings, SettingsStore, ThumbnailCacheStats};
use tauri::http::{Response, StatusCode, header};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, State, WindowEvent};
use updater::UpdateInfo;
use watcher::LibraryWatcher;
use window_state::{MonitorRect, WindowGeometry, WindowStateStore, validate_geometry_for_monitors};

#[must_use]
pub fn build_app_info() -> AppInfo {
    AppInfo {
        name: "Shiori",
        version: env!("CARGO_PKG_VERSION"),
        supported_formats: SUPPORTED_IMAGE_EXTENSIONS.to_vec(),
    }
}

#[tauri::command]
fn get_app_info() -> AppInfo {
    build_app_info()
}

#[tauri::command]
fn list_libraries(catalog: State<'_, Arc<CatalogService>>) -> Vec<LibrarySummary> {
    catalog.list_libraries()
}

fn sanitize_ipc_error(context: &str, raw: &str) -> String {
    eprintln!("[shiori] {context}: {raw}");
    if raw.contains(r":\")
        || raw.contains(r"\\?\")
        || raw.contains("/Users/")
        || raw.contains("/home/")
    {
        return format!("{context}: operation failed");
    }
    raw.to_string()
}

#[tauri::command]
async fn add_library(
    app: AppHandle,
    catalog: State<'_, Arc<CatalogService>>,
    watcher: State<'_, Arc<LibraryWatcher>>,
) -> Result<Option<LibraryScanSummary>, String> {
    let service = Arc::clone(&catalog);
    let result =
        tauri::async_runtime::spawn_blocking(move || service.add_library_via_dialog_progressive())
            .await
            .map_err(|e| sanitize_ipc_error("library scan task failed", &e.to_string()))?
            .map_err(|e| sanitize_ipc_error("add library", &e))?;

    let Some((summary, has_more)) = result else {
        return Ok(None);
    };
    watcher.sync_roots(catalog.list_library_roots());

    if has_more {
        let bg_service = Arc::clone(&catalog);
        let bg_app = app.clone();
        let bg_lib_id = summary.library.id.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let progress_app = bg_app.clone();
            if let Ok((full_summary, changed)) =
                bg_service.rescan_library_with_progress(&bg_lib_id, move |progress| {
                    let _ = progress_app.emit("scan-progress", progress);
                })
            {
                let _ = bg_app.emit(
                    "scan-done",
                    ScanDoneEvent {
                        library_id: full_summary.library.id,
                        library_name: full_summary.library.name,
                        available: full_summary.library.available,
                        folder_count: full_summary.library.folder_count,
                        image_count: full_summary.library.image_count,
                        scan_duration_ms: full_summary.scan_duration_ms,
                        changed,
                        migrated_metadata_count: full_summary.migrated_metadata_count,
                    },
                );
            }
        });
    }

    Ok(Some(summary))
}

#[tauri::command]
async fn remove_library(
    catalog: State<'_, Arc<CatalogService>>,
    watcher: State<'_, Arc<LibraryWatcher>>,
    library_id: String,
) -> Result<Vec<LibrarySummary>, String> {
    let service = Arc::clone(&catalog);
    let res = tauri::async_runtime::spawn_blocking(move || service.remove_library(&library_id))
        .await
        .map_err(|e| format!("remove library task failed: {e}"))??;
    watcher.sync_roots(catalog.list_library_roots());
    Ok(res)
}

#[tauri::command]
async fn rescan_library(
    app: AppHandle,
    catalog: State<'_, Arc<CatalogService>>,
    library_id: String,
) -> Result<LibraryScanSummary, String> {
    let service = Arc::clone(&catalog);
    let progress_app = app.clone();
    let (summary, changed) = tauri::async_runtime::spawn_blocking(move || {
        service.rescan_library_with_progress(&library_id, move |progress| {
            let _ = progress_app.emit("scan-progress", progress);
        })
    })
    .await
    .map_err(|e| format!("library rescan task failed: {e}"))??;

    let _ = app.emit(
        "scan-done",
        ScanDoneEvent {
            library_id: summary.library.id.clone(),
            library_name: summary.library.name.clone(),
            available: summary.library.available,
            folder_count: summary.library.folder_count,
            image_count: summary.library.image_count,
            scan_duration_ms: summary.scan_duration_ms,
            changed,
            migrated_metadata_count: summary.migrated_metadata_count,
        },
    );

    Ok(summary)
}

#[tauri::command]
async fn list_library_folders(
    catalog: State<'_, Arc<CatalogService>>,
    library_id: String,
) -> Result<Vec<FolderEntry>, String> {
    let service = Arc::clone(&catalog);
    tauri::async_runtime::spawn_blocking(move || service.list_library_folders(&library_id))
        .await
        .map_err(|e| format!("list library folders task failed: {e}"))?
}

#[tauri::command]
async fn list_folder_images(
    app: AppHandle,
    catalog: State<'_, Arc<CatalogService>>,
    folder_id: String,
) -> Result<Vec<ImageEntry>, String> {
    let service = Arc::clone(&catalog);
    let fid = folder_id.clone();
    let (images, needs_enrichment) =
        tauri::async_runtime::spawn_blocking(move || service.list_folder_images_snapshot(&fid))
            .await
            .map_err(|e| format!("folder images task failed: {e}"))??;

    if needs_enrichment {
        let bg_service = Arc::clone(&catalog);
        let bg_app = app.clone();
        tauri::async_runtime::spawn_blocking(move || {
            bg_service.enrich_folder_images_in_background(&folder_id, |event| {
                let _ = bg_app.emit("folder-images-updated", event);
            });
        });
    }

    Ok(images)
}

#[tauri::command]
async fn search_global_images(
    catalog: State<'_, Arc<CatalogService>>,
    query: String,
    limit: Option<usize>,
) -> Result<Vec<ImageSearchHit>, String> {
    let service = Arc::clone(&catalog);
    let max_hits = limit.unwrap_or(20);
    tauri::async_runtime::spawn_blocking(move || service.search_global_images(&query, max_hits))
        .await
        .map_err(|e| format!("global image search task failed: {e}"))
}

#[tauri::command]
fn list_reading_progress(
    metadata: State<'_, Arc<MetadataStore>>,
) -> HashMap<String, ReadingProgress> {
    metadata.list_reading_progress()
}

#[tauri::command]
async fn update_reading_progress(
    metadata: State<'_, Arc<MetadataStore>>,
    folder_id: String,
    page_index: usize,
    total_pages: usize,
) -> Result<ReadingProgress, String> {
    let store = Arc::clone(&metadata);
    tauri::async_runtime::spawn_blocking(move || {
        store.update_progress(&folder_id, page_index, total_pages)
    })
    .await
    .map_err(|e| format!("update reading progress task failed: {e}"))?
}

#[tauri::command]
async fn set_folder_read_status(
    metadata: State<'_, Arc<MetadataStore>>,
    folder_id: String,
    total_pages: usize,
    read: bool,
) -> Result<Option<ReadingProgress>, String> {
    let store = Arc::clone(&metadata);
    tauri::async_runtime::spawn_blocking(move || {
        store.set_read_status(&folder_id, total_pages, read)
    })
    .await
    .map_err(|e| format!("set read status task failed: {e}"))?
}

#[tauri::command]
fn list_favorite_folders(metadata: State<'_, Arc<MetadataStore>>) -> Vec<String> {
    metadata.list_favorite_folder_ids()
}

#[tauri::command]
async fn set_folder_favorite(
    metadata: State<'_, Arc<MetadataStore>>,
    folder_id: String,
    favorite: bool,
) -> Result<bool, String> {
    let store = Arc::clone(&metadata);
    tauri::async_runtime::spawn_blocking(move || {
        store
            .set_favorite(&folder_id, favorite)
            .map(|meta| meta.favorite)
    })
    .await
    .map_err(|e| format!("set favorite task failed: {e}"))?
}

#[tauri::command]
async fn list_folder_metadata(
    metadata: State<'_, Arc<MetadataStore>>,
) -> Result<HashMap<String, FolderMetadata>, String> {
    let store = Arc::clone(&metadata);
    tauri::async_runtime::spawn_blocking(move || store.list_all_metadata())
        .await
        .map_err(|e| format!("list folder metadata task failed: {e}"))
}

#[tauri::command]
async fn set_folder_tags(
    metadata: State<'_, Arc<MetadataStore>>,
    folder_id: String,
    tags: Vec<String>,
) -> Result<FolderMetadata, String> {
    let store = Arc::clone(&metadata);
    tauri::async_runtime::spawn_blocking(move || store.set_tags(&folder_id, tags))
        .await
        .map_err(|e| format!("set tags task failed: {e}"))?
}

#[tauri::command]
async fn set_folder_rating(
    metadata: State<'_, Arc<MetadataStore>>,
    folder_id: String,
    rating: Option<u8>,
) -> Result<FolderMetadata, String> {
    let store = Arc::clone(&metadata);
    tauri::async_runtime::spawn_blocking(move || store.set_rating(&folder_id, rating))
        .await
        .map_err(|e| format!("set rating task failed: {e}"))?
}

#[tauri::command]
async fn set_folder_custom_cover(
    metadata: State<'_, Arc<MetadataStore>>,
    folder_id: String,
    image_id: Option<String>,
) -> Result<FolderMetadata, String> {
    let store = Arc::clone(&metadata);
    tauri::async_runtime::spawn_blocking(move || store.set_custom_cover(&folder_id, image_id))
        .await
        .map_err(|e| format!("set custom cover task failed: {e}"))?
}

#[tauri::command]
async fn set_folder_reading_preferences(
    metadata: State<'_, Arc<MetadataStore>>,
    folder_id: String,
    preferences: Option<SeriesReadingPreferences>,
) -> Result<FolderMetadata, String> {
    let store = Arc::clone(&metadata);
    tauri::async_runtime::spawn_blocking(move || {
        store.set_reading_preferences(&folder_id, preferences)
    })
    .await
    .map_err(|e| format!("set reading preferences task failed: {e}"))?
}

#[tauri::command]
fn list_tag_colors(metadata: State<'_, Arc<MetadataStore>>) -> HashMap<String, String> {
    metadata
        .get_preference("tagColors")
        .and_then(|val| serde_json::from_value::<HashMap<String, String>>(val).ok())
        .unwrap_or_default()
}

#[tauri::command]
fn get_reading_queue(metadata: State<'_, Arc<MetadataStore>>) -> Vec<String> {
    metadata
        .get_preference("readingQueue")
        .and_then(|val| serde_json::from_value::<Vec<String>>(val).ok())
        .unwrap_or_default()
}

#[tauri::command]
async fn set_reading_queue(
    metadata: State<'_, Arc<MetadataStore>>,
    folder_ids: Vec<String>,
) -> Result<Vec<String>, String> {
    let store = Arc::clone(&metadata);
    tauri::async_runtime::spawn_blocking(move || {
        const MAX_QUEUE_ITEMS: usize = 500;
        const MAX_ID_BYTES: usize = 128;

        let mut cleaned: Vec<String> = Vec::with_capacity(folder_ids.len().min(MAX_QUEUE_ITEMS));
        for raw_id in folder_ids {
            let trimmed = raw_id.trim();
            if trimmed.is_empty()
                || trimmed.len() > MAX_ID_BYTES
                || trimmed.bytes().any(|b| b.is_ascii_control())
            {
                continue;
            }
            let id = trimmed.to_string();
            if !cleaned.contains(&id) {
                cleaned.push(id);
                if cleaned.len() >= MAX_QUEUE_ITEMS {
                    break;
                }
            }
        }
        let value = serde_json::to_value(&cleaned)
            .map_err(|e| format!("failed to serialize reading queue: {e}"))?;
        store.set_preference("readingQueue", value)?;
        Ok(cleaned)
    })
    .await
    .map_err(|e| format!("set reading queue task failed: {e}"))?
}

#[tauri::command]
async fn set_tag_color(
    metadata: State<'_, Arc<MetadataStore>>,
    tag: String,
    color: String,
) -> Result<HashMap<String, String>, String> {
    let store = Arc::clone(&metadata);
    tauri::async_runtime::spawn_blocking(move || {
        const MAX_TAG_LEN_CHARS: usize = 48;
        const MAX_COLOR_LEN_CHARS: usize = 24;
        const MAX_TAG_COLORS: usize = 256;

        let clean_tag: String = tag.trim().chars().take(MAX_TAG_LEN_CHARS).collect();
        if clean_tag.is_empty() {
            return Err("tag name cannot be empty".to_string());
        }
        let clean_color = color.trim().to_string();
        if clean_color.is_empty()
            || clean_color.len() > MAX_COLOR_LEN_CHARS
            || !clean_color
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'#' || b == b'-')
        {
            return Err("invalid tag color value".to_string());
        }
        let mut colors = store
            .get_preference("tagColors")
            .and_then(|val| serde_json::from_value::<HashMap<String, String>>(val).ok())
            .unwrap_or_default();
        if !colors.contains_key(&clean_tag) && colors.len() >= MAX_TAG_COLORS {
            return Err(format!(
                "tag color table limit reached ({MAX_TAG_COLORS} entries)"
            ));
        }
        colors.insert(clean_tag, clean_color);
        let json_val = serde_json::to_value(&colors)
            .map_err(|e| format!("failed to serialize tag colors: {e}"))?;
        store.set_preference("tagColors", json_val)?;
        Ok(colors)
    })
    .await
    .map_err(|e| format!("set tag color task failed: {e}"))?
}

#[tauri::command]
async fn detect_image_margins(
    catalog: State<'_, Arc<CatalogService>>,
    image_id: String,
) -> Result<MarginCropRect, String> {
    let service = Arc::clone(&catalog);
    tauri::async_runtime::spawn_blocking(move || service.detect_image_margins(&image_id))
        .await
        .map_err(|e| format!("margin detection task failed: {e}"))?
}

#[tauri::command]
fn list_bookmarks(metadata: State<'_, Arc<MetadataStore>>) -> Vec<PageBookmark> {
    metadata.list_bookmarks()
}

#[tauri::command]
async fn upsert_bookmark(
    metadata: State<'_, Arc<MetadataStore>>,
    bookmark: PageBookmark,
) -> Result<PageBookmark, String> {
    let store = Arc::clone(&metadata);
    tauri::async_runtime::spawn_blocking(move || store.upsert_bookmark(bookmark))
        .await
        .map_err(|e| format!("upsert bookmark task failed: {e}"))?
}

#[tauri::command]
async fn remove_bookmark(
    metadata: State<'_, Arc<MetadataStore>>,
    folder_id: String,
    page_index: usize,
) -> Result<bool, String> {
    let store = Arc::clone(&metadata);
    tauri::async_runtime::spawn_blocking(move || store.remove_bookmark(&folder_id, page_index))
        .await
        .map_err(|e| format!("remove bookmark task failed: {e}"))?
}

#[tauri::command]
async fn rename_folder(
    catalog: State<'_, Arc<CatalogService>>,
    folder_id: String,
    new_name: String,
) -> Result<FolderOpResult, String> {
    let service = Arc::clone(&catalog);
    tauri::async_runtime::spawn_blocking(move || service.rename_folder(&folder_id, &new_name))
        .await
        .map_err(|e| format!("rename folder task failed: {e}"))?
}

#[tauri::command]
async fn trash_folder(
    catalog: State<'_, Arc<CatalogService>>,
    folder_id: String,
) -> Result<FolderOpResult, String> {
    let service = Arc::clone(&catalog);
    tauri::async_runtime::spawn_blocking(move || service.trash_folder(&folder_id))
        .await
        .map_err(|e| format!("trash folder task failed: {e}"))?
}

#[tauri::command]
async fn trash_images(
    catalog: State<'_, Arc<CatalogService>>,
    image_ids: Vec<String>,
) -> Result<FolderOpResult, String> {
    let service = Arc::clone(&catalog);
    tauri::async_runtime::spawn_blocking(move || service.trash_images(&image_ids))
        .await
        .map_err(|e| format!("trash images task failed: {e}"))?
}

#[tauri::command]
async fn copy_or_move_folder(
    app: AppHandle,
    catalog: State<'_, Arc<CatalogService>>,
    source_folder_id: String,
    target_folder_id: String,
    mode: String,
    conflict_policy: String,
) -> Result<FolderOpResult, String> {
    let op_mode = FolderOpMode::parse(&mode)?;
    let policy = ConflictPolicy::parse(&conflict_policy)?;
    let service = Arc::clone(&catalog);
    tauri::async_runtime::spawn_blocking(move || {
        service.copy_or_move_folder(
            &source_folder_id,
            &target_folder_id,
            op_mode,
            policy,
            |progress| {
                let _ = app.emit("folder-op-progress", progress);
            },
        )
    })
    .await
    .map_err(|e| format!("folder copy/move task failed: {e}"))?
}

#[tauri::command]
async fn export_folder_via_dialog(
    app: AppHandle,
    catalog: State<'_, Arc<CatalogService>>,
    source_folder_id: String,
    mode: String,
    conflict_policy: String,
) -> Result<Option<FolderOpResult>, String> {
    let op_mode = FolderOpMode::parse(&mode)?;
    let policy = ConflictPolicy::parse(&conflict_policy)?;
    let service = Arc::clone(&catalog);
    tauri::async_runtime::spawn_blocking(move || {
        service.export_folder_via_dialog(&source_folder_id, op_mode, policy, |progress| {
            let _ = app.emit("folder-op-progress", progress);
        })
    })
    .await
    .map_err(|e| format!("folder export task failed: {e}"))?
}

#[tauri::command]
fn get_quick_copy_destination(settings: State<'_, Arc<SettingsStore>>) -> Option<String> {
    settings.quick_copy_display()
}

#[tauri::command]
async fn pick_quick_copy_destination(
    catalog: State<'_, Arc<CatalogService>>,
    settings: State<'_, Arc<SettingsStore>>,
) -> Result<Option<String>, String> {
    let service = Arc::clone(&catalog);
    let picked = tauri::async_runtime::spawn_blocking(move || service.pick_quick_copy_folder())
        .await
        .map_err(|e| format!("pick quick copy folder task failed: {e}"))?;
    match picked {
        Some(dir) => settings.set_quick_copy_destination(Some(dir)),
        None => Ok(settings.quick_copy_display()),
    }
}

#[tauri::command]
fn clear_quick_copy_destination(settings: State<'_, Arc<SettingsStore>>) -> Result<(), String> {
    settings.set_quick_copy_destination(None).map(|_| ())
}

#[tauri::command]
async fn quick_copy_folder(
    catalog: State<'_, Arc<CatalogService>>,
    settings: State<'_, Arc<SettingsStore>>,
    folder_id: String,
    allow_duplicate: Option<bool>,
) -> Result<FolderOpResult, String> {
    let dest = settings.quick_copy_destination().ok_or_else(|| {
        "Aucun dossier de copie rapide configuré. Définis-en un dans Paramètres → Application."
            .to_string()
    })?;
    let service = Arc::clone(&catalog);
    let allow_dup = allow_duplicate.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || {
        service.quick_copy_folder_with_options(&folder_id, &dest, allow_dup)
    })
    .await
    .map_err(|e| format!("quick copy folder task failed: {e}"))?
}

#[tauri::command]
async fn quick_copy_image(
    catalog: State<'_, Arc<CatalogService>>,
    settings: State<'_, Arc<SettingsStore>>,
    image_id: String,
) -> Result<FolderOpResult, String> {
    let dest = settings.quick_copy_destination().ok_or_else(|| {
        "Aucun dossier de copie rapide configuré. Définis-en un dans Paramètres → Application."
            .to_string()
    })?;
    let service = Arc::clone(&catalog);
    tauri::async_runtime::spawn_blocking(move || service.quick_copy_image(&image_id, &dest))
        .await
        .map_err(|e| format!("quick copy image task failed: {e}"))?
}

#[tauri::command]
async fn check_for_update() -> Result<UpdateInfo, String> {
    tauri::async_runtime::spawn_blocking(updater::check_for_update)
        .await
        .map_err(|e| format!("update check task failed: {e}"))?
}

#[tauri::command]
fn get_app_settings(settings: State<'_, Arc<SettingsStore>>) -> AppSettings {
    settings.get()
}

#[tauri::command]
async fn update_app_settings(
    settings_store: State<'_, Arc<SettingsStore>>,
    catalog: State<'_, Arc<CatalogService>>,
    watcher: State<'_, Arc<LibraryWatcher>>,
    settings: AppSettings,
) -> Result<AppSettings, String> {
    let saved = settings_store.update(settings)?;
    let max_bytes = saved.max_thumb_cache_bytes();
    let watch_enabled = saved.watch_libraries;
    let service = Arc::clone(&catalog);
    let watcher_ref = Arc::clone(&watcher);
    tauri::async_runtime::spawn_blocking(move || {
        service.set_max_thumb_cache_bytes(max_bytes);
        watcher_ref.set_enabled(watch_enabled, service.list_library_roots());
    })
    .await
    .map_err(|e| format!("apply cache budget task failed: {e}"))?;
    Ok(saved)
}

#[tauri::command]
async fn reset_app_settings(
    settings_store: State<'_, Arc<SettingsStore>>,
    catalog: State<'_, Arc<CatalogService>>,
    watcher: State<'_, Arc<LibraryWatcher>>,
) -> Result<AppSettings, String> {
    let saved = settings_store.reset()?;
    let max_bytes = saved.max_thumb_cache_bytes();
    let watch_enabled = saved.watch_libraries;
    let service = Arc::clone(&catalog);
    let watcher_ref = Arc::clone(&watcher);
    tauri::async_runtime::spawn_blocking(move || {
        service.set_max_thumb_cache_bytes(max_bytes);
        watcher_ref.set_enabled(watch_enabled, service.list_library_roots());
    })
    .await
    .map_err(|e| format!("apply cache budget task failed: {e}"))?;
    Ok(saved)
}

#[tauri::command]
async fn get_thumbnail_cache_stats(
    catalog: State<'_, Arc<CatalogService>>,
) -> Result<ThumbnailCacheStats, String> {
    let service = Arc::clone(&catalog);
    tauri::async_runtime::spawn_blocking(move || service.thumbnail_cache_stats())
        .await
        .map_err(|e| format!("thumbnail cache stats task failed: {e}"))
}

#[tauri::command]
async fn clear_thumbnail_cache(catalog: State<'_, Arc<CatalogService>>) -> Result<u64, String> {
    let service = Arc::clone(&catalog);
    tauri::async_runtime::spawn_blocking(move || service.clear_thumbnail_cache())
        .await
        .map_err(|e| format!("clear thumbnail cache task failed: {e}"))?
}

fn capture_webview_geometry(window: &tauri::WebviewWindow) -> Option<WindowGeometry> {
    let pos = window.outer_position().ok()?;
    let size = window.inner_size().ok()?;
    let maximized = window.is_maximized().unwrap_or(false);
    Some(WindowGeometry {
        x: pos.x,
        y: pos.y,
        width: size.width,
        height: size.height,
        maximized,
    })
}

fn capture_window_geometry(window: &tauri::Window) -> Option<WindowGeometry> {
    let pos = window.outer_position().ok()?;
    let size = window.inner_size().ok()?;
    let maximized = window.is_maximized().unwrap_or(false);
    Some(WindowGeometry {
        x: pos.x,
        y: pos.y,
        width: size.width,
        height: size.height,
        maximized,
    })
}

fn apply_webview_geometry(window: &tauri::WebviewWindow, geom: WindowGeometry) {
    let monitors: Vec<MonitorRect> = window
        .available_monitors()
        .unwrap_or_default()
        .into_iter()
        .map(|m| MonitorRect {
            x: m.position().x,
            y: m.position().y,
            width: m.size().width,
            height: m.size().height,
        })
        .collect();
    let Some(valid) = validate_geometry_for_monitors(geom, &monitors) else {
        return;
    };
    let _ = window.unmaximize();
    let _ = window.set_size(PhysicalSize::new(valid.width, valid.height));
    let _ = window.set_position(PhysicalPosition::new(valid.x, valid.y));
    if valid.maximized {
        let _ = window.maximize();
    }
}

#[tauri::command]
fn set_window_fullscreen(
    window: tauri::WebviewWindow,
    window_state: State<'_, Arc<WindowStateStore>>,
    enabled: bool,
) -> Result<bool, String> {
    let currently_fullscreen = window.is_fullscreen().unwrap_or(false);
    if enabled {
        if !currently_fullscreen && let Some(geom) = capture_webview_geometry(&window) {
            window_state.capture_pre_fullscreen(geom);
        }
        window
            .set_fullscreen(true)
            .map_err(|e| format!("failed to enter fullscreen: {e}"))?;
    } else {
        window
            .set_fullscreen(false)
            .map_err(|e| format!("failed to exit fullscreen: {e}"))?;
        if let Some(prev) = window_state.take_pre_fullscreen() {
            apply_webview_geometry(&window, prev);
        }
    }
    Ok(window.is_fullscreen().unwrap_or(enabled))
}

#[tauri::command]
async fn install_latest_update(app: AppHandle) -> Result<UpdateInfo, String> {
    let data_dir = app
        .path()
        .app_local_data_dir()
        .map_err(|e| format!("failed to resolve local data directory: {e}"))?;
    let progress_app = app.clone();
    let info = tauri::async_runtime::spawn_blocking(move || {
        updater::download_and_launch_update_with_progress(&data_dir, move |progress| {
            let _ = progress_app.emit("update-progress", progress);
        })
    })
    .await
    .map_err(|e| format!("update install task failed: {e}"))??;

    let app_handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(400));
        app_handle.exit(0);
    });

    Ok(info)
}

struct PendingExternalOpen(Mutex<Option<ExternalOpenEvent>>);

#[tauri::command]
fn take_pending_external_open(
    pending: State<'_, Arc<PendingExternalOpen>>,
) -> Option<ExternalOpenEvent> {
    pending.0.lock().ok().and_then(|mut slot| slot.take())
}

#[tauri::command]
async fn promote_temporary_session(
    catalog: State<'_, Arc<CatalogService>>,
    watcher: State<'_, Arc<LibraryWatcher>>,
) -> Result<Option<LibraryScanSummary>, String> {
    let service = Arc::clone(&catalog);
    let result = tauri::async_runtime::spawn_blocking(move || service.promote_temporary_session())
        .await
        .map_err(|e| sanitize_ipc_error("promote temporary session task failed", &e.to_string()))?
        .map_err(|e| sanitize_ipc_error("promote temporary session", &e))?;
    if result.is_some() {
        watcher.sync_roots(catalog.list_library_roots());
    }
    Ok(result)
}

#[tauri::command]
async fn dismiss_temporary_session(catalog: State<'_, Arc<CatalogService>>) -> Result<(), String> {
    let service = Arc::clone(&catalog);
    tauri::async_runtime::spawn_blocking(move || service.dismiss_temporary_session())
        .await
        .map_err(|e| format!("dismiss temporary session task failed: {e}"))
}

#[tauri::command]
async fn cancel_pending_views(
    catalog: State<'_, Arc<CatalogService>>,
    keep_image_ids: Vec<String>,
) -> Result<usize, String> {
    const MAX_KEEP_IMAGE_IDS: usize = 512;
    let service = Arc::clone(&catalog);
    tauri::async_runtime::spawn_blocking(move || {
        let bounded = if keep_image_ids.len() > MAX_KEEP_IMAGE_IDS {
            &keep_image_ids[..MAX_KEEP_IMAGE_IDS]
        } else {
            &keep_image_ids
        };
        service.thumb_queue().cancel_pending_views_except(bounded)
    })
    .await
    .map_err(|e| format!("cancel pending views task failed: {e}"))
}

#[tauri::command]
async fn cancel_pending_thumbs(
    catalog: State<'_, Arc<CatalogService>>,
    keep_image_ids: Vec<String>,
) -> Result<usize, String> {
    const MAX_KEEP_IMAGE_IDS: usize = 512;
    let service = Arc::clone(&catalog);
    tauri::async_runtime::spawn_blocking(move || {
        let bounded = if keep_image_ids.len() > MAX_KEEP_IMAGE_IDS {
            &keep_image_ids[..MAX_KEEP_IMAGE_IDS]
        } else {
            &keep_image_ids
        };
        service.thumb_queue().cancel_pending_thumbs_except(bounded)
    })
    .await
    .map_err(|e| format!("cancel pending thumbs task failed: {e}"))
}

#[tauri::command]
async fn warm_folder_thumbnails(
    catalog: State<'_, Arc<CatalogService>>,
    folder_id: String,
    max_count: Option<usize>,
) -> Result<usize, String> {
    let service = Arc::clone(&catalog);
    tauri::async_runtime::spawn_blocking(move || {
        service.warm_folder_thumbnails(&folder_id, max_count.unwrap_or(64))
    })
    .await
    .map_err(|e| format!("warm folder thumbnails task failed: {e}"))?
}

#[tauri::command]
async fn get_folder_comic_info(
    catalog: State<'_, Arc<CatalogService>>,
    folder_id: String,
) -> Result<Option<ComicInfo>, String> {
    let service = Arc::clone(&catalog);
    tauri::async_runtime::spawn_blocking(move || service.get_folder_comic_info(&folder_id))
        .await
        .map_err(|e| sanitize_ipc_error("get folder comic info task failed", &e.to_string()))
}

#[tauri::command]
fn get_metadata_load_warning(
    metadata: State<'_, Arc<MetadataStore>>,
) -> Option<MetadataLoadWarning> {
    metadata.load_warning()
}

#[tauri::command]
async fn restore_latest_metadata_backup(
    metadata: State<'_, Arc<MetadataStore>>,
) -> Result<BackupSummary, String> {
    let store = Arc::clone(&metadata);
    tauri::async_runtime::spawn_blocking(move || store.restore_latest_rolling_backup())
        .await
        .map_err(|e| format!("restore metadata backup task failed: {e}"))?
}

#[tauri::command]
fn dismiss_metadata_load_warning(metadata: State<'_, Arc<MetadataStore>>) {
    metadata.dismiss_load_warning();
}

#[tauri::command]
async fn export_reading_data_via_dialog(
    metadata: State<'_, Arc<MetadataStore>>,
) -> Result<Option<BackupSummary>, String> {
    let store = Arc::clone(&metadata);
    tauri::async_runtime::spawn_blocking(move || {
        let Some(destination) = rfd::FileDialog::new()
            .set_file_name("shiori-backup.json")
            .add_filter("Sauvegarde Shiori", &["json"])
            .save_file()
        else {
            return Ok(None);
        };
        store.export_backup_to_path(&destination).map(Some)
    })
    .await
    .map_err(|e| sanitize_ipc_error("export reading data task failed", &e.to_string()))?
    .map_err(|e| sanitize_ipc_error("export reading data", &e))
}

#[tauri::command]
async fn import_reading_data_via_dialog(
    metadata: State<'_, Arc<MetadataStore>>,
) -> Result<Option<BackupSummary>, String> {
    let store = Arc::clone(&metadata);
    tauri::async_runtime::spawn_blocking(move || {
        let Some(source) = rfd::FileDialog::new()
            .add_filter("Sauvegarde Shiori", &["json"])
            .pick_file()
        else {
            return Ok(None);
        };
        store.import_backup_from_path(&source).map(Some)
    })
    .await
    .map_err(|e| sanitize_ipc_error("import reading data task failed", &e.to_string()))?
    .map_err(|e| sanitize_ipc_error("import reading data", &e))
}

#[tauri::command]
async fn find_duplicate_folders(
    library_id: Option<String>,
    catalog: State<'_, Arc<CatalogService>>,
) -> Result<Vec<DuplicateGroup>, String> {
    let service = Arc::clone(&catalog);
    tauri::async_runtime::spawn_blocking(move || {
        service.find_duplicate_folders(library_id.as_deref())
    })
    .await
    .map_err(|e| sanitize_ipc_error("duplicate scan task failed", &e.to_string()))
}

#[tauri::command]
async fn convert_folder_to_cbz_via_dialog(
    folder_id: String,
    catalog: State<'_, Arc<CatalogService>>,
) -> Result<Option<FolderOpResult>, String> {
    let service = Arc::clone(&catalog);
    tauri::async_runtime::spawn_blocking(move || {
        service.convert_folder_to_cbz_via_dialog(&folder_id)
    })
    .await
    .map_err(|e| sanitize_ipc_error("convert to cbz task failed", &e.to_string()))?
    .map_err(|e| sanitize_ipc_error("convert to cbz", &e))
}

#[tauri::command]
async fn extract_archive_folder_via_dialog(
    folder_id: String,
    catalog: State<'_, Arc<CatalogService>>,
) -> Result<Option<FolderOpResult>, String> {
    let service = Arc::clone(&catalog);
    tauri::async_runtime::spawn_blocking(move || {
        service.extract_archive_folder_via_dialog(&folder_id)
    })
    .await
    .map_err(|e| sanitize_ipc_error("extract archive task failed", &e.to_string()))?
    .map_err(|e| sanitize_ipc_error("extract archive", &e))
}

fn dispatch_external_open_arg(app: &AppHandle, raw_arg: String) {
    let Ok(target) = validate_external_open_arg(&raw_arg) else {
        return;
    };
    let Some(catalog) = app.try_state::<Arc<CatalogService>>() else {
        return;
    };
    let service = Arc::clone(&catalog);
    let emit_app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if let Ok(event) = service.open_external_target(&target) {
            let _ = emit_app.emit("external-open", event);
        }
    });
}

/// Starts the Tauri application runtime.
///
/// # Panics
///
/// Panics if the Tauri context, local data directory, or window runtime fails to initialize.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    cpu_budget::init_background_rayon_pool();
    let context = tauri::generate_context!();

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            if let Some(main_window) = app.get_webview_window("main") {
                let _ = main_window.unminimize();
                let _ = main_window.show();
                let _ = main_window.set_focus();
            }
            if let Some(raw_arg) = extract_first_cli_arg(&args) {
                dispatch_external_open_arg(app, raw_arg);
            }
        }))
        .setup(|app| {
            let data_dir = app
                .path()
                .app_local_data_dir()
                .expect("failed to resolve app local data directory");
            let settings = Arc::new(
                SettingsStore::new(&data_dir).expect("failed to initialize settings store"),
            );
            let window_state = Arc::new(
                WindowStateStore::new(&data_dir).expect("failed to initialize window state store"),
            );
            if let Some(main_window) = app.get_webview_window("main")
                && let Some(saved_geom) = window_state.saved_geometry()
            {
                apply_webview_geometry(&main_window, saved_geom);
            }
            let initial_settings = settings.get();
            let max_thumb_cache_bytes = initial_settings.max_thumb_cache_bytes();
            let watch_enabled = initial_settings.watch_libraries;
            let metadata = Arc::new(
                MetadataStore::new(&data_dir).expect("failed to initialize metadata store"),
            );
            let catalog = Arc::new(
                CatalogService::new_deferred(data_dir, Box::new(NativeFolderPicker))
                    .expect("failed to initialize Shiori catalog")
                    .with_metadata_store(Arc::clone(&metadata))
                    .with_max_thumb_cache_bytes(max_thumb_cache_bytes),
            );
            let watch_handle = app.handle().clone();
            let status_handle = app.handle().clone();
            let watcher = Arc::new(LibraryWatcher::start(
                Arc::clone(&catalog),
                watch_enabled,
                move |event| {
                    let _ = watch_handle.emit("library-changed", event);
                },
            ));
            watcher.set_status_callback(move |status| {
                let _ = status_handle.emit("watcher-status", status);
            });
            // Run initial watcher root registration off the setup thread so slow/offline
            // network drives never delay window appearance (SHI-153).
            {
                let bg_watcher = Arc::clone(&watcher);
                let bg_catalog = Arc::clone(&catalog);
                tauri::async_runtime::spawn_blocking(move || {
                    bg_watcher.sync_roots(bg_catalog.list_library_roots());
                });
            }
            let pending_external = Arc::new(PendingExternalOpen(Mutex::new(None)));
            let startup_cli_arg = extract_first_cli_arg(std::env::args());
            app.manage(settings);
            app.manage(window_state);
            app.manage(metadata);
            app.manage(watcher);
            app.manage(Arc::clone(&pending_external));
            app.manage(Arc::clone(&catalog));

            if let Some(raw_arg) = startup_cli_arg {
                let ext_catalog = Arc::clone(&catalog);
                let ext_pending = Arc::clone(&pending_external);
                let ext_app = app.handle().clone();
                tauri::async_runtime::spawn_blocking(move || {
                    if let Ok(target) = validate_external_open_arg(&raw_arg)
                        && let Ok(event) = ext_catalog.open_external_target(&target)
                    {
                        if let Ok(mut slot) = ext_pending.0.lock() {
                            *slot = Some(event.clone());
                        }
                        let _ = ext_app.emit("external-open", event);
                    }
                });
            }

            let bg_handle = app.handle().clone();
            tauri::async_runtime::spawn_blocking(move || {
                catalog.hydrate_persisted_indexes(|done| {
                    let _ = bg_handle.emit("scan-done", done);
                });
                catalog.scan_all_libraries_in_background(
                    |progress| {
                        let _ = bg_handle.emit("scan-progress", progress);
                    },
                    |done| {
                        let _ = bg_handle.emit("scan-done", done);
                    },
                );
            });

            Ok(())
        })
        .on_window_event(|window, event| {
            if let Some(store) = window.app_handle().try_state::<Arc<WindowStateStore>>() {
                match event {
                    WindowEvent::Moved(_) | WindowEvent::Resized(_) => {
                        let is_fs = window.is_fullscreen().unwrap_or(false);
                        let is_min = window.is_minimized().unwrap_or(false);
                        if !is_fs
                            && !is_min
                            && let Some(geom) = capture_window_geometry(window)
                        {
                            store.record_geometry(geom);
                        }
                    }
                    WindowEvent::CloseRequested { .. } | WindowEvent::Destroyed => {
                        let is_fs = window.is_fullscreen().unwrap_or(false);
                        let is_min = window.is_minimized().unwrap_or(false);
                        if !is_fs
                            && !is_min
                            && let Some(geom) = capture_window_geometry(window)
                        {
                            store.record_geometry(geom);
                        }
                        let _ = store.flush();
                        if let Some(meta) = window.app_handle().try_state::<Arc<MetadataStore>>() {
                            let _ = meta.flush();
                        }
                        if let Some(cat) = window.app_handle().try_state::<Arc<CatalogService>>() {
                            cat.flush_dirty_indexes();
                        }
                    }
                    WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) => {
                        if let Some(first_path) = paths.first() {
                            dispatch_external_open_arg(
                                window.app_handle(),
                                first_path.to_string_lossy().into_owned(),
                            );
                        }
                    }
                    _ => {}
                }
            }
        })
        .register_asynchronous_uri_scheme_protocol("shiori", |ctx, request, responder| {
            let Some(catalog) = ctx.app_handle().try_state::<Arc<CatalogService>>() else {
                let fallback = Response::builder()
                    .status(StatusCode::SERVICE_UNAVAILABLE)
                    .body(b"catalog unavailable".to_vec())
                    .expect("fallback response");
                responder.respond(fallback);
                return;
            };
            let service = Arc::clone(&catalog);
            let path_and_query = request
                .uri()
                .path_and_query()
                .map_or_else(|| request.uri().path().to_string(), ToString::to_string);
            let if_none_match = request
                .headers()
                .get(header::IF_NONE_MATCH)
                .and_then(|v| v.to_str().ok())
                .map(ToOwned::to_owned);
            let range = request
                .headers()
                .get(header::RANGE)
                .and_then(|v| v.to_str().ok())
                .map(ToOwned::to_owned);
            let origin = request
                .headers()
                .get(header::ORIGIN)
                .and_then(|v| v.to_str().ok())
                .map(ToOwned::to_owned);

            tauri::async_runtime::spawn_blocking(move || {
                let out = handle_protocol_request_with_headers(
                    &service,
                    ProtocolRequest {
                        path_and_query: &path_and_query,
                        if_none_match: if_none_match.as_deref(),
                        range: range.as_deref(),
                    },
                );
                let status =
                    StatusCode::from_u16(out.status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
                let mut builder = Response::builder()
                    .status(status)
                    .header(header::CONTENT_TYPE, out.content_type)
                    .header(header::CACHE_CONTROL, out.cache_control)
                    .header(header::CONTENT_LENGTH, out.content_length.to_string())
                    .header(
                        header::X_CONTENT_TYPE_OPTIONS,
                        X_CONTENT_TYPE_OPTIONS_NOSNIFF,
                    )
                    .header(header::VARY, "Origin");
                if let Some(allowed_origin) = resolve_allowed_cors_origin(origin.as_deref()) {
                    builder = builder.header(header::ACCESS_CONTROL_ALLOW_ORIGIN, allowed_origin);
                }
                if let Some(etag) = out.etag {
                    builder = builder.header(header::ETAG, etag);
                }
                if let Some(accept_ranges) = out.accept_ranges {
                    builder = builder.header(header::ACCEPT_RANGES, accept_ranges);
                }
                if let Some(content_range) = out.content_range {
                    builder = builder.header(header::CONTENT_RANGE, content_range);
                }
                let response = builder
                    .body(out.body)
                    .expect("valid protocol HTTP response");
                responder.respond(response);
            });
        })
        .invoke_handler(tauri::generate_handler![
            get_app_info,
            list_libraries,
            add_library,
            remove_library,
            rescan_library,
            list_library_folders,
            list_folder_images,
            search_global_images,
            list_reading_progress,
            update_reading_progress,
            set_folder_read_status,
            list_favorite_folders,
            set_folder_favorite,
            list_folder_metadata,
            set_folder_tags,
            set_folder_rating,
            set_folder_custom_cover,
            set_folder_reading_preferences,
            get_reading_queue,
            set_reading_queue,
            list_tag_colors,
            set_tag_color,
            detect_image_margins,
            list_bookmarks,
            upsert_bookmark,
            remove_bookmark,
            rename_folder,
            trash_folder,
            trash_images,
            copy_or_move_folder,
            export_folder_via_dialog,
            get_quick_copy_destination,
            pick_quick_copy_destination,
            clear_quick_copy_destination,
            quick_copy_folder,
            quick_copy_image,
            check_for_update,
            install_latest_update,
            get_app_settings,
            update_app_settings,
            reset_app_settings,
            get_thumbnail_cache_stats,
            clear_thumbnail_cache,
            set_window_fullscreen,
            take_pending_external_open,
            promote_temporary_session,
            dismiss_temporary_session,
            cancel_pending_views,
            cancel_pending_thumbs,
            warm_folder_thumbnails,
            get_folder_comic_info,
            get_metadata_load_warning,
            restore_latest_metadata_backup,
            dismiss_metadata_load_warning,
            export_reading_data_via_dialog,
            import_reading_data_via_dialog,
            find_duplicate_folders,
            convert_folder_to_cbz_via_dialog,
            extract_archive_folder_via_dialog,
        ])
        .run(context)
        .expect("error while running Shiori Tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn app_info_exposes_expected_metadata_and_formats() {
        let info = build_app_info();
        assert_eq!(info.name, "Shiori");
        assert_eq!(info.version, env!("CARGO_PKG_VERSION"));
        assert!(info.supported_formats.contains(&"png"));
        assert!(info.supported_formats.contains(&"jpg"));
        assert!(info.supported_formats.contains(&"gif"));
        assert!(info.supported_formats.contains(&"webp"));
        assert!(info.supported_formats.contains(&"avif"));
    }

    #[test]
    fn cors_and_ipc_error_sanitization_enforce_security_hardening() {
        assert_eq!(
            resolve_allowed_cors_origin(Some("http://tauri.localhost")),
            Some("http://tauri.localhost")
        );
        assert_eq!(
            resolve_allowed_cors_origin(Some("https://evil.example")),
            None
        );
        assert_eq!(X_CONTENT_TYPE_OPTIONS_NOSNIFF, "nosniff");

        let sanitized = sanitize_ipc_error(
            "add library",
            r"failed to canonicalize C:\Users\secret\manga: access denied",
        );
        assert!(!sanitized.contains(r"C:\Users"));
        assert!(sanitized.contains("add library"));
    }
}
