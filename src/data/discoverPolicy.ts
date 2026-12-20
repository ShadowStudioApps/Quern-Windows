// Pure, unit-testable Discover tab policy, filters, Year/Language helpers,
// identity deduplication, paging state machine, and device-only per-profile persistence.
// Mirrors Android: DiscoverPolicy.kt, DiscoverLanguage.kt, DiscoverYear.kt,
// DiscoverPagingController.kt, DiscoverChoiceStore.kt.

export const TYPE_MOVIES = "movie";
export const TYPE_SERIES = "series";
export const TYPE_ANIME = "anime";

export const MAX_ITEMS_PER_CHOICE = 600;
export const MAX_CONSECUTIVE_EMPTY_FILTERED_PAGES = 3;
export const MAX_CONSECUTIVE_EMPTY_YEAR_PAGES = 6;
export const MAX_CONCURRENT_REQUESTS = 4;
export const TURN_CHUNK_SIZE = 4;
export const PAGE_DISPLAY_TARGET = 24;
export const TMDB_DISCOVER_DEBOUNCE_MS = 300;
export const DISCOVER_OLDEST_DECADE = 1980;
export const DISCOVER_BEFORE_KEY = `before_${DISCOVER_OLDEST_DECADE}`;

const ANIME_WORD_RE = /(^|[^a-z])anime([^a-z]|$)/i;
const YEAR_RE = /\d{4}/;
const DECADE_RE = /^(\d{4})s$/;
const PUNCT_RE = /[^\p{L}\p{N}]+/gu;

export interface DiscoverCatalogExtraLike {
  name: string;
  isRequired: boolean;
  options?: string[] | null;
}

export interface DiscoverCatalogLike {
  id: string;
  mediaType: string;
  name?: string | null;
  extra?: DiscoverCatalogExtraLike[];
}

export interface DiscoverAddonLike {
  id: string;
  name: string;
  manifestUrl: string;
  enabled: boolean;
  unresolved?: boolean;
  priority?: number;
  catalogs: DiscoverCatalogLike[];
}

export interface DiscoverCatalogEntry {
  key: string;
  addonKey: string;
  addon: DiscoverAddonLike | null;
  catalog: DiscoverCatalogLike;
  rawType: string;
  presetGenre: string | null;
  supportsSkip: boolean;
  genreExtra: DiscoverCatalogExtraLike | null;
  genreRequired: boolean;
  languageExtra: DiscoverCatalogExtraLike | null;
  languageRequired: boolean;
  otherRequiredExtras: DiscoverCatalogExtraLike[];
  isTmdb: boolean;
}

export interface DiscoverAddonOption {
  addonKey: string;
  displayName: string;
}

export interface DiscoverSelection {
  typeKey: string;
  selectedAddonKey: string | null;
  selectedGenre: string | null;
  selectedLanguage: string | null;
  selectedYear: string | null;
}

export interface SavedDiscoverChoice {
  typeKey: string;
  addonKey?: string | null;
  genre?: string | null;
  language?: string | null;
  year?: string | null;
  catalogKey?: string | null;
}

export interface DiscoverMediaLike {
  id: string;
  mediaType: string;
  rawType?: string | null;
  title: string;
  year?: string | null;
  releaseDate?: string | null;
  imdbId?: string | null;
  tmdbId?: number | null;
}

