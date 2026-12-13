import { useCallback, useEffect, useRef, useState } from "react";
import {
  type GifPlaybackSpeed,
  computeGifFrameDelayMs,
  stepGifFrame,
} from "../lib/viewerZoom";

/** Maximum number of decoded `ImageBitmap` frames kept in memory at once (SHI-51). */
export const MAX_CACHED_GIF_FRAMES = 6;
/** Throttle interval for syncing the active frame index back to the parent progress bar. */
const PARENT_SYNC_INTERVAL_MS = 180;

interface AnimatedGifCanvasProps {
  src: string;
  alt: string;
  className: string;
  playing: boolean;
  speed: GifPlaybackSpeed;
  frameIndex: number;
  onFrameCountChange?: (count: number) => void;
  onFrameIndexChange?: (index: number) => void;
}

interface DecodedGifFrame {
  bitmap: ImageBitmap;
  delayMs: number;
}

interface ImageDecoderInstance {
  tracks: {
    ready: Promise<void>;
    selectedTrack: { frameCount: number } | null;
  };
  decode: (options: { frameIndex: number }) => Promise<{
    image: {
      displayWidth: number;
      displayHeight: number;
      duration?: number | null;
      close: () => void;
    };
  }>;
  close: () => void;
}

type ImageDecoderCtor = new (init: {
  data: BufferSource;
  type: string;
}) => ImageDecoderInstance;

/**
 * Renders an animated GIF with frame-accurate play/pause, stepping, and speed
 * controls when the Chromium/WebView2 WebCodecs `ImageDecoder` API is available.
 *
 * Decodes frames on demand inside a bounded sliding window (`MAX_CACHED_GIF_FRAMES`),
 * supports arbitrarily long GIFs (> 300 frames without truncation), and throttles
 * parent frame-index updates so playback does not re-render `ImageViewer` 50x/sec.
 */
