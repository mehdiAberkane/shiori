import { useState } from "react";
import { BookOpen, Plus, Star, Tag, X } from "lucide-react";
import {
  TAG_COLOR_OPTIONS,
  type TagColorKey,
  getTagBadgeClass,
} from "../lib/folderTags";
import type { ComicInfo } from "../types/catalog";

interface FolderMetadataBarProps {
  folderName: string;
  rating: number | undefined;
  tags: readonly string[];
  tagColors: Readonly<Record<string, string>>;
  comicInfo?: ComicInfo | null;
  onChangeRating: (rating: number | null) => void;
  onAddTag: (tag: string, color: TagColorKey) => void;
  onRemoveTag: (tag: string) => void;
}

export function FolderMetadataBar({
  folderName,
  rating,
  tags,
  tagColors,
  comicInfo,
  onChangeRating,
  onAddTag,
  onRemoveTag,
}: FolderMetadataBarProps) {
  const [tagDraft, setTagDraft] = useState("");
  const [selectedColor, setSelectedColor] = useState<TagColorKey>("rose");
  const currentRating = rating ?? 0;

  const submitTag = () => {
    const clean = tagDraft.trim();
    if (!clean) return;
    onAddTag(clean, selectedColor);
    setTagDraft("");
  };

  const handleRatingKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowRight" || event.key === "ArrowUp") {
      event.preventDefault();
      const next = Math.min(5, currentRating + 1);
      onChangeRating(next);
    } else if (event.key === "ArrowLeft" || event.key === "ArrowDown") {
      event.preventDefault();
      const next = Math.max(0, currentRating - 1);
      onChangeRating(next === 0 ? null : next);
    } else if (event.key >= "0" && event.key <= "5") {
      event.preventDefault();
      const num = Number(event.key);
      onChangeRating(num === 0 ? null : num);
    }
  };

  return (
    <div className="flex flex-col border-b border-zinc-800/70 bg-zinc-900/30 px-6 py-2">
      <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex items-center gap-2">
        <span className="text-[11px] font-medium text-zinc-400">Note :</span>
        <div
          role="radiogroup"
          aria-label={`Note de ${folderName} sur 5 étoiles`}
          tabIndex={0}
          onKeyDown={handleRatingKeyDown}
          className="inline-flex items-center gap-0.5 rounded-lg border border-zinc-800 bg-zinc-950/70 px-1.5 py-1 focus:border-amber-500/70 focus:outline-none"
        >
          {[1, 2, 3, 4, 5].map((star) => {
            const filled = star <= currentRating;
            return (
              <button
                key={star}
                type="button"
                role="radio"
                aria-checked={currentRating === star}
                aria-label={`${star} ${star > 1 ? "étoiles" : "étoile"}`}
                title={
                  currentRating === star
                    ? "Cliquer pour retirer la note"
                    : `Noter ${star}/5`
                }
                onClick={() => onChangeRating(currentRating === star ? null : star)}
                className="rounded p-0.5 transition-transform hover:scale-110"
              >
                <Star
                  className={`h-3.5 w-3.5 ${
                    filled
                      ? "fill-amber-400 text-amber-400"
                      : "text-zinc-600 hover:text-amber-300"
                  }`}
                  aria-hidden="true"
                />
              </button>
            );
          })}
          {currentRating > 0 && (
            <button
              type="button"
              aria-label="Effacer la note"
              onClick={() => onChangeRating(null)}
              className="ml-1 rounded px-1 text-[10px] text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
            >
              0
            </button>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Tag className="h-3.5 w-3.5 text-zinc-500" aria-hidden="true" />
        {tags.map((tag) => (
          <span
            key={tag}
            className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${getTagBadgeClass(tag, tagColors)}`}
          >
            {tag}
            <button
              type="button"
              aria-label={`Retirer le tag ${tag}`}
              onClick={() => onRemoveTag(tag)}
              className="rounded-full p-0.5 opacity-75 hover:opacity-100"
            >
              <X className="h-2.5 w-2.5" aria-hidden="true" />
            </button>
          </span>
        ))}

        <div className="flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-950/80 px-2 py-0.5">
          <input
            type="text"
            value={tagDraft}
            onChange={(e) => setTagDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                submitTag();
              }
            }}
            placeholder="Ajouter un tag…"
            aria-label="Nouveau tag"
            className="w-28 bg-transparent text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none"
          />
          <div className="flex items-center gap-1" role="group" aria-label="Couleur du tag">
            {TAG_COLOR_OPTIONS.map((opt) => (
              <button
                key={opt.key}
                type="button"
                aria-label={`Couleur ${opt.label}`}
                aria-pressed={selectedColor === opt.key}
                onClick={() => setSelectedColor(opt.key)}
                className={`h-3 w-3 rounded-full ${opt.swatchClass} ${
                  selectedColor === opt.key
                    ? "ring-2 ring-white ring-offset-1 ring-offset-zinc-950"
                    : "opacity-60 hover:opacity-100"
                }`}
              />
            ))}
          </div>
          <button
            type="button"
            aria-label="Ajouter le tag"
            onClick={submitTag}
            className="rounded p-0.5 text-zinc-300 hover:bg-zinc-800 hover:text-white"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>
      </div>

      {comicInfo && (
        <div
          aria-label="Métadonnées ComicInfo"
          className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-zinc-800/60 pt-2 text-[11px] text-zinc-300"
        >
          <span className="inline-flex items-center gap-1 font-medium text-indigo-300">
            <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
            {comicInfo.series ?? folderName}
            {comicInfo.number ? ` #${comicInfo.number}` : ""}
          </span>
          {comicInfo.title && (
            <span className="text-zinc-200">{comicInfo.title}</span>
          )}
          {comicInfo.writer && (
            <span className="text-zinc-400">Par {comicInfo.writer}</span>
          )}
          {comicInfo.year && (
            <span className="text-zinc-500">({comicInfo.year})</span>
          )}
          {comicInfo.readingDirection === "rtl" && (
            <span className="rounded bg-rose-500/15 px-1.5 py-0.5 text-[10px] font-medium text-rose-300">
              Manga (droite → gauche)
            </span>
          )}
          {comicInfo.summary && (
            <p className="w-full truncate text-zinc-400" title={comicInfo.summary}>
              {comicInfo.summary}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
