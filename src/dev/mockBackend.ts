import {
  DEFAULT_APP_SETTINGS,
  type AppInfo,
  type AppSettings,
  type BackupSummary,
  type ComicInfo,
  type ConflictPolicy,
  type DuplicateGroup,
  type ExternalOpenEvent,
  type FolderEntry,
  type FolderLoadProgressEvent,
  type FolderMetadata,
  type FolderOpMode,
  type FolderOpResult,
  type ImageEntry,
  type ImageSearchHit,
  type LibraryChangedEvent,
  type LibraryScanSummary,
  type LibrarySummary,
  type MetadataLoadWarning,
  type PageBookmark,
  type ReadingProgress,
  type ScanDoneEvent,
  type ScanProgressEvent,
  type SeriesReadingPreferences,
  type ThumbnailCacheStats,
  type UpdateInfo,
  type WatcherStatusEvent,
} from "../types/catalog";

interface ScanEventHandlers {
  onProgress?: (event: ScanProgressEvent) => void;
  onDone?: (event: ScanDoneEvent) => void;
}

const mockScanSubscribers = new Set<ScanEventHandlers>();
const mockLibraryChangedSubscribers = new Set<
  (event: LibraryChangedEvent) => void
>();
const mockFolderLoadProgressSubscribers = new Set<
  (event: FolderLoadProgressEvent) => void
>();

export function subscribeMockFolderLoadProgressEvents(
  handler: (event: FolderLoadProgressEvent) => void,
): () => void {
  mockFolderLoadProgressSubscribers.add(handler);
  return () => {
    mockFolderLoadProgressSubscribers.delete(handler);
  };
}

const mockWatcherStatusSubscribers = new Set<
  (event: WatcherStatusEvent) => void
>();

export function subscribeMockLibraryChangedEvents(
  handler: (event: LibraryChangedEvent) => void,
): () => void {
  mockLibraryChangedSubscribers.add(handler);
  return () => {
    mockLibraryChangedSubscribers.delete(handler);
  };
}

export function subscribeMockWatcherStatusEvents(
  handler: (event: WatcherStatusEvent) => void,
): () => void {
  mockWatcherStatusSubscribers.add(handler);
  return () => {
    mockWatcherStatusSubscribers.delete(handler);
  };
}

export function emitMockLibraryChanged(event: LibraryChangedEvent): void {
  for (const sub of mockLibraryChangedSubscribers) {
    sub(event);
  }
}

export function subscribeMockScanEvents(handlers: ScanEventHandlers): () => void {
  mockScanSubscribers.add(handlers);
  return () => {
    mockScanSubscribers.delete(handlers);
  };
}

export function emitMockScanProgress(event: ScanProgressEvent): void {
  for (const sub of mockScanSubscribers) {
    sub.onProgress?.(event);
  }
}

export function emitMockScanDone(event: ScanDoneEvent): void {
  for (const sub of mockScanSubscribers) {
    sub.onDone?.(event);
  }
}

interface MockDataset {
  libraries: LibrarySummary[];
  foldersByLibrary: Record<string, FolderEntry[]>;
  imagesByFolder: Record<string, ImageEntry[]>;
  coverLabelsByImage: Record<string, { title: string; accent: string }>;
  pendingDialogQueue: Array<{
    name: string;
    rootDisplay: string;
    chapters: Array<{ name: string; pages: number; hasGif?: boolean }>;
  } | null>;
}

