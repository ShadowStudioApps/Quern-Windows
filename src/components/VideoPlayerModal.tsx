import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import Hls from "hls.js";
import {
  CheckCircle2,
  ExternalLink,
  Gauge,
  Layers,
  ListVideo,
  Maximize,
  Minimize,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  SkipForward,
  Subtitles,
  Upload,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import {
  isFinishedProgress,
  isShortPlaceholderDuration,
  requiredSustainedPlaybackMs,
} from "../data/sourceStreamGuard";
import {
  cancelSeekPreview,
  fetchIntroDbSegments,
  fetchSeekPreviewFrame,
  getMediaDetail,
  getMediaSubtitles,
  SeekPreviewFrameResult,
  listenSmtcCommand,
  listenTrayStopPlayback,
  listenTrayTogglePlay,
  loadSubtitleCues,
  mpvGetState,
  mpvIsAvailable,
  mpvPlay,
  mpvSeek,
  mpvSetAudioTrack,
  mpvSetPause,
  mpvSetSpeed,
  mpvSetSubDelay,
  mpvSetSubTrack,
  mpvSetVolume,
  mpvStop,
  mpvSyncBounds,
  openInExternalPlayer,
  parseLocalSubtitle,
  recordLocalMetric,
  smtcClear,
  smtcUpdate,
  traktScrobble,
  traySetPlaybackState,
} from "../data/storage";
import {
  resolvePlayerShortcut,
  stepPlaybackSpeed,
} from "../data/shortcuts";
import {
  matchPreferredTrack,
  resolvePreferredAudioTrack,
  SeriesPreference,
} from "../data/seriesPreferences";
import {
  EXIT_CONFIRM_WINDOW_MS,
  orderedPlayerEpisodes,
  resolveBackAction,
  shouldShowPauseScreen,
  STILL_WATCHING_TIMEOUT_SECONDS,
  visibleEpisodesPanel,
} from "../data/playerPolicy";
import { shouldMaskEpisode } from "../data/spoilerShield";
import {
  classifyChaptersToSegments,
  computeSegmentMarkerFractions,
  computeSkipSeekTarget,
  DetectedSkipSegments,
  episodeIntroStorageKey,
  extractImdbId,
  isInOutroWindow,
  isInRange,
  MediaChapter,
  normalizeChapters,
  parseSeasonEpisode,
  resolveChapterOrSegmentDisplay,
  resolveEffectiveSegments,
  SeriesSkipTimings,
  seriesSkipStorageKey,
  shouldAutoTriggerNextEpisode,
  shouldShowSkipIntro,
  shouldShowSkipOutroCard,
  shouldShowSkipRecap,
} from "../data/skipSegments";
import { QuernStrings } from "../i18n/strings";
import {
  EpisodeItem,
  MpvTrackItem,
  PlaybackPreferences,
  StreamSource,
  SubtitleCue,
  SubtitlePreferences,
  SubtitleTrack,
  WatchProgressItem,
  formatDuration,
} from "../model/state";

type HudPanel = null | "subtitles" | "sources" | "speed" | "audio" | "episodes";

function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export function VideoPlayerModal({
  title,
  mediaType,
  streamId,
  seriesId = null,
  seriesSkipTimingsMap = {},
  episodeLabel = null,
  synopsis = null,
  nextEpisodeLabel = null,
  nextEpisodeTitle = null,
  pauseForStillWatching = false,
  hideEpisodeSpoilers = false,
  episodeProgressItems = [],
  episodeSwitchLoadingId = null,
  episodeSwitchMissing = null,
  onSelectEpisode,
  onUserInput,
  initialSource,
  allSources,
  expectedRuntimeMinutes = null,
  resumePositionMs,
  subtitlePrefs,
  playbackPrefs,
  strings,
  externalPlayerLabel,
  hasNextEpisode,
  isLastSeasonEpisode = false,
  seriesPreference = null,
  onSaveSeriesAudioPref,
  onSaveSeriesSubtitlePref,
  onRecordCodecOutcome,
  onNextEpisode,
  onOpenShortcuts,
  onRecordSourceSuccess,
  onUpdateSubtitlePrefs,
  onSaveProgress,
  onClose,
}: {
  title: string;
  mediaType: string;
  streamId: string;
  seriesId?: string | null;
  seriesSkipTimingsMap?: Record<string, SeriesSkipTimings>;
  episodeLabel?: string | null;
  synopsis?: string | null;
  nextEpisodeLabel?: string | null;
  nextEpisodeTitle?: string | null;
  pauseForStillWatching?: boolean;
  hideEpisodeSpoilers?: boolean;
  episodeProgressItems?: WatchProgressItem[];
  episodeSwitchLoadingId?: string | null;
  episodeSwitchMissing?: EpisodeItem | null;
  onSelectEpisode?: (ep: EpisodeItem, allEpisodes: EpisodeItem[]) => void;
  onUserInput?: () => void;
  initialSource: StreamSource;
  allSources: StreamSource[];
  expectedRuntimeMinutes?: number | null;
  resumePositionMs: number;
  subtitlePrefs: SubtitlePreferences;
  playbackPrefs: PlaybackPreferences;
  strings: QuernStrings;
  externalPlayerLabel: string | null;
  hasNextEpisode: boolean;
  isLastSeasonEpisode?: boolean;
  seriesPreference?: SeriesPreference | null;
  onSaveSeriesAudioPref?: (lang: string | null, label: string | null) => void;
  onSaveSeriesSubtitlePref?: (disabled: boolean, lang: string | null, label: string | null) => void;
  onRecordCodecOutcome?: (source: StreamSource, succeeded: boolean) => void;
  onNextEpisode?: (isAutoPlay?: boolean) => void;
  onOpenShortcuts?: () => void;
  onRecordSourceSuccess?: (source: StreamSource) => void;
  onUpdateSubtitlePrefs: (patch: Partial<SubtitlePreferences>) => void;
  onSaveProgress: (positionMs: number, durationMs: number) => void;
  onClose: () => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const timelineRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const hlsRef = useRef<Hls | null>(null);
  const hideTimerRef = useRef<number | null>(null);
  const latestPosRef = useRef<{ cur: number; dur: number }>({ cur: 0, dur: 0 });
  const eofHandledRef = useRef(false);
  const failedUrlsRef = useRef<Set<string>>(new Set());
  const sustainedMsRef = useRef<number>(0);
  const lastTickRef = useRef<number>(0);
  const successRecordedRef = useRef<boolean>(false);
  const firstFrameLoggedRef = useRef<boolean>(false);
  const playStartMsRef = useRef<number>(Date.now());
  const shortRejectedRef = useRef<boolean>(false);
  const wasFullscreenOnOpenRef = useRef<boolean>(false);
  const seriesAudioAppliedRef = useRef<boolean>(false);
  const seriesSubAppliedRef = useRef<boolean>(false);
  const [seasonCompleteOpen, setSeasonCompleteOpen] = useState(false);

  const [engineMode, setEngineMode] = useState<"checking" | "mpv" | "html5">("checking");
  const [currentSource, setCurrentSource] = useState<StreamSource>(initialSource);
  const [failoverToast, setFailoverToast] = useState<string | null>(null);
  const [showPlaybackInfo, setShowPlaybackInfo] = useState(false);
  const [playing, setPlaying] = useState(true);
  const [buffering, setBuffering] = useState(true);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [bufferedEnd, setBufferedEnd] = useState(0);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [speed, setSpeed] = useState(playbackPrefs.defaultSpeed || 1);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [hudVisible, setHudVisible] = useState(true);
  const [openPanel, setOpenPanel] = useState<HudPanel>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [videoRes, setVideoRes] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [chapters, setChapters] = useState<MediaChapter[]>([]);
  const [introDbSegments, setIntroDbSegments] = useState<DetectedSkipSegments | null>(null);
  const [recapDismissed, setRecapDismissed] = useState(false);
  const [introDismissed, setIntroDismissed] = useState(false);
  const [userPaused, setUserPaused] = useState(Boolean(pauseForStillWatching));
  const [nextEpisodeCancelled, setNextEpisodeCancelled] = useState(false);
  const [nextCountdown, setNextCountdown] = useState(
    Math.max(3, Math.min(30, playbackPrefs.nextEpisodeCountdownSec ?? 10))
  );
  const nextEpisodeTriggeredRef = useRef(false);
  const [showStillWatching, setShowStillWatching] = useState(Boolean(pauseForStillWatching));
  const [stillWatchingLeft, setStillWatchingLeft] = useState(STILL_WATCHING_TIMEOUT_SECONDS);
  const lastExitPromptAtRef = useRef<number | null>(null);
  const [showExitPill, setShowExitPill] = useState(false);
  const exitPillTimerRef = useRef<number | null>(null);
  const [clockText, setClockText] = useState(() =>
    new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
  );
  const [seriesEpisodes, setSeriesEpisodes] = useState<EpisodeItem[]>([]);
  const [selectedEpSeason, setSelectedEpSeason] = useState<number>(1);

  // Timeline hover preview & scrubbing
  const [hoverTime, setHoverTime] = useState<number | null>(null);
  const [hoverPct, setHoverPct] = useState<number>(0);
  const [scrubbing, setScrubbing] = useState(false);
  const [previewFrame, setPreviewFrame] = useState<SeekPreviewFrameResult | null>(null);
  const previewTimerRef = useRef<number | null>(null);
  const previewReqSeqRef = useRef(0);

  // Subtitles state (External Stremio / Local SRT+VTT + Embedded MKV tracks from mpv)
  const [subTracks, setSubTracks] = useState<SubtitleTrack[]>([]);
  const [embeddedSubs, setEmbeddedSubs] = useState<MpvTrackItem[]>([]);
  const [loadingSubs, setLoadingSubs] = useState(false);
  const [activeSubId, setActiveSubId] = useState<string | null>(null);
  const [activeEmbeddedSubId, setActiveEmbeddedSubId] = useState<number | null>(null);
  const [activeSubUrl, setActiveSubUrl] = useState<string | null>(null);
  const [cues, setCues] = useState<SubtitleCue[]>([]);
  const [subDelaySec, setSubDelaySec] = useState<number>(0);
  const [subStatus, setSubStatus] = useState<string | null>(null);

  // Audio tracks (Embedded MKV from mpv or HLS)
  const [audioTracks, setAudioTracks] = useState<{ id: number; name: string }[]>([]);
  const [activeAudioId, setActiveAudioId] = useState<number>(1);
  const lastScrobbleActionRef = useRef<string | null>(null);

  // Silent Trakt scrobble on play/pause transitions (deduplicated; never interrupts playback)
  useEffect(() => {
    if (duration <= 10 || shortRejectedRef.current) return;
    const action = playing ? "start" : "pause";
    if (lastScrobbleActionRef.current === action) return;
    lastScrobbleActionRef.current = action;
    const pct = Math.min(100, Math.max(0, (latestPosRef.current.cur / duration) * 100));
    void traktScrobble(action, mediaType, streamId, pct);
  }, [playing, duration, mediaType, streamId]);

  // Detect native mpv engine once on mount
  useEffect(() => {
    let alive = true;
    void (async () => {
      const hasMpv = await mpvIsAvailable();
      if (!alive) return;
      setEngineMode(hasMpv ? "mpv" : "html5");
    })();
    return () => {
      alive = false;
    };
  }, []);

  // Toggle transparent root class while native mpv surface sits behind WebView2
  useEffect(() => {
    if (engineMode !== "mpv") return;
    document.documentElement.classList.add("q-mpv-active");
    return () => {
      document.documentElement.classList.remove("q-mpv-active");
    };
  }, [engineMode]);

  // Reset position & failover state when switching to a new episode (streamId changes)
  useEffect(() => {
    latestPosRef.current = { cur: 0, dur: 0 };
    eofHandledRef.current = false;
    failedUrlsRef.current = new Set();
    sustainedMsRef.current = 0;
    lastTickRef.current = 0;
    successRecordedRef.current = false;
    firstFrameLoggedRef.current = false;
    shortRejectedRef.current = false;
    playStartMsRef.current = Date.now();
    setCurrentTime(0);
    setDuration(0);
    setBufferedEnd(0);
    setCurrentSource(initialSource);
  }, [streamId, initialSource]);

  const tryFailoverSource = useCallback(
    (reason: string): boolean => {
      if (currentSource.url) {
        failedUrlsRef.current.add(currentSource.url);
      }
      void recordLocalMetric("PLAYBACK_FAILURE", null, `${currentSource.addonName}: ${reason}`);
      // Prefer non-suspect alternatives first
      const candidates = allSources.filter(
        (s) => Boolean(s.url) && !failedUrlsRef.current.has(s.url!)
      );
      const next = candidates.find((s) => !s.suspectPlaceholder) ?? candidates[0];
      if (!next) return false;

      void recordLocalMetric("SOURCE_SWITCH", null, `${currentSource.addonName} -> ${next.addonName} (${reason})`);
      setFailoverToast(`${strings.switchingSourceToast} (${next.addonName})`);
      window.setTimeout(() => setFailoverToast(null), 3200);
      sustainedMsRef.current = 0;
      lastTickRef.current = 0;
      successRecordedRef.current = false;
      shortRejectedRef.current = false;
      setCurrentSource(next);
      return true;
    },
    [allSources, currentSource, strings.switchingSourceToast]
  );

  const tickSustainedPlayback = useCallback(
    (isActivelyPlaying: boolean, durSec: number) => {
      if (successRecordedRef.current || shortRejectedRef.current || currentSource.suspectPlaceholder) {
        return;
      }
      const now = Date.now();
      if (!isActivelyPlaying) {
        lastTickRef.current = 0;
        return;
      }
      if (lastTickRef.current > 0) {
        const delta = Math.min(2000, now - lastTickRef.current);
        sustainedMsRef.current += delta;
      }
      lastTickRef.current = now;
      const refMs =
        durSec > 0
          ? durSec * 1000
          : expectedRuntimeMinutes
            ? expectedRuntimeMinutes * 60 * 1000
            : 0;
      if (sustainedMsRef.current >= requiredSustainedPlaybackMs(refMs)) {
        successRecordedRef.current = true;
        onRecordSourceSuccess?.(currentSource);
      }
    },
    [currentSource, expectedRuntimeMinutes, onRecordSourceSuccess]
  );

  const bumpHud = useCallback(() => {
    setHudVisible(true);
    if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    hideTimerRef.current = window.setTimeout(() => {
      if (!openPanel && !scrubbing && playing) {
        setHudVisible(false);
      }
    }, 3200);
  }, [openPanel, scrubbing, playing]);

  // Fetch Stremio subtitle tracks for this streamId and auto-select preferred language
  useEffect(() => {
    let active = true;
    setLoadingSubs(true);
    setSubTracks([]);
    setCues([]);
    setActiveSubId(null);
    setActiveEmbeddedSubId(null);
    setActiveSubUrl(null);
    setSubStatus(null);

    void (async () => {
      try {
        const list = await getMediaSubtitles(mediaType, streamId);
        if (!active) return;
        setSubTracks(list);
        if (subtitlePrefs.preferredLang !== "off" && list.length > 0) {
          const pref = subtitlePrefs.preferredLang;
          const match = list.find((t) => {
            const l = t.lang.toLowerCase();
            return pref === "ar"
              ? l === "ara" || l === "ar" || l.includes("arab")
              : l === "eng" || l === "en" || l.includes("eng");
          });
          if (match) {
            setActiveSubId(match.id);
            setActiveSubUrl(match.url);
            const parsed = await loadSubtitleCues(match.url).catch(() => []);
            if (active && parsed.length > 0) {
              setCues(parsed);
              setSubStatus(`${match.label} · ${match.addonName} (${parsed.length})`);
            }
          }
        }
      } catch {
        // ignore
      } finally {
        if (active) setLoadingSubs(false);
      }
    })();

    return () => {
      active = false;
    };
  }, [mediaType, streamId, subtitlePrefs.preferredLang]);

  const selectExternalSubtitleTrack = async (track: SubtitleTrack | null) => {
    setSubStatus(null);
    setActiveEmbeddedSubId(null);
    if (engineMode === "mpv") void mpvSetSubTrack(null);

    if (!track) {
      setActiveSubId(null);
      setActiveSubUrl(null);
      setCues([]);
      onSaveSeriesSubtitlePref?.(true, null, null);
      return;
    }
    setActiveSubId(track.id);
    setActiveSubUrl(track.url);
    onSaveSeriesSubtitlePref?.(false, track.lang || null, track.label || null);
    try {
      const parsed = await loadSubtitleCues(track.url);
      setCues(parsed);
      setSubStatus(`${track.label} (${parsed.length} lines)`);
    } catch (e) {
      setCues([]);
      setSubStatus(String(e));
    }
  };

  const selectEmbeddedSubtitleTrack = async (track: MpvTrackItem) => {
    setSubStatus(null);
    setActiveSubId(null);
    setActiveSubUrl(null);
    setCues([]);
    setActiveEmbeddedSubId(track.id);
    if (engineMode === "mpv") {
      await mpvSetSubTrack(track.id).catch(() => {});
      await mpvSetSubDelay(subDelaySec).catch(() => {});
    }
    onSaveSeriesSubtitlePref?.(false, track.lang || null, track.title || null);
    setSubStatus(`Embedded · ${track.title}`);
  };

  const handleLocalSubUpload = async (file: File) => {
    try {
      const text = await file.text();
      const parsed = await parseLocalSubtitle(text);
      setActiveEmbeddedSubId(null);
      if (engineMode === "mpv") void mpvSetSubTrack(null);
      setActiveSubId("local");
      setActiveSubUrl(null);
      setCues(parsed);
      setSubStatus(`${file.name} (${parsed.length} lines)`);
    } catch (e) {
      setSubStatus(String(e));
    }
  };

  // Sync subDelaySec to mpv if an embedded MKV subtitle is active
  useEffect(() => {
    if (engineMode === "mpv" && activeEmbeddedSubId !== null) {
      void mpvSetSubDelay(subDelaySec).catch(() => {});
    }
  }, [engineMode, activeEmbeddedSubId, subDelaySec]);

  // NATIVE MPV ENGINE LIFECYCLE
  useEffect(() => {
    if (engineMode !== "mpv" || !currentSource.url) return;

    let cancelled = false;
    setErrorMsg(null);
    setBuffering(true);
    setPlaying(true);
    setVideoRes({ w: 0, h: 0 });
    setAudioTracks([]);
    setEmbeddedSubs([]);
    eofHandledRef.current = false;
    seriesAudioAppliedRef.current = false;

    const resumeSec = latestPosRef.current.cur > 3 ? latestPosRef.current.cur : resumePositionMs / 1000;
    playStartMsRef.current = Date.now();
    firstFrameLoggedRef.current = false;
    shortRejectedRef.current = false;
    sustainedMsRef.current = 0;
    lastTickRef.current = 0;
    successRecordedRef.current = false;
    void recordLocalMetric("PLAYBACK_START", null, `mpv · ${currentSource.addonName}`);

    void (async () => {
      try {
        await mpvPlay(currentSource.url!, resumeSec, speed, muted ? 0 : volume * 100);
        if (!cancelled) void mpvSyncBounds();
      } catch (e) {
        if (!cancelled) {
          if (!tryFailoverSource("mpv_start_error")) {
            setErrorMsg(String(e));
          }
        }
      }
    })();

    const pollTimer = window.setInterval(() => {
      void (async () => {
        try {
          const snap = await mpvGetState();
          if (cancelled) return;
          if (snap.error) {
            if (!tryFailoverSource(snap.error)) {
              setErrorMsg(snap.error);
            }
            return;
          }
          // v1.12.0: Reject short placeholder streams (< 25% of expected 20+ min runtime)
          if (
            !shortRejectedRef.current &&
            snap.duration > 0 &&
            isShortPlaceholderDuration(snap.duration, expectedRuntimeMinutes)
          ) {
            shortRejectedRef.current = true;
            if (!tryFailoverSource("SHORT_DURATION_PLACEHOLDER")) {
              setErrorMsg("Short placeholder stream detected");
            }
            return;
          }
          if (!scrubbing) {
            setCurrentTime(snap.currentTime);
          }
          setDuration(snap.duration);
          setBufferedEnd(snap.bufferedEnd);
          setPlaying(!snap.paused);
          setBuffering(snap.buffering);
          if (Array.isArray(snap.chapters) && snap.chapters.length > 0) {
            setChapters((prev) =>
              prev.length === snap.chapters!.length &&
              prev[0]?.startMs === snap.chapters![0]?.startMs &&
              prev[0]?.title === snap.chapters![0]?.title
                ? prev
                : normalizeChapters(snap.chapters!)
            );
          }
          if (snap.videoWidth > 0 && snap.videoHeight > 0) {
            setVideoRes({ w: snap.videoWidth, h: snap.videoHeight });
            if (!firstFrameLoggedRef.current) {
              firstFrameLoggedRef.current = true;
              void recordLocalMetric(
                "PLAYBACK_FIRST_FRAME",
                Date.now() - playStartMsRef.current,
                `${snap.videoWidth}x${snap.videoHeight}`
              );
            }
          }
          latestPosRef.current = { cur: snap.currentTime, dur: snap.duration };
          tickSustainedPlayback(!snap.paused && !snap.buffering && snap.currentTime > 0, snap.duration);

          if (snap.audioTracks.length > 0) {
            setAudioTracks(
              snap.audioTracks.map((t) => ({
                id: t.id,
                name: `${t.title}${t.codec ? ` · ${t.codec.toUpperCase()}` : ""}`,
              }))
            );
            const sel = snap.audioTracks.find((t) => t.selected);
            if (sel) setActiveAudioId(sel.id);
            if (!seriesAudioAppliedRef.current) {
              seriesAudioAppliedRef.current = true;
              const matched = resolvePreferredAudioTrack(
                snap.audioTracks.map((t) => ({ id: t.id, lang: t.lang, label: t.title })),
                seriesPreference,
                playbackPrefs.audioLanguage
              );
              if (matched && sel?.id !== matched.id) {
                void mpvSetAudioTrack(matched.id).catch(() => {});
                setActiveAudioId(matched.id);
              }
            }
          }
          if (snap.subTracks.length > 0) {
            setEmbeddedSubs(snap.subTracks);
            if (!seriesSubAppliedRef.current && seriesPreference) {
              if (seriesPreference.subtitlesDisabled) {
                seriesSubAppliedRef.current = true;
                void mpvSetSubTrack(null).catch(() => {});
                setActiveEmbeddedSubId(null);
              } else if (seriesPreference.subtitleLanguage || seriesPreference.subtitleLabel) {
                const matched = matchPreferredTrack(
                  snap.subTracks.map((t) => ({ id: t.id, lang: t.lang, label: t.title })),
                  seriesPreference.subtitleLanguage,
                  seriesPreference.subtitleLabel
                );
                if (matched) {
                  seriesSubAppliedRef.current = true;
                  void mpvSetSubTrack(matched.id).catch(() => {});
                  setActiveEmbeddedSubId(matched.id);
                }
              }
            }
          }

          if (snap.eofReached && !eofHandledRef.current && !shortRejectedRef.current) {
            eofHandledRef.current = true;
            if (snap.duration > 10) {
              onSaveProgress(Math.round(snap.duration * 1000), Math.round(snap.duration * 1000));
            }
            if (
              playbackPrefs.autoPlayNextEpisode &&
              hasNextEpisode &&
              !nextEpisodeCancelled &&
              onNextEpisode
            ) {
              onNextEpisode(true);
            } else if (mediaType !== "series") {
              // v1.12.0: Movie ending saves finished progress and returns cleanly to Details
              handleClose();
            } else if (isLastSeasonEpisode) {
              setSeasonCompleteOpen(true);
              setHudVisible(true);
            } else {
              setHudVisible(true);
            }
          }
        } catch {
          // ignore transient poll error during startup
        }
      })();
    }, 350);

    const saveTimer = window.setInterval(() => {
      const { cur, dur } = latestPosRef.current;
      if (cur > 2 && dur > 10) {
        onSaveProgress(Math.round(cur * 1000), Math.round(dur * 1000));
      }
    }, 5000);

    return () => {
      cancelled = true;
      window.clearInterval(pollTimer);
      window.clearInterval(saveTimer);
      const { cur, dur } = latestPosRef.current;
      if (cur > 2 && dur > 10) {
        onSaveProgress(Math.round(cur * 1000), Math.round(dur * 1000));
      }
      void mpvStop();
    };
  }, [engineMode, currentSource]);

  // HTML5 / HLS FALLBACK LIFECYCLE (only used if mpv is unavailable)
  useEffect(() => {
    if (engineMode !== "html5") return;
    const video = videoRef.current;
    const url = currentSource.url;
    if (!video || !url) return;

    setErrorMsg(null);
    setBuffering(true);
    setAudioTracks([]);
    hlsRef.current?.destroy();
    hlsRef.current = null;
    seriesAudioAppliedRef.current = false;

    const resumeSec = latestPosRef.current.cur > 3 ? latestPosRef.current.cur : resumePositionMs / 1000;
    const isHls = url.toLowerCase().includes(".m3u8");

    if (isHls && Hls.isSupported()) {
      const hls = new Hls({ enableWorker: true });
      hlsRef.current = hls;
      hls.loadSource(url);
      hls.attachMedia(video);
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        video.playbackRate = speed;
        if (resumeSec > 3) video.currentTime = resumeSec;
        if (hls.audioTracks.length > 0) {
          const candidates = hls.audioTracks.map((a, i) => ({
            id: i,
            lang: a.lang || "",
            label: a.name || a.lang || `Track ${i + 1}`,
          }));
          setAudioTracks(candidates.map((c) => ({ id: c.id, name: c.label })));
          let nextAudioId = hls.audioTrack;
          if (!seriesAudioAppliedRef.current) {
            seriesAudioAppliedRef.current = true;
            const matched = resolvePreferredAudioTrack(
              candidates,
              seriesPreference,
              playbackPrefs.audioLanguage
            );
            if (matched && matched.id !== hls.audioTrack) {
              hls.audioTrack = matched.id;
              nextAudioId = matched.id;
            }
          }
          setActiveAudioId(nextAudioId);
        }
        void video.play().catch(() => {});
      });
      hls.on(Hls.Events.ERROR, (_, data) => {
        if (data.fatal) setErrorMsg(strings.playerErrorHint);
      });
    } else {
      video.src = url;
      const onMeta = () => {
        video.playbackRate = speed;
        if (resumeSec > 3 && Number.isFinite(video.duration)) {
          video.currentTime = Math.min(resumeSec, Math.max(0, video.duration - 5));
        }
        void video.play().catch(() => {});
      };
      video.addEventListener("loadedmetadata", onMeta, { once: true });
    }

    const saveTimer = window.setInterval(() => {
      if (video.currentTime > 2 && Number.isFinite(video.duration) && video.duration > 10) {
        onSaveProgress(Math.round(video.currentTime * 1000), Math.round(video.duration * 1000));
      }
    }, 5000);

    return () => {
      window.clearInterval(saveTimer);
      if (video.currentTime > 2 && Number.isFinite(video.duration) && video.duration > 10) {
        onSaveProgress(Math.round(video.currentTime * 1000), Math.round(video.duration * 1000));
      }
      hlsRef.current?.destroy();
      hlsRef.current = null;
    };
  }, [engineMode, currentSource]);

  // Apply speed changes
  useEffect(() => {
    if (engineMode === "mpv") {
      void mpvSetSpeed(speed).catch(() => {});
    } else if (videoRef.current) {
      videoRef.current.playbackRate = speed;
    }
  }, [engineMode, speed]);

  // Apply volume & mute changes
  useEffect(() => {
    if (engineMode === "mpv") {
      void mpvSetVolume(volume * 100, muted).catch(() => {});
    } else if (videoRef.current) {
      videoRef.current.volume = volume;
      videoRef.current.muted = muted;
    }
  }, [engineMode, volume, muted]);

  const togglePlay = useCallback(() => {
    onUserInput?.();
    if (engineMode === "mpv") {
      const nextPaused = playing;
      setUserPaused(nextPaused);
      setPlaying(!nextPaused);
      void mpvSetPause(nextPaused).catch(() => {});
    } else {
      const v = videoRef.current;
      if (!v) return;
      if (v.paused) {
        setUserPaused(false);
        void v.play();
      } else {
        setUserPaused(true);
        v.pause();
      }
    }
    bumpHud();
  }, [engineMode, playing, bumpHud, onUserInput]);

  const seekBy = useCallback(
    (delta: number) => {
      if (engineMode === "mpv") {
        void mpvSeek(delta, true).catch(() => {});
        setCurrentTime((t) => Math.max(0, Math.min(duration || t + delta, t + delta)));
      } else {
        const v = videoRef.current;
        if (!v) return;
        const maxD = Number.isFinite(v.duration) ? v.duration : 0;
        v.currentTime = Math.max(0, Math.min(maxD || v.currentTime + delta, v.currentTime + delta));
      }
      bumpHud();
    },
    [engineMode, duration, bumpHud]
  );

  const seekToAbs = useCallback(
    (sec: number) => {
      if (engineMode === "mpv") {
        void mpvSeek(sec, false).catch(() => {});
      } else if (videoRef.current) {
        videoRef.current.currentTime = sec;
      }
      setCurrentTime(sec);
    },
    [engineMode]
  );

  const toggleFullscreen = useCallback(() => {
    if (isTauri()) {
      void (async () => {
        const win = getCurrentWindow();
        const currentlyFs = await win.isFullscreen();
        await win.setFullscreen(!currentlyFs);
        setIsFullscreen(!currentlyFs);
        window.setTimeout(() => void mpvSyncBounds(), 80);
      })();
    } else if (document.fullscreenElement) {
      void document.exitFullscreen();
    } else {
      void containerRef.current?.requestFullscreen();
    }
  }, []);

  const handleClose = useCallback(() => {
    void cancelSeekPreview();
    if (previewTimerRef.current) window.clearTimeout(previewTimerRef.current);
    // v1.12.0: Back/Escape always saves progress (if valid) and exits player cleanly in every state
    const { cur, dur } = latestPosRef.current;
    if (cur > 2 && dur > 10 && !shortRejectedRef.current) {
      onSaveProgress(Math.round(cur * 1000), Math.round(dur * 1000));
      if (lastScrobbleActionRef.current !== "stop") {
        lastScrobbleActionRef.current = "stop";
        const pct = Math.min(100, Math.max(0, (cur / dur) * 100));
        void traktScrobble("stop", mediaType, streamId, pct);
      }
    }
    if (isTauri()) {
      void (async () => {
        const win = getCurrentWindow();
        const curFs = await win.isFullscreen().catch(() => false);
        // Restore exact fullscreen state from before the player opened:
        // stay fullscreen if app was fullscreen before; leave fullscreen only if player entered it.
        if (curFs !== wasFullscreenOnOpenRef.current) {
          await win.setFullscreen(wasFullscreenOnOpenRef.current).catch(() => {});
        }
        await mpvStop();
        await smtcClear();
        onClose();
      })();
    } else {
      const curFs = Boolean(document.fullscreenElement);
      if (curFs && !wasFullscreenOnOpenRef.current) {
        void document.exitFullscreen().catch(() => {});
      }
      onClose();
    }
  }, [onClose, onSaveProgress]);

  // Feature 1: Windows media controls (SMTC) — active only while player is open and setting is ON
  const smtcEnabled = playbackPrefs.windowsMediaControls !== false;

  useEffect(() => {
    if (!smtcEnabled) {
      void smtcClear();
      return;
    }
    const { cur, dur } = latestPosRef.current;
    void smtcUpdate({
      active: true,
      title,
      episodeLabel: episodeLabel ?? null,
      mediaType,
      hasNext: Boolean(hasNextEpisode && onNextEpisode),
      paused: !playing,
      positionSec: cur,
      durationSec: dur,
    });
  }, [smtcEnabled, title, episodeLabel, mediaType, hasNextEpisode, onNextEpisode, playing]);

  useEffect(() => {
    if (!smtcEnabled) return;
    const timer = window.setInterval(() => {
      const { cur, dur } = latestPosRef.current;
      void smtcUpdate({
        active: true,
        title,
        episodeLabel: episodeLabel ?? null,
        mediaType,
        hasNext: Boolean(hasNextEpisode && onNextEpisode),
        paused: !playing,
        positionSec: cur,
        durationSec: dur,
      });
    }, 1500);
    return () => window.clearInterval(timer);
  }, [smtcEnabled, title, episodeLabel, mediaType, hasNextEpisode, onNextEpisode, playing]);

  useEffect(() => {
    if (!smtcEnabled) return;
    let unlisten: (() => void) | null = null;
    void listenSmtcCommand((action) => {
      if (action === "play") {
        onUserInput?.();
        if (engineMode === "mpv") {
          setUserPaused(false);
          setPlaying(true);
          void mpvSetPause(false).catch(() => {});
        } else if (videoRef.current?.paused) {
          setUserPaused(false);
          void videoRef.current.play();
        }
        bumpHud();
      } else if (action === "pause") {
        onUserInput?.();
        if (engineMode === "mpv") {
          setUserPaused(true);
          setPlaying(false);
          void mpvSetPause(true).catch(() => {});
        } else if (videoRef.current && !videoRef.current.paused) {
          setUserPaused(true);
          videoRef.current.pause();
        }
        bumpHud();
      } else if (action === "stop") {
        handleClose();
      } else if (action === "next") {
        if (hasNextEpisode && onNextEpisode) {
          onNextEpisode(false);
        }
      } else if (action === "previous") {
        const step = Math.max(5, playbackPrefs.skipStepSec || 10);
        seekBy(-step);
      }
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      if (unlisten) unlisten();
    };
  }, [
    smtcEnabled,
    engineMode,
    hasNextEpisode,
    onNextEpisode,
    onUserInput,
    bumpHud,
    handleClose,
    seekBy,
    playbackPrefs.skipStepSec,
  ]);

  useEffect(() => {
    return () => {
      void smtcClear();
      void traySetPlaybackState(false, false);
    };
  }, []);

  // Feature 4: Keep tray Pause/Resume menu synced and respond to tray actions
  useEffect(() => {
    void traySetPlaybackState(true, !playing);
  }, [playing]);

  useEffect(() => {
    let unlistenToggle: (() => void) | null = null;
    let unlistenStop: (() => void) | null = null;
    void listenTrayTogglePlay(() => {
      togglePlay();
    }).then((fn) => {
      unlistenToggle = fn;
    });
    void listenTrayStopPlayback(() => {
      handleClose();
    }).then((fn) => {
      unlistenStop = fn;
    });
    return () => {
      if (unlistenToggle) unlistenToggle();
      if (unlistenStop) unlistenStop();
    };
  }, [togglePlay, handleClose]);

  useEffect(() => {
    let initialCaptured = false;
    const syncFs = () => {
      if (isTauri()) {
        void getCurrentWindow()
          .isFullscreen()
          .then((fs) => {
            if (!initialCaptured) {
              initialCaptured = true;
              wasFullscreenOnOpenRef.current = fs;
            }
            setIsFullscreen(fs);
          })
          .catch(() => {});
      } else {
        const fs = Boolean(document.fullscreenElement);
        if (!initialCaptured) {
          initialCaptured = true;
          wasFullscreenOnOpenRef.current = fs;
        }
        setIsFullscreen(fs);
      }
    };
    syncFs();
    window.addEventListener("resize", syncFs);
    document.addEventListener("fullscreenchange", syncFs);
    return () => {
      window.removeEventListener("resize", syncFs);
      document.removeEventListener("fullscreenchange", syncFs);
    };
  }, []);

  // Keyboard shortcuts (B4: layered Esc policy matching Android PlayerBackPolicy)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        const now = Date.now();
        const action = resolveBackAction(
          {
            showEpisodes: openPanel === "episodes",
            showStillWatchingDialog: showStillWatching,
            showSourcesDialog: openPanel === "sources",
            showAudioDialog: openPanel === "audio",
            showSubtitleDialog: openPanel === "subtitles",
            showSpeedDialog: openPanel === "speed",
            hasErrorOverlay: Boolean(errorMsg),
            showEndOfSeasonCard: seasonCompleteOpen,
            showPlaybackInfo,
            controlsVisible: hudVisible,
          },
          lastExitPromptAtRef.current,
          now
        );
        switch (action) {
          case "CLOSE_EPISODES":
            setOpenPanel(null);
            break;
          case "EXIT_FROM_STILL_WATCHING":
            setShowStillWatching(false);
            handleClose();
            break;
          case "CLOSE_SOURCES":
          case "CLOSE_AUDIO":
          case "CLOSE_SUBTITLES":
          case "CLOSE_SPEED":
            setOpenPanel(null);
            break;
          case "CLOSE_PLAYBACK_INFO":
            setShowPlaybackInfo(false);
            break;
          case "HIDE_CONTROLS":
            setHudVisible(false);
            break;
          case "SHOW_EXIT_CONFIRM_PROMPT":
            lastExitPromptAtRef.current = now;
            setShowExitPill(true);
            if (exitPillTimerRef.current) window.clearTimeout(exitPillTimerRef.current);
            exitPillTimerRef.current = window.setTimeout(() => {
              setShowExitPill(false);
            }, EXIT_CONFIRM_WINDOW_MS);
            break;
          case "EXIT_PLAYER":
          default:
            lastExitPromptAtRef.current = null;
            setShowExitPill(false);
            handleClose();
            break;
        }
        return;
      }
      const action = resolvePlayerShortcut(e, {
        hasAudioMenu: audioTracks.length > 0,
        hasNextEpisode: Boolean(hasNextEpisode && onNextEpisode),
        target: e.target as HTMLElement | null,
      });
      if (!action) return;
      onUserInput?.();
      switch (action) {
        case "TOGGLE_PLAY":
          e.preventDefault();
          togglePlay();
          break;
        case "SEEK_FORWARD":
          e.preventDefault();
          seekBy(playbackPrefs.skipStepSec);
          break;
        case "SEEK_BACK":
          e.preventDefault();
          seekBy(-playbackPrefs.skipStepSec);
          break;
        case "VOL_UP":
          e.preventDefault();
          setMuted(false);
          setVolume((v) => Math.min(1, Number((v + 0.1).toFixed(2))));
          bumpHud();
          break;
        case "VOL_DOWN":
          e.preventDefault();
          setVolume((v) => Math.max(0, Number((v - 0.1).toFixed(2))));
          bumpHud();
          break;
        case "TOGGLE_MUTE":
          setMuted((m) => !m);
          bumpHud();
          break;
        case "TOGGLE_FULLSCREEN":
          e.preventDefault();
          toggleFullscreen();
          break;
        case "TOGGLE_SUBTITLES":
          setOpenPanel((p) => (p === "subtitles" ? null : "subtitles"));
          setHudVisible(true);
          break;
        case "TOGGLE_AUDIO":
          setOpenPanel((p) => (p === "audio" ? null : "audio"));
          setHudVisible(true);
          break;
        case "NEXT_EPISODE":
          if (hasNextEpisode && onNextEpisode) {
            onNextEpisode(false);
          }
          break;
        case "SPEED_DOWN":
          setSpeed((s) => stepPlaybackSpeed(s, -1));
          bumpHud();
          break;
        case "SPEED_UP":
          setSpeed((s) => stepPlaybackSpeed(s, 1));
          bumpHud();
          break;
        case "TOGGLE_INFO":
          setShowPlaybackInfo((v) => !v);
          setHudVisible(true);
          break;
        case "OPEN_SHORTCUTS":
          e.preventDefault();
          onOpenShortcuts?.();
          break;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    openPanel,
    showStillWatching,
    errorMsg,
    seasonCompleteOpen,
    showPlaybackInfo,
    hudVisible,
    handleClose,
    togglePlay,
    seekBy,
    playbackPrefs.skipStepSec,
    toggleFullscreen,
    bumpHud,
    onUserInput,
    audioTracks.length,
    hasNextEpisode,
    onNextEpisode,
    onOpenShortcuts,
  ]);

  // Part C: Load series episodes lazily for the in-player Episodes panel
  useEffect(() => {
    setSeriesEpisodes([]);
    if (mediaType.toLowerCase() === "movie" || !seriesId) return;
    let cancelled = false;
    void getMediaDetail("series", seriesId)
      .then((detail) => {
        if (!cancelled && Array.isArray(detail.episodes) && detail.episodes.length > 0) {
          const ordered = orderedPlayerEpisodes(detail.episodes);
          setSeriesEpisodes(ordered);
          const cur = ordered.find((e) => e.id === streamId);
          setSelectedEpSeason(cur ? cur.season : ordered[0].season);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [mediaType, seriesId]);

  const showEpisodesButton = visibleEpisodesPanel(mediaType, seriesEpisodes);
  const seasonNumbers = useMemo(
    () => Array.from(new Set(seriesEpisodes.map((e) => e.season))).sort((a, b) => a - b),
    [seriesEpisodes]
  );
  const watchedEpSet = useMemo(() => {
    const out = new Set<string>();
    for (const p of episodeProgressItems) {
      if (isFinishedProgress(p.positionMs, p.durationMs)) {
        if (p.episodeId) out.add(p.episodeId);
        out.add(p.contentId);
      }
    }
    return out;
  }, [episodeProgressItems]);
  const epProgressFractionById = useMemo(() => {
    const map = new Map<string, number>();
    for (const p of episodeProgressItems) {
      if (p.durationMs > 0) {
        const frac = Math.max(0, Math.min(1, p.positionMs / p.durationMs));
        if (p.episodeId) map.set(p.episodeId, frac);
        map.set(p.contentId, frac);
      }
    }
    return map;
  }, [episodeProgressItems]);

  // Reset per-episode skip state & fetch IntroDB once per episode when enabled
  useEffect(() => {
    setChapters([]);
    setIntroDbSegments(null);
    setRecapDismissed(false);
    setIntroDismissed(false);
    if (playbackPrefs.introDbLookupEnabled === false) return;
    const imdb = extractImdbId(seriesId, streamId);
    if (!imdb) return;
    const se = mediaType.toLowerCase() === "movie" ? null : parseSeasonEpisode(streamId, seriesId ?? streamId, title);
    if (mediaType.toLowerCase() !== "movie" && !se) return;
    let cancelled = false;
    void fetchIntroDbSegments({
      imdbId: imdb,
      mediaType,
      season: se?.season ?? null,
      episode: se?.episode ?? null,
      allowSiblingBorrow: true,
    }).then((res) => {
      if (!cancelled && res) setIntroDbSegments(res);
    });
    return () => {
      cancelled = true;
    };
  }, [seriesId, streamId, mediaType, title, playbackPrefs.introDbLookupEnabled]);

  const chapterSegments = useMemo(
    () => (chapters.length > 0 ? classifyChaptersToSegments(chapters) : null),
    [chapters]
  );

  const effectiveSegments = useMemo(() => {
    const epKey = episodeIntroStorageKey(streamId);
    const serKey = seriesId ? seriesSkipStorageKey(seriesId) : "";
    const episodeIntroTimings = seriesSkipTimingsMap[epKey] ?? null;
    const seriesIntroTimings = serKey ? seriesSkipTimingsMap[serKey] ?? null : null;
    return resolveEffectiveSegments({
      chapterSegments,
      introDbSegments,
      mediaType,
      durationMs: Math.round(duration * 1000),
      episodeIntroTimings,
      seriesIntroTimings,
      hasNextEpisode,
    });
  }, [chapterSegments, introDbSegments, mediaType, duration, seriesSkipTimingsMap, streamId, seriesId, hasNextEpisode]);

  const segmentMarkerFractions = useMemo(
    () => computeSegmentMarkerFractions(Math.round(duration * 1000), effectiveSegments, chapters),
    [duration, effectiveSegments, chapters]
  );

  const activeSegmentDisplay = useMemo(
    () =>
      duration > 0
        ? resolveChapterOrSegmentDisplay(Math.round(currentTime * 1000), effectiveSegments, chapters)
        : null,
    [duration, currentTime, effectiveSegments, chapters]
  );

  const posMs = Math.round(currentTime * 1000);
  const durMs = Math.round(duration * 1000);
  const skipIntroEnabled = playbackPrefs.skipIntroEnabled !== false;
  const skipOutroEnabled = playbackPrefs.skipOutroEnabled !== false;
  const hasBlockingSkipModal = Boolean(openPanel) || seasonCompleteOpen || showStillWatching;
  const showSkipRecap = shouldShowSkipRecap({
    skipIntroEnabled,
    isPlaying: !errorMsg && duration > 0,
    recapDismissed,
    inRecapWindow: isInRange(posMs, effectiveSegments.recapStartMs, effectiveSegments.recapEndMs),
    hasBlockingModal: hasBlockingSkipModal,
  });
  const showSkipIntro = shouldShowSkipIntro({
    skipIntroEnabled,
    isPlaying: !errorMsg && duration > 0,
    introDismissed,
    showingSkipRecap: showSkipRecap,
    inIntroWindow: isInRange(posMs, effectiveSegments.introStartMs, effectiveSegments.introEndMs),
    hasBlockingModal: hasBlockingSkipModal,
  });
  const inOutroWindow = isInOutroWindow(posMs, effectiveSegments.outroStartMs, effectiveSegments.outroEndMs);
  const showNextEpisodeCard = shouldShowSkipOutroCard({
    hasNextEpisode,
    skipOutroEnabled,
    finishEpisodeAndStop: false,
    inOutroWindow,
    nextEpisodeCancelled,
    hasBlockingModal: hasBlockingSkipModal || Boolean(errorMsg),
  });
  const showPauseOverlay = shouldShowPauseScreen({
    userPaused,
    controlsVisible: hudVisible,
    anyModalOpen: Boolean(openPanel) || showStillWatching || showPlaybackInfo,
    seasonCompleteOpen,
    hasDuration: duration > 0,
    hasError: Boolean(errorMsg),
  });

  // Reset B1/B2 per episode
  useEffect(() => {
    setNextEpisodeCancelled(false);
    nextEpisodeTriggeredRef.current = false;
    setNextCountdown(Math.max(3, Math.min(30, playbackPrefs.nextEpisodeCountdownSec ?? 10)));
    setShowStillWatching(Boolean(pauseForStillWatching));
    setUserPaused(Boolean(pauseForStillWatching));
    setStillWatchingLeft(STILL_WATCHING_TIMEOUT_SECONDS);
    if (pauseForStillWatching) {
      setPlaying(false);
      if (engineMode === "mpv") {
        void mpvSetPause(true).catch(() => {});
      } else {
        videoRef.current?.pause();
      }
    }
  }, [streamId, pauseForStillWatching, playbackPrefs.nextEpisodeCountdownSec, engineMode]);

  // B1: Next Episode countdown tick & auto-advance
  useEffect(() => {
    if (!showNextEpisodeCard || !playbackPrefs.autoPlayNextEpisode || userPaused) return;
    if (
      shouldAutoTriggerNextEpisode({
        showNextEpisodeCard,
        autoPlayNext: playbackPrefs.autoPlayNextEpisode,
        finishEpisodeAndStop: false,
        nextEpisodeCancelled,
        nextEpisodeTriggered: nextEpisodeTriggeredRef.current,
        countdownRemaining: nextCountdown,
      })
    ) {
      nextEpisodeTriggeredRef.current = true;
      onNextEpisode?.(true);
      return;
    }
    const t = window.setTimeout(() => setNextCountdown((c) => Math.max(0, c - 1)), 1000);
    return () => window.clearTimeout(t);
  }, [
    showNextEpisodeCard,
    playbackPrefs.autoPlayNextEpisode,
    userPaused,
    nextEpisodeCancelled,
    nextCountdown,
    onNextEpisode,
  ]);

  // B2: Still watching 60s auto-stop countdown
  useEffect(() => {
    if (!showStillWatching) return;
    if (stillWatchingLeft <= 0) {
      setShowStillWatching(false);
      handleClose();
      return;
    }
    const t = window.setTimeout(() => setStillWatchingLeft((s) => Math.max(0, s - 1)), 1000);
    return () => window.clearTimeout(t);
  }, [showStillWatching, stillWatchingLeft, handleClose]);

  // B3: Keep pause-screen clock fresh
  useEffect(() => {
    if (!showPauseOverlay) return;
    const refresh = () =>
      setClockText(new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }));
    refresh();
    const id = window.setInterval(refresh, 15_000);
    return () => window.clearInterval(id);
  }, [showPauseOverlay]);

  useEffect(() => {
    return () => {
      if (exitPillTimerRef.current) window.clearTimeout(exitPillTimerRef.current);
    };
  }, []);

  // Active subtitle cue(s) at currentTime - subDelaySec
  const activeCueText = useMemo(() => {
    if (!cues.length) return "";
    const t = currentTime - subDelaySec;
    const hits = cues.filter((c) => t >= c.startSec && t <= c.endSec);
    return hits.map((h) => h.text).join("\n");
  }, [cues, currentTime, subDelaySec]);

  // D1/D2: Debounced seek preview thumbnails (cancelled on leave/scrub end/unmount)
  useEffect(() => {
    if (previewTimerRef.current) {
      window.clearTimeout(previewTimerRef.current);
      previewTimerRef.current = null;
    }
    if (
      hoverTime === null ||
      duration <= 0 ||
      playbackPrefs.seekPreviewImagesEnabled === false ||
      Boolean(errorMsg)
    ) {
      setPreviewFrame(null);
      void cancelSeekPreview();
      return;
    }
    const seq = ++previewReqSeqRef.current;
    const targetMs = Math.round(hoverTime * 1000);
    const bufferedAheadMs = Math.round(Math.max(0, bufferedEnd - currentTime) * 1000);
    const isSrv = streamId.startsWith("srv:");
    const srvParts = isSrv ? streamId.split(":") : [];
    const serverId = srvParts.length >= 3 ? srvParts[1] : null;
    const serverItemId = srvParts.length >= 3 ? srvParts.slice(2).join(":") : null;
    const codecHint = `${currentSource.title ?? ""} ${currentSource.filename ?? ""} ${currentSource.description ?? ""}`;

    previewTimerRef.current = window.setTimeout(() => {
      void fetchSeekPreviewFrame({
        streamKey: streamId,
        streamUrl: isSrv ? null : currentSource.url ?? null,
        serverId,
        serverItemId,
        positionMs: targetMs,
        isPlaying: !userPaused,
        bufferedAheadMs,
        codecHint,
      }).then((res) => {
        if (previewReqSeqRef.current === seq) {
          setPreviewFrame(res);
        }
      });
    }, 250);

    return () => {
      if (previewTimerRef.current) {
        window.clearTimeout(previewTimerRef.current);
        previewTimerRef.current = null;
      }
    };
  }, [
    hoverTime,
    duration,
    playbackPrefs.seekPreviewImagesEnabled,
    errorMsg,
    bufferedEnd,
    currentTime,
    streamId,
    currentSource,
    userPaused,
  ]);

  useEffect(() => {
    return () => {
      void cancelSeekPreview();
    };
  }, []);

  // Timeline scrub handlers
  const calcTimeFromClientX = (clientX: number): { sec: number; pct: number } => {
    const el = timelineRef.current;
    if (!el || duration <= 0) return { sec: 0, pct: 0 };
    const rect = el.getBoundingClientRect();
    const pct = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return { sec: pct * duration, pct };
  };

  const handleTimelinePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    setScrubbing(true);
    const { sec } = calcTimeFromClientX(e.clientX);
    seekToAbs(sec);
  };

  const handleTimelinePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const { sec, pct } = calcTimeFromClientX(e.clientX);
    setHoverTime(sec);
    setHoverPct(pct * 100);
    if (scrubbing) {
      setCurrentTime(sec);
    }
  };

  const handleTimelinePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (scrubbing) {
      const { sec } = calcTimeFromClientX(e.clientX);
      seekToAbs(sec);
      e.currentTarget.releasePointerCapture(e.pointerId);
      setScrubbing(false);
    }
  };

  const openExternal = async () => {
    if (!currentSource.url) return;
    try {
      await mpvStop();
      await openInExternalPlayer(
        currentSource.url,
        title,
        Math.floor(currentTime),
        activeSubUrl
      );
      onClose();
    } catch (e) {
      setErrorMsg(String(e));
    }
  };

  const progressPct = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;
  const bufferedPct = duration > 0 ? Math.min(100, (bufferedEnd / duration) * 100) : 0;
  const totalSubsCount = subTracks.length + embeddedSubs.length;

  return (
    <div
      ref={containerRef}
      onMouseMove={bumpHud}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 120,
        background: engineMode === "mpv" ? "transparent" : "#000",
        cursor: hudVisible || openPanel ? "default" : "none",
        userSelect: "none",
      }}
    >
      {/* Hidden local subtitle file input */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".srt,.vtt,.txt"
        style={{ display: "none" }}
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void handleLocalSubUpload(file);
          e.target.value = "";
        }}
      />

      {/* Video Surface: Transparent click layer for mpv, or HTML5 <video> fallback */}
      {engineMode === "mpv" ? (
        <div
          onClick={togglePlay}
          onDoubleClick={toggleFullscreen}
          style={{
            position: "absolute",
            inset: 0,
            background: "rgba(0, 0, 0, 0.004)",
          }}
        />
      ) : (
        <video
          ref={videoRef}
          autoPlay
          onClick={togglePlay}
          onDoubleClick={toggleFullscreen}
          onPlay={() => setPlaying(true)}
          onPause={() => {
            setPlaying(false);
            setHudVisible(true);
          }}
          onWaiting={() => setBuffering(true)}
          onPlaying={() => setBuffering(false)}
          onCanPlay={() => setBuffering(false)}
          onTimeUpdate={(e) => {
            const v = e.currentTarget;
            if (!scrubbing) setCurrentTime(v.currentTime);
            if (Number.isFinite(v.duration)) {
              setDuration(v.duration);
              latestPosRef.current = { cur: v.currentTime, dur: v.duration };
              if (
                !shortRejectedRef.current &&
                v.duration > 0 &&
                isShortPlaceholderDuration(v.duration, expectedRuntimeMinutes)
              ) {
                shortRejectedRef.current = true;
                if (!tryFailoverSource("SHORT_DURATION_PLACEHOLDER")) {
                  setErrorMsg("Short placeholder stream detected");
                }
                return;
              }
              tickSustainedPlayback(!v.paused && v.readyState >= 3, v.duration);
            }
            if (v.buffered.length > 0) {
              setBufferedEnd(v.buffered.end(v.buffered.length - 1));
            }
          }}
          onEnded={() => {
            if (shortRejectedRef.current) return;
            const v = videoRef.current;
            if (v && Number.isFinite(v.duration) && v.duration > 10) {
              onSaveProgress(Math.round(v.duration * 1000), Math.round(v.duration * 1000));
            }
            if (playbackPrefs.autoPlayNextEpisode && hasNextEpisode && onNextEpisode) {
              onNextEpisode();
            } else if (mediaType !== "series") {
              handleClose();
            } else if (isLastSeasonEpisode) {
              setSeasonCompleteOpen(true);
              setHudVisible(true);
            } else {
              setHudVisible(true);
            }
          }}
          onError={() => {
            onRecordCodecOutcome?.(currentSource, false);
            if (!tryFailoverSource("html5_error")) {
              setErrorMsg(strings.playerErrorHint);
            }
          }}
          style={{ width: "100%", height: "100%", objectFit: "contain", background: "#000" }}
        />
      )}

      {/* Failover Toast */}
      {failoverToast && (
        <div
          style={{
            position: "absolute",
            top: 76,
            left: "50%",
            transform: "translateX(-50%)",
            zIndex: 20,
            padding: "8px 16px",
            borderRadius: 999,
            background: "rgba(10, 12, 18, 0.88)",
            border: "1px solid rgba(251, 191, 36, 0.45)",
            color: "#fef3c7",
            fontSize: 13,
            fontWeight: 600,
            pointerEvents: "none",
          }}
        >
          {failoverToast}
        </div>
      )}

      {/* Playback Info Overlay (toggle with I) */}
      {showPlaybackInfo && (
        <div
          style={{
            position: "absolute",
            top: 76,
            insetInlineStart: 24,
            zIndex: 20,
            padding: "12px 16px",
            borderRadius: 14,
            background: "rgba(6, 8, 13, 0.86)",
            border: "1px solid var(--q-border)",
            fontSize: 12,
            lineHeight: 1.65,
            color: "#e2e8f0",
            pointerEvents: "none",
            minWidth: 240,
          }}
        >
          <div style={{ fontWeight: 700, marginBottom: 4, color: "var(--q-focus-ring)" }}>
            {strings.playbackInfoBtn} · {engineMode.toUpperCase()}
          </div>
          <div>Source: {currentSource.addonName} {currentSource.origin === "plugin" ? "(Plugin)" : ""}</div>
          <div>Resolution: {videoRes.w > 0 ? `${videoRes.w}×${videoRes.h}` : "Auto"}</div>
          <div>Speed: {speed}× · Duration: {formatDuration(duration)}</div>
          <div>Buffer: {formatDuration(Math.max(0, bufferedEnd - currentTime))} ahead</div>
        </div>
      )}

      {/* Buffering Indicator */}
      {buffering && !errorMsg && (
        <div
          style={{
            position: "absolute",
            inset: 0,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            gap: 12,
            pointerEvents: "none",
          }}
        >
          <div
            style={{
              width: 48,
              height: 48,
              borderRadius: "999px",
              border: "3px solid rgba(255,255,255,0.18)",
              borderTopColor: "#ffffff",
              animation: "qSpin 0.8s linear infinite",
            }}
          />
        </div>
      )}

      {/* Custom RTL-aware Subtitle Overlay */}
      {activeCueText && (
        <div
          style={{
            position: "absolute",
            insetInline: "8%",
            bottom: hudVisible
              ? Math.max(128, subtitlePrefs.bottomOffsetPx + 54)
              : subtitlePrefs.bottomOffsetPx,
            display: "flex",
            justifyContent: "center",
            pointerEvents: "none",
            transition: "bottom 180ms ease",
            zIndex: 4,
          }}
        >
          <div
            dir="auto"
            style={{
              maxWidth: "86%",
              textAlign: "center",
              whiteSpace: "pre-line",
              lineHeight: 1.45,
              fontSize: subtitlePrefs.sizePx,
              fontWeight: 600,
              color: subtitlePrefs.color,
              padding: subtitlePrefs.backgroundStyle === "box" ? "8px 18px" : "2px 6px",
              borderRadius: 12,
              background:
                subtitlePrefs.backgroundStyle === "box"
                  ? "rgba(5, 7, 12, 0.78)"
                  : "transparent",
              textShadow:
                subtitlePrefs.backgroundStyle === "none"
                  ? "none"
                  : "0 2px 6px rgba(0,0,0,0.95), 0 0 2px rgba(0,0,0,0.95)",
            }}
          >
            {activeCueText}
          </div>
        </div>
      )}

      {/* Top Glass HUD Bar (also supports dragging the window!) */}
      <div
        data-tauri-drag-region
        style={{
          position: "absolute",
          top: 0,
          insetInline: 0,
          zIndex: 6,
          padding: "18px 24px 36px",
          background:
            "linear-gradient(180deg, rgba(4,6,11,0.92) 0%, rgba(4,6,11,0.45) 60%, transparent 100%)",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 14,
          opacity: hudVisible || openPanel ? 1 : 0,
          pointerEvents: hudVisible || openPanel ? "auto" : "none",
          transition: "opacity 200ms ease",
        }}
      >
        <div style={{ minWidth: 0 }} data-tauri-drag-region>
          <div className="q-serif-title" style={{ fontSize: 20, color: "#fff" }} data-tauri-drag-region>
            {title}
          </div>
          <div
            style={{
              fontSize: 12.5,
              color: "#cbd5e1",
              marginTop: 2,
              display: "flex",
              alignItems: "center",
              gap: 8,
              flexWrap: "wrap",
            }}
            data-tauri-drag-region
          >
            <span>
              {currentSource.title}
              {currentSource.qualityBadge ? ` · ${currentSource.qualityBadge}` : ""}
              {currentSource.sizeLabel ? ` · ${currentSource.sizeLabel}` : ""}
              {` · ${currentSource.addonName}`}
            </span>
            {engineMode === "mpv" && (
              <span
                style={{
                  padding: "1px 8px",
                  borderRadius: 999,
                  fontSize: 10.5,
                  fontWeight: 700,
                  background: "rgba(34,197,94,0.20)",
                  color: "#86efac",
                  border: "1px solid rgba(34,197,94,0.38)",
                }}
              >
                {videoRes.w > 0 ? `mpv D3D11 · ${videoRes.w}×${videoRes.h}` : "mpv D3D11"}
              </span>
            )}
          </div>
        </div>

        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <button className="q-btn" onClick={() => void openExternal()}>
            <ExternalLink size={15} />
            <span>{externalPlayerLabel ?? strings.openExternalBtn}</span>
          </button>
          <button className="q-btn danger" onClick={handleClose} title="Close (Esc)">
            <X size={16} />
          </button>
        </div>
      </div>

      {/* Bottom Glass Cinema Timeline + Controls HUD */}
      <div
        dir="ltr"
        style={{
          position: "absolute",
          bottom: 0,
          insetInline: 0,
          zIndex: 6,
          padding: "42px 26px 20px",
          background:
            "linear-gradient(0deg, rgba(4,6,11,0.95) 0%, rgba(4,6,11,0.62) 60%, transparent 100%)",
          display: "flex",
          flexDirection: "column",
          gap: 12,
          opacity: hudVisible || openPanel ? 1 : 0,
          pointerEvents: hudVisible || openPanel ? "auto" : "none",
          transition: "opacity 200ms ease",
        }}
      >
        {/* Interactive Cinema Timeline */}
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          {activeSegmentDisplay && (
            <div style={{ fontSize: 11.5, fontWeight: 700, color: "var(--q-accent)", letterSpacing: 0.3 }}>
              {activeSegmentDisplay.customChapterName ??
                (activeSegmentDisplay.label === "RECAP"
                  ? strings.segmentRecapLabel
                  : activeSegmentDisplay.label === "INTRO"
                  ? strings.segmentIntroLabel
                  : activeSegmentDisplay.label === "CREDITS"
                  ? strings.segmentCreditsLabel
                  : strings.segmentMainLabel)}
            </div>
          )}
          <div
            ref={timelineRef}
            onPointerDown={handleTimelinePointerDown}
            onPointerMove={handleTimelinePointerMove}
            onPointerUp={handleTimelinePointerUp}
            onPointerLeave={() => setHoverTime(null)}
            style={{
              position: "relative",
              height: 22,
              display: "flex",
              alignItems: "center",
              cursor: "pointer",
            }}
          >
            {/* Hover Preview Thumbnail & Timestamp Tooltip */}
            {hoverTime !== null && duration > 0 && (
              <div
                style={{
                  position: "absolute",
                  bottom: 24,
                  left: `${Math.max(8, Math.min(92, hoverPct))}%`,
                  transform: "translateX(-50%)",
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  gap: 6,
                  pointerEvents: "none",
                }}
              >
                {previewFrame && (
                  <div
                    style={{
                      width: 160,
                      height: 90,
                      borderRadius: 8,
                      overflow: "hidden",
                      border: "1px solid rgba(255,255,255,0.28)",
                      background: "#05070c",
                      boxShadow: "0 10px 26px rgba(0,0,0,0.6)",
                    }}
                  >
                    {previewFrame.crop ? (
                      <div
                        style={{
                          width: "100%",
                          height: "100%",
                          backgroundImage: `url(${previewFrame.dataUrl})`,
                          backgroundSize: `${previewFrame.crop.sheetCols * 100}% ${previewFrame.crop.sheetRows * 100}%`,
                          backgroundPosition: `${
                            previewFrame.crop.sheetCols > 1
                              ? (previewFrame.crop.srcLeft /
                                  ((previewFrame.crop.sheetCols - 1) * previewFrame.crop.srcWidth)) *
                                100
                              : 0
                          }% ${
                            previewFrame.crop.sheetRows > 1
                              ? (previewFrame.crop.srcTop /
                                  ((previewFrame.crop.sheetRows - 1) * previewFrame.crop.srcHeight)) *
                                100
                              : 0
                          }%`,
                          backgroundRepeat: "no-repeat",
                        }}
                      />
                    ) : (
                      <img
                        src={previewFrame.dataUrl}
                        alt=""
                        style={{ width: "100%", height: "100%", objectFit: "cover" }}
                      />
                    )}
                  </div>
                )}
                <div
                  style={{
                    padding: "4px 9px",
                    borderRadius: 7,
                    background: "rgba(12,15,24,0.95)",
                    border: "1px solid rgba(255,255,255,0.22)",
                    fontSize: 12,
                    fontWeight: 700,
                    color: "#fff",
                  }}
                >
                  {formatDuration(hoverTime)}
                </div>
              </div>
            )}

            {/* Track Rail */}
            <div
              style={{
                position: "relative",
                width: "100%",
                height: scrubbing || hoverTime !== null ? 7 : 5,
                borderRadius: 999,
                background: "rgba(255,255,255,0.20)",
                overflow: "hidden",
                transition: "height 120ms ease",
              }}
            >
              {/* Buffered Fill */}
              <div
                style={{
                  position: "absolute",
                  insetBlock: 0,
                  left: 0,
                  width: `${bufferedPct}%`,
                  background: "rgba(255,255,255,0.34)",
                }}
              />
              {/* Played Progress Fill */}
              <div
                style={{
                  position: "absolute",
                  insetBlock: 0,
                  left: 0,
                  width: `${progressPct}%`,
                  background: "linear-gradient(90deg, #e2e8f0, #ffffff)",
                }}
              />
              {/* Chapter & Skip Segment Ticks */}
              {segmentMarkerFractions.map((frac) => (
                <div
                  key={frac.toFixed(5)}
                  style={{
                    position: "absolute",
                    insetBlock: 0,
                    left: `${frac * 100}%`,
                    width: 2,
                    background: "rgba(255,255,255,0.88)",
                    transform: "translateX(-1px)",
                    pointerEvents: "none",
                  }}
                />
              ))}
            </div>

            {/* Scrubber Thumb */}
            <div
              style={{
                position: "absolute",
                left: `${progressPct}%`,
                transform: "translateX(-50%)",
                width: scrubbing || hoverTime !== null ? 16 : 12,
                height: scrubbing || hoverTime !== null ? 16 : 12,
                borderRadius: "999px",
                background: "#ffffff",
                boxShadow: "0 0 12px rgba(255,255,255,0.75)",
                transition: "width 120ms ease, height 120ms ease",
              }}
            />
          </div>

          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              fontSize: 12,
              fontVariantNumeric: "tabular-nums",
              color: "#cbd5e1",
            }}
          >
            <span>{formatDuration(currentTime)}</span>
            <span>
              -{formatDuration(Math.max(0, duration - currentTime))} / {formatDuration(duration)}
            </span>
          </div>
        </div>

        {/* Control Bar */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
            flexWrap: "wrap",
          }}
        >
          {/* Left: Play/Pause, Skip, Next Episode, Volume */}
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <button
              className="q-btn primary"
              style={{ width: 42, height: 42, padding: 0 }}
              onClick={togglePlay}
              title="Play/Pause (Space)"
            >
              {playing ? <Pause size={18} fill="currentColor" /> : <Play size={18} fill="currentColor" />}
            </button>

            <button
              className="q-btn"
              style={{ padding: "8px 12px" }}
              onClick={() => seekBy(-playbackPrefs.skipStepSec)}
              title={`-${playbackPrefs.skipStepSec}s`}
            >
              <RotateCcw size={15} />
              <span style={{ fontSize: 12 }}>-{playbackPrefs.skipStepSec}s</span>
            </button>

            <button
              className="q-btn"
              style={{ padding: "8px 12px" }}
              onClick={() => seekBy(playbackPrefs.skipStepSec)}
              title={`+${playbackPrefs.skipStepSec}s`}
            >
              <RotateCw size={15} />
              <span style={{ fontSize: 12 }}>+{playbackPrefs.skipStepSec}s</span>
            </button>

            {hasNextEpisode && onNextEpisode && (
              <button className="q-btn" style={{ padding: "8px 13px" }} onClick={() => onNextEpisode(false)}>
                <SkipForward size={15} />
                <span style={{ fontSize: 12.5 }}>{strings.nextEpisodeBtn}</span>
              </button>
            )}

            <div style={{ display: "flex", alignItems: "center", gap: 8, marginInlineStart: 6 }}>
              <button className="q-btn" style={{ padding: 8 }} onClick={() => setMuted((m) => !m)}>
                {muted || volume === 0 ? <VolumeX size={16} /> : <Volume2 size={16} />}
              </button>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={muted ? 0 : volume}
                onChange={(e) => {
                  const val = parseFloat(e.target.value);
                  setVolume(val);
                  if (val > 0 && muted) setMuted(false);
                }}
                style={{ width: 88, accentColor: "#ffffff", cursor: "pointer" }}
              />
            </div>
          </div>

          {/* Right: Subtitles, Audio, Speed, Sources, Fullscreen */}
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <button
              className={`q-btn ${openPanel === "subtitles" || activeSubId || activeEmbeddedSubId !== null ? "primary" : ""}`}
              style={{ padding: "8px 13px" }}
              onClick={() => setOpenPanel((p) => (p === "subtitles" ? null : "subtitles"))}
            >
              <Subtitles size={15} />
              <span style={{ fontSize: 12.5 }}>
                {strings.subtitlesBtn} {totalSubsCount > 0 ? `(${totalSubsCount})` : ""}
              </span>
            </button>

            {audioTracks.length > 1 && (
              <button
                className={`q-btn ${openPanel === "audio" ? "primary" : ""}`}
                style={{ padding: "8px 13px" }}
                onClick={() => setOpenPanel((p) => (p === "audio" ? null : "audio"))}
              >
                <Volume2 size={15} />
                <span style={{ fontSize: 12.5 }}>
                  {strings.audioTrackBtn} ({audioTracks.length})
                </span>
              </button>
            )}

            <button
              className={`q-btn ${openPanel === "speed" || speed !== 1 ? "primary" : ""}`}
              style={{ padding: "8px 13px" }}
              onClick={() => setOpenPanel((p) => (p === "speed" ? null : "speed"))}
            >
              <Gauge size={15} />
              <span style={{ fontSize: 12.5 }}>{speed}x</span>
            </button>

            {showEpisodesButton && (
              <button
                className={`q-btn ${openPanel === "episodes" ? "primary" : ""}`}
                style={{ padding: "8px 13px" }}
                onClick={() => {
                  const cur = seriesEpisodes.find((e) => e.id === streamId);
                  if (cur) setSelectedEpSeason(cur.season);
                  setOpenPanel((p) => (p === "episodes" ? null : "episodes"));
                }}
              >
                <ListVideo size={15} />
                <span style={{ fontSize: 12.5 }}>{strings.playerEpisodesBtn}</span>
              </button>
            )}

            {allSources.length > 1 && (
              <button
                className={`q-btn ${openPanel === "sources" ? "primary" : ""}`}
                style={{ padding: "8px 13px" }}
                onClick={() => setOpenPanel((p) => (p === "sources" ? null : "sources"))}
              >
                <Layers size={15} />
                <span style={{ fontSize: 12.5 }}>{strings.switchSourceBtn}</span>
              </button>
            )}

            <button className="q-btn" style={{ padding: 9 }} onClick={toggleFullscreen} title="Fullscreen (F)">
              {isFullscreen ? <Minimize size={16} /> : <Maximize size={16} />}
            </button>
          </div>
        </div>
      </div>

      {/* Error Overlay */}
      {errorMsg && (
        <div
          style={{
            position: "absolute",
            inset: 0,
            zIndex: 8,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            background: "rgba(5,7,12,0.84)",
            padding: 24,
          }}
        >
          <div className="q-glass-card" style={{ maxWidth: 480, display: "flex", flexDirection: "column", gap: 14 }}>
            <div style={{ fontSize: 14.5, lineHeight: 1.6, color: "#f8fafc" }}>{errorMsg}</div>
            <div style={{ display: "flex", gap: 10 }}>
              <button className="q-btn primary" onClick={() => void openExternal()}>
                <ExternalLink size={15} />
                <span>{externalPlayerLabel ?? strings.openExternalBtn}</span>
              </button>
              <button className="q-btn" onClick={handleClose}>
                {strings.closeBtn}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Subtitles Drawer Modal */}
      {openPanel === "subtitles" && (
        <div className="q-modal-backdrop" onClick={() => setOpenPanel(null)}>
          <div className="q-modal" style={{ width: 580 }} onClick={(e) => e.stopPropagation()}>
            <div className="q-modal-header">
              <h3 className="q-serif-title" style={{ fontSize: 20 }}>
                {strings.subtitlesBtn}
              </h3>
              <button className="q-btn" style={{ padding: "6px 12px" }} onClick={() => fileInputRef.current?.click()}>
                <Upload size={14} />
                <span>{strings.subtitlesLocalBtn}</span>
              </button>
            </div>
            <div className="q-modal-body" style={{ display: "flex", flexDirection: "column", gap: 18 }}>
              {/* Live Styling & Sync Controls */}
              <div
                style={{
                  padding: 14,
                  borderRadius: 14,
                  background: "rgba(8,10,16,0.75)",
                  border: "1px solid rgba(255,255,255,0.09)",
                  display: "flex",
                  flexDirection: "column",
                  gap: 12,
                }}
              >
                {/* Delay / Sync */}
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                  <span style={{ fontSize: 13, fontWeight: 600 }}>{strings.subtitlesDelayLabel}</span>
                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <button
                      className="q-pill"
                      onClick={() => setSubDelaySec((d) => Number((d - 0.5).toFixed(2)))}
                    >
                      -0.5s
                    </button>
                    <button
                      className="q-pill"
                      onClick={() => setSubDelaySec((d) => Number((d - 0.25).toFixed(2)))}
                    >
                      -0.25s
                    </button>
                    <button
                      className="q-pill active"
                      style={{ minWidth: 66 }}
                      onClick={() => setSubDelaySec(0)}
                    >
                      {subDelaySec >= 0 ? `+${subDelaySec.toFixed(2)}s` : `${subDelaySec.toFixed(2)}s`}
                    </button>
                    <button
                      className="q-pill"
                      onClick={() => setSubDelaySec((d) => Number((d + 0.25).toFixed(2)))}
                    >
                      +0.25s
                    </button>
                    <button
                      className="q-pill"
                      onClick={() => setSubDelaySec((d) => Number((d + 0.5).toFixed(2)))}
                    >
                      +0.5s
                    </button>
                  </div>
                </div>

                {/* Text Size */}
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                  <span style={{ fontSize: 13, fontWeight: 600 }}>{strings.subtitlesSizeLabel}</span>
                  <div className="q-pill-row">
                    {[22, 28, 34, 40].map((px) => (
                      <button
                        key={px}
                        className={`q-pill ${subtitlePrefs.sizePx === px ? "active" : ""}`}
                        onClick={() => onUpdateSubtitlePrefs({ sizePx: px })}
                      >
                        {px}px
                      </button>
                    ))}
                  </div>
                </div>

                {/* Text Color */}
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                  <span style={{ fontSize: 13, fontWeight: 600 }}>{strings.subtitlesColorLabel}</span>
                  <div className="q-pill-row">
                    {[
                      ["#ffffff", "White"],
                      ["#fde047", "Yellow"],
                      ["#67e8f9", "Cyan"],
                    ].map(([hex, label]) => (
                      <button
                        key={hex}
                        className={`q-pill ${subtitlePrefs.color === hex ? "active" : ""}`}
                        onClick={() => onUpdateSubtitlePrefs({ color: hex })}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Background Style */}
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                  <span style={{ fontSize: 13, fontWeight: 600 }}>{strings.subtitlesBgLabel}</span>
                  <div className="q-pill-row">
                    {(
                      [
                        ["box", strings.subtitlesBgBox],
                        ["shadow", strings.subtitlesBgShadow],
                        ["none", strings.subtitlesBgNone],
                      ] as const
                    ).map(([id, label]) => (
                      <button
                        key={id}
                        className={`q-pill ${subtitlePrefs.backgroundStyle === id ? "active" : ""}`}
                        onClick={() => onUpdateSubtitlePrefs({ backgroundStyle: id })}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {subStatus && <div style={{ fontSize: 12, color: "#86efac" }}>{subStatus}</div>}

              {/* Subtitle Tracks List */}
              <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
                <button
                  onClick={() => void selectExternalSubtitleTrack(null)}
                  style={{
                    padding: "10px 14px",
                    borderRadius: 11,
                    textAlign: "start",
                    background:
                      activeSubId === null && activeEmbeddedSubId === null
                        ? "rgba(255,255,255,0.14)"
                        : "rgba(255,255,255,0.04)",
                    border:
                      activeSubId === null && activeEmbeddedSubId === null
                        ? "1px solid #fff"
                        : "1px solid rgba(255,255,255,0.08)",
                    fontWeight: 600,
                    fontSize: 13.5,
                  }}
                >
                  {strings.subtitlesOff}
                </button>

                {/* Embedded MKV Subtitle Tracks */}
                {embeddedSubs.map((tr) => {
                  const active = activeEmbeddedSubId === tr.id;
                  return (
                    <button
                      key={`emb_${tr.id}`}
                      onClick={() => void selectEmbeddedSubtitleTrack(tr)}
                      style={{
                        padding: "10px 14px",
                        borderRadius: 11,
                        textAlign: "start",
                        background: active ? "rgba(255,255,255,0.14)" : "rgba(255,255,255,0.04)",
                        border: active ? "1px solid #fff" : "1px solid rgba(255,255,255,0.08)",
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                      }}
                    >
                      <span style={{ fontSize: 13.5, fontWeight: 600 }}>
                        {tr.title} {tr.lang ? `(${tr.lang})` : ""}
                      </span>
                      <span style={{ fontSize: 11.5, color: "#93c5fd" }}>Embedded MKV</span>
                    </button>
                  );
                })}

                {/* Stremio Addon Subtitle Tracks */}
                {loadingSubs ? (
                  <div style={{ fontSize: 12.5, color: "#94a3b8", padding: 6 }}>{strings.loadingSources}</div>
                ) : (
                  subTracks.map((tr) => {
                    const active = activeSubId === tr.id;
                    return (
                      <button
                        key={tr.id}
                        onClick={() => void selectExternalSubtitleTrack(tr)}
                        style={{
                          padding: "10px 14px",
                          borderRadius: 11,
                          textAlign: "start",
                          background: active ? "rgba(255,255,255,0.14)" : "rgba(255,255,255,0.04)",
                          border: active ? "1px solid #fff" : "1px solid rgba(255,255,255,0.08)",
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                        }}
                      >
                        <span style={{ fontSize: 13.5, fontWeight: 600 }}>{tr.label}</span>
                        <span style={{ fontSize: 11.5, color: "#94a3b8" }}>{tr.addonName}</span>
                      </button>
                    );
                  })
                )}
              </div>
            </div>
            <div className="q-modal-footer">
              <button className="q-btn" onClick={() => setOpenPanel(null)}>
                {strings.closeBtn}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Playback Speed Modal */}
      {openPanel === "speed" && (
        <div className="q-modal-backdrop" onClick={() => setOpenPanel(null)}>
          <div className="q-modal" style={{ width: 380 }} onClick={(e) => e.stopPropagation()}>
            <div className="q-modal-header">
              <h3 className="q-serif-title" style={{ fontSize: 20 }}>
                {strings.speedBtn}
              </h3>
            </div>
            <div className="q-modal-body">
              <div className="q-pill-row">
                {[0.5, 0.75, 1, 1.25, 1.5, 1.75, 2].map((r) => (
                  <button
                    key={r}
                    className={`q-pill ${speed === r ? "active" : ""}`}
                    onClick={() => {
                      setSpeed(r);
                      setOpenPanel(null);
                    }}
                  >
                    {r}x
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Audio Track Modal */}
      {openPanel === "audio" && (
        <div className="q-modal-backdrop" onClick={() => setOpenPanel(null)}>
          <div className="q-modal" style={{ width: 440 }} onClick={(e) => e.stopPropagation()}>
            <div className="q-modal-header">
              <h3 className="q-serif-title" style={{ fontSize: 20 }}>
                {strings.audioTrackBtn}
              </h3>
            </div>
            <div className="q-modal-body" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {audioTracks.map((tr) => (
                <button
                  key={tr.id}
                  onClick={() => {
                    seriesAudioAppliedRef.current = true;
                    if (engineMode === "mpv") {
                      void mpvSetAudioTrack(tr.id).catch(() => {});
                    } else if (hlsRef.current) {
                      hlsRef.current.audioTrack = tr.id;
                    }
                    setActiveAudioId(tr.id);
                    onSaveSeriesAudioPref?.(null, tr.name);
                    setOpenPanel(null);
                  }}
                  style={{
                    padding: "10px 14px",
                    borderRadius: 11,
                    textAlign: "start",
                    background: activeAudioId === tr.id ? "rgba(255,255,255,0.14)" : "rgba(255,255,255,0.04)",
                    border: activeAudioId === tr.id ? "1px solid #fff" : "1px solid rgba(255,255,255,0.08)",
                    fontSize: 13.5,
                    fontWeight: 600,
                  }}
                >
                  {tr.name}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Switch Source Modal */}
      {openPanel === "sources" && (
        <div className="q-modal-backdrop" onClick={() => setOpenPanel(null)}>
          <div className="q-modal" onClick={(e) => e.stopPropagation()}>
            <div className="q-modal-header">
              <h3 className="q-serif-title" style={{ fontSize: 20 }}>
                {strings.switchSourceBtn}
              </h3>
            </div>
            <div className="q-modal-body" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {allSources.map((src, i) => {
                const active = src.url === currentSource.url;
                return (
                  <button
                    key={`${src.addonId}_${i}`}
                    onClick={() => {
                      setCurrentSource(src);
                      setOpenPanel(null);
                    }}
                    style={{
                      padding: "11px 14px",
                      borderRadius: 12,
                      textAlign: "start",
                      background: active ? "rgba(255,255,255,0.14)" : "rgba(255,255,255,0.04)",
                      border: active ? "1px solid #fff" : "1px solid rgba(255,255,255,0.08)",
                    }}
                  >
                    <div style={{ fontSize: 13.5, fontWeight: 700 }}>
                      {src.title} {src.sizeLabel ? `· ${src.sizeLabel}` : ""}
                    </div>
                    <div style={{ fontSize: 11.5, color: "#94a3b8" }}>
                      {src.filename || src.description || src.addonName}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
      {/* Skip Recap / Skip Intro Floating Pill */}
      {(showSkipRecap || showSkipIntro) && (
        <div
          style={{
            position: "absolute",
            insetInlineEnd: 28,
            bottom: hudVisible ? 156 : 48,
            zIndex: 55,
            display: "flex",
            alignItems: "center",
            gap: 8,
            transition: "bottom 180ms ease",
          }}
        >
          <button
            className="q-btn primary"
            style={{ padding: "10px 18px", fontWeight: 700, boxShadow: "0 8px 24px rgba(0,0,0,0.45)" }}
            onClick={() => {
              const targetEnd = showSkipRecap
                ? effectiveSegments.recapEndMs
                : effectiveSegments.introEndMs;
              if (targetEnd != null) {
                const targetSec = computeSkipSeekTarget(targetEnd, durMs) / 1000;
                seekToAbs(targetSec);
              }
              if (showSkipRecap) setRecapDismissed(true);
              else setIntroDismissed(true);
            }}
          >
            <SkipForward size={15} />
            <span>{showSkipRecap ? strings.skipRecapBtn : strings.skipIntroBtn}</span>
          </button>
          <button
            className="q-btn"
            style={{ padding: "10px 10px" }}
            aria-label="Dismiss"
            onClick={() => {
              if (showSkipRecap) setRecapDismissed(true);
              else setIntroDismissed(true);
            }}
          >
            <X size={14} />
          </button>
        </div>
      )}

      {/* Skip Credits / Fallback Next Episode Pill (superseded by B1 countdown card) */}
      {!showSkipRecap && !showSkipIntro && skipOutroEnabled && !hasNextEpisode && !hasBlockingSkipModal && !errorMsg && inOutroWindow && !effectiveSegments.isFallbackOutro && effectiveSegments.outroEndMs != null && (
        <div
          style={{
            position: "absolute",
            insetInlineEnd: 28,
            bottom: hudVisible ? 156 : 48,
            zIndex: 55,
          }}
        >
          <button
            className="q-btn primary"
            style={{ padding: "10px 18px", fontWeight: 700 }}
            onClick={() => seekToAbs(computeSkipSeekTarget(effectiveSegments.outroEndMs!, durMs) / 1000)}
          >
            <SkipForward size={15} />
            <span>{strings.skipCreditsBtn}</span>
          </button>
        </div>
      )}

      {/* B1: Next Episode Countdown Card */}
      {showNextEpisodeCard && !showSkipRecap && !showSkipIntro && (
        <div
          style={{
            position: "absolute",
            insetInlineEnd: 28,
            bottom: hudVisible ? 156 : 48,
            zIndex: 58,
            width: "min(360px, 90vw)",
            padding: "16px 18px",
            borderRadius: 16,
            background: "rgba(10,14,24,0.92)",
            backdropFilter: "blur(14px)",
            border: "1px solid rgba(255,255,255,0.16)",
            boxShadow: "0 14px 36px rgba(0,0,0,0.55)",
            display: "flex",
            flexDirection: "column",
            gap: 10,
            transition: "bottom 180ms ease",
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
            <span style={{ fontSize: 12, fontWeight: 700, color: "var(--q-accent)", letterSpacing: 0.4 }}>
              {strings.nextEpisodeTitle}
              {nextEpisodeLabel ? ` · ${nextEpisodeLabel}` : ""}
            </span>
            {playbackPrefs.autoPlayNextEpisode && (
              <span style={{ fontSize: 12, color: "#cbd5e1", fontVariantNumeric: "tabular-nums" }}>
                {strings.startingInSec.replace("{s}", String(nextCountdown))}
              </span>
            )}
          </div>
          {nextEpisodeTitle && (
            <div style={{ fontSize: 14.5, fontWeight: 700, color: "#fff" }}>{nextEpisodeTitle}</div>
          )}
          <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
            <button
              className="q-btn"
              onClick={() => {
                onUserInput?.();
                setNextEpisodeCancelled(true);
              }}
            >
              {strings.cancelBtn}
            </button>
            <button
              className="q-btn primary"
              onClick={() => {
                onUserInput?.();
                nextEpisodeTriggeredRef.current = true;
                onNextEpisode?.(false);
              }}
            >
              <Play size={14} fill="currentColor" />
              <span>{strings.playNowBtn}</span>
            </button>
          </div>
        </div>
      )}

      {/* B2: Still Watching? Prompt */}
      {showStillWatching && (
        <div
          style={{
            position: "absolute",
            inset: 0,
            zIndex: 82,
            background: "rgba(5,7,12,0.82)",
            backdropFilter: "blur(8px)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: 24,
          }}
        >
          <div
            style={{
              width: "min(440px, 100%)",
              background: "rgba(15,20,32,0.96)",
              border: "1px solid rgba(255,255,255,0.16)",
              borderRadius: 18,
              padding: "26px 28px",
              display: "flex",
              flexDirection: "column",
              gap: 14,
              textAlign: "center",
            }}
          >
            <h3 className="q-serif-title" style={{ margin: 0, fontSize: 24, color: "#fff" }}>
              {strings.stillWatchingTitle}
            </h3>
            <p style={{ margin: 0, fontSize: 13.5, color: "#cbd5e1", lineHeight: 1.6 }}>
              {strings.stillWatchingBody.replace("{s}", String(stillWatchingLeft))}
            </p>
            <div style={{ display: "flex", gap: 10, justifyContent: "center", flexWrap: "wrap" }}>
              <button className="q-btn" onClick={handleClose}>
                {strings.stopPlaybackBtn}
              </button>
              <button
                className="q-btn primary"
                onClick={() => {
                  onUserInput?.();
                  setShowStillWatching(false);
                  setUserPaused(false);
                  setPlaying(true);
                  if (engineMode === "mpv") {
                    void mpvSetPause(false).catch(() => {});
                  } else {
                    void videoRef.current?.play();
                  }
                }}
              >
                {strings.keepWatchingBtn}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* B3: Pause Screen Overlay (keyed on userPaused, never flashes during seeks) */}
      {showPauseOverlay && (
        <div
          onClick={togglePlay}
          style={{
            position: "absolute",
            inset: 0,
            zIndex: 42,
            background: "linear-gradient(180deg, rgba(4,6,12,0.52) 0%, rgba(4,6,12,0.22) 45%, rgba(4,6,12,0.86) 100%)",
            display: "flex",
            flexDirection: "column",
            justifyContent: "space-between",
            padding: "42px 52px",
            cursor: "pointer",
          }}
        >
          <div style={{ display: "flex", justifyContent: "flex-end" }}>
            <div
              style={{
                fontSize: 28,
                fontWeight: 600,
                color: "rgba(255,255,255,0.88)",
                fontVariantNumeric: "tabular-nums",
              }}
            >
              {clockText}
            </div>
          </div>
          <div style={{ maxWidth: 680, display: "flex", flexDirection: "column", gap: 10 }}>
            <span
              style={{
                alignSelf: "flex-start",
                padding: "4px 10px",
                borderRadius: 6,
                background: "rgba(255,255,255,0.14)",
                fontSize: 11,
                fontWeight: 800,
                letterSpacing: 1.5,
                textTransform: "uppercase",
                color: "var(--q-accent)",
              }}
            >
              PAUSED
            </span>
            <h2 className="q-serif-title" style={{ margin: 0, fontSize: 38, color: "#fff", lineHeight: 1.12 }}>
              {title}
            </h2>
            {episodeLabel && (
              <div style={{ fontSize: 15, fontWeight: 700, color: "#e2e8f0" }}>{episodeLabel}</div>
            )}
            {synopsis && (
              <p
                style={{
                  margin: 0,
                  fontSize: 14.5,
                  lineHeight: 1.65,
                  color: "rgba(226,232,240,0.88)",
                  display: "-webkit-box",
                  WebkitLineClamp: 3,
                  WebkitBoxOrient: "vertical",
                  overflow: "hidden",
                }}
              >
                {synopsis}
              </p>
            )}
          </div>
        </div>
      )}

      {/* B4: Double-Esc Exit Confirmation Pill */}
      {showExitPill && (
        <div
          style={{
            position: "absolute",
            top: 28,
            left: "50%",
            transform: "translateX(-50%)",
            zIndex: 90,
            padding: "10px 18px",
            borderRadius: 999,
            background: "rgba(10,14,24,0.92)",
            border: "1px solid rgba(255,255,255,0.22)",
            color: "#fff",
            fontSize: 13.5,
            fontWeight: 700,
            boxShadow: "0 8px 24px rgba(0,0,0,0.45)",
            pointerEvents: "none",
          }}
        >
          {strings.pressEscAgainToExit}
        </div>
      )}

      {/* Part C: In-Player Episodes Panel */}
      {openPanel === "episodes" && (
        <div
          className="q-modal-backdrop"
          style={{ justifyContent: "flex-end", padding: 0, alignItems: "stretch" }}
          onClick={() => setOpenPanel(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: "min(440px, 94vw)",
              height: "100%",
              background: "rgba(12,16,26,0.97)",
              borderInlineStart: "1px solid rgba(255,255,255,0.12)",
              display: "flex",
              flexDirection: "column",
              padding: "20px 18px",
              gap: 12,
              overflow: "hidden",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <h3 className="q-serif-title" style={{ margin: 0, fontSize: 22, color: "#fff" }}>
                {strings.playerEpisodesBtn}
              </h3>
              <button className="q-btn" style={{ padding: 7 }} onClick={() => setOpenPanel(null)}>
                <X size={16} />
              </button>
            </div>

            {seasonNumbers.length > 1 && (
              <div className="q-pill-row" style={{ flexWrap: "nowrap", overflowX: "auto", paddingBottom: 4 }}>
                {seasonNumbers.map((sn) => (
                  <button
                    key={sn}
                    className={`q-pill ${selectedEpSeason === sn ? "active" : ""}`}
                    onClick={() => setSelectedEpSeason(sn)}
                  >
                    {strings.seasonPrefix} {sn}
                  </button>
                ))}
              </div>
            )}

            {episodeSwitchMissing && (
              <div
                style={{
                  padding: "8px 12px",
                  borderRadius: 10,
                  background: "rgba(239,68,68,0.18)",
                  border: "1px solid rgba(248,113,113,0.4)",
                  color: "#fecaca",
                  fontSize: 12.5,
                }}
              >
                {strings.nextEpisodeStreamMissing.replace(
                  "{ep}",
                  `S${episodeSwitchMissing.season}E${episodeSwitchMissing.episode}`
                )}
              </div>
            )}

            <div style={{ flex: 1, overflowY: "auto", display: "flex", flexDirection: "column", gap: 8 }}>
              {seriesEpisodes
                .filter((ep) => ep.season === selectedEpSeason)
                .map((ep) => {
                  const isCurrent = ep.id === streamId;
                  const isWatched = watchedEpSet.has(ep.id);
                  const masked = shouldMaskEpisode(hideEpisodeSpoilers, ep.id, watchedEpSet);
                  const isLoading = episodeSwitchLoadingId === ep.id;
                  const frac = epProgressFractionById.get(ep.id) ?? 0;
                  return (
                    <button
                      key={ep.id}
                      onClick={() => {
                        if (isCurrent) {
                          setOpenPanel(null);
                          return;
                        }
                        onUserInput?.();
                        onSelectEpisode?.(ep, seriesEpisodes);
                      }}
                      disabled={isLoading}
                      style={{
                        position: "relative",
                        display: "flex",
                        gap: 12,
                        padding: 10,
                        borderRadius: 12,
                        textAlign: "start",
                        background: isCurrent
                          ? "rgba(255,255,255,0.14)"
                          : "rgba(255,255,255,0.04)",
                        border: isCurrent
                          ? "1px solid var(--q-accent)"
                          : "1px solid rgba(255,255,255,0.08)",
                        cursor: isLoading ? "wait" : "pointer",
                      }}
                    >
                      <div
                        style={{
                          position: "relative",
                          width: 112,
                          height: 64,
                          borderRadius: 8,
                          overflow: "hidden",
                          flexShrink: 0,
                          background: "rgba(255,255,255,0.08)",
                        }}
                      >
                        {ep.thumbnail && !masked && (
                          <img
                            src={ep.thumbnail}
                            alt=""
                            style={{ width: "100%", height: "100%", objectFit: "cover" }}
                          />
                        )}
                        {frac > 0 && (
                          <div
                            style={{
                              position: "absolute",
                              insetInlineStart: 0,
                              bottom: 0,
                              height: 3,
                              width: `${Math.round(frac * 100)}%`,
                              background: "var(--q-accent)",
                            }}
                          />
                        )}
                      </div>
                      <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 4 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                          <span style={{ fontSize: 11.5, fontWeight: 700, color: "var(--q-accent)" }}>
                            E{ep.episode}
                          </span>
                          <span
                            style={{
                              fontSize: 13.5,
                              fontWeight: 700,
                              color: "#fff",
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                          >
                            {masked ? `S${ep.season}E${ep.episode}` : ep.title}
                          </span>
                          {isWatched && (
                            <CheckCircle2 size={14} color="#34d399" style={{ flexShrink: 0 }} />
                          )}
                        </div>
                        {!masked && ep.overview && (
                          <div
                            style={{
                              fontSize: 11.5,
                              color: "#94a3b8",
                              lineHeight: 1.4,
                              display: "-webkit-box",
                              WebkitLineClamp: 2,
                              WebkitBoxOrient: "vertical",
                              overflow: "hidden",
                            }}
                          >
                            {ep.overview}
                          </div>
                        )}
                        {isLoading && (
                          <div style={{ fontSize: 11, color: "var(--q-accent)" }}>
                            {strings.loadingSources}
                          </div>
                        )}
                      </div>
                    </button>
                  );
                })}
            </div>
          </div>
        </div>
      )}

      {seasonCompleteOpen && (
        <div
          style={{
            position: "absolute",
            inset: 0,
            zIndex: 80,
            background: "rgba(5,7,12,0.82)",
            backdropFilter: "blur(8px)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: 24,
          }}
        >
          <div
            className="q-glass-card"
            style={{
              width: "min(440px, 92vw)",
              padding: "28px 26px",
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              textAlign: "center",
              gap: 14,
            }}
          >
            <h2 className="q-serif-title" style={{ fontSize: 26, margin: 0 }}>
              {strings.seasonCompleteTitle}
            </h2>
            <p style={{ margin: 0, fontSize: 14, color: "#cbd5e1", lineHeight: 1.55 }}>
              {strings.seasonCompleteDesc}
            </p>
            <div style={{ display: "flex", gap: 10, paddingTop: 8, flexWrap: "wrap", justifyContent: "center" }}>
              <button
                type="button"
                className="q-btn primary"
                onClick={() => handleClose()}
              >
                {strings.seasonCompleteBack}
              </button>
              <button
                type="button"
                className="q-btn"
                onClick={() => {
                  setSeasonCompleteOpen(false);
                  eofHandledRef.current = false;
                  seekToAbs(0);
                  if (engineMode === "mpv") {
                    void mpvSetPause(false).catch(() => {});
                  } else {
                    void videoRef.current?.play();
                  }
                }}
              >
                {strings.seasonCompleteReplay}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
