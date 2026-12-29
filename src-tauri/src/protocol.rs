use std::fs::File;
use std::io::{Read, Seek, SeekFrom};

use crate::archives::{ArchiveReadIntent, read_archive_entry_arc, read_archive_entry_bytes};
use crate::catalog::{AccessError, CatalogService};
use crate::thumb_queue::{QueuePriority, ThumbnailQueue};
use crate::thumbnails::{
    MAX_SOURCE_IMAGE_BYTES, ThumbnailSize, cache_stem_for, generate_view_variant_bytes,
    generate_view_variant_from_bytes, get_or_create_thumbnail_from_bytes,
    get_or_create_thumbnail_sized, library_cache_dir, notify_thumbnail_written,
    safe_image_dimensions, safe_image_dimensions_from_bytes, try_read_cached_thumbnail,
};
use crate::view_cache::select_view_width_tier;

pub const CACHE_CONTROL_IMMUTABLE: &str = "private, max-age=31536000, immutable";
pub const CACHE_CONTROL_REVALIDATE: &str = "private, max-age=3600, must-revalidate";
pub const CACHE_CONTROL_NO_STORE: &str = "no-store";
pub const X_CONTENT_TYPE_OPTIONS_NOSNIFF: &str = "nosniff";
/// Maximum file size (4 MiB) for already-compressed lossy images (JPEG/WebP) to be
/// served directly on `/view` without Rust decode/resize/re-encode overhead, provided
/// their width does not exceed 2x the requested tier (SHI-55).
pub const VIEW_DIRECT_LOSSY_MAX_BYTES: u64 = 4 * 1024 * 1024;

/// Decides whether `/view` should serve the original image directly instead of decoding,
/// downscaling, and re-encoding it in Rust (SHI-55).
///
/// - Always serves original if `orig_width <= tier_width`.
/// - For already-compressed lossy formats (`jpg`, `jpeg`, `webp`) of moderate size
///   (`<= 4 MiB` and `<= 2x tier_width`), serving the original directly is ~50x faster
///   than CPU decode+resize+re-encode and avoids generational quality loss.
/// - For lossless/heavy formats (`png`, `bmp`, `tiff`) or giant lossy images, downscales.
#[must_use]
pub fn should_serve_original_on_view_route(
    extension: &str,
    size_bytes: u64,
    orig_width: u32,
    tier_width: u32,
) -> bool {
    if orig_width <= tier_width {
        return true;
    }
    let is_lossy = matches!(extension, "jpg" | "jpeg" | "webp");
    is_lossy
        && size_bytes <= VIEW_DIRECT_LOSSY_MAX_BYTES
        && orig_width <= tier_width.saturating_mul(2)
}

/// Restricts `Access-Control-Allow-Origin` strictly to trusted Shiori application origins.
/// Returns `None` for any external/untrusted origin so the header is omitted.
#[must_use]
pub fn resolve_allowed_cors_origin(origin: Option<&str>) -> Option<&'static str> {
    match origin {
        None | Some("http://tauri.localhost") => Some("http://tauri.localhost"),
        Some("https://tauri.localhost") => Some("https://tauri.localhost"),
        Some("tauri://localhost") => Some("tauri://localhost"),
        #[cfg(debug_assertions)]
        Some("http://localhost:1420") => Some("http://localhost:1420"),
        #[cfg(debug_assertions)]
        Some("http://127.0.0.1:1420") => Some("http://127.0.0.1:1420"),
        _ => None,
    }
}

pub struct ProtocolRequest<'a> {
    pub path_and_query: &'a str,
    pub if_none_match: Option<&'a str>,
    pub range: Option<&'a str>,
}

pub struct ProtocolResponse {
    pub status: u16,
    pub content_type: &'static str,
    pub cache_control: &'static str,
    pub etag: Option<String>,
    pub accept_ranges: Option<&'static str>,
    pub content_range: Option<String>,
    pub content_length: usize,
    pub body: Vec<u8>,
}

/// Convenience wrapper for requests without conditional or range headers.
#[must_use]
pub fn handle_protocol_request(catalog: &CatalogService, uri_path: &str) -> ProtocolResponse {
    handle_protocol_request_with_headers(
        catalog,
        ProtocolRequest {
            path_and_query: uri_path,
            if_none_match: None,
            range: None,
        },
    )
}