// ---------- Language ----------
const PREFERRED_LANGS = ["ar", "en", "tr", "ko", "ja", "hi", "de", "fr", "es", "it", "pt", "ru"];
const LANG_ALIASES: Record<string, string> = {
  ar: "ar", ara: "ar", arabic: "ar", "العربية": "ar",
  en: "en", eng: "en", english: "en",
  tr: "tr", tur: "tr", turkish: "tr",
  ko: "ko", kor: "ko", korean: "ko",
  ja: "ja", jpn: "ja", japanese: "ja",
  hi: "hi", hin: "hi", hindi: "hi",
  de: "de", deu: "de", ger: "de", german: "de",
  fr: "fr", fra: "fr", fre: "fr", french: "fr",
  es: "es", spa: "es", spanish: "es",
  it: "it", ita: "it", italian: "it",
  pt: "pt", por: "pt", portuguese: "pt",
  ru: "ru", rus: "ru", russian: "ru",
  zh: "zh", zho: "zh", chi: "zh", chinese: "zh",
  nl: "nl", nld: "nl", dut: "nl", dutch: "nl",
  fa: "fa", fas: "fa", per: "fa", persian: "fa",
};

const LANG_LABELS_EN: Record<string, string> = {
  ar: "Arabic", en: "English", tr: "Turkish", ko: "Korean", ja: "Japanese",
  hi: "Hindi", de: "German", fr: "French", es: "Spanish", it: "Italian",
  pt: "Portuguese", ru: "Russian", zh: "Chinese", nl: "Dutch", fa: "Persian",
};

const LANG_LABELS_AR: Record<string, string> = {
  ar: "العربية", en: "الإنجليزية", tr: "التركية", ko: "الكورية", ja: "اليابانية",
  hi: "الهندية", de: "الألمانية", fr: "الفرنسية", es: "الإسبانية", it: "الإيطالية",
  pt: "البرتغالية", ru: "الروسية", zh: "الصينية", nl: "الهولندية", fa: "الفارسية",
};

export function discoverLanguageCode(value: string): string | null {
  return LANG_ALIASES[value.trim().toLowerCase()] ?? null;
}

export function discoverLanguageKey(value: string): string {
  return discoverLanguageCode(value) ?? value.trim();
}

export function discoverLanguageLabel(value: string, isArabic: boolean): string {
  const c = discoverLanguageCode(value);
  if (!c) return value;
  return (isArabic ? LANG_LABELS_AR[c] : LANG_LABELS_EN[c]) ?? value;
}

export function availableLanguageOptions(
  entries: DiscoverCatalogEntry[],
  appLanguage: string
): string[] {
  const declared: string[] = [];
  const seenDecl = new Set<string>();
  for (const e of entries) {
    for (const raw of e.languageExtra?.options ?? []) {
      const k = discoverLanguageKey(raw);
      const low = k.toLowerCase();
      if (k && !seenDecl.has(low)) {
        seenDecl.add(low);
        declared.push(k);
      }
    }
  }
  const hasTmdb = entries.some((e) => e.isTmdb);
  const appCode = discoverLanguageCode(appLanguage.split("-")[0]);
  const ordered = [...(appCode ? [appCode] : []), ...PREFERRED_LANGS];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const code of ordered) {
    if ((hasTmdb || declared.includes(code)) && !seen.has(code)) {
      seen.add(code);
      out.push(code);
    }
  }
  for (const d of declared) {
    if (!seen.has(d)) {
      seen.add(d);
      out.push(d);
    }
  }
  return out;
}

// ---------- Genres ----------
const COMMON_TMDB_GENRES: Record<string, number> = {
  Animation: 16, Comedy: 35, Crime: 80, Documentary: 99,
  Drama: 18, Family: 10751, Mystery: 9648, Western: 37,
};
const MOVIE_TMDB_GENRES: Record<string, number> = {
  ...COMMON_TMDB_GENRES,
  Action: 28, Adventure: 12, Fantasy: 14, History: 36, Horror: 27,
  Music: 10402, Romance: 10749, "Science Fiction": 878, Thriller: 53,
  "TV Movie": 10770, War: 10752,
};
const TV_TMDB_GENRES: Record<string, number> = {
  ...COMMON_TMDB_GENRES,
  "Action & Adventure": 10759, Kids: 10762, News: 10763, Reality: 10764,
  "Sci-Fi & Fantasy": 10765, Soap: 10766, Talk: 10767, "War & Politics": 10768,
};

