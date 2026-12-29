export interface AppInfo {
  name: string;
  version: string;
  supportedFormats: string[];
}

export interface LibrarySummary {
  id: string;
  name: string;
  rootDisplay: string;
  available: boolean;
  folderCount: number;
  imageCount: number;
  addedAtMs: number;
}

export interface FolderEntry {
  id: string;
  libraryId: string;
  parentId: string | null;
  name: string;
  relativePath: string;
  imageCount: number;
  subfolderCount: number;
  totalImageCount: number;
  coverImageId: string | null;
  coverVersion?: string | null;
  missingPages?: number[];
  addedAtMs?: number;
}

export interface ImageEntry {
  id: string;
  name: string;
  extension: string;
  sizeBytes: number;
  modifiedMs: number;
  isAnimatedGif: boolean;
  width: number | null;
  height: number | null;
}

export interface LibraryScanSummary {
  library: LibrarySummary;
  folders: FolderEntry[];
  scanDurationMs: number;
  thumbnailsWarmed: number;
}

export interface ScanProgressEvent {
  libraryId: string;
  libraryName: string;
  scannedDirs: number;
  totalDirs: number;
}

export interface FolderLoadProgressEvent {
  folderId: string;
  loaded: number;
  total: number;
}

export interface ImageMetadataPatch {
  id: string;
  width: number | null;
  height: number | null;
  isAnimatedGif: boolean | null;
}

export interface FolderImagesUpdatedEvent {
  folderId: string;
  updates: ImageMetadataPatch[];
}

export interface ScanDoneEvent {
  libraryId: string;
  libraryName: string;
  available: boolean;
  folderCount: number;
  imageCount: number;
  scanDurationMs: number;
  changed: boolean;
  migratedMetadataCount?: number;
}

export interface LibraryChangedEvent {
  libraryId: string;
  libraryName: string;
  addedFolderIds: string[];
  folderCount: number;
  imageCount: number;
  migratedMetadataCount?: number;
}

export type WatcherHealthState = "watching" | "syncing" | "error" | "stopped";

export interface WatcherStatusEvent {
  libraryId: string | null;
  state: WatcherHealthState;
  message: string | null;
  lastSyncMs: number | null;
}

export interface ReadingProgress {
  folderId: string;
  lastPageIndex: number;
  totalPages: number;
  completed: boolean;
  updatedAtMs: number;
}

export type ReadingStatus = "unread" | "in_progress" | "read";

export interface PageBookmark {
  folderId: string;
  pageIndex: number;
  imageId: string;
  folderName: string;
  libraryId: string;
  note?: string;
  createdAtMs: number;
}

export type ImageScalingFilter = "smooth" | "crisp" | "pixelated";

export interface SeriesReadingPreferences {
  readingMode: DefaultReadingMode;
  readingDirection: DefaultReadingDirection;
  fitMode: DefaultFitMode;
  isolateCover: boolean;
  scalingFilter?: ImageScalingFilter;
}

export interface FolderMetadata {
  folderId: string;
  fingerprint?: string;
  progress?: ReadingProgress;
  favorite: boolean;
  tags: string[];
  rating?: number;
  bookmarks?: PageBookmark[];
  customCoverImageId?: string | null;
  readingPreferences?: SeriesReadingPreferences | null;
  updatedAtMs: number;
}

export type FolderOpMode = "copy" | "move";
export type ConflictPolicy = "rename" | "skip" | "cancel";

export interface FolderOpResult {
  operation: string;
  sourceFolderId: string;
  affectedLibraryIds: string[];
  filesProcessed: number;
  skipped: boolean;
  finalName: string;
}

export interface FolderClipboard {
  folderId: string;
  folderName: string;
  mode: FolderOpMode;
}

export interface UpdateInfo {
  currentVersion: string;
  latestVersion: string;
  updateAvailable: boolean;
  releaseNotes: string;
  releaseUrl: string;
  installerName: string | null;
  installerUrl: string | null;
  checksumsUrl: string | null;
}

export type ThemeMode = "dark" | "light" | "system";
export type AccentColor = "rose" | "indigo" | "emerald" | "amber" | "zinc";
export type GridDensity = "compact" | "normal" | "comfortable";
export type FolderViewMode =
  | "grid-lg"
  | "grid-md"
  | "grid-sm"
  | "compact-folders"
  | "list";
export type DefaultReadingMode = "single" | "double" | "webtoon";
export type DefaultReadingDirection = "rtl" | "ltr";
export type DefaultFitMode = "contain" | "width" | "height" | "actual";

export interface AppSettings {
  theme: ThemeMode;
  accent: AccentColor;
  gridDensity: GridDensity;
  folderViewMode: FolderViewMode;
  defaultReadingMode: DefaultReadingMode;
  defaultReadingDirection: DefaultReadingDirection;
  defaultFitMode: DefaultFitMode;
  isolateCover: boolean;
  openViewerFullscreen: boolean;
  clickZonesEnabled?: boolean;
  clickZoneWidthPercent?: number;
  maxThumbCacheMb: number;
  prefetchEnabled: boolean;
  prefetchBudgetMb: number;
  autoCheckUpdates: boolean;
  watchLibraries?: boolean;
}

export const DEFAULT_APP_SETTINGS: AppSettings = {
  theme: "dark",
  accent: "rose",
  gridDensity: "normal",
  folderViewMode: "grid-md",
  defaultReadingMode: "single",
  defaultReadingDirection: "rtl",
  defaultFitMode: "contain",
  isolateCover: true,
  openViewerFullscreen: false,
  clickZonesEnabled: true,
  clickZoneWidthPercent: 30,
  maxThumbCacheMb: 512,
  prefetchEnabled: true,
  prefetchBudgetMb: 160,
  autoCheckUpdates: true,
  watchLibraries: true,
};

export interface ThumbnailCacheStats {
  totalBytes: number;
  fileCount: number;
}

export interface ImageSearchHit {
  imageId: string;
  imageName: string;
  pageIndex: number;
  folderId: string;
  folderName: string;
  libraryId: string;
  libraryName: string;
}

export interface ExternalOpenEvent {
  libraryId: string;
  folderId: string;
  pageIndex: number | null;
  isTemporary: boolean;
  displayName: string;
}

export interface BackupSummary {
  folderCount: number;
  bookmarkCount: number;
  exportedAtMs: number;
}

export interface ComicInfo {
  series?: string;
  number?: string;
  title?: string;
  writer?: string;
  summary?: string;
  manga?: string;
  readingDirection?: "rtl" | "ltr";
  year?: number;
  genre?: string;
}

export interface DuplicateItem {
  folderId: string;
  libraryId: string;
  libraryName: string;
  name: string;
  relativePath: string;
  imageCount: number;
  totalBytes: number;
  isArchive: boolean;
  coverImageId: string | null;
}

export interface DuplicateGroup {
  contentHash: string;
  imageCount: number;
  totalBytes: number;
  items: DuplicateItem[];
}

export interface UpdateProgressEvent {
  phase: "downloading" | "verifying" | "installing" | string;
  percent: number | null;
  downloadedBytes: number;
  totalBytes: number | null;
}

export interface MetadataLoadWarning {
  kind: "io_error" | "newer_version" | "corrupt" | string;
  message: string;
  hasBackup: boolean;
  writesBlocked: boolean;
}
