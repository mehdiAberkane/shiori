import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AnimatedGifCanvas,
  MAX_CACHED_GIF_FRAMES,
} from "./AnimatedGifCanvas";

describe("AnimatedGifCanvas sliding-window decoder (SHI-51)", () => {
  const origImageDecoder = (globalThis as Record<string, unknown>).ImageDecoder;
  const origCreateImageBitmap = (globalThis as Record<string, unknown>)
    .createImageBitmap;
  const origFetch = globalThis.fetch;

  afterEach(() => {
    cleanup();
    (globalThis as Record<string, unknown>).ImageDecoder = origImageDecoder;
    (globalThis as Record<string, unknown>).createImageBitmap =
      origCreateImageBitmap;
    globalThis.fetch = origFetch;
    vi.restoreAllMocks();
  });

  it("supports GIFs with >300 frames without truncation and bounds live ImageBitmaps", async () => {
    let liveBitmaps = 0;
    let peakBitmaps = 0;
    const decodedIndices: number[] = [];

    class FakeImageDecoder {
      tracks = {
        ready: Promise.resolve(),
        selectedTrack: { frameCount: 450 },
      };
      async decode({ frameIndex }: { frameIndex: number }) {
        decodedIndices.push(frameIndex);
        return {
          image: {
            displayWidth: 64,
            displayHeight: 64,
            duration: 20_000,
            close: vi.fn(),
          },
        };
      }
      close = vi.fn();
    }

    (globalThis as Record<string, unknown>).ImageDecoder = FakeImageDecoder;
    (globalThis as Record<string, unknown>).createImageBitmap = vi.fn(
      async () => {
        liveBitmaps += 1;
        peakBitmaps = Math.max(peakBitmaps, liveBitmaps);
        return {
          width: 64,
          height: 64,
          close: () => {
            liveBitmaps -= 1;
          },
        };
      },
    );
    globalThis.fetch = vi.fn(
      async () =>
        ({
          ok: true,
          arrayBuffer: async () => new ArrayBuffer(16),
        }) as unknown as Response,
    );

    const onFrameCountChange = vi.fn();
    const { rerender, unmount } = render(
      <AnimatedGifCanvas
        src="shiori://localhost/image/gif_long"
        alt="Long GIF"
        className="h-full w-full"
        playing={false}
        speed={1}
        frameIndex={0}
        onFrameCountChange={onFrameCountChange}
      />,
    );

    await waitFor(() => {
      expect(onFrameCountChange).toHaveBeenCalledWith(450);
    });
    expect(screen.getByRole("img", { name: "Long GIF" }).tagName).toBe("CANVAS");

    // Step through 12 frames including frames past 300 (e.g. 350..361)
    for (let f = 350; f < 362; f++) {
      rerender(
        <AnimatedGifCanvas
          src="shiori://localhost/image/gif_long"
          alt="Long GIF"
          className="h-full w-full"
          playing={false}
          speed={1}
          frameIndex={f}
          onFrameCountChange={onFrameCountChange}
        />,
      );
      await waitFor(() => {
        expect(decodedIndices).toContain(f);
      });
    }

    // Sliding window must never retain more than MAX_CACHED_GIF_FRAMES bitmaps
    expect(peakBitmaps).toBeLessThanOrEqual(MAX_CACHED_GIF_FRAMES + 1);
    expect(liveBitmaps).toBeLessThanOrEqual(MAX_CACHED_GIF_FRAMES);

    unmount();
    expect(liveBitmaps).toBe(0);
  });
});