export function discoverGenreNames(rawType: string): Record<string, number> {
  return rawType === TYPE_MOVIES ? MOVIE_TMDB_GENRES : TV_TMDB_GENRES;
}

export function discoverGenreId(rawType: string, genre: string): number | null {
  const low = genre.trim().toLowerCase();
  let label = genre;
  if (low === "sci-fi" || low === "sci fi" || low === "scifi" || low === "science fiction") {
    label = rawType === TYPE_MOVIES ? "Science Fiction" : "Sci-Fi & Fantasy";
  } else if (low === "action" || low === "adventure") {
    label = rawType === TYPE_SERIES ? "Action & Adventure" : genre;
  } else if (low === "fantasy") {
    label = rawType === TYPE_SERIES ? "Sci-Fi & Fantasy" : genre;
  }
  const map = discoverGenreNames(rawType);
  for (const [k, v] of Object.entries(map)) {
    if (k.toLowerCase() === label.trim().toLowerCase()) return v;
  }
  return null;
}

function makeTmdbEntry(type: string): DiscoverCatalogEntry {
  return {
    key: `tmdb:${type}`,
    addonKey: "tmdb",
    addon: null,
    catalog: { id: "discover", mediaType: type, name: "TMDB", extra: [] },
    rawType: type,
    presetGenre: null,
    supportsSkip: true,
    genreExtra: null,
    genreRequired: false,
    languageExtra: null,
    languageRequired: false,
    otherRequiredExtras: [],
    isTmdb: true,
  };
}

// ---------- Year ----------
export function discoverYearOptions(currentYear: number): string[] {
  const decadeStart = currentYear - (currentYear % 10);
  const out: string[] = [];
  for (let y = currentYear; y >= decadeStart; y--) out.push(String(y));
  for (let d = decadeStart - 10; d >= DISCOVER_OLDEST_DECADE; d -= 10) {
    out.push(`${d}s`);
  }
  out.push(DISCOVER_BEFORE_KEY);
  return out;
}

export function sanitizeDiscoverYear(key: string | null | undefined, currentYear: number): string | null {
  const clean = key?.trim();
  if (!clean) return null;
  return discoverYearOptions(currentYear).includes(clean) ? clean : null;
}

export function discoverYearRange(key: string): [number | null, number] | null {
  if (key === DISCOVER_BEFORE_KEY) return [null, DISCOVER_OLDEST_DECADE - 1];
  const dm = DECADE_RE.exec(key);
  if (dm) {
    const start = Number.parseInt(dm[1], 10);
    return [start, start + 9];
  }
  if (/^\d{4}$/.test(key)) {
    const y = Number.parseInt(key, 10);
    return [y, y];
  }
  return null;
}

export function discoverYearLabel(key: string, beforeLabel: string): string {
  if (key === DISCOVER_BEFORE_KEY) return beforeLabel;
  const dm = DECADE_RE.exec(key);
  if (dm) {
    const start = Number.parseInt(dm[1], 10);
    return `${start}–${start + 9}`;
  }
  return key;
}

export function discoverItemYear(item: DiscoverMediaLike): number | null {
  const m = YEAR_RE.exec(item.year ?? item.releaseDate ?? "");
  return m ? Number.parseInt(m[0], 10) : null;
}

export function discoverYearMatches(item: DiscoverMediaLike, key: string | null): boolean {
  if (!key) return true;
  const rng = discoverYearRange(key);
  if (!rng) return true;
  const y = discoverItemYear(item);
  if (y === null) return false;
  return (rng[0] === null || y >= rng[0]) && y <= rng[1];
}

// ---------- Catalog planning ----------
function addonKey(addon: DiscoverAddonLike): string {
  return addon.manifestUrl?.trim() || addon.id;
}

function findGenreExtra(catalog: DiscoverCatalogLike): DiscoverCatalogExtraLike | null {
  return (
    (catalog.extra ?? []).find(
      (e) => e.name.toLowerCase() === "genre" && (e.options?.length ?? 0) > 0
    ) ?? null
  );
}

