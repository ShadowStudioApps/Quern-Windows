import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Bookmark, Search } from "lucide-react";
import { CollectionFolderModal } from "./components/CollectionFolderModal";
import { DeepLinkModal } from "./components/DeepLinkModal";
import { DetailView } from "./components/DetailView";
import { FullscreenButton } from "./components/FullscreenButton";
import {
  buildNewEpisodeBadgeMap,
  collectFollowedSeriesIds,
  computeFurthestBySeries,
  findOutTodayEpisode,
  OUT_TODAY_CACHE_TTL_MS,
  OUT_TODAY_MAX_CONCURRENT,
  OutTodayEntry,
  todayIsoUtc,
} from "./data/outTodayEpisodes";
import { DiscoverView } from "./components/DiscoverView";
import { HomeView, PosterCard } from "./components/HomeView";
import { NavRail } from "./components/NavRail";
import { SingleProfileLaunchPinGate } from "./components/PinKeypadModal";
import { ProfileBackgroundLayer } from "./components/ProfileBackground";
import { ProfilePicker } from "./components/ProfilePicker";
import { SettingsSection, SettingsView } from "./components/SettingsView";
import { ShortcutsModal } from "./components/ShortcutsModal";
import { TitleBar } from "./components/TitleBar";
import { UpdateInstallConfirmDialog, WhatsNewDialog } from "./components/UpdateDialogs";
import { VideoPlayerModal } from "./components/VideoPlayerModal";
import { WebDavBrowserModal } from "./components/WebDavBrowserModal";
import {
  continueWatchingDetailItem,
  continueWatchingTitleId,
  MANUAL_WATCHED_DURATION_MS,
  matchingSeriesProgressContentIds,
  planHomeRowBatches,
} from "./data/continueWatching";
import {
  buildNextUpProgress,
  effectiveStremioType,
  filterSeriesWatchHistory,
  isMovieWatched,
  movieMarkTargetIds,
  popDetailsBackStack,
  pushDetailsBackStack,
  resolveNextUpAfterManualMark,
  todayIsoDate,
  watchedEpisodeIdsForProfile,
  watchedMovieIdsFromRecords,
} from "./data/detailsPolicy";
import { isLastEpisodeOfSeason } from "./data/spoilerShield";
import { extractCodecTags, recordCodecStat } from "./data/honestSource";
import {
  mergeSeriesAudioPref,
  mergeSeriesPreferredAddon,
  mergeSeriesSubtitlePref,
  removeSeriesPreferencesForProfile,
  resolvePlaybackSeriesId,
  seriesPreferenceStorageKey,
} from "./data/seriesPreferences";
import {
  closeOnEpisodeSwitchFailure,
  EpisodeChoiceGate,
  EpisodeReason,
  onStillWatchingEpisodeTransition,
  orderedPlayerEpisodes,
} from "./data/playerPolicy";
import {
  effectiveStartPositionMs,
  guardAndSortStreams,
  isFinishedProgress,
  isTextPlaceholder,
  pickBestPlayableStream,
} from "./data/sourceStreamGuard";
import { requiresSingleProfileLaunchPin } from "./data/pinPolicy";
import { isTextInputTarget, resolveGlobalShortcut } from "./data/shortcuts";
import {
  applyPluginFailureTargets,
  LoggedUpdater,
  replayUpdatersAfter,
  setFavoritePresence,
  trimUpdaterLog,
  upsertById,
  upsertSourceMemory,
} from "./data/stateReplay";
import {
  accountPushPending,
  accountSyncNow,
  autoRefreshAddonsIfDue,
  consumeCrashRecovery,
  deepLinkConsumePending,
  fetchHomeRowsBatch,
  getAccountState,
  getMediaDetail,
  getMediaStreams,
  getRuntimeInfo,
  getSafeModeStatus,
  listenDeepLink,
  loadDesktopState,
  markHomeStable,
  planHomeRowKeys,
  prepareNormalRestart,
  profileVerifyPin,
  recordCrash,
  recordFavoriteDeletion,
  recordLocalMetric,
  recordProgressDeletions,
  saveCrashRecovery,
  listSearchSources,
  saveDesktopState,
  searchSingleAddon,
  searchSingleServer,
  searchTmdbTitles,
  setWindowAppIcon,
  serversList,
  trayUpdateStrings,
  updateCheck,
  updateConsumePostUpdate,
  updateDismiss,
  updateDownloadCancel,
  updateDownloadStart,
  updateGetState,
  updateInstallAndExit,
  updateSetChannel,
  updateSetShowWhatsNew,
  listenUpdateProgress,
  WebDavEntry,
} from "./data/storage";
import {
  DeepLinkAction,
  pickNextDeepLinkToShow,
} from "./data/deepLinkPolicy";
import {
  DEFAULT_UPDATE_STATE,
  getUpdateEntriesForDialog,
  PublicUpdateState,
  shouldShowUpdateDot,
  UpdateChannel,
} from "./data/updatePolicy";
import {
  INSTANT_DEBOUNCE_MS,
  normalizedArabicFallbackQuery,
  rankAndMergeSearchItems,
  SearchSessionState,
  shouldQueryAddons,
  shouldShowSearchNoResults,
} from "./data/searchSession";
import { applyThemeCssVars } from "./data/themes";
import { getStrings, isRtlLang, resolveEffectiveLang } from "./i18n/strings";
import {
  AppTab,
  CatalogRow,
  CollectionFolder,
  DEFAULT_DESKTOP_STATE,
  DesktopRuntimeInfo,
  DesktopState,
  EpisodeItem,
  MediaItem,
  PublicAccountState,
  SafeModeState,
  StreamSource,
  WatchProgressItem,
} from "./model/state";

interface ActivePlayback {
  contentId: string;
  /** F1: Explicit parent series ID (Details item id or continueWatchingTitleId(cw)); never an episode id. */
  seriesId?: string | null;
  mediaType: string;
  streamId: string;
  title: string;
  posterUrl: string | null;
  backdropUrl: string | null;
  expectedRuntimeMinutes: number | null;
  episodeId?: string;
  episodeLabel?: string;
  synopsis?: string | null;
  pauseForStillWatching?: boolean;
  nextEpisode?: EpisodeItem | null;
  source: StreamSource;
  allSources: StreamSource[];
  resumePositionMs: number;
}

const DEFAULT_SAFE_MODE: SafeModeState = {
  earlyCrashCount: 0,
  lastLaunchMs: 0,
  lastCrashMs: 0,
  safeModeActive: false,
  homeStableReached: false,
};

