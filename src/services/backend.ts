import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  mockAddLibrary,
  mockCancelPendingThumbs,
  mockCancelPendingViews,
  mockWarmFolderThumbnails,
  mockCheckForUpdate,
  mockClearQuickCopyDestination,
  mockClearThumbnailCache,
  mockConvertFolderToCbzViaDialog,
  mockCopyOrMoveFolder,
  mockDetectImageMargins,
  mockDismissMetadataLoadWarning,
  mockDismissTemporarySession,
  mockExportFolderViaDialog,
  mockExportReadingDataViaDialog,
  mockExtractArchiveFolderViaDialog,
  mockFindDuplicateFolders,
  mockGetAppInfo,
  mockGetAppSettings,
  mockGetFolderComicInfo,
  mockGetMetadataLoadWarning,
  mockGetQuickCopyDestination,
  mockGetReadingQueue,
  mockGetThumbnailCacheStats,
  mockImportReadingDataViaDialog,
  mockInstallLatestUpdate,
  mockListBookmarks,
  mockListFavoriteFolders,
  mockListFolderImages,
  mockListFolderMetadata,
  mockListLibraries,
  mockListLibraryFolders,
  mockListReadingProgress,
  mockListTagColors,
  mockPickQuickCopyDestination,
  mockPromoteTemporarySession,
  mockQuickCopyFolder,
  mockQuickCopyImage,
  mockRemoveBookmark,
  mockRemoveLibrary,
  mockRenameFolder,
  mockRescanLibrary,
  mockResetAppSettings,
  mockRestoreLatestMetadataBackup,
  mockSearchGlobalImages,
  mockSetFolderCustomCover,
  mockSetFolderFavorite,
  mockSetFolderRating,
  mockSetFolderReadingPreferences,
  mockSetFolderReadStatus,
  mockSetFolderTags,
  mockSetReadingQueue,
  mockSetTagColor,
  mockSvgCoverDataUri,
  mockTakePendingExternalOpen,
  mockTrashFolder,
  mockTrashImages,
  mockUpdateAppSettings,
  mockUpdateReadingProgress,
  mockUpsertBookmark,
  subscribeMockExternalOpenEvents,
  subscribeMockFolderLoadProgressEvents,
  subscribeMockLibraryChangedEvents,
  subscribeMockWatcherStatusEvents,
  subscribeMockScanEvents,
} from "../dev/mockBackend";
import type { MarginCropRect } from "../lib/readingComfort";
import type {
  AppInfo,
  AppSettings,
  BackupSummary,
  ComicInfo,
  ConflictPolicy,
  DuplicateGroup,
  ExternalOpenEvent,
  FolderEntry,
  FolderImagesUpdatedEvent,
  FolderLoadProgressEvent,
  FolderMetadata,
  FolderOpMode,
  FolderOpResult,
  ImageEntry,
  ImageSearchHit,
  LibraryChangedEvent,
  WatcherStatusEvent,
  LibraryScanSummary,
  LibrarySummary,
  MetadataLoadWarning,
  PageBookmark,
  ReadingProgress,
  ReadingStatus,
  ScanDoneEvent,
  ScanProgressEvent,
  SeriesReadingPreferences,
  ThumbnailCacheStats,
  UpdateInfo,
  UpdateProgressEvent,
} from "../types/catalog";

export type {
  AppInfo,
  AppSettings,
  ConflictPolicy,
  FolderEntry,
  FolderImagesUpdatedEvent,
  FolderLoadProgressEvent,
  FolderMetadata,
  FolderOpMode,
  FolderOpResult,
  ImageEntry,
  ImageSearchHit,
  LibraryChangedEvent,
  WatcherStatusEvent,
  LibraryScanSummary,
  LibrarySummary,
  MetadataLoadWarning,
  PageBookmark,
  ReadingProgress,
  ReadingStatus,
  ScanDoneEvent,
  ScanProgressEvent,
  SeriesReadingPreferences,
  ThumbnailCacheStats,
  UpdateInfo,
};

const SHIORI_PROTOCOL_ORIGIN = "http://shiori.localhost";

export type ThumbnailSize = "grid" | "medium" | "compact";

export const VIEW_WIDTH_TIERS = [1280, 1920, 2560, 3840] as const;