/// Pure, synchronous handler for `shiori://localhost/<kind>/<image_id>[?v=<mtime>-<size>]`
/// (and `http://shiori.localhost/...` on Windows WebView2).
///
/// Supported routes:
/// - `/image/<image_id>` -> full or `206` ranged original image bytes with `ETag`, `Accept-Ranges`
/// - `/thumb/<image_id>` -> cached 360px grid thumbnail bytes (JPEG or WebP if transparent)
/// - `/thumb/compact/<image_id>` -> cached 96px compact thumbnail bytes
///
/// Caching behavior:
/// - Versioned URLs (`?v=<modified_ms>-<size_bytes>`) matching the current file receive
///   `Cache-Control: private, max-age=31536000, immutable`.
/// - Unversioned URLs receive `ETag` + `must-revalidate` and return `304 Not Modified` on match.
/// - Cached thumbnails are served directly from disk without re-walking the source directory tree.
#[must_use]
pub fn handle_protocol_request_with_headers(
    catalog: &CatalogService,
    req: ProtocolRequest<'_>,
) -> ProtocolResponse {
    let (raw_path, query) = match req.path_and_query.split_once('?') {
        Some((p, q)) => (p, Some(q)),
        None => (req.path_and_query, None),
    };

    let trimmed = raw_path.trim_matches('/');
    let Some((kind, raw_rest)) = trimmed.split_once('/') else {
        return plain_error(400, b"invalid shiori protocol route");
    };

    let (thumb_size, image_id) = if kind == "thumb" {
        if let Some(id) = raw_rest.strip_prefix("compact/") {
            (ThumbnailSize::Compact, id)
        } else if let Some(id) = raw_rest.strip_prefix("medium/") {
            (ThumbnailSize::Medium, id)
        } else if let Some(id) = raw_rest.strip_prefix("grid/") {
            (ThumbnailSize::Grid, id)
        } else {
            (ThumbnailSize::Grid, raw_rest)
        }
    } else {
        (ThumbnailSize::Grid, raw_rest)
    };

    if image_id.is_empty()
        || image_id.len() > 80
        || !image_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_')
    {
        return plain_error(400, b"invalid image identifier");
    }

    let query_version = query.and_then(extract_version_param);

    match kind {
        "image" => {
            let record = match catalog.resolve_cached_image_meta(image_id) {
                Ok(rec) => rec,
                Err(AccessError::NotFound) => return plain_error(404, b"image not found"),
                Err(AccessError::Forbidden) => return plain_error(403, b"access denied"),
            };

            if record.size_bytes > MAX_SOURCE_IMAGE_BYTES {
                return plain_error(413, b"image exceeds size limit");
            }

            let cache_control =
                cache_control_for_version(query_version, record.modified_ms, record.size_bytes);
            let etag = format!(
                "\"img-{}-{}-{}\"",
                record.image_id, record.modified_ms, record.size_bytes
            );

            if req
                .if_none_match
                .is_some_and(|inm| if_none_match_matches(inm, &etag))
            {
                match catalog.verify_image_record(&record) {
                    Ok(()) => return not_modified(cache_control, etag),
                    Err(AccessError::NotFound) => return plain_error(404, b"image not found"),
                    Err(AccessError::Forbidden) => return plain_error(403, b"access denied"),
                }
            }

            let content_type = mime_for_extension(record.extension);
            serve_verified_record(
                catalog,
                &record,
                content_type,
                cache_control,
                etag,
                req.range,
            )
        }
        "view" => {
            let record = match catalog.resolve_verified_image(image_id) {
                Ok(rec) => rec,
                Err(AccessError::NotFound) => return plain_error(404, b"image not found"),
                Err(AccessError::Forbidden) => return plain_error(403, b"access denied"),
            };

            if record.size_bytes > MAX_SOURCE_IMAGE_BYTES {
                return plain_error(413, b"image exceeds size limit");
            }

            let requested_width = query.and_then(extract_width_param).unwrap_or(1920);
            let tier_width = select_view_width_tier(requested_width);
            let cache_control =
                cache_control_for_version(query_version, record.modified_ms, record.size_bytes);

            // Animated GIFs and AVIFs always serve the original directly
            if record.extension == "gif" || record.extension == "avif" {
                let etag = format!(
                    "\"img-{}-{}-{}\"",
                    record.image_id, record.modified_ms, record.size_bytes
                );
                if req
                    .if_none_match
                    .is_some_and(|inm| if_none_match_matches(inm, &etag))
                {
                    return not_modified(cache_control, etag);
                }
                return serve_verified_record(
                    catalog,
                    &record,
                    mime_for_extension(record.extension),
                    cache_control,
                    etag,
                    req.range,
                );
            }

            let cache_key = format!(
                "view_{tier_width}_{}_{}_{}",
                record.image_id, record.size_bytes, record.modified_ms
            );
            let etag = format!("\"{cache_key}\"");

            if req
                .if_none_match
                .is_some_and(|inm| if_none_match_matches(inm, &etag))
            {
                return not_modified(cache_control, etag);
            }

            if let Some((bytes, mime)) = catalog.view_cache().get(&cache_key) {
                let len = bytes.len();
                return ProtocolResponse {
                    status: 200,
                    content_type: mime,
                    cache_control,
                    etag: Some(etag),
                    accept_ranges: None,
                    content_range: None,
                    content_length: len,
                    body: bytes.to_vec(),
                };
            }

            // Prefer dimensions already stored in the in-memory index (SHI-55); fall back
            // to header-only `image_dimensions` only when not yet indexed.
            let known_orig_width = record.width.or_else(|| {
                if record.archive_entry_index.is_none() {
                    safe_image_dimensions(&record.absolute_path).map(|(w, _)| w)
                } else {
                    None
                }
            });

            if let Some(orig_w) = known_orig_width
                && should_serve_original_on_view_route(
                    record.extension,
                    record.size_bytes,
                    orig_w,
                    tier_width,
                )
            {
                return serve_verified_record(
                    catalog,
                    &record,
                    mime_for_extension(record.extension),
                    cache_control,
                    etag,
                    req.range,
                );
            }

            let estimated_bytes = ThumbnailQueue::estimate_decode_memory(record.size_bytes);
            let (cancel, _token_guard) =
                catalog.thumb_queue().register_view_token(&record.image_id);

            match catalog.thumb_queue().run_deduplicated_with_priority(
                &cache_key,
                estimated_bytes,
                QueuePriority::View,
                &cancel,
                || {
                    let variant = if let Some(entry_idx) = record.archive_entry_index {
                        let raw = read_archive_entry_arc(
                            &record.absolute_path,
                            entry_idx,
                            ArchiveReadIntent::SequentialReading,
                        )?;
                        if record.width.is_none()
                            && let Some((w, h)) = safe_image_dimensions_from_bytes(&raw)
                        {
                            catalog.record_image_dimensions(&record.image_id, w, h);
                        }
                        generate_view_variant_from_bytes(&raw, tier_width)?
                    } else {
                        generate_view_variant_bytes(&record.absolute_path, tier_width)?
                    };
                    match variant {
                        Some((bytes, mime)) => {
                            catalog
                                .view_cache()
                                .insert(cache_key.clone(), bytes.clone(), mime);
                            Ok((bytes, mime))
                        }
                        None => Err("ORIGINAL_SMALL_ENOUGH".to_string()),
                    }
                },
            ) {
                Ok((bytes, mime)) => {
                    let len = bytes.len();
                    // View variants live in the bounded in-memory ViewVariantCache (not on disk),
                    // so they must never increment the disk thumbnail eviction counter (SHI-139).
                    ProtocolResponse {
                        status: 200,
                        content_type: mime,
                        cache_control,
                        etag: Some(etag),
                        accept_ranges: None,
                        content_range: None,
                        content_length: len,
                        body: bytes,
                    }
                }
                Err(ref e) if e == "ORIGINAL_SMALL_ENOUGH" => serve_verified_record(
                    catalog,
                    &record,
                    mime_for_extension(record.extension),
                    cache_control,
                    etag,
                    req.range,
                ),
                Err(ref e) if e == "thumbnail request cancelled" => {
                    plain_error(499, b"view request cancelled")
                }
                Err(_) => plain_error(500, b"failed to generate view variant"),
            }
        }
        "thumb" => {
            // Fast path: resolve purely from in-memory index (no `symlink_metadata` chain walk)
            let record = match catalog.resolve_cached_image_meta(image_id) {
                Ok(rec) => rec,
                Err(AccessError::NotFound) => return plain_error(404, b"image not found"),
                Err(AccessError::Forbidden) => return plain_error(403, b"access denied"),
            };

            let cache_control =
                cache_control_for_version(query_version, record.modified_ms, record.size_bytes);
            let thumb_cache_id = record.thumb_cache_identity();
            let cache_key = cache_stem_for(
                &thumb_cache_id,
                record.size_bytes,
                record.modified_ms,
                thumb_size,
            );
            let etag = format!("\"{cache_key}\"");

            if req
                .if_none_match
                .is_some_and(|inm| if_none_match_matches(inm, &etag))
            {
                return not_modified(cache_control, etag);
            }

            let lib_cache = library_cache_dir(catalog.thumbnails_dir(), &record.library_id);

            // Disk cache hits bypass both symlink verification and the generation queue
            if let Some((bytes, mime)) = try_read_cached_thumbnail(
                &lib_cache,
                &thumb_cache_id,
                record.size_bytes,
                record.modified_ms,
                thumb_size,
            ) {
                let len = bytes.len();
                return ProtocolResponse {
                    status: 200,
                    content_type: mime,
                    cache_control,
                    etag: Some(etag),
                    accept_ranges: None,
                    content_range: None,
                    content_length: len,
                    body: bytes,
                };
            }

            // Cache miss: strict containment verification is mandatory before reading the original
            match catalog.verify_image_record(&record) {
                Ok(()) => {}
                Err(AccessError::NotFound) => return plain_error(404, b"image not found"),
                Err(AccessError::Forbidden) => return plain_error(403, b"access denied"),
            }

            if record.extension == "gif" && record.archive_entry_index.is_none() {
                catalog.ensure_gif_animated_checked(&record.image_id, &record.absolute_path);
            }

            let estimated_bytes = ThumbnailQueue::estimate_decode_memory(record.size_bytes);
            let (cancel, _thumb_guard) =
                catalog.thumb_queue().register_thumb_token(&record.image_id);

            match catalog.thumb_queue().run_deduplicated_with_priority(
                &cache_key,
                estimated_bytes,
                QueuePriority::VisibleThumb,
                &cancel,
                || {
                    if let Some(entry_idx) = record.archive_entry_index {
                        let intent = if thumb_size == ThumbnailSize::Compact {
                            ArchiveReadIntent::SingleEntry
                        } else {
                            ArchiveReadIntent::SequentialReading
                        };
                        let raw = read_archive_entry_arc(&record.absolute_path, entry_idx, intent)?;
                        if record.width.is_none()
                            && let Some((w, h)) = safe_image_dimensions_from_bytes(&raw)
                        {
                            catalog.record_image_dimensions(&record.image_id, w, h);
                        }
                        get_or_create_thumbnail_from_bytes(
                            &lib_cache,
                            &thumb_cache_id,
                            &raw,
                            record.extension,
                            record.size_bytes,
                            record.modified_ms,
                            thumb_size,
                        )
                    } else {
                        get_or_create_thumbnail_sized(
                            &lib_cache,
                            &thumb_cache_id,
                            &record.absolute_path,
                            record.extension,
                            record.size_bytes,
                            record.modified_ms,
                            thumb_size,
                        )
                    }
                },
            ) {
                Ok((bytes, mime)) => {
                    let len = bytes.len();
                    notify_thumbnail_written(
                        catalog.thumbnails_dir(),
                        len as u64,
                        catalog.max_thumb_cache_bytes(),
                    );
                    ProtocolResponse {
                        status: 200,
                        content_type: mime,
                        cache_control,
                        etag: Some(etag),
                        accept_ranges: None,
                        content_range: None,
                        content_length: len,
                        body: bytes,
                    }
                }
                Err(_) => plain_error(500, b"failed to generate thumbnail"),
            }
        }
        _ => plain_error(404, b"unknown protocol endpoint"),
    }
}

