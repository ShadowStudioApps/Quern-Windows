import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  AUDIO_LANGUAGE_OPTIONS,
  audioLanguageIsoCode,
  DEFAULT_AUDIO_LANGUAGE,
  expandIsoLanguageCodes,
  matchTrackByLanguageCode,
  resolveAudioLanguage,
  resolvePreferredAudioTrack,
} from "../src/data/seriesPreferences.ts";
import {
  classifyDeepLinkForUi,
  pickNextDeepLinkToShow,
} from "../src/data/deepLinkPolicy.ts";
import {
  findShortcutConflicts,
  isTextInputTarget,
  resolveGlobalShortcut,
  resolvePlayerShortcut,
  SHORTCUT_GROUPS,
  stepPlaybackSpeed,
} from "../src/data/shortcuts.ts";
import {
  DEFAULT_UPDATE_STATE,
  formatUpdateBytes,
  getUpdateEntriesForDialog,
  parseReleaseEntries,
  parseReleaseNotesMarkdown,
  shouldShowHomeUpdateBanner,
  shouldShowUpdateDot,
} from "../src/data/updatePolicy.ts";
import {
  APP_ICON_OPTIONS,
  DEFAULT_APP_ICON,
  getAppIconDef,
  resolveAppIconOption,
} from "../src/data/appIcons.ts";
import {
  GEM_INACTIVE_HI,
  GEM_INACTIVE_LO,
  GEM_INACTIVE_MID,
  resolveGemIconColors,
} from "../src/data/gemIconColors.ts";
import {
  avatarForKey,
  LEGACY_AVATAR_KEY_MAP,
  PROFILE_AVATARS,
} from "../src/data/avatars.ts";
import {
  APP_LANGUAGES,
  isRtlLang,
  resolveEffectiveLang,
  STRINGS,
} from "../src/i18n/strings.ts";
import {
  buildNewEpisodeBadgeMap,
  collectFollowedSeriesIds,
  findOutTodayEpisode,
  isNewEpisodeInWindow,
} from "../src/data/outTodayEpisodes.ts";
import {
  buildCatalogsByType,
  createDiscoverSlots,
  discoverIdentityAdd,
  discoverYearMatches,
  discoverYearOptions,
  discoverYearRange,
  drainSlotsTurnOrder,
  emptyPageLimitForSlot,
  loadDiscoverChoice,
  MAX_CONSECUTIVE_EMPTY_FILTERED_PAGES,
  MAX_CONSECUTIVE_EMPTY_YEAR_PAGES,
  MAX_ITEMS_PER_CHOICE,
  needsLanguageToLoad,
  resolveInitialDiscoverSelection,
  saveDiscoverChoice,
  TYPE_ANIME,
  TYPE_MOVIES,
} from "../src/data/discoverPolicy.ts";
import {
  MAX_CACHED_QUERIES,
  normalizeArabic,
  normalizedArabicFallbackQuery,
  rankAndMergeSearchItems,
  SearchQueryCache,
  SearchSessionState,
  shouldQueryAddons,
  shouldShowSearchNoResults,
} from "../src/data/searchSession.ts";
import {
  closeOnEpisodeSwitchFailure,
  EpisodeChoiceGate,
  EXIT_CONFIRM_WINDOW_MS,
  onStillWatchingEpisodeTransition,
  orderedPlayerEpisodes,
  resolveBackAction,
  shouldShowPauseScreen,
  visibleEpisodesPanel,
} from "../src/data/playerPolicy.ts";
import {
  classifyChaptersToSegments,
  classifyChapterTitle,
  computeBorrowedIntro,
  computeSegmentMarkerFractions,
  computeSkipSeekTarget,
  episodeIntroStorageKey,
  resolveChapterOrSegmentDisplay,
  resolveEffectiveSegments,
  siblingEpisodeCandidates,
  upsertSeriesSkipTimings,
} from "../src/data/skipSegments.ts";
import {
  CRYSTAL_THEMES,
  fromStoredTheme,
  migrateBackgroundKey,
  resolveThemePreset,
} from "../src/data/themes.ts";
import {
  applyAddonOrder,
  applyPluginFailureTargets,
  replayUpdatersAfter,
  setCollectionPinned,
  setFavoritePresence,
  setHiddenCatalogKey,
  trimUpdaterLog,
  upsertById,
  upsertCollectionFolder,
  upsertSourceMemory,
} from "../src/data/stateReplay.ts";

function assertIdempotentAndSafeReplay(name, baseState, updater, remoteMergePatch) {
  const once = updater(baseState);
  const twice = updater(once);
  assert.deepEqual(twice, once, `${name}: f(f(x)) must equal f(x)`);

  // Simulate res.state already containing the local edit (saved to disk before sync finished)
  // plus a remote change merged from another device.
  const resStateAlreadyHasEdit = { ...once, ...remoteMergePatch };
  const replayed = replayUpdatersAfter(resStateAlreadyHasEdit, [{ seq: 2, updater }], 1);
  assert.deepEqual(
    replayed,
    resStateAlreadyHasEdit,
    `${name}: replay on res.state that already contains the edit must leave it unchanged`
  );
}

// 1. Replay preserves remote-merged whole-section items AND applies local edits after startSeq
{
  const mergedFromServer = {
    theme: "ONYX",
    addons: ["addon-1", "addon-from-tv"],
    collections: ["col-from-tv"],
    favorites: ["tt_remote"],
  };

  const log = [
    { seq: 1, updater: (s) => ({ ...s, theme: "SHOULD_NOT_APPLY" }) },
    { seq: 2, updater: (s) => ({ ...s, favorites: [...s.favorites, "tt_old"] }) },
    { seq: 3, updater: (s) => ({ ...s, theme: "AURORA" }) },
    { seq: 4, updater: (s) => ({ ...s, favorites: [...s.favorites, "tt_local_during_sync"] }) },
  ];

  const result = replayUpdatersAfter(mergedFromServer, log, 2);
  assert.deepEqual(result.addons, ["addon-1", "addon-from-tv"]);
  assert.deepEqual(result.collections, ["col-from-tv"]);
  assert.equal(result.theme, "AURORA");
  assert.deepEqual(result.favorites, ["tt_remote", "tt_local_during_sync"]);
}

// 2. When no local edits occurred after startSeq, mergedState is returned intact
{
  const mergedFromServer = { addons: ["a", "b"], theme: "SAPPHIRE" };
  const log = [{ seq: 5, updater: (s) => ({ ...s, theme: "ONYX" }) }];
  const result = replayUpdatersAfter(mergedFromServer, log, 5);
  assert.deepEqual(result, mergedFromServer);
}

// 3. Trimming keeps only entries strictly newer than oldest in-flight startSeq
{
  const log = [
    { seq: 2, updater: (s) => s },
    { seq: 3, updater: (s) => s },
    { seq: 4, updater: (s) => s },
    { seq: 5, updater: (s) => s },
  ];
  const trimmed1 = trimUpdaterLog(log, [4, 3]);
  assert.deepEqual(
    trimmed1.map((e) => e.seq),
    [4, 5]
  );
  const trimmed2 = trimUpdaterLog(trimmed1, [4]);
  assert.deepEqual(
    trimmed2.map((e) => e.seq),
    [5]
  );
  assert.deepEqual(trimUpdaterLog(trimmed2, []), []);
}

// 4. Favorite set present / set absent (explicit intent, no flip on replay)
{
  const fav = { profileId: "main", contentId: "tt1", title: "Movie", updatedAt: 1000 };
  const base = { favorites: [], theme: "ONYX" };
  assertIdempotentAndSafeReplay(
    "favorite set present",
    base,
    (s) => ({ ...s, favorites: setFavoritePresence(s.favorites, fav, true) }),
    { theme: "SAPPHIRE" }
  );
  assertIdempotentAndSafeReplay(
    "favorite set absent",
    { favorites: [fav], theme: "ONYX" },
    (s) => ({ ...s, favorites: setFavoritePresence(s.favorites, fav, false) }),
    { theme: "SAPPHIRE" }
  );
}

// 5. Addon reorder by explicit target manifestUrls (no double-move on replay; keeps remote addons)
{
  const base = {
    addons: [
      { manifestUrl: "https://a.invalid/m.json", priority: 0 },
      { manifestUrl: "https://b.invalid/m.json", priority: 1 },
      { manifestUrl: "https://c.invalid/m.json", priority: 2 },
    ],
    theme: "ONYX",
  };
  const targetUrls = [
    "https://b.invalid/m.json",
    "https://a.invalid/m.json",
    "https://c.invalid/m.json",
  ];
  assertIdempotentAndSafeReplay(
    "addon reorder",
    base,
    (s) => ({ ...s, addons: applyAddonOrder(s.addons, targetUrls) }),
    { theme: "AURORA" }
  );
  // Also verify a newly merged remote addon not in targetUrls is preserved at the end
  const withRemote = applyAddonOrder(
    [...base.addons, { manifestUrl: "https://remote.invalid/m.json", priority: 3 }],
    targetUrls
  );
  assert.deepEqual(
    withRemote.map((a) => a.manifestUrl),
    [...targetUrls, "https://remote.invalid/m.json"]
  );
  assert.deepEqual(
    withRemote.map((a) => a.priority),
    [0, 1, 2, 3]
  );
}

// 6. New profile upsert (no duplicate on replay)
{
  const profile = { id: "p2", name: "Guest" };
  assertIdempotentAndSafeReplay(
    "new profile",
    { profiles: [{ id: "main", name: "Owner" }], activeProfileId: "main", theme: "ONYX" },
    (s) => ({ ...s, profiles: upsertById(s.profiles, profile), activeProfileId: profile.id }),
    { theme: "AURORA" }
  );
}

// 7. New collection upsert, pin/unpin, and add folder (no duplicates, no flip on replay)
{
  const col = { id: "col_1", name: "Sci-Fi", pinned: true, folders: [] };
  assertIdempotentAndSafeReplay(
    "new collection",
    { collections: [], theme: "ONYX" },
    (s) => ({ ...s, collections: upsertById(s.collections, col) }),
    { theme: "AURORA" }
  );
  assertIdempotentAndSafeReplay(
    "collection pin explicit",
    { collections: [col], theme: "ONYX" },
    (s) => ({ ...s, collections: setCollectionPinned(s.collections, "col_1", false) }),
    { theme: "AURORA" }
  );
  const folder = { id: "fld_1", title: "Popular", source: "CATALOG", sourceId: "k1" };
  assertIdempotentAndSafeReplay(
    "collection add folder",
    { collections: [col], theme: "ONYX" },
    (s) => ({ ...s, collections: upsertCollectionFolder(s.collections, "col_1", folder) }),
    { theme: "AURORA" }
  );
}

// 8. Hidden catalog key hide/show (no duplicate key on replay)
{
  assertIdempotentAndSafeReplay(
    "hide catalog key",
    { hiddenCatalogKeys: ["k0"], theme: "ONYX" },
    (s) => ({ ...s, hiddenCatalogKeys: setHiddenCatalogKey(s.hiddenCatalogKeys, "k1", true) }),
    { theme: "AURORA" }
  );
  assertIdempotentAndSafeReplay(
    "show catalog key",
    { hiddenCatalogKeys: ["k0", "k1"], theme: "ONYX" },
    (s) => ({ ...s, hiddenCatalogKeys: setHiddenCatalogKey(s.hiddenCatalogKeys, "k1", false) }),
    { theme: "AURORA" }
  );
}