export function selectViewWidthTier(requestedWidthPx: number): number {
  const safe = Math.max(1, Math.round(requestedWidthPx));
  for (const tier of VIEW_WIDTH_TIERS) {
    if (safe <= tier) {
      return tier;
    }
  }
  return VIEW_WIDTH_TIERS[VIEW_WIDTH_TIERS.length - 1];
}

export interface AssetVersion {
  modifiedMs: number;
  sizeBytes: number;
}

export type AssetVersionParam = AssetVersion | string | null | undefined;

export function buildShioriAssetUrl(
  kind: "image" | "thumb" | "view",
  imageId: string,
  size: ThumbnailSize = "grid",
  version?: AssetVersionParam,
  viewWidthPx?: number,
): string {
  const base =
    kind === "thumb" && size === "compact"
      ? `${SHIORI_PROTOCOL_ORIGIN}/thumb/compact/${encodeURIComponent(imageId)}`
      : kind === "thumb" && size === "medium"
        ? `${SHIORI_PROTOCOL_ORIGIN}/thumb/medium/${encodeURIComponent(imageId)}`
        : `${SHIORI_PROTOCOL_ORIGIN}/${kind}/${encodeURIComponent(imageId)}`;

  const params: string[] = [];
  if (kind === "view" && typeof viewWidthPx === "number") {
    params.push(`w=${selectViewWidthTier(viewWidthPx)}`);
  }
  if (typeof version === "string" && version.length > 0) {
    params.push(`v=${encodeURIComponent(version)}`);
  } else if (version && typeof version === "object") {
    params.push(
      `v=${encodeURIComponent(`${version.modifiedMs}-${version.sizeBytes}`)}`,
    );
  }
  return params.length > 0 ? `${base}?${params.join("&")}` : base;
}

export function getThumbnailUrl(
  imageId: string,
  size: ThumbnailSize = "grid",
  version?: AssetVersionParam,
): string {
  if (!isTauri()) {
    return mockSvgCoverDataUri(imageId);
  }
  return buildShioriAssetUrl("thumb", imageId, size, version);
}

export function getImageUrl(imageId: string, version?: AssetVersion): string {
  if (!isTauri()) {
    return mockSvgCoverDataUri(imageId);
  }
  return buildShioriAssetUrl("image", imageId, "grid", version);
}

export function getViewImageUrl(
  imageId: string,
  maxWidthPx: number,
  version?: AssetVersion,
): string {
  if (!isTauri()) {
    return mockSvgCoverDataUri(imageId);
  }
  return buildShioriAssetUrl("view", imageId, "grid", version, maxWidthPx);
}

export async function getAppInfo(): Promise<AppInfo> {
  if (!isTauri()) {
    return mockGetAppInfo();
  }
  return invoke<AppInfo>("get_app_info");
}

export async function listLibraries(): Promise<LibrarySummary[]> {
  if (!isTauri()) {
    return mockListLibraries();
  }
  return invoke<LibrarySummary[]>("list_libraries");
}

export async function addLibrary(): Promise<LibraryScanSummary | null> {
  if (!isTauri()) {
    return mockAddLibrary();
  }
  return invoke<LibraryScanSummary | null>("add_library");
}

export async function removeLibrary(libraryId: string): Promise<LibrarySummary[]> {
  if (!isTauri()) {
    return mockRemoveLibrary(libraryId);
  }
  return invoke<LibrarySummary[]>("remove_library", { libraryId });
}

export async function rescanLibrary(libraryId: string): Promise<LibraryScanSummary> {
  if (!isTauri()) {
    return mockRescanLibrary(libraryId);
  }
  return invoke<LibraryScanSummary>("rescan_library", { libraryId });
}

export async function listLibraryFolders(libraryId: string): Promise<FolderEntry[]> {
  if (!isTauri()) {
    return mockListLibraryFolders(libraryId);
  }
  return invoke<FolderEntry[]>("list_library_folders", { libraryId });
}

export async function listFolderImages(folderId: string): Promise<ImageEntry[]> {
  if (!isTauri()) {
    return mockListFolderImages(folderId);
  }
  return invoke<ImageEntry[]>("list_folder_images", { folderId });
}