fn serve_verified_record(
    catalog: &CatalogService,
    record: &crate::catalog::VerifiedImageRecord,
    content_type: &'static str,
    cache_control: &'static str,
    etag: String,
    range_header: Option<&str>,
) -> ProtocolResponse {
    if let Some(entry_idx) = record.archive_entry_index {
        match catalog.verify_image_record(record) {
            Ok(()) => {}
            Err(AccessError::NotFound) => return plain_error(404, b"image not found"),
            Err(AccessError::Forbidden) => return plain_error(403, b"access denied"),
        }
        let bytes = match read_archive_entry_bytes(&record.absolute_path, entry_idx) {
            Ok(b) => b,
            Err(_) => return plain_error(500, b"failed to read archive entry"),
        };
        return serve_memory_bytes(bytes, content_type, cache_control, etag, range_header);
    }
    let file = match catalog.open_verified_image_file(record) {
        Ok(f) => f,
        Err(AccessError::NotFound) => return plain_error(404, b"image not found"),
        Err(AccessError::Forbidden) => return plain_error(403, b"access denied"),
    };
    serve_open_image_file(file, content_type, cache_control, etag, range_header)
}

fn serve_memory_bytes(
    bytes: Vec<u8>,
    content_type: &'static str,
    cache_control: &'static str,
    etag: String,
    range_header: Option<&str>,
) -> ProtocolResponse {
    let total_len = bytes.len() as u64;
    if total_len > MAX_SOURCE_IMAGE_BYTES {
        return plain_error(413, b"image exceeds size limit");
    }
    if let Some(range_raw) = range_header {
        match parse_byte_range(range_raw, total_len) {
            Ok((start, end)) => {
                let (Ok(s), Ok(e)) = (usize::try_from(start), usize::try_from(end)) else {
                    return plain_error(416, b"invalid byte range");
                };
                let slice = bytes[s..=e].to_vec();
                let len = slice.len();
                return ProtocolResponse {
                    status: 206,
                    content_type,
                    cache_control,
                    etag: Some(etag),
                    accept_ranges: Some("bytes"),
                    content_range: Some(format!("bytes {start}-{end}/{total_len}")),
                    content_length: len,
                    body: slice,
                };
            }
            Err(()) => {
                return ProtocolResponse {
                    status: 416,
                    content_type: "text/plain; charset=utf-8",
                    cache_control: CACHE_CONTROL_NO_STORE,
                    etag: None,
                    accept_ranges: Some("bytes"),
                    content_range: Some(format!("bytes */{total_len}")),
                    content_length: 0,
                    body: Vec::new(),
                };
            }
        }
    }
    let len = bytes.len();
    ProtocolResponse {
        status: 200,
        content_type,
        cache_control,
        etag: Some(etag),
        accept_ranges: Some("bytes"),
        content_range: None,
        content_length: len,
        body: bytes,
    }
}