function buildInitialMockData(): MockDataset {
  const libId = "lib_demo_mangas";
  const rootFolderId = "fld_demo_root";
  const opId = "fld_demo_one_piece";
  const berserkId = "fld_demo_berserk";
  const ch1Id = "fld_demo_ch1";
  const ch2Id = "fld_demo_ch2";
  const ch10Id = "fld_demo_ch10";
  const arcOrId = "fld_demo_arc_or";

  const ch1Images: ImageEntry[] = [
    {
      id: "img_demo_ch1_1",
      name: "01.webp",
      extension: "webp",
      sizeBytes: 420_000,
      modifiedMs: 1_760_000_000_000,
      isAnimatedGif: false,
      width: 800,
      height: 1200,
    },
    {
      id: "img_demo_ch1_2",
      name: "02.png",
      extension: "png",
      sizeBytes: 680_000,
      modifiedMs: 1_760_000_000_000,
      isAnimatedGif: false,
      width: 800,
      height: 1200,
    },
    {
      id: "img_demo_ch1_10",
      name: "10-bonus.gif",
      extension: "gif",
      sizeBytes: 2_150_000,
      modifiedMs: 1_760_000_000_000,
      isAnimatedGif: true,
      width: 1600,
      height: 1100,
    },
  ];

  const ch2Images: ImageEntry[] = [
    {
      id: "img_demo_ch2_1",
      name: "1.jpg",
      extension: "jpg",
      sizeBytes: 510_000,
      modifiedMs: 1_760_000_100_000,
      isAnimatedGif: false,
      width: 800,
      height: 1200,
    },
    {
      id: "img_demo_ch2_2",
      name: "2.jpg",
      extension: "jpg",
      sizeBytes: 530_000,
      modifiedMs: 1_760_000_100_000,
      isAnimatedGif: false,
      width: 800,
      height: 1200,
    },
  ];

  const ch10Images: ImageEntry[] = [
    {
      id: "img_demo_ch10_1",
      name: "001.avif",
      extension: "avif",
      sizeBytes: 310_000,
      modifiedMs: 1_760_000_200_000,
      isAnimatedGif: false,
      width: null,
      height: null,
    },
  ];

  const arcOrImages: ImageEntry[] = [
    {
      id: "img_demo_ber_1",
      name: "001.png",
      extension: "png",
      sizeBytes: 890_000,
      modifiedMs: 1_760_000_300_000,
      isAnimatedGif: false,
      width: 800,
      height: 1200,
    },
    {
      id: "img_demo_ber_2",
      name: "002.png",
      extension: "png",
      sizeBytes: 910_000,
      modifiedMs: 1_760_000_300_000,
      isAnimatedGif: false,
      width: 800,
      height: 1200,
    },
  ];

  return {
    libraries: [
      {
        id: libId,
        name: "Collection Manga (Démo)",
        rootDisplay: "D:\\Bibliothèque\\Mangas",
        available: true,
        folderCount: 6,
        imageCount: 8,
        addedAtMs: 1_760_000_000_000,
      },
    ],
    foldersByLibrary: {
      [libId]: [
        {
          id: rootFolderId,
          libraryId: libId,
          parentId: null,
          name: "Collection Manga (Démo)",
          relativePath: "",
          imageCount: 0,
          subfolderCount: 2,
          totalImageCount: 8,
          coverImageId: "img_demo_ch1_1",
          addedAtMs: 1_760_000_000_000,
        },
        {
          id: berserkId,
          libraryId: libId,
          parentId: rootFolderId,
          name: "Berserk",
          relativePath: "Berserk",
          imageCount: 0,
          subfolderCount: 1,
          totalImageCount: 2,
          coverImageId: "img_demo_ber_1",
          addedAtMs: 1_760_000_100_000,
        },
        {
          id: arcOrId,
          libraryId: libId,
          parentId: berserkId,
          name: "Arc Âge d'Or",
          relativePath: "Berserk/Arc Âge d'Or",
          imageCount: 2,
          subfolderCount: 0,
          totalImageCount: 2,
          coverImageId: "img_demo_ber_1",
          addedAtMs: 1_760_000_150_000,
        },
        {
          id: opId,
          libraryId: libId,
          parentId: rootFolderId,
          name: "One Piece",
          relativePath: "One Piece",
          imageCount: 0,
          subfolderCount: 3,
          totalImageCount: 6,
          coverImageId: "img_demo_ch1_1",
          addedAtMs: 1_760_000_200_000,
        },
        {
          id: ch1Id,
          libraryId: libId,
          parentId: opId,
          name: "Chapitre 1",
          relativePath: "One Piece/Chapitre 1",
          imageCount: 3,
          subfolderCount: 0,
          totalImageCount: 3,
          coverImageId: "img_demo_ch1_1",
          addedAtMs: 1_760_000_210_000,
        },
        {
          id: ch2Id,
          libraryId: libId,
          parentId: opId,
          name: "Chapitre 2",
          relativePath: "One Piece/Chapitre 2",
          imageCount: 2,
          subfolderCount: 0,
          totalImageCount: 2,
          coverImageId: "img_demo_ch2_1",
          addedAtMs: 1_760_000_220_000,
        },
        {
          id: ch10Id,
          libraryId: libId,
          parentId: opId,
          name: "Chapitre 10",
          relativePath: "One Piece/Chapitre 10",
          imageCount: 1,
          subfolderCount: 0,
          totalImageCount: 1,
          coverImageId: "img_demo_ch10_1",
          addedAtMs: 1_760_000_230_000,
        },
      ],
    },
    imagesByFolder: {
      [rootFolderId]: [],
      [opId]: [],
      [berserkId]: [],
      [ch1Id]: ch1Images,
      [ch2Id]: ch2Images,
      [ch10Id]: ch10Images,
      [arcOrId]: arcOrImages,
    },
    coverLabelsByImage: {
      img_demo_ch1_1: { title: "Ch. 1", accent: "#fb7185" },
      img_demo_ch2_1: { title: "Ch. 2", accent: "#38bdf8" },
      img_demo_ch10_1: { title: "Ch. 10", accent: "#a78bfa" },
      img_demo_ber_1: { title: "Berserk", accent: "#f59e0b" },
    },
    pendingDialogQueue: [
      {
        name: "Artbooks & GIFs",
        rootDisplay: "E:\\Images\\Artbooks",
        chapters: [
          { name: "Volume 1", pages: 4, hasGif: true },
          { name: "Volume 2", pages: 3 },
        ],
      },
      {
        name: "Webtoons Saisons",
        rootDisplay: "E:\\Images\\Webtoons",
        chapters: [{ name: "Épisode 1", pages: 5 }],
      },
    ],
  };
}

let state: MockDataset = buildInitialMockData();
let dynamicCounter = 1;
let mockProgressByFolder: Record<string, ReadingProgress> = {};
let mockAppSettings: AppSettings = { ...DEFAULT_APP_SETTINGS };
let mockQuickCopyDest: string | null = null;
const mockQuickCopiedFolders = new Set<string>();
let mockBookmarks: PageBookmark[] = [];
let mockThumbCacheStats: ThumbnailCacheStats = {
  totalBytes: 24 * 1024 * 1024,
  fileCount: 142,
};

export function resetMockBackend(empty = false): void {
  state = buildInitialMockData();
  dynamicCounter = 1;
  mockProgressByFolder = {};
  mockAppSettings = { ...DEFAULT_APP_SETTINGS };
  mockQuickCopyDest = null;
  mockQuickCopiedFolders.clear();
  mockBookmarks = [];
  for (const key of Object.keys(mockMetadataByFolder)) {
    delete mockMetadataByFolder[key];
  }
  for (const key of Object.keys(mockTagColors)) {
    delete mockTagColors[key];
  }
  mockReadingQueue = [];
  mockThumbCacheStats = {
    totalBytes: 24 * 1024 * 1024,
    fileCount: 142,
  };
  if (empty) {
    state.libraries = [];
    state.foldersByLibrary = {};
    state.imagesByFolder = {};
  }
}

