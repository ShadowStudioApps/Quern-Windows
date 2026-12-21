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

// ---------------------------------------------------------------------------
// Global Preferred Audio Language (exact Android `AudioLanguage` enum parity)
// ---------------------------------------------------------------------------

export type AudioLanguage =
  | "ORIGINAL"
  | "ARABIC"
  | "ENGLISH"
  | "FRENCH"
  | "SPANISH"
  | "GERMAN"
  | "TURKISH"
  | "JAPANESE"
  | "RUSSIAN"
  | "PORTUGUESE";

export interface AudioLanguageDef {
  id: AudioLanguage;
  isoCode: string;
  /** Native display name for language chips (ORIGINAL uses localized string). */
  nativeLabel: string;
  /** Extra words used for whole-word fallback matching against track titles. */
  matchWords: string[];
  /** ISO 639-1 and ISO 639-2/B/T aliases accepted when matching stream tracks. */
  aliases: string[];
}

export const DEFAULT_AUDIO_LANGUAGE: AudioLanguage = "ORIGINAL";

/** Exact order, enum names and ISO codes from Android `AppSettings.kt`. */
export const AUDIO_LANGUAGE_OPTIONS: AudioLanguageDef[] = [
  { id: "ORIGINAL", isoCode: "", nativeLabel: "Original Audio", matchWords: [], aliases: [] },
  {
    id: "ARABIC",
    isoCode: "ar",
    nativeLabel: "العربية",
    matchWords: ["arabic", "العربية"],
    aliases: ["ar", "ara", "arb", "arz", "acm", "apc"],
  },
  {
    id: "ENGLISH",
    isoCode: "en",
    nativeLabel: "English",
    matchWords: ["english"],
    aliases: ["en", "eng"],
  },
  {
    id: "FRENCH",
    isoCode: "fr",
    nativeLabel: "Français",
    matchWords: ["french", "français", "francais"],
    aliases: ["fr", "fre", "fra"],
  },
  {
    id: "SPANISH",
    isoCode: "es",
    nativeLabel: "Español",
    matchWords: ["spanish", "español", "espanol", "castellano"],
    aliases: ["es", "spa"],
  },
  {
    id: "GERMAN",
    isoCode: "de",
    nativeLabel: "Deutsch",
    matchWords: ["german", "deutsch"],
    aliases: ["de", "ger", "deu"],
  },
  {
    id: "TURKISH",
    isoCode: "tr",
    nativeLabel: "Türkçe",
    matchWords: ["turkish", "türkçe", "turkce"],
    aliases: ["tr", "tur"],
  },
  {
    id: "JAPANESE",
    isoCode: "ja",
    nativeLabel: "日本語",
    matchWords: ["japanese", "日本語"],
    aliases: ["ja", "jpn"],
  },
  {
    id: "RUSSIAN",
    isoCode: "ru",
    nativeLabel: "Русский",
    matchWords: ["russian", "русский"],
    aliases: ["ru", "rus"],
  },
  {
    id: "PORTUGUESE",
    isoCode: "pt",
    nativeLabel: "Português",
    matchWords: ["portuguese", "português", "portugues"],
    aliases: ["pt", "por", "pob"],
  },
];

const AUDIO_LANG_BY_ID = new Map<string, AudioLanguageDef>(
  AUDIO_LANGUAGE_OPTIONS.map((o) => [o.id, o])
);

/** Normalizes any stored/synced audio language name or ISO code to `AudioLanguage`. */
export function resolveAudioLanguage(raw: string | null | undefined): AudioLanguage {
  const upper = (raw ?? "").trim().toUpperCase();
  if (!upper) return DEFAULT_AUDIO_LANGUAGE;
  if (AUDIO_LANG_BY_ID.has(upper)) return upper as AudioLanguage;
  const lower = upper.toLowerCase().split(/[-_]/)[0];
  const byAlias = AUDIO_LANGUAGE_OPTIONS.find((o) => o.aliases.includes(lower));
  return byAlias ? byAlias.id : DEFAULT_AUDIO_LANGUAGE;
}