function findLanguageExtra(catalog: DiscoverCatalogLike): DiscoverCatalogExtraLike | null {
  return (
    (catalog.extra ?? []).find((e) => {
      const n = e.name.toLowerCase();
      return (n === "language" || n === "lang") && (e.options?.length ?? 0) > 0;
    }) ?? null
  );
}

export function isCatalogUsable(catalog: DiscoverCatalogLike): boolean {
  const req = (catalog.extra ?? []).filter((e) => e.isRequired);
  if (req.some((e) => e.name.toLowerCase() === "search")) return false;
  return req.every(
    (e) => Array.isArray(e.options) && e.options.some((o) => typeof o === "string" && o.trim().length > 0)
  );
}

function toCatalogEntry(
  typeKey: string,
  addon: DiscoverAddonLike,
  catalog: DiscoverCatalogLike,
  presetGenre: string | null
): DiscoverCatalogEntry {
  const extras = catalog.extra ?? [];
  const reqNames = new Set(extras.filter((e) => e.isRequired).map((e) => e.name.toLowerCase()));
  const genreExtra = findGenreExtra(catalog);
  const languageExtra = findLanguageExtra(catalog);
  const otherRequiredExtras = extras.filter((e) => {
    const n = e.name.toLowerCase();
    return (
      e.isRequired &&
      n !== "genre" &&
      n !== "language" &&
      n !== "lang" &&
      n !== "search" &&
      (e.options?.length ?? 0) > 0
    );
  });
  const aKey = addonKey(addon);
  const keySuffix = presetGenre && typeKey === TYPE_ANIME ? "_anime" : "";
  return {
    key: `${aKey}_${catalog.mediaType}_${catalog.id}${keySuffix}`,
    addonKey: aKey,
    addon,
    catalog,
    rawType: catalog.mediaType,
    presetGenre,
    supportsSkip: extras.some((e) => e.name.toLowerCase() === "skip"),
    genreExtra,
    genreRequired: Boolean(genreExtra && reqNames.has("genre")),
    languageExtra,
    languageRequired: Boolean(languageExtra && reqNames.has(languageExtra.name.toLowerCase())),
    otherRequiredExtras,
    isTmdb: false,
  };
}