// 9. Source memory upsert (no duplicate key, deterministic timestamp)
{
  const entry = { key: "movie:tt1", addonId: "a1", qualityBadge: "4K", lastTitle: "T", updatedAt: 500 };
  assertIdempotentAndSafeReplay(
    "source memory upsert",
    { sourceMemory: [{ key: "movie:tt2", addonId: "a2", qualityBadge: null, lastTitle: "X", updatedAt: 400 }], theme: "ONYX" },
    (s) => ({ ...s, sourceMemory: upsertSourceMemory(s.sourceMemory, entry, 100) }),
    { theme: "AURORA" }
  );
}

// 10. Plugin failure outcome targets (no double +1 increment on replay)
{
  const base = {
    pluginRepos: [
      {
        id: "r1",
        plugins: [
          { id: "p1", consecutiveFailures: 1, autoDisabled: false },
          { id: "p2", consecutiveFailures: 2, autoDisabled: false },
        ],
      },
    ],
    theme: "ONYX",
  };
  assertIdempotentAndSafeReplay(
    "plugin failure targets",
    base,
    (s) => ({
      ...s,
      pluginRepos: applyPluginFailureTargets(s.pluginRepos, ["r1/p1"], {
        "r1/p2": { consecutiveFailures: 3, autoDisabled: true },
      }),
    }),
    { theme: "AURORA" }
  );
}

console.log("stateReplay idempotency tests passed (10/10)");

// 11. Profile PIN launch gate policy & 5-attempt / 30s lockout tracker
import {
  canDismissPickerWithBack,
  isProfileLocked,
  PIN_LOCKOUT_MS,
  PIN_MAX_ATTEMPTS,
  PinAttemptTracker,
  requiresPinForManage,
  requiresPinForSelection,
  requiresSingleProfileLaunchPin,
} from "../src/data/pinPolicy.ts";

{
  const validHash =
    "pbkdf2v1:100000:AAECAwQFBgcICQoLDA0ODw==:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
  const locked = { id: "main", pinCode: validHash };
  const unlocked = { id: "guest", pinCode: null };
  const badHash = { id: "bad", pinCode: "1234" };

  assert.equal(isProfileLocked(locked), true);
  assert.equal(isProfileLocked(unlocked), false);
  assert.equal(isProfileLocked(badHash), false);

  // Cold start single locked profile MUST require PIN; unlocked clears gate
  assert.equal(requiresSingleProfileLaunchPin([locked], locked, null), true);
  assert.equal(requiresSingleProfileLaunchPin([locked], locked, "main"), false);
  assert.equal(requiresSingleProfileLaunchPin([unlocked], unlocked, null), false);

  // Launch gate requires PIN even for active profile; rail picker skips only unlockedProfileId
  assert.equal(requiresPinForSelection(locked, true, "main"), true);
  assert.equal(requiresPinForSelection(locked, false, "main"), false);
  assert.equal(requiresPinForSelection(locked, false, "guest"), true);
  assert.equal(requiresPinForSelection(unlocked, true, null), false);

  // Closing launch gate without PIN is forbidden when active profile is locked
  assert.equal(canDismissPickerWithBack(true, locked, null), false);
  assert.equal(canDismissPickerWithBack(true, locked, "main"), true);
  assert.equal(canDismissPickerWithBack(false, locked, null), true);

  // P3: Editing/deleting a locked profile requires PIN unless already unlocked in this run
  assert.equal(requiresPinForManage(locked, null), true);
  assert.equal(requiresPinForManage(locked, "guest"), true);
  assert.equal(requiresPinForManage(locked, "main"), false);
  assert.equal(requiresPinForManage(unlocked, null), false);

  // 5 wrong attempts -> 30s lockout, reset on success
  const tracker = new PinAttemptTracker();
  const t0 = 1_000_000;
  for (let i = 1; i < PIN_MAX_ATTEMPTS; i += 1) {
    tracker.recordFailure("main", t0);
    assert.equal(tracker.lockoutRemainingSec("main", t0), 0);
  }
  tracker.recordFailure("main", t0);
  assert.equal(tracker.lockoutRemainingSec("main", t0), 30);
  assert.equal(tracker.lockoutRemainingSec("main", t0 + PIN_LOCKOUT_MS), 0);
  tracker.recordSuccess("main");
  assert.equal(tracker.lockoutRemainingSec("main", t0), 0);
}

console.log("pinPolicy tests passed (1/1)");

// --- Step 9 (Part B) Continue Watching & Home batch tests ---
import {
  buildProgressByTitleKey,
  continueWatchingDetailItem,
  continueWatchingTitleId,
  isManualWatchedMark,
  latestContinueWatchingCards,
  LEGACY_MANUAL_WATCHED_DURATION_MS,
  MANUAL_WATCHED_DURATION_MS,
  matchingSeriesProgressContentIds,
  planHomeRowBatches,
  resolveHeroResumeState,
  shouldIncludeInContinueWatching,
} from "../src/data/continueWatching.ts";

function makeProg(overrides) {
  return {
    profileId: "main",
    contentId: "tt0000001:1:1",
    title: "Demo Show",
    mediaType: "series",
    posterUrl: null,
    backdropUrl: null,
    positionMs: 120_000,
    durationMs: 1_800_000,
    episodeId: "tt0000001:1:1",
    episodeLabel: "S1E1",
    updatedAt: 1_000,
    ...overrides,
  };
}

// B1.1 continueWatchingTitleId cases (tt, tmdb, S/E suffix match & mismatch, srv:, dav:)
{
  assert.equal(continueWatchingTitleId(makeProg({ contentId: "tt0000001:2:4", episodeLabel: "S2E4" })), "tt0000001");
  assert.equal(continueWatchingTitleId(makeProg({ contentId: "tmdb:series:42:1:3", episodeLabel: "S1E3" })), "tmdb:series:42");
  assert.equal(continueWatchingTitleId(makeProg({ contentId: "custom_show:1:3", episodeLabel: "S1E3" })), "custom_show");
  assert.equal(
    continueWatchingTitleId(makeProg({ contentId: "custom_show:1:3", episodeLabel: "S1E4" })),
    "custom_show:1:3",
    "mismatched S/E suffix must keep raw contentId"
  );
  assert.equal(continueWatchingTitleId(makeProg({ contentId: "srv:s1:ep99", episodeLabel: "S1E2" })), "srv:s1:ep99");
  assert.equal(continueWatchingTitleId(makeProg({ contentId: "dav:s1:abc", episodeLabel: "S1E2" })), "dav:s1:abc");
}

// B1.2 Grouping keeps ONLY the latest episode per series & opens SERIES Details
{
  const ep3 = makeProg({ contentId: "tt0000001:1:3", episodeId: "tt0000001:1:3", episodeLabel: "S1E3", updatedAt: 100 });
  const ep4 = makeProg({ contentId: "tt0000001:1:4", episodeId: "tt0000001:1:4", episodeLabel: "S1E4", updatedAt: 200 });
  const movie = makeProg({ contentId: "tt0000002", mediaType: "movie", title: "Demo Movie", episodeId: null, episodeLabel: null, updatedAt: 150 });
  const cards = latestContinueWatchingCards([ep3, ep4, movie]);
  assert.equal(cards.length, 2);
  assert.equal(cards[0].contentId, "tt0000001:1:4");
  assert.equal(cards[1].contentId, "tt0000002");

  const detail = continueWatchingDetailItem(cards[0]);
  assert.equal(detail.id, "tt0000001");
  assert.equal(detail.mediaType, "series");

  const allSeriesIds = matchingSeriesProgressContentIds([ep3, ep4, movie], ep4);
  assert.deepEqual(new Set(allSeriesIds), new Set(["tt0000001:1:3", "tt0000001:1:4"]));
}

// B1.3 Include rule: finished movie leaves; finished series in player stays as Next Up; manual mark 1001/60000 leaves
{
  assert.equal(isManualWatchedMark(MANUAL_WATCHED_DURATION_MS, MANUAL_WATCHED_DURATION_MS), true);
  assert.equal(isManualWatchedMark(LEGACY_MANUAL_WATCHED_DURATION_MS, LEGACY_MANUAL_WATCHED_DURATION_MS), true);
  assert.equal(isManualWatchedMark(1_750_000, 1_800_000), false);

  // Finished movie -> excluded
  assert.equal(
    shouldIncludeInContinueWatching(makeProg({ mediaType: "movie", contentId: "tt0000002", positionMs: 5_800_000, durationMs: 6_000_000 })),
    false
  );
  // Finished series episode in player -> INCLUDED ("Next up")
  assert.equal(
    shouldIncludeInContinueWatching(makeProg({ mediaType: "series", positionMs: 1_760_000, durationMs: 1_800_000 })),
    true
  );
  // Hand-marked watched series episode (1001ms and legacy 60000ms) -> EXCLUDED
  assert.equal(
    shouldIncludeInContinueWatching(makeProg({ mediaType: "series", positionMs: 1_001, durationMs: 1_001 })),
    false
  );
  assert.equal(
    shouldIncludeInContinueWatching(makeProg({ mediaType: "series", positionMs: 60_000, durationMs: 60_000 })),
    false
  );
}

// B1.4 HeroResumeState: episode tag only for series + minutes left
{
  const seriesProg = makeProg({ contentId: "tt0000001:2:5", episodeLabel: "S2E5", positionMs: 600_000, durationMs: 2_400_000 });
  const movieProg = makeProg({ contentId: "tt0000002", mediaType: "movie", episodeId: null, episodeLabel: null, positionMs: 600_000, durationMs: 6_000_000 });
  const map = buildProgressByTitleKey([seriesProg, movieProg]);
  const sHero = resolveHeroResumeState({ id: "tt0000001", mediaType: "series", title: "Demo Show", posterUrl: null, backdropUrl: null, logoUrl: null, year: null, rating: null, description: null, genres: [] }, map);
  assert.equal(sHero?.episodeTag, "S2E5");
  assert.equal(sHero?.minutesLeft, 30);

  const mHero = resolveHeroResumeState({ id: "tt0000002", mediaType: "movie", title: "Demo Movie", posterUrl: null, backdropUrl: null, logoUrl: null, year: null, rating: null, description: null, genres: [] }, map);
  assert.equal(mHero?.episodeTag, null);
  assert.equal(mHero?.minutesLeft, 90);
}

// B2 Batch planning: first 8 rows, then background batches of 6
{
  const keys = Array.from({ length: 17 }, (_, i) => `row_${i + 1}`);
  const { initial, batches } = planHomeRowBatches(keys, 8, 6);
  assert.equal(initial.length, 8);
  assert.equal(batches.length, 2);
  assert.equal(batches[0].length, 6);
  assert.equal(batches[1].length, 3);
  assert.deepEqual([...initial, ...batches.flat()], keys);
}

console.log("continueWatching & homeBatch tests passed (5/5)");