export function audioLanguageIsoCode(raw: string | null | undefined): string {
  const def = AUDIO_LANG_BY_ID.get(resolveAudioLanguage(raw));
  return def?.isoCode ?? "";
}

export function expandIsoLanguageCodes(codeOrEnum: string | null | undefined): string[] {
  const clean = (codeOrEnum ?? "").trim().toLowerCase();
  if (!clean) return [];
  const base = clean.split(/[-_]/)[0];
  const byEnum = AUDIO_LANG_BY_ID.get(clean.toUpperCase());
  if (byEnum && byEnum.aliases.length > 0) return byEnum.aliases;
  const byAlias = AUDIO_LANGUAGE_OPTIONS.find((o) => o.aliases.includes(base));
  if (byAlias) return byAlias.aliases;
  return base ? [base] : [];
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function hasWholeWord(haystack: string, needle: string): boolean {
  if (!needle) return false;
  // Use whitespace/punctuation boundaries so Unicode names (العربية, 日本語, Русский) work cleanly.
  const pattern = new RegExp(`(?:^|[^\\p{L}\\p{N}])${escapeRegExp(needle)}(?:$|[^\\p{L}\\p{N}])`, "iu");
  return pattern.test(haystack);
}

/**
 * Matches a language enum name or ISO 639-1 / 639-2 code against audio tracks.
 * Checks normalized `track.lang` (stripping region tags like `en-US` / `pt-BR`) first,
 * then falls back to whole-word matching on `track.label` (never loose substring matches).
 */
export function matchTrackByLanguageCode<T extends TrackCandidate>(
  tracks: T[],
  codeOrEnum: string | null | undefined
): T | null {
  if (tracks.length === 0) return null;
  const aliases = expandIsoLanguageCodes(codeOrEnum);
  if (aliases.length === 0) return null;
  const aliasSet = new Set(aliases);

  const byLangExact = tracks.find((t) => {
    const raw = (t.lang ?? "").trim().toLowerCase();
    return raw.length > 0 && aliasSet.has(raw);
  });
  if (byLangExact) return byLangExact;

  const byLangBase = tracks.find((t) => {
    const base = (t.lang ?? "").trim().toLowerCase().split(/[-_]/)[0];
    return base.length > 0 && aliasSet.has(base);
  });
  if (byLangBase) return byLangBase;

  const def = AUDIO_LANGUAGE_OPTIONS.find((o) => o.aliases.includes(aliases[0]));
  const wordCandidates = [...aliases, ...(def?.matchWords ?? [])];
  const byLabel = tracks.find((t) => {
    const label = t.label.trim();
    return label.length > 0 && wordCandidates.some((w) => hasWholeWord(label, w));
  });
  return byLabel ?? null;
}

/**
 * Audio track selection priority matching Android `QuernPlayerScreen`:
 * 1. Saved per-series audio preference (exact label first, then language code).
 * 2. Global Preferred Audio Language setting (`ORIGINAL` means no preference).
 * 3. `null` (keep stream default track).
 */
export function resolvePreferredAudioTrack<T extends TrackCandidate>(
  tracks: T[],
  seriesPref?: SeriesPreference | null,
  globalAudioLanguage?: string | null
): T | null {
  if (tracks.length === 0) return null;

  const hasSeriesPref = Boolean(
    seriesPref && (seriesPref.audioLanguage?.trim() || seriesPref.audioLabel?.trim())
  );
  if (hasSeriesPref && seriesPref) {
    const cleanLabel = seriesPref.audioLabel?.trim().toLowerCase();
    if (cleanLabel) {
      const byLabel = tracks.find((t) => t.label.trim().toLowerCase() === cleanLabel);
      if (byLabel) return byLabel;
    }
    if (seriesPref.audioLanguage?.trim()) {
      const bySeriesLang = matchTrackByLanguageCode(tracks, seriesPref.audioLanguage);
      if (bySeriesLang) return bySeriesLang;
    }
    // Saved per-series choice exists but didn't match this stream -> fall back to global setting.
  }

  const globalId = resolveAudioLanguage(globalAudioLanguage);
  if (globalId === "ORIGINAL") return null;
  return matchTrackByLanguageCode(tracks, globalId);
}