export async function listReadingProgress(): Promise<Record<string, ReadingProgress>> {
  if (!isTauri()) {
    return mockListReadingProgress();
  }
  return invoke<Record<string, ReadingProgress>>("list_reading_progress");
}

export async function updateReadingProgress(
  folderId: string,
  pageIndex: number,
  totalPages: number,
): Promise<ReadingProgress> {
  if (!isTauri()) {
    return mockUpdateReadingProgress(folderId, pageIndex, totalPages);
  }
  return invoke<ReadingProgress>("update_reading_progress", {
    folderId,
    pageIndex,
    totalPages,
  });
}

export async function setFolderReadStatus(
  folderId: string,
  totalPages: number,
  read: boolean,
): Promise<ReadingProgress | null> {
  if (!isTauri()) {
    return mockSetFolderReadStatus(folderId, totalPages, read);
  }
  return invoke<ReadingProgress | null>("set_folder_read_status", {
    folderId,
    totalPages,
    read,
  });
}

export async function renameFolder(
  folderId: string,
  newName: string,
): Promise<FolderOpResult> {
  if (!isTauri()) {
    return mockRenameFolder(folderId, newName);
  }
  return invoke<FolderOpResult>("rename_folder", { folderId, newName });
}

export async function trashFolder(folderId: string): Promise<FolderOpResult> {
  if (!isTauri()) {
    return mockTrashFolder(folderId);
  }
  return invoke<FolderOpResult>("trash_folder", { folderId });
}

export async function trashImages(imageIds: string[]): Promise<FolderOpResult> {
  if (!isTauri()) {
    return mockTrashImages(imageIds);
  }
  return invoke<FolderOpResult>("trash_images", { imageIds });
}

export async function copyOrMoveFolder(
  sourceFolderId: string,
  targetFolderId: string,
  mode: FolderOpMode,
  conflictPolicy: ConflictPolicy = "rename",
): Promise<FolderOpResult> {
  if (!isTauri()) {
    return mockCopyOrMoveFolder(
      sourceFolderId,
      targetFolderId,
      mode,
      conflictPolicy,
    );
  }
  return invoke<FolderOpResult>("copy_or_move_folder", {
    sourceFolderId,
    targetFolderId,
    mode,
    conflictPolicy,
  });
}

export async function exportFolderViaDialog(
  sourceFolderId: string,
  mode: FolderOpMode = "copy",
  conflictPolicy: ConflictPolicy = "rename",
): Promise<FolderOpResult | null> {
  if (!isTauri()) {
    return mockExportFolderViaDialog(sourceFolderId, mode);
  }
  return invoke<FolderOpResult | null>("export_folder_via_dialog", {
    sourceFolderId,
    mode,
    conflictPolicy,
  });
}

export async function checkForUpdate(): Promise<UpdateInfo> {
  if (!isTauri()) {
    return mockCheckForUpdate();
  }
  return invoke<UpdateInfo>("check_for_update");
}

export async function installLatestUpdate(): Promise<UpdateInfo> {
  if (!isTauri()) {
    return mockInstallLatestUpdate();
  }
  return invoke<UpdateInfo>("install_latest_update");
}

export async function getAppSettings(): Promise<AppSettings> {
  if (!isTauri()) {
    return mockGetAppSettings();
  }
  return invoke<AppSettings>("get_app_settings");
}

export async function updateAppSettings(
  settings: AppSettings,
): Promise<AppSettings> {
  if (!isTauri()) {
    return mockUpdateAppSettings(settings);
  }
  return invoke<AppSettings>("update_app_settings", { settings });
}

export async function resetAppSettings(): Promise<AppSettings> {
  if (!isTauri()) {
    return mockResetAppSettings();
  }
  return invoke<AppSettings>("reset_app_settings");
}

export async function getThumbnailCacheStats(): Promise<ThumbnailCacheStats> {
  if (!isTauri()) {
    return mockGetThumbnailCacheStats();
  }
  return invoke<ThumbnailCacheStats>("get_thumbnail_cache_stats");
}

export async function clearThumbnailCache(): Promise<number> {
  if (!isTauri()) {
    return mockClearThumbnailCache();
  }
  return invoke<number>("clear_thumbnail_cache");
}

