export interface SeriesPreference {
  audioLanguage?: string | null;
  audioLabel?: string | null;
  subtitleLanguage?: string | null;
  subtitleLabel?: string | null;
  subtitlesDisabled?: boolean | null;
  preferredAddonId?: string | null;
  updatedAt: number;
}

/**
 * Exact port of Android `SeriesPreferencePolicy.storageKey`:
 * `<profile>::<series>` in lowercase.
 */
export function seriesPreferenceStorageKey(profileId: string, seriesKey: string): string {
  const cleanProfile = (profileId.trim().toLowerCase() || "default");
  const cleanSeries = seriesKey.trim().toLowerCase();
  return `${cleanProfile}::${cleanSeries}`;
}

/**
 * Resolves the series ID used to key `SeriesPreferenceStore`:
 * always prefers the explicit `seriesId` (Details item id or `continueWatchingTitleId(cw)`),
 * never an episode id when `seriesId` is known.
 */
export function resolvePlaybackSeriesId(
  mediaType: string,
  explicitSeriesId: string | null | undefined,
  fallbackContentId: string
): string | null {
  if (mediaType !== "series") return null;
  const cleanExplicit = explicitSeriesId?.trim();
  if (cleanExplicit) return cleanExplicit;
  const cleanFallback = fallbackContentId.trim();
  return cleanFallback || null;
}

export function mergeSeriesAudioPref(
  existing: SeriesPreference | null | undefined,
  language: string | null | undefined,
  label: string | null | undefined,
  nowMs = Date.now()
): SeriesPreference {
  const base: SeriesPreference = existing ? { ...existing } : { updatedAt: 0 };
  return {
    ...base,
    audioLanguage: language?.trim() || null,
    audioLabel: label?.trim() || null,
    updatedAt: nowMs,
  };
}

export function mergeSeriesSubtitlePref(
  existing: SeriesPreference | null | undefined,
  disabled: boolean,
  language: string | null | undefined,
  label: string | null | undefined,
  nowMs = Date.now()
): SeriesPreference {
  const base: SeriesPreference = existing ? { ...existing } : { updatedAt: 0 };
  if (disabled) {
    return {
      ...base,
      subtitlesDisabled: true,
      subtitleLanguage: null,
      subtitleLabel: null,
      updatedAt: nowMs,
    };
  }
  return {
    ...base,
    subtitlesDisabled: false,
    subtitleLanguage: language?.trim() || null,
    subtitleLabel: label?.trim() || null,
    updatedAt: nowMs,
  };
}

export function mergeSeriesPreferredAddon(
  existing: SeriesPreference | null | undefined,
  addonId: string | null | undefined,
  nowMs = Date.now()
): SeriesPreference {
  const base: SeriesPreference = existing ? { ...existing } : { updatedAt: 0 };
  const clean = addonId?.trim();
  if (!clean) return base;
  return {
    ...base,
    preferredAddonId: clean,
    updatedAt: nowMs,
  };
}

export function removeSeriesPreferencesForProfile(
  prefs: Record<string, SeriesPreference>,
  profileId: string
): Record<string, SeriesPreference> {
  const prefix = `${(profileId.trim().toLowerCase() || "default")}::`;
  const next: Record<string, SeriesPreference> = {};
  for (const [k, v] of Object.entries(prefs)) {
    if (!k.startsWith(prefix)) {
      next[k] = v;
    }
  }
  return next;
}

export interface TrackCandidate {
  id: number;
  lang?: string;
  label: string;
}

/**
 * Matches a saved language/label against player tracks (exact label first, then lang prefix).
 */
export function matchPreferredTrack<T extends TrackCandidate>(
  tracks: T[],
  prefLang?: string | null,
  prefLabel?: string | null
): T | null {
  if (tracks.length === 0) return null;
  const cleanLabel = prefLabel?.trim().toLowerCase();
  if (cleanLabel) {
    const byLabel = tracks.find((t) => t.label.trim().toLowerCase() === cleanLabel);
    if (byLabel) return byLabel;
  }
  const cleanLang = prefLang?.trim().toLowerCase();
  if (cleanLang) {
    const byExact = tracks.find((t) => (t.lang ?? "").trim().toLowerCase() === cleanLang);
    if (byExact) return byExact;
    const prefix = cleanLang.slice(0, 2);
    if (prefix.length === 2) {
      const byPrefix = tracks.find((t) =>
        (t.lang ?? "").trim().toLowerCase().startsWith(prefix)
      );
      if (byPrefix) return byPrefix;
      const byName = tracks.find((t) => t.label.trim().toLowerCase().includes(prefix));
      if (byName) return byName;
    }
  }
  return null;
}
