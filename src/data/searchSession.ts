// Pure, unit-testable instant search session coordinator & Arabic normalization helpers.
// Mirrors Android: ui/SearchSessionCoordinator.kt & data/DiscoveryAndLanguageHelper.kt.

export const INSTANT_DEBOUNCE_MS = 250;
export const SEARCH_SOURCE_TIMEOUT_MS = 10_000;
export const MAX_CACHED_QUERIES = 20;
export const MAX_RESULTS_PER_ADDON = 6;

const ARABIC_RANGE_RE = /[\u0600-\u06FF]/;
const ARABIC_DIACRITICS_RE = /[\u064B-\u065F\u0670\u0640]/g;
const WORD_SPLIT_RE = /[\s:;\-–—/|.,!?()\[\]]+/;

export interface SearchableMediaLike {
  id: string;
  mediaType: string;
  title: string;
  origin?: string;
}

export type SearchSourceOutcome<T extends SearchableMediaLike> =
  | { kind: "success"; items: T[]; hadFailure?: boolean }
  | { kind: "failure" }
  | { kind: "skipped" };

export function containsArabic(text: string | null | undefined): boolean {
  return Boolean(text && text.trim().length > 0 && ARABIC_RANGE_RE.test(text));
}

export function normalizeArabic(text: string): string {
  const stripped = text.replace(ARABIC_DIACRITICS_RE, "");
  let out = "";
  for (const ch of stripped) {
    switch (ch) {
      case "أ":
      case "إ":
      case "آ":
      case "ٱ":
        out += "ا";
        break;
      case "ة":
        out += "ه";
        break;
      case "ى":
        out += "ي";
        break;
      case "ؤ":
        out += "و";
        break;
      case "ئ":
        out += "ي";
        break;
      default:
        out += ch.toLowerCase();
        break;
    }
  }
  return out.trim();
}

export function normalizedArabicFallbackQuery(query: string): string | null {
  const trimmed = query.trim();
  if (!trimmed || !containsArabic(trimmed)) return null;
  const normalized = normalizeArabic(trimmed);
  if (!normalized || normalized === trimmed) return null;
  return normalized;
}

/**
 * With 1 character, query media servers and TMDB only to spare addons.
 * From 2 characters, query addons too. If no media server or TMDB key exists,
 * query addons from 1 character.
 */
export function shouldQueryAddons(query: String | string, hasServersOrTmdb: boolean): boolean {
  const len = String(query).trim().length;
  return len >= 2 || (len === 1 && !hasServersOrTmdb);
}

export function searchItemKey(item: SearchableMediaLike): string {
  return `${item.origin ?? "addon"}_${item.mediaType}_${item.id}`;
}

export function rankAndMergeSearchItems<T extends SearchableMediaLike>(
  existing: T[],
  incoming: T[],
  query: string,
  appendOnly: boolean
): T[] {
  const combined: T[] = [];
  const seen = new Set<string>();
  for (const item of existing) {
    const k = searchItemKey(item);
    if (!seen.has(k)) {
      seen.add(k);
      combined.push(item);
    }
  }
  for (const item of incoming) {
    const k = searchItemKey(item);
    if (!seen.has(k)) {
      seen.add(k);
      combined.push(item);
    }
  }
  if (appendOnly || !query.trim()) return combined;

  const normQuery = normalizeArabic(query);
  if (!normQuery) return combined;

  const startsWith: T[] = [];
  const wordStartsWith: T[] = [];
  const rest: T[] = [];
  for (const item of combined) {
    const normTitle = normalizeArabic(item.title);
    if (normTitle.startsWith(normQuery)) {
      startsWith.push(item);
    } else if (
      normTitle
        .split(WORD_SPLIT_RE)
        .some((word) => word.length > 0 && word.startsWith(normQuery))
    ) {
      wordStartsWith.push(item);
    } else {
      rest.push(item);
    }
  }
  return [...startsWith, ...wordStartsWith, ...rest];
}

export class SearchQueryCache<T extends SearchableMediaLike> {
  private readonly maxEntries: number;
  private readonly map = new Map<string, T[]>();

  constructor(maxEntries = MAX_CACHED_QUERIES) {
    this.maxEntries = maxEntries;
  }

  get(query: string): T[] | null {
    const key = query.trim().toLowerCase();
    const hit = this.map.get(key);
    if (!hit) return null;
    // Refresh LRU order
    this.map.delete(key);
    this.map.set(key, hit);
    return hit;
  }

