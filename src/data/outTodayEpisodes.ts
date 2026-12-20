// Pure, unit-testable "Out today" / New-episode badges policy for followed series.
// Mirrors Android: data/OutTodayEpisodes.kt.

export const MAX_FOLLOWED_SERIES = 40;
export const RECENT_WATCH_WINDOW_DAYS = 60;
export const RECENT_WATCH_WINDOW_MS = RECENT_WATCH_WINDOW_DAYS * 24 * 60 * 60 * 1000;
export const BADGE_EXPIRY_DAYS = 7;
export const OUT_TODAY_CACHE_TTL_MS = 12 * 60 * 60 * 1000;
export const OUT_TODAY_CACHE_MAX_ENTRIES = 40;
export const OUT_TODAY_MAX_CONCURRENT = 4;

const SEASON_EP_RE = /S(\d+)\s*E(\d+)/i;
const TRAILING_COLON_SE_RE = /:(\d+):(\d+)$/;

export interface OutTodayEpisodeLike {
  id: string;
  season: number;
  episode: number;
  title: string;
  airDate?: string | null;
}

export interface OutTodayProgressLike {
  profileId: string;
  contentId: string;
  mediaType: string;
  title: string;
  posterUrl: string | null;
  backdropUrl: string | null;
  positionMs: number;
  durationMs: number;
  episodeId?: string | null;
  episodeLabel?: string | null;
  updatedAt: number;
}

export interface OutTodayEntry {
  seriesId: string;
  seriesTitle: string;
  episode: OutTodayEpisodeLike;
  airDateIso: string;
  episodeCode: string;
  posterUrl: string | null;
  backdropUrl: string | null;
}

export function normalizeAirDateIso(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed || trimmed.length < 10) return null;
  const iso = trimmed.slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(iso) ? iso : null;
}

export function daysBetweenIsoDates(fromIso: string, toIso: string): number | null {
  const f = normalizeAirDateIso(fromIso);
  const t = normalizeAirDateIso(toIso);
  if (!f || !t) return null;
  const fm = Date.parse(`${f}T00:00:00Z`);
  const tm = Date.parse(`${t}T00:00:00Z`);
  if (!Number.isFinite(fm) || !Number.isFinite(tm)) return null;
  return Math.floor((tm - fm) / (24 * 60 * 60 * 1000));
}

export function todayIsoUtc(nowMs = Date.now()): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

export function isAfterFurthest(
  seasonNumber: number,
  episodeNumber: number,
  furthest: [number, number] | null
): boolean {
  if (!furthest) return true;
  return (
    seasonNumber > furthest[0] ||
    (seasonNumber === furthest[0] && episodeNumber > furthest[1])
  );
}

export function extractSeasonEpisodeFromProgress(
  progress: OutTodayProgressLike
): [number, number] | null {
  if (progress.episodeLabel) {
    const m = SEASON_EP_RE.exec(progress.episodeLabel);
    if (m) {
      const s = Number.parseInt(m[1], 10);
      const e = Number.parseInt(m[2], 10);
      if (s > 0 && e > 0) return [s, e];
    }
  }
  const raw = progress.episodeId?.trim() || progress.contentId;
  const cm = TRAILING_COLON_SE_RE.exec(raw.trim());
  if (cm) {
    const s = Number.parseInt(cm[1], 10);
    const e = Number.parseInt(cm[2], 10);
    if (s > 0 && e > 0) return [s, e];
  }
  return null;
}

export function canonicalSeriesKeyFromId(rawId: string): string {
  const trimmed = rawId.trim().toLowerCase();
  if (!trimmed) return "";
  if (trimmed.startsWith("srv:") || trimmed.startsWith("dav:")) return trimmed;
  if (trimmed.startsWith("tmdb:series:")) return trimmed;
  const cm = TRAILING_COLON_SE_RE.exec(trimmed);
  if (cm) return trimmed.slice(0, cm.index);
  return trimmed;
}

/**
 * Single shared rule across Continue Watching detection/overlay & Details "New" pills:
 * unwatched, strictly after furthest reached, and airDate in [today - 7d, today].
 */
export function isNewEpisodeInWindow(params: {
  episodeId: string;
  season: number;
  episode: number;
  airDate: string | null | undefined;
  watchedEpisodeIds: Set<string>;
  todayIso: string;
  furthestReached?: [number, number] | null;
}): boolean {
  if (params.watchedEpisodeIds.has(params.episodeId)) return false;
  if (!isAfterFurthest(params.season, params.episode, params.furthestReached ?? null)) {
    return false;
  }
  const airIso = normalizeAirDateIso(params.airDate);
  if (!airIso) return false;
  const ageDays = daysBetweenIsoDates(airIso, params.todayIso);
  if (ageDays === null) return false;
  return ageDays >= 0 && ageDays <= BADGE_EXPIRY_DAYS;
}

