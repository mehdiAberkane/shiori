export interface GlobalFolderItem {
  folderId: string;
  folderName: string;
  relativePath: string;
  libraryId: string;
  libraryName: string;
  imageCount: number;
  subfolderCount: number;
  /** Pre-normalized lowercase accent-free name for fast repeated searches. */
  normName?: string;
  /** Pre-normalized lowercase accent-free relative path. */
  normPath?: string;
}

export interface RankedFolderResult {
  item: GlobalFolderItem;
  score: number;
}

export function normalizeForSearch(input: string): string {
  return input
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

/**
 * Computes a fuzzy match score between a normalized query and a normalized target.
 * Ranking order: exact (1000) > prefix (800) > substring (600) > subsequence/typo-tolerant (200..450) > no match (0).
 */
export function scoreFuzzyMatch(queryNorm: string, targetNorm: string): number {
  if (!queryNorm) return 1;
  if (!targetNorm) return 0;
  if (targetNorm === queryNorm) return 1000;
  if (targetNorm.startsWith(queryNorm)) {
    return 800 + Math.min(50, Math.round((queryNorm.length / targetNorm.length) * 50));
  }
  const idx = targetNorm.indexOf(queryNorm);
  if (idx !== -1) {
    return 600 - Math.min(80, idx * 2);
  }

  // Subsequence fuzzy match (handles missing characters / abbreviations)
  let qi = 0;
  let consecutive = 0;
  let maxConsecutive = 0;
  let firstMatchIdx = -1;
  for (let ti = 0; ti < targetNorm.length && qi < queryNorm.length; ti++) {
    if (targetNorm[ti] === queryNorm[qi]) {
      if (firstMatchIdx === -1) firstMatchIdx = ti;
      qi++;
      consecutive++;
      if (consecutive > maxConsecutive) maxConsecutive = consecutive;
    } else {
      consecutive = 0;
    }
  }
  if (qi === queryNorm.length) {
    return 350 + Math.min(80, maxConsecutive * 15) - Math.min(40, firstMatchIdx);
  }

  // Single-typo tolerance (1 substitution / transposition / extra char for queries >= 4 chars)
  if (queryNorm.length >= 4 && Math.abs(targetNorm.length - queryNorm.length) <= 3) {
    const dist = boundedLevenshtein(queryNorm, targetNorm, 2);
    if (dist <= 1) return 320;
    if (dist === 2 && queryNorm.length >= 6) return 220;
  }

  return 0;
}

function boundedLevenshtein(a: string, b: string, maxDist: number): number {
  const m = a.length;
  const n = b.length;
  if (Math.abs(m - n) > maxDist) return maxDist + 1;

  let prev = new Array<number>(n + 1);
  let curr = new Array<number>(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;

  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    let rowMin = curr[0];
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= n; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      const val = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      curr[j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxDist) return maxDist + 1;
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[n];
}

/**
 * Searches and ranks up to `limit` folders across all libraries.
 * Optimized to run smoothly on 50,000+ folders by avoiding full sorting of non-matching items.
 */
export function rankGlobalFolders(
  items: readonly GlobalFolderItem[],
  query: string,
  recentFolderIds: readonly string[] = [],
  limit = 30,
): RankedFolderResult[] {
  const queryNorm = normalizeForSearch(query);
  const recentRank = new Map<string, number>();
  for (let i = 0; i < recentFolderIds.length; i++) {
    recentRank.set(recentFolderIds[i], recentFolderIds.length - i);
  }

  if (!queryNorm) {
    const recents: RankedFolderResult[] = [];
    const others: RankedFolderResult[] = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const rec = recentRank.get(item.folderId);
      if (rec !== undefined) {
        recents.push({ item, score: 1000 + rec });
      } else if (others.length < limit) {
        others.push({ item, score: 1 });
      }
    }
    recents.sort((a, b) => b.score - a.score);
    return [...recents, ...others].slice(0, limit);
  }

  const top: RankedFolderResult[] = [];
  let minTopScore = 0;

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const normName = item.normName ?? normalizeForSearch(item.folderName);
    let score = scoreFuzzyMatch(queryNorm, normName);
    if (score === 0 && item.relativePath) {
      const normPath = item.normPath ?? normalizeForSearch(item.relativePath);
      const pathScore = scoreFuzzyMatch(queryNorm, normPath);
      if (pathScore > 0) {
        score = Math.max(1, pathScore - 100);
      }
    }
    if (score === 0) continue;

    const rec = recentRank.get(item.folderId);
    if (rec !== undefined) {
      score += 40 + Math.min(20, rec);
    }

    if (top.length < limit) {
      top.push({ item, score });
      if (top.length === limit) {
        top.sort((a, b) => b.score - a.score);
        minTopScore = top[top.length - 1].score;
      }
    } else if (score > minTopScore) {
      top[top.length - 1] = { item, score };
      // Bubble up into sorted position
      let k = top.length - 1;
      while (k > 0 && top[k].score > top[k - 1].score) {
        const tmp = top[k - 1];
        top[k - 1] = top[k];
        top[k] = tmp;
        k--;
      }
      minTopScore = top[top.length - 1].score;
    }
  }

  top.sort((a, b) => b.score - a.score);
  return top;
}