export function seedLargeMockLibrary(chapterCount: number): string {
  const libId = "lib_large_bench";
  const rootId = "fld_large_root";
  const folders: FolderEntry[] = [
    {
      id: rootId,
      libraryId: libId,
      parentId: null,
      name: `Méga Archive (${chapterCount})`,
      relativePath: "",
      imageCount: 0,
      subfolderCount: chapterCount,
      totalImageCount: chapterCount * 10,
      coverImageId: "img_large_1",
    },
  ];
  state.imagesByFolder[rootId] = [];

  for (let i = 1; i <= chapterCount; i++) {
    const fid = `fld_large_${i}`;
    const coverId = `img_large_${i}`;
    folders.push({
      id: fid,
      libraryId: libId,
      parentId: rootId,
      name: `Chapitre ${i}`,
      relativePath: `Chapitre ${i}`,
      imageCount: 10,
      subfolderCount: 0,
      totalImageCount: 10,
      coverImageId: coverId,
    });
    state.imagesByFolder[fid] = [
      {
        id: coverId,
        name: "01.webp",
        extension: "webp",
        sizeBytes: 300_000,
        modifiedMs: 1_760_000_000_000,
        isAnimatedGif: false,
        width: 800,
        height: 1200,
      },
    ];
  }

  state.libraries = [
    {
      id: libId,
      name: `Méga Archive (${chapterCount})`,
      rootDisplay: "F:\\MegaArchive",
      available: true,
      folderCount: chapterCount,
      imageCount: chapterCount * 10,
      addedAtMs: 1_760_000_000_000,
    },
  ];
  state.foldersByLibrary = { [libId]: folders };
  return libId;
}

export function mockGetAppInfo(): AppInfo {
  return {
    name: "Shiori",
    version: "0.1.0",
    supportedFormats: ["png", "jpg", "jpeg", "webp", "avif", "gif"],
  };
}

export function mockListLibraries(): LibrarySummary[] {
  return state.libraries.map((lib) => ({ ...lib }));
}

export function mockAddLibrary(): LibraryScanSummary | null {
  const next = state.pendingDialogQueue.shift();
  if (!next) {
    return null;
  }

  const index = dynamicCounter++;
  const libId = `lib_mock_${index}`;
  const rootId = `fld_mock_root_${index}`;
  const folders: FolderEntry[] = [];
  let totalImages = 0;
  let firstCover: string | null = null;

  for (let cIdx = 0; cIdx < next.chapters.length; cIdx++) {
    const ch = next.chapters[cIdx];
    const folderId = `fld_mock_${index}_${cIdx + 1}`;
    const images: ImageEntry[] = [];

    for (let p = 1; p <= ch.pages; p++) {
      const isGif = Boolean(ch.hasGif && p === ch.pages);
      const ext = isGif ? "gif" : "webp";
      const imageId = `img_mock_${index}_${cIdx + 1}_${p}`;
      images.push({
        id: imageId,
        name: `${String(p).padStart(2, "0")}.${ext}`,
        extension: ext,
        sizeBytes: 450_000,
        modifiedMs: 1_760_100_000_000,
        isAnimatedGif: isGif,
        width: 800,
        height: 1200,
      });
    }

    const coverId = images[0]?.id ?? null;
    if (!firstCover && coverId) {
      firstCover = coverId;
    }
    if (coverId) {
      state.coverLabelsByImage[coverId] = {
        title: ch.name,
        accent: "#34d399",
      };
    }

    totalImages += images.length;
    state.imagesByFolder[folderId] = images;
    folders.push({
      id: folderId,
      libraryId: libId,
      parentId: rootId,
      name: ch.name,
      relativePath: ch.name,
      imageCount: images.length,
      subfolderCount: 0,
      totalImageCount: images.length,
      coverImageId: coverId,
    });
  }

  const rootFolder: FolderEntry = {
    id: rootId,
    libraryId: libId,
    parentId: null,
    name: next.name,
    relativePath: "",
    imageCount: 0,
    subfolderCount: folders.length,
    totalImageCount: totalImages,
    coverImageId: firstCover,
  };
  state.imagesByFolder[rootId] = [];

  const allFolders = [rootFolder, ...folders];
  const summary: LibrarySummary = {
    id: libId,
    name: next.name,
    rootDisplay: next.rootDisplay,
    available: true,
    folderCount: folders.length,
    imageCount: totalImages,
    addedAtMs: 1_760_100_000_000,
  };

  state.libraries.push(summary);
  state.foldersByLibrary[libId] = allFolders;

  return {
    library: summary,
    folders: allFolders,
    scanDurationMs: 12,
    thumbnailsWarmed: folders.length,
  };
}

export function mockRemoveLibrary(libraryId: string): LibrarySummary[] {
  const idx = state.libraries.findIndex((l) => l.id === libraryId);
  if (idx === -1) {
    throw new Error("unknown library identifier");
  }
  state.libraries.splice(idx, 1);
  const removedFolders = state.foldersByLibrary[libraryId] ?? [];
  for (const folder of removedFolders) {
    delete state.imagesByFolder[folder.id];
  }
  delete state.foldersByLibrary[libraryId];
  return mockListLibraries();
}

