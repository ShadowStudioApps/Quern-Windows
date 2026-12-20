import {
  LEGACY_MANUAL_WATCHED_DURATION_MS,
  MANUAL_WATCHED_DURATION_MS,
  continueWatchingTitleId,
  isManualWatchedMark,
  latestContinueWatchingCards,
  titleProgressKey,
} from "./continueWatching.ts";
import type { EpisodeItem, MediaItem, WatchProgressItem } from "../model/state";

export {
  LEGACY_MANUAL_WATCHED_DURATION_MS,
  MANUAL_WATCHED_DURATION_MS,
  isManualWatchedMark,
};

const FINISHED_RATIO = 0.92;

export function isRecordWatched(positionMs: number, durationMs: number): boolean {
  if (!Number.isFinite(durationMs) || durationMs <= 0) return false;
  return positionMs >= durationMs * FINISHED_RATIO;
}

/**
 * Computes watched movie IDs for poster badges (Home, Library, Search, More like this).
 * Only movies with finished progress (>= 92% or manual mark 1001/60000 ms) are included.
 */
export function watchedMovieIdsFromRecords(
  records: WatchProgressItem[],
  activeProfileId?: string
): Set<string> {
  const out = new Set<string>();
  const targetProfile = activeProfileId?.trim();
  for (const r of records) {
    if (targetProfile && r.profileId !== targetProfile) continue;
    const episodic =
      r.mediaType === "series" || Boolean(r.episodeId?.trim()) || Boolean(r.episodeLabel?.trim());
    if (!episodic && isRecordWatched(r.positionMs, r.durationMs)) {
      const id = r.contentId.trim();
      if (id) out.add(id);
    }
  }
  return out;
}

export function isMovieWatched(item: MediaItem, watchedMovieIds: Set<string>): boolean {
  if (item.mediaType === "series" || watchedMovieIds.size === 0) return false;
  if (watchedMovieIds.has(item.id)) return true;
  const imdb = item.imdbId?.trim();
  if (imdb && watchedMovieIds.has(imdb)) return true;
  const key = titleProgressKey(item.id);
  return key ? watchedMovieIds.has(key) : false;
}

/**
 * F3: Effective Stremio type string, preserving custom `rawType` (e.g. non-standard types)
 * instead of hardcoding `"movie"` / `"series"`.
 */
export function effectiveStremioType(item: Pick<MediaItem, "mediaType" | "rawType">): string {
  const raw = item.rawType?.trim();
  return raw ? raw : item.mediaType;
}

/**
 * F3: Exact port of `QuernRepository.markMovieWatched / markMovieUnwatched`:
 * returns trimmed, distinct `[item.id, item.imdbId]` target IDs.
 */