export function buildCatalogsByType(
  enabledAddons: DiscoverAddonLike[],
  tmdbAvailable = false
): Record<string, DiscoverCatalogEntry[]> {
  const ordered = enabledAddons
    .filter((a) => a.enabled && !a.unresolved)
    .slice()
    .sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0));

  const movieList: DiscoverCatalogEntry[] = [];
  const seriesList: DiscoverCatalogEntry[] = [];
  const allUsable: Array<{ addon: DiscoverAddonLike; catalog: DiscoverCatalogLike }> = [];

  for (const addon of ordered) {
    for (const catalog of addon.catalogs ?? []) {
      if (!isCatalogUsable(catalog)) continue;
      allUsable.push({ addon, catalog });
      const normType = catalog.mediaType.trim().toLowerCase();
      if (normType === TYPE_MOVIES) movieList.push(toCatalogEntry(TYPE_MOVIES, addon, catalog, null));
      else if (normType === TYPE_SERIES) seriesList.push(toCatalogEntry(TYPE_SERIES, addon, catalog, null));
    }
  }

  const animeList: DiscoverCatalogEntry[] = [];
  const animeSeen = new Set<string>();
  const addAnime = (addon: DiscoverAddonLike, catalog: DiscoverCatalogLike, presetGenre: string | null) => {
    const k = `${addonKey(addon)}_${catalog.mediaType.toLowerCase()}_${catalog.id}`;
    if (!animeSeen.has(k)) {
      animeSeen.add(k);
      animeList.push(toCatalogEntry(TYPE_ANIME, addon, catalog, presetGenre));
    }
  };

  for (const { addon, catalog } of allUsable) {
    if (catalog.mediaType.trim().toLowerCase() === TYPE_ANIME) addAnime(addon, catalog, null);
  }
  for (const { addon, catalog } of allUsable) {
    if (ANIME_WORD_RE.test(catalog.id) || (catalog.name && ANIME_WORD_RE.test(catalog.name))) {
      addAnime(addon, catalog, null);
    }
  }
  for (const { addon, catalog } of allUsable) {
    const t = catalog.mediaType.trim().toLowerCase();
    if (t === TYPE_MOVIES || t === TYPE_SERIES) {
      const opt = findGenreExtra(catalog)?.options?.find((o) => o.trim().toLowerCase() === "anime");
      if (opt) addAnime(addon, catalog, opt);
    }
  }

  const result: Record<string, DiscoverCatalogEntry[]> = {};
  const hasAnyAddonCatalog = movieList.length > 0 || seriesList.length > 0 || animeList.length > 0;
  // Exact Android rule: never populate TMDB Discover when NO enabled addon has a usable catalog.
  if (!hasAnyAddonCatalog) return result;
  if (tmdbAvailable) {
    movieList.push(makeTmdbEntry(TYPE_MOVIES));
    seriesList.push(makeTmdbEntry(TYPE_SERIES));
    animeList.push(makeTmdbEntry(TYPE_MOVIES));
    animeList.push(makeTmdbEntry(TYPE_SERIES));
  }
  if (movieList.length > 0) result[TYPE_MOVIES] = movieList;
  if (seriesList.length > 0) result[TYPE_SERIES] = seriesList;
  if (animeList.length > 0) result[TYPE_ANIME] = animeList;
  return result;
}

