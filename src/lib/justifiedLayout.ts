import type { ImageEntry } from "../types/catalog";

const WIDE_PAGE_RATIO_THRESHOLD = 1.15;
const FALLBACK_ASPECT_RATIO = 0.72; // typical portrait manga page

export interface JustifiedRowItem {
  index: number;
  width: number;
  height: number;
}

export interface JustifiedRow {
  items: JustifiedRowItem[];
  height: number;
  top: number;
}

export interface JustifiedLayoutResult {
  rows: JustifiedRow[];
  totalHeight: number;
}

/**
 * Returns true when an image has landscape/double-page proportions (SHI-160).
 */
export function isWideDoublePage(
  image: Pick<ImageEntry, "width" | "height">,
): boolean {
  if (!image.width || !image.height || image.width <= 0 || image.height <= 0) {
    return false;
  }
  return image.width > image.height * WIDE_PAGE_RATIO_THRESHOLD;
}

function getAspectRatio(image: Pick<ImageEntry, "width" | "height">): number {
  if (image.width && image.height && image.width > 0 && image.height > 0) {
    return Math.max(0.25, Math.min(4.0, image.width / image.height));
  }
  return FALLBACK_ASPECT_RATIO;
}

/**
 * Computes justified rows preserving each image's real aspect ratio without
 * cropping (SHI-160). Complete rows scale to fill `containerWidth`; the final
 * incomplete row keeps `targetRowHeight` so single items never stretch awkwardly.
 */
export function computeJustifiedRows(
  images: ReadonlyArray<Pick<ImageEntry, "width" | "height">>,
  containerWidth: number,
  targetRowHeight: number,
  gap: number,
): JustifiedLayoutResult {
  const safeWidth = Math.max(240, containerWidth);
  const safeTargetHeight = Math.max(100, targetRowHeight);
  const safeGap = Math.max(0, gap);

  const rows: JustifiedRow[] = [];
  let cursor = 0;
  let top = 0;

  while (cursor < images.length) {
    const rowIndices: number[] = [];
    const rowRatios: number[] = [];
    let aspectSum = 0;

    while (cursor < images.length) {
      const ratio = getAspectRatio(images[cursor]);
      rowIndices.push(cursor);
      rowRatios.push(ratio);
      aspectSum += ratio;
      cursor += 1;

      const gapsWidth = safeGap * Math.max(0, rowIndices.length - 1);
      const naturalRowWidth = aspectSum * safeTargetHeight + gapsWidth;
      if (naturalRowWidth >= safeWidth) {
        break;
      }
    }

    const isLastRow = cursor >= images.length;
    const gapsWidth = safeGap * Math.max(0, rowIndices.length - 1);
    const availableForImages = Math.max(100, safeWidth - gapsWidth);
    const exactHeight = availableForImages / Math.max(0.1, aspectSum);

    // For the final incomplete row, avoid blowing up height beyond targetRowHeight * 1.15
    const rowHeight = Math.round(
      isLastRow && exactHeight > safeTargetHeight * 1.15
        ? safeTargetHeight
        : Math.max(80, Math.min(safeTargetHeight * 1.5, exactHeight)),
    );

    const items: JustifiedRowItem[] = rowIndices.map((index, i) => ({
      index,
      width: Math.max(48, Math.round(rowRatios[i] * rowHeight)),
      height: rowHeight,
    }));

    rows.push({ items, height: rowHeight, top });
    top += rowHeight + safeGap;
  }

  return {
    rows,
    totalHeight: rows.length > 0 ? Math.max(0, top - safeGap) : 0,
  };
}
