use std::fs;

use crate::catalog::{AccessError, CatalogService};
use crate::thumb_queue::{CancellationToken, ThumbnailQueue};
use crate::thumbnails::{
    MAX_SOURCE_IMAGE_BYTES, ThumbnailSize, cache_stem_for, get_or_create_thumbnail_sized,
    library_cache_dir, try_read_cached_thumbnail,
};

pub struct ProtocolResponse {
    pub status: u16,
    pub content_type: &'static str,
    pub body: Vec<u8>,
}

/// Pure, synchronous handler for `shiori://localhost/<kind>/<image_id>` (and
/// `http://shiori.localhost/<kind>/<image_id>` on Windows WebView2).
///
/// Supported routes:
/// - `/image/<image_id>` -> full original image bytes with exact MIME type
/// - `/thumb/<image_id>` -> cached 360px grid thumbnail bytes (JPEG or WebP if transparent)
/// - `/thumb/compact/<image_id>` -> cached 96px compact thumbnail bytes
#[must_use]
pub fn handle_protocol_request(catalog: &CatalogService, uri_path: &str) -> ProtocolResponse {
    let trimmed = uri_path.trim_matches('/');
    let Some((kind, raw_rest)) = trimmed.split_once('/') else {
        return plain_error(400, b"invalid shiori protocol route");
    };

    let (thumb_size, raw_id) = if kind == "thumb" {
        if let Some(id) = raw_rest.strip_prefix("compact/") {
            (ThumbnailSize::Compact, id)
        } else if let Some(id) = raw_rest.strip_prefix("grid/") {
            (ThumbnailSize::Grid, id)
        } else {
            (ThumbnailSize::Grid, raw_rest)
        }
    } else {
        (ThumbnailSize::Grid, raw_rest)
    };

    // Strip any query string or extra segment, and enforce safe identifier charset
    let image_id = raw_id.split('?').next().unwrap_or("");
    if image_id.is_empty()
        || image_id.len() > 80
        || !image_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_')
    {
        return plain_error(400, b"invalid image identifier");
    }

    let record = match catalog.resolve_verified_image(image_id) {
        Ok(rec) => rec,
        Err(AccessError::NotFound) => return plain_error(404, b"image not found"),
        Err(AccessError::Forbidden) => return plain_error(403, b"access denied"),
    };

    match kind {
        "image" => {
            if record.size_bytes > MAX_SOURCE_IMAGE_BYTES {
                return plain_error(413, b"image exceeds size limit");
            }
            match fs::read(&record.absolute_path) {
                Ok(bytes) => ProtocolResponse {
                    status: 200,
                    content_type: mime_for_extension(record.extension),
                    body: bytes,
                },
                Err(_) => plain_error(404, b"failed to read image file"),
            }
        }
        "thumb" => {
            let lib_cache = library_cache_dir(catalog.thumbnails_dir(), &record.library_id);

            // Fast path: disk cache hits bypass the generation queue completely
            if let Some((bytes, mime)) = try_read_cached_thumbnail(
                &lib_cache,
                &record.image_id,
                record.size_bytes,
                record.modified_ms,
                thumb_size,
            ) {
                return ProtocolResponse {
                    status: 200,
                    content_type: mime,
                    body: bytes,
                };
            }

            if record.extension == "gif" {
                catalog.ensure_gif_animated_checked(&record.image_id, &record.absolute_path);
            }

            let cache_key = cache_stem_for(
                &record.image_id,
                record.size_bytes,
                record.modified_ms,
                thumb_size,
            );
            let estimated_bytes = ThumbnailQueue::estimate_decode_memory(record.size_bytes);
            let cancel = CancellationToken::new();

            match catalog.thumb_queue().run_deduplicated(
                &cache_key,
                estimated_bytes,
                &cancel,
                || {
                    get_or_create_thumbnail_sized(
                        &lib_cache,
                        &record.image_id,
                        &record.absolute_path,
                        record.extension,
                        record.size_bytes,
                        record.modified_ms,
                        thumb_size,
                    )
                },
            ) {
                Ok((bytes, mime)) => ProtocolResponse {
                    status: 200,
                    content_type: mime,
                    body: bytes,
                },
                Err(_) => plain_error(500, b"failed to generate thumbnail"),
            }
        }
        _ => plain_error(404, b"unknown protocol endpoint"),
    }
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

fn plain_error(status: u16, msg: &[u8]) -> ProtocolResponse {
    ProtocolResponse {
        status,
        content_type: "text/plain; charset=utf-8",
        body: msg.to_vec(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::catalog::FolderPicker;
    use image::{DynamicImage, ImageFormat, Rgba, RgbaImage};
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
}