fn serve_open_image_file(
    mut file: File,
    content_type: &'static str,
    cache_control: &'static str,
    etag: String,
    range_header: Option<&str>,
) -> ProtocolResponse {
    let Ok(meta) = file.metadata() else {
        return plain_error(404, b"failed to read image metadata");
    };
    let total_len = meta.len();
    if total_len > MAX_SOURCE_IMAGE_BYTES {
        return plain_error(413, b"image exceeds size limit");
    }

    if let Some(range_raw) = range_header {
        match parse_byte_range(range_raw, total_len) {
            Ok((start, end)) => {
                let slice_len_u64 = end - start + 1;
                let Ok(slice_len) = usize::try_from(slice_len_u64) else {
                    return plain_error(416, b"invalid byte range");
                };
                if file.seek(SeekFrom::Start(start)).is_err() {
                    return plain_error(500, b"failed to seek image file");
                }
                let mut body = Vec::with_capacity(slice_len);
                if file.take(slice_len_u64).read_to_end(&mut body).is_err() {
                    return plain_error(500, b"failed to read image range");
                }
                let len = body.len();
                return ProtocolResponse {
                    status: 206,
                    content_type,
                    cache_control,
                    etag: Some(etag),
                    accept_ranges: Some("bytes"),
                    content_range: Some(format!("bytes {start}-{end}/{total_len}")),
                    content_length: len,
                    body,
                };
            }
            Err(()) => {
                return ProtocolResponse {
                    status: 416,
                    content_type: "text/plain; charset=utf-8",
                    cache_control: CACHE_CONTROL_NO_STORE,
                    etag: None,
                    accept_ranges: Some("bytes"),
                    content_range: Some(format!("bytes */{total_len}")),
                    content_length: 0,
                    body: Vec::new(),
                };
            }
        }
    }

    let capacity = usize::try_from(total_len).unwrap_or(0);
    let mut body = Vec::with_capacity(capacity);
    if file.read_to_end(&mut body).is_err() {
        return plain_error(404, b"failed to read image file");
    }
    let len = body.len();
    ProtocolResponse {
        status: 200,
        content_type,
        cache_control,
        etag: Some(etag),
        accept_ranges: Some("bytes"),
        content_range: None,
        content_length: len,
        body,
    }
}

fn extract_version_param(query: &str) -> Option<&str> {
    query.split('&').find_map(|pair| {
        let (k, v) = pair.split_once('=')?;
        if k == "v" && !v.is_empty() {
            Some(v)
        } else {
            None
        }
    })
}

fn extract_width_param(query: &str) -> Option<u32> {
    query.split('&').find_map(|pair| {
        let (k, v) = pair.split_once('=')?;
        if k == "w" {
            v.parse::<u32>().ok()
        } else {
            None
        }
    })
}