export function mockRescanLibrary(libraryId: string): LibraryScanSummary {
  const library = state.libraries.find((l) => l.id === libraryId);
  if (!library) {
    throw new Error("unknown library identifier");
  }
  const folders = state.foldersByLibrary[libraryId] ?? [];
  emitMockScanProgress({
    libraryId: library.id,
    libraryName: library.name,
    scannedDirs: folders.length,
    totalDirs: folders.length,
  });
  emitMockScanDone({
    libraryId: library.id,
    libraryName: library.name,
    available: library.available,
    folderCount: library.folderCount,
    imageCount: library.imageCount,
    scanDurationMs: 8,
    changed: false,
  });
  return {
    library: { ...library },
    folders: folders.map((f) => ({ ...f })),
    scanDurationMs: 8,
    thumbnailsWarmed: folders.filter((f) => f.coverImageId !== null).length,
  };
}

export function mockListLibraryFolders(libraryId: string): FolderEntry[] {
  const isTemp =
    libraryId === "lib_temp_session" && Boolean(state.foldersByLibrary[libraryId]);
  if (!isTemp && !state.libraries.some((l) => l.id === libraryId)) {
    throw new Error("unknown library identifier");
  }
  return (state.foldersByLibrary[libraryId] ?? []).map((f) => ({ ...f }));
}

export function mockListFolderImages(folderId: string): ImageEntry[] {
  const imgs = state.imagesByFolder[folderId];
  if (!imgs) {
    throw new Error("unknown folder identifier");
  }
  if (imgs.length > 0 && mockFolderLoadProgressSubscribers.size > 0) {
    const event: FolderLoadProgressEvent = {
      folderId,
      loaded: imgs.length,
      total: imgs.length,
    };
    for (const listener of mockFolderLoadProgressSubscribers) {
      listener(event);
    }
  }
  return imgs.map((i) => ({ ...i }));
}

export function mockListReadingProgress(): Record<string, ReadingProgress> {
  const out: Record<string, ReadingProgress> = {};
  for (const [key, value] of Object.entries(mockProgressByFolder)) {
    out[key] = { ...value };
  }
  return out;
}

export function mockUpdateReadingProgress(
  folderId: string,
  pageIndex: number,
  totalPages: number,
): ReadingProgress {
  const clamped = totalPages > 0 ? Math.max(0, Math.min(pageIndex, totalPages - 1)) : 0;
  const wasCompleted = Boolean(mockProgressByFolder[folderId]?.completed);
  const completed = wasCompleted || (totalPages > 0 && clamped + 1 >= totalPages);
  const entry: ReadingProgress = {
    folderId,
    lastPageIndex: clamped,
    totalPages,
    completed,
    updatedAtMs: Date.now(),
  };
  mockProgressByFolder[folderId] = entry;
  return { ...entry };
}

export function mockSetFolderReadStatus(
  folderId: string,
  totalPages: number,
  read: boolean,
): ReadingProgress | null {
  if (!read) {
    delete mockProgressByFolder[folderId];
    return null;
  }
  const entry: ReadingProgress = {
    folderId,
    lastPageIndex: Math.max(0, totalPages - 1),
    totalPages,
    completed: true,
    updatedAtMs: Date.now(),
  };
  mockProgressByFolder[folderId] = entry;
  return { ...entry };
}

const mockMetadataByFolder: Record<string, FolderMetadata> = {};
const mockTagColors: Record<string, string> = {};
let mockReadingQueue: string[] = [];

function ensureMockMetadata(folderId: string): FolderMetadata {
  const existing = mockMetadataByFolder[folderId];
  if (existing) {
    return existing;
  }
  const created: FolderMetadata = {
    folderId,
    favorite: false,
    tags: [],
    updatedAtMs: Date.now(),
  };
  mockMetadataByFolder[folderId] = created;
  return created;
}

export function mockListFolderMetadata(): Record<string, FolderMetadata> {
  const out: Record<string, FolderMetadata> = {};
  for (const [id, meta] of Object.entries(mockMetadataByFolder)) {
    out[id] = {
      ...meta,
      tags: [...meta.tags],
      progress: mockProgressByFolder[id]
        ? { ...mockProgressByFolder[id] }
        : meta.progress,
    };
  }
  return out;
}

export function mockSetFolderFavorite(
  folderId: string,
  favorite: boolean,
): FolderMetadata {
  const meta = ensureMockMetadata(folderId);
  meta.favorite = favorite;
  meta.updatedAtMs = Date.now();
  return { ...meta, tags: [...meta.tags] };
}

export function mockSetFolderTags(
  folderId: string,
  tags: string[],
): FolderMetadata {
  const meta = ensureMockMetadata(folderId);
  meta.tags = Array.from(
    new Set(tags.map((t) => t.trim()).filter((t) => t.length > 0)),
  ).sort();
  meta.updatedAtMs = Date.now();
  return { ...meta, tags: [...meta.tags] };
}

export function mockSetFolderRating(
  folderId: string,
  rating: number | undefined,
): FolderMetadata {
  const meta = ensureMockMetadata(folderId);
  meta.rating = rating;
  meta.updatedAtMs = Date.now();
  return { ...meta, tags: [...meta.tags] };
}

export function mockListTagColors(): Record<string, string> {
  return { ...mockTagColors };
}

export function mockSetTagColor(
  tag: string,
  color: string,
): Record<string, string> {
  const clean = tag.trim();
  if (clean) {
    mockTagColors[clean] = color;
  }
  return { ...mockTagColors };
}

export function mockGetReadingQueue(): string[] {
  return [...mockReadingQueue];
}

export function mockSetReadingQueue(folderIds: string[]): string[] {
  const seen = new Set<string>();
  const cleaned: string[] = [];
  for (const raw of folderIds) {
    const id = raw.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    cleaned.push(id);
  }
  mockReadingQueue = cleaned;
  return [...mockReadingQueue];
}