// --- Step 10 (Part A) Details enrichment policy tests ---
import {
  DETAILS_BACK_STACK_MAX_DEPTH,
  buildNextUpProgress,
  effectiveStremioType,
  filterSeriesWatchHistory,
  isEpisodeReleased,
  isMovieWatched,
  isSeasonWatched,
  movieMarkTargetIds,
  popDetailsBackStack,
  pushDetailsBackStack,
  releasedEpisodes,
  resolveNextUpAfterManualMark,
  resolveTargetEpisodeAfterToggle,
  resolveTrailerUrl,
  shouldShowMoreLikeThisPlaceholder,
  watchedEpisodeIdsForProfile,
  watchedMovieIdsFromRecords,
} from "../src/data/detailsPolicy.ts";

{
  const records = [
    makeProg({ profileId: "main", contentId: "tt0000100", mediaType: "movie", episodeId: null, episodeLabel: null, positionMs: 1001, durationMs: 1001 }),
    makeProg({ profileId: "main", contentId: "tt0000200:1:1", mediaType: "series", episodeId: "tt0000200:1:1", positionMs: 1001, durationMs: 1001 }),
    makeProg({ profileId: "other", contentId: "tt0000300", mediaType: "movie", episodeId: null, episodeLabel: null, positionMs: 1001, durationMs: 1001 }),
  ];
  const watchedMovies = watchedMovieIdsFromRecords(records, "main");
  assert.equal(isMovieWatched({ id: "tt0000100", mediaType: "movie" }, watchedMovies), true);
  assert.equal(isMovieWatched({ id: "tt0000200:1:1", mediaType: "series" }, watchedMovies), false);
  assert.equal(isMovieWatched({ id: "tt0000300", mediaType: "movie" }, watchedMovies), false);

  // Custom raw types: single titles count like movies, episodic custom rows do not.
  const customRecords = [
    makeProg({ profileId: "main", contentId: "custom-single", mediaType: "anime", episodeId: null, episodeLabel: null, positionMs: 1001, durationMs: 1001 }),
    makeProg({ profileId: "main", contentId: "custom-episodic:1:2", mediaType: "anime", episodeId: "custom-episodic:1:2", positionMs: 1001, durationMs: 1001 }),
  ];
  const watchedCustom = watchedMovieIdsFromRecords(customRecords, "main");
  assert.equal(isMovieWatched({ id: "custom-single", mediaType: "anime" }, watchedCustom), true);
  assert.equal(isMovieWatched({ id: "custom-episodic:1:2", mediaType: "anime" }, watchedCustom), false);

  const watchedEps = watchedEpisodeIdsForProfile("main", records);
  assert.equal(watchedEps.has("tt0000200:1:1"), true);
  assert.equal(watchedEps.has("tt0000300"), false);

  // Unreleased episodes excluded from season watched
  const eps = [
    { id: "e1", title: "E1", season: 1, episode: 1, thumbnail: null, overview: null, released: "2024-01-01" },
    { id: "e2", title: "E2", season: 1, episode: 2, thumbnail: null, overview: null, released: "2024-01-08" },
    { id: "e3", title: "E3", season: 1, episode: 3, thumbnail: null, overview: null, released: "2099-12-31" },
  ];
  assert.equal(isEpisodeReleased(eps[0], "2026-01-01"), true);
  assert.equal(isEpisodeReleased(eps[2], "2026-01-01"), false);
  assert.equal(releasedEpisodes(eps, "2026-01-01").length, 2);
  assert.equal(isSeasonWatched(eps, 1, new Set(["e1", "e2"]), "2026-01-01"), true);
  assert.equal(isSeasonWatched(eps, 1, new Set(["e1"]), "2026-01-01"), false);

  // resolveTargetEpisodeAfterToggle advances to next unwatched on mark watched, returns on unwatched
  const afterMark = resolveTargetEpisodeAfterToggle(eps, eps[0], true, new Set(["e1"]), eps[0]);
  assert.equal(afterMark?.id, "e2");
  const afterUnmark = resolveTargetEpisodeAfterToggle(eps, eps[0], false, new Set(["e2"]), eps[1]);
  assert.equal(afterUnmark?.id, "e1");

  // Trailer URL resolution
  assert.equal(
    resolveTrailerUrl("https://www.youtube.com/watch?v=abc123", "Demo", "2024"),
    "https://www.youtube.com/watch?v=abc123"
  );
  assert.ok(
    resolveTrailerUrl(null, "Demo Show", "2024").startsWith("https://www.youtube.com/results?search_query=")
  );

  // DetailsBackStack max depth = 5
  let stack = [];
  for (let i = 1; i <= 7; i += 1) {
    stack = pushDetailsBackStack(stack, { id: `m${i}` });
  }
  assert.equal(stack.length, DETAILS_BACK_STACK_MAX_DEPTH);
  assert.equal(stack[0].id, "m3");
  const popped = popDetailsBackStack(stack);
  assert.equal(popped.entry?.id, "m7");
  assert.equal(popped.rest.length, 4);

  // More like this placeholder policy
  assert.equal(shouldShowMoreLikeThisPlaceholder(false, []), true);
  assert.equal(shouldShowMoreLikeThisPlaceholder(true, []), false);
  assert.equal(shouldShowMoreLikeThisPlaceholder(false, [{ id: "r1" }]), false);
}

console.log("detailsPolicy Part A tests passed (1/1)");

// --- Step 11 (Part B) Spoiler Shield, Previously on & Season complete tests ---
import {
  isLastEpisodeOfSeason,
  resolvePreviouslyOnRecap,
  safeEpisodeOverview,
  safeEpisodeTitle,
  shouldMaskEpisode,
} from "../src/data/spoilerShield.ts";

{
  const watched = new Set(["e1"]);
  // Masking: unwatched & partial are masked when ON; finished e1 is NOT masked
  assert.equal(shouldMaskEpisode(true, "e1", watched), false);
  assert.equal(shouldMaskEpisode(true, "e2", watched), true);
  assert.equal(shouldMaskEpisode(false, "e2", watched), false);

  assert.equal(safeEpisodeTitle(true, "e1", 1, "Pilot", watched, false), "Pilot");
  assert.equal(safeEpisodeTitle(true, "e2", 2, "Big Twist", watched, false), "Episode 2");
  assert.equal(safeEpisodeTitle(true, "e2", 2, "Big Twist", watched, true), "الحلقة 2");

  assert.equal(safeEpisodeOverview(true, "e1", "Intro", watched), "Intro");
  assert.equal(safeEpisodeOverview(true, "e2", "Spoiler plot", watched), null);

  // Previously on gating: allowed only when previous episode has synopsis AND is not masked
  const ep1 = { id: "e1", title: "Pilot", season: 1, episode: 1, thumbnail: null, overview: "Recap 1", released: "2024-01-01" };
  const ep2 = { id: "e2", title: "Twist", season: 1, episode: 2, thumbnail: null, overview: "Recap 2", released: "2024-01-08" };
  assert.equal(resolvePreviouslyOnRecap(ep1, true, watched)?.synopsis, "Recap 1");
  assert.equal(resolvePreviouslyOnRecap(ep2, true, watched), null);
  assert.equal(resolvePreviouslyOnRecap(ep2, false, watched)?.synopsis, "Recap 2");

  // Season complete (F4): triggers ONLY when a series episode ends and there is NO next episode at all
  assert.equal(isLastEpisodeOfSeason("movie", null), false);
  assert.equal(isLastEpisodeOfSeason("series", null), true);
  assert.equal(isLastEpisodeOfSeason("series", { id: "e_s2e1", title: "S2E1", season: 2, episode: 1, thumbnail: null, overview: null, released: null }), false);
  assert.equal(isLastEpisodeOfSeason("series", { id: "e_s1e2", title: "S1E2", season: 1, episode: 2, thumbnail: null, overview: null, released: null }), false);
}

console.log("spoilerShield Part B tests passed (1/1)");

// --- Step 12 (Part C) HonestSourceInfo, CodecLearning & SeriesPreference tests ---
import {
  codecScoreAdjustment,
  extractCodecTags,
  extractHonestBadges,
  recordCodecStat,
} from "../src/data/honestSource.ts";
import {
  matchPreferredTrack,
  mergeSeriesAudioPref,
  mergeSeriesPreferredAddon,
  mergeSeriesSubtitlePref,
  removeSeriesPreferencesForProfile,
  resolvePlaybackSeriesId,
  seriesPreferenceStorageKey,
} from "../src/data/seriesPreferences.ts";

{
  // HonestSourceInfo badge parsing
  const src = {
    addonId: "demo.addon",
    addonName: "Demo",
    title: "Demo.Movie.2025.2160p.DV.HDR10+.Atmos.HEVC.Multi",
    description: "TrueHD 7.1 Arabic English",
    url: "https://example.invalid/stream.mkv",
    infoHash: null,
    filename: "Demo.Movie.2025.2160p.DV.HEVC.18.4GB.mkv",
    sizeLabel: null,
    qualityBadge: null,
  };
  const badges = extractHonestBadges(src, true);
  assert.equal(badges.isCached, true);
  assert.equal(badges.resolution, "4K");
  assert.equal(badges.hdr, "Dolby Vision");
  assert.equal(badges.audio, "Atmos");
  assert.equal(badges.codec, "HEVC");
  assert.equal(badges.language, "MULTI");
  assert.equal(badges.sizeLabel, "18.4 GB");

  // Codec tags & score adjustment (failing DV gets penalized)
  const tags = extractCodecTags(src);
  assert.ok(tags.has("DV") && tags.has("HEVC") && tags.has("4K"));
  let stats = {};
  stats = recordCodecStat(stats, src, false, 100);
  stats = recordCodecStat(stats, src, false, 200);
  assert.ok(codecScoreAdjustment(src, stats) < 0);

  // SeriesPreference key format, merge, apply & profile cleanup
  const key = seriesPreferenceStorageKey("Main", "TT0000001");
  assert.equal(key, "main::tt0000001");

  let pref = mergeSeriesAudioPref(null, "eng", "English", 10);
  pref = mergeSeriesSubtitlePref(pref, false, "ara", "Arabic", 20);
  pref = mergeSeriesPreferredAddon(pref, "demo.addon", 30);
  assert.equal(pref.audioLanguage, "eng");
  assert.equal(pref.subtitleLanguage, "ara");
  assert.equal(pref.subtitlesDisabled, false);
  assert.equal(pref.preferredAddonId, "demo.addon");

  // Track matching
  const tracks = [
    { id: 1, lang: "jpn", label: "Japanese" },
    { id: 2, lang: "eng", label: "English 5.1" },
  ];
  assert.equal(matchPreferredTrack(tracks, "eng", null)?.id, 2);
  assert.equal(matchPreferredTrack(tracks, null, "Japanese")?.id, 1);

  // Disabling subtitles clears subtitle language/label
  const disabledPref = mergeSeriesSubtitlePref(pref, true, "ara", "Arabic", 40);
  assert.equal(disabledPref.subtitlesDisabled, true);
  assert.equal(disabledPref.subtitleLanguage, null);

  // Profile deletion clears only that profile's keys
  const map = {
    "main::tt0000001": pref,
    "guest::tt0000001": pref,
  };
  const cleaned = removeSeriesPreferencesForProfile(map, "Main");
  assert.ok(!("main::tt0000001" in cleaned));
  assert.ok("guest::tt0000001" in cleaned);

  // F1: CW direct-resume S1E3 and Details S1E4 produce the exact same preference key
  const cwItem = makeProg({ contentId: "tt0000001:1:3", episodeId: "tt0000001:1:3", episodeLabel: "S1E3" });
  const cwSeriesId = resolvePlaybackSeriesId("series", continueWatchingTitleId(cwItem), cwItem.contentId);
  const detailsSeriesId = resolvePlaybackSeriesId("series", "tt0000001", "tt0000001:1:4");
  assert.equal(cwSeriesId, "tt0000001");
  assert.equal(detailsSeriesId, "tt0000001");
  assert.equal(
    seriesPreferenceStorageKey("main", cwSeriesId),
    seriesPreferenceStorageKey("main", detailsSeriesId)
  );
  assert.equal(resolvePlaybackSeriesId("movie", "tt0000002", "tt0000002"), null);
}