fn cache_control_for_version(
    query_version: Option<&str>,
    modified_ms: u64,
    size_bytes: u64,
) -> &'static str {
    let Some(v) = query_version else {
        return CACHE_CONTROL_REVALIDATE;
    };
    let Some((m_str, s_str)) = v.split_once('-') else {
        return CACHE_CONTROL_REVALIDATE;
    };
    if m_str.parse::<u64>().ok() == Some(modified_ms)
        && s_str.parse::<u64>().ok() == Some(size_bytes)
    {
        CACHE_CONTROL_IMMUTABLE
    } else {
        CACHE_CONTROL_REVALIDATE
    }
}

fn if_none_match_matches(header_value: &str, current_etag: &str) -> bool {
    let trimmed = header_value.trim();
    if trimmed == "*" {
        return true;
    }
    let target = current_etag.trim();
    trimmed.split(',').any(|candidate| {
        let tag = candidate.trim();
        let normalized = tag.strip_prefix("W/").unwrap_or(tag);
        normalized == target
    })
}

/// Parses a single HTTP `Range: bytes=...` specification into an inclusive `(start, end)` pair.
fn parse_byte_range(header: &str, total_len: u64) -> Result<(u64, u64), ()> {
    if total_len == 0 {
        return Err(());
    }
    let spec = header.trim().strip_prefix("bytes=").ok_or(())?.trim();
    if spec.contains(',') {
        return Err(());
    }
    let (start_str, end_str) = spec.split_once('-').ok_or(())?;
    let start_str = start_str.trim();
    let end_str = end_str.trim();

    if start_str.is_empty() {
        // Suffix range: `bytes=-N` (last N bytes)
        let suffix_len: u64 = end_str.parse().map_err(|_| ())?;
        if suffix_len == 0 {
            return Err(());
        }
        let start = total_len.saturating_sub(suffix_len);
        return Ok((start, total_len - 1));
    }

    let start: u64 = start_str.parse().map_err(|_| ())?;
    if start >= total_len {
        return Err(());
    }

    let end = if end_str.is_empty() {
        total_len - 1
    } else {
        let parsed_end: u64 = end_str.parse().map_err(|_| ())?;
        if parsed_end < start {
            return Err(());
        }
        parsed_end.min(total_len - 1)
    };

    Ok((start, end))
}

#[must_use]
pub fn mime_for_extension(ext: &str) -> &'static str {
    if ext.eq_ignore_ascii_case("png") {
        "image/png"
    } else if ext.eq_ignore_ascii_case("jpg") || ext.eq_ignore_ascii_case("jpeg") {
        "image/jpeg"
    } else if ext.eq_ignore_ascii_case("webp") {
        "image/webp"
    } else if ext.eq_ignore_ascii_case("avif") {
        "image/avif"
    } else if ext.eq_ignore_ascii_case("gif") {
        "image/gif"
    } else {
        "application/octet-stream"
    }
}

fn not_modified(cache_control: &'static str, etag: String) -> ProtocolResponse {
    ProtocolResponse {
        status: 304,
        content_type: "application/octet-stream",
        cache_control,
        etag: Some(etag),
        accept_ranges: None,
        content_range: None,
        content_length: 0,
        body: Vec::new(),
    }
}