export function findOutTodayEpisode(params: {
  seriesId: string;
  seriesTitle: string;
  posterUrl: string | null;
  backdropUrl: string | null;
  episodes: OutTodayEpisodeLike[];
  watchedEpisodeIds: Set<string>;
  todayIso: string;
  furthestReached?: [number, number] | null;
}): OutTodayEntry | null {
  if (!params.episodes.length) return null;
  const ordered = params.episodes
    .slice()
    .sort((a, b) => (a.season !== b.season ? a.season - b.season : a.episode - b.episode));
  const hit = ordered.find((ep) =>
    isNewEpisodeInWindow({
      episodeId: ep.id,
      season: ep.season,
      episode: ep.episode,
      airDate: ep.airDate,
      watchedEpisodeIds: params.watchedEpisodeIds,
      todayIso: params.todayIso,
      furthestReached: params.furthestReached ?? null,
    })
  );
  if (!hit) return null;
  const airIso = normalizeAirDateIso(hit.airDate);
  if (!airIso) return null;
  return {
    seriesId: params.seriesId,
    seriesTitle: params.seriesTitle,
    episode: hit,
    airDateIso: airIso,
    episodeCode: `S${hit.season} E${hit.episode}`,
    posterUrl: params.posterUrl,
    backdropUrl: params.backdropUrl,
  };
}

export function computeFurthestBySeries(
  progressRows: OutTodayProgressLike[]
): Map<string, [number, number]> {
  const map = new Map<string, [number, number]>();
  for (const row of progressRows) {
    if (row.mediaType.toLowerCase() === "movie") continue;
    const key = canonicalSeriesKeyFromId(row.episodeId || row.contentId);
    const se = extractSeasonEpisodeFromProgress(row);
    if (!key || !se) continue;
    const cur = map.get(key);
    if (!cur || se[0] > cur[0] || (se[0] === cur[0] && se[1] > cur[1])) {
      map.set(key, se);
    }
  }
  return map;
}

export function collectFollowedSeriesIds(params: {
  progressRows: OutTodayProgressLike[];
  favoriteSeriesIds?: string[];
  nowMs?: number;
  maxCount?: number;
}): string[] {
  const nowMs = params.nowMs ?? Date.now();
  const maxCount = params.maxCount ?? MAX_FOLLOWED_SERIES;
  const cutoff = nowMs - RECENT_WATCH_WINDOW_MS;
  const byKey = new Map<string, { id: string; lastTs: number }>();

  for (const row of params.progressRows) {
    if (row.mediaType.toLowerCase() === "movie") continue;
    if (row.updatedAt < cutoff) continue;
    const key = canonicalSeriesKeyFromId(row.episodeId || row.contentId);
    if (!key) continue;
    const prev = byKey.get(key);
    if (!prev || row.updatedAt > prev.lastTs) {
      byKey.set(key, { id: key, lastTs: row.updatedAt });
    }
  }
  for (const fid of params.favoriteSeriesIds ?? []) {
    const key = canonicalSeriesKeyFromId(fid);
    if (key && !byKey.has(key)) {
      byKey.set(key, { id: key, lastTs: 0 });
    }
  }
  return Array.from(byKey.values())
    .sort((a, b) => b.lastTs - a.lastTs)
    .slice(0, maxCount)
    .map((e) => e.id);
}

/**
 * Pure display-only Continue Watching overlay (zero DB/sync writes):
 * - Unfinished CW card: keeps card & position untouched, adds only "New · S# E#" badge.
 * - Finished CW card / dropped out within 60 days: promotes new episode to front with badge.
 * - Favorites-only never-started series: NEVER added to Continue Watching.
 */
export function buildNewEpisodeBadgeMap(params: {
  progressRows: OutTodayProgressLike[];
  outTodayEntries: OutTodayEntry[];
  watchedEpisodeIds: Set<string>;
  todayIso: string;
}): Map<string, string> {
  const badges = new Map<string, string>();
  if (params.outTodayEntries.length === 0) return badges;
  const furthest = computeFurthestBySeries(params.progressRows);
  for (const entry of params.outTodayEntries) {
    const key = canonicalSeriesKeyFromId(entry.seriesId);
    const active = isNewEpisodeInWindow({
      episodeId: entry.episode.id,
      season: entry.episode.season,
      episode: entry.episode.episode,
      airDate: entry.airDateIso,
      watchedEpisodeIds: params.watchedEpisodeIds,
      todayIso: params.todayIso,
      furthestReached: furthest.get(key) ?? null,
    });
    if (active) {
      badges.set(key, entry.episodeCode);
    }
  }
  return badges;
}
