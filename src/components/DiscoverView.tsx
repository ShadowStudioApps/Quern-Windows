import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Compass, RefreshCw } from "lucide-react";
import {
  activeCatalogsForSelection,
  activeCatalogsSignature,
  availableAddonsForType,
  availableGenresForChoice,
  availableLanguageOptions,
  buildCatalogsByType,
  buildExtraParamsForCatalog,
  createDiscoverSlots,
  discoverGenreId,
  discoverIdentityAdd,
  discoverItemDedupKey,
  discoverLanguageCode,
  discoverLanguageLabel,
  DiscoverSelection,
  DiscoverSlotState,
  discoverYearLabel,
  discoverYearMatches,
  discoverYearOptions,
  discoverYearRange,
  drainSlotsTurnOrder,
  emptyPageLimitForSlot,
  loadDiscoverChoice,
  MAX_CONCURRENT_REQUESTS,
  MAX_ITEMS_PER_CHOICE,
  needsLanguageToLoad,
  PAGE_DISPLAY_TARGET,
  resolveGenreParamForCatalog,
  resolveInitialDiscoverSelection,
  sanitizeDiscoverSelection,
  saveDiscoverChoice,
  TMDB_DISCOVER_DEBOUNCE_MS,
  TYPE_ANIME,
  TYPE_MOVIES,
  TYPE_SERIES,
} from "../data/discoverPolicy";
import {
  discoverFetchAddonPage,
  discoverFetchTmdbPage,
  tmdbGetStatus,
} from "../data/storage";
import { QuernStrings } from "../i18n/strings";
import { InstalledAddon, MediaItem } from "../model/state";
import { PosterCard } from "./HomeView";