export function movieMarkTargetIds(item: Pick<MediaItem, "id" | "imdbId">): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const candidate of [item.id, item.imdbId]) {
    const clean = candidate?.trim();
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

/**
 * F2: Exact port of `QuernRepository.getSeriesWatchHistory`:
 * returns live progress rows in `profileProgress` belonging to `item`'s canonical series ID.
 */
export function filterSeriesWatchHistory(
  profileProgress: WatchProgressItem[],
  item: Pick<MediaItem, "id" | "imdbId">
): WatchProgressItem[] {
  const candidates = new Set<string>();
  const idKey = titleProgressKey(item.id);
  if (idKey) candidates.add(idKey);
  if (item.imdbId?.trim()) {
    const imdbKey = titleProgressKey(item.imdbId.trim());
    if (imdbKey) candidates.add(imdbKey);
  }
  if (candidates.size === 0) return [];
  return profileProgress.filter((row) => {
    const isSeriesRow =
      row.mediaType === "series" || Boolean(row.episodeId?.trim()) || Boolean(row.episodeLabel?.trim());
    if (!isSeriesRow) return false;
    const rowTitleKey = titleProgressKey(continueWatchingTitleId(row));
    return candidates.has(rowTitleKey);
  });
}

export interface NextUpResolution {
  targetEpisode: EpisodeItem;
  existingProgress: WatchProgressItem | null;
}

/**
 * F2: Exact port of Android `WatchedPolicy.resolveNextUpAfterManualMark`:
 * - Returns `null` if the series was NOT already in Continue Watching (never-started series stay out).
 * - Returns `null` if no released unwatched episode remains (finished series leave CW).
 * - Otherwise returns the next released unwatched episode plus any existing progress row so its
 *   saved position/duration are never overwritten with 0.
 */
export function resolveNextUpAfterManualMark(
  episodes: EpisodeItem[],
  priorSeriesHistory: WatchProgressItem[],
  updatedWatchedIds: Set<string>,
  afterEpisode: EpisodeItem | null | undefined,
  todayIso: string
): NextUpResolution | null {
  if (latestContinueWatchingCards(priorSeriesHistory).length === 0) {
    return null;
  }
  const released = releasedEpisodes(episodes, todayIso);
  if (released.length === 0) return null;
  const nextEp = nextUnwatchedEpisode(released, updatedWatchedIds, afterEpisode);
  if (!nextEp) return null;
  const existing =
    priorSeriesHistory.find((p) => p.contentId === nextEp.id || p.episodeId === nextEp.id) ?? null;
  return { targetEpisode: nextEp, existingProgress: existing };
}

/**
 * F2: Exact port of Android `WatchedPolicy.buildNextUpProgress`:
 * - If a row already exists for the target episode, preserve its saved position/duration and only
 *   bump `updatedAt` to `max(existing.updatedAt, updatedAtMs)`.
 * - Otherwise insert a zero-position "next up" record using `effectiveStremioType(item)`.
 */
export function buildNextUpProgress(
  profileId: string,
  item: MediaItem,
  episode: EpisodeItem,
  existingProgress: WatchProgressItem | null | undefined,
  updatedAtMs: number
): WatchProgressItem {
  if (existingProgress) {
    return {
      ...existingProgress,
      updatedAt: Math.max(existingProgress.updatedAt, updatedAtMs),
    };
  }
  return {
    profileId,
    contentId: episode.id,
    title: item.title,
    mediaType: effectiveStremioType(item),
    posterUrl: item.posterUrl,
    backdropUrl: item.backdropUrl,
    positionMs: 0,
    durationMs: 0,
    episodeId: episode.id,
    episodeLabel: `S${episode.season}E${episode.episode} · ${episode.title}`,
    updatedAt: updatedAtMs,
  };
}

/**
 * Port of Android `SpoilerShieldPolicy.watchedEpisodeIdsForProfile` / `WatchedPolicy`:
 * Returns finished episode IDs for the active profile only.
 */
export function watchedEpisodeIdsForProfile(
  activeProfileId: string,
  records: WatchProgressItem[]
): Set<string> {
  const target = activeProfileId.trim();
  const out = new Set<string>();
  if (!target) return out;
  for (const r of records) {
    if (r.profileId !== target) continue;
    if (!isRecordWatched(r.positionMs, r.durationMs)) continue;
    const epId = r.episodeId?.trim();
    const cid = r.contentId.trim();
    if (epId) out.add(epId);
    else if (cid) out.add(cid);
  }
  return out;
}

export function isEpisodeReleased(episode: EpisodeItem, todayIso: string): boolean {
  const air = episode.released?.trim().slice(0, 10);
  if (!air || air.length < 10) return true;
  return air <= todayIso;
}

export function releasedEpisodes(episodes: EpisodeItem[], todayIso: string): EpisodeItem[] {
  return episodes.filter((ep) => isEpisodeReleased(ep, todayIso));
}

export function areAllReleasedEpisodesWatched(
  episodes: EpisodeItem[],
  watchedEpisodeIds: Set<string>,
  todayIso: string
): boolean {
  const released = releasedEpisodes(episodes, todayIso);
  if (released.length === 0) return false;
  return released.every((ep) => watchedEpisodeIds.has(ep.id));
}

export function isSeasonWatched(
  episodes: EpisodeItem[],
  seasonNumber: number,
  watchedEpisodeIds: Set<string>,
  todayIso: string
): boolean {
  return areAllReleasedEpisodesWatched(
    episodes.filter((ep) => ep.season === seasonNumber),
    watchedEpisodeIds,
    todayIso
  );
}

export function nextUnwatchedEpisode(
  episodes: EpisodeItem[],
  watchedEpisodeIds: Set<string>,
  afterEpisode?: EpisodeItem | null
): EpisodeItem | null {
  if (episodes.length === 0) return null;
  const ordered = [...episodes].sort((a, b) =>
    a.season !== b.season ? a.season - b.season : a.episode - b.episode
  );
  if (afterEpisode) {
    const idx = ordered.findIndex((e) => e.id === afterEpisode.id);
    if (idx >= 0) {
      const after = ordered.slice(idx + 1).find((e) => !watchedEpisodeIds.has(e.id));
      if (after) return after;
    }
  }
  return ordered.find((e) => !watchedEpisodeIds.has(e.id)) ?? null;
}

export function resolveTargetEpisodeAfterToggle(
  episodes: EpisodeItem[],
  toggledEpisode: EpisodeItem,
  markedWatched: boolean,
  updatedWatchedIds: Set<string>,
  currentSelectedEpisode: EpisodeItem | null
): EpisodeItem | null {
  if (episodes.length === 0) return currentSelectedEpisode;
  if (markedWatched) {
    if (!currentSelectedEpisode || currentSelectedEpisode.id === toggledEpisode.id) {
      return (
        nextUnwatchedEpisode(episodes, updatedWatchedIds, toggledEpisode) ??
        currentSelectedEpisode
      );
    }
    return currentSelectedEpisode;
  }
  return nextUnwatchedEpisode(episodes, updatedWatchedIds) ?? toggledEpisode;
}

export function todayIsoDate(nowMs = Date.now()): string {
  const d = new Date(nowMs);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/**
 * Port of Android `DetailSectionPlaceholderPolicy`.
 */
export function shouldShowCastPlaceholder(isLoading: boolean, cast: string[]): boolean {
  return isLoading && cast.length === 0;
}

export function shouldShowMoreLikeThisPlaceholder(
  recommendationsLoaded: boolean,
  recommendations: MediaItem[]
): boolean {
  return !recommendationsLoaded && recommendations.length === 0;
}

export function shouldShowEpisodesEmptyRetry(
  mediaType: string,
  isLoading: boolean,
  episodes: EpisodeItem[]
): boolean {
  return mediaType === "series" && !isLoading && episodes.length === 0;
}

/**
 * Port of Android `DetailScreen.kt` trailer URL resolution.
 */
export function resolveTrailerUrl(
  detailTrailerUrl: string | null | undefined,
  title: string,
  year?: string | null
): string {
  const direct = detailTrailerUrl?.trim();
  if (direct && (direct.startsWith("https://") || direct.startsWith("http://"))) {
    return direct;
  }
  const q = `${title} ${year ?? ""} official trailer`.trim();
  return `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`;
}

/**
 * Bounded LIFO back stack matching Android `DetailsBackStack` (MAX_DEPTH = 5).
 */
export const DETAILS_BACK_STACK_MAX_DEPTH = 5;

export function pushDetailsBackStack(
  stack: MediaItem[],
  item: MediaItem,
  maxDepth = DETAILS_BACK_STACK_MAX_DEPTH
): MediaItem[] {
  if (maxDepth <= 0) return [];
  const next = [...stack, item];
  return next.length > maxDepth ? next.slice(next.length - maxDepth) : next;
}

export function popDetailsBackStack(stack: MediaItem[]): {
  entry: MediaItem | null;
  rest: MediaItem[];
} {
  if (stack.length === 0) return { entry: null, rest: [] };
  return {
    entry: stack[stack.length - 1],
    rest: stack.slice(0, -1),
  };
}
