import { describe, expect, it } from "vitest";
import {
  buildShioriAssetUrl,
  cancelPendingThumbs,
  cancelPendingViews,
  checkForUpdate,
  clearQuickCopyDestination,
  clearThumbnailCache,
  convertFolderToCbzViaDialog,
  dismissMetadataLoadWarning,
  dismissTemporarySession,
  exportReadingDataViaDialog,
  extractArchiveFolderViaDialog,
  findDuplicateFolders,
  getAppInfo,
  getAppSettings,
  getFolderComicInfo,
  getImageUrl,
  getMetadataLoadWarning,
  getQuickCopyDestination,
  getReadingQueue,
  getThumbnailCacheStats,
  getThumbnailUrl,
  getViewImageUrl,
  importReadingDataViaDialog,
  listBookmarks,
  listFavoriteFolders,
  listFolderMetadata,
  listReadingProgress,
  listTagColors,
  restoreLatestMetadataBackup,
  selectViewWidthTier,
  setFolderCustomCover,
  setFolderFavorite,
  setFolderRating,
  setFolderTags,
  setReadingQueue,
  setTagColor,
  subscribeExternalOpenEvents,
  subscribeFolderImagesUpdatedEvents,
  subscribeFolderLoadProgressEvents,
  subscribeUpdateProgressEvents,
  subscribeWatcherStatusEvents,
  updateAppSettings,
  updateReadingProgress,
  warmFolderThumbnails,
} from "./backend";

describe("backend protocol URLs", () => {
  it("builds safe shiori:// custom protocol URLs for thumbnails and full images", () => {
    expect(buildShioriAssetUrl("thumb", "img_abc123")).toBe(
      "http://shiori.localhost/thumb/img_abc123",
    );
    expect(buildShioriAssetUrl("thumb", "img_abc123", "compact")).toBe(
      "http://shiori.localhost/thumb/compact/img_abc123",
    );
    expect(
      buildShioriAssetUrl("thumb", "img_abc123", "medium", "1760000000000-42000"),
    ).toBe(
      "http://shiori.localhost/thumb/medium/img_abc123?v=1760000000000-42000",
    );
    expect(buildShioriAssetUrl("image", "img_abc123")).toBe(
      "http://shiori.localhost/image/img_abc123",
    );
  });

  it("appends version query parameter and changes URL when file mtime or size changes", () => {
    const v1 = buildShioriAssetUrl("thumb", "img_abc123", "grid", {
      modifiedMs: 1_760_000_000_000,
      sizeBytes: 42_000,
    });
    const v2 = buildShioriAssetUrl("thumb", "img_abc123", "grid", {
      modifiedMs: 1_760_000_005_000,
      sizeBytes: 42_000,
    });
    const v3 = buildShioriAssetUrl("image", "img_abc123", "grid", {
      modifiedMs: 1_760_000_000_000,
      sizeBytes: 43_000,
    });

    expect(v1).toBe(
      "http://shiori.localhost/thumb/img_abc123?v=1760000000000-42000",
    );
    expect(v2).not.toBe(v1);
    expect(v3).toBe(
      "http://shiori.localhost/image/img_abc123?v=1760000000000-43000",
    );
  });

  it("snaps view widths to fixed tiers and builds /view URLs", () => {
    expect(selectViewWidthTier(900)).toBe(1280);
    expect(selectViewWidthTier(1920)).toBe(1920);
    expect(selectViewWidthTier(2500)).toBe(2560);
    expect(selectViewWidthTier(5000)).toBe(3840);

    expect(
      buildShioriAssetUrl(
        "view",
        "img_abc123",
        "grid",
        { modifiedMs: 1_760_000_000_000, sizeBytes: 5_000_000 },
        1500,
      ),
    ).toBe(
      "http://shiori.localhost/view/img_abc123?w=1920&v=1760000000000-5000000",
    );
    expect(getViewImageUrl("img_demo_ch1_1", 1920).startsWith("data:image/svg+xml")).toBe(
      true,
    );
  });

  it("falls back to SVG data URIs outside Tauri runtime", async () => {
    expect(getImageUrl("img_demo_ch1_1").startsWith("data:image/svg+xml")).toBe(
      true,
    );
    expect(await findDuplicateFolders()).toEqual([]);
    expect(await convertFolderToCbzViaDialog("fld_1")).toBeNull();
    expect(await extractArchiveFolderViaDialog("fld_1")).toBeNull();
    expect(
      (await setFolderCustomCover("fld_1", "img_9")).customCoverImageId,
    ).toBe("img_9");
    expect(await getFolderComicInfo("fld_1")).toBeNull();
    const exported = await exportReadingDataViaDialog();
    expect(exported).not.toBeNull();
    expect(typeof exported?.folderCount).toBe("number");
    const imported = await importReadingDataViaDialog();
    expect(imported).not.toBeNull();
    expect(await cancelPendingViews([])).toBe(0);
    expect(await cancelPendingThumbs([])).toBe(0);
    expect(await warmFolderThumbnails("fld_1", 16)).toBe(0);
    await dismissTemporarySession();
    expect(typeof (await listFolderMetadata())).toBe("object");
    expect((await getAppInfo()).name).toBeTruthy();
    expect((await getAppSettings()).theme).toBeTruthy();
    expect(typeof (await getThumbnailCacheStats()).fileCount).toBe("number");
    expect(Array.isArray(await getReadingQueue())).toBe(true);
    expect(await getMetadataLoadWarning()).toBeNull();
    await dismissMetadataLoadWarning();
    expect(await getQuickCopyDestination()).toBeNull();
    await clearQuickCopyDestination();
    expect(Array.isArray(await listBookmarks())).toBe(true);
    expect(Array.isArray(await listFavoriteFolders())).toBe(true);
    expect(typeof (await listReadingProgress())).toBe("object");
    expect(typeof (await listTagColors())).toBe("object");
    expect(await checkForUpdate()).not.toBeNull();
    expect(await clearThumbnailCache()).toBeDefined();
    expect(typeof (await setFolderFavorite("fld_1", true))).toBe("boolean");
    expect((await setFolderRating("fld_1", 5)).rating).toBe(5);
    expect(Array.isArray((await setFolderTags("fld_1", ["manga"])).tags)).toBe(
      true,
    );
    expect(Array.isArray(await setReadingQueue(["fld_1"]))).toBe(true);
    expect(typeof (await setTagColor("manga", "rose"))).toBe("object");
    const settings = await getAppSettings();
    expect((await updateAppSettings(settings)).theme).toBe(settings.theme);
    expect(
      (await updateReadingProgress("fld_1", 0, 10)).folderId,
    ).toBe("fld_1");
    expect((await restoreLatestMetadataBackup()).folderCount).toBeGreaterThanOrEqual(0);
    (await subscribeExternalOpenEvents(() => {}))();
    (await subscribeFolderImagesUpdatedEvents(() => {}))();
    (await subscribeFolderLoadProgressEvents(() => {}))();
    (await subscribeUpdateProgressEvents(() => {}))();
    (await subscribeWatcherStatusEvents(() => {}))();
    expect(
      getThumbnailUrl("img_demo_ch1_1", "medium", "1-2").startsWith(
        "data:image/svg+xml",
      ),
    ).toBe(true);
  });
});