export function mockSetFolderCustomCover(
  folderId: string,
  imageId: string | null,
): FolderMetadata {
  const meta = ensureMockMetadata(folderId);
  meta.customCoverImageId = imageId;
  meta.updatedAtMs = Date.now();
  for (const folders of Object.values(state.foldersByLibrary)) {
    const folder = folders.find((f) => f.id === folderId);
    if (folder) {
      folder.coverImageId =
        imageId ?? state.imagesByFolder[folderId]?.[0]?.id ?? null;
      break;
    }
  }
  return { ...meta, tags: [...meta.tags] };
}

export function mockSetFolderReadingPreferences(
  folderId: string,
  preferences: SeriesReadingPreferences | null,
): FolderMetadata {
  const meta = ensureMockMetadata(folderId);
  meta.readingPreferences = preferences ? { ...preferences } : null;
  meta.updatedAtMs = Date.now();
  return {
    ...meta,
    tags: [...meta.tags],
    readingPreferences: meta.readingPreferences
      ? { ...meta.readingPreferences }
      : null,
  };
}

export function mockCancelPendingViews(_keepImageIds: string[]): number {
  return 0;
}

export function mockCancelPendingThumbs(_keepImageIds: string[]): number {
  return 0;
}

export function mockWarmFolderThumbnails(
  _folderId: string,
  _maxCount = 64,
): number {
  return 0;
}

export function mockExportReadingDataViaDialog(): BackupSummary {
  return {
    folderCount: Object.keys(mockProgressByFolder).length,
    bookmarkCount: mockBookmarks.length,
    exportedAtMs: Date.now(),
  };
}

export function mockImportReadingDataViaDialog(): BackupSummary {
  return {
    folderCount: Object.keys(mockProgressByFolder).length,
    bookmarkCount: mockBookmarks.length,
    exportedAtMs: Date.now(),
  };
}

export function mockGetFolderComicInfo(folderId: string): ComicInfo | null {
  for (const folders of Object.values(state.foldersByLibrary)) {
    const folder = folders.find((f) => f.id === folderId);
    if (folder) {
      return {
        title: folder.name,
        series: folder.relativePath.split("/")[0] || folder.name,
        manga: "YesAndRightToLeft",
        readingDirection: "rtl",
      };
    }
  }
  return null;
}

export function mockFindDuplicateFolders(
  libraryId?: string | null,
): DuplicateGroup[] {
  const bySignature = new Map<
    string,
    { imageCount: number; totalBytes: number; items: DuplicateGroup["items"] }
  >();
  for (const lib of state.libraries) {
    if (libraryId && lib.id !== libraryId) continue;
    const folders = state.foldersByLibrary[lib.id] ?? [];
    for (const folder of folders) {
      if (folder.imageCount === 0) continue;
      const imgs = state.imagesByFolder[folder.id] ?? [];
      const totalBytes = imgs.reduce((acc, i) => acc + i.sizeBytes, 0);
      const sig = `${folder.imageCount}:${totalBytes}`;
      const bucket = bySignature.get(sig) ?? {
        imageCount: folder.imageCount,
        totalBytes,
        items: [],
      };
      bucket.items.push({
        folderId: folder.id,
        libraryId: lib.id,
        libraryName: lib.name,
        name: folder.name,
        relativePath: folder.relativePath,
        imageCount: folder.imageCount,
        totalBytes,
        isArchive: /\.(cbz|zip|7z|cb7)$/i.test(folder.name),
        coverImageId: folder.coverImageId,
      });
      bySignature.set(sig, bucket);
    }
  }
  const groups: DuplicateGroup[] = [];
  for (const [contentHash, bucket] of bySignature.entries()) {
    if (bucket.items.length >= 2) {
      groups.push({
        contentHash,
        imageCount: bucket.imageCount,
        totalBytes: bucket.totalBytes,
        items: bucket.items,
      });
    }
  }
  return groups;
}

export function mockConvertFolderToCbzViaDialog(
  folderId: string,
): FolderOpResult | null {
  for (const [libId, folders] of Object.entries(state.foldersByLibrary)) {
    const folder = folders.find((f) => f.id === folderId);
    if (folder) {
      return {
        operation: "convert_cbz",
        sourceFolderId: folderId,
        affectedLibraryIds: [libId],
        filesProcessed: folder.imageCount,
        skipped: false,
        finalName: `${folder.name}.cbz`,
      };
    }
  }
  return null;
}

export function mockExtractArchiveFolderViaDialog(
  folderId: string,
): FolderOpResult | null {
  for (const [libId, folders] of Object.entries(state.foldersByLibrary)) {
    const folder = folders.find((f) => f.id === folderId);
    if (folder) {
      return {
        operation: "extract_archive",
        sourceFolderId: folderId,
        affectedLibraryIds: [libId],
        filesProcessed: folder.imageCount,
        skipped: false,
        finalName: folder.name.replace(/\.(cbz|zip|7z|cb7)$/i, ""),
      };
    }
  }
  return null;
}

export function mockGetMetadataLoadWarning(): MetadataLoadWarning | null {
  return null;
}

export function mockRestoreLatestMetadataBackup(): BackupSummary {
  return {
    folderCount: Object.keys(mockProgressByFolder).length,
    bookmarkCount: mockBookmarks.length,
    exportedAtMs: Date.now(),
  };
}

export function mockDismissMetadataLoadWarning(): void {
  // No-op in mock browser preview
}