export function AnimatedGifCanvas({
  src,
  alt,
  className,
  playing,
  speed,
  frameIndex,
  onFrameCountChange,
  onFrameIndexChange,
}: AnimatedGifCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const decoderRef = useRef<ImageDecoderInstance | null>(null);
  const frameCacheRef = useRef<Map<number, DecodedGifFrame>>(new Map());
  const localFrameRef = useRef<number>(frameIndex);
  const lastParentSyncMsRef = useRef<number>(0);
  const [frameCount, setFrameCount] = useState(0);
  const [fallbackToImg, setFallbackToImg] = useState(false);

  const clearCache = useCallback(() => {
    for (const frame of frameCacheRef.current.values()) {
      frame.bitmap.close();
    }
    frameCacheRef.current.clear();
  }, []);

  const decodeFrameOnDemand = useCallback(
    async (
      decoder: ImageDecoderInstance,
      index: number,
      total: number,
    ): Promise<DecodedGifFrame | null> => {
      if (total <= 0) return null;
      const normalized = ((index % total) + total) % total;
      const cache = frameCacheRef.current;
      const existing = cache.get(normalized);
      if (existing) {
        // Refresh LRU position
        cache.delete(normalized);
        cache.set(normalized, existing);
        return existing;
      }
      const { image } = await decoder.decode({ frameIndex: normalized });
      const bitmap = await createImageBitmap(
        image as unknown as CanvasImageSource,
      );
      const delayMs = image.duration
        ? Math.max(20, Math.round(image.duration / 1000))
        : 100;
      image.close();

      const entry: DecodedGifFrame = { bitmap, delayMs };
      cache.set(normalized, entry);
      while (cache.size > MAX_CACHED_GIF_FRAMES) {
        const oldestKey = cache.keys().next().value;
        if (oldestKey === undefined) break;
        const evicted = cache.get(oldestKey);
        evicted?.bitmap.close();
        cache.delete(oldestKey);
      }
      return entry;
    },
    [],
  );

  const drawFrameToCanvas = useCallback((frame: DecodedGifFrame) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (
      canvas.width !== frame.bitmap.width ||
      canvas.height !== frame.bitmap.height
    ) {
      canvas.width = frame.bitmap.width;
      canvas.height = frame.bitmap.height;
    }
    const ctx = canvas.getContext("2d");
    ctx?.clearRect(0, 0, canvas.width, canvas.height);
    ctx?.drawImage(frame.bitmap, 0, 0);
  }, []);

  // Initialize streaming ImageDecoder without eagerly decoding all frames
  useEffect(() => {
    const Decoder = (
      globalThis as unknown as { ImageDecoder?: ImageDecoderCtor }
    ).ImageDecoder;
    if (
      typeof Decoder !== "function" ||
      typeof createImageBitmap !== "function"
    ) {
      setFrameCount(0);
      setFallbackToImg(true);
      onFrameCountChange?.(0);
      return;
    }

    let cancelled = false;
    setFallbackToImg(false);
    setFrameCount(0);
    localFrameRef.current = 0;

    void (async () => {
      try {
        const res = await fetch(src);
        if (!res.ok || cancelled) {
          if (!cancelled) setFallbackToImg(true);
          return;
        }
        const buf = await res.arrayBuffer();
        if (cancelled) return;
        const decoder = new Decoder({ data: buf, type: "image/gif" });
        await decoder.tracks.ready;
        const total = decoder.tracks.selectedTrack?.frameCount ?? 0;
        if (total <= 1 || cancelled) {
          decoder.close();
          if (!cancelled) setFallbackToImg(true);
          return;
        }
        decoderRef.current = decoder;
        setFrameCount(total);
        onFrameCountChange?.(total);

        const firstFrame = await decodeFrameOnDemand(decoder, 0, total);
        if (!cancelled && firstFrame) {
          drawFrameToCanvas(firstFrame);
        }
      } catch {
        clearCache();
        decoderRef.current?.close();
        decoderRef.current = null;
        if (!cancelled) {
          setFrameCount(0);
          setFallbackToImg(true);
          onFrameCountChange?.(0);
        }
      }
    })();

    return () => {
      cancelled = true;
      clearCache();
      decoderRef.current?.close();
      decoderRef.current = null;
    };
  }, [clearCache, decodeFrameOnDemand, drawFrameToCanvas, onFrameCountChange, src]);

  // Sync external manual seeks / frame steps (e.g. while paused or clicking step buttons)
  useEffect(() => {
    if (frameCount <= 0) return;
    const decoder = decoderRef.current;
    if (!decoder) return;
    const normalized = ((frameIndex % frameCount) + frameCount) % frameCount;
    if (playing && normalized === localFrameRef.current) {
      return;
    }
    localFrameRef.current = normalized;
    let cancelled = false;
    void decodeFrameOnDemand(decoder, normalized, frameCount)
      .then((frame) => {
        if (!cancelled && frame) {
          drawFrameToCanvas(frame);
        }
      })
      .catch(() => {
        // Ignore decode cancellation
      });
    return () => {
      cancelled = true;
    };
  }, [decodeFrameOnDemand, drawFrameToCanvas, frameCount, frameIndex, playing]);

  // Self-driven playback loop with on-demand decoding and throttled parent sync
  useEffect(() => {
    if (!playing || frameCount <= 1) return;
    const decoder = decoderRef.current;
    if (!decoder) return;

    let cancelled = false;
    let timerId: number | null = null;

    const tick = async () => {
      if (cancelled) return;
      const currentIdx = localFrameRef.current;
      try {
        const frame = await decodeFrameOnDemand(decoder, currentIdx, frameCount);
        if (cancelled || !frame) return;
        drawFrameToCanvas(frame);

        const nextIdx = stepGifFrame(currentIdx, frameCount, 1);
        // Opportunistically pre-decode only the immediate next frame in the sliding window
        void decodeFrameOnDemand(decoder, nextIdx, frameCount).catch(() => {});

        const delay = computeGifFrameDelayMs(frame.delayMs, speed);
        timerId = window.setTimeout(() => {
          if (cancelled) return;
          localFrameRef.current = nextIdx;
          const now = Date.now();
          if (
            onFrameIndexChange &&
            now - lastParentSyncMsRef.current >= PARENT_SYNC_INTERVAL_MS
          ) {
            lastParentSyncMsRef.current = now;
            onFrameIndexChange(nextIdx);
          }
          void tick();
        }, delay);
      } catch {
        // Ignore transient decode error on unmount
      }
    };

    void tick();

    return () => {
      cancelled = true;
      if (timerId !== null) {
        window.clearTimeout(timerId);
      }
      if (onFrameIndexChange) {
        onFrameIndexChange(localFrameRef.current);
      }
    };
  }, [
    decodeFrameOnDemand,
    drawFrameToCanvas,
    frameCount,
    onFrameIndexChange,
    playing,
    speed,
  ]);

  if (!fallbackToImg) {
    return (
      <canvas
        ref={canvasRef}
        role="img"
        aria-label={alt}
        className={className}
        draggable={false}
      />
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      className={className}
      draggable={false}
    />
  );
}