export async function listFavoriteFolders(): Promise<string[]> {
  if (!isTauri()) {
    return mockListFavoriteFolders();
  }
  return invoke<string[]>("list_favorite_folders");
}

export async function listFolderMetadata(): Promise<
  Record<string, FolderMetadata>
> {
  if (!isTauri()) {
    return mockListFolderMetadata();
  }
  return invoke<Record<string, FolderMetadata>>("list_folder_metadata");
}

export async function setFolderTags(
  folderId: string,
  tags: string[],
): Promise<FolderMetadata> {
  if (!isTauri()) {
    return mockSetFolderTags(folderId, tags);
  }
  return invoke<FolderMetadata>("set_folder_tags", { folderId, tags });
}

export async function setFolderRating(
  folderId: string,
  rating: number | null,
): Promise<FolderMetadata> {
  if (!isTauri()) {
    return mockSetFolderRating(folderId, rating ?? undefined);
  }
  return invoke<FolderMetadata>("set_folder_rating", { folderId, rating });
}

export async function listTagColors(): Promise<Record<string, string>> {
  if (!isTauri()) {
    return mockListTagColors();
  }
  return invoke<Record<string, string>>("list_tag_colors");
}

export async function setTagColor(
  tag: string,
  color: string,
): Promise<Record<string, string>> {
  if (!isTauri()) {
    return mockSetTagColor(tag, color);
  }
  return invoke<Record<string, string>>("set_tag_color", { tag, color });
}

export async function detectImageMargins(
  imageId: string,
): Promise<MarginCropRect> {
  if (!isTauri()) {
    return mockDetectImageMargins(imageId);
  }
  return invoke<MarginCropRect>("detect_image_margins", { imageId });
}

export async function listBookmarks(): Promise<PageBookmark[]> {
  if (!isTauri()) {
    return mockListBookmarks();
  }
  return invoke<PageBookmark[]>("list_bookmarks");
}

export async function upsertBookmark(
  bookmark: PageBookmark,
): Promise<PageBookmark> {
  if (!isTauri()) {
    return mockUpsertBookmark(bookmark);
  }
  return invoke<PageBookmark>("upsert_bookmark", { bookmark });
}

export async function removeBookmark(
  folderId: string,
  pageIndex: number,
): Promise<boolean> {
  if (!isTauri()) {
    return mockRemoveBookmark(folderId, pageIndex);
  }
  return invoke<boolean>("remove_bookmark", { folderId, pageIndex });
}

export async function setFolderFavorite(
  folderId: string,
  favorite: boolean,
): Promise<boolean> {
  if (!isTauri()) {
    return mockSetFolderFavorite(folderId, favorite).favorite;
  }
  return invoke<boolean>("set_folder_favorite", { folderId, favorite });
}

export async function searchGlobalImages(
  query: string,
  limit = 20,
): Promise<ImageSearchHit[]> {
  if (!isTauri()) {
    return mockSearchGlobalImages(query, limit);
  }
  return invoke<ImageSearchHit[]>("search_global_images", { query, limit });
}

export async function getQuickCopyDestination(): Promise<string | null> {
  if (!isTauri()) {
    return mockGetQuickCopyDestination();
  }
  return invoke<string | null>("get_quick_copy_destination");
}

export async function pickQuickCopyDestination(): Promise<string | null> {
  if (!isTauri()) {
    return mockPickQuickCopyDestination();
  }
  return invoke<string | null>("pick_quick_copy_destination");
}

export async function clearQuickCopyDestination(): Promise<void> {
  if (!isTauri()) {
    mockClearQuickCopyDestination();
    return;
  }
  await invoke<void>("clear_quick_copy_destination");
}

export async function quickCopyFolder(
  folderId: string,
  allowDuplicate = false,
): Promise<FolderOpResult> {
  if (!isTauri()) {
    return mockQuickCopyFolder(folderId, allowDuplicate);
  }
  return invoke<FolderOpResult>("quick_copy_folder", {
    folderId,
    allowDuplicate,
  });
}

export async function quickCopyImage(
  imageId: string,
): Promise<FolderOpResult> {
  if (!isTauri()) {
    return mockQuickCopyImage(imageId);
  }
  return invoke<FolderOpResult>("quick_copy_image", { imageId });
}