export function mockRenameFolder(
  folderId: string,
  newName: string,
): FolderOpResult {
  const trimmed = newName.trim();
  if (!trimmed) {
    throw new Error("folder name cannot be empty");
  }
  for (const [libId, folders] of Object.entries(state.foldersByLibrary)) {
    const target = folders.find((f) => f.id === folderId);
    if (target) {
      if (target.parentId === null) {
        throw new Error("cannot rename the root folder of a library");
      }
      target.name = trimmed;
      return {
        operation: "rename",
        sourceFolderId: folderId,
        affectedLibraryIds: [libId],
        filesProcessed: target.totalImageCount,
        skipped: false,
        finalName: trimmed,
      };
    }
  }
  throw new Error("unknown folder identifier");
}

export function mockTrashFolder(folderId: string): FolderOpResult {
  for (const [libId, folders] of Object.entries(state.foldersByLibrary)) {
    const idx = folders.findIndex((f) => f.id === folderId);
    if (idx !== -1) {
      const target = folders[idx];
      if (target.parentId === null) {
        throw new Error("cannot delete the root folder of a library");
      }
      folders.splice(idx, 1);
      return {
        operation: "trash",
        sourceFolderId: folderId,
        affectedLibraryIds: [libId],
        filesProcessed: target.totalImageCount,
        skipped: false,
        finalName: target.name,
      };
    }
  }
  throw new Error("unknown folder identifier");
}

export function mockTrashImages(imageIds: string[]): FolderOpResult {
  if (imageIds.length === 0) {
    throw new Error("no images specified");
  }
  const idSet = new Set(imageIds);
  const removedNames: string[] = [];
  const affectedLibSet = new Set<string>();

  for (const [folderId, imgs] of Object.entries(state.imagesByFolder)) {
    const before = imgs.length;
    const kept = imgs.filter((img) => {
      if (idSet.has(img.id)) {
        removedNames.push(img.name);
        return false;
      }
      return true;
    });
    if (kept.length !== before) {
      state.imagesByFolder[folderId] = kept;
      for (const [libId, folders] of Object.entries(state.foldersByLibrary)) {
        const folder = folders.find((f) => f.id === folderId);
        if (folder) {
          const delta = before - kept.length;
          folder.imageCount = Math.max(0, folder.imageCount - delta);
          folder.totalImageCount = Math.max(0, folder.totalImageCount - delta);
          affectedLibSet.add(libId);
        }
      }
    }
  }

  if (removedNames.length === 0) {
    throw new Error("unknown or inaccessible image identifier");
  }

  return {
    operation: "trash_images",
    sourceFolderId: imageIds[0],
    affectedLibraryIds: Array.from(affectedLibSet),
    filesProcessed: removedNames.length,
    skipped: false,
    finalName:
      removedNames.length === 1
        ? removedNames[0]
        : `${removedNames.length} images`,
  };
}

export function mockCopyOrMoveFolder(
  sourceFolderId: string,
  targetFolderId: string,
  mode: FolderOpMode,
  conflictPolicy: ConflictPolicy,
): FolderOpResult {
  if (sourceFolderId === targetFolderId) {
    throw new Error("cannot copy or move a folder into itself or a subfolder");
  }
  let srcLibId: string | null = null;
  let srcFolder: FolderEntry | null = null;
  let dstLibId: string | null = null;
  let dstFolder: FolderEntry | null = null;

  for (const [libId, folders] of Object.entries(state.foldersByLibrary)) {
    const s = folders.find((f) => f.id === sourceFolderId);
    if (s) {
      srcLibId = libId;
      srcFolder = s;
    }
    const d = folders.find((f) => f.id === targetFolderId);
    if (d) {
      dstLibId = libId;
      dstFolder = d;
    }
  }
  if (!srcFolder || !dstFolder || !srcLibId || !dstLibId) {
    throw new Error("unknown folder identifier");
  }
  const dstFolders = state.foldersByLibrary[dstLibId];
  const exists = dstFolders.some(
    (f) => f.parentId === dstFolder.id && f.name === srcFolder.name,
  );
  if (exists && conflictPolicy === "cancel") {
    throw new Error(`a folder named '${srcFolder.name}' already exists`);
  }
  if (exists && conflictPolicy === "skip") {
    return {
      operation: mode,
      sourceFolderId,
      affectedLibraryIds: [],
      filesProcessed: 0,
      skipped: true,
      finalName: srcFolder.name,
    };
  }
  const finalName = exists ? `${srcFolder.name} (2)` : srcFolder.name;
  if (mode === "move") {
    srcFolder.parentId = dstFolder.id;
    srcFolder.name = finalName;
  } else {
    const newId = `${srcFolder.id}_copy_${Date.now()}`;
    dstFolders.push({
      ...srcFolder,
      id: newId,
      parentId: dstFolder.id,
      name: finalName,
      libraryId: dstLibId,
    });
    const imgs = state.imagesByFolder[srcFolder.id];
    if (imgs) {
      state.imagesByFolder[newId] = imgs.map((i) => ({ ...i }));
    }
  }
  return {
    operation: mode,
    sourceFolderId,
    affectedLibraryIds: Array.from(new Set([srcLibId, dstLibId])),
    filesProcessed: srcFolder.totalImageCount,
    skipped: false,
    finalName,
  };
}

export function mockExportFolderViaDialog(
  sourceFolderId: string,
  mode: FolderOpMode,
): FolderOpResult | null {
  for (const [libId, folders] of Object.entries(state.foldersByLibrary)) {
    const target = folders.find((f) => f.id === sourceFolderId);
    if (target) {
      return {
        operation: mode,
        sourceFolderId,
        affectedLibraryIds: mode === "move" ? [libId] : [],
        filesProcessed: target.totalImageCount,
        skipped: false,
        finalName: target.name,
      };
    }
  }
  return null;
}