fn plain_error(status: u16, msg: &[u8]) -> ProtocolResponse {
    ProtocolResponse {
        status,
        content_type: "text/plain; charset=utf-8",
        cache_control: CACHE_CONTROL_NO_STORE,
        etag: None,
        accept_ranges: None,
        content_range: None,
        content_length: msg.len(),
        body: msg.to_vec(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::catalog::FolderPicker;
    use image::{DynamicImage, ImageFormat, Rgba, RgbaImage};
    use std::fs;
    use std::path::PathBuf;
    use tempfile::tempdir;

    struct SinglePicker(Option<PathBuf>);
    impl FolderPicker for SinglePicker {
        fn pick_folder(&self) -> Option<PathBuf> {
            self.0.clone()
        }
    }

    #[test]
    fn serves_original_image_and_webp_thumbnail_and_rejects_bad_ids() {
        let dir = tempdir().expect("tempdir");
        let data_dir = dir.path().join("data");
        let lib_dir = dir.path().join("Manga");
        fs::create_dir_all(&lib_dir).expect("lib dir");

        let page_path = lib_dir.join("01.png");
        let img = RgbaImage::from_pixel(120, 180, Rgba([10, 20, 30, 255]));
        DynamicImage::ImageRgba8(img)
            .save_with_format(&page_path, ImageFormat::Png)
            .expect("save png");

        let catalog =
            CatalogService::new(data_dir, Box::new(SinglePicker(Some(lib_dir)))).expect("catalog");
        let scan = catalog
            .add_library_via_dialog()
            .expect("scan")
            .expect("picked");
        let root_folder = &scan.folders[0];
        let image_id = root_folder.cover_image_id.as_deref().expect("cover id");

        let raw_resp = handle_protocol_request(&catalog, &format!("/image/{image_id}"));
        assert_eq!(raw_resp.status, 200);
        assert_eq!(raw_resp.content_type, "image/png");
        assert_eq!(raw_resp.accept_ranges, Some("bytes"));
        assert_eq!(raw_resp.content_length, raw_resp.body.len());
        assert!(raw_resp.body.starts_with(b"\x89PNG"));

        let thumb_resp = handle_protocol_request(&catalog, &format!("/thumb/{image_id}"));
        assert_eq!(thumb_resp.status, 200);
        assert_eq!(thumb_resp.content_type, "image/jpeg");
        assert!(thumb_resp.body.starts_with(&[0xFF, 0xD8, 0xFF]));

        let compact_resp = handle_protocol_request(&catalog, &format!("/thumb/compact/{image_id}"));
        assert_eq!(compact_resp.status, 200);
        assert_eq!(compact_resp.content_type, "image/jpeg");
        assert!(compact_resp.body.starts_with(&[0xFF, 0xD8, 0xFF]));

        let missing = handle_protocol_request(&catalog, "/image/img_000000000000000000000000");
        assert_eq!(missing.status, 404);

        let traversal = handle_protocol_request(&catalog, "/image/../../secret");
        assert_eq!(traversal.status, 400);
    }

    #[test]
    fn supports_immutable_versioned_cache_etag_304_and_byte_ranges_206_416() {
        let dir = tempdir().expect("tempdir");
        let data_dir = dir.path().join("data");
        let lib_dir = dir.path().join("Manga");
        fs::create_dir_all(&lib_dir).expect("lib dir");

        let page_path = lib_dir.join("01.png");
        let img = RgbaImage::from_pixel(120, 180, Rgba([40, 80, 160, 255]));
        DynamicImage::ImageRgba8(img)
            .save_with_format(&page_path, ImageFormat::Png)
            .expect("save png");

        let catalog =
            CatalogService::new(data_dir, Box::new(SinglePicker(Some(lib_dir)))).expect("catalog");
        let scan = catalog
            .add_library_via_dialog()
            .expect("scan")
            .expect("picked");
        let root_folder = &scan.folders[0];
        let images = catalog
            .list_folder_images(&root_folder.id)
            .expect("list images");
        let entry = &images[0];

        // 1. Versioned thumbnail URL gets immutable 1-year Cache-Control
        let versioned_thumb = format!(
            "/thumb/{}?v={}-{}",
            entry.id, entry.modified_ms, entry.size_bytes
        );
        let resp_v = handle_protocol_request(&catalog, &versioned_thumb);
        assert_eq!(resp_v.status, 200);
        assert_eq!(resp_v.cache_control, CACHE_CONTROL_IMMUTABLE);
        let etag = resp_v.etag.expect("etag present");

        // 2. Unversioned thumbnail URL gets must-revalidate + 304 on matching If-None-Match
        let unversioned_thumb = format!("/thumb/{}", entry.id);
        let resp_u = handle_protocol_request(&catalog, &unversioned_thumb);
        assert_eq!(resp_u.status, 200);
        assert_eq!(resp_u.cache_control, CACHE_CONTROL_REVALIDATE);

        let resp_304 = handle_protocol_request_with_headers(
            &catalog,
            ProtocolRequest {
                path_and_query: &unversioned_thumb,
                if_none_match: Some(&etag),
                range: None,
            },
        );
        assert_eq!(resp_304.status, 304);
        assert!(resp_304.body.is_empty());

        // 3. Cached thumbnail fast path serves without needing the source file on disk
        let full_image = handle_protocol_request(&catalog, &format!("/image/{}", entry.id));
        assert_eq!(full_image.status, 200);
        let total = full_image.body.len();

        // 4. Byte range request returns 206 Partial Content with exact slice & Content-Range
        let range_resp = handle_protocol_request_with_headers(
            &catalog,
            ProtocolRequest {
                path_and_query: &format!("/image/{}", entry.id),
                if_none_match: None,
                range: Some("bytes=0-15"),
            },
        );
        assert_eq!(range_resp.status, 206);
        assert_eq!(range_resp.body.len(), 16);
        assert_eq!(range_resp.body, full_image.body[..16]);
        assert_eq!(
            range_resp.content_range.as_deref(),
            Some(format!("bytes 0-15/{total}").as_str())
        );

        // Suffix range `bytes=-8`
        let suffix_resp = handle_protocol_request_with_headers(
            &catalog,
            ProtocolRequest {
                path_and_query: &format!("/image/{}", entry.id),
                if_none_match: None,
                range: Some("bytes=-8"),
            },
        );
        assert_eq!(suffix_resp.status, 206);
        assert_eq!(suffix_resp.body, full_image.body[total - 8..]);

        // Out-of-bounds range returns 416 Range Not Satisfiable
        let bad_range = handle_protocol_request_with_headers(
            &catalog,
            ProtocolRequest {
                path_and_query: &format!("/image/{}", entry.id),
                if_none_match: None,
                range: Some("bytes=9999999-"),
            },
        );
        assert_eq!(bad_range.status, 416);
        assert_eq!(
            bad_range.content_range.as_deref(),
            Some(format!("bytes */{total}").as_str())
        );

        // Remove source file -> cached thumbnail still hits disk cache without re-walking source path
        fs::remove_file(&page_path).expect("remove source");
        let cached_after_delete = handle_protocol_request(&catalog, &versioned_thumb);
        assert_eq!(cached_after_delete.status, 200);
        assert_eq!(cached_after_delete.body, resp_v.body);
    }

    #[test]
    fn view_route_downscales_oversized_images_to_tier_and_serves_small_originals_untouched() {
        let dir = tempdir().expect("tempdir");
        let data_dir = dir.path().join("data");
        let lib_dir = dir.path().join("Manga");
        fs::create_dir_all(&lib_dir).expect("lib dir");

        let small_path = lib_dir.join("01_small.png");
        let small_img = RgbaImage::from_pixel(800, 1200, Rgba([20, 60, 100, 255]));
        DynamicImage::ImageRgba8(small_img)
            .save_with_format(&small_path, ImageFormat::Png)
            .expect("save small png");

        let large_path = lib_dir.join("02_large.png");
        let large_img = RgbaImage::from_pixel(2400, 3200, Rgba([180, 40, 60, 255]));
        DynamicImage::ImageRgba8(large_img)
            .save_with_format(&large_path, ImageFormat::Png)
            .expect("save large png");

        let catalog =
            CatalogService::new(data_dir, Box::new(SinglePicker(Some(lib_dir)))).expect("catalog");
        let scan = catalog
            .add_library_via_dialog()
            .expect("scan")
            .expect("picked");
        let images = catalog
            .list_folder_images(&scan.folders[0].id)
            .expect("list images");
        let small_entry = images
            .iter()
            .find(|i| i.name == "01_small.png")
            .expect("small");
        let large_entry = images
            .iter()
            .find(|i| i.name == "02_large.png")
            .expect("large");

        // Small image (800 px <= 1280 tier) -> served as original PNG untouched
        let small_resp = handle_protocol_request(
            &catalog,
            &format!(
                "/view/{}?w=1200&v={}-{}",
                small_entry.id, small_entry.modified_ms, small_entry.size_bytes
            ),
        );
        assert_eq!(small_resp.status, 200);
        assert_eq!(small_resp.content_type, "image/png");
        assert_eq!(small_resp.cache_control, CACHE_CONTROL_IMMUTABLE);
        assert!(small_resp.body.starts_with(b"\x89PNG"));

        // Large image (2400 px > 1280 tier) -> resized to 1280 px JPEG and cached in LRU memory
        let large_url = format!(
            "/view/{}?w=1200&v={}-{}",
            large_entry.id, large_entry.modified_ms, large_entry.size_bytes
        );
        let large_resp = handle_protocol_request(&catalog, &large_url);
        assert_eq!(large_resp.status, 200);
        assert_eq!(large_resp.content_type, "image/jpeg");
        assert_eq!(large_resp.cache_control, CACHE_CONTROL_IMMUTABLE);
        let decoded = image::load_from_memory(&large_resp.body).expect("decode variant");
        assert_eq!(decoded.width(), 1280);
        assert!(catalog.view_cache().current_bytes() >= large_resp.body.len());

        // Second request hits LRU memory cache and returns identical bytes
        let cached_resp = handle_protocol_request(&catalog, &large_url);
        assert_eq!(cached_resp.status, 200);
        assert_eq!(cached_resp.body, large_resp.body);
    }

    #[test]
    fn indexes_cbz_archive_as_virtual_folder_serves_pages_and_cover_thumbnail() {
        use std::io::{Cursor, Write};
        use zip::write::SimpleFileOptions;

        let dir = tempdir().expect("tempdir");
        let data_dir = dir.path().join("data");
        let lib_dir = dir.path().join("MangaArchives");
        fs::create_dir_all(&lib_dir).expect("create lib");

        // Build a real in-memory PNG
        let mut png_bytes = Vec::new();
        let img = image::RgbImage::from_fn(120, 180, |x, y| {
            image::Rgb([(x % 255) as u8, (y % 255) as u8, 180])
        });
        image::DynamicImage::ImageRgb8(img)
            .write_to(&mut Cursor::new(&mut png_bytes), image::ImageFormat::Png)
            .expect("encode png");

        let cbz_path = lib_dir.join("Tome 01.cbz");
        {
            let file = fs::File::create(&cbz_path).expect("create cbz");
            let mut writer = zip::ZipWriter::new(file);
            let opts =
                SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
            for name in ["page_10.png", "page_2.png", "page_1.png"] {
                writer.start_file(name, opts).expect("start_file");
                writer.write_all(&png_bytes).expect("write png");
            }
            writer.finish().expect("finish cbz");
        }

        let catalog = CatalogService::new(data_dir, Box::new(SinglePicker(Some(lib_dir.clone()))))
            .expect("catalog");
        let scan = catalog
            .add_library_via_dialog()
            .expect("scan")
            .expect("picked");

        let cbz_folder = scan
            .folders
            .iter()
            .find(|f| f.name == "Tome 01.cbz")
            .expect("virtual cbz folder");
        assert_eq!(cbz_folder.image_count, 3);
        assert!(cbz_folder.cover_image_id.is_some());

        let images = catalog
            .list_folder_images(&cbz_folder.id)
            .expect("list cbz images");
        let names: Vec<&str> = images.iter().map(|i| i.name.as_str()).collect();
        assert_eq!(names, vec!["page_1.png", "page_2.png", "page_10.png"]);

        // Serve full image directly from memory via shiori://image/:id
        let img_resp = handle_protocol_request(&catalog, &format!("/image/{}", images[0].id));
        assert_eq!(img_resp.status, 200);
        assert_eq!(img_resp.content_type, "image/png");
        assert_eq!(img_resp.body, png_bytes);

        // Serve thumbnail directly from memory via shiori://thumb/:id
        let thumb_resp = handle_protocol_request(&catalog, &format!("/thumb/{}", images[0].id));
        assert_eq!(thumb_resp.status, 200);
        assert_eq!(thumb_resp.content_type, "image/jpeg");
        assert!(!thumb_resp.body.is_empty());

        // Serve view variant directly from memory via shiori://view/:id
        let view_resp =
            handle_protocol_request(&catalog, &format!("/view/{}?w=1280", images[0].id));
        assert_eq!(view_resp.status, 200);
        assert_eq!(view_resp.body, png_bytes);

        // Verify zero extracted files exist alongside the archive in lib_dir
        let disk_entries: Vec<_> = fs::read_dir(&lib_dir)
            .expect("read_dir")
            .flatten()
            .collect();
        assert_eq!(disk_entries.len(), 1);
    }

    #[test]
    fn view_route_serves_moderate_jpeg_directly_and_downscales_oversized_png() {
        assert!(should_serve_original_on_view_route(
            "jpg", 1_500_000, 2500, 1920
        ));
        assert!(should_serve_original_on_view_route(
            "webp", 2_000_000, 2500, 1920
        ));
        // Oversized lossless PNG must still be downscaled
        assert!(!should_serve_original_on_view_route(
            "png", 8_000_000, 2500, 1920
        ));
        // Giant JPEG (> 4 MiB or > 2x tier) must still be downscaled
        assert!(!should_serve_original_on_view_route(
            "jpg", 6_000_000, 2500, 1920
        ));
        assert!(!should_serve_original_on_view_route(
            "jpg", 2_000_000, 5000, 1920
        ));
        // Any image smaller than or equal to the tier is served directly
        assert!(should_serve_original_on_view_route(
            "png", 2_000_000, 1920, 1920
        ));
    }

    #[test]
    #[ignore = "SHI-55 release benchmark comparing /image vs /view on 2500x3600 JPEG & PNG"]
    fn bench_view_vs_image_2500x3600() {
        use std::time::Instant;
        use tempfile::tempdir;

        let dir = tempdir().expect("tempdir");
        let data_dir = dir.path().join("app-data");
        let lib_dir = dir.path().join("BenchScans");
        fs::create_dir_all(&lib_dir).expect("create lib");

        // Build a realistic 2500x3600 manga-like grayscale+halftone scan
        let scan = image::RgbImage::from_fn(2500, 3600, |x, y| {
            let v = (((x * 13 + y * 7) ^ (x >> 2)) & 0xff) as u8;
            image::Rgb([v, v, v])
        });
        let dyn_img = image::DynamicImage::ImageRgb8(scan);

        let jpg_path = lib_dir.join("scan_2500x3600.jpg");
        dyn_img
            .save_with_format(&jpg_path, image::ImageFormat::Jpeg)
            .expect("save jpg");
        let png_path = lib_dir.join("scan_2500x3600.png");
        dyn_img
            .save_with_format(&png_path, image::ImageFormat::Png)
            .expect("save png");

        let jpg_size = fs::metadata(&jpg_path).expect("jpg meta").len();
        let png_size = fs::metadata(&png_path).expect("png meta").len();

        let catalog =
            CatalogService::new(data_dir, Box::new(SinglePicker(Some(lib_dir)))).expect("catalog");
        let summary = catalog
            .add_library_via_dialog()
            .expect("add")
            .expect("picked");
        let root_folder = &summary.folders[0];
        let images = catalog
            .list_folder_images(&root_folder.id)
            .expect("list images");
        let jpg_id = &images
            .iter()
            .find(|i| i.extension == "jpg")
            .expect("jpg")
            .id;
        let png_id = &images
            .iter()
            .find(|i| i.extension == "png")
            .expect("png")
            .id;

        // 1. /image JPEG
        let t = Instant::now();
        let r_img_jpg = handle_protocol_request(&catalog, &format!("/image/{jpg_id}"));
        let img_jpg_ms = t.elapsed().as_secs_f64() * 1000.0;

        // 2. /view JPEG (with SHI-55 rule -> direct serve vs forced downscale)
        let t = Instant::now();
        let r_view_jpg = handle_protocol_request(&catalog, &format!("/view/{jpg_id}?w=1920"));
        let view_jpg_ms = t.elapsed().as_secs_f64() * 1000.0;

        let t = Instant::now();
        let forced_jpg_downscale = generate_view_variant_bytes(&jpg_path, 1920).expect("downscale");
        let forced_jpg_ms = t.elapsed().as_secs_f64() * 1000.0;

        // 3. /image PNG
        let t = Instant::now();
        let r_img_png = handle_protocol_request(&catalog, &format!("/image/{png_id}"));
        let img_png_ms = t.elapsed().as_secs_f64() * 1000.0;

        // 4. /view PNG (cold downscale + warm cache hit)
        let t = Instant::now();
        let r_view_png_cold = handle_protocol_request(&catalog, &format!("/view/{png_id}?w=1920"));
        let view_png_cold_ms = t.elapsed().as_secs_f64() * 1000.0;

        let t = Instant::now();
        let r_view_png_warm = handle_protocol_request(&catalog, &format!("/view/{png_id}?w=1920"));
        let view_png_warm_ms = t.elapsed().as_secs_f64() * 1000.0;

        eprintln!(
            "[SHI-55 release 2500x3600] JPEG ({jpg_size} B): /image={img_jpg_ms:.2}ms ({} B), /view(direct)={view_jpg_ms:.2}ms ({} B), forced_reencode={forced_jpg_ms:.2}ms ({} B)",
            r_img_jpg.body.len(),
            r_view_jpg.body.len(),
            forced_jpg_downscale.map_or(0, |(b, _)| b.len()),
        );
        eprintln!(
            "[SHI-55 release 2500x3600] PNG ({png_size} B): /image={img_png_ms:.2}ms ({} B), /view(cold)={view_png_cold_ms:.2}ms ({} B), /view(warm)={view_png_warm_ms:.2}ms ({} B)",
            r_img_png.body.len(),
            r_view_png_cold.body.len(),
            r_view_png_warm.body.len(),
        );
        assert_eq!(r_img_jpg.status, 200);
        assert_eq!(r_view_jpg.status, 200);
        assert_eq!(r_view_png_cold.status, 200);
        assert_eq!(r_view_png_warm.status, 200);
    }
}
