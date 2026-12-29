use serde::{Deserialize, Serialize};

pub const SUPPORTED_IMAGE_EXTENSIONS: &[&str] = &["png", "jpg", "jpeg", "webp", "avif", "gif"];

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    pub name: &'static str,
    pub version: &'static str,
    pub supported_formats: Vec<&'static str>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibrarySummary {
    pub id: String,
    pub name: String,
    pub root_display: String,
    pub available: bool,
    pub folder_count: usize,
    pub image_count: usize,
    pub added_at_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderEntry {
    pub id: String,
    pub library_id: String,
    pub parent_id: Option<String>,
    pub name: String,
    pub relative_path: String,
    pub image_count: usize,
    pub subfolder_count: usize,
    pub total_image_count: usize,
    pub cover_image_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cover_version: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub missing_pages: Vec<u32>,
    pub added_at_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageEntry {
    pub id: String,
    pub name: String,
    pub extension: String,
    pub size_bytes: u64,
    pub modified_ms: u64,
    pub is_animated_gif: bool,
    pub width: Option<u32>,
    pub height: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryScanSummary {
    pub library: LibrarySummary,
    pub folders: Vec<FolderEntry>,
    pub scan_duration_ms: u64,
    pub thumbnails_warmed: usize,
    pub migrated_metadata_count: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanProgressEvent {
    pub library_id: String,
    pub library_name: String,
    pub scanned_dirs: usize,
    pub total_dirs: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderLoadProgressEvent {
    pub folder_id: String,
    pub loaded: usize,
    pub total: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageMetadataPatch {
    pub id: String,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub is_animated_gif: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderImagesUpdatedEvent {
    pub folder_id: String,
    pub updates: Vec<ImageMetadataPatch>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanDoneEvent {
    pub library_id: String,
    pub library_name: String,
    pub available: bool,
    pub folder_count: usize,
    pub image_count: usize,
    pub scan_duration_ms: u64,
    pub changed: bool,
    pub migrated_metadata_count: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadingProgress {
    pub folder_id: String,
    pub last_page_index: usize,
    pub total_pages: usize,
    pub completed: bool,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageSearchHit {
    pub image_id: String,
    pub image_name: String,
    pub page_index: usize,
    pub folder_id: String,
    pub folder_name: String,
    pub library_id: String,
    pub library_name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DuplicateItem {
    pub folder_id: String,
    pub library_id: String,
    pub library_name: String,
    pub name: String,
    pub relative_path: String,
    pub image_count: usize,
    pub total_bytes: u64,
    pub is_archive: bool,
    pub cover_image_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DuplicateGroup {
    pub content_hash: String,
    pub image_count: usize,
    pub total_bytes: u64,
    pub items: Vec<DuplicateItem>,
}