// --- Batch 2 FIX tests (F2 next-up after manual mark & F3 movie IDs / effectiveStremioType) ---
{
  const seriesItem = {
    id: "tt0000050",
    mediaType: "series",
    title: "Demo Series",
    posterUrl: null,
    backdropUrl: null,
    logoUrl: null,
    year: "2025",
    rating: null,
    description: null,
    genres: [],
    rawType: "anime",
  };
  const episodes = [
    { id: "tt0000050:1:3", title: "Ep 3", season: 1, episode: 3, thumbnail: null, overview: null, released: "2025-01-03" },
    { id: "tt0000050:1:4", title: "Ep 4", season: 1, episode: 4, thumbnail: null, overview: null, released: "2025-01-10" },
    { id: "tt0000050:1:5", title: "Ep 5", season: 1, episode: 5, thumbnail: null, overview: null, released: "2099-01-01" },
  ];

  // F2a: Mark S1E3 watched when S1E3 was in CW -> S1E4 next-up appears newer than S1E3 with pos=0
  const priorCw = [makeProg({ contentId: "tt0000050:1:3", episodeId: "tt0000050:1:3", episodeLabel: "S1E3", positionMs: 500_000, durationMs: 1_800_000, updatedAt: 1000 })];
  const filteredHist = filterSeriesWatchHistory(priorCw, seriesItem);
  assert.equal(filteredHist.length, 1);
  const res1 = resolveNextUpAfterManualMark(episodes, filteredHist, new Set(["tt0000050:1:3"]), episodes[0], "2026-01-01");
  assert.equal(res1?.targetEpisode.id, "tt0000050:1:4");
  assert.equal(res1?.existingProgress, null);
  const built1 = buildNextUpProgress("main", seriesItem, res1.targetEpisode, res1.existingProgress, 2001);
  assert.equal(built1.contentId, "tt0000050:1:4");
  assert.equal(built1.positionMs, 0);
  assert.equal(built1.durationMs, 0);
  assert.equal(built1.updatedAt, 2001);
  assert.equal(built1.mediaType, "anime"); // F3: preserves custom rawType

  // F2b: Existing partial S1E4 keeps its position/duration and only bumps updatedAt
  const priorWithPartial4 = [
    ...priorCw,
    makeProg({ contentId: "tt0000050:1:4", episodeId: "tt0000050:1:4", episodeLabel: "S1E4", positionMs: 320_000, durationMs: 1_500_000, updatedAt: 900 }),
  ];
  const res2 = resolveNextUpAfterManualMark(episodes, priorWithPartial4, new Set(["tt0000050:1:3"]), episodes[0], "2026-01-01");
  assert.equal(res2?.targetEpisode.id, "tt0000050:1:4");
  const built2 = buildNextUpProgress("main", seriesItem, res2.targetEpisode, res2.existingProgress, 2001);
  assert.equal(built2.positionMs, 320_000);
  assert.equal(built2.durationMs, 1_500_000);
  assert.equal(built2.updatedAt, 2001);

  // F2c: Marking the last released episode (S1E4) creates NO row (unreleased S1E5 ignored)
  const res3 = resolveNextUpAfterManualMark(
    episodes,
    priorWithPartial4,
    new Set(["tt0000050:1:3", "tt0000050:1:4"]),
    episodes[1],
    "2026-01-01"
  );
  assert.equal(res3, null);

  // F2d: Never-started series (no CW history) creates NO next-up row
  assert.equal(
    resolveNextUpAfterManualMark(episodes, [], new Set(["tt0000050:1:3"]), episodes[0], "2026-01-01"),
    null
  );

  // F3: Movie mark targets include both trimmed distinct item.id and item.imdbId + preserve rawType
  assert.deepEqual(
    movieMarkTargetIds({ id: " tmdb:movie:77 ", imdbId: " tt0000077 " }),
    ["tmdb:movie:77", "tt0000077"]
  );
  assert.deepEqual(
    movieMarkTargetIds({ id: "tt0000077", imdbId: "tt0000077" }),
    ["tt0000077"]
  );
  assert.equal(effectiveStremioType({ mediaType: "movie", rawType: "documentary" }), "documentary");
  assert.equal(effectiveStremioType({ mediaType: "movie", rawType: null }), "movie");
}

console.log("honestSource & seriesPreferences Part C tests passed (1/1)");
console.log("batch2 fixes F1-F4 tests passed (1/1)");

// =========================================================================
// Themes fix (T1 & T2): Android 1.16.1 presets, fromStoredTheme, migrateBackgroundKey
// =========================================================================
{
  assert.deepEqual(
    CRYSTAL_THEMES.map((t) => t.id),
    ["RUBY", "AMETHYST", "AURORA", "AMBER", "EMERALD", "ROSE_GOLD"]
  );
  assert.equal(CRYSTAL_THEMES.find((t) => t.id === "AMBER")?.nameEn, "Sunset");
  assert.equal(resolveThemePreset(null), "RUBY");
  assert.equal(resolveThemePreset("UNKNOWN"), "RUBY");

  // Current presets without explicit accent
  for (const preset of ["RUBY", "AMETHYST", "AURORA", "AMBER", "EMERALD", "ROSE_GOLD"]) {
    assert.equal(fromStoredTheme(preset, null), preset);
    assert.equal(fromStoredTheme(preset.toLowerCase(), "THEME_DEFAULT"), preset);
  }
  // AURORA & EMERALD with explicit accent let accent win
  assert.equal(fromStoredTheme("AURORA", "EMERALD"), "EMERALD");
  assert.equal(fromStoredTheme("EMERALD", "CRIMSON"), "RUBY");
  assert.equal(fromStoredTheme("EMERALD", "SLATE_BLUE"), "AURORA");
  assert.equal(fromStoredTheme("AURORA", "EMBER_ORANGE"), "AMBER");
  assert.equal(fromStoredTheme("AURORA", "OBSIDIAN_VIOLET"), "AMETHYST");
  // Other current presets ignore explicit accent
  assert.equal(fromStoredTheme("RUBY", "OCEAN_BLUE"), "RUBY");
  assert.equal(fromStoredTheme("AMETHYST", "CRIMSON"), "AMETHYST");
  assert.equal(fromStoredTheme("AMBER", "EMERALD"), "AMBER");
  assert.equal(fromStoredTheme("ROSE_GOLD", "CYAN"), "ROSE_GOLD");
  // Retired theme names (with and without accent)
  assert.equal(fromStoredTheme("ONYX", null), "RUBY");
  assert.equal(fromStoredTheme("GLOSSY_BLACK", null), "RUBY");
  assert.equal(fromStoredTheme("CRIMSON", null), "RUBY");
  assert.equal(fromStoredTheme("SLATE", null), "AURORA");
  assert.equal(fromStoredTheme("LIGHT_DARK_BLUE", null), "AURORA");
  assert.equal(fromStoredTheme("SAPPHIRE", null), "AURORA");
  assert.equal(fromStoredTheme("OCEAN_BLUE", null), "AURORA");
  assert.equal(fromStoredTheme("MIDNIGHT_CONSOLE", null), "AURORA");
  assert.equal(fromStoredTheme("SILVER", null), "AMETHYST");
  assert.equal(fromStoredTheme("LIGHT_GRAY", null), "AMETHYST");
  assert.equal(fromStoredTheme("OBSIDIAN_VIOLET", null), "AMETHYST");
  assert.equal(fromStoredTheme("AMBER_GOLD", null), "AMBER");
  assert.equal(fromStoredTheme("EMBER", null), "AMBER");
  assert.equal(fromStoredTheme("SUNSET", null), "AMBER");
  assert.equal(fromStoredTheme("ROSEGOLD", null), "ROSE_GOLD");
  assert.equal(fromStoredTheme("ONYX", "AMBER_GOLD"), "AMBER");
  assert.equal(fromStoredTheme("SAPPHIRE", "EMERALD"), "EMERALD");
  assert.equal(fromStoredTheme("UNKNOWN", "AURORA_MINT"), "AURORA");
  assert.equal(fromStoredTheme("UNKNOWN", null), null);

  // migrateBackgroundKey
  assert.equal(migrateBackgroundKey("crystal_onyx"), "crystal_ruby");
  assert.equal(migrateBackgroundKey("crystal_slate"), "crystal_aurora");
  assert.equal(migrateBackgroundKey("crystal_silver"), "crystal_amethyst");
  assert.equal(migrateBackgroundKey("crystal_sapphire"), "crystal_aurora");
  assert.equal(migrateBackgroundKey("crystal_ruby"), "crystal_ruby");
  assert.equal(migrateBackgroundKey("crystal_rosegold"), "crystal_rosegold");
  assert.equal(migrateBackgroundKey("midnight"), "midnight");
  assert.equal(migrateBackgroundKey("aurora"), "aurora");
  assert.equal(migrateBackgroundKey("https://example.invalid/custom.webp"), "https://example.invalid/custom.webp");
  assert.equal(migrateBackgroundKey(null), null);
  assert.equal(migrateBackgroundKey(""), "");
}
console.log("themes fix T1-T2 tests passed (1/1)");

