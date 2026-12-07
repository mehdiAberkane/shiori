import { useEffect, useRef, useState } from "react";
import {
  type GifPlaybackSpeed,
  computeGifFrameDelayMs,
  stepGifFrame,
} from "../lib/viewerZoom";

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

type ImageDecoderCtor = new (init: {
  data: BufferSource;
  type: string;
}) => {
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
};

/**
 * Renders an animated GIF with frame-accurate play/pause, stepping, and speed
 * controls when the Chromium/WebView2 WebCodecs `ImageDecoder` API is available,
 * falling back gracefully to a standard `<img>` element otherwise.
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
  const framesRef = useRef<DecodedGifFrame[]>([]);
  const [decodedCount, setDecodedCount] = useState(0);

  useEffect(() => {
    const Decoder = (
      globalThis as unknown as { ImageDecoder?: ImageDecoderCtor }
    ).ImageDecoder;
    if (typeof Decoder !== "function" || typeof createImageBitmap !== "function") {
      setDecodedCount(0);
      onFrameCountChange?.(0);
      return;
    }

    let cancelled = false;
    const loaded: DecodedGifFrame[] = [];

    void (async () => {
      try {
        const res = await fetch(src);
        if (!res.ok || cancelled) return;
        const buf = await res.arrayBuffer();
        if (cancelled) return;
        const decoder = new Decoder({ data: buf, type: "image/gif" });
        await decoder.tracks.ready;
        const total = Math.min(
          decoder.tracks.selectedTrack?.frameCount ?? 0,
          300,
        );
        if (total <= 1 || cancelled) {
          decoder.close();
          return;
        }
        for (let i = 0; i < total; i++) {
          if (cancelled) break;
          const { image } = await decoder.decode({ frameIndex: i });
          const bitmap = await createImageBitmap(
            image as unknown as CanvasImageSource,
          );
          const delayMs = image.duration
            ? Math.max(20, Math.round(image.duration / 1000))
            : 100;
          image.close();
          loaded.push({ bitmap, delayMs });
        }
        decoder.close();
        if (cancelled) {
          for (const f of loaded) f.bitmap.close();
          return;
        }
        framesRef.current = loaded;
        setDecodedCount(loaded.length);
        onFrameCountChange?.(loaded.length);
      } catch {
        for (const f of loaded) f.bitmap.close();
        if (!cancelled) {
          setDecodedCount(0);
          onFrameCountChange?.(0);
        }
      }
    })();

    return () => {
      cancelled = true;
      for (const f of framesRef.current) {
        f.bitmap.close();
      }
      framesRef.current = [];
    };
  }, [onFrameCountChange, src]);

  // Draw the active frame onto the canvas whenever frameIndex or decodedCount changes
  useEffect(() => {
    if (decodedCount === 0) return;
    const canvas = canvasRef.current;
    const frame = framesRef.current[frameIndex % decodedCount];
    if (!canvas || !frame) return;
    if (canvas.width !== frame.bitmap.width || canvas.height !== frame.bitmap.height) {
      canvas.width = frame.bitmap.width;
      canvas.height = frame.bitmap.height;
    }
    const ctx = canvas.getContext("2d");
    ctx?.clearRect(0, 0, canvas.width, canvas.height);
    ctx?.drawImage(frame.bitmap, 0, 0);
  }, [decodedCount, frameIndex]);

  // Advance frames on a timer when playing
  useEffect(() => {
    if (!playing || decodedCount <= 1 || !onFrameIndexChange) return;
    const activeFrame = framesRef.current[frameIndex % decodedCount];
    const delay = computeGifFrameDelayMs(activeFrame?.delayMs ?? 100, speed);
    const timer = window.setTimeout(() => {
      onFrameIndexChange(stepGifFrame(frameIndex, decodedCount, 1));
    }, delay);
    return () => window.clearTimeout(timer);
  }, [decodedCount, frameIndex, onFrameIndexChange, playing, speed]);

  if (decodedCount > 0) {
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