export function mockCheckForUpdate(): UpdateInfo {
  return {
    currentVersion: "0.2.0",
    latestVersion: "0.2.0",
    updateAvailable: false,
    releaseNotes: "",
    releaseUrl: "https://github.com/mehdiAberkane/shiori/releases/latest",
    installerName: null,
    installerUrl: null,
    checksumsUrl: null,
  };
}

export function mockInstallLatestUpdate(): UpdateInfo {
  return mockCheckForUpdate();
}

export function mockGetAppSettings(): AppSettings {
  return { ...mockAppSettings };
}

export function mockUpdateAppSettings(settings: AppSettings): AppSettings {
  if (settings.maxThumbCacheMb < 256 || settings.maxThumbCacheMb > 2048) {
    throw new Error("maxThumbCacheMb must be between 256 and 2048");
  }
  if (settings.prefetchBudgetMb < 80 || settings.prefetchBudgetMb > 320) {
    throw new Error("prefetchBudgetMb must be between 80 and 320");
  }
  mockAppSettings = { ...settings };
  return { ...mockAppSettings };
}

export function mockResetAppSettings(): AppSettings {
  mockAppSettings = { ...DEFAULT_APP_SETTINGS };
  return { ...mockAppSettings };
}

export function mockGetThumbnailCacheStats(): ThumbnailCacheStats {
  return { ...mockThumbCacheStats };
}

export function mockClearThumbnailCache(): number {
  const cleared = mockThumbCacheStats.fileCount;
  mockThumbCacheStats = { totalBytes: 0, fileCount: 0 };
  return cleared;
}

export function mockListFavoriteFolders(): string[] {
  return Object.entries(mockMetadataByFolder)
    .filter(([, meta]) => meta.favorite)
    .map(([id]) => id)
    .sort();
}

export function mockSearchGlobalImages(
  query: string,
  limit = 20,
): ImageSearchHit[] {
  const needle = query.trim().toLowerCase();
  if (!needle || limit <= 0) return [];
  const hits: ImageSearchHit[] = [];
  for (const lib of state.libraries) {
    const folders = state.foldersByLibrary[lib.id] ?? [];
    for (const folder of folders) {
      const imgs = state.imagesByFolder[folder.id] ?? [];
      for (let i = 0; i < imgs.length; i++) {
        if (imgs[i].name.toLowerCase().includes(needle)) {
          hits.push({
            imageId: imgs[i].id,
            imageName: imgs[i].name,
            pageIndex: i,
            folderId: folder.id,
            folderName: folder.name,
            libraryId: lib.id,
            libraryName: lib.name,
          });
          if (hits.length >= limit) return hits;
        }
      }
    }
  }
  return hits;
}

