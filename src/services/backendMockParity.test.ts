import { afterEach, describe, expect, it } from "vitest";
import { resetMockBackend } from "../dev/mockBackend";
import * as backend from "./backend";
import backendSrc from "./backend.ts?raw";

afterEach(() => {
  resetMockBackend();
});

describe("Backend / mockBackend parity (SHI-118)", () => {
  it("delegates every Tauri invoke command in backend.ts to a mockBackend function", () => {
    const fnRegex =
      /export async function (\w+)\([^)]*\)[^{]*\{([\s\S]*?)\n\}/g;
    const missingMocks: string[] = [];

    let match: RegExpExecArray | null;
    while ((match = fnRegex.exec(backendSrc)) !== null) {
      const [, fnName, body] = match;
      if (!body.includes("invoke")) {
        continue;
      }
      if (!/\bmock[A-Z]\w*\(/.test(body)) {
        missingMocks.push(fnName);
      }
    }

    expect(missingMocks).toEqual([]);
  });

  it("preserves existing tags/favorite on setFolderCustomCover and runs all newly mocked commands", async () => {
    const libs = await backend.listLibraries();
    const folders = await backend.listLibraryFolders(libs[0].id);
    const ch1 = folders.find((f) => f.name === "Chapitre 1")!;
    const ch1Images = await backend.listFolderImages(ch1.id);

    await backend.setFolderFavorite(ch1.id, true);
    await backend.setFolderTags(ch1.id, ["Shonen"]);

    const updated = await backend.setFolderCustomCover(ch1.id, ch1Images[1].id);
    expect(updated.customCoverImageId).toBe(ch1Images[1].id);
    expect(updated.favorite).toBe(true);
    expect(updated.tags).toEqual(["Shonen"]);

    expect(await backend.cancelPendingViews([ch1Images[0].id])).toBe(0);
    expect(await backend.exportReadingDataViaDialog()).not.toBeNull();
    expect(await backend.importReadingDataViaDialog()).not.toBeNull();
    expect(await backend.getFolderComicInfo(ch1.id)).toMatchObject({
      title: "Chapitre 1",
    });
    expect(Array.isArray(await backend.findDuplicateFolders())).toBe(true);
    expect(await backend.convertFolderToCbzViaDialog(ch1.id)).toMatchObject({
      finalName: "Chapitre 1.cbz",
    });
    expect(
      await backend.extractArchiveFolderViaDialog(ch1.id),
    ).toMatchObject({
      operation: "extract_archive",
    });

    const events: Array<{ folderId: string; loaded: number; total: number }> = [];
    const unsub = await backend.subscribeFolderLoadProgressEvents((ev) =>
      events.push(ev),
    );
    await backend.listFolderImages(ch1.id);
    unsub();
    expect(events).toEqual([
      { folderId: ch1.id, loaded: ch1Images.length, total: ch1Images.length },
    ]);
  });
});
