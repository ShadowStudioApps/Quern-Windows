import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import Hls from "hls.js";
import {
  ExternalLink,
  Gauge,
  Layers,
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
  isShortPlaceholderDuration,
  requiredSustainedPlaybackMs,
} from "../data/sourceStreamGuard";
import {
  getMediaSubtitles,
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
  traktScrobble,
} from "../data/storage";
import {
  matchPreferredTrack,
  SeriesPreference,
} from "../data/seriesPreferences";
import { QuernStrings } from "../i18n/strings";
import {
  MpvTrackItem,
  PlaybackPreferences,
  StreamSource,
  SubtitleCue,
  SubtitlePreferences,
  SubtitleTrack,
  formatDuration,
} from "../model/state";

type HudPanel = null | "subtitles" | "sources" | "speed" | "audio";

function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export function VideoPlayerModal({
  title,
  mediaType,
  streamId,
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
  onRecordSourceSuccess,
  onUpdateSubtitlePrefs,
  onSaveProgress,
  onClose,
}: {
  title: string;
  mediaType: string;
  streamId: string;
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
  onNextEpisode?: () => void;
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

  // Timeline hover preview & scrubbing
  const [hoverTime, setHoverTime] = useState<number | null>(null);
  const [hoverPct, setHoverPct] = useState<number>(0);
  const [scrubbing, setScrubbing] = useState(false);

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
            if (!seriesAudioAppliedRef.current && seriesPreference && (seriesPreference.audioLanguage || seriesPreference.audioLabel)) {
              const matched = matchPreferredTrack(
                snap.audioTracks.map((t) => ({ id: t.id, lang: t.lang, label: t.title })),
                seriesPreference.audioLanguage,
                seriesPreference.audioLabel
              );
              if (matched) {
                seriesAudioAppliedRef.current = true;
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
            if (playbackPrefs.autoPlayNextEpisode && hasNextEpisode && onNextEpisode) {
              onNextEpisode();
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
          setAudioTracks(
            hls.audioTracks.map((a, i) => ({
              id: i,
              name: a.name || a.lang || `Track ${i + 1}`,
            }))
          );
          setActiveAudioId(hls.audioTrack);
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
    if (engineMode === "mpv") {
      const nextPaused = playing;
      setPlaying(!nextPaused);
      void mpvSetPause(nextPaused).catch(() => {});
    } else {
      const v = videoRef.current;
      if (!v) return;
      if (v.paused) void v.play();
      else v.pause();
    }
    bumpHud();
  }, [engineMode, playing, bumpHud]);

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

  // Keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (openPanel) setOpenPanel(null);
        else handleClose();
      } else if (e.key === " ") {
        e.preventDefault();
        togglePlay();
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        seekBy(playbackPrefs.skipStepSec);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        seekBy(-playbackPrefs.skipStepSec);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setMuted(false);
        setVolume((v) => Math.min(1, Number((v + 0.1).toFixed(2))));
        bumpHud();
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        setVolume((v) => Math.max(0, Number((v - 0.1).toFixed(2))));
        bumpHud();
      } else if (e.key === "m" || e.key === "M") {
        setMuted((m) => !m);
        bumpHud();
      } else if (e.key === "f" || e.key === "F") {
        toggleFullscreen();
      } else if (e.key === "c" || e.key === "C") {
        setOpenPanel((p) => (p === "subtitles" ? null : "subtitles"));
        setHudVisible(true);
      } else if (e.key === "i" || e.key === "I") {
        setShowPlaybackInfo((v) => !v);
        setHudVisible(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [openPanel, handleClose, togglePlay, seekBy, playbackPrefs.skipStepSec, toggleFullscreen, bumpHud]);

  // Active subtitle cue(s) at currentTime - subDelaySec
  const activeCueText = useMemo(() => {
    if (!cues.length) return "";
    const t = currentTime - subDelaySec;
    const hits = cues.filter((c) => t >= c.startSec && t <= c.endSec);
    return hits.map((h) => h.text).join("\n");
  }, [cues, currentTime, subDelaySec]);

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
            {/* Hover Timestamp Tooltip */}
            {hoverTime !== null && duration > 0 && (
              <div
                style={{
                  position: "absolute",
                  bottom: 24,
                  left: `${Math.max(4, Math.min(96, hoverPct))}%`,
                  transform: "translateX(-50%)",
                  padding: "4px 9px",
                  borderRadius: 7,
                  background: "rgba(12,15,24,0.95)",
                  border: "1px solid rgba(255,255,255,0.22)",
                  fontSize: 12,
                  fontWeight: 700,
                  color: "#fff",
                  pointerEvents: "none",
                }}
              >
                {formatDuration(hoverTime)}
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
              <button className="q-btn" style={{ padding: "8px 13px" }} onClick={onNextEpisode}>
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