// =========================================================================
// Batch 3 Part A (Step 13): Automatic skip segments, chapters, IntroDB, memory
// =========================================================================
{
  // Chapter title classification EN & AR (bare "شارة" / "تتر" = INTRO)
  assert.equal(classifyChapterTitle("Previously on Demo Show"), "RECAP");
  assert.equal(classifyChapterTitle("ملخص الحلقة السابقة"), "RECAP");
  assert.equal(classifyChapterTitle("Opening Credits"), "INTRO");
  assert.equal(classifyChapterTitle("OP 1"), "INTRO");
  assert.equal(classifyChapterTitle("شارة"), "INTRO");
  assert.equal(classifyChapterTitle("تتر"), "INTRO");
  assert.equal(classifyChapterTitle("شارة البداية"), "INTRO");
  assert.equal(classifyChapterTitle("تتر النهاية"), "OUTRO");
  assert.equal(classifyChapterTitle("End Credits"), "OUTRO");
  assert.equal(classifyChapterTitle("ED"), "OUTRO");
  assert.equal(classifyChapterTitle("Chapter 01"), null);

  // Sibling borrowing (max 3 candidates, 2 within ±3s, intro only)
  assert.deepEqual(siblingEpisodeCandidates(5), [4, 6, 1]);
  assert.deepEqual(siblingEpisodeCandidates(1), [2, 3]);
  assert.equal(computeBorrowedIntro([[30_000, 90_000]]), null);
  assert.equal(computeBorrowedIntro([[30_000, 90_000], [34_000, 90_000]]), null);
  assert.deepEqual(
    computeBorrowedIntro([[30_000, 90_000], [32_000, 91_500], [100_000, 160_000]]),
    [31_000, 90_750]
  );

  // Priority order: saved per-episode/series > chapters > IntroDB > fallback outro
  const dur = 24 * 60 * 1000;
  const chSegs = classifyChaptersToSegments([
    { startMs: 0, endMs: 25_000, title: "Recap" },
    { startMs: 25_000, endMs: 85_000, title: "Intro" },
    { startMs: 1_380_000, endMs: dur, title: "Credits" },
  ]);
  const dbSegs = {
    recapStartMs: 0,
    recapEndMs: 20_000,
    introStartMs: 40_000,
    introEndMs: 90_000,
    outroStartMs: 1_350_000,
    outroEndMs: dur,
    isFallbackOutro: false,
    noRecap: false,
    noIntro: false,
    noOutro: false,
  };
  const resolved1 = resolveEffectiveSegments({
    chapterSegments: chSegs,
    introDbSegments: dbSegs,
    mediaType: "series",
    durationMs: dur,
    episodeIntroTimings: { introStartMs: 15_000, introEndMs: 75_000 },
    hasNextEpisode: true,
  });
  assert.equal(resolved1.introStartMs, 15_000, "saved episode timing beats chapters");
  assert.equal(resolved1.recapEndMs, 25_000, "chapters beat IntroDB");
  assert.equal(resolved1.outroStartMs, 1_380_000, "chapters outro beats IntroDB");

  // Suppression flags suppress IntroDB AND fallback outro
  const suppressed = resolveEffectiveSegments({
    chapterSegments: null,
    introDbSegments: { ...dbSegs, noRecap: true, noIntro: true, noOutro: true },
    mediaType: "series",
    durationMs: dur,
    hasNextEpisode: true,
  });
  assert.equal(suppressed.recapStartMs, null);
  assert.equal(suppressed.introStartMs, null);
  assert.equal(suppressed.outroStartMs, null, "no_outro suppresses fallback outro");

  // Fallback outro when no real outro and no_outro == false
  const fallback = resolveEffectiveSegments({
    chapterSegments: null,
    introDbSegments: null,
    mediaType: "series",
    durationMs: dur,
    hasNextEpisode: true,
  });
  assert.equal(fallback.isFallbackOutro, true);
  assert.ok(fallback.outroStartMs != null && fallback.outroStartMs > 0);

  // Markers & seek EOF guard
  const fracs = computeSegmentMarkerFractions(dur, resolved1, [
    { startMs: 0, endMs: 25_000, title: "Previously" },
    { startMs: 600_000, endMs: 900_000, title: "Act Two" },
  ]);
  assert.ok(fracs.length >= 3);
  assert.equal(resolveChapterOrSegmentDisplay(650_000, resolved1, [{ startMs: 600_000, endMs: 900_000, title: "Act Two" }])?.customChapterName, "Act Two");
  assert.equal(computeSkipSeekTarget(dur + 5_000, dur), dur - 2_000);

  // Per-series skip memory store helper (local-only, normalized key)
  const store = upsertSeriesSkipTimings({}, episodeIntroStorageKey("TT0000001:1:1"), { introStartMs: 10_000, introEndMs: 60_000 });
  assert.equal(store["intro-episode/tt0000001:1:1"]?.introEndMs, 60_000);
}
console.log("skipSegments Part A tests passed (1/1)");

// =========================================================================
// Batch 3 Part B (Step 14): Countdown, Still Watching, Pause Screen, Layered Esc
// =========================================================================
{
  // Countdown trigger & auto-trigger
  const t1 = onStillWatchingEpisodeTransition({
    currentConsecutiveAutoPlays: 0,
    isAutoPlay: true,
    enabled: true,
    threshold: 3,
  });
  assert.deepEqual(t1, { nextConsecutiveAutoPlays: 1, shouldPauseAndPrompt: false });
  const t2 = onStillWatchingEpisodeTransition({
    currentConsecutiveAutoPlays: 1,
    isAutoPlay: true,
    enabled: true,
    threshold: 3,
  });
  assert.deepEqual(t2, { nextConsecutiveAutoPlays: 2, shouldPauseAndPrompt: false });
  const t3 = onStillWatchingEpisodeTransition({
    currentConsecutiveAutoPlays: 2,
    isAutoPlay: true,
    enabled: true,
    threshold: 3,
  });
  assert.deepEqual(t3, { nextConsecutiveAutoPlays: 0, shouldPauseAndPrompt: true });
  // Manual episode switch resets counter
  const manual = onStillWatchingEpisodeTransition({
    currentConsecutiveAutoPlays: 2,
    isAutoPlay: false,
    enabled: true,
    threshold: 3,
  });
  assert.deepEqual(manual, { nextConsecutiveAutoPlays: 0, shouldPauseAndPrompt: false });

  // Pause screen keyed strictly on userPaused + hidden HUD
  assert.equal(
    shouldShowPauseScreen({
      userPaused: true,
      controlsVisible: false,
      anyModalOpen: false,
      seasonCompleteOpen: false,
      hasDuration: true,
      hasError: false,
    }),
    true
  );
  assert.equal(
    shouldShowPauseScreen({
      userPaused: false, // seeking / buffering must NEVER flash pause screen
      controlsVisible: false,
      anyModalOpen: false,
      seasonCompleteOpen: false,
      hasDuration: true,
      hasError: false,
    }),
    false
  );

  // Layered Esc order & 2.5s double-press window
  assert.equal(
    resolveBackAction({ showEpisodes: true, showAudioDialog: true, controlsVisible: true }, null, 1000),
    "CLOSE_EPISODES"
  );
  assert.equal(
    resolveBackAction({ isSeekPreviewActive: true, showAudioDialog: true, controlsVisible: true }, null, 1000),
    "CANCEL_SEEK_PREVIEW"
  );
  assert.equal(
    resolveBackAction({ showStillWatchingDialog: true, controlsVisible: true }, null, 1000),
    "EXIT_FROM_STILL_WATCHING"
  );
  assert.equal(
    resolveBackAction({ showSubtitleDialog: true, controlsVisible: true }, null, 1000),
    "CLOSE_SUBTITLES"
  );
  assert.equal(
    resolveBackAction({ hasErrorOverlay: true, controlsVisible: true }, null, 1000),
    "EXIT_PLAYER"
  );
  assert.equal(
    resolveBackAction({ showPlaybackInfo: true, controlsVisible: true }, null, 1000),
    "CLOSE_PLAYBACK_INFO"
  );
  assert.equal(resolveBackAction({ controlsVisible: true }, null, 1000), "HIDE_CONTROLS");
  assert.equal(resolveBackAction({}, null, 1000), "SHOW_EXIT_CONFIRM_PROMPT");
  assert.equal(resolveBackAction({}, 1000, 1000 + EXIT_CONFIRM_WINDOW_MS), "EXIT_PLAYER");
  assert.equal(
    resolveBackAction({}, 1000, 1000 + EXIT_CONFIRM_WINDOW_MS + 1),
    "SHOW_EXIT_CONFIRM_PROMPT"
  );
}
console.log("playerPolicy Part B tests passed (1/1)");

// =========================================================================
// Batch 3 Part C: In-player episodes panel & EpisodeChoiceGate
// =========================================================================
{
  const eps = [
    { id: "ep2", season: 1, episode: 2 },
    { id: "ep1", season: 1, episode: 1 },
    { id: "ep1", season: 1, episode: 1 },
    { id: "ep3", season: 2, episode: 1 },
  ];
  assert.equal(visibleEpisodesPanel("movie", eps), false);
  assert.equal(visibleEpisodesPanel("series", [eps[0]]), false);
  assert.equal(visibleEpisodesPanel("series", eps), true);
  assert.deepEqual(
    orderedPlayerEpisodes(eps).map((e) => e.id),
    ["ep1", "ep2", "ep3"]
  );

  // Stale async episode choice is ignored
  const gate = new EpisodeChoiceGate();
  const ticketA = gate.advance();
  const ticketB = gate.advance();
  assert.equal(gate.accepts(ticketA, "ep1", "ep1"), false, "stale ticket must be rejected");
  assert.equal(gate.accepts(ticketB, "ep1", "ep1"), true, "latest ticket accepted");
  assert.equal(gate.accepts(ticketB, "ep1", "ep2"), false, "mismatched active stream rejected");

  // Failed resolve keeps current session on MANUAL/COUNTDOWN; closes only on ENDED
  assert.equal(closeOnEpisodeSwitchFailure("MANUAL"), false);
  assert.equal(closeOnEpisodeSwitchFailure("COUNTDOWN"), false);
  assert.equal(closeOnEpisodeSwitchFailure("ENDED"), true);
}
console.log("playerEpisodes Part C tests passed (1/1)");

// =========================================================================
// Batch 4 Part A: Instant search session coordinator & Arabic normalization
// =========================================================================
{
  // Arabic normalization & fallback query
  assert.equal(normalizeArabic("أَحْمَد الإسكندرية"), "احمد الاسكندريه");
  assert.equal(normalizeArabic("مُحَمَّد عيسى"), "محمد عيسي");
  assert.equal(normalizedArabicFallbackQuery("Inception"), null);
  assert.equal(normalizedArabicFallbackQuery("احمد"), null);
  assert.equal(normalizedArabicFallbackQuery("أحمد"), "احمد");

  // shouldQueryAddons gating
  assert.equal(shouldQueryAddons("a", true), false);
  assert.equal(shouldQueryAddons("a", false), true);
  assert.equal(shouldQueryAddons("ab", true), true);

  // Ranking: prefix -> word-prefix -> rest (Arabic normalized)
  const ranked = rankAndMergeSearchItems(
    [],
    [
      { id: "1", mediaType: "movie", title: "The Dark Knight" },
      { id: "2", mediaType: "movie", title: "My Darkness" },
      { id: "3", mediaType: "movie", title: "Dark City" },
    ],
    "dark",
    false
  );
  assert.deepEqual(
    ranked.map((r) => r.id),
    ["3", "1", "2"]
  );

  // Ticket cancellation, no "No results" before completion, cache only on full success
  const s = new SearchSessionState("p1|a1");
  const t1 = s.beginQuery("dem");
  assert.equal(shouldShowSearchNoResults(s.snapshot()), false);
  const t2 = s.beginQuery("demo");
  // Stale t1 finish is ignored
  assert.equal(
    s.finishQuery({
      ticket: t1.ticket,
      contextKey: t1.contextKey,
      trimmed: "dem",
      items: [{ id: "old", mediaType: "movie", title: "Old" }],
      anySourceSucceeded: true,
      anySourceFailed: false,
    }),
    false
  );
  // Partial failure succeeds visually but is NOT cached
  assert.equal(
    s.finishQuery({
      ticket: t2.ticket,
      contextKey: t2.contextKey,
      trimmed: "demo",
      items: [{ id: "new", mediaType: "movie", title: "Demo Show" }],
      anySourceSucceeded: true,
      anySourceFailed: true,
    }),
    true
  );
  assert.equal(s.hasCached("demo"), false, "partial failure must never be cached");
  // Full success IS cached; cleared on context change
  const t3 = s.beginQuery("demo2");
  s.finishQuery({
    ticket: t3.ticket,
    contextKey: t3.contextKey,
    trimmed: "demo2",
    items: [],
    anySourceSucceeded: true,
    anySourceFailed: false,
  });
  assert.equal(shouldShowSearchNoResults(s.snapshot()), true);
  assert.equal(s.hasCached("demo2"), true);
  s.onContextChanged("p2|a1");
  assert.equal(s.hasCached("demo2"), false, "cache must clear on profile/account/addon change");

  // LRU cache cap = 20
  const lru = new SearchQueryCache(MAX_CACHED_QUERIES);
  for (let i = 0; i < 25; i++) lru.set(`q${i}`, []);
  assert.equal(lru.size, 20);
  assert.equal(lru.get("q0"), null);
  assert.notEqual(lru.get("q24"), null);
}
console.log("searchSession Part A tests passed (1/1)");

