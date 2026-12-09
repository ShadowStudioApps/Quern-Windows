import type { MediaItem, WatchProgressItem } from "../model/state";

const FINISHED_RATIO = 0.92;

function isFinishedProgressLocal(positionMs: number, durationMs: number): boolean {
  if (!Number.isFinite(durationMs) || durationMs <= 0) return false;
  return positionMs / durationMs >= FINISHED_RATIO;
}

function effectiveStartPositionMsLocal(positionMs: number, durationMs: number): number {
  if (!Number.isFinite(positionMs) || positionMs <= 0) return 0;
  if (isFinishedProgressLocal(positionMs, durationMs)) return 0;
  return positionMs;
}

/**
 * Distinct sentinel duration written for manual "Mark as watched" entries (1.001 s, 100%).
 * Matches Android `WatchedPolicy.MANUAL_WATCHED_DURATION_MS`.
 */
export const MANUAL_WATCHED_DURATION_MS = 1_001;

/** Legacy manual-mark duration kept for backward-compatible reads. */
export const LEGACY_MANUAL_WATCHED_DURATION_MS = 60_000;

const IMDB_TITLE_ID = /^tt[0-9]+$/;
const TMDB_TITLE_ID = /^tmdb:(movie|series|tv):[0-9]+$/;
const EPISODE_LABEL_RE = /S([0-9]+)\s*E([0-9]+)/i;
const EPISODE_LABEL_EXACT_RE = /^S([0-9]+)\s*E([0-9]+)$/i;
const EPISODE_SUFFIX_RE = /^(.+):([0-9]+):([0-9]+)$/;
const TRAILING_SE_RE = /:(\d+):(\d+)$/;

export function isManualWatchedMark(positionMs: number, durationMs: number): boolean {
  return (
    positionMs === durationMs &&
    (durationMs === MANUAL_WATCHED_DURATION_MS ||
      durationMs === LEGACY_MANUAL_WATCHED_DURATION_MS)
  );
}

/**
 * Determines whether a latest watch-history record belongs in Continue Watching:
 * - Partially watched items stay.
 * - Finished movies leave (whether played or marked by hand).
 * - Finished series episodes stay as "next up" when finished in the player,
 *   but leave when marked watched by hand (1001 ms or 60000 ms).
 */
export function shouldIncludeInContinueWatching(progress: WatchProgressItem): boolean {
  const finished = isFinishedProgressLocal(progress.positionMs, progress.durationMs);
  if (!finished) return true;
  if (progress.mediaType === "movie") return false;
  return !isManualWatchedMark(progress.positionMs, progress.durationMs);
}

/**
 * Normalizes a content ID into a per-title lookup key without collapsing prefixed IDs.
 */
export function titleProgressKey(contentId: string): string {
  const trimmed = contentId.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("tt")) {
    const idx = trimmed.indexOf(":");
    return idx >= 0 ? trimmed.slice(0, idx) : trimmed;
  }
  if (trimmed.startsWith("tmdb:")) {
    const parts = trimmed.split(":");
    return parts.length >= 3 ? `${parts[0]}:${parts[1]}:${parts[2]}` : trimmed;
  }
  return trimmed;
}

/**
 * Compact episode tag (e.g. "S1E3") for a series progress record, or null for movies/unparseable.
 */
export function homeEpisodeTag(progress: WatchProgressItem): string | null {
  if (progress.mediaType !== "series") return null;
  if (progress.episodeLabel) {
    const m = EPISODE_LABEL_RE.exec(progress.episodeLabel);
    if (m) return `S${parseInt(m[1], 10)}E${parseInt(m[2], 10)}`;
  }
  const rawId = (progress.episodeId && progress.episodeId.trim()) || progress.contentId.trim();
  const suffix = TRAILING_SE_RE.exec(rawId);
  if (suffix) {
    return `S${parseInt(suffix[1], 10)}E${parseInt(suffix[2], 10)}`;
  }
  return null;
}

/**
 * History is stored per episode. Resolves the parent series ID only when the record supplies
 * a known title ID format (tt..., tmdb:series:...) or a :season:episode suffix that matches
 * the recorded episode label. Server IDs (`srv:`, `dav:`) stay opaque.
 */
export function continueWatchingTitleId(progress: WatchProgressItem): string {
  const contentId = progress.contentId.trim();
  if (progress.mediaType !== "series") return contentId;

  const titleId = titleProgressKey(contentId);
  if (IMDB_TITLE_ID.test(titleId) || TMDB_TITLE_ID.test(titleId)) {
    return titleId;
  }
  if (contentId.startsWith("srv:") || contentId.startsWith("dav:")) {
    return contentId;
  }
  const tag = homeEpisodeTag(progress);
  if (!tag) return contentId;
  const epMatch = EPISODE_LABEL_EXACT_RE.exec(tag);
  const suffixMatch = EPISODE_SUFFIX_RE.exec(contentId);
  if (!epMatch || !suffixMatch) return contentId;

  const s1 = parseInt(epMatch[1], 10);
  const e1 = parseInt(epMatch[2], 10);
  const s2 = parseInt(suffixMatch[2], 10);
  const e2 = parseInt(suffixMatch[3], 10);
  if (s1 !== s2 || e1 !== e2) return contentId;
  return suffixMatch[1];
}

