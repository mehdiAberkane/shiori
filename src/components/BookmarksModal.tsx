import { useMemo, useState } from "react";
import { Bookmark, Search, Trash2, X } from "lucide-react";
import { getThumbnailUrl } from "../services/backend";
import type { PageBookmark } from "../types/catalog";

interface BookmarksModalProps {
  bookmarks: readonly PageBookmark[];
  onClose: () => void;
  onOpenBookmark: (bookmark: PageBookmark) => void;
  onRemoveBookmark: (folderId: string, pageIndex: number) => void;
}

export function BookmarksModal({
  bookmarks,
  onClose,
  onOpenBookmark,
  onRemoveBookmark,
}: BookmarksModalProps) {
  const [filter, setFilter] = useState("");

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return bookmarks;
    return bookmarks.filter(
      (b) =>
        b.folderName.toLowerCase().includes(q) ||
        (b.note?.toLowerCase().includes(q) ?? false) ||
        `page ${b.pageIndex + 1}`.includes(q),
    );
  }, [bookmarks, filter]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Mes marque-pages"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
    >
      <div className="flex max-h-[82vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-950 shadow-2xl">
        <header className="flex items-center justify-between border-b border-zinc-800 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <Bookmark
              className="h-5 w-5 fill-amber-400 text-amber-400"
              aria-hidden="true"
            />
            <div>
              <h2 className="text-base font-semibold text-white">
                Mes marque-pages
              </h2>
              <p className="text-xs text-zinc-400">
                {bookmarks.length}{" "}
                {bookmarks.length > 1 ? "pages marquées" : "page marquée"}
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label="Fermer mes marque-pages"
            onClick={onClose}
            className="rounded-lg p-1.5 text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-white"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </header>

        {bookmarks.length > 0 && (
          <div className="border-b border-zinc-800/80 px-5 py-3">
            <div className="relative">
              <Search
                className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500"
                aria-hidden="true"
              />
              <input
                type="search"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder="Filtrer par dossier ou note…"
                aria-label="Filtrer les marque-pages"
                className="w-full rounded-lg border border-zinc-800 bg-zinc-900 py-1.5 pr-3 pl-9 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-amber-500/70 focus:outline-none"
              />
            </div>
          </div>
        )}

        <div className="flex-1 overflow-y-auto p-4">
          {bookmarks.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-12 text-center">
              <Bookmark
                className="mb-3 h-8 w-8 text-zinc-700"
                aria-hidden="true"
              />
              <p className="text-sm font-medium text-zinc-300">
                Aucun marque-page enregistré
              </p>
              <p className="mt-1 max-w-xs text-xs text-zinc-500">
                Appuie sur <kbd className="rounded bg-zinc-800 px-1.5 py-0.5 text-zinc-300">B</kbd>{" "}
                dans la visionneuse pour marquer une page et y ajouter une note.
              </p>
            </div>
          ) : filtered.length === 0 ? (
            <p className="py-10 text-center text-xs text-zinc-500">
              Aucun marque-page ne correspond à « {filter} ».
            </p>
          ) : (
            <ul className="space-y-2">
              {filtered.map((bm) => (
                <li
                  key={`${bm.folderId}:${bm.pageIndex}`}
                  className="flex items-center gap-3 rounded-xl border border-zinc-800/80 bg-zinc-900/60 p-2.5 transition-colors hover:border-amber-500/50"
                >
                  <button
                    type="button"
                    onClick={() => onOpenBookmark(bm)}
                    className="flex min-w-0 flex-1 items-center gap-3 text-left"
                  >
                    <div className="h-16 w-12 shrink-0 overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950">
                      <img
                        src={getThumbnailUrl(bm.imageId, "compact")}
                        alt={`${bm.folderName} page ${bm.pageIndex + 1}`}
                        loading="lazy"
                        decoding="async"
                        className="h-full w-full object-cover"
                      />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-sm font-medium text-zinc-100">
                          {bm.folderName}
                        </span>
                        <span className="shrink-0 rounded-md bg-amber-500/15 px-1.5 py-0.5 text-[11px] font-semibold text-amber-300">
                          Page {bm.pageIndex + 1}
                        </span>
                      </div>
                      {bm.note && (
                        <p className="mt-1 line-clamp-2 text-xs text-zinc-300">
                          {bm.note}
                        </p>
                      )}
                      {bm.createdAtMs > 0 && (
                        <p className="mt-1 text-[11px] text-zinc-500">
                          Ajouté le{" "}
                          {new Date(bm.createdAtMs).toLocaleDateString("fr-FR")}
                        </p>
                      )}
                    </div>
                  </button>

                  <button
                    type="button"
                    aria-label={`Supprimer le marque-page ${bm.folderName} page ${bm.pageIndex + 1}`}
                    onClick={() => onRemoveBookmark(bm.folderId, bm.pageIndex)}
                    className="shrink-0 rounded-lg p-2 text-zinc-400 transition-colors hover:bg-rose-500/20 hover:text-rose-300"
                  >
                    <Trash2 className="h-4 w-4" aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