// =========================================================================
// Batch 4 Part B: Discover tab policy, Year/Language, paging, TMDB gating
// =========================================================================
{
  // TMDB gating: zero usable addon catalogs -> EMPTY map (no TMDB-only Discover!)
  assert.deepEqual(buildCatalogsByType([], true), {});

  // Usable addon + TMDB gating
  const addonA = {
    id: "a1",
    name: "Demo Addon",
    manifestUrl: "https://a1.example.invalid/manifest.json",
    enabled: true,
    priority: 0,
    catalogs: [
      {
        id: "pop",
        mediaType: "movie",
        name: "Popular",
        extra: [
          { name: "genre", isRequired: false, options: ["Drama", "Anime"] },
          { name: "skip", isRequired: false },
        ],
      },
    ],
  };
  const byType = buildCatalogsByType([addonA], true);
  assert.ok(TYPE_MOVIES in byType && TYPE_ANIME in byType);
  assert.equal(needsLanguageToLoad(byType, { typeKey: TYPE_MOVIES, selectedAddonKey: null, selectedGenre: null, selectedLanguage: null, selectedYear: null }), false);
  // TMDB-only type requires language
  assert.equal(
    needsLanguageToLoad(
      { movie: byType.movie.filter((e) => e.isTmdb) },
      { typeKey: "movie", selectedAddonKey: null, selectedGenre: null, selectedLanguage: null, selectedYear: null }
    ),
    true
  );

  // Year buckets & matching
  const yOpts = discoverYearOptions(2026);
  assert.ok(yOpts.includes("2026") && yOpts.includes("2020") && yOpts.includes("2010s") && yOpts.includes("1980s") && yOpts.includes("before_1980"));
  assert.deepEqual(discoverYearRange("2010s"), [2010, 2019]);
  assert.deepEqual(discoverYearRange("before_1980"), [null, 1979]);
  assert.equal(discoverYearMatches({ id: "1", mediaType: "movie", title: "X", year: "2015" }, "2010s"), true);
  assert.equal(discoverYearMatches({ id: "2", mediaType: "movie", title: "Y", year: "1975" }, "before_1980"), true);
  assert.equal(discoverYearMatches({ id: "3", mediaType: "movie", title: "Z", year: "2022" }, "2010s"), false);

  // Cross-ID & title+year dedupe
  const seen = new Set();
  assert.equal(discoverIdentityAdd({ id: "tt0000001", mediaType: "movie", title: "Demo Film", year: "2024", imdbId: "tt0000001" }, seen), true);
  assert.equal(discoverIdentityAdd({ id: "tmdb:movie:99", mediaType: "movie", title: "Demo Film", year: "2024", imdbId: "tt0000001" }, seen), false, "same imdbId deduped");
  assert.equal(discoverIdentityAdd({ id: "alt:2", mediaType: "movie", title: "Demo Film!", year: "2024" }, seen), false, "same title+year deduped");

  // Turn-order interleaving & cap = 600 & empty-page limits (3 vs 6 for addon year)
  const slots = createDiscoverSlots(byType.movie);
  slots[0].buffer = [
    { id: "a", mediaType: "movie", title: "A" },
    { id: "b", mediaType: "movie", title: "B" },
    { id: "c", mediaType: "movie", title: "C" },
    { id: "d", mediaType: "movie", title: "D" },
    { id: "e", mediaType: "movie", title: "E" },
  ];
  slots[1].buffer = [
    { id: "x", mediaType: "movie", title: "X" },
    { id: "y", mediaType: "movie", title: "Y" },
  ];
  const drained = drainSlotsTurnOrder(slots, 0, 10, 0, 2);
  assert.deepEqual(drained.items.map((i) => i.id), ["a", "b", "x", "y", "c", "d", "e"]);
  const capped = drainSlotsTurnOrder(slots, 0, 10, MAX_ITEMS_PER_CHOICE - 1, 2);
  assert.equal(capped.items.length, 0);
  assert.equal(emptyPageLimitForSlot(byType.movie[0], "2024"), MAX_CONSECUTIVE_EMPTY_YEAR_PAGES);
  assert.equal(emptyPageLimitForSlot(byType.movie[0], null), MAX_CONSECUTIVE_EMPTY_FILTERED_PAGES);
  assert.equal(emptyPageLimitForSlot(byType.movie.find((e) => e.isTmdb), "2024"), MAX_CONSECUTIVE_EMPTY_FILTERED_PAGES);

  // Per-profile choice persistence & legacy migration
  const fakeMap = new Map();
  const fakeStore = { getItem: (k) => fakeMap.get(k) ?? null, setItem: (k, v) => fakeMap.set(k, v) };
  saveDiscoverChoice("p1", { typeKey: TYPE_MOVIES, addonKey: "removed_addon", genre: "Drama", year: "2024", catalogKey: "old" }, fakeStore);
  const loadedChoice = loadDiscoverChoice("p1", fakeStore);
  const resolvedSel = resolveInitialDiscoverSelection(byType, loadedChoice, 2026, "en");
  assert.equal(resolvedSel?.selectedAddonKey, null, "removed addon resets to All");
  assert.equal(resolvedSel?.selectedGenre, "Drama");
  assert.equal(resolvedSel?.selectedYear, "2024");
  assert.equal(loadDiscoverChoice("p2", fakeStore), null, "choices stay isolated per profile");
}
console.log("discoverPolicy Part B tests passed (1/1)");

// =========================================================================
// Batch 4 Part C: OutTodayEpisodes / New-episode badges
// =========================================================================
{
  const today = "2026-12-20";
  const watched = new Set(["tt0000001:1:1"]);
  // Air date inside [today - 7d, today] & strictly after furthest -> TRUE
  assert.equal(
    isNewEpisodeInWindow({
      episodeId: "tt0000001:1:2",
      season: 1,
      episode: 2,
      airDate: "2026-12-18",
      watchedEpisodeIds: watched,
      todayIso: today,
      furthestReached: [1, 1],
    }),
    true
  );
  // 8 days old -> EXPIRED
  assert.equal(
    isNewEpisodeInWindow({
      episodeId: "tt0000001:1:2",
      season: 1,
      episode: 2,
      airDate: "2026-12-12",
      watchedEpisodeIds: watched,
      todayIso: today,
      furthestReached: [1, 1],
    }),
    false
  );
  // Future air date -> NEVER counts
  assert.equal(
    isNewEpisodeInWindow({
      episodeId: "tt0000001:1:3",
      season: 1,
      episode: 3,
      airDate: "2026-12-25",
      watchedEpisodeIds: watched,
      todayIso: today,
      furthestReached: [1, 1],
    }),
    false
  );
  // At or before furthest reached -> NEVER counts
  assert.equal(
    isNewEpisodeInWindow({
      episodeId: "tt0000001:1:2",
      season: 1,
      episode: 2,
      airDate: "2026-12-20",
      watchedEpisodeIds: new Set(),
      todayIso: today,
      furthestReached: [1, 2],
    }),
    false
  );
  // Badge map & followed cap
  const entry = findOutTodayEpisode({
    seriesId: "tt0000001",
    seriesTitle: "Demo Show",
    posterUrl: null,
    backdropUrl: null,
    episodes: [
      { id: "tt0000001:1:1", season: 1, episode: 1, title: "Pilot", airDate: "2026-12-01" },
      { id: "tt0000001:1:2", season: 1, episode: 2, title: "Ep 2", airDate: "2026-12-19" },
    ],
    watchedEpisodeIds: watched,
    todayIso: today,
    furthestReached: [1, 1],
  });
  assert.equal(entry?.episodeCode, "S1 E2");
  const badges = buildNewEpisodeBadgeMap({
    progressRows: [
      {
        profileId: "main",
        contentId: "tt0000001:1:1",
        mediaType: "series",
        title: "Demo Show",
        posterUrl: null,
        backdropUrl: null,
        positionMs: 1000,
        durationMs: 1000,
        episodeId: "tt0000001:1:1",
        episodeLabel: "S1E1",
        updatedAt: Date.now(),
      },
    ],
    outTodayEntries: entry ? [entry] : [],
    watchedEpisodeIds: watched,
    todayIso: today,
  });
  assert.equal(badges.get("tt0000001"), "S1 E2");
  assert.ok(collectFollowedSeriesIds({ progressRows: [] }).length === 0);
}
console.log("outTodayEpisodes Part C tests passed (1/1)");

// =========================================================================
// Batch 6 Part A: GemIcons active/inactive colours & no RTL mirroring
// =========================================================================
{
  const themes = [
    { gemHi: "#FFD6DF", accent: "#FF4D6D", gemLo: "#A31432" },
    { gemHi: "#F3E3FF", accent: "#C084FC", gemLo: "#6B21A8" },
    { gemHi: "#D4FFF4", accent: "#3CE5C0", gemLo: "#117A6B" },
    { gemHi: "#FFF2C2", accent: "#F2B84B", gemLo: "#B87414" },
  ];
  for (const t of themes) {
    const active = resolveGemIconColors(true, t);
    assert.equal(active.hi, t.gemHi);
    assert.equal(active.mid, t.accent);
    assert.equal(active.lo, t.gemLo);
    const inactive = resolveGemIconColors(false, t);
    assert.equal(inactive.hi, GEM_INACTIVE_HI);
    assert.equal(inactive.mid, GEM_INACTIVE_MID);
    assert.equal(inactive.lo, GEM_INACTIVE_LO);
  }
  const src = fs.readFileSync(path.resolve("src/components/GemIcon.tsx"), "utf8");
  assert.ok(src.includes('transform: "none"'), "GemIcon must never mirror in RTL");
  assert.ok(src.includes('direction: "ltr"'), "GemIcon must keep LTR direction");
  assert.ok(!src.includes("feGaussianBlur"), "GemIcon must have no blur filter");
  assert.ok(!src.includes("drop-shadow"), "GemIcon must have no glow/shadow");
}
console.log("gemIcons Part A tests passed (1/1)");

