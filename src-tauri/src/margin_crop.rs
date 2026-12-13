use std::io::Cursor;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::Path;

use image::{DynamicImage, GenericImageView, ImageReader};
use serde::{Deserialize, Serialize};

const ANALYSIS_MAX_DIM: u32 = 256;
const WHITE_MARGIN_THRESHOLD: u8 = 238;
const BLACK_MARGIN_THRESHOLD: u8 = 20;
const UNIFORM_ROW_RATIO_NUM: usize = 97;
const UNIFORM_ROW_RATIO_DEN: usize = 100;
const MAX_CROP_FRACTION: f32 = 0.30;

/// Fractional margins (`0.0..=0.30`) detected on each side of a manga/comic page.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MarginCropRect {
    pub top: f32,
    pub right: f32,
    pub bottom: f32,
    pub left: f32,
}

impl MarginCropRect {
    pub const ZERO: Self = Self {
        top: 0.0,
        right: 0.0,
        bottom: 0.0,
        left: 0.0,
    };
}

fn is_margin_pixel(luma: u8, detect_white: bool) -> bool {
    if detect_white {
        luma >= WHITE_MARGIN_THRESHOLD
    } else {
        luma <= BLACK_MARGIN_THRESHOLD
    }
}

fn detect_margins_for_polarity(gray: &image::GrayImage, detect_white: bool) -> MarginCropRect {
    let (w, h) = gray.dimensions();
    if w < 16 || h < 16 {
        return MarginCropRect::ZERO;
    }

    let row_is_margin = |y: u32| -> bool {
        let mut count = 0usize;
        for x in 0..w {
            if is_margin_pixel(gray.get_pixel(x, y)[0], detect_white) {
                count += 1;
            }
        }
        count * UNIFORM_ROW_RATIO_DEN >= (w as usize) * UNIFORM_ROW_RATIO_NUM
    };

    let col_is_margin = |x: u32| -> bool {
        let mut count = 0usize;
        for y in 0..h {
            if is_margin_pixel(gray.get_pixel(x, y)[0], detect_white) {
                count += 1;
            }
        }
        count * UNIFORM_ROW_RATIO_DEN >= (h as usize) * UNIFORM_ROW_RATIO_NUM
    };

    let mut top = 0u32;
    while top < h && row_is_margin(top) {
        top += 1;
    }
    let mut bottom = 0u32;
    while bottom < h.saturating_sub(top) && row_is_margin(h - 1 - bottom) {
        bottom += 1;
    }
    let mut left = 0u32;
    while left < w && col_is_margin(left) {
        left += 1;
    }
    let mut right = 0u32;
    while right < w.saturating_sub(left) && col_is_margin(w - 1 - right) {
        right += 1;
    }

    // Blank / solid-color page guard: never crop if remaining content < 30% in either axis
    let remaining_w = w.saturating_sub(left + right);
    let remaining_h = h.saturating_sub(top + bottom);
    if remaining_w * 10 < w * 3 || remaining_h * 10 < h * 3 {
        return MarginCropRect::ZERO;
    }

    #[allow(clippy::cast_precision_loss)]
    let wf = w as f32;
    #[allow(clippy::cast_precision_loss)]
    let hf = h as f32;

    #[allow(clippy::cast_precision_loss)]
    MarginCropRect {
        top: (top as f32 / hf).min(MAX_CROP_FRACTION),
        right: (right as f32 / wf).min(MAX_CROP_FRACTION),
        bottom: (bottom as f32 / hf).min(MAX_CROP_FRACTION),
        left: (left as f32 / wf).min(MAX_CROP_FRACTION),
    }
}

/// Detects uniform white or black page margins on a downscaled copy of `image`.
#[must_use]
pub fn detect_margins_from_image(image: &DynamicImage) -> MarginCropRect {
    let (w, h) = image.dimensions();
    if w < 16 || h < 16 {
        return MarginCropRect::ZERO;
    }
    let small = image
        .thumbnail(ANALYSIS_MAX_DIM, ANALYSIS_MAX_DIM)
        .to_luma8();
    let white = detect_margins_for_polarity(&small, true);
    let black = detect_margins_for_polarity(&small, false);

    let white_sum = white.top + white.right + white.bottom + white.left;
    let black_sum = black.top + black.right + black.bottom + black.left;
    if white_sum >= black_sum { white } else { black }
}

use crate::thumbnails::{MAX_SOURCE_IMAGE_BYTES, build_decoder_limits};