export function mockSvgCoverDataUri(imageId: string): string {
  const meta = state.coverLabelsByImage[imageId] ?? {
    title: "Shiori",
    accent: "#fb7185",
  };
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 340"><rect width="240" height="340" fill="#18181b"/><rect x="16" y="16" width="208" height="308" rx="14" fill="#27272a" stroke="${meta.accent}" stroke-width="4"/><text x="120" y="178" fill="#f4f4f5" font-family="sans-serif" font-size="24" font-weight="bold" text-anchor="middle">${meta.title}</text></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

export function mockGetQuickCopyDestination(): string | null {
  return mockQuickCopyDest;
}

export function mockPickQuickCopyDestination(): string | null {
  mockQuickCopyDest = "D:\\CopieRapide";
  mockQuickCopiedFolders.clear();
  return mockQuickCopyDest;
}

export function mockClearQuickCopyDestination(): void {
  mockQuickCopyDest = null;
  mockQuickCopiedFolders.clear();
}

export function mockQuickCopyFolder(
  folderId: string,
  allowDuplicate = false,
): FolderOpResult {
  if (!mockQuickCopyDest) {
    throw new Error(
      "Aucun dossier de copie rapide configuré. Définis-en un dans Paramètres → Application.",
    );
  }
  for (const folders of Object.values(state.foldersByLibrary)) {
    const found = folders.find((f) => f.id === folderId);
    if (found) {
      if (!allowDuplicate && mockQuickCopiedFolders.has(found.name)) {
        return {
          operation: "quick_copy_folder",
          sourceFolderId: folderId,
          affectedLibraryIds: [],
          filesProcessed: 0,
          skipped: true,
          finalName: found.name,
        };
      }
      let finalName = found.name;
      if (mockQuickCopiedFolders.has(finalName)) {
        let suffix = 2;
        while (mockQuickCopiedFolders.has(`${found.name} (${suffix})`)) {
          suffix += 1;
        }
        finalName = `${found.name} (${suffix})`;
      }
      mockQuickCopiedFolders.add(finalName);
      return {
        operation: "quick_copy_folder",
        sourceFolderId: folderId,
        affectedLibraryIds: [],
        filesProcessed: found.totalImageCount,
        skipped: false,
        finalName,
      };
    }
  }
  throw new Error("unknown source folder identifier");
}

export function mockQuickCopyImage(imageId: string): FolderOpResult {
  if (!mockQuickCopyDest) {
    throw new Error(
      "Aucun dossier de copie rapide configuré. Définis-en un dans Paramètres → Application.",
    );
  }
  for (const [folderId, imgs] of Object.entries(state.imagesByFolder)) {
    const found = imgs.find((i) => i.id === imageId);
    if (found) {
      return {
        operation: "quick_copy_image",
        sourceFolderId: folderId,
        affectedLibraryIds: [],
        filesProcessed: 1,
        skipped: false,
        finalName: found.name,
      };
    }
  }
  throw new Error("unknown image identifier");
}

export function mockListBookmarks(): PageBookmark[] {
  return [...mockBookmarks].sort(
    (a, b) =>
      b.createdAtMs - a.createdAtMs ||
      a.folderName.localeCompare(b.folderName) ||
      a.pageIndex - b.pageIndex,
  );
}

export function mockUpsertBookmark(bookmark: PageBookmark): PageBookmark {
  const cleanedNote = bookmark.note?.trim();
  const normalized: PageBookmark = {
    ...bookmark,
    note: cleanedNote ? cleanedNote : undefined,
    createdAtMs: bookmark.createdAtMs || Date.now(),
  };
  const existingIdx = mockBookmarks.findIndex(
    (b) =>
      b.folderId === normalized.folderId &&
      b.pageIndex === normalized.pageIndex,
  );
  if (existingIdx >= 0) {
    normalized.createdAtMs =
      bookmark.createdAtMs || mockBookmarks[existingIdx].createdAtMs;
    mockBookmarks[existingIdx] = normalized;
  } else {
    mockBookmarks.push(normalized);
  }
  return { ...normalized };
}

export function mockRemoveBookmark(
  folderId: string,
  pageIndex: number,
): boolean {
  const before = mockBookmarks.length;
  mockBookmarks = mockBookmarks.filter(
    (b) => !(b.folderId === folderId && b.pageIndex === pageIndex),
  );
  return mockBookmarks.length !== before;
}

export function mockDetectImageMargins(_imageId: string): {
  top: number;
  right: number;
  bottom: number;
  left: number;
} {
  return { top: 0.08, right: 0.1, bottom: 0.08, left: 0.1 };
}

let mockPendingExternalOpen: ExternalOpenEvent | null = null;
let mockTempSessionDisplayName: string | null = null;
const mockExternalOpenListeners = new Set<(event: ExternalOpenEvent) => void>();

export function subscribeMockExternalOpenEvents(
  handler: (event: ExternalOpenEvent) => void,
): () => void {
  mockExternalOpenListeners.add(handler);
  return () => {
    mockExternalOpenListeners.delete(handler);
  };
}

export function triggerMockExternalOpen(
  displayName: string,
  pageIndex: number | null = 0,
): ExternalOpenEvent {
  const tempLibId = "lib_temp_session";
  const tempFolderId = "fld_temp_external_root";
  const tempImg1Id = "img_temp_ext_001";
  const tempImg2Id = "img_temp_ext_002";
  const now = Date.now();
  const images: ImageEntry[] = [
    {
      id: tempImg1Id,
      name: "01.png",
      extension: "png",
      sizeBytes: 120_000,
      modifiedMs: now,
      isAnimatedGif: false,
      width: 1200,
      height: 1700,
    },
    {
      id: tempImg2Id,
      name: "02.png",
      extension: "png",
      sizeBytes: 125_000,
      modifiedMs: now,
      isAnimatedGif: false,
      width: 1200,
      height: 1700,
    },
  ];
  const folder: FolderEntry = {
    id: tempFolderId,
    libraryId: tempLibId,
    name: displayName,
    relativePath: "",
    parentId: null,
    imageCount: images.length,
    totalImageCount: images.length,
    subfolderCount: 0,
    coverImageId: tempImg1Id,
    addedAtMs: now,
  };
  state.foldersByLibrary[tempLibId] = [folder];
  state.imagesByFolder[tempFolderId] = images;
  mockTempSessionDisplayName = displayName;

  const event: ExternalOpenEvent = {
    libraryId: tempLibId,
    folderId: tempFolderId,
    pageIndex,
    isTemporary: true,
    displayName,
  };
  for (const listener of mockExternalOpenListeners) {
    listener(event);
  }
  return event;
}

export function mockTakePendingExternalOpen(): ExternalOpenEvent | null {
  const pending = mockPendingExternalOpen;
  mockPendingExternalOpen = null;
  return pending;
}

export function mockDismissTemporarySession(): void {
  const tempFolders = state.foldersByLibrary["lib_temp_session"] ?? [];
  for (const folder of tempFolders) {
    delete state.imagesByFolder[folder.id];
  }
  delete state.foldersByLibrary["lib_temp_session"];
  mockTempSessionDisplayName = null;
}

export function mockPromoteTemporarySession(): LibraryScanSummary | null {
  if (!mockTempSessionDisplayName) {
    return null;
  }
  const name = mockTempSessionDisplayName;
  const now = Date.now();
  const newLibId = `lib_promoted_${now}`;
  const newFolderId = `fld_promoted_${now}`;
  const oldImages = state.imagesByFolder["fld_temp_external_root"] ?? [];
  mockDismissTemporarySession();

  const lib: LibrarySummary = {
    id: newLibId,
    name,
    rootDisplay: `D:\\Externe\\${name}`,
    available: true,
    folderCount: 1,
    imageCount: oldImages.length,
    addedAtMs: now,
  };
  const folder: FolderEntry = {
    id: newFolderId,
    libraryId: newLibId,
    name,
    relativePath: "",
    parentId: null,
    imageCount: oldImages.length,
    totalImageCount: oldImages.length,
    subfolderCount: 0,
    coverImageId: oldImages[0]?.id ?? null,
    addedAtMs: now,
  };
  state.libraries.push(lib);
  state.foldersByLibrary[newLibId] = [folder];
  state.imagesByFolder[newFolderId] = oldImages;
  return {
    library: { ...lib },
    folders: [{ ...folder }],
    scanDurationMs: 5,
    thumbnailsWarmed: oldImages.length > 0 ? 1 : 0,
  };
}