// =========================================================================
// Batch 6 Part B: All 66 Android avatars & legacy key mapping
// =========================================================================
{
  assert.equal(PROFILE_AVATARS.length, 66);
  assert.equal(PROFILE_AVATARS.filter((a) => a.group === "animals").length, 22);
  assert.equal(PROFILE_AVATARS.filter((a) => a.group === "characters").length, 19);
  assert.equal(PROFILE_AVATARS.filter((a) => a.group === "people").length, 25);
  for (const av of PROFILE_AVATARS) {
    const diskPath = path.resolve("public", av.src.replace(/^\//, ""));
    assert.ok(fs.existsSync(diskPath), `missing avatar file: ${diskPath}`);
    assert.equal(avatarForKey(av.key)?.key, av.key);
  }
  // Former legacy keys that are now direct bundled avatars
  assert.equal(avatarForKey("panda")?.key, "panda");
  assert.equal(avatarForKey("ninja")?.key, "ninja");
  assert.equal(avatarForKey("gamer")?.key, "gamer");
  // Every legacy alias resolves to a real avatar
  for (const [legacy, target] of Object.entries(LEGACY_AVATAR_KEY_MAP)) {
    assert.equal(avatarForKey(legacy)?.key, target, `legacy key ${legacy} -> ${target}`);
  }
}
console.log("avatars Part B tests passed (1/1)");

// =========================================================================
// Batch 6 Part C: 9 AppLanguages, System fallback, RTL, keys & placeholders
// =========================================================================
{
  assert.equal(APP_LANGUAGES.length, 9);
  assert.equal(resolveEffectiveLang("system", "ja-JP"), "en");
  assert.equal(resolveEffectiveLang("system", "fr-FR"), "fr");
  assert.equal(resolveEffectiveLang("system", "pt-BR"), "pt");
  assert.equal(resolveEffectiveLang("system", "ar-IQ"), "ar");
  assert.equal(isRtlLang("ar"), true);
  assert.equal(isRtlLang("system", "ar-SA"), true);
  for (const code of ["en", "fr", "es", "de", "tr", "ru", "pt"]) {
    assert.equal(isRtlLang(code), false, `${code} must be LTR`);
  }
  const enKeys = Object.keys(STRINGS.en);
  const ph = (s) => (s.match(/\{[a-zA-Z0-9_]+\}|%[0-9$]*[sd]/g) ?? []).sort().join(",");
  for (const lang of ["ar", "en", "fr", "es", "de", "tr", "ru", "pt"]) {
    const tbl = STRINGS[lang];
    for (const k of enKeys) {
      if (typeof STRINGS.en[k] === "object" && STRINGS.en[k] !== null) {
        assert.equal(typeof tbl[k], "object", `missing object key ${lang}.${k}`);
        for (const sub of Object.keys(STRINGS.en[k])) {
          assert.equal(typeof tbl[k][sub], "string", `missing nested key ${lang}.${k}.${sub}`);
          assert.ok(tbl[k][sub].length > 0, `empty nested key ${lang}.${k}.${sub}`);
        }
        continue;
      }
      assert.equal(typeof tbl[k], "string", `missing key ${lang}.${k}`);
      assert.ok(tbl[k].length > 0, `empty key ${lang}.${k}`);
      assert.equal(ph(tbl[k]), ph(STRINGS.en[k]), `placeholder mismatch in ${lang}.${k}`);
    }
  }
}
console.log("i18n Part C tests passed (1/1)");

// =========================================================================
// Fix I1–I4: Sidebar centering CSS, bundled Ruby icon, 8 AppIcon options
// =========================================================================
{
  // I1: CSS uses flexible centering spacers + min-height: 0 + overflow-y: auto + pinned profile card
  const css = fs.readFileSync(path.resolve("src/styles/quern.css"), "utf8");
  assert.ok(css.includes(".q-rail-nav::before"), "nav centering spacer ::before");
  assert.ok(css.includes(".q-rail-nav::after"), "nav centering spacer ::after");
  assert.ok(css.includes("overflow-y: auto;"), "nav scrolls cleanly on short 600px windows");
  assert.ok(css.includes("flex-shrink: 0;\n  margin-top: 12px;") || css.includes("flex-shrink: 0;\r\n  margin-top: 12px;"), "profile card stays pinned");
  // S1-S3: Bigger sidebar icon sizes & collapsed rail width/button geometry
  assert.ok(css.includes("width: 80px;"), "collapsed rail widened to 80px");
  assert.ok(css.includes("min-height: 48px;"), "rail buttons are at least 48px tall");
  assert.ok(css.includes(".q-rail.collapsed .q-rail-item"), "collapsed rail centers 48x48 button");
  const navTsx = fs.readFileSync(path.resolve("src/components/NavRail.tsx"), "utf8");
  assert.ok(navTsx.includes("NAV_ICON_SIZE_TOPBAR = 20"), "top bar icon size 20px");
  assert.ok(navTsx.includes("NAV_ICON_SIZE_EXPANDED = 26"), "expanded rail icon size 26px");
  assert.ok(navTsx.includes("NAV_ICON_SIZE_COLLAPSED = 28"), "collapsed rail icon size 28px");
  const settingsTsx = fs.readFileSync(path.resolve("src/components/SettingsView.tsx"), "utf8");
  assert.ok(settingsTsx.includes('<GemIcon name={iconName} active={section === id} theme={state.theme} size={22} />'), "settings rail icon size 22px");

  // I2/I3/I4: All 8 Android options exist in exact order, assets present, unknown falls back to AMOLED (Ruby)
  assert.equal(APP_ICON_OPTIONS.length, 8);
  assert.equal(DEFAULT_APP_ICON, "AMOLED");
  assert.equal(
    APP_ICON_OPTIONS.map((o) => o.key).join(","),
    "SLATE_BLUE,LIGHT_GRAY,AMOLED,OCEAN_BLUE,AURORA_GRADIENT,SUNSET_GRADIENT,EMERALD,ROSE_GOLD"
  );
  assert.equal(resolveAppIconOption("UNKNOWN_LEGACY"), "AMOLED");
  assert.equal(resolveAppIconOption(null), "AMOLED");
  assert.equal(resolveAppIconOption("emerald"), "EMERALD");
  assert.equal(getAppIconDef("AMOLED").labelEn, "Ruby");
  assert.equal(getAppIconDef("LIGHT_GRAY").labelEn, "Amethyst");
  assert.equal(getAppIconDef("OCEAN_BLUE").labelEn, "Topaz");
  for (const opt of APP_ICON_OPTIONS) {
    assert.ok(fs.existsSync(path.resolve("public", opt.foreground.replace(/^\//, ""))), `missing fg ${opt.foreground}`);
    assert.ok(fs.existsSync(path.resolve("public", opt.background.replace(/^\//, ""))), `missing bg ${opt.background}`);
    assert.ok(!("banner" in opt), `unexpected banner field on ${opt.key}`);
    assert.ok(fs.existsSync(path.resolve(`src-tauri/icons/runtime/${opt.variant}.rgba`)), `missing runtime rgba ${opt.variant}`);
  }
  assert.ok(fs.existsSync(path.resolve("src-tauri/icons/icon.ico")), "bundled icon.ico missing");
  // About card: logo present and no non-comment "1.12.0" string anywhere in src/
  assert.ok(fs.existsSync(path.resolve("public/shadow_studio_logo.png")), "studio logo missing");
  const walkSrc = (dir) => {
    let out = [];
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) out = out.concat(walkSrc(full));
      else if (/\.(ts|tsx)$/.test(ent.name)) out.push(full);
    }
    return out;
  };
  for (const file of walkSrc(path.resolve("src"))) {
    const text = fs.readFileSync(file, "utf8");
    const stripped = text
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    assert.ok(!stripped.includes("1.12.0"), `leftover non-comment 1.12.0 in ${file}`);
  }
}
console.log("sidebar & appIcons Fix I1-I4 tests passed (1/1)");

// --- Step 16: updatePolicy tests ---
{
  const blocks = parseReleaseNotesMarkdown(
    "## Highlights\n- Added **in-app updates** with [notes](https://example.com/r)\n1. Safe installer launch\nPlain paragraph"
  );
  assert.equal(blocks.length, 4);
  assert.equal(blocks[0].kind, "heading");
  assert.equal(blocks[0].text, "Highlights");
  assert.equal(blocks[1].kind, "bullet");
  assert.equal(blocks[1].text, "Added in-app updates with notes");
  assert.ok(blocks[1].spans.some((s) => s.bold && s.text === "in-app updates"));
  assert.equal(blocks[2].kind, "bullet");
  assert.equal(blocks[2].text, "Safe installer launch");
  assert.equal(blocks[3].kind, "paragraph");

  const truncated = parseReleaseNotesMarkdown("- First line\n- Second very long line", 14);
  assert.equal(truncated.length, 2);
  assert.ok(truncated[1].text.endsWith("…"));

  const multi = parseReleaseEntries([
    { version: "1.2.0", publishedDateText: "2026-12-20", releaseNotes: "- Beta item", isPrerelease: true },
    { version: "1.1.0", publishedDateText: "2026-12-10", releaseNotes: "- Stable item", isPrerelease: false },
  ]);
  assert.equal(multi.length, 2);
  assert.equal(multi[0].version, "1.2.0");
  assert.equal(multi[0].isPrerelease, true);
  assert.equal(multi[1].version, "1.1.0");

  assert.equal(formatUpdateBytes(0), "0.0 MB");
  assert.equal(formatUpdateBytes(5 * 1024 * 1024), "5.0 MB");

  assert.equal(shouldShowUpdateDot(DEFAULT_UPDATE_STATE), false);
  assert.equal(shouldShowHomeUpdateBanner(DEFAULT_UPDATE_STATE), false);

  const withUpdate = {
    ...DEFAULT_UPDATE_STATE,
    available: {
      version: "1.1.0",
      tagName: "v1.1.0",
      publishedAtIso: "2026-12-10T00:00:00Z",
      publishedDateText: "2026-12-10",
      releaseNotes: "- Fallback note",
      assetName: "Quern-Windows-v1.1.0-setup.exe",
      downloadUrl: "https://github.com/ShadowStudioApps/Quern-Windows/releases/download/v1.1.0/Quern-Windows-v1.1.0-setup.exe",
      assetSizeBytes: 1024,
      isPrerelease: false,
      newerReleases: [],
    },
  };
  assert.equal(shouldShowUpdateDot(withUpdate), true);
  assert.equal(shouldShowHomeUpdateBanner(withUpdate), true);
  assert.equal(shouldShowHomeUpdateBanner({ ...withUpdate, dismissedVersion: "1.1.0" }), false);
  assert.equal(shouldShowUpdateDot({ ...withUpdate, dismissedVersion: "1.1.0" }), true);
  assert.equal(shouldShowHomeUpdateBanner({ ...withUpdate, dismissedVersion: "1.0.9" }), true);

  const fallbackEntries = getUpdateEntriesForDialog(withUpdate.available);
  assert.equal(fallbackEntries.length, 1);
  assert.equal(fallbackEntries[0].releaseNotes, "- Fallback note");
}
console.log("updatePolicy Step 16 tests passed (1/1)");

// --- Preferred Audio Language (Android parity) tests ---
{
  assert.equal(AUDIO_LANGUAGE_OPTIONS.length, 10);
  assert.equal(DEFAULT_AUDIO_LANGUAGE, "ORIGINAL");
  assert.equal(
    AUDIO_LANGUAGE_OPTIONS.map((o) => o.id).join(","),
    "ORIGINAL,ARABIC,ENGLISH,FRENCH,SPANISH,GERMAN,TURKISH,JAPANESE,RUSSIAN,PORTUGUESE"
  );
  assert.equal(resolveAudioLanguage("arabic"), "ARABIC");
  assert.equal(resolveAudioLanguage("jpn"), "JAPANESE");
  assert.equal(resolveAudioLanguage("deu"), "GERMAN");
  assert.equal(resolveAudioLanguage("pt-BR"), "PORTUGUESE");
  assert.equal(resolveAudioLanguage("UNKNOWN"), "ORIGINAL");
  assert.equal(resolveAudioLanguage(undefined), "ORIGINAL");
  assert.equal(audioLanguageIsoCode("ORIGINAL"), "");
  assert.equal(audioLanguageIsoCode("JAPANESE"), "ja");

  // ISO 639-1 and 639-2 alias expansion
  assert.ok(expandIsoLanguageCodes("ar").includes("ara"));
  assert.ok(expandIsoLanguageCodes("en").includes("eng"));
  assert.ok(expandIsoLanguageCodes("fr").includes("fre") && expandIsoLanguageCodes("fr").includes("fra"));
  assert.ok(expandIsoLanguageCodes("de").includes("ger") && expandIsoLanguageCodes("de").includes("deu"));
  assert.ok(expandIsoLanguageCodes("ja").includes("jpn"));
  assert.ok(expandIsoLanguageCodes("pt").includes("por"));

  const tracks = [
    { id: 1, lang: "eng", label: "Standard Stereo · AAC" },
    { id: 2, lang: "fra", label: "Français 5.1 · AC3" },
    { id: 3, lang: "ara", label: "Arabic Dub · AAC" },
    { id: 4, lang: "deu", label: "Deutsch · EAC3" },
    { id: 5, lang: "jpn", label: "日本語 · FLAC" },
    { id: 6, lang: "pt-BR", label: "Português (Brasil) · AAC" },
  ];

  // ISO 639-1 / 639-2 matching & region tags
  assert.equal(matchTrackByLanguageCode(tracks, "ARABIC")?.id, 3);
  assert.equal(matchTrackByLanguageCode(tracks, "ar")?.id, 3);
  assert.equal(matchTrackByLanguageCode(tracks, "fr")?.id, 2);
  assert.equal(matchTrackByLanguageCode(tracks, "fre")?.id, 2);
  assert.equal(matchTrackByLanguageCode(tracks, "de")?.id, 4);
  assert.equal(matchTrackByLanguageCode(tracks, "ger")?.id, 4);
  assert.equal(matchTrackByLanguageCode(tracks, "ja")?.id, 5);
  assert.equal(matchTrackByLanguageCode(tracks, "pt")?.id, 6);

  // Guard against loose 2-letter substring false matches ("ar" must not match "Standard", "en" must not match "French")
  const tricky = [
    { id: 10, lang: "", label: "Standard Track" },
    { id: 11, lang: "", label: "French Audio" },
  ];
  assert.equal(matchTrackByLanguageCode(tricky, "ARABIC"), null);
  assert.equal(matchTrackByLanguageCode(tricky, "ENGLISH"), null);
  assert.equal(matchTrackByLanguageCode(tricky, "FRENCH")?.id, 11);

  // Priority: per-series choice > global setting > ORIGINAL/default (null)
  assert.equal(
    resolvePreferredAudioTrack(
      tracks,
      { audioLanguage: "fr", audioLabel: null, updatedAt: 1 },
      "ARABIC"
    )?.id,
    2
  );
  assert.equal(
    resolvePreferredAudioTrack(
      tracks,
      { audioLanguage: null, audioLabel: "Deutsch · EAC3", updatedAt: 1 },
      "ARABIC"
    )?.id,
    4
  );
  // No series pref -> global applies
  assert.equal(resolvePreferredAudioTrack(tracks, null, "ARABIC")?.id, 3);
  // No series pref + ORIGINAL -> null (keep default)
  assert.equal(resolvePreferredAudioTrack(tracks, null, "ORIGINAL"), null);
  // Global language missing from stream -> null (keep default)
  assert.equal(resolvePreferredAudioTrack(tracks, null, "RUSSIAN"), null);
  // Series pref doesn't match stream -> falls back to global setting
  assert.equal(
    resolvePreferredAudioTrack(
      tracks,
      { audioLanguage: "rus", audioLabel: null, updatedAt: 1 },
      "JAPANESE"
    )?.id,
    5
  );
}
console.log("audioLanguage parity tests passed (1/1)");

// --- Feature 2: keyboard shortcuts policy tests ---
{
  // No duplicate/conflicting bindings in the same scope
  const conflicts = findShortcutConflicts(SHORTCUT_GROUPS);
  assert.deepEqual(conflicts, [], `unexpected shortcut conflicts: ${conflicts.join(", ")}`);

  // Groups cover Player, Navigation, App
  assert.deepEqual(
    SHORTCUT_GROUPS.map((g) => g.id),
    ["player", "navigation", "app"]
  );

  // Text-input guard
  assert.equal(isTextInputTarget({ tagName: "INPUT" }), true);
  assert.equal(isTextInputTarget({ tagName: "textarea" }), true);
  assert.equal(isTextInputTarget({ tagName: "SELECT" }), true);
  assert.equal(isTextInputTarget({ tagName: "DIV", isContentEditable: true }), true);
  assert.equal(isTextInputTarget({ tagName: "DIV" }), false);
  assert.equal(isTextInputTarget(null), false);

  // Player shortcuts (existing + new)
  assert.equal(resolvePlayerShortcut({ key: " " }), "TOGGLE_PLAY");
  assert.equal(resolvePlayerShortcut({ key: "k" }), "TOGGLE_PLAY");
  assert.equal(resolvePlayerShortcut({ key: "K" }), "TOGGLE_PLAY");
  assert.equal(resolvePlayerShortcut({ key: "ArrowLeft" }), "SEEK_BACK");
  assert.equal(resolvePlayerShortcut({ key: "j" }), "SEEK_BACK");
  assert.equal(resolvePlayerShortcut({ key: "ArrowRight" }), "SEEK_FORWARD");
  assert.equal(resolvePlayerShortcut({ key: "l" }), "SEEK_FORWARD");
  assert.equal(resolvePlayerShortcut({ key: "ArrowUp" }), "VOL_UP");
  assert.equal(resolvePlayerShortcut({ key: "ArrowDown" }), "VOL_DOWN");
  assert.equal(resolvePlayerShortcut({ key: "m" }), "TOGGLE_MUTE");
  assert.equal(resolvePlayerShortcut({ key: "f" }), "TOGGLE_FULLSCREEN");
  assert.equal(resolvePlayerShortcut({ key: "F11" }), "TOGGLE_FULLSCREEN");
  assert.equal(resolvePlayerShortcut({ key: "c" }), "TOGGLE_SUBTITLES");
  assert.equal(resolvePlayerShortcut({ key: "v" }, { hasAudioMenu: true }), "TOGGLE_AUDIO");
  assert.equal(resolvePlayerShortcut({ key: "v" }, { hasAudioMenu: false }), null);
  assert.equal(resolvePlayerShortcut({ key: "n" }, { hasNextEpisode: true }), "NEXT_EPISODE");
  assert.equal(resolvePlayerShortcut({ key: "n" }, { hasNextEpisode: false }), null);
  assert.equal(resolvePlayerShortcut({ key: "[" }), "SPEED_DOWN");
  assert.equal(resolvePlayerShortcut({ key: "]" }), "SPEED_UP");
  assert.equal(resolvePlayerShortcut({ key: "i" }), "TOGGLE_INFO");
  assert.equal(resolvePlayerShortcut({ key: "?" }), "OPEN_SHORTCUTS");
  // Ctrl+K inside player must NOT toggle play/pause
  assert.equal(resolvePlayerShortcut({ key: "k", ctrlKey: true }), null);
  // Ignored inside text inputs
  assert.equal(resolvePlayerShortcut({ key: " " }, { target: { tagName: "INPUT" } }), null);

  // Global shortcuts
  assert.equal(resolveGlobalShortcut({ key: "k", ctrlKey: true }, { tagName: "INPUT" }), "FOCUS_SEARCH");
  assert.equal(resolveGlobalShortcut({ key: "/" }, { tagName: "DIV" }), "FOCUS_SEARCH");
  assert.equal(resolveGlobalShortcut({ key: "/" }, { tagName: "INPUT" }), null);
  assert.equal(resolveGlobalShortcut({ key: "?" }, { tagName: "DIV" }), "OPEN_SHORTCUTS");
  assert.equal(resolveGlobalShortcut({ key: "?" }, { tagName: "TEXTAREA" }), null);
  assert.equal(resolveGlobalShortcut({ key: "F11" }, { tagName: "INPUT" }), "TOGGLE_FULLSCREEN");

  // Speed stepping clamps cleanly at bounds
  assert.equal(stepPlaybackSpeed(1, 1), 1.25);
  assert.equal(stepPlaybackSpeed(1, -1), 0.75);
  assert.equal(stepPlaybackSpeed(0.5, -1), 0.5);
  assert.equal(stepPlaybackSpeed(2, 1), 2);
}
console.log("shortcuts Feature 2 tests passed (1/1)");

// --- Feature 5: deep-link parser & playback-deferral tests ---
{
  assert.deepEqual(classifyDeepLinkForUi("stremio://addon.example/manifest.json"), {
    kind: "addon_manifest",
    manifestUrl: "https://addon.example/manifest.json",
    host: "addon.example",
  });
  assert.deepEqual(classifyDeepLinkForUi("quern://addon.example/sub/manifest.json"), {
    kind: "addon_manifest",
    manifestUrl: "https://addon.example/sub/manifest.json",
    host: "addon.example",
  });
  assert.equal(classifyDeepLinkForUi("quern://link").kind, "ignored");
  assert.equal(classifyDeepLinkForUi("quern://QUERN1:abc").kind, "ignored");
  assert.equal(classifyDeepLinkForUi("stremio://addon.example/page").kind, "ignored");
  assert.equal(classifyDeepLinkForUi("http://addon.example/manifest.json").kind, "rejected");
  assert.equal(classifyDeepLinkForUi("stremio://localhost/manifest.json").kind, "rejected");
  assert.equal(classifyDeepLinkForUi("stremio://127.1/manifest.json").kind, "rejected");
  assert.equal(classifyDeepLinkForUi("stremio://0x7f.1/manifest.json").kind, "rejected");
  assert.equal(classifyDeepLinkForUi("stremio://192.168.1.10/manifest.json").kind, "rejected");
  assert.equal(classifyDeepLinkForUi("stremio://user:pass@addon.example/manifest.json").kind, "rejected");
  assert.equal(
    classifyDeepLinkForUi(`stremio://addon.example/${"x".repeat(2100)}/manifest.json`).kind,
    "rejected"
  );

  // Links arriving while playing must wait until the player closes
  const q = [{ kind: "addon_manifest", manifestUrl: "https://addon.example/manifest.json", host: "addon.example" }];
  assert.equal(pickNextDeepLinkToShow(q, true), null);
  assert.deepEqual(pickNextDeepLinkToShow(q, false), q[0]);
  assert.equal(pickNextDeepLinkToShow([], false), null);
}
console.log("deepLink Feature 5 tests passed (1/1)");