export function availableAddonsForType(
  catalogsByType: Record<string, DiscoverCatalogEntry[]>,
  typeKey: string
): DiscoverAddonOption[] {
  const entries = catalogsByType[typeKey] ?? [];
  const unique = new Map<string, DiscoverAddonLike>();
  for (const e of entries) {
    if (e.addon && !unique.has(e.addonKey)) unique.set(e.addonKey, e.addon);
  }
  const ordered = Array.from(unique.entries());
  const counts = new Map<string, number>();
  for (const [, a] of ordered) {
    const k = (a.name.trim() || a.id || "Addon").toLowerCase();
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  const seen = new Map<string, number>();
  return ordered.map(([key, addon]) => {
    const base = addon.name.trim() || addon.id || "Addon";
    const norm = base.toLowerCase();
    if ((counts.get(norm) ?? 0) > 1) {
      const idx = (seen.get(norm) ?? 0) + 1;
      seen.set(norm, idx);
      return { addonKey: key, displayName: `${base} (${idx})` };
    }
    return { addonKey: key, displayName: base };
  });
}

export function catalogsForAddonScope(
  catalogsByType: Record<string, DiscoverCatalogEntry[]>,
  typeKey: string,
  selectedAddonKey: string | null
): DiscoverCatalogEntry[] {
  const list = catalogsByType[typeKey] ?? [];
  return selectedAddonKey ? list.filter((e) => e.addonKey === selectedAddonKey) : list;
}

export function catalogGenreSpelling(entry: DiscoverCatalogEntry, genre: string | null): string | null {
  if (!genre || !genre.trim()) return null;
  const target = genre.trim().toLowerCase();
  return entry.genreExtra?.options?.find((o) => o.trim().toLowerCase() === target) ?? null;
}

export function catalogLanguageSpelling(entry: DiscoverCatalogEntry, lang: string | null): string | null {
  if (!lang || !lang.trim()) return null;
  const target = discoverLanguageKey(lang).toLowerCase();
  return (
    entry.languageExtra?.options?.find((o) => discoverLanguageKey(o).toLowerCase() === target) ??
    null
  );
}

export function activeCatalogsForSelection(
  catalogsByType: Record<string, DiscoverCatalogEntry[]>,
  selection: DiscoverSelection
): DiscoverCatalogEntry[] {
  let scoped = catalogsForAddonScope(catalogsByType, selection.typeKey, selection.selectedAddonKey);
  const lang = selection.selectedLanguage?.trim() || null;
  scoped = scoped.filter((e) =>
    e.isTmdb
      ? Boolean(lang && discoverLanguageCode(lang))
      : !lang || catalogLanguageSpelling(e, lang) !== null
  );
  const genre = selection.selectedGenre?.trim() || null;
  if (!genre) return scoped;
  return scoped.filter((e) => {
    if (e.isTmdb) return discoverGenreId(e.rawType, genre) !== null;
    if (selection.typeKey === TYPE_ANIME && e.presetGenre !== null) return false;
    return catalogGenreSpelling(e, genre) !== null;
  });
}

export function needsLanguageToLoad(
  catalogsByType: Record<string, DiscoverCatalogEntry[]>,
  selection: DiscoverSelection | null
): boolean {
  if (!selection || selection.selectedLanguage?.trim() || selection.selectedAddonKey) return false;
  const entries = catalogsByType[selection.typeKey] ?? [];
  return entries.length > 0 && entries.every((e) => e.isTmdb);
}

export function activeCatalogsSignature(entries: DiscoverCatalogEntry[]): string {
  return entries
    .map((e) => {
      const g = (e.genreExtra?.options ?? []).join(",");
      const l = (e.languageExtra?.options ?? []).join(",");
      const o = e.otherRequiredExtras
        .map((ex) => `${ex.name}=${(ex.options ?? []).find((x) => x.trim()) ?? ""}`)
        .join(";");
      return `${e.addonKey}:${e.rawType}:${e.catalog.id}:${e.presetGenre ?? ""}:${e.supportsSkip}:${g}:${l}:${o}`;
    })
    .join("|");
}

export function availableGenresForChoice(
  catalogsByType: Record<string, DiscoverCatalogEntry[]>,
  typeKey: string,
  selectedAddonKey: string | null,
  selectedLanguage: string | null = null
): string[] {
  let scoped = catalogsForAddonScope(catalogsByType, typeKey, selectedAddonKey);
  const lang = selectedLanguage?.trim() || null;
  scoped = scoped.filter((e) =>
    e.isTmdb
      ? Boolean(lang && discoverLanguageCode(lang))
      : !lang || catalogLanguageSpelling(e, lang) !== null
  );
  const merged = new Map<string, string>();
  for (const e of scoped) {
    if (typeKey === TYPE_ANIME && e.presetGenre !== null) continue;
    const opts = e.isTmdb ? Object.keys(discoverGenreNames(e.rawType)) : e.genreExtra?.options ?? [];
    for (const raw of opts) {
      const trimmed = raw.trim();
      if (!trimmed) continue;
      const norm = trimmed.toLowerCase();
      if (typeKey === TYPE_ANIME && norm === "anime") continue;
      if (
        e.isTmdb &&
        Array.from(merged.values()).some(
          (v) => discoverGenreId(e.rawType, v) === discoverGenreId(e.rawType, trimmed)
        )
      ) {
        continue;
      }
      if (!merged.has(norm)) merged.set(norm, trimmed);
    }
  }
  return Array.from(merged.values()).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
}

export function resolveGenreParamForCatalog(
  entry: DiscoverCatalogEntry,
  selection: DiscoverSelection
): string | null {
  if (selection.selectedGenre?.trim()) return catalogGenreSpelling(entry, selection.selectedGenre);
  if (entry.presetGenre) return entry.presetGenre;
  if (entry.genreRequired) return entry.genreExtra?.options?.find((o) => o.trim()) ?? null;
  return null;
}

export function buildExtraParamsForCatalog(
  entry: DiscoverCatalogEntry,
  selection: DiscoverSelection
): Record<string, string> {
  const out: Record<string, string> = {};
  if (entry.languageExtra) {
    const chosen = selection.selectedLanguage?.trim() || null;
    const matched = catalogLanguageSpelling(entry, chosen);
    const resolved =
      matched ?? (entry.languageRequired ? entry.languageExtra.options?.find((o) => o.trim()) ?? null : null);
    if (resolved) out[entry.languageExtra.name] = resolved;
  }
  for (const ex of entry.otherRequiredExtras) {
    const first = ex.options?.find((o) => o.trim());
    if (first) out[ex.name] = first;
  }
  return out;
}

export function sanitizeDiscoverSelection(
  catalogsByType: Record<string, DiscoverCatalogEntry[]>,
  typeKey: string,
  desiredAddonKey: string | null | undefined,
  desiredGenre: string | null | undefined,
  desiredLanguage: string | null | undefined,
  desiredYear: string | null | undefined,
  currentYear = new Date().getFullYear(),
  appLanguage = "en"
): DiscoverSelection {
  const validAddons = availableAddonsForType(catalogsByType, typeKey);
  const resolvedAddon =
    desiredAddonKey && validAddons.some((a) => a.addonKey === desiredAddonKey)
      ? desiredAddonKey
      : null;

  const validLangs = availableLanguageOptions(
    catalogsForAddonScope(catalogsByType, typeKey, resolvedAddon),
    appLanguage
  );
  const resolvedLang = desiredLanguage?.trim()
    ? validLangs.find((l) => l.toLowerCase() === discoverLanguageKey(desiredLanguage).toLowerCase()) ??
      null
    : null;

  const validGenres = availableGenresForChoice(catalogsByType, typeKey, resolvedAddon, resolvedLang);
  const resolvedGenre = desiredGenre?.trim()
    ? validGenres.find((g) => g.toLowerCase() === desiredGenre.trim().toLowerCase()) ?? null
    : null;

  return {
    typeKey,
    selectedAddonKey: resolvedAddon,
    selectedGenre: resolvedGenre,
    selectedLanguage: resolvedLang,
    selectedYear: sanitizeDiscoverYear(desiredYear, currentYear),
  };
}

export function resolveInitialDiscoverSelection(
  catalogsByType: Record<string, DiscoverCatalogEntry[]>,
  saved: SavedDiscoverChoice | null,
  currentYear = new Date().getFullYear(),
  appLanguage = "en"
): DiscoverSelection | null {
  const keys = Object.keys(catalogsByType);
  if (keys.length === 0) return null;
  const typeKey = saved && saved.typeKey in catalogsByType ? saved.typeKey : keys[0];
  return sanitizeDiscoverSelection(
    catalogsByType,
    typeKey,
    saved?.addonKey ?? null,
    saved?.genre ?? null,
    saved?.language ?? null,
    saved?.year ?? null,
    currentYear,
    appLanguage
  );
}

// ---------- Cross-catalog Identity Dedupe ----------
export function discoverItemDedupKey(item: DiscoverMediaLike): string {
  const effType = (item.rawType?.trim() || item.mediaType).toLowerCase();
  return `${effType}_${item.id}`;
}

export function discoverIdentityAdd(item: DiscoverMediaLike, seen: Set<string>): boolean {
  const effType = (item.rawType?.trim() || item.mediaType).toLowerCase();
  const keys: string[] = [discoverItemDedupKey(item)];
  const tmdb =
    item.tmdbId ??
    (item.id.startsWith("tmdb:")
      ? Number.parseInt(item.id.split(":").pop() ?? "", 10) || null
      : null);
  if (tmdb) keys.push(`${effType}:tmdb:${tmdb}`);
  const imdb = item.imdbId ?? (item.id.startsWith("tt") ? item.id : null);
  if (imdb) keys.push(`imdb:${imdb}`);
  const yr = YEAR_RE.exec(item.year ?? item.releaseDate ?? "")?.[0] ?? null;
  if (yr) {
    const normTitle = item.title
      .toLowerCase()
      .normalize("NFKD")
      .replace(PUNCT_RE, "");
    if (normTitle) keys.push(`${effType}:title:${normTitle}:${yr}`);
  }
  const fresh = keys.every((k) => !seen.has(k));
  for (const k of keys) seen.add(k);
  return fresh;
}

// ---------- Turn-order interleaving & empty-page limit helper ----------
export interface DiscoverSlotState<T extends DiscoverMediaLike> {
  entry: DiscoverCatalogEntry;
  rawSkip: number;
  fetchedOnce: boolean;
  ended: boolean;
  failed: boolean;
  consecutiveEmptyPages: number;
  buffer: T[];
}

export function createDiscoverSlots<T extends DiscoverMediaLike>(
  entries: DiscoverCatalogEntry[]
): DiscoverSlotState<T>[] {
  return entries.map((entry) => ({
    entry,
    rawSkip: 0,
    fetchedOnce: false,
    ended: false,
    failed: false,
    consecutiveEmptyPages: 0,
    buffer: [],
  }));
}

export function emptyPageLimitForSlot(
  entry: DiscoverCatalogEntry,
  selectedYear: string | null
): number {
  return selectedYear && !entry.isTmdb
    ? MAX_CONSECUTIVE_EMPTY_YEAR_PAGES
    : MAX_CONSECUTIVE_EMPTY_FILTERED_PAGES;
}

export function drainSlotsTurnOrder<T extends DiscoverMediaLike>(
  slots: DiscoverSlotState<T>[],
  startIndex: number,
  maxItems: number,
  existingCount: number,
  turnChunkSize = TURN_CHUNK_SIZE
): { items: T[]; nextStartIndex: number } {
  const remainingCap = Math.max(0, MAX_ITEMS_PER_CHOICE - existingCount);
  const limit = Math.min(maxItems, remainingCap);
  if (limit <= 0 || slots.length === 0) return { items: [], nextStartIndex: startIndex };

  const out: T[] = [];
  let nextIdx = startIndex % slots.length;
  while (out.length < limit) {
    let progressed = false;
    const roundStart = nextIdx;
    for (let step = 0; step < slots.length && out.length < limit; step++) {
      const idx = (roundStart + step) % slots.length;
      const slot = slots[idx];
      if (slot.buffer.length > 0) {
        const take = Math.min(turnChunkSize, limit - out.length, slot.buffer.length);
        out.push(...slot.buffer.splice(0, take));
        progressed = true;
        nextIdx = (idx + 1) % slots.length;
      }
    }
    if (!progressed) break;
  }
  return { items: out, nextStartIndex: nextIdx };
}

// ---------- Device-only per-profile choice store (never synced) ----------
const DISCOVER_STORE_PREFIX = "quern_discover_choice_";

export function loadDiscoverChoice(
  profileId: string,
  storage?: Pick<Storage, "getItem">
): SavedDiscoverChoice | null {
  try {
    const store = storage ?? (typeof localStorage !== "undefined" ? localStorage : undefined);
    const raw = store?.getItem(`${DISCOVER_STORE_PREFIX}${profileId.trim() || "default"}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SavedDiscoverChoice;
    return parsed && typeof parsed.typeKey === "string" ? parsed : null;
  } catch {
    return null;
  }
}

export function saveDiscoverChoice(
  profileId: string,
  choice: SavedDiscoverChoice,
  storage?: Pick<Storage, "setItem">
): void {
  try {
    const store = storage ?? (typeof localStorage !== "undefined" ? localStorage : undefined);
    store?.setItem(
      `${DISCOVER_STORE_PREFIX}${profileId.trim() || "default"}`,
      JSON.stringify(choice)
    );
  } catch {
    // ignore storage quota errors
  }
}
