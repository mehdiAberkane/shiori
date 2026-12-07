import type { FolderEntry } from "../types/catalog";

export type TagColorKey = "rose" | "amber" | "emerald" | "sky" | "violet" | "zinc";

export const TAG_COLOR_OPTIONS: ReadonlyArray<{
  key: TagColorKey;
  label: string;
  swatchClass: string;
  badgeClass: string;
}> = [
  {
    key: "rose",
    label: "Rose",
    swatchClass: "bg-rose-500",
    badgeClass: "border-rose-500/40 bg-rose-500/15 text-rose-200",
  },
  {
    key: "amber",
    label: "Ambre",
    swatchClass: "bg-amber-500",
    badgeClass: "border-amber-500/40 bg-amber-500/15 text-amber-200",
  },
  {
    key: "emerald",
    label: "Émeraude",
    swatchClass: "bg-emerald-500",
    badgeClass: "border-emerald-500/40 bg-emerald-500/15 text-emerald-200",
  },
  {
    key: "sky",
    label: "Ciel",
    swatchClass: "bg-sky-500",
    badgeClass: "border-sky-500/40 bg-sky-500/15 text-sky-200",
  },
  {
    key: "violet",
    label: "Violet",
    swatchClass: "bg-violet-500",
    badgeClass: "border-violet-500/40 bg-violet-500/15 text-violet-200",
  },
  {
    key: "zinc",
    label: "Neutre",
    swatchClass: "bg-zinc-400",
    badgeClass: "border-zinc-600/60 bg-zinc-800/80 text-zinc-200",
  },
];

const BADGE_BY_KEY = new Map<string, string>(
  TAG_COLOR_OPTIONS.map((opt) => [opt.key, opt.badgeClass]),
);

export function getTagBadgeClass(
  tag: string,
  tagColors?: Readonly<Record<string, string>>,
): string {
  const explicit = tagColors?.[tag];
  if (explicit) {
    const found = BADGE_BY_KEY.get(explicit);
    if (found) return found;
  }
  let hash = 0;
  for (let i = 0; i < tag.length; i += 1) {
    hash = (hash * 31 + tag.charCodeAt(i)) >>> 0;
  }
  return TAG_COLOR_OPTIONS[hash % TAG_COLOR_OPTIONS.length].badgeClass;
}

export function pickRandomFolder(
  candidates: readonly FolderEntry[],
  excludeFolderId?: string | null,
  rng: () => number = Math.random,
): FolderEntry | null {
  if (candidates.length === 0) return null;
  const pool =
    excludeFolderId && candidates.length > 1
      ? candidates.filter((f) => f.id !== excludeFolderId)
      : candidates;
  const source = pool.length > 0 ? pool : candidates;
  const idx = Math.floor(Math.max(0, Math.min(0.999999999, rng())) * source.length);
  return source[idx] ?? null;
}