/// Detects margins from an image file on disk under `catch_unwind` with the same
/// file-size and decoder memory/dimension limits as the thumbnail pipeline (SHI-59).
///
/// # Errors
///
/// Returns an error string if the file exceeds limits, decoding fails, or panics.
pub fn detect_margins_from_path(path: &Path) -> Result<MarginCropRect, String> {
    let meta = std::fs::metadata(path)
        .map_err(|e| format!("failed to inspect image for margin detection: {e}"))?;
    if meta.len() > MAX_SOURCE_IMAGE_BYTES {
        return Err("image exceeds maximum allowed size for margin detection".to_string());
    }
    let path_buf = path.to_path_buf();
    catch_unwind(AssertUnwindSafe(move || {
        let mut reader = ImageReader::open(&path_buf)
            .map_err(|e| format!("failed to open image for margin detection: {e}"))?
            .with_guessed_format()
            .map_err(|e| format!("failed to detect image format: {e}"))?;
        reader.limits(build_decoder_limits());
        let decoded = reader
            .decode()
            .map_err(|e| format!("failed to decode image for margin detection: {e}"))?;
        Ok(detect_margins_from_image(&decoded))
    }))
    .map_err(|_| "margin detector panicked on malformed image".to_string())?
}

/// Detects margins from raw image bytes in memory under `catch_unwind` with the same
/// size and decoder memory/dimension limits as the thumbnail pipeline (SHI-59).
///
/// # Errors
///
/// Returns an error string if the buffer exceeds limits, decoding fails, or panics.
pub fn detect_margins_from_bytes(bytes: &[u8]) -> Result<MarginCropRect, String> {
    if (bytes.len() as u64) > MAX_SOURCE_IMAGE_BYTES {
        return Err("archive image exceeds maximum allowed size for margin detection".to_string());
    }
    let owned = bytes.to_vec();
    catch_unwind(AssertUnwindSafe(move || {
        let mut reader = ImageReader::new(Cursor::new(owned))
            .with_guessed_format()
            .map_err(|e| format!("failed to detect image format: {e}"))?;
        reader.limits(build_decoder_limits());
        let decoded = reader
            .decode()
            .map_err(|e| format!("failed to decode archive image for margin detection: {e}"))?;
        Ok(detect_margins_from_image(&decoded))
    }))
    .map_err(|_| "margin detector panicked on malformed archive image".to_string())?
}

#[cfg(test)]
mod tests {
    use image::{Rgb, RgbImage};

    use super::*;

    #[test]
    fn detects_white_and_black_margins_cleanly() {
        // 200x300 page with white margins (20px left/right = 10%, 30px top/bottom = 10%)
        let white_bordered = DynamicImage::ImageRgb8(RgbImage::from_fn(200, 300, |x, y| {
            if (20..180).contains(&x) && (30..270).contains(&y) {
                Rgb([40, 40, 40])
            } else {
                Rgb([255, 255, 255])
            }
        }));
        let w_crop = detect_margins_from_image(&white_bordered);
        assert!(w_crop.left > 0.08 && w_crop.left < 0.13);
        assert!(w_crop.right > 0.08 && w_crop.right < 0.13);
        assert!(w_crop.top > 0.08 && w_crop.top < 0.13);
        assert!(w_crop.bottom > 0.08 && w_crop.bottom < 0.13);

        // 200x300 page with black margins (30px left/right = 15%)
        let black_bordered = DynamicImage::ImageRgb8(RgbImage::from_fn(200, 300, |x, y| {
            if (30..170).contains(&x) && (15..285).contains(&y) {
                Rgb([210, 210, 210])
            } else {
                Rgb([0, 0, 0])
            }
        }));
        let b_crop = detect_margins_from_image(&black_bordered);
        assert!(b_crop.left > 0.12 && b_crop.left < 0.18);
        assert!(b_crop.right > 0.12 && b_crop.right < 0.18);
    }

    #[test]
    fn returns_zero_crop_for_blank_page_and_full_bleed_double_page() {
        // Blank white page -> zero crop (never crop everything)
        let blank = DynamicImage::ImageRgb8(RgbImage::from_pixel(200, 300, Rgb([255, 255, 255])));
        assert_eq!(detect_margins_from_image(&blank), MarginCropRect::ZERO);

        // Full-bleed double page (400x300) with art reaching all edges -> zero crop
        let full_bleed = DynamicImage::ImageRgb8(RgbImage::from_fn(400, 300, |x, y| {
            Rgb([((x + y) % 180 + 40) as u8, 90, 120])
        }));
        assert_eq!(detect_margins_from_image(&full_bleed), MarginCropRect::ZERO);
    }

    #[test]
    fn rejects_hostile_out_of_limits_png_in_margin_detection() {
        let mut crafted_png = vec![
            0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, b'I', b'H',
            b'D', b'R',
        ];
        crafted_png.extend_from_slice(&40_000u32.to_be_bytes());
        crafted_png.extend_from_slice(&40_000u32.to_be_bytes());
        crafted_png.extend_from_slice(&[8, 2, 0, 0, 0]);
        crafted_png.extend_from_slice(&[0x00, 0x00, 0x00, 0x00]);

        let res = detect_margins_from_bytes(&crafted_png);
        assert!(
            res.is_err(),
            "margin detector must reject images exceeding decoder dimension/memory limits"
        );
    }
}