export async function subscribeScanEvents(handlers: {
  onProgress?: (event: ScanProgressEvent) => void;
  onDone?: (event: ScanDoneEvent) => void;
}): Promise<() => void> {
  if (!isTauri()) {
    return subscribeMockScanEvents(handlers);
  }

  const unlisteners: Array<() => void> = [];
  if (handlers.onProgress) {
    const onProgress = handlers.onProgress;
    unlisteners.push(
      await listen<ScanProgressEvent>("scan-progress", (event) => {
        onProgress(event.payload);
      }),
    );
  }
  if (handlers.onDone) {
    const onDone = handlers.onDone;
    unlisteners.push(
      await listen<ScanDoneEvent>("scan-done", (event) => {
        onDone(event.payload);
      }),
    );
  }

  return () => {
    for (const unlisten of unlisteners) {
      unlisten();
    }
  };
}

export async function subscribeLibraryChangedEvents(
  handler: (event: LibraryChangedEvent) => void,
): Promise<() => void> {
  if (!isTauri()) {
    return subscribeMockLibraryChangedEvents(handler);
  }
  const unlisten = await listen<LibraryChangedEvent>("library-changed", (event) => {
    handler(event.payload);
  });
  return () => {
    unlisten();
  };
}

export async function subscribeWatcherStatusEvents(
  handler: (event: WatcherStatusEvent) => void,
): Promise<() => void> {
  if (!isTauri()) {
    return subscribeMockWatcherStatusEvents(handler);
  }
  const unlisten = await listen<WatcherStatusEvent>("watcher-status", (event) => {
    handler(event.payload);
  });
  return () => {
    unlisten();
  };
}

export async function takePendingExternalOpen(): Promise<ExternalOpenEvent | null> {
  if (!isTauri()) {
    return mockTakePendingExternalOpen();
  }
  return invoke<ExternalOpenEvent | null>("take_pending_external_open");
}

export async function promoteTemporarySession(): Promise<LibraryScanSummary | null> {
  if (!isTauri()) {
    return mockPromoteTemporarySession();
  }
  return invoke<LibraryScanSummary | null>("promote_temporary_session");
}

export async function dismissTemporarySession(): Promise<void> {
  if (!isTauri()) {
    mockDismissTemporarySession();
    return;
  }
  await invoke<void>("dismiss_temporary_session");
}

export async function cancelPendingViews(
  keepImageIds: string[],
): Promise<number> {
  if (!isTauri()) {
    return mockCancelPendingViews(keepImageIds);
  }
  return invoke<number>("cancel_pending_views", { keepImageIds });
}

export async function cancelPendingThumbs(
  keepImageIds: string[],
): Promise<number> {
  if (!isTauri()) {
    return mockCancelPendingThumbs(keepImageIds);
  }
  return invoke<number>("cancel_pending_thumbs", { keepImageIds });
}

export async function warmFolderThumbnails(
  folderId: string,
  maxCount = 64,
): Promise<number> {
  if (!isTauri()) {
    return mockWarmFolderThumbnails(folderId, maxCount);
  }
  return invoke<number>("warm_folder_thumbnails", { folderId, maxCount });
}

export async function exportReadingDataViaDialog(): Promise<BackupSummary | null> {
  if (!isTauri()) {
    return mockExportReadingDataViaDialog();
  }
  return invoke<BackupSummary | null>("export_reading_data_via_dialog");
}

export async function importReadingDataViaDialog(): Promise<BackupSummary | null> {
  if (!isTauri()) {
    return mockImportReadingDataViaDialog();
  }
  return invoke<BackupSummary | null>("import_reading_data_via_dialog");
}

export async function getFolderComicInfo(
  folderId: string,
): Promise<ComicInfo | null> {
  if (!isTauri()) {
    return mockGetFolderComicInfo(folderId);
  }
  return invoke<ComicInfo | null>("get_folder_comic_info", { folderId });
}

export async function findDuplicateFolders(
  libraryId?: string | null,
): Promise<DuplicateGroup[]> {
  if (!isTauri()) {
    return mockFindDuplicateFolders(libraryId);
  }
  return invoke<DuplicateGroup[]>("find_duplicate_folders", {
    libraryId: libraryId ?? null,
  });
}