export function App() {
  const [state, setState] = useState<DesktopState>(DEFAULT_DESKTOP_STATE);
  const [account, setAccount] = useState<PublicAccountState>({
    isSignedIn: false,
    email: "",
    userId: "",
    lastSyncAt: 0,
    syncedAddonsCount: 0,
    syncedProfilesCount: 0,
  });
  const [safeMode, setSafeMode] = useState<SafeModeState>(DEFAULT_SAFE_MODE);
  const [loaded, setLoaded] = useState(false);
  const [tab, setTab] = useState<AppTab>("home");
  const [settingsStartSection, setSettingsStartSection] = useState<SettingsSection>("account");
  const [openDiagFlag, setOpenDiagFlag] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [isLaunchGate, setIsLaunchGate] = useState(true);
  const [unlockedProfileId, setUnlockedProfileId] = useState<string | null>(null);
  const [runtime, setRuntime] = useState<DesktopRuntimeInfo>({
    appVersion: "1.0.0",
    platform: "windows",
    dataDir: "%APPDATA%\\Quern",
    syncSection: "settings_desktop",
    detectedExternalPlayer: null,
  });

  const [catalogRows, setCatalogRows] = useState<CatalogRow[]>([]);
  const [hasEnabledServers, setHasEnabledServers] = useState(false);
  const [webdavBrowser, setWebdavBrowser] = useState<{ serverId: string; serverName: string } | null>(null);
  const [openCollectionFolder, setOpenCollectionFolder] = useState<CollectionFolder | null>(null);
  const [loadingHome, setLoadingHome] = useState(false);
  const homeLoadGenRef = useRef(0);
  const [newEpisodeBadges, setNewEpisodeBadges] = useState<Map<string, string>>(new Map());
  const outTodayCacheRef = useRef<Map<string, { fetchedAt: number; entry: OutTodayEntry | null }>>(
    new Map()
  );
  const [selectedMedia, setSelectedMedia] = useState<MediaItem | null>(null);
  const detailsBackStackRef = useRef<MediaItem[]>([]);
  const [playback, setPlayback] = useState<ActivePlayback | null>(null);

  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<MediaItem[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchCompletedQuery, setSearchCompletedQuery] = useState<string | null>(null);
  const [searchError, setSearchError] = useState(false);
  const searchSessionRef = useRef<SearchSessionState<MediaItem>>(new SearchSessionState("main"));
  const searchTimerRef = useRef<number | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const nextDeepLinkIdRef = useRef(1);
  const [deepLinkQueue, setDeepLinkQueue] = useState<{ id: number; action: DeepLinkAction }[]>([]);

  const drainPendingDeepLinks = useCallback(() => {
    void deepLinkConsumePending().then((links) => {
      if (links.length === 0) return;
      setDeepLinkQueue((prev) => [
        ...prev,
        ...links.map((action) => ({ id: nextDeepLinkIdRef.current++, action })),
      ]);
    });
  }, []);
  const mainScrollRef = useRef<HTMLElement | null>(null);
  const scrollByTabRef = useRef<Record<string, number>>({});
  const focusedCardKeyByTabRef = useRef<Record<string, string>>({});
  const [isFullscreen, setIsFullscreen] = useState(false);

  // Step 16: In-app updater state (separate from DesktopState / sync / backups)
  const [appUpdate, setAppUpdate] = useState<PublicUpdateState>(DEFAULT_UPDATE_STATE);
  const [showUpdateWhatsNew, setShowUpdateWhatsNew] = useState(false);
  const [showInstallConfirm, setShowInstallConfirm] = useState(false);
  const lastDownloadPhaseRef = useRef<string>("idle");

  const isTauriEnv = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

  const syncFullscreenState = useCallback(async () => {
    if (isTauriEnv) {
      try {
        const fs = await getCurrentWindow().isFullscreen();
        setIsFullscreen(fs);
      } catch {
        // ignore
      }
    } else {
      setIsFullscreen(Boolean(document.fullscreenElement));
    }
  }, [isTauriEnv]);

  const setWindowFullscreen = useCallback(
    async (next: boolean) => {
      if (isTauriEnv) {
        try {
          const win = getCurrentWindow();
          await win.setFullscreen(next);
          setIsFullscreen(await win.isFullscreen());
        } catch {
          // ignore
        }
      } else {
        try {
          if (next && !document.fullscreenElement) {
            await document.documentElement.requestFullscreen();
          } else if (!next && document.fullscreenElement) {
            await document.exitFullscreen();
          }
          setIsFullscreen(Boolean(document.fullscreenElement));
        } catch {
          // ignore
        }
      }
    },
    [isTauriEnv]
  );

  const toggleAppFullscreen = useCallback(() => {
    void (async () => {
      if (isTauriEnv) {
        try {
          const win = getCurrentWindow();
          const cur = await win.isFullscreen();
          await win.setFullscreen(!cur);
          setIsFullscreen(await win.isFullscreen());
        } catch {
          // ignore
        }
      } else {
        await setWindowFullscreen(!Boolean(document.fullscreenElement));
      }
    })();
  }, [isTauriEnv, setWindowFullscreen]);

  // Read real fullscreen state on start and on every window resize / fullscreenchange
  useEffect(() => {
    void syncFullscreenState();
    const onResize = () => {
      void syncFullscreenState();
    };
    window.addEventListener("resize", onResize);
    document.addEventListener("fullscreenchange", onResize);
    let disposed = false;
    let unlistenResized: (() => void) | undefined;
    if (isTauriEnv) {
      void getCurrentWindow()
        .onResized(() => {
          void syncFullscreenState();
        })
        .then((fn) => {
          if (disposed) {
            fn();
          } else {
            unlistenResized = fn;
          }
        })
        .catch(() => {
          // ignore
        });
    }
    return () => {
      disposed = true;
      window.removeEventListener("resize", onResize);
      document.removeEventListener("fullscreenchange", onResize);
      if (unlistenResized) {
        unlistenResized();
      }
    };
  }, [isTauriEnv, syncFullscreenState]);

  // Global shortcuts: F11 fullscreen, Ctrl+K / `/` focus Search, `?` shortcuts overlay,
  // and conditional Esc exit (only when no player, dialog or text field handles Esc).
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "F11") {
        e.preventDefault();
        toggleAppFullscreen();
        return;
      }
      if (!playback && !pickerOpen) {
        const globalAction = resolveGlobalShortcut(e, document.activeElement as HTMLElement | null);
        if (globalAction === "FOCUS_SEARCH") {
          e.preventDefault();
          setSelectedMedia(null);
          setShowShortcuts(false);
          setTab("search");
          window.requestAnimationFrame(() => {
            searchInputRef.current?.focus();
            searchInputRef.current?.select();
          });
          return;
        }
        if (globalAction === "OPEN_SHORTCUTS") {
          e.preventDefault();
          setShowShortcuts((v) => !v);
          return;
        }
      }
      if (e.key === "Escape" && isFullscreen && !playback && !e.defaultPrevented) {
        if (document.querySelector(".q-modal-backdrop")) return;
        if (isTextInputTarget(document.activeElement as HTMLElement | null)) return;
        e.preventDefault();
        void setWindowFullscreen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isFullscreen, playback, pickerOpen, toggleAppFullscreen, setWindowFullscreen]);

  const inDetailsRef = useRef(false);
  const launchTsRef = useRef(Date.now());
  const firstRowLoggedRef = useRef(false);
  const consecutiveAutoPlaysRef = useRef(0);
  const episodeChoiceGateRef = useRef(new EpisodeChoiceGate());
  const playbackRef = useRef<ActivePlayback | null>(null);
  const [episodeSwitchLoadingId, setEpisodeSwitchLoadingId] = useState<string | null>(null);
  const [episodeSwitchMissing, setEpisodeSwitchMissing] = useState<EpisodeItem | null>(null);

  useEffect(() => {
    playbackRef.current = playback;
  }, [playback]);

  useEffect(() => {
    inDetailsRef.current = Boolean(selectedMedia);
  }, [selectedMedia]);

  // Global crash capture (v1.12.0 stability base)
  useEffect(() => {
    const onErr = (ev: ErrorEvent) => {
      void recordCrash(
        "main-ui",
        ev.error?.name || "Error",
        ev.message || "Unhandled UI error",
        ev.error?.stack || `${ev.filename}:${ev.lineno}:${ev.colno}`,
        inDetailsRef.current
      );
    };
    const onRej = (ev: PromiseRejectionEvent) => {
      const reason = ev.reason;
      void recordCrash(
        "main-promise",
        reason?.name || "UnhandledRejection",
        String(reason?.message ?? reason ?? "Promise rejected"),
        String(reason?.stack ?? ""),
        inDetailsRef.current
      );
    };
    window.addEventListener("error", onErr);
    window.addEventListener("unhandledrejection", onRej);
    return () => {
      window.removeEventListener("error", onErr);
      window.removeEventListener("unhandledrejection", onRej);
    };
  }, []);

  const refreshEnabledServersFlag = useCallback(async () => {
    try {
      const list = await serversList();
      setHasEnabledServers(list.some((s) => s.enabled));
    } catch {
      setHasEnabledServers(false);
    }
  }, []);

  // B2: Progressive Home row loading — first 8 rows in effective order, then background batches of 6
  const reloadHomeCatalogs = useCallback(async () => {
    const gen = ++homeLoadGenRef.current;
    setLoadingHome(true);
    void refreshEnabledServersFlag();
    try {
      const allKeys = await planHomeRowKeys();
      if (gen !== homeLoadGenRef.current) return;
      if (allKeys.length === 0) {
        setCatalogRows([]);
        setLoadingHome(false);
        return;
      }
      const { initial, batches } = planHomeRowBatches(allKeys, 8, 6);
      const firstRows = await fetchHomeRowsBatch(initial);
      if (gen !== homeLoadGenRef.current) return;
      setCatalogRows(firstRows);
      setLoadingHome(false);
      if (firstRows.length > 0 && !firstRowLoggedRef.current) {
        firstRowLoggedRef.current = true;
        void recordLocalMetric(
          "HOME_FIRST_ROW",
          Date.now() - launchTsRef.current,
          `${firstRows.length} rows loaded (initial batch)`
        );
      }
      for (const chunk of batches) {
        if (gen !== homeLoadGenRef.current) return;
        const batchRows = await fetchHomeRowsBatch(chunk);
        if (gen !== homeLoadGenRef.current) return;
        if (batchRows.length > 0) {
          setCatalogRows((prev) => {
            const seen = new Set(prev.map((r) => r.rowId));
            const appended = batchRows.filter((r) => !seen.has(r.rowId));
            return appended.length > 0 ? [...prev, ...appended] : prev;
          });
        }
      }
    } catch {
      if (gen === homeLoadGenRef.current) {
        setCatalogRows([]);
        setLoadingHome(false);
      }
    }
  }, [refreshEnabledServersFlag]);

  useEffect(() => {
    void (async () => {
      const [loadedState, acc, info, sm, recovery, upd] = await Promise.all([
        loadDesktopState(),
        getAccountState(),
        getRuntimeInfo(),
        getSafeModeStatus(),
        consumeCrashRecovery(),
        updateGetState(),
      ]);

      // v1.12.0 startup cleanup: drop placeholder successes from Source Memory
      const cleanedMemory = loadedState.sourceMemory.filter((m) => !isTextPlaceholder(m.lastTitle));
      const cleanState =
        cleanedMemory.length !== loadedState.sourceMemory.length
          ? { ...loadedState, sourceMemory: cleanedMemory }
          : loadedState;
      if (cleanState !== loadedState) {
        void saveDesktopState(cleanState);
      }

      setState(cleanState);
      setAccount(acc);
      setRuntime(info);
      setSafeMode(sm);
      setAppUpdate(upd);
      lastDownloadPhaseRef.current = upd.download.phase;
      setPickerOpen(cleanState.profiles.length > 1);
      setIsLaunchGate(true);
      setUnlockedProfileId(null);

      // Crash recovery: reopen last tab when recovering from a crash (not in Safe Mode)
      if (!sm.safeModeActive && recovery?.pendingRestore) {
        const validTabs: AppTab[] = ["home", "search", "library", "settings"];
        if (validTabs.includes(recovery.tab as AppTab)) {
          setTab(recovery.tab as AppTab);
        }
      }

      setLoaded(true);
      void reloadHomeCatalogs();
      // B2: Automatic manifest refresh on app start (at most once every 6h, 10s timeout, skipped in Safe Mode)
      if (!sm.safeModeActive && cleanState.addons.length > 0) {
        void autoRefreshAddonsIfDue(sm.safeModeActive).then((refreshed) => {
          if (refreshed) {
            setState(refreshed);
            void reloadHomeCatalogs();
          }
        });
      }
      // Step 16: Automatic update check at most once every 12h (skipped in Safe Mode, silent on error)
      if (!sm.safeModeActive) {
        void updateCheck(false).then((nextUpd) => {
          setAppUpdate(nextUpd);
        });
      }
    })();
  }, [reloadHomeCatalogs]);

  // Feature 5: Register bare-signal listener FIRST, then perform the initial pending drain
  // so no browser link is ever delivered twice or missed during startup.
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void listenDeepLink(() => {
      drainPendingDeepLinks();
    })
      .then((fn) => {
        if (disposed) {
          fn();
          return;
        }
        unlisten = fn;
        drainPendingDeepLinks();
      })
      .catch(() => {
        if (!disposed) drainPendingDeepLinks();
      });
    return () => {
      disposed = true;
      if (unlisten) unlisten();
    };
  }, [drainPendingDeepLinks]);

  // Step 16: Subscribe to live download progress events from Rust
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    void listenUpdateProgress((snap) => {
      const prevPhase = lastDownloadPhaseRef.current;
      lastDownloadPhaseRef.current = snap.phase;
      setAppUpdate((prev) => ({ ...prev, download: snap }));
      if (snap.phase === "ready" && prevPhase !== "ready") {
        setShowInstallConfirm(true);
      }
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      if (unlisten) unlisten();
    };
  }, []);

  const handleCheckUpdateManual = useCallback(() => {
    setAppUpdate((prev) => ({ ...prev, checking: true, manualResult: null }));
    void updateCheck(true)
      .then((next) => setAppUpdate(next))
      .catch(() => setAppUpdate((prev) => ({ ...prev, checking: false })));
  }, []);

  const handleSetUpdateChannel = useCallback((channel: UpdateChannel) => {
    void updateSetChannel(channel).then((next) => setAppUpdate(next));
  }, []);

  const handleSetShowWhatsNewAfterUpdate = useCallback((enabled: boolean) => {
    void updateSetShowWhatsNew(enabled).then((next) => setAppUpdate(next));
  }, []);

  const handleStartOrInstallUpdate = useCallback(() => {
    if (!appUpdate.available) return;
    if (appUpdate.download.phase === "ready") {
      setShowUpdateWhatsNew(false);
      setShowInstallConfirm(true);
      return;
    }
    setShowUpdateWhatsNew(false);
    void updateDownloadStart().then((next) => setAppUpdate(next));
  }, [appUpdate.available, appUpdate.download.phase]);

  const handleCancelUpdateDownload = useCallback(() => {
    void updateDownloadCancel().then((next) => setAppUpdate(next));
  }, []);

  const handleDismissUpdate = useCallback((version: string) => {
    void updateDismiss(version).then((next) => setAppUpdate(next));
  }, []);

  const handleConfirmInstallUpdate = useCallback(() => {
    setShowInstallConfirm(false);
    void updateInstallAndExit().catch(() => {
      void updateGetState().then((next) => setAppUpdate(next));
    });
  }, []);

  const handleConsumePostUpdate = useCallback(() => {
    void updateConsumePostUpdate().then((next) => setAppUpdate(next));
  }, []);

  // Safe Mode stability timer: 10 seconds on Home clears early_crash_count
  useEffect(() => {
    if (!loaded || pickerOpen || tab !== "home" || selectedMedia) return;
    const timer = window.setTimeout(() => {
      void markHomeStable().then((sm) => {
        if (sm) setSafeMode(sm);
      });
    }, 10_000);
    return () => window.clearTimeout(timer);
  }, [loaded, pickerOpen, tab, selectedMedia]);

  // Persist crash recovery snapshot whenever tab or selectedMedia changes
  useEffect(() => {
    if (!loaded) return;
    void saveCrashRecovery(tab, selectedMedia?.id ?? null, selectedMedia?.mediaType ?? null);
  }, [loaded, tab, selectedMedia?.id, selectedMedia?.mediaType]);

  // Apply Crystal Theme + AMOLED Pure Black CSS variables (Safe Mode forces RUBY, AMOLED off)
  const effectiveTheme = safeMode.safeModeActive ? "RUBY" : state.theme;
  const effectiveAmoled = safeMode.safeModeActive ? false : state.amoledPureBlack;

  useEffect(() => {
    applyThemeCssVars(effectiveTheme, effectiveAmoled);
  }, [effectiveTheme, effectiveAmoled]);

  useEffect(() => {
    if (!loaded) return;
    void setWindowAppIcon(state.appIcon).catch(() => {});
  }, [loaded, state.appIcon]);

  const effectiveLang = resolveEffectiveLang(state.language);
  const isArabic = isRtlLang(state.language);
  const strings = getStrings(state.language);
  const activeProfile =
    state.profiles.find((p) => p.id === state.activeProfileId) ?? state.profiles[0];

  useEffect(() => {
    document.documentElement.lang = effectiveLang;
    document.documentElement.dir = isArabic ? "rtl" : "ltr";
    void trayUpdateStrings({
      open: strings.trayOpenLabel,
      pause: strings.trayPauseLabel,
      resume: strings.trayResumeLabel,
      pauseResume: strings.trayPauseResumeLabel,
      quit: strings.trayQuitLabel,
      firstHideNotice: strings.trayFirstHideNotice,
      isRtl: isArabic,
    });
  }, [effectiveLang, isArabic, strings]);

  const pushTimerRef = useRef<number | null>(null);
  const signedInRef = useRef(false);
  const needsReauthRef = useRef(false);
  const stateRef = useRef(state);
  const localEditSeqRef = useRef(0);
  const updaterLogRef = useRef<LoggedUpdater<DesktopState>[]>([]);
  const inFlightSyncsRef = useRef<Map<number, number>>(new Map());
  const nextSyncReqIdRef = useRef(0);
  const lastFavDeletedAtRef = useRef<Map<string, number>>(new Map());

  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  useEffect(() => {
    signedInRef.current = account.isSignedIn;
    needsReauthRef.current = Boolean(account.needsReauth);
  }, [account.isSignedIn, account.needsReauth]);

  const scheduleDebouncedPushRef = useRef<(progressOnly: boolean) => void>(() => {});

  const runTrackedSyncOrPush = useCallback(
    async (runner: () => Promise<{ account: PublicAccountState; state: DesktopState; stateChanged?: boolean }>) => {
      const reqId = ++nextSyncReqIdRef.current;
      const startSeq = localEditSeqRef.current;
      inFlightSyncsRef.current.set(reqId, startSeq);
      try {
        const res = await runner();
        setAccount(res.account);
        if (res.stateChanged) {
          const hasReplayed = updaterLogRef.current.some((entry) => entry.seq > startSeq);
          const replayed = replayUpdatersAfter(res.state, updaterLogRef.current, startSeq);
          setState(replayed);
          void saveDesktopState(replayed);
          if (hasReplayed) {
            scheduleDebouncedPushRef.current(false);
          }
        }
      } catch {
        // S1/S4: Refresh account state so an invalid_grant immediately flags needsReauth and pauses auto-pushes.
        void getAccountState().then((acc) => {
          setAccount(acc);
        });
      } finally {
        inFlightSyncsRef.current.delete(reqId);
        updaterLogRef.current = trimUpdaterLog(
          updaterLogRef.current,
          Array.from(inFlightSyncsRef.current.values())
        );
      }
    },
    []
  );

  // Periodic two-way sync every 10 minutes while signed in and not paused for re-auth (S4)
  useEffect(() => {
    if (!loaded || !account.isSignedIn || account.needsReauth) return;
    const interval = window.setInterval(() => {
      void runTrackedSyncOrPush(() => accountSyncNow());
    }, 10 * 60 * 1000);
    return () => window.clearInterval(interval);
  }, [loaded, account.isSignedIn, account.needsReauth, runTrackedSyncOrPush]);

  const scheduleDebouncedPush = useCallback(
    (progressOnly: boolean) => {
      if (!signedInRef.current || needsReauthRef.current) return;
      if (pushTimerRef.current) window.clearTimeout(pushTimerRef.current);
      const delayMs = progressOnly ? 30_000 : 4_000;
      pushTimerRef.current = window.setTimeout(() => {
        pushTimerRef.current = null;
        if (!signedInRef.current || needsReauthRef.current) return;
        void runTrackedSyncOrPush(() => accountPushPending());
      }, delayMs);
    },
    [runTrackedSyncOrPush]
  );

  useEffect(() => {
    scheduleDebouncedPushRef.current = scheduleDebouncedPush;
  }, [scheduleDebouncedPush]);

  const updateState = useCallback(
    (
      updater: (prev: DesktopState) => DesktopState,
      onFirstApply?: (prev: DesktopState, next: DesktopState) => void
    ) => {
      const seq = ++localEditSeqRef.current;
      if (inFlightSyncsRef.current.size > 0) {
        updaterLogRef.current.push({ seq, updater });
        if (updaterLogRef.current.length > 200) {
          updaterLogRef.current = updaterLogRef.current.slice(-200);
        }
      }
      let sideEffectRan = false;
      setState((prev) => {
        const next = updater(prev);
        if (!sideEffectRan) {
          sideEffectRan = true;
          onFirstApply?.(prev, next);
          void saveDesktopState(next);
          const progressOnly =
            prev.progress !== next.progress &&
            prev.addons === next.addons &&
            prev.profiles === next.profiles &&
            prev.favorites === next.favorites &&
            prev.collections === next.collections &&
            prev.pluginRepos === next.pluginRepos &&
            prev.theme === next.theme &&
            prev.language === next.language &&
            prev.homePrefs === next.homePrefs &&
            prev.playbackPrefs === next.playbackPrefs &&
            prev.subtitlePrefs === next.subtitlePrefs;
          scheduleDebouncedPush(progressOnly);
        }
        return next;
      });
    },
    [scheduleDebouncedPush]
  );

  const profileFavorites = useMemo(
    () =>
      state.favorites
        .filter((f) => f.profileId === activeProfile.id)
        .sort((a, b) => b.updatedAt - a.updatedAt),
    [state.favorites, activeProfile.id]
  );

  const profileProgress = useMemo(
    () =>
      state.progress
        .filter((p) => p.profileId === activeProfile.id)
        .sort((a, b) => b.updatedAt - a.updatedAt),
    [state.progress, activeProfile.id]
  );

  const watchedMovieIds = useMemo(
    () => watchedMovieIdsFromRecords(profileProgress, activeProfile.id),
    [profileProgress, activeProfile.id]
  );

  // Check followed series for newly released episodes (7-day window, 12h cache, display-only, zero DB/sync writes)
  useEffect(() => {
    if (!loaded || safeMode.safeModeActive || profileProgress.length === 0) {
      setNewEpisodeBadges(new Map());
      return;
    }
    const followed = collectFollowedSeriesIds({
      progressRows: profileProgress,
      nowMs: Date.now(),
    });
    if (followed.length === 0) {
      setNewEpisodeBadges(new Map());
      return;
    }
    const watchedIds = new Set<string>();
    for (const p of profileProgress) {
      if (p.durationMs > 0 && p.positionMs / p.durationMs >= 0.92) {
        if (p.episodeId) watchedIds.add(p.episodeId);
        watchedIds.add(p.contentId);
      }
    }
    const furthestMap = computeFurthestBySeries(profileProgress);
    const todayIso = todayIsoUtc();
    let cancelled = false;
    const now = Date.now();

    void (async () => {
      const entries: OutTodayEntry[] = [];
      const toFetch: string[] = [];
      for (const sid of followed) {
        const cached = outTodayCacheRef.current.get(sid);
        if (cached && now - cached.fetchedAt <= OUT_TODAY_CACHE_TTL_MS) {
          if (cached.entry) entries.push(cached.entry);
        } else {
          toFetch.push(sid);
        }
      }
      if (entries.length > 0 && !cancelled) {
        setNewEpisodeBadges(
          buildNewEpisodeBadgeMap({
            progressRows: profileProgress,
            outTodayEntries: entries,
            watchedEpisodeIds: watchedIds,
            todayIso,
          })
        );
      }
      // Fetch in bounded waves of 4
      for (let i = 0; i < toFetch.length && !cancelled; i += OUT_TODAY_MAX_CONCURRENT) {
        const batch = toFetch.slice(i, i + OUT_TODAY_MAX_CONCURRENT);
        await Promise.allSettled(
          batch.map(async (sid) => {
            try {
              const detail = await getMediaDetail("series", sid);
              const entry = findOutTodayEpisode({
                seriesId: sid,
                seriesTitle: detail.title,
                posterUrl: detail.posterUrl,
                backdropUrl: detail.backdropUrl,
                episodes: detail.episodes,
                watchedEpisodeIds: watchedIds,
                todayIso,
                furthestReached: furthestMap.get(sid) ?? null,
              });
              outTodayCacheRef.current.set(sid, { fetchedAt: Date.now(), entry });
              if (entry) entries.push(entry);
            } catch {
              outTodayCacheRef.current.set(sid, { fetchedAt: Date.now(), entry: null });
            }
          })
        );
      }
      if (!cancelled) {
        setNewEpisodeBadges(
          buildNewEpisodeBadgeMap({
            progressRows: profileProgress,
            outTodayEntries: entries,
            watchedEpisodeIds: watchedIds,
            todayIso,
          })
        );
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [loaded, safeMode.safeModeActive, activeProfile.id, profileProgress]);

  const playDirectDavItem = useCallback(
    async (itemId: string, title: string) => {
      try {
        const streams = await getMediaStreams("movie", itemId);
        const first = streams.find((s) => Boolean(s.url));
        if (!first) return;
        const existingProg = stateRef.current.progress.find(
          (p) => p.profileId === activeProfile.id && p.contentId === itemId
        );
        const startMs = existingProg
          ? effectiveStartPositionMs(existingProg.positionMs, existingProg.durationMs)
          : 0;
        setPlayback({
          contentId: itemId,
          mediaType: "movie",
          streamId: itemId,
          title,
          posterUrl: null,
          backdropUrl: null,
          expectedRuntimeMinutes: null,
          nextEpisode: null,
          source: first,
          allSources: streams.filter((s) => Boolean(s.url)),
          resumePositionMs: startMs,
        });
      } catch {
        // ignore
      }
    },
    [activeProfile.id]
  );

  const handleSelectMediaItem = useCallback(
    (item: MediaItem) => {
      if (item.id.startsWith("dav:")) {
        void playDirectDavItem(item.id, item.title);
        return;
      }
      detailsBackStackRef.current = [];
      setSelectedMedia(item);
    },
    [playDirectDavItem]
  );

  const handleOpenRelatedMedia = useCallback(
    (next: MediaItem) => {
      if (next.id.startsWith("dav:")) {
        void playDirectDavItem(next.id, next.title);
        return;
      }
      setSelectedMedia((cur) => {
        if (cur) {
          detailsBackStackRef.current = pushDetailsBackStack(detailsBackStackRef.current, cur);
        }
        return next;
      });
    },
    [playDirectDavItem]
  );

  const handleDetailsBack = useCallback(() => {
    const { entry, rest } = popDetailsBackStack(detailsBackStackRef.current);
    detailsBackStackRef.current = rest;
    setSelectedMedia(entry);
  }, []);

  const handleToggleMovieWatched = useCallback(
    (target: MediaItem, markWatched: boolean) => {
      const profileId = activeProfile.id;
      const ids = movieMarkTargetIds(target);
      if (ids.length === 0) return;
      const idSet = new Set(ids);
      if (markWatched) {
        const now = Date.now();
        const effType = effectiveStremioType(target);
        const entries: WatchProgressItem[] = ids.map((cid) => ({
          profileId,
          contentId: cid,
          title: target.title,
          mediaType: effType,
          posterUrl: target.posterUrl,
          backdropUrl: target.backdropUrl,
          positionMs: MANUAL_WATCHED_DURATION_MS,
          durationMs: MANUAL_WATCHED_DURATION_MS,
          episodeId: null,
          episodeLabel: null,
          updatedAt: now,
        }));
        updateState((prev) => ({
          ...prev,
          progress: [
            ...entries,
            ...prev.progress.filter((p) => !(p.profileId === profileId && idSet.has(p.contentId))),
          ],
        }));
      } else {
        updateState(
          (prev) => ({
            ...prev,
            progress: prev.progress.filter(
              (p) => !(p.profileId === profileId && idSet.has(p.contentId))
            ),
          }),
          () => {
            void recordProgressDeletions(ids.map((cid) => [profileId, cid]));
          }
        );
      }
    },
    [activeProfile.id, updateState]
  );

  const handleToggleEpisodeWatched = useCallback(
    (target: MediaItem, ep: EpisodeItem, markWatched: boolean, allEpisodes: EpisodeItem[]) => {
      const profileId = activeProfile.id;
      const cid = ep.id.trim();
      if (!cid) return;
      if (markWatched) {
        const now = Date.now();
        const effType = effectiveStremioType(target);
        const allProfProg = stateRef.current.progress.filter((p) => p.profileId === profileId);
        const priorSeriesHistory = filterSeriesWatchHistory(allProfProg, target);
        const entry: WatchProgressItem = {
          profileId,
          contentId: cid,
          title: target.title,
          mediaType: effType,
          posterUrl: target.posterUrl,
          backdropUrl: target.backdropUrl,
          positionMs: MANUAL_WATCHED_DURATION_MS,
          durationMs: MANUAL_WATCHED_DURATION_MS,
          episodeId: cid,
          episodeLabel: `S${ep.season}E${ep.episode} · ${ep.title}`,
          updatedAt: now,
        };
        const updatedWatched = watchedEpisodeIdsForProfile(profileId, allProfProg);
        updatedWatched.add(ep.id);
        const nextUp = resolveNextUpAfterManualMark(
          allEpisodes,
          priorSeriesHistory,
          updatedWatched,
          ep,
          todayIsoDate(now)
        );
        const nextUpEntry = nextUp
          ? buildNextUpProgress(
              profileId,
              target,
              nextUp.targetEpisode,
              nextUp.existingProgress,
              now + 1
            )
          : null;
        const replaceIds = new Set<string>([cid]);
        const toInsert: WatchProgressItem[] = [entry];
        if (nextUpEntry) {
          replaceIds.add(nextUpEntry.contentId);
          toInsert.unshift(nextUpEntry);
        }
        updateState((prev) => ({
          ...prev,
          progress: [
            ...toInsert,
            ...prev.progress.filter(
              (p) => !(p.profileId === profileId && replaceIds.has(p.contentId))
            ),
          ],
        }));
      } else {
        updateState(
          (prev) => ({
            ...prev,
            progress: prev.progress.filter((p) => !(p.profileId === profileId && p.contentId === cid)),
          }),
          () => {
            void recordProgressDeletions([[profileId, cid]]);
          }
        );
      }
    },
    [activeProfile.id, updateState]
  );

  const handleToggleSeasonWatched = useCallback(
    (target: MediaItem, eps: EpisodeItem[], markWatched: boolean, allEpisodes: EpisodeItem[]) => {
      const profileId = activeProfile.id;
      if (eps.length === 0) return;
      const idSet = new Set(eps.map((e) => e.id));
      if (markWatched) {
        const baseNow = Date.now();
        const effType = effectiveStremioType(target);
        const allProfProg = stateRef.current.progress.filter((p) => p.profileId === profileId);
        const priorSeriesHistory = filterSeriesWatchHistory(allProfProg, target);
        const entries: WatchProgressItem[] = eps.map((ep, idx) => ({
          profileId,
          contentId: ep.id,
          title: target.title,
          mediaType: effType,
          posterUrl: target.posterUrl,
          backdropUrl: target.backdropUrl,
          positionMs: MANUAL_WATCHED_DURATION_MS,
          durationMs: MANUAL_WATCHED_DURATION_MS,
          episodeId: ep.id,
          episodeLabel: `S${ep.season}E${ep.episode} · ${ep.title}`,
          updatedAt: baseNow + idx,
        }));
        const lastTs = baseNow + eps.length - 1;
        const updatedWatched = watchedEpisodeIdsForProfile(profileId, allProfProg);
        for (const ep of eps) updatedWatched.add(ep.id);
        const nextUp = resolveNextUpAfterManualMark(
          allEpisodes,
          priorSeriesHistory,
          updatedWatched,
          eps[eps.length - 1],
          todayIsoDate(baseNow)
        );
        const nextUpEntry = nextUp
          ? buildNextUpProgress(
              profileId,
              target,
              nextUp.targetEpisode,
              nextUp.existingProgress,
              lastTs + 1
            )
          : null;
        const replaceIds = new Set<string>(idSet);
        const toInsert: WatchProgressItem[] = [...entries];
        if (nextUpEntry) {
          replaceIds.add(nextUpEntry.contentId);
          toInsert.unshift(nextUpEntry);
        }
        updateState((prev) => ({
          ...prev,
          progress: [
            ...toInsert,
            ...prev.progress.filter(
              (p) => !(p.profileId === profileId && replaceIds.has(p.contentId))
            ),
          ],
        }));
      } else {
        updateState(
          (prev) => ({
            ...prev,
            progress: prev.progress.filter(
              (p) => !(p.profileId === profileId && idSet.has(p.contentId))
            ),
          }),
          () => {
            void recordProgressDeletions(eps.map((ep) => [profileId, ep.id]));
          }
        );
      }
    },
    [activeProfile.id, updateState]
  );

  // Clear search cache whenever profile, addons, servers, or account changes
  const searchContextKey = `${activeProfile.id}|${account.userId}|${state.addons
    .filter((a) => a.enabled)
    .map((a) => a.manifestUrl)
    .join(",")}`;
  useEffect(() => {
    const changed = searchSessionRef.current.onContextChanged(searchContextKey);
    if (changed) {
      setSearchResults([]);
      setSearching(false);
      setSearchCompletedQuery(null);
      setSearchError(false);
    }
  }, [searchContextKey]);

  const executeStreamingSearch = useCallback(
    async (rawQuery: string, forceRefresh = false) => {
      const session = searchSessionRef.current;
      const begin = session.beginQuery(rawQuery, forceRefresh);
      if (begin.cached) {
        const snap = session.snapshot();
        setSearchResults(snap.results);
        setSearching(snap.isSearching);
        setSearchCompletedQuery(snap.completedQuery);
        setSearchError(snap.searchError);
        return;
      }

      setSearching(true);
      setSearchError(false);
      const sources = await listSearchSources();
      if (!session.isTicketValid(begin.ticket, begin.contextKey)) return;

      const hasServersOrTmdb = sources.servers.length > 0 || sources.hasTmdbKey;
      const includeAddons = shouldQueryAddons(begin.trimmed, hasServersOrTmdb);
      const fallbackAr = normalizedArabicFallbackQuery(begin.trimmed);
      const queriesToTry = fallbackAr ? [begin.trimmed, fallbackAr] : [begin.trimmed];

      let accumulated: MediaItem[] = [];
      let anySucceeded = false;
      let anyFailed = false;
      let hasPublished = false;

      const publish = (incoming: MediaItem[]) => {
        if (incoming.length === 0) return;
        if (!session.isTicketValid(begin.ticket, begin.contextKey)) return;
        accumulated = rankAndMergeSearchItems(
          accumulated,
          incoming,
          begin.trimmed,
          hasPublished && session.gridHasFocus
        );
        hasPublished = true;
        setSearchResults(accumulated);
        setSearchError(false);
      };

      const tasks: Promise<void>[] = [];

      for (const srv of sources.servers) {
        tasks.push(
          (async () => {
            let ok = false;
            for (const q of queriesToTry) {
              try {
                const items = await searchSingleServer(srv.id, q);
                ok = true;
                publish(items);
              } catch {
                // continue to fallback query if any
              }
            }
            if (ok) anySucceeded = true;
            else anyFailed = true;
          })()
        );
      }

      if (sources.hasTmdbKey) {
        tasks.push(
          (async () => {
            let ok = false;
            for (const q of queriesToTry) {
              try {
                const items = await searchTmdbTitles(q);
                ok = true;
                publish(items);
              } catch {
                // continue
              }
            }
            if (ok) anySucceeded = true;
            else anyFailed = true;
          })()
        );
      }

      if (includeAddons) {
        for (const addon of sources.addons) {
          tasks.push(
            (async () => {
              let ok = false;
              for (const q of queriesToTry) {
                try {
                  const items = await searchSingleAddon(addon.id, q);
                  ok = true;
                  publish(items);
                } catch {
                  // continue
                }
              }
              if (ok) anySucceeded = true;
              else anyFailed = true;
            })()
          );
        }
      }

      await Promise.allSettled(tasks);
      if (
        session.finishQuery({
          ticket: begin.ticket,
          contextKey: begin.contextKey,
          trimmed: begin.trimmed,
          items: accumulated,
          anySourceSucceeded: anySucceeded,
          anySourceFailed: anyFailed,
        })
      ) {
        const snap = session.snapshot();
        setSearchResults(snap.results);
        setSearching(snap.isSearching);
        setSearchCompletedQuery(snap.completedQuery);
        setSearchError(snap.searchError);
      }
    },
    []
  );

  // Instant search with 250 ms debounce from the 1st character
  useEffect(() => {
    if (searchTimerRef.current) {
      window.clearTimeout(searchTimerRef.current);
      searchTimerRef.current = null;
    }
    if (!searchQuery.trim()) {
      searchSessionRef.current.updateQuery("");
      setSearchResults([]);
      setSearching(false);
      setSearchCompletedQuery(null);
      setSearchError(false);
      return;
    }
    if (tab !== "search") return;
    searchTimerRef.current = window.setTimeout(() => {
      void executeStreamingSearch(searchQuery, false);
    }, INSTANT_DEBOUNCE_MS);
    return () => {
      if (searchTimerRef.current) {
        window.clearTimeout(searchTimerRef.current);
        searchTimerRef.current = null;
      }
    };
  }, [searchQuery, tab, executeStreamingSearch]);

  const runSearch = async (forceRefresh = true) => {
    if (searchTimerRef.current) {
      window.clearTimeout(searchTimerRef.current);
      searchTimerRef.current = null;
    }
    await executeStreamingSearch(searchQuery, forceRefresh);
  };

  // Restore scroll position & focused card on Search/Library when returning from Details
  useEffect(() => {
    if (selectedMedia) return;
    if (tab !== "search" && tab !== "library") return;
    const savedScroll = scrollByTabRef.current[tab] ?? 0;
    const savedKey = focusedCardKeyByTabRef.current[tab];
    const id = window.requestAnimationFrame(() => {
      if (mainScrollRef.current && savedScroll > 0) {
        mainScrollRef.current.scrollTop = savedScroll;
      }
      if (savedKey) {
        const el = document.querySelector<HTMLElement>(`[data-card-key="${savedKey}"]`);
        el?.focus({ preventScroll: true });
      }
    });
    return () => window.cancelAnimationFrame(id);
  }, [selectedMedia, tab]);

  const handleRestartNormally = async () => {
    const next = await prepareNormalRestart();
    if (next) setSafeMode(next);
    window.location.reload();
  };

  const handlePluginOutcome = useCallback(
    (succeededKeys: string[], failedKeys: string[]) => {
      const targetFailuresByKey: Record<string, { consecutiveFailures: number; autoDisabled: boolean }> = {};
      if (failedKeys.length > 0) {
        const failedSet = new Set(failedKeys);
        for (const repo of stateRef.current.pluginRepos) {
          for (const pl of repo.plugins) {
            const key = `${repo.id}/${pl.id}`;
            if (failedSet.has(key)) {
              const nextFail = (pl.consecutiveFailures || 0) + 1;
              targetFailuresByKey[key] = {
                consecutiveFailures: nextFail,
                autoDisabled: nextFail >= 3,
              };
            }
          }
        }
      }
      updateState((prev) => ({
        ...prev,
        pluginRepos: applyPluginFailureTargets(prev.pluginRepos, succeededKeys, targetFailuresByKey),
      }));
    },
    [updateState]
  );

  const handleRecordCodecOutcome = useCallback(
    (source: StreamSource, succeeded: boolean) => {
      const tags = extractCodecTags(source);
      if (tags.size === 0) return;
      const computed = recordCodecStat(stateRef.current.codecMemory ?? {}, source, succeeded);
      const targets: Record<string, { successes: number; failures: number; lastUpdatedAt: number }> = {};
      for (const tag of tags) {
        if (computed[tag]) targets[tag] = computed[tag];
      }
      updateState((prev) => ({
        ...prev,
        codecMemory: { ...(prev.codecMemory ?? {}), ...targets },
      }));
    },
    [updateState]
  );

  const handleRecordSourceSuccess = useCallback(
    (mediaType: string, contentId: string, source: StreamSource) => {
      if (source.suspectPlaceholder || isTextPlaceholder(source.title, source.description)) return;
      const entry = {
        key: `${mediaType}:${contentId}`,
        addonId: source.addonId,
        qualityBadge: source.qualityBadge,
        lastTitle: source.title,
        updatedAt: Date.now(),
      };
      const seriesKey =
        mediaType === "series"
          ? seriesPreferenceStorageKey(activeProfile.id, contentId)
          : null;
      const mergedSeriesPref = seriesKey
        ? mergeSeriesPreferredAddon(
            (stateRef.current.seriesPreferences ?? {})[seriesKey],
            source.addonId
          )
        : null;
      const codecTags = extractCodecTags(source);
      const codecComputed =
        codecTags.size > 0
          ? recordCodecStat(stateRef.current.codecMemory ?? {}, source, true)
          : null;
      const codecTargets: Record<string, { successes: number; failures: number; lastUpdatedAt: number }> = {};
      if (codecComputed) {
        for (const tag of codecTags) {
          if (codecComputed[tag]) codecTargets[tag] = codecComputed[tag];
        }
      }
      updateState((prev) => ({
        ...prev,
        sourceMemory: upsertSourceMemory(prev.sourceMemory, entry, 100),
        ...(seriesKey && mergedSeriesPref
          ? {
              seriesPreferences: {
                ...(prev.seriesPreferences ?? {}),
                [seriesKey]: mergedSeriesPref,
              },
            }
          : {}),
        ...(codecTags.size > 0
          ? { codecMemory: { ...(prev.codecMemory ?? {}), ...codecTargets } }
          : {}),
      }));
    },
    [activeProfile.id, updateState]
  );

  const handleRemoveContinueWatching = useCallback(
    (cw: WatchProgressItem) => {
      const profileId = activeProfile.id;
      const titleId = continueWatchingTitleId(cw);
      const idsToRemove =
        cw.mediaType === "series"
          ? matchingSeriesProgressContentIds(
              stateRef.current.progress.filter((p) => p.profileId === profileId),
              cw
            )
          : Array.from(new Set([cw.contentId.trim(), titleId].filter(Boolean)));
      const idSet = new Set(idsToRemove);
      updateState(
        (prev) => ({
          ...prev,
          progress: prev.progress.filter(
            (p) => !(p.profileId === profileId && idSet.has(p.contentId))
          ),
        }),
        () => {
          if (idsToRemove.length > 0) {
            void recordProgressDeletions(idsToRemove.map((cid) => [profileId, cid]));
          }
        }
      );
    },
    [activeProfile.id, updateState]
  );

  const handleMarkContinueWatchingWatched = useCallback(
    (cw: WatchProgressItem) => {
      const profileId = activeProfile.id;
      const now = Date.now();
      const targetContentId = cw.contentId;
      const epId =
        cw.mediaType === "series" ? (cw.episodeId && cw.episodeId.trim()) || cw.contentId : null;
      const entry: WatchProgressItem = {
        profileId,
        contentId: targetContentId,
        title: cw.title,
        mediaType: cw.mediaType,
        posterUrl: cw.posterUrl,
        backdropUrl: cw.backdropUrl,
        positionMs: MANUAL_WATCHED_DURATION_MS,
        durationMs: MANUAL_WATCHED_DURATION_MS,
        episodeId: epId,
        episodeLabel: cw.episodeLabel,
        updatedAt: now,
      };
      updateState((prev) => ({
        ...prev,
        progress: [
          entry,
          ...prev.progress.filter(
            (p) => !(p.profileId === profileId && p.contentId === targetContentId)
          ),
        ],
      }));
    },
    [activeProfile.id, updateState]
  );

  const handleResumeFromHome = async (cw: WatchProgressItem) => {
    const detailItem = continueWatchingDetailItem(cw);
    if (state.homePrefs.continueWatchingAction === "resume_direct") {
      let targetStreamId = cw.episodeId ?? cw.contentId;
      let targetContentId = cw.contentId;
      let targetEpisodeId = cw.episodeId ?? undefined;
      let targetEpisodeLabel = cw.episodeLabel ?? undefined;
      let resumeMs = effectiveStartPositionMs(cw.positionMs, cw.durationMs);
      let nextEp: EpisodeItem | null = null;

      // B1: Direct-resume plays the next episode when the latest series episode was finished
      if (cw.mediaType === "series" && isFinishedProgress(cw.positionMs, cw.durationMs)) {
        try {
          const detail = await getMediaDetail("series", detailItem.id);
          const ordered = [...detail.episodes].sort((a, b) =>
            a.season !== b.season ? a.season - b.season : a.episode - b.episode
          );
          const curIdx = ordered.findIndex(
            (e) => e.id === (cw.episodeId || cw.contentId)
          );
          if (curIdx >= 0 && curIdx + 1 < ordered.length) {
            const next = ordered[curIdx + 1];
            targetStreamId = next.id;
            targetContentId = next.id;
            targetEpisodeId = next.id;
            targetEpisodeLabel = `S${next.season}E${next.episode}`;
            resumeMs = 0;
            nextEp = curIdx + 2 < ordered.length ? ordered[curIdx + 2] : null;
          }
        } catch {
          // fallback to Details if next episode cannot be resolved
        }
      }

      const found = await getMediaStreams(cw.mediaType, targetStreamId).catch(() => []);
      const mem = state.sourceMemory.find((m) => m.key === `${cw.mediaType}:${detailItem.id}`) ?? null;
      const guarded = guardAndSortStreams(found, mem);
      const best = pickBestPlayableStream(guarded.filter((s) => Boolean(s.url)));
      if (best) {
        setPlayback({
          contentId: targetContentId,
          seriesId: cw.mediaType === "series" ? detailItem.id : null,
          mediaType: cw.mediaType,
          streamId: targetStreamId,
          title: targetEpisodeLabel ? `${cw.title} · ${targetEpisodeLabel}` : cw.title,
          posterUrl: cw.posterUrl,
          backdropUrl: cw.backdropUrl,
          expectedRuntimeMinutes: null,
          episodeId: targetEpisodeId,
          episodeLabel: targetEpisodeLabel,
          nextEpisode: nextEp,
          source: best,
          allSources: guarded.filter((s) => Boolean(s.url)),
          resumePositionMs: resumeMs,
        });
        return;
      }
    }
    setSelectedMedia(detailItem);
  };

  const handleSwitchEpisode = async (
    ep: EpisodeItem,
    reason: EpisodeReason,
    knownEpisodes?: EpisodeItem[]
  ) => {
    const active = playbackRef.current;
    if (!active) return;
    const originalStreamId = active.streamId;
    const ticket = episodeChoiceGateRef.current.advance();
    setEpisodeSwitchLoadingId(ep.id);
    setEpisodeSwitchMissing(null);

    const isAutoPlay = reason !== "MANUAL";
    const transition = onStillWatchingEpisodeTransition({
      currentConsecutiveAutoPlays: consecutiveAutoPlaysRef.current,
      isAutoPlay,
      enabled: state.playbackPrefs.stillWatchingEnabled !== false,
      threshold: state.playbackPrefs.stillWatchingEpisodes ?? 3,
    });

    const found = await getMediaStreams(active.mediaType, ep.id).catch(() => []);
    if (
      !episodeChoiceGateRef.current.accepts(
        ticket,
        originalStreamId,
        playbackRef.current?.streamId ?? null
      )
    ) {
      return;
    }

    const sid = resolvePlaybackSeriesId(active.mediaType, active.seriesId, active.contentId);
    const pref = sid
      ? (stateRef.current.seriesPreferences ?? {})[
          seriesPreferenceStorageKey(activeProfile.id, sid)
        ] ?? null
      : null;
    const mem = sid
      ? stateRef.current.sourceMemory.find((m) => m.key === `${active.mediaType}:${sid}`) ?? null
      : null;
    const guarded = guardAndSortStreams(found, mem);
    const playable = guarded.filter((s) => Boolean(s.url));
    // Prefer the series' remembered addon if present
    const preferredPlayable = pref?.preferredAddonId
      ? [
          ...playable.filter((s) => s.addonId === pref.preferredAddonId),
          ...playable.filter((s) => s.addonId !== pref.preferredAddonId),
        ]
      : playable;
    const best = pickBestPlayableStream(preferredPlayable);
    setEpisodeSwitchLoadingId(null);

    if (!best) {
      if (closeOnEpisodeSwitchFailure(reason)) {
        setPlayback(null);
      } else {
        setEpisodeSwitchMissing(ep);
      }
      return;
    }

    consecutiveAutoPlaysRef.current = transition.nextConsecutiveAutoPlays;
    let nextEp: EpisodeItem | null = null;
    if (knownEpisodes && knownEpisodes.length > 0) {
      const ord = orderedPlayerEpisodes(knownEpisodes);
      const idx = ord.findIndex((e) => e.id === ep.id);
      nextEp = idx >= 0 && idx + 1 < ord.length ? ord[idx + 1] : null;
    }
    const baseTitle = active.title.split(" · S")[0];
    setEpisodeSwitchMissing(null);
    setPlayback({
      ...active,
      streamId: ep.id,
      episodeId: ep.id,
      episodeLabel: `S${ep.season}E${ep.episode}`,
      synopsis: ep.overview ?? null,
      pauseForStillWatching: transition.shouldPauseAndPrompt,
      title: `${baseTitle} · S${ep.season}E${ep.episode}`,
      nextEpisode: nextEp,
      source: best,
      allSources: preferredPlayable,
      resumePositionMs: 0,
    });
  };

  const handleNextEpisode = async (reason: EpisodeReason = "MANUAL") => {
    const ep = playbackRef.current?.nextEpisode;
    if (!ep) return;
    await handleSwitchEpisode(ep, reason);
  };

  if (!loaded) {
    return (
      <div className="q-app">
        <TitleBar brand={strings.brand} theme={effectiveTheme} safeMode={safeMode.safeModeActive} />
      </div>
    );
  }

  const hasEnabledAddons = state.addons.some((a) => a.enabled && !a.unresolved);
  const isTopBar = state.navigationStyle === "TOP_BAR";

  return (
    <div className="q-app" style={{ zoom: playback ? "100%" : `${state.uiScalePercent}%` }}>
      {!playback && !isFullscreen && (
        <TitleBar brand={strings.brand} theme={effectiveTheme} safeMode={safeMode.safeModeActive} />
      )}
      {!playback && (
        <FullscreenButton
          isFullscreen={isFullscreen}
          topOffsetPx={(!pickerOpen && isTopBar ? 104 : 54) - (isFullscreen ? 38 : 0)}
          enterLabel={strings.enterFullscreen}
          exitLabel={strings.exitFullscreen}
          onToggle={toggleAppFullscreen}
        />
      )}

      {pickerOpen ? (
        <div style={{ display: playback ? "none" : "flex", flex: 1, minHeight: 0 }}>
          <ProfilePicker
            profiles={state.profiles}
            activeProfileId={state.activeProfileId}
            isLaunchGate={isLaunchGate}
            unlockedProfileId={unlockedProfileId}
            strings={strings}
            onSelectProfile={(id, unlockedNow) => {
              const changed = id !== state.activeProfileId;
              updateState((s) => ({ ...s, activeProfileId: id }));
              if (unlockedNow || unlockedProfileId !== id) {
                setUnlockedProfileId(id);
              }
              setIsLaunchGate(false);
              setPickerOpen(false);
              // v1.12.0: choosing the same profile no longer resets the tab or closes Details
              if (changed) {
                detailsBackStackRef.current = [];
                setSelectedMedia(null);
                setTab("home");
              }
            }}
            onCreateProfile={(profile) => {
              updateState((s) => ({
                ...s,
                profiles: upsertById(s.profiles, profile),
                activeProfileId: profile.id,
              }));
              setUnlockedProfileId(profile.id);
              setIsLaunchGate(false);
              setPickerOpen(false);
              setSelectedMedia(null);
              setTab("home");
            }}
            onSaveProfile={(updated) => {
              updateState((s) => ({
                ...s,
                profiles: upsertById(s.profiles, updated),
              }));
            }}
            onPinStateUpdated={(nextState) => {
              updateState((s) => ({
                ...s,
                profiles: nextState.profiles,
              }));
            }}
            onDeleteProfile={(profileId) => {
              updateState((s) => {
                if (s.profiles.length <= 1) return s;
                const remaining = s.profiles.filter((x) => x.id !== profileId);
                return {
                  ...s,
                  profiles: remaining,
                  activeProfileId:
                    s.activeProfileId === profileId ? remaining[0].id : s.activeProfileId,
                  seriesPreferences: removeSeriesPreferencesForProfile(
                    s.seriesPreferences ?? {},
                    profileId
                  ),
                };
              });
            }}
            onDismiss={() => {
              setIsLaunchGate(false);
              setPickerOpen(false);
            }}
          />
        </div>
      ) : requiresSingleProfileLaunchPin(state.profiles, activeProfile, unlockedProfileId) ? (
        <div style={{ display: "flex", flex: 1, minHeight: 0 }}>
          <SingleProfileLaunchPinGate
            profile={activeProfile}
            strings={strings}
            verifyPin={(raw) => profileVerifyPin(activeProfile.id, raw)}
            onUnlocked={(id) => {
              setUnlockedProfileId(id);
              setIsLaunchGate(false);
            }}
          />
        </div>
      ) : (
        <div
          className={`q-shell ${isTopBar ? "top-nav" : ""}`}
          style={{ display: playback ? "none" : undefined }}
        >
          <ProfileBackgroundLayer
            profile={activeProfile}
            theme={effectiveTheme}
            amoledPureBlack={effectiveAmoled}
            safeMode={safeMode.safeModeActive}
          />

          <NavRail
            tab={tab}
            activeProfile={activeProfile}
            theme={state.theme}
            navigationStyle={state.navigationStyle}
            sidebarAutoHide={state.sidebarAutoHide}
            amoledPureBlack={effectiveAmoled}
            showUpdateDot={shouldShowUpdateDot(appUpdate)}
            strings={strings}
            onSelectTab={(nextTab) => {
              setSelectedMedia(null);
              setOpenDiagFlag(false);
              setTab(nextTab);
            }}
            onOpenProfiles={() => {
              setIsLaunchGate(false);
              setPickerOpen(true);
            }}
          />

          <main ref={mainScrollRef} className="q-main" style={{ position: "relative", zIndex: 2 }}>
            {selectedMedia ? (
              <DetailView
                item={selectedMedia}
                activeProfileId={activeProfile.id}
                profileProgress={profileProgress}
                isFavorite={profileFavorites.some((f) => f.contentId === selectedMedia.id)}
                savedProgress={profileProgress.find((p) => p.contentId === selectedMedia.id) ?? null}
                playbackPrefs={state.playbackPrefs}
                pluginsEnabled={state.pluginsEnabled}
                pluginRepos={state.pluginRepos}
                safeModeActive={safeMode.safeModeActive}
                hideEpisodeSpoilers={Boolean(state.homePrefs.hideEpisodeSpoilers)}
                isArabic={isArabic}
                sourceMemory={state.sourceMemory}
                codecMemory={state.codecMemory ?? {}}
                seriesPreference={
                  selectedMedia.mediaType === "series"
                    ? (state.seriesPreferences ?? {})[
                        seriesPreferenceStorageKey(activeProfile.id, selectedMedia.id)
                      ] ?? null
                    : null
                }
                strings={strings}
                externalPlayerLabel={runtime.detectedExternalPlayer}
                onBack={handleDetailsBack}
                onOpenRelatedMedia={handleOpenRelatedMedia}
                onToggleFavorite={() => {
                  const profileId = activeProfile.id;
                  const media = selectedMedia;
                  const favKey = `${profileId}:${media.id}`;
                  const existingAtClick = state.favorites.find(
                    (f) => f.profileId === profileId && f.contentId === media.id
                  );
                  const shouldAdd = !existingAtClick;
                  const addTs = Math.max(
                    Date.now(),
                    (lastFavDeletedAtRef.current.get(favKey) ?? 0) + 1
                  );
                  const favItem = {
                    profileId,
                    contentId: media.id,
                    title: media.title,
                    mediaType: media.mediaType,
                    posterUrl: media.posterUrl,
                    backdropUrl: media.backdropUrl,
                    year: media.year,
                    rating: media.rating,
                    updatedAt: addTs,
                  };
                  updateState(
                    (prev) => ({
                      ...prev,
                      favorites: setFavoritePresence(prev.favorites, favItem, shouldAdd),
                    }),
                    (prev) => {
                      if (!shouldAdd) {
                        const prevEntry = prev.favorites.find(
                          (f) => f.profileId === profileId && f.contentId === media.id
                        );
                        const deletedAt = Math.max(
                          Date.now(),
                          (prevEntry?.updatedAt ?? existingAtClick?.updatedAt ?? 0) + 1
                        );
                        lastFavDeletedAtRef.current.set(favKey, deletedAt);
                        if (signedInRef.current) {
                          void recordFavoriteDeletion(profileId, media.id, deletedAt);
                        }
                      }
                    }
                  );
                }}
                onToggleMovieWatched={handleToggleMovieWatched}
                onToggleEpisodeWatched={handleToggleEpisodeWatched}
                onToggleSeasonWatched={handleToggleSeasonWatched}
                onPluginOutcome={handlePluginOutcome}
                onPlaySource={({
                  source,
                  allSources,
                  streamId,
                  title,
                  expectedRuntimeMinutes,
                  episodeId,
                  episodeLabel,
                  nextEpisode,
                  startPositionMs,
                }) => {
                  setPlayback({
                    contentId: selectedMedia.id,
                    seriesId: selectedMedia.mediaType === "series" ? selectedMedia.id : null,
                    mediaType: selectedMedia.mediaType,
                    streamId,
                    title,
                    posterUrl: selectedMedia.posterUrl,
                    backdropUrl: selectedMedia.backdropUrl,
                    expectedRuntimeMinutes,
                    episodeId,
                    episodeLabel,
                    nextEpisode,
                    source,
                    allSources,
                    resumePositionMs: startPositionMs,
                  });
                }}
              />
            ) : tab === "home" ? (
              <HomeView
                rows={catalogRows}
                collections={state.collections}
                homeRowOrder={state.homeRowOrder}
                continueWatching={profileProgress}
                newEpisodeBadges={newEpisodeBadges}
                loading={loadingHome}
                hasAddons={hasEnabledAddons || hasEnabledServers || catalogRows.length > 0}
                homePrefs={state.homePrefs}
                safeModeActive={safeMode.safeModeActive}
                updateState={appUpdate}
                strings={strings}
                onSelectMedia={handleSelectMediaItem}
                onResumeProgress={(cw) => void handleResumeFromHome(cw)}
                onRefresh={() => void reloadHomeCatalogs()}
                onBrowseWebdav={(serverId, serverName) => setWebdavBrowser({ serverId, serverName })}
                onRemoveContinueWatching={handleRemoveContinueWatching}
                onMarkContinueWatchingWatched={handleMarkContinueWatchingWatched}
                onOpenCollectionFolder={(folder) => setOpenCollectionFolder(folder)}
                onOpenUpdateWhatsNew={() => setShowUpdateWhatsNew(true)}
                onStartOrInstallUpdate={handleStartOrInstallUpdate}
                onCancelUpdateDownload={handleCancelUpdateDownload}
                onDismissUpdate={handleDismissUpdate}
                onOpenAccount={() => {
                  setSettingsStartSection("account");
                  setTab("settings");
                }}
                onOpenAddons={() => {
                  setSettingsStartSection("addons");
                  setTab("settings");
                }}
                onRestartNormally={() => void handleRestartNormally()}
                onOpenDiagnostics={() => {
                  setSettingsStartSection("about");
                  setOpenDiagFlag(true);
                  setTab("settings");
                }}
              />
            ) : tab === "discover" ? (
              <DiscoverView
                profileId={activeProfile.id}
                appLanguage={effectiveLang}
                addons={state.addons}
                watchedMovieIds={watchedMovieIds}
                showRating={state.homePrefs.showPosterRatings}
                showLabels={state.homePrefs.showPosterLabels}
                strings={strings}
                onSelectMedia={handleSelectMediaItem}
                onOpenAddons={() => {
                  setSettingsStartSection("addons");
                  setTab("settings");
                }}
              />
            ) : tab === "search" ? (
              <div style={{ display: "flex", flexDirection: "column", gap: 22, maxWidth: 1120 }}>
                <h1 className="q-serif-title" style={{ fontSize: 30 }}>
                  {strings.searchTitle}
                </h1>
                <div className="q-glass-card" style={{ display: "flex", gap: 10, alignItems: "center" }}>
                  <Search size={18} color="var(--q-text-muted)" />
                  <input
                    ref={searchInputRef}
                    className="q-input"
                    value={searchQuery}
                    onFocus={() => {
                      searchSessionRef.current.gridHasFocus = false;
                    }}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void runSearch(true);
                    }}
                    placeholder={strings.searchPlaceholder}
                  />
                  <button
                    className="q-btn primary"
                    disabled={!searchQuery.trim() || (!hasEnabledAddons && !hasEnabledServers)}
                    onClick={() => void runSearch(true)}
                  >
                    {strings.searchBtn}
                  </button>
                </div>

                {!hasEnabledAddons && !hasEnabledServers ? (
                  <div style={{ fontSize: 13.5, color: "var(--q-text-muted)" }}>{strings.searchNeedAddons}</div>
                ) : searchError ? (
                  <div className="q-glass-card" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                    <span style={{ fontSize: 13.5, color: "#fca5a5" }}>{strings.searchConnectionError}</span>
                    <button className="q-btn primary" onClick={() => void runSearch(true)}>
                      {strings.retryBtn}
                    </button>
                  </div>
                ) : searchResults.length > 0 ? (
                  <div
                    style={{ display: "flex", flexWrap: "wrap", gap: 18 }}
                    onFocus={() => {
                      searchSessionRef.current.gridHasFocus = true;
                    }}
                  >
                    {searchResults.map((item) => {
                      const cKey = `${item.mediaType}_${item.id}`;
                      return (
                        <div
                          key={cKey}
                          data-card-key={cKey}
                          tabIndex={0}
                          onFocus={() => {
                            searchSessionRef.current.gridHasFocus = true;
                          }}
                        >
                          <PosterCard
                            item={item}
                            showRating={state.homePrefs.showPosterRatings}
                            showLabels={state.homePrefs.showPosterLabels}
                            watched={isMovieWatched(item, watchedMovieIds)}
                            onClick={() => {
                              scrollByTabRef.current.search = mainScrollRef.current?.scrollTop ?? 0;
                              focusedCardKeyByTabRef.current.search = cKey;
                              handleSelectMediaItem(item);
                            }}
                          />
                        </div>
                      );
                    })}
                  </div>
                ) : searching ? (
                  <div style={{ fontSize: 13.5, color: "#cbd5e1" }}>{strings.loadingCatalogs}</div>
                ) : shouldShowSearchNoResults({
                    query: searchQuery,
                    results: searchResults,
                    isSearching: searching,
                    completedQuery: searchCompletedQuery,
                    searchError,
                  }) ? (
                  <div style={{ fontSize: 13.5, color: "var(--q-text-muted)" }}>{strings.searchEmpty}</div>
                ) : null}
              </div>
            ) : tab === "library" ? (
              <div style={{ display: "flex", flexDirection: "column", gap: 24, maxWidth: 1120 }}>
                <h1 className="q-serif-title" style={{ fontSize: 30 }}>
                  {strings.libraryTitle}
                </h1>
                {profileFavorites.length === 0 && profileProgress.length === 0 ? (
                  <div className="q-glass-card" style={{ display: "flex", alignItems: "center", gap: 12, color: "var(--q-text-muted)" }}>
                    <Bookmark size={20} />
                    <span style={{ fontSize: 14 }}>{strings.libraryEmpty}</span>
                  </div>
                ) : (
                  <>
                    {profileFavorites.length > 0 && (
                      <section style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                        <h2 className="q-serif-title" style={{ fontSize: 20 }}>
                          {strings.favoritesTitle} ({profileFavorites.length})
                        </h2>
                        <div style={{ display: "flex", flexWrap: "wrap", gap: 18 }}>
                          {profileFavorites.map((fav) => {
                            const libKey = `lib_${fav.profileId}_${fav.contentId}`;
                            return (
                              <div key={libKey} data-card-key={libKey} tabIndex={0}>
                                <PosterCard
                                  item={{
                                    id: fav.contentId,
                                    mediaType: fav.mediaType,
                                    title: fav.title,
                                    posterUrl: fav.posterUrl,
                                    backdropUrl: fav.backdropUrl,
                                    logoUrl: null,
                                    year: fav.year,
                                    rating: fav.rating,
                                    description: null,
                                    genres: [],
                                  }}
                                  showRating={state.homePrefs.showPosterRatings}
                                  showLabels={state.homePrefs.showPosterLabels}
                                  watched={
                                    fav.mediaType === "movie" && watchedMovieIds.has(fav.contentId)
                                  }
                                  onClick={() => {
                                    scrollByTabRef.current.library = mainScrollRef.current?.scrollTop ?? 0;
                                    focusedCardKeyByTabRef.current.library = libKey;
                                    handleSelectMediaItem({
                                      id: fav.contentId,
                                      mediaType: fav.mediaType,
                                      title: fav.title,
                                      posterUrl: fav.posterUrl,
                                      backdropUrl: fav.backdropUrl,
                                      logoUrl: null,
                                      year: fav.year,
                                      rating: fav.rating,
                                      description: null,
                                      genres: [],
                                    });
                                  }}
                                />
                              </div>
                            );
                          })}
                        </div>
                      </section>
                    )}
                  </>
                )}
              </div>
            ) : (
              <SettingsView
                key={`${settingsStartSection}_${openDiagFlag}`}
                state={state}
                account={account}
                runtime={runtime}
                safeMode={safeMode}
                updateState={appUpdate}
                unlockedProfileId={unlockedProfileId}
                strings={strings}
                initialSection={settingsStartSection}
                openDiagnosticsOnMount={openDiagFlag}
                onUpdateState={updateState}
                onAccountSynced={(nextAcc, nextState) => {
                  if (!nextAcc.isSignedIn) {
                    updaterLogRef.current = [];
                    inFlightSyncsRef.current.clear();
                  }
                  setAccount(nextAcc);
                  setState(nextState);
                  void reloadHomeCatalogs();
                }}
                onAddonsChanged={() => void reloadHomeCatalogs()}
                onDebridChanged={() => scheduleDebouncedPush(false)}
                onServersChanged={() => {
                  void reloadHomeCatalogs();
                  scheduleDebouncedPush(false);
                }}
                onBrowseWebdav={(serverId, serverName) => setWebdavBrowser({ serverId, serverName })}
                onPlayCloudUrl={(title, url, serviceLabel) => {
                  const cloudSource: StreamSource = {
                    addonId: `debrid:${serviceLabel.toLowerCase()}`,
                    addonName: serviceLabel,
                    title,
                    description: "",
                    url,
                    infoHash: null,
                    filename: title,
                    sizeLabel: null,
                    qualityBadge: null,
                    origin: "addon",
                  };
                  setPlayback({
                    contentId: `cloud_${Date.now().toString(36)}`,
                    mediaType: "movie",
                    streamId: `cloud_${Date.now().toString(36)}`,
                    title,
                    posterUrl: null,
                    backdropUrl: null,
                    expectedRuntimeMinutes: null,
                    nextEpisode: null,
                    source: cloudSource,
                    allSources: [cloudSource],
                    resumePositionMs: 0,
                  });
                }}
                onRestartNormally={() => void handleRestartNormally()}
                onCheckUpdate={handleCheckUpdateManual}
                onSetUpdateChannel={handleSetUpdateChannel}
                onSetShowWhatsNewAfterUpdate={handleSetShowWhatsNewAfterUpdate}
                onOpenUpdateWhatsNew={() => setShowUpdateWhatsNew(true)}
                onStartOrInstallUpdate={handleStartOrInstallUpdate}
                onCancelUpdateDownload={handleCancelUpdateDownload}
                onOpenShortcuts={() => setShowShortcuts(true)}
              />
            )}
          </main>
        </div>
      )}

      {openCollectionFolder && (
        <CollectionFolderModal
          folder={openCollectionFolder}
          showRating={state.homePrefs.showPosterRatings}
          showLabels={state.homePrefs.showPosterLabels}
          strings={strings}
          onClose={() => setOpenCollectionFolder(null)}
          onSelectMedia={handleSelectMediaItem}
        />
      )}

      {webdavBrowser && (
        <WebDavBrowserModal
          serverId={webdavBrowser.serverId}
          serverName={webdavBrowser.serverName}
          strings={strings}
          onClose={() => setWebdavBrowser(null)}
          onPlayVideo={(entry: WebDavEntry) => {
            setWebdavBrowser(null);
            void playDirectDavItem(entry.itemId, entry.name);
          }}
        />
      )}

      {playback && (
        <VideoPlayerModal
          title={playback.title}
          mediaType={playback.mediaType}
          streamId={playback.streamId}
          seriesId={resolvePlaybackSeriesId(
            playback.mediaType,
            playback.seriesId,
            playback.contentId
          )}
          seriesSkipTimingsMap={state.seriesSkipTimings ?? {}}
          episodeLabel={playback.episodeLabel ?? null}
          synopsis={playback.synopsis ?? null}
          nextEpisodeLabel={
            playback.nextEpisode
              ? `S${playback.nextEpisode.season}E${playback.nextEpisode.episode}`
              : null
          }
          nextEpisodeTitle={playback.nextEpisode?.title ?? null}
          pauseForStillWatching={Boolean(playback.pauseForStillWatching)}
          hideEpisodeSpoilers={Boolean(state.homePrefs.hideEpisodeSpoilers)}
          episodeProgressItems={profileProgress}
          episodeSwitchLoadingId={episodeSwitchLoadingId}
          episodeSwitchMissing={episodeSwitchMissing}
          onSelectEpisode={(ep, allEps) => void handleSwitchEpisode(ep, "MANUAL", allEps)}
          onUserInput={() => {
            consecutiveAutoPlaysRef.current = 0;
          }}
          initialSource={playback.source}
          allSources={playback.allSources}
          expectedRuntimeMinutes={playback.expectedRuntimeMinutes}
          resumePositionMs={playback.resumePositionMs}
          subtitlePrefs={state.subtitlePrefs}
          playbackPrefs={state.playbackPrefs}
          strings={strings}
          externalPlayerLabel={runtime.detectedExternalPlayer}
          hasNextEpisode={Boolean(playback.nextEpisode)}
          isLastSeasonEpisode={isLastEpisodeOfSeason(
            playback.mediaType,
            playback.nextEpisode
          )}
          seriesPreference={(() => {
            const sid = resolvePlaybackSeriesId(
              playback.mediaType,
              playback.seriesId,
              playback.contentId
            );
            return sid
              ? (state.seriesPreferences ?? {})[
                  seriesPreferenceStorageKey(activeProfile.id, sid)
                ] ?? null
              : null;
          })()}
          onSaveSeriesAudioPref={(lang, label) => {
            const sid = resolvePlaybackSeriesId(
              playback.mediaType,
              playback.seriesId,
              playback.contentId
            );
            if (!sid) return;
            const k = seriesPreferenceStorageKey(activeProfile.id, sid);
            const merged = mergeSeriesAudioPref(
              (stateRef.current.seriesPreferences ?? {})[k],
              lang,
              label
            );
            updateState((prev) => ({
              ...prev,
              seriesPreferences: { ...(prev.seriesPreferences ?? {}), [k]: merged },
            }));
          }}
          onSaveSeriesSubtitlePref={(disabled, lang, label) => {
            const sid = resolvePlaybackSeriesId(
              playback.mediaType,
              playback.seriesId,
              playback.contentId
            );
            if (!sid) return;
            const k = seriesPreferenceStorageKey(activeProfile.id, sid);
            const merged = mergeSeriesSubtitlePref(
              (stateRef.current.seriesPreferences ?? {})[k],
              disabled,
              lang,
              label
            );
            updateState((prev) => ({
              ...prev,
              seriesPreferences: { ...(prev.seriesPreferences ?? {}), [k]: merged },
            }));
          }}
          onRecordCodecOutcome={handleRecordCodecOutcome}
          onNextEpisode={(isAutoPlay) =>
            void handleNextEpisode(isAutoPlay ? "ENDED" : "MANUAL")
          }
          onOpenShortcuts={() => setShowShortcuts(true)}
          onRecordSourceSuccess={(src) =>
            handleRecordSourceSuccess(
              playback.mediaType,
              resolvePlaybackSeriesId(playback.mediaType, playback.seriesId, playback.contentId) ??
                playback.contentId,
              src
            )
          }
          onUpdateSubtitlePrefs={(patch) =>
            updateState((s) => ({
              ...s,
              subtitlePrefs: { ...s.subtitlePrefs, ...patch },
            }))
          }
          onSaveProgress={(posMs, durMs) => {
            const savedAt = Date.now();
            const profileId = activeProfile.id;
            const entry: WatchProgressItem = {
              profileId,
              contentId: playback.contentId,
              title: playback.title,
              mediaType: playback.mediaType,
              posterUrl: playback.posterUrl,
              backdropUrl: playback.backdropUrl,
              positionMs: posMs,
              durationMs: durMs,
              episodeId: playback.episodeId ?? null,
              episodeLabel: playback.episodeLabel ?? null,
              updatedAt: savedAt,
            };
            updateState((prev) => ({
              ...prev,
              progress: [
                entry,
                ...prev.progress.filter(
                  (p) => !(p.profileId === profileId && p.contentId === entry.contentId)
                ),
              ],
            }));
          }}
          onClose={() => {
            setPlayback(null);
            void syncFullscreenState();
          }}
        />
      )}

      {/* Step 16: Pre-update What's new dialog */}
      {showUpdateWhatsNew && appUpdate.available && (
        <WhatsNewDialog
          version={appUpdate.available.version}
          entries={getUpdateEntriesForDialog(appUpdate.available)}
          strings={strings}
          primaryLabel={
            appUpdate.download.phase === "ready"
              ? strings.updateDownloadReadyBtn
              : strings.updateBtn
          }
          secondaryLabel={strings.updateLaterBtn}
          onPrimary={handleStartOrInstallUpdate}
          onSecondary={() => setShowUpdateWhatsNew(false)}
          onClose={() => setShowUpdateWhatsNew(false)}
        />
      )}

      {/* Step 16: One-time post-update What's new dialog */}
      {!showUpdateWhatsNew &&
        !showInstallConfirm &&
        !pickerOpen &&
        !playback &&
        appUpdate.pendingPostUpdate && (
          <WhatsNewDialog
            version={appUpdate.pendingPostUpdate.version}
            entries={appUpdate.pendingPostUpdate.entries}
            strings={strings}
            primaryLabel={strings.updateGotItBtn}
            onPrimary={handleConsumePostUpdate}
            onClose={handleConsumePostUpdate}
          />
        )}

      {/* Step 16: User-consent-only install confirmation with SmartScreen warning */}
      {showInstallConfirm &&
        appUpdate.available &&
        appUpdate.download.phase === "ready" && (
          <UpdateInstallConfirmDialog
            version={appUpdate.available.version}
            strings={strings}
            onConfirm={handleConfirmInstallUpdate}
            onLater={() => setShowInstallConfirm(false)}
          />
        )}

      {/* Feature 2: Keyboard shortcuts help overlay */}
      {showShortcuts && (
        <ShortcutsModal strings={strings} onClose={() => setShowShortcuts(false)} />
      )}

      {/* Feature 5: Browser link confirmation / notice dialog (deferred until player closes) */}
      {(() => {
        const nextAction =
          !pickerOpen && !showShortcuts
            ? pickNextDeepLinkToShow(
                deepLinkQueue.map((e) => e.action),
                Boolean(playback)
              )
            : null;
        if (!nextAction) return null;
        const activeEntry = deepLinkQueue[0];
        if (!activeEntry) return null;
        return (
          <DeepLinkModal
            key={activeEntry.id}
            action={activeEntry.action}
            strings={strings}
            onInstalled={(nextState) => {
              updateState((prev) => ({ ...prev, addons: nextState.addons }));
              void reloadHomeCatalogs();
            }}
            onClose={() => {
              setDeepLinkQueue((prev) => prev.filter((e) => e.id !== activeEntry.id));
            }}
          />
        );
      })()}
    </div>
  );
}