  set(query: string, items: T[]): void {
    const key = query.trim().toLowerCase();
    if (!key) return;
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, items);
    while (this.map.size > this.maxEntries) {
      const oldest = this.map.keys().next().value;
      if (oldest === undefined) break;
      this.map.delete(oldest);
    }
  }

  clear(): void {
    this.map.clear();
  }

  get size(): number {
    return this.map.size;
  }
}

export interface SearchSnapshot<T extends SearchableMediaLike> {
  query: string;
  results: T[];
  isSearching: boolean;
  completedQuery: string | null;
  searchError: boolean;
}

/**
 * Ticket-based streaming search coordinator matching Android `SearchSessionCoordinator`.
 * Pure logic with injectable timer/source runners so Node tests can verify debounce,
 * cancellation, streaming, partial-failure caching, and completion gating deterministically.
 */
export class SearchSessionState<T extends SearchableMediaLike> {
  private generation = 0;
  private contextKey = "";
  private readonly cache = new SearchQueryCache<T>();
  public query = "";
  public results: T[] = [];
  public isSearching = false;
  public completedQuery: string | null = null;
  public searchError = false;
  public gridHasFocus = false;

  constructor(initialContextKey = "main") {
    this.contextKey = initialContextKey;
  }

  snapshot(): SearchSnapshot<T> {
    return {
      query: this.query,
      results: this.results,
      isSearching: this.isSearching,
      completedQuery: this.completedQuery,
      searchError: this.searchError,
    };
  }

  clearCache(): void {
    this.cache.clear();
  }

  hasCached(query: string): boolean {
    return this.cache.get(query) !== null;
  }

  onContextChanged(nextContextKey: string): boolean {
    if (nextContextKey === this.contextKey) return false;
    this.contextKey = nextContextKey;
    this.resetAll();
    return true;
  }

  resetAll(): void {
    this.cache.clear();
    this.generation += 1;
    this.query = "";
    this.results = [];
    this.isSearching = false;
    this.completedQuery = null;
    this.searchError = false;
  }

  updateQuery(query: string): void {
    this.query = query;
    if (!query.trim()) {
      this.generation += 1;
      this.results = [];
      this.isSearching = false;
      this.completedQuery = null;
      this.searchError = false;
    } else {
      this.searchError = false;
    }
  }

  beginQuery(
    query: string,
    forceRefresh = false
  ): { cached: boolean; ticket: number; contextKey: string; trimmed: string } {
    const trimmed = query.trim();
    if (!trimmed) {
      this.updateQuery("");
      return { cached: true, ticket: this.generation, contextKey: this.contextKey, trimmed: "" };
    }
    this.query = query;
    const ticket = ++this.generation;
    if (!forceRefresh) {
      const hit = this.cache.get(trimmed);
      if (hit !== null) {
        this.results = this.gridHasFocus
          ? hit
          : rankAndMergeSearchItems([], hit, trimmed, false);
        this.completedQuery = trimmed;
        this.searchError = false;
        this.isSearching = false;
        return { cached: true, ticket, contextKey: this.contextKey, trimmed };
      }
    }
    // Keep previous results on screen until the first titles for the new query arrive!
    this.searchError = false;
    this.isSearching = true;
    return { cached: false, ticket, contextKey: this.contextKey, trimmed };
  }

  isTicketValid(ticket: number, contextKey: string): boolean {
    return this.generation === ticket && this.contextKey === contextKey;
  }

  finishQuery(params: {
    ticket: number;
    contextKey: string;
    trimmed: string;
    items: T[];
    anySourceSucceeded: boolean;
    anySourceFailed: boolean;
  }): boolean {
    if (!this.isTicketValid(params.ticket, params.contextKey)) return false;
    this.completedQuery = params.trimmed;
    this.isSearching = false;
    if (params.anySourceSucceeded || params.items.length > 0) {
      this.results = params.items;
      this.searchError = false;
      // Only cache when EVERY running source succeeded (never remember incomplete results).
      if (!params.anySourceFailed) {
        this.cache.set(params.trimmed, params.items);
      }
    } else {
      this.results = [];
      this.searchError = true;
    }
    return true;
  }
}

export function shouldShowSearchNoResults(state: SearchSnapshot<SearchableMediaLike>): boolean {
  const trimmed = state.query.trim();
  return (
    trimmed.length > 0 &&
    !state.isSearching &&
    !state.searchError &&
    state.results.length === 0 &&
    state.completedQuery === trimmed
  );
}