export async function convertFolderToCbzViaDialog(
  folderId: string,
): Promise<FolderOpResult | null> {
  if (!isTauri()) {
    return mockConvertFolderToCbzViaDialog(folderId);
  }
  return invoke<FolderOpResult | null>("convert_folder_to_cbz_via_dialog", {
    folderId,
  });
}

export async function setFolderCustomCover(
  folderId: string,
  imageId: string | null,
): Promise<FolderMetadata> {
  if (!isTauri()) {
    return mockSetFolderCustomCover(folderId, imageId);
  }
  return invoke<FolderMetadata>("set_folder_custom_cover", {
    folderId,
    imageId,
  });
}

export async function setFolderReadingPreferences(
  folderId: string,
  preferences: SeriesReadingPreferences | null,
): Promise<FolderMetadata> {
  if (!isTauri()) {
    return mockSetFolderReadingPreferences(folderId, preferences);
  }
  return invoke<FolderMetadata>("set_folder_reading_preferences", {
    folderId,
    preferences,
  });
}

export async function getReadingQueue(): Promise<string[]> {
  if (!isTauri()) {
    return mockGetReadingQueue();
  }
  return invoke<string[]>("get_reading_queue");
}

export async function setReadingQueue(folderIds: string[]): Promise<string[]> {
  if (!isTauri()) {
    return mockSetReadingQueue(folderIds);
  }
  return invoke<string[]>("set_reading_queue", { folderIds });
}

export async function extractArchiveFolderViaDialog(
  folderId: string,
): Promise<FolderOpResult | null> {
  if (!isTauri()) {
    return mockExtractArchiveFolderViaDialog(folderId);
  }
  return invoke<FolderOpResult | null>("extract_archive_folder_via_dialog", {
    folderId,
  });
}

export async function subscribeFolderLoadProgressEvents(
  handler: (event: FolderLoadProgressEvent) => void,
): Promise<() => void> {
  if (!isTauri()) {
    return subscribeMockFolderLoadProgressEvents(handler);
  }
  const unlisten = await listen<FolderLoadProgressEvent>(
    "folder-load-progress",
    (event) => {
      handler(event.payload);
    },
  );
  return () => {
    unlisten();
  };
}

export async function subscribeFolderImagesUpdatedEvents(
  handler: (event: FolderImagesUpdatedEvent) => void,
): Promise<() => void> {
  if (!isTauri()) {
    return () => {};
  }
  const unlisten = await listen<FolderImagesUpdatedEvent>(
    "folder-images-updated",
    (event) => {
      handler(event.payload);
    },
  );
  return () => {
    unlisten();
  };
}

export async function subscribeUpdateProgressEvents(
  handler: (event: UpdateProgressEvent) => void,
): Promise<() => void> {
  if (!isTauri()) {
    return () => {};
  }
  const unlisten = await listen<UpdateProgressEvent>(
    "update-progress",
    (event) => {
      handler(event.payload);
    },
  );
  return () => {
    unlisten();
  };
}

export async function subscribeExternalOpenEvents(
  handler: (event: ExternalOpenEvent) => void,
): Promise<() => void> {
  if (!isTauri()) {
    return subscribeMockExternalOpenEvents(handler);
  }
  const unlisten = await listen<ExternalOpenEvent>("external-open", (event) => {
    handler(event.payload);
  });
  return () => {
    unlisten();
  };
}

export async function getMetadataLoadWarning(): Promise<MetadataLoadWarning | null> {
  if (!isTauri()) {
    return mockGetMetadataLoadWarning();
  }
  return invoke<MetadataLoadWarning | null>("get_metadata_load_warning");
}

export async function restoreLatestMetadataBackup(): Promise<BackupSummary> {
  if (!isTauri()) {
    return mockRestoreLatestMetadataBackup();
  }
  return invoke<BackupSummary>("restore_latest_metadata_backup");
}

export async function dismissMetadataLoadWarning(): Promise<void> {
  if (!isTauri()) {
    mockDismissMetadataLoadWarning();
    return;
  }
  await invoke("dismiss_metadata_load_warning");
}