export function continueWatchingCardKey(progress: WatchProgressItem): string {
  return `${progress.mediaType}:${continueWatchingTitleId(progress)}`;
}

/**
 * Port of Android `SeriesPlaybackPolicy.latestContinueWatchingCards`:
 * 1. Sort by `updatedAt` descending.
 * 2. Keep only the first (latest) record per `<mediaType>:<continueWatchingTitleId>`.
 * 3. Filter via `shouldIncludeInContinueWatching`.
 */
export function latestContinueWatchingCards(
  history: WatchProgressItem[]
): WatchProgressItem[] {
  const sorted = [...history].sort((a, b) => b.updatedAt - a.updatedAt);
  const seen = new Set<string>();
  const out: WatchProgressItem[] = [];
  for (const rec of sorted) {
    const key = continueWatchingCardKey(rec);
    if (seen.has(key)) continue;
    seen.add(key);
    if (shouldIncludeInContinueWatching(rec)) {
      out.push(rec);
    }
  }
  return out;
}

/**
 * Opens the SERIES Details item for a series card, never the episode ID.
 */
export function continueWatchingDetailItem(progress: WatchProgressItem): MediaItem {
  const titleId = continueWatchingTitleId(progress);
  return {
    id: titleId,
    mediaType: progress.mediaType,
    title: progress.title,
    posterUrl: progress.posterUrl,
    backdropUrl: progress.backdropUrl,
    logoUrl: null,
    year: null,
    rating: null,
    description: null,
    genres: [],
  };
}

/**
 * Returns every `contentId` in `allProfileRows` belonging to the same series as `target`,
 * so removing a series from Continue Watching tombstones all of its episode records.
 */
export function matchingSeriesProgressContentIds(
  allProfileRows: WatchProgressItem[],
  target: WatchProgressItem
): string[] {
  const targetTitleId = continueWatchingTitleId(target);
  const ids = new Set<string>();
  if (target.contentId.trim()) ids.add(target.contentId.trim());
  for (const row of allProfileRows) {
    if (row.mediaType === "series" && continueWatchingTitleId(row) === targetTitleId) {
      if (row.contentId.trim()) ids.add(row.contentId.trim());
    }
  }
  return Array.from(ids);
}

export interface HeroResumeState {
  progress: WatchProgressItem;
  episodeTag: string | null;
  minutesLeft: number;
}

/**
 * Resolves Hero Resume CTA state (episode tag only for series, minutes left).
 * Finished titles return null so the normal Play / Details CTA is shown.
 */
export function resolveHeroResumeState(
  item: MediaItem,
  progressByTitleKey: Map<string, WatchProgressItem>
): HeroResumeState | null {
  const key = titleProgressKey(item.id);
  const matched = progressByTitleKey.get(key);
  if (!matched) return null;
  const effectivePos = effectiveStartPositionMsLocal(matched.positionMs, matched.durationMs);
  if (effectivePos <= 5_000) return null;
  const minutesLeft =
    matched.durationMs > 0
      ? Math.floor(Math.max(0, matched.durationMs - effectivePos) / 60_000)
      : 0;
  const episodeTag = item.mediaType === "series" ? homeEpisodeTag(matched) : null;
  return {
    progress: matched,
    episodeTag,
    minutesLeft,
  };
}

/**
 * Builds a lookup map `titleProgressKey -> latest WatchProgressItem` for Hero Resume resolution.
 */
export function buildProgressByTitleKey(
  history: WatchProgressItem[]
): Map<string, WatchProgressItem> {
  const sorted = [...history].sort((a, b) => b.updatedAt - a.updatedAt);
  const map = new Map<string, WatchProgressItem>();
  for (const rec of sorted) {
    const k = titleProgressKey(continueWatchingTitleId(rec));
    if (k && !map.has(k)) {
      map.set(k, rec);
    }
  }
  return map;
}

/**
 * Plans Home row batch loading: first 8 rows in effective order, then background batches of 6.
 */
export function planHomeRowBatches<T>(
  orderedItems: T[],
  initialSize = 8,
  batchSize = 6
): { initial: T[]; batches: T[][] } {
  const initial = orderedItems.slice(0, initialSize);
  const rest = orderedItems.slice(initialSize);
  const batches: T[][] = [];
  for (let i = 0; i < rest.length; i += batchSize) {
    batches.push(rest.slice(i, i + batchSize));
  }
  return { initial, batches };
}
