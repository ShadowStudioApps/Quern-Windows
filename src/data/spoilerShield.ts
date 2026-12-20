import type { EpisodeItem } from "../model/state";

export interface PreviouslyOnRecap {
  seasonNumber: number;
  episodeNumber: number;
  title: string;
  synopsis: string;
}

/**
 * Port of Android `SpoilerShieldPolicy.shouldMaskEpisode`.
 * When `hideSpoilers` is true, unwatched or partially watched episodes stay masked
 * until the active profile finishes that exact episode (>= 92%).
 */
export function shouldMaskEpisode(
  hideSpoilers: boolean,
  episodeId: string,
  watchedEpisodeIds: Set<string>
): boolean {
  if (!hideSpoilers) return false;
  const clean = episodeId.trim();
  if (!clean) return true;
  return !watchedEpisodeIds.has(clean);
}

export function shouldShowPreviouslyOnRecap(
  hideSpoilers: boolean,
  previousEpisodeId: string,
  watchedEpisodeIds: Set<string>
): boolean {
  return !shouldMaskEpisode(hideSpoilers, previousEpisodeId, watchedEpisodeIds);
}

export function resolvePreviouslyOnRecap(
  previousEpisode: EpisodeItem | null | undefined,
  hideSpoilers: boolean,
  watchedEpisodeIds: Set<string>
): PreviouslyOnRecap | null {
  if (!previousEpisode) return null;
  const synopsis = previousEpisode.overview?.trim() ?? "";
  if (!synopsis) return null;
  if (!shouldShowPreviouslyOnRecap(hideSpoilers, previousEpisode.id, watchedEpisodeIds)) {
    return null;
  }
  return {
    seasonNumber: previousEpisode.season,
    episodeNumber: previousEpisode.episode,
    title: previousEpisode.title,
    synopsis,
  };
}

export function safeEpisodeTitle(
  hideSpoilers: boolean,
  episodeId: string,
  episodeNumber: number,
  originalTitle: string,
  watchedEpisodeIds: Set<string>,
  isArabic: boolean
): string {
  if (!shouldMaskEpisode(hideSpoilers, episodeId, watchedEpisodeIds)) {
    return originalTitle;
  }
  return isArabic ? `الحلقة ${episodeNumber}` : `Episode ${episodeNumber}`;
}

export function safeEpisodeOverview(
  hideSpoilers: boolean,
  episodeId: string,
  overview: string | null | undefined,
  watchedEpisodeIds: Set<string>
): string | null {
  if (shouldMaskEpisode(hideSpoilers, episodeId, watchedEpisodeIds)) {
    return null;
  }
  const clean = overview?.trim();
  return clean ? clean : null;
}

/**
 * Exact port of Android `QuernPlayerScreen.kt` ~L1285-1296:
 * Show Season Complete card only when a series episode ended, auto-play did not switch,
 * and there is NO next episode at all.
 */
export function isLastEpisodeOfSeason(
  mediaType: string,
  nextEpisode: EpisodeItem | null | undefined
): boolean {
  if (mediaType !== "series") return false;
  return !nextEpisode;
}