export function DiscoverView({
  profileId,
  appLanguage,
  addons,
  watchedMovieIds,
  showRating,
  showLabels,
  strings,
  onSelectMedia,
  onOpenAddons,
}: {
  profileId: string;
  appLanguage: string;
  addons: InstalledAddon[];
  watchedMovieIds: Set<string>;
  showRating: boolean;
  showLabels: boolean;
  strings: QuernStrings;
  onSelectMedia: (item: MediaItem) => void;
  onOpenAddons: () => void;
}) {
  const currentYear = new Date().getFullYear();
  const isArabic = appLanguage === "ar";
  const [tmdbAvailable, setTmdbAvailable] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void tmdbGetStatus()
      .then((st) => {
        if (!cancelled) {
          setTmdbAvailable(st.hasUserKey || st.hasSyncedKey || st.hasBuiltInKey);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const catalogsByType = useMemo(
    () =>
      buildCatalogsByType(
        addons.map((a, idx) => ({
          id: a.id,
          name: a.name,
          manifestUrl: a.manifestUrl,
          enabled: a.enabled,
          unresolved: a.unresolved,
          priority: idx,
          catalogs: a.catalogs.map((c) => ({
            id: c.id,
            mediaType: c.type,
            name: c.name,
            extra: c.extra.map((e) => ({
              name: e.name,
              isRequired: e.isRequired,
              options: e.options ?? null,
            })),
          })),
        })),
        tmdbAvailable
      ),
    [addons, tmdbAvailable]
  );
  const typeKeys = useMemo(
    () => [TYPE_MOVIES, TYPE_SERIES, TYPE_ANIME].filter((k) => k in catalogsByType),
    [catalogsByType]
  );

  const [selection, setSelection] = useState<DiscoverSelection | null>(null);

  // Restore saved per-profile choice whenever profile or available catalogs change
  useEffect(() => {
    const saved = loadDiscoverChoice(profileId);
    setSelection((prev) => {
      const next = resolveInitialDiscoverSelection(
        catalogsByType,
        prev
          ? {
              typeKey: prev.typeKey,
              addonKey: prev.selectedAddonKey,
              genre: prev.selectedGenre,
              language: prev.selectedLanguage,
              year: prev.selectedYear,
            }
          : saved,
        currentYear,
        appLanguage
      );
      return next;
    });
  }, [profileId, catalogsByType, currentYear, appLanguage]);

  const updateSelection = useCallback(
    (next: DiscoverSelection) => {
      setSelection(next);
      saveDiscoverChoice(profileId, {
        typeKey: next.typeKey,
        addonKey: next.selectedAddonKey,
        genre: next.selectedGenre,
        language: next.selectedLanguage,
        year: next.selectedYear,
      });
    },
    [profileId]
  );

  const addonOptions = useMemo(
    () => (selection ? availableAddonsForType(catalogsByType, selection.typeKey) : []),
    [catalogsByType, selection]
  );
  const languageOptions = useMemo(
    () =>
      selection
        ? availableLanguageOptions(
            (catalogsByType[selection.typeKey] ?? []).filter(
              (e) => !selection.selectedAddonKey || e.addonKey === selection.selectedAddonKey
            ),
            appLanguage
          )
        : [],
    [catalogsByType, selection, appLanguage]
  );
  const genreOptions = useMemo(
    () =>
      selection
        ? availableGenresForChoice(
            catalogsByType,
            selection.typeKey,
            selection.selectedAddonKey,
            selection.selectedLanguage
          )
        : [],
    [catalogsByType, selection]
  );
  const yearOptions = useMemo(() => discoverYearOptions(currentYear), [currentYear]);

  const activeEntries = useMemo(
    () => (selection ? activeCatalogsForSelection(catalogsByType, selection) : []),
    [catalogsByType, selection]
  );
  const activeSig = useMemo(() => activeCatalogsSignature(activeEntries), [activeEntries]);
  const waitForLanguage = needsLanguageToLoad(catalogsByType, selection);

  const [items, setItems] = useState<MediaItem[]>([]);
  const [loadingFirst, setLoadingFirst] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasFailedSlots, setHasFailedSlots] = useState(false);
  const [canLoadMore, setCanLoadMore] = useState(false);

  const reqSeqRef = useRef(0);
  const slotsRef = useRef<DiscoverSlotState<MediaItem>[]>([]);
  const seenKeysRef = useRef<Set<string>>(new Set());
  const nextTurnIdxRef = useRef(0);
  const debounceTimerRef = useRef<number | null>(null);

  const runWave = useCallback(
    async (
      seq: number,
      sel: DiscoverSelection,
      isFirstWave: boolean,
      retryFailedOnly: boolean
    ) => {
      const slots = slotsRef.current;
      if (slots.length === 0) return;

      const fetchSlot = async (slot: DiscoverSlotState<MediaItem>): Promise<void> => {
        while (reqSeqRef.current === seq) {
          const skipArg = slot.entry.isTmdb
            ? slot.rawSkip + 1
            : slot.rawSkip > 0
            ? slot.rawSkip
            : undefined;
          try {
            let pageRes: { items: MediaItem[]; rawCount: number; lastPage: boolean };
            if (slot.entry.isTmdb) {
              const langCode = sel.selectedLanguage ? discoverLanguageCode(sel.selectedLanguage) : null;
              if (!langCode) {
                slot.failed = true;
                return;
              }
              const genreIds: number[] = [];
              if (sel.typeKey === TYPE_ANIME) genreIds.push(16);
              if (sel.selectedGenre) {
                const gid = discoverGenreId(slot.entry.rawType, sel.selectedGenre);
                if (gid == null) {
                  slot.ended = true;
                  return;
                }
                if (!genreIds.includes(gid)) genreIds.push(gid);
              }
              const yr = sel.selectedYear ? discoverYearRange(sel.selectedYear) : null;
              pageRes = await discoverFetchTmdbPage({
                rawType: slot.entry.rawType,
                originalLanguage: langCode,
                genreIds,
                yearFrom: yr ? yr[0] : null,
                yearTo: yr ? yr[1] : null,
                page: skipArg ?? 1,
              });
            } else {
              const addonId = slot.entry.addon?.id;
              if (!addonId) {
                slot.ended = true;
                return;
              }
              const genreParam = resolveGenreParamForCatalog(slot.entry, sel);
              const extraParams = buildExtraParamsForCatalog(slot.entry, sel);
              pageRes = await discoverFetchAddonPage({
                addonId,
                rawType: slot.entry.rawType,
                catalogId: slot.entry.catalog.id,
                genre: genreParam,
                extraParams,
                skip: skipArg ?? null,
              });
            }
            if (reqSeqRef.current !== seq) return;
            slot.fetchedOnce = true;
            slot.failed = false;
            slot.rawSkip += slot.entry.isTmdb ? 1 : pageRes.rawCount;
            if (pageRes.rawCount === 0) {
              slot.ended = true;
              return;
            }
            if (!slot.entry.supportsSkip || pageRes.lastPage) slot.ended = true;

            const fresh = pageRes.items
              .filter((it) =>
                sel.selectedLanguage
                  ? discoverIdentityAdd(it, seenKeysRef.current)
                  : (() => {
                      const k = discoverItemDedupKey(it);
                      if (seenKeysRef.current.has(k)) return false;
                      seenKeysRef.current.add(k);
                      return true;
                    })()
              )
              .filter((it) => discoverYearMatches(it, sel.selectedYear));

            if (fresh.length > 0) {
              slot.consecutiveEmptyPages = 0;
              slot.buffer.push(...fresh);
              return;
            }
            if (!slot.ended) {
              slot.consecutiveEmptyPages += 1;
              if (slot.consecutiveEmptyPages >= emptyPageLimitForSlot(slot.entry, sel.selectedYear)) {
                slot.ended = true;
                return;
              }
              continue;
            }
            return;
          } catch {
            if (reqSeqRef.current !== seq) return;
            slot.failed = true;
            return;
          }
        }
      };

      const targetSlots = retryFailedOnly
        ? slots.filter((s) => {
            if (s.failed) {
              s.failed = false;
              return true;
            }
            return false;
          })
        : slots.filter((s) => !s.ended && !s.failed && (!s.fetchedOnce || s.entry.supportsSkip));

      // Drain buffered items first on scroll waves
      let appendedCount = 0;
      if (!isFirstWave && !retryFailedOnly) {
        setItems((prev) => {
          const drained = drainSlotsTurnOrder(
            slots,
            nextTurnIdxRef.current,
            PAGE_DISPLAY_TARGET,
            prev.length
          );
          nextTurnIdxRef.current = drained.nextStartIndex;
          appendedCount = drained.items.length;
          return drained.items.length > 0 ? [...prev, ...drained.items] : prev;
        });
      }

      if (appendedCount < PAGE_DISPLAY_TARGET) {
        // Run at most MAX_CONCURRENT_REQUESTS (4) in parallel
        const wave = targetSlots.slice(0, MAX_CONCURRENT_REQUESTS);
        await Promise.allSettled(wave.map((slot) => fetchSlot(slot)));
        if (reqSeqRef.current !== seq) return;

        setItems((prev) => {
          const drained = drainSlotsTurnOrder(
            slots,
            nextTurnIdxRef.current,
            PAGE_DISPLAY_TARGET - appendedCount,
            prev.length
          );
          nextTurnIdxRef.current = drained.nextStartIndex;
          return drained.items.length > 0 ? [...prev, ...drained.items] : prev;
        });
      }

      if (reqSeqRef.current !== seq) return;
      const failedNow = slots.some((s) => s.failed);
      const hasWork = slots.some(
        (s) => s.buffer.length > 0 || (!s.ended && !s.failed && (!s.fetchedOnce || s.entry.supportsSkip))
      );
      setHasFailedSlots(failedNow);
      setCanLoadMore(hasWork);
      setLoadingFirst(false);
      setLoadingMore(false);
    },
    []
  );

  // Trigger initial wave when selection or active catalog signature changes
  useEffect(() => {
    if (debounceTimerRef.current) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    const seq = ++reqSeqRef.current;
    slotsRef.current = createDiscoverSlots<MediaItem>(activeEntries);
    seenKeysRef.current = new Set();
    nextTurnIdxRef.current = 0;
    setItems([]);
    setHasFailedSlots(false);
    setCanLoadMore(false);

    if (!selection || waitForLanguage || activeEntries.length === 0) {
      setLoadingFirst(false);
      setLoadingMore(false);
      return;
    }

    setLoadingFirst(true);
    setLoadingMore(false);
    const delayMs = selection.selectedLanguage ? TMDB_DISCOVER_DEBOUNCE_MS : 0;
    debounceTimerRef.current = window.setTimeout(() => {
      void runWave(seq, selection, true, false);
    }, delayMs);

    return () => {
      if (debounceTimerRef.current) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
    };
  }, [activeSig, selection?.selectedGenre, selection?.selectedLanguage, selection?.selectedYear, waitForLanguage, runWave]);

  const handleLoadMore = () => {
    if (!selection || loadingFirst || loadingMore || items.length >= MAX_ITEMS_PER_CHOICE) return;
    setLoadingMore(true);
    void runWave(reqSeqRef.current, selection, false, false);
  };

  const handleRetryFailed = () => {
    if (!selection || loadingFirst || loadingMore || !hasFailedSlots) return;
    setLoadingMore(items.length > 0);
    setLoadingFirst(items.length === 0);
    void runWave(reqSeqRef.current, selection, items.length === 0, true);
  };

  const typeLabel = (k: string) =>
    k === TYPE_MOVIES
      ? strings.discoverMovies
      : k === TYPE_SERIES
      ? strings.discoverSeries
      : strings.discoverAnime;

  if (typeKeys.length === 0 || !selection) {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 20, maxWidth: 820 }}>
        <h1 className="q-serif-title" style={{ fontSize: 30 }}>
          {strings.discoverTitle}
        </h1>
        <div
          className="q-glass-card"
          style={{ display: "flex", flexDirection: "column", gap: 12, alignItems: "flex-start" }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <Compass size={22} color="var(--q-accent)" />
            <h2 className="q-serif-title" style={{ fontSize: 20, margin: 0 }}>
              {strings.discoverNoAddonsTitle}
            </h2>
          </div>
          <p style={{ margin: 0, fontSize: 13.5, color: "var(--q-text-muted)", lineHeight: 1.6 }}>
            {strings.discoverNoAddonsBody}
          </p>
          <button className="q-btn primary" onClick={onOpenAddons}>
            {strings.discoverOpenAddonsBtn}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      <h1 className="q-serif-title" style={{ fontSize: 30 }}>
        {strings.discoverTitle}
      </h1>

      {/* Filter Row: Movies/Series/Anime -> Addons -> Genre -> Language -> Year */}
      <div
        className="q-glass-card"
        style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center" }}
      >
        <div className="q-pill-row">
          {typeKeys.map((tk) => (
            <button
              key={tk}
              className={`q-pill ${selection.typeKey === tk ? "active" : ""}`}
              onClick={() =>
                updateSelection(
                  sanitizeDiscoverSelection(
                    catalogsByType,
                    tk,
                    selection.selectedAddonKey,
                    selection.selectedGenre,
                    selection.selectedLanguage,
                    selection.selectedYear,
                    currentYear,
                    appLanguage
                  )
                )
              }
            >
              {typeLabel(tk)}
            </button>
          ))}
        </div>

        <select
          className="q-input"
          style={{ width: "auto", minWidth: 140 }}
          value={selection.selectedAddonKey ?? ""}
          onChange={(e) =>
            updateSelection(
              sanitizeDiscoverSelection(
                catalogsByType,
                selection.typeKey,
                e.target.value || null,
                selection.selectedGenre,
                selection.selectedLanguage,
                selection.selectedYear,
                currentYear,
                appLanguage
              )
            )
          }
        >
          <option value="">{strings.discoverAddonAll}</option>
          {addonOptions.map((a) => (
            <option key={a.addonKey} value={a.addonKey}>
              {a.displayName}
            </option>
          ))}
        </select>

        {genreOptions.length > 0 && (
          <select
            className="q-input"
            style={{ width: "auto", minWidth: 140 }}
            value={selection.selectedGenre ?? ""}
            onChange={(e) =>
              updateSelection({ ...selection, selectedGenre: e.target.value || null })
            }
          >
            <option value="">{strings.discoverGenreAll}</option>
            {genreOptions.map((g) => (
              <option key={g} value={g}>
                {g}
              </option>
            ))}
          </select>
        )}

        {languageOptions.length > 0 && (
          <select
            className="q-input"
            style={{ width: "auto", minWidth: 140 }}
            value={selection.selectedLanguage ?? ""}
            onChange={(e) =>
              updateSelection(
                sanitizeDiscoverSelection(
                  catalogsByType,
                  selection.typeKey,
                  selection.selectedAddonKey,
                  selection.selectedGenre,
                  e.target.value || null,
                  selection.selectedYear,
                  currentYear,
                  appLanguage
                )
              )
            }
          >
            <option value="">{strings.discoverLanguageAll}</option>
            {languageOptions.map((l) => (
              <option key={l} value={l}>
                {discoverLanguageLabel(l, isArabic)}
              </option>
            ))}
          </select>
        )}

        <select
          className="q-input"
          style={{ width: "auto", minWidth: 130 }}
          value={selection.selectedYear ?? ""}
          onChange={(e) =>
            updateSelection({ ...selection, selectedYear: e.target.value || null })
          }
        >
          <option value="">{strings.discoverYearAll}</option>
          {yearOptions.map((yk) => (
            <option key={yk} value={yk}>
              {discoverYearLabel(yk, strings.discoverBefore1980)}
            </option>
          ))}
        </select>
      </div>

      {waitForLanguage ? (
        <div className="q-glass-card" style={{ maxWidth: 540 }}>
          <h3 className="q-serif-title" style={{ margin: "0 0 6px", fontSize: 19 }}>
            {strings.discoverChooseLanguageTitle}
          </h3>
          <p style={{ margin: 0, fontSize: 13.5, color: "var(--q-text-muted)" }}>
            {strings.discoverChooseLanguageBody}
          </p>
        </div>
      ) : loadingFirst ? (
        <div style={{ fontSize: 13.5, color: "#cbd5e1" }}>{strings.loadingCatalogs}</div>
      ) : items.length > 0 ? (
        <>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 18 }}>
            {items.map((item) => (
              <PosterCard
                key={discoverItemDedupKey(item)}
                item={item}
                showRating={showRating}
                showLabels={showLabels}
                watched={item.mediaType === "movie" && watchedMovieIds.has(item.id)}
                onClick={() => onSelectMedia(item)}
              />
            ))}
          </div>
          <div style={{ display: "flex", gap: 10, paddingTop: 6, flexWrap: "wrap" }}>
            {canLoadMore && items.length < MAX_ITEMS_PER_CHOICE && (
              <button className="q-btn primary" disabled={loadingMore} onClick={handleLoadMore}>
                {loadingMore ? strings.loadingCatalogs : strings.discoverLoadMoreBtn}
              </button>
            )}
            {hasFailedSlots && (
              <button className="q-btn" disabled={loadingMore} onClick={handleRetryFailed}>
                <RefreshCw size={14} />
                <span>{strings.discoverRetryFailedBtn}</span>
              </button>
            )}
          </div>
        </>
      ) : hasFailedSlots ? (
        <div className="q-glass-card" style={{ display: "flex", gap: 12, alignItems: "center" }}>
          <span style={{ fontSize: 13.5, color: "#fca5a5" }}>{strings.searchConnectionError}</span>
          <button className="q-btn primary" onClick={handleRetryFailed}>
            {strings.retryBtn}
          </button>
        </div>
      ) : (
        <div style={{ fontSize: 13.5, color: "var(--q-text-muted)" }}>{strings.discoverEmptyText}</div>
      )}
    </div>
  );
}
