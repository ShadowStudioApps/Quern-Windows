import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Bookmark, Search } from "lucide-react";
import { DetailView } from "./components/DetailView";
import { FullscreenButton } from "./components/FullscreenButton";
import { HomeView, PosterCard } from "./components/HomeView";
import { NavRail } from "./components/NavRail";
import { SingleProfileLaunchPinGate } from "./components/PinKeypadModal";
import { ProfileBackgroundLayer } from "./components/ProfileBackground";
import { ProfilePicker } from "./components/ProfilePicker";
import { SettingsSection, SettingsView } from "./components/SettingsView";
import { TitleBar } from "./components/TitleBar";
import { VideoPlayerModal } from "./components/VideoPlayerModal";
import {
  effectiveStartPositionMs,
  guardAndSortStreams,
  isTextPlaceholder,
  pickBestPlayableStream,
} from "./data/sourceStreamGuard";
import { requiresSingleProfileLaunchPin } from "./data/pinPolicy";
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
  consumeCrashRecovery,
  fetchHomeCatalogs,
  getAccountState,
  getMediaStreams,
  getRuntimeInfo,
  getSafeModeStatus,
  loadDesktopState,
  markHomeStable,
  prepareNormalRestart,
  profileVerifyPin,
  recordCrash,
  recordFavoriteDeletion,
  recordLocalMetric,
  saveCrashRecovery,
  saveDesktopState,
  searchAllAddons,
} from "./data/storage";
import { applyThemeCssVars } from "./data/themes";
import { STRINGS } from "./i18n/strings";
import {
  AppTab,
  CatalogRow,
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
  mediaType: string;
  streamId: string;
  title: string;
  posterUrl: string | null;
  backdropUrl: string | null;
  expectedRuntimeMinutes: number | null;
  episodeId?: string;
  episodeLabel?: string;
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
    appVersion: "1.12.0",
    platform: "windows",
    dataDir: "%APPDATA%\\Quern",
    syncSection: "settings_desktop",
    detectedExternalPlayer: null,
  });

  const [catalogRows, setCatalogRows] = useState<CatalogRow[]>([]);
  const [loadingHome, setLoadingHome] = useState(false);
  const [selectedMedia, setSelectedMedia] = useState<MediaItem | null>(null);
  const [playback, setPlayback] = useState<ActivePlayback | null>(null);

  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<MediaItem[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchRan, setSearchRan] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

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
    return () => {
      window.removeEventListener("resize", onResize);
      document.removeEventListener("fullscreenchange", onResize);
    };
  }, [syncFullscreenState]);

  // Global F11 toggle and conditional Esc exit (only when no player, dialog or text field handles Esc)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "F11") {
        e.preventDefault();
        toggleAppFullscreen();
        return;
      }
      if (e.key === "Escape" && isFullscreen && !playback && !e.defaultPrevented) {
        if (document.querySelector(".q-modal-backdrop")) return;
        const active = document.activeElement as HTMLElement | null;
        if (
          active &&
          (active.tagName === "INPUT" ||
            active.tagName === "TEXTAREA" ||
            active.tagName === "SELECT" ||
            active.isContentEditable)
        ) {
          return;
        }
        e.preventDefault();
        void setWindowFullscreen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isFullscreen, playback, toggleAppFullscreen, setWindowFullscreen]);

  const inDetailsRef = useRef(false);
  const launchTsRef = useRef(Date.now());
  const firstRowLoggedRef = useRef(false);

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

  const reloadHomeCatalogs = useCallback(async () => {
    setLoadingHome(true);
    try {
      const rows = await fetchHomeCatalogs();
      setCatalogRows(rows);
      if (rows.length > 0 && !firstRowLoggedRef.current) {
        firstRowLoggedRef.current = true;
        void recordLocalMetric(
          "HOME_FIRST_ROW",
          Date.now() - launchTsRef.current,
          `${rows.length} rows loaded`
        );
      }
    } catch {
      setCatalogRows([]);
    } finally {
      setLoadingHome(false);
    }
  }, []);

  useEffect(() => {
    void (async () => {
      const [loadedState, acc, info, sm, recovery] = await Promise.all([
        loadDesktopState(),
        getAccountState(),
        getRuntimeInfo(),
        getSafeModeStatus(),
        consumeCrashRecovery(),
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
      if (cleanState.addons.some((a) => a.enabled && !a.unresolved)) {
        void reloadHomeCatalogs();
      }
    })();
  }, [reloadHomeCatalogs]);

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

  // Apply Crystal Theme + AMOLED Pure Black CSS variables (Safe Mode forces ONYX, AMOLED off)
  const effectiveTheme = safeMode.safeModeActive ? "ONYX" : state.theme;
  const effectiveAmoled = safeMode.safeModeActive ? false : state.amoledPureBlack;

  useEffect(() => {
    applyThemeCssVars(effectiveTheme, effectiveAmoled);
  }, [effectiveTheme, effectiveAmoled]);

  const strings = STRINGS[state.language];
  const activeProfile =
    state.profiles.find((p) => p.id === state.activeProfileId) ?? state.profiles[0];

  useEffect(() => {
    document.documentElement.lang = state.language;
    document.documentElement.dir = state.language === "ar" ? "rtl" : "ltr";
  }, [state.language]);

  const pushTimerRef = useRef<number | null>(null);
  const signedInRef = useRef(false);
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
  }, [account.isSignedIn]);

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
        // ignore transient background sync/push failures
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

  // Periodic two-way sync every 10 minutes while signed in
  useEffect(() => {
    if (!loaded || !account.isSignedIn) return;
    const interval = window.setInterval(() => {
      void runTrackedSyncOrPush(() => accountSyncNow());
    }, 10 * 60 * 1000);
    return () => window.clearInterval(interval);
  }, [loaded, account.isSignedIn, runTrackedSyncOrPush]);

  const scheduleDebouncedPush = useCallback(
    (progressOnly: boolean) => {
      if (!signedInRef.current) return;
      if (pushTimerRef.current) window.clearTimeout(pushTimerRef.current);
      const delayMs = progressOnly ? 30_000 : 4_000;
      pushTimerRef.current = window.setTimeout(() => {
        pushTimerRef.current = null;
        if (!signedInRef.current) return;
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

  const runSearch = async () => {
    if (!searchQuery.trim()) return;
    setSearching(true);
    setSearchRan(true);
    try {
      const items = await searchAllAddons(searchQuery.trim());
      setSearchResults(items);
    } catch {
      setSearchResults([]);
    } finally {
      setSearching(false);
    }
  };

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
      updateState((prev) => ({
        ...prev,
        sourceMemory: upsertSourceMemory(prev.sourceMemory, entry, 100),
      }));
    },
    [updateState]
  );

  const handleResumeFromHome = async (cw: WatchProgressItem) => {
    const mediaItem: MediaItem = {
      id: cw.contentId,
      mediaType: cw.mediaType,
      title: cw.title,
      posterUrl: cw.posterUrl,
      backdropUrl: cw.backdropUrl,
      logoUrl: null,
      year: null,
      rating: null,
      description: null,
      genres: [],
    };
    if (state.homePrefs.continueWatchingAction === "resume_direct") {
      const streamId = cw.episodeId ?? cw.contentId;
      const found = await getMediaStreams(cw.mediaType, streamId).catch(() => []);
      const mem = state.sourceMemory.find((m) => m.key === `${cw.mediaType}:${cw.contentId}`) ?? null;
      const guarded = guardAndSortStreams(found, mem);
      const best = pickBestPlayableStream(guarded);
      if (best) {
        setPlayback({
          contentId: cw.contentId,
          mediaType: cw.mediaType,
          streamId,
          title: cw.episodeLabel ? `${cw.title} · ${cw.episodeLabel}` : cw.title,
          posterUrl: cw.posterUrl,
          backdropUrl: cw.backdropUrl,
          expectedRuntimeMinutes: null,
          episodeId: cw.episodeId ?? undefined,
          episodeLabel: cw.episodeLabel ?? undefined,
          nextEpisode: null,
          source: best,
          allSources: guarded.filter((s) => Boolean(s.url)),
          resumePositionMs: effectiveStartPositionMs(cw.positionMs, cw.durationMs),
        });
        return;
      }
    }
    setSelectedMedia(mediaItem);
  };

  const handleNextEpisode = async () => {
    if (!playback?.nextEpisode) return;
    const ep = playback.nextEpisode;
    const found = await getMediaStreams(playback.mediaType, ep.id).catch(() => []);
    const guarded = guardAndSortStreams(found);
    const playable = guarded.filter((s) => Boolean(s.url));
    const best = pickBestPlayableStream(playable);
    if (!best) {
      setPlayback(null);
      return;
    }
    const baseTitle = playback.title.split(" · S")[0];
    setPlayback({
      ...playback,
      streamId: ep.id,
      episodeId: ep.id,
      episodeLabel: `S${ep.season}E${ep.episode}`,
      title: `${baseTitle} · S${ep.season}E${ep.episode}`,
      nextEpisode: null,
      source: best,
      allSources: playable,
      resumePositionMs: 0,
    });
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
      {!playback && (
        <TitleBar brand={strings.brand} theme={effectiveTheme} safeMode={safeMode.safeModeActive} />
      )}
      {!playback && (
        <FullscreenButton
          isFullscreen={isFullscreen}
          topOffsetPx={!pickerOpen && isTopBar ? 104 : 54}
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
            navigationStyle={state.navigationStyle}
            sidebarAutoHide={state.sidebarAutoHide}
            amoledPureBlack={effectiveAmoled}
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

          <main className="q-main" style={{ position: "relative", zIndex: 2 }}>
            {selectedMedia ? (
              <DetailView
                item={selectedMedia}
                isFavorite={profileFavorites.some((f) => f.contentId === selectedMedia.id)}
                savedProgress={profileProgress.find((p) => p.contentId === selectedMedia.id) ?? null}
                playbackPrefs={state.playbackPrefs}
                pluginsEnabled={state.pluginsEnabled}
                pluginRepos={state.pluginRepos}
                safeModeActive={safeMode.safeModeActive}
                sourceMemory={state.sourceMemory}
                strings={strings}
                externalPlayerLabel={runtime.detectedExternalPlayer}
                onBack={() => setSelectedMedia(null)}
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
                loading={loadingHome}
                hasAddons={hasEnabledAddons}
                homePrefs={state.homePrefs}
                safeModeActive={safeMode.safeModeActive}
                strings={strings}
                onSelectMedia={(item) => setSelectedMedia(item)}
                onResumeProgress={(cw) => void handleResumeFromHome(cw)}
                onRefresh={() => void reloadHomeCatalogs()}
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
            ) : tab === "search" ? (
              <div style={{ display: "flex", flexDirection: "column", gap: 22, maxWidth: 1120 }}>
                <h1 className="q-serif-title" style={{ fontSize: 30 }}>
                  {strings.searchTitle}
                </h1>
                <div className="q-glass-card" style={{ display: "flex", gap: 10, alignItems: "center" }}>
                  <Search size={18} color="var(--q-text-muted)" />
                  <input
                    className="q-input"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void runSearch();
                    }}
                    placeholder={strings.searchPlaceholder}
                  />
                  <button
                    className="q-btn primary"
                    disabled={searching || !hasEnabledAddons}
                    onClick={() => void runSearch()}
                  >
                    {strings.searchBtn}
                  </button>
                </div>

                {!hasEnabledAddons ? (
                  <div style={{ fontSize: 13.5, color: "var(--q-text-muted)" }}>{strings.searchNeedAddons}</div>
                ) : searching ? (
                  <div style={{ fontSize: 13.5, color: "#cbd5e1" }}>{strings.loadingCatalogs}</div>
                ) : searchResults.length > 0 ? (
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 18 }}>
                    {searchResults.map((item) => (
                      <PosterCard
                        key={`${item.mediaType}_${item.id}`}
                        item={item}
                        showRating={state.homePrefs.showPosterRatings}
                        showLabels={state.homePrefs.showPosterLabels}
                        onClick={() => setSelectedMedia(item)}
                      />
                    ))}
                  </div>
                ) : searchRan ? (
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
                          {profileFavorites.map((fav) => (
                            <PosterCard
                              key={`${fav.profileId}_${fav.contentId}`}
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
                              onClick={() =>
                                setSelectedMedia({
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
                                })
                              }
                            />
                          ))}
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
                  if (nextState.addons.some((a) => a.enabled && !a.unresolved)) {
                    void reloadHomeCatalogs();
                  }
                }}
                onAddonsChanged={() => void reloadHomeCatalogs()}
                onDebridChanged={() => scheduleDebouncedPush(false)}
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
              />
            )}
          </main>
        </div>
      )}

      {playback && (
        <VideoPlayerModal
          title={playback.title}
          mediaType={playback.mediaType}
          streamId={playback.streamId}
          initialSource={playback.source}
          allSources={playback.allSources}
          expectedRuntimeMinutes={playback.expectedRuntimeMinutes}
          resumePositionMs={playback.resumePositionMs}
          subtitlePrefs={state.subtitlePrefs}
          playbackPrefs={state.playbackPrefs}
          strings={strings}
          externalPlayerLabel={runtime.detectedExternalPlayer}
          hasNextEpisode={Boolean(playback.nextEpisode)}
          onNextEpisode={() => void handleNextEpisode()}
          onRecordSourceSuccess={(src) =>
            handleRecordSourceSuccess(playback.mediaType, playback.contentId, src)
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
    </div>
  );
}
