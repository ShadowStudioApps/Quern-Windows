import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, ExternalLink, Heart, Play, Users } from "lucide-react";
import { runPluginsForMedia } from "../data/pluginSandbox";
import {
  effectiveStartPositionMs,
  guardAndSortStreams,
  isFinishedProgress,
  parseRuntimeMinutes,
  pickBestPlayableStream,
} from "../data/sourceStreamGuard";
import {
  DEBRID_SERVICE_LABELS,
  debridCheckCached,
  debridConnectedServices,
  debridResolve,
  DebridServiceType,
  getMediaDetail,
  getMediaStreams,
  openInExternalPlayer,
  TmdbDetailEnrichment,
  tmdbGetDetailEnrichment,
} from "../data/storage";
import { QuernStrings } from "../i18n/strings";
import {
  EpisodeItem,
  MediaDetail,
  MediaItem,
  PlaybackPreferences,
  PluginRepository,
  SourceMemoryEntry,
  StreamSource,
  WatchProgressItem,
  formatDuration,
  isServerStreamRef,
  resolveDisplayImageUrl,
  upgradeTmdbBackdrop,
} from "../model/state";

export function DetailView({
  item,
  isFavorite,
  savedProgress,
  playbackPrefs,
  pluginsEnabled,
  pluginRepos,
  safeModeActive = false,
  sourceMemory,
  strings,
  externalPlayerLabel,
  onBack,
  onToggleFavorite,
  onPluginOutcome,
  onPlaySource,
}: {
  item: MediaItem;
  isFavorite: boolean;
  savedProgress: WatchProgressItem | null;
  playbackPrefs: PlaybackPreferences;
  pluginsEnabled: boolean;
  pluginRepos: PluginRepository[];
  safeModeActive?: boolean;
  sourceMemory: SourceMemoryEntry[];
  strings: QuernStrings;
  externalPlayerLabel: string | null;
  onBack: () => void;
  onToggleFavorite: () => void;
  onPluginOutcome: (succeededKeys: string[], failedKeys: string[]) => void;
  onPlaySource: (params: {
    source: StreamSource;
    allSources: StreamSource[];
    streamId: string;
    title: string;
    expectedRuntimeMinutes: number | null;
    episodeId?: string;
    episodeLabel?: string;
    nextEpisode?: EpisodeItem | null;
    startPositionMs: number;
  }) => void;
}) {
  const [detail, setDetail] = useState<MediaDetail | null>(null);
  const [selectedSeason, setSelectedSeason] = useState<number>(1);
  const [selectedEpisode, setSelectedEpisode] = useState<EpisodeItem | null>(null);
  const [addonStreams, setAddonStreams] = useState<StreamSource[]>([]);
  const [pluginStreams, setPluginStreams] = useState<StreamSource[]>([]);
  const [loadingStreams, setLoadingStreams] = useState(true);
  const [loadingPlugins, setLoadingPlugins] = useState(false);
  const [externalMsg, setExternalMsg] = useState<string | null>(null);
  const [debridMsg, setDebridMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [resolvingHash, setResolvingHash] = useState(false);
  const [hasConnectedDebrid, setHasConnectedDebrid] = useState(false);
  const [cachedByHash, setCachedByHash] = useState<Record<string, DebridServiceType>>({});
  const [tmdbEnrich, setTmdbEnrich] = useState<TmdbDetailEnrichment>({ logoUrl: null, cast: [] });
  const [logoImgFailed, setLogoImgFailed] = useState(false);

  const memoryEntry = useMemo(
    () => sourceMemory.find((m) => m.key === `${item.mediaType}:${item.id}`) ?? null,
    [sourceMemory, item.mediaType, item.id]
  );

  // Load detail + initial streams
  useEffect(() => {
    let active = true;
    setDetail(null);
    setSelectedEpisode(null);
    setAddonStreams([]);
    setPluginStreams([]);
    setLoadingStreams(true);

    void (async () => {
      try {
        const fetched = await getMediaDetail(item.mediaType, item.id);
        if (!active) return;
        setDetail(fetched);
        if (fetched.episodes.length > 0) {
          const ordered = [...fetched.episodes].sort((a, b) =>
            a.season !== b.season ? a.season - b.season : a.episode - b.episode
          );
          const resumedIdx = savedProgress?.episodeId
            ? ordered.findIndex((e) => e.id === savedProgress.episodeId)
            : -1;
          if (resumedIdx >= 0) {
            const finished =
              savedProgress && isFinishedProgress(savedProgress.positionMs, savedProgress.durationMs);
            // v1.12.0: a finished episode automatically advances to the next one
            const target = finished && resumedIdx + 1 < ordered.length ? ordered[resumedIdx + 1] : ordered[resumedIdx];
            setSelectedSeason(target.season);
            setSelectedEpisode(target);
          } else {
            const seasons = Array.from(new Set(ordered.map((e) => e.season))).sort((a, b) => a - b);
            const firstSeason = seasons.find((s) => s > 0) ?? seasons[0];
            setSelectedSeason(firstSeason);
            const firstEp = ordered.find((e) => e.season === firstSeason) ?? ordered[0];
            setSelectedEpisode(firstEp);
          }
        } else {
          const found = await getMediaStreams(item.mediaType, item.id);
          if (!active) return;
          setAddonStreams(found);
          setLoadingStreams(false);
        }
      } catch {
        if (!active) return;
        const found = await getMediaStreams(item.mediaType, item.id).catch(() => []);
        if (!active) return;
        setAddonStreams(found);
        setLoadingStreams(false);
      }
    })();

    return () => {
      active = false;
    };
  }, [item.id, item.mediaType]);

  // Post-first-paint TMDB enrichment (cast w185 photos + transparent logo when addon has none)
  useEffect(() => {
    let active = true;
    setTmdbEnrich({ logoUrl: null, cast: [] });
    setLogoImgFailed(false);
    const timer = window.setTimeout(() => {
      void tmdbGetDetailEnrichment(item.mediaType, item.id).then((res) => {
        if (active) setTmdbEnrich(res);
      });
    }, 60);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [item.id, item.mediaType]);

  // Fetch episode streams when episode changes
  useEffect(() => {
    if (!selectedEpisode) return;
    let active = true;
    setLoadingStreams(true);
    setAddonStreams([]);
    setPluginStreams([]);
    void (async () => {
      const found = await getMediaStreams(item.mediaType, selectedEpisode.id).catch(() => []);
      if (!active) return;
      setAddonStreams(found);
      setLoadingStreams(false);
    })();
    return () => {
      active = false;
    };
  }, [selectedEpisode, item.mediaType]);

  // Run sandboxed plugins in parallel (non-blocking: Play never waits for plugins!)
  useEffect(() => {
    if (!pluginsEnabled || safeModeActive || pluginRepos.length === 0) {
      setPluginStreams([]);
      return;
    }
    if (detail?.episodes.length && !selectedEpisode) return;

    let active = true;
    setLoadingPlugins(true);
    const parsedYear = (detail?.year ?? item.year)?.match(/\d{4}/)?.[0];
    const reqType = item.mediaType === "series" ? "series" : "movie";

    void runPluginsForMedia(pluginRepos, {
      contractVersion: 1,
      type: reqType,
      imdbId: item.id.startsWith("tt") ? item.id : undefined,
      title: detail?.title ?? item.title,
      year: parsedYear ? parseInt(parsedYear, 10) : undefined,
      season: selectedEpisode?.season,
      episode: selectedEpisode?.episode,
    })
      .then((outcome) => {
        if (!active) return;
        setPluginStreams(outcome.streams);
        if (outcome.succeededPluginKeys.length > 0 || outcome.failedPluginKeys.length > 0) {
          onPluginOutcome(outcome.succeededPluginKeys, outcome.failedPluginKeys);
        }
      })
      .finally(() => {
        if (active) setLoadingPlugins(false);
      });

    return () => {
      active = false;
    };
  }, [
    pluginsEnabled,
    safeModeActive,
    pluginRepos.length,
    item.id,
    item.mediaType,
    detail?.title,
    selectedEpisode?.id,
  ]);

  const seasons = useMemo(() => {
    if (!detail?.episodes.length) return [];
    return Array.from(new Set(detail.episodes.map((e) => e.season))).sort((a, b) => a - b);
  }, [detail]);

  const orderedEpisodes = useMemo(() => {
    if (!detail?.episodes.length) return [];
    return [...detail.episodes].sort((a, b) =>
      a.season !== b.season ? a.season - b.season : a.episode - b.episode
    );
  }, [detail]);

  const seasonEpisodes = useMemo(
    () => orderedEpisodes.filter((e) => e.season === selectedSeason),
    [orderedEpisodes, selectedSeason]
  );

  const nextEpisode = useMemo(() => {
    if (!selectedEpisode || orderedEpisodes.length === 0) return null;
    const idx = orderedEpisodes.findIndex((e) => e.id === selectedEpisode.id);
    if (idx < 0 || idx + 1 >= orderedEpisodes.length) return null;
    return orderedEpisodes[idx + 1];
  }, [selectedEpisode, orderedEpisodes]);

  const displayTitle = detail?.title ?? item.title;
  const displayDesc = detail?.description ?? item.description;
  const displayBackdrop = upgradeTmdbBackdrop(
    detail?.backdropUrl ?? item.backdropUrl ?? detail?.posterUrl ?? item.posterUrl,
    "w1280"
  );
  const displayPoster = detail?.posterUrl ?? item.posterUrl;
  const displayYear = detail?.year ?? item.year;
  const displayRating = detail?.rating ?? item.rating;
  const displayGenres = detail?.genres?.length ? detail.genres : item.genres;
  const displayLogo = (!logoImgFailed && (detail?.logoUrl || item.logoUrl || tmdbEnrich.logoUrl)) || null;
  const enrichedCast = useMemo(() => {
    const addonNames = detail?.cast ?? [];
    if (addonNames.length === 0) return tmdbEnrich.cast;
    const byNorm = new Map(tmdbEnrich.cast.map((c) => [c.name.trim().toLowerCase(), c]));
    return addonNames.slice(0, 12).map((name) => {
      const match = byNorm.get(name.trim().toLowerCase());
      return {
        name,
        personId: match?.personId ?? 0,
        photoUrl: match?.photoUrl ?? null,
      };
    });
  }, [detail?.cast, tmdbEnrich.cast]);
  const expectedRuntimeMinutes = parseRuntimeMinutes(detail?.runtime);

  // P1: Local-only check for stored Debrid services (zero network I/O on Details open)
  useEffect(() => {
    let active = true;
    void debridConnectedServices().then((list) => {
      if (active) setHasConnectedDebrid(list.length > 0);
    });
    return () => {
      active = false;
    };
  }, []);

  // Merge addon + plugin streams and apply v1.12.0 SourceStreamGuard
  const guardedStreams = useMemo(
    () => guardAndSortStreams([...addonStreams, ...pluginStreams], memoryEntry),
    [addonStreams, pluginStreams, memoryEntry]
  );

  // Batch-check cached infoHashes once per stream list after render (never blocks first paint)
  const hashKey = useMemo(() => {
    if (!hasConnectedDebrid) return "";
    const hashes = Array.from(
      new Set(
        guardedStreams
          .map((s) => s.infoHash?.trim().toLowerCase())
          .filter((h): h is string => Boolean(h))
      )
    );
    return hashes.join(",");
  }, [hasConnectedDebrid, guardedStreams]);

  useEffect(() => {
    if (!hashKey) {
      setCachedByHash({});
      return;
    }
    let active = true;
    const hashes = hashKey.split(",");
    void debridCheckCached(hashes).then((map) => {
      if (active) setCachedByHash(map);
    });
    return () => {
      active = false;
    };
  }, [hashKey]);

  const playableStreams = useMemo(() => {
    const filtered = hasConnectedDebrid
      ? guardedStreams.filter((s) => Boolean(s.url) || Boolean(s.infoHash))
      : guardedStreams.filter((s) => Boolean(s.url));
    if (!hasConnectedDebrid || Object.keys(cachedByHash).length === 0) {
      return filtered;
    }
    const cached: StreamSource[] = [];
    const uncached: StreamSource[] = [];
    for (const s of filtered) {
      const h = s.infoHash?.trim().toLowerCase();
      if (h && cachedByHash[h]) {
        cached.push(s);
      } else {
        uncached.push(s);
      }
    }
    return [...cached, ...uncached];
  }, [guardedStreams, hasConnectedDebrid, cachedByHash]);
  // P2: Auto-Play / bestStream NEVER picks an uncached infoHash stream
  // (only direct URL streams and cached hashes; uncached hashes require explicit user click)
  const autoPickCandidates = useMemo(
    () =>
      playableStreams.filter(
        (s) =>
          Boolean(s.url) ||
          Boolean(s.infoHash && cachedByHash[s.infoHash.trim().toLowerCase()])
      ),
    [playableStreams, cachedByHash]
  );
  const bestStream = useMemo(
    () => pickBestPlayableStream(autoPickCandidates),
    [autoPickCandidates]
  );

  const activeStreamId = selectedEpisode?.id ?? item.id;
  const playTitle = selectedEpisode
    ? `${displayTitle} · S${selectedEpisode.season}E${selectedEpisode.episode}`
    : displayTitle;

  const matchingProgress =
    savedProgress && (!selectedEpisode || savedProgress.episodeId === selectedEpisode.id)
      ? savedProgress
      : null;

  const effectiveStartMs = matchingProgress
    ? effectiveStartPositionMs(matchingProgress.positionMs, matchingProgress.durationMs)
    : 0;
  const canResumeHere = effectiveStartMs > 5000;

  const resolveSourceIfNeeded = async (src: StreamSource): Promise<StreamSource | null> => {
    if (
      src.url &&
      (src.url.startsWith("https://") || src.url.startsWith("http://") || isServerStreamRef(src.url))
    ) {
      return src;
    }
    if (!src.infoHash) return null;
    setResolvingHash(true);
    setDebridMsg({ ok: true, text: strings.debridResolvingStream });
    const pref = cachedByHash[src.infoHash.trim().toLowerCase()] ?? null;
    try {
      const resolvedUrl = await debridResolve(src.infoHash, src.fileIdx ?? null, pref);
      if (!resolvedUrl || !(resolvedUrl.startsWith("https://") || resolvedUrl.startsWith("http://"))) {
        setDebridMsg({ ok: false, text: strings.debridResolveFailed });
        return null;
      }
      setDebridMsg(null);
      return { ...src, url: resolvedUrl };
    } catch {
      // P3: Catch invoke errors and never leave "resolving" stuck
      setDebridMsg({ ok: false, text: strings.debridResolveFailed });
      return null;
    } finally {
      setResolvingHash(false);
    }
  };

  const launchExternal = async (src: StreamSource) => {
    if (isServerStreamRef(src.url)) {
      setExternalMsg(strings.mediaServerExternalDisabled);
      setTimeout(() => setExternalMsg(null), 4000);
      return;
    }
    const ready = await resolveSourceIfNeeded(src);
    if (!ready?.url) return;
    if (isServerStreamRef(ready.url)) {
      setExternalMsg(strings.mediaServerExternalDisabled);
      setTimeout(() => setExternalMsg(null), 4000);
      return;
    }
    try {
      const startSec = canResumeHere ? Math.floor(effectiveStartMs / 1000) : 0;
      const appName = await openInExternalPlayer(ready.url, playTitle, startSec);
      setExternalMsg(`Launched in ${appName}`);
      setTimeout(() => setExternalMsg(null), 3500);
    } catch (e) {
      setExternalMsg(String(e));
    }
  };

  const triggerPlay = (src: StreamSource) => {
    if (playbackPrefs.preferredPlayer === "external" && !isServerStreamRef(src.url)) {
      void launchExternal(src);
      return;
    }
    void (async () => {
      const ready = await resolveSourceIfNeeded(src);
      if (!ready?.url) return;
      onPlaySource({
        source: ready,
        allSources: playableStreams.filter((s) => Boolean(s.url)),
        streamId: activeStreamId,
        title: playTitle,
        expectedRuntimeMinutes,
        episodeId: selectedEpisode?.id,
        episodeLabel: selectedEpisode ? `S${selectedEpisode.season}E${selectedEpisode.episode}` : undefined,
        nextEpisode,
        startPositionMs: effectiveStartMs,
      });
    })();
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 24, maxWidth: 1120 }}>
      <div>
        <button className="q-btn" onClick={onBack}>
          <ArrowLeft size={16} />
          <span>{strings.backBtn}</span>
        </button>
      </div>

      {/* Sharp Details Hero Header */}
      <section
        style={{
          position: "relative",
          borderRadius: 22,
          overflow: "hidden",
          border: "1px solid var(--q-border)",
          background: "rgba(10,12,18,0.88)",
          padding: 28,
          display: "flex",
          gap: 26,
          flexWrap: "wrap",
          alignItems: "flex-end",
        }}
      >
        {displayBackdrop && (
          <img
            src={resolveDisplayImageUrl(displayBackdrop) ?? undefined}
            alt=""
            style={{
              position: "absolute",
              inset: 0,
              width: "100%",
              height: "100%",
              objectFit: "cover",
              objectPosition: "center 24%",
              filter: "brightness(0.54)",
            }}
          />
        )}
        <div
          style={{
            position: "absolute",
            inset: 0,
            background: "linear-gradient(180deg, rgba(6,8,13,0.38), rgba(6,8,13,0.94))",
          }}
        />

        {displayPoster && (
          <img
            src={resolveDisplayImageUrl(displayPoster) ?? undefined}
            alt={displayTitle}
            style={{
              position: "relative",
              zIndex: 2,
              width: 164,
              height: 244,
              borderRadius: 14,
              objectFit: "cover",
              border: "1px solid rgba(255,255,255,0.16)",
              boxShadow: "0 16px 36px rgba(0,0,0,0.55)",
            }}
          />
        )}

        <div
          style={{
            position: "relative",
            zIndex: 2,
            flex: 1,
            minWidth: 280,
            display: "flex",
            flexDirection: "column",
            gap: 12,
          }}
        >
          {displayLogo ? (
            <img
              src={resolveDisplayImageUrl(displayLogo) ?? undefined}
              alt={displayTitle}
              onError={() => setLogoImgFailed(true)}
              style={{
                maxWidth: 360,
                maxHeight: 96,
                width: "auto",
                height: "auto",
                objectFit: "contain",
                objectPosition: "left center",
              }}
            />
          ) : (
            <h1 className="q-serif-title" style={{ fontSize: 34 }}>
              {displayTitle}
            </h1>
          )}
          <div style={{ display: "flex", gap: 12, flexWrap: "wrap", fontSize: 13, color: "#cbd5e1" }}>
            {displayYear && <span>{displayYear}</span>}
            {displayRating && <span>★ {displayRating}</span>}
            {detail?.runtime && <span>{detail.runtime}</span>}
            {displayGenres.slice(0, 4).map((g) => (
              <span
                key={g}
                style={{
                  padding: "2px 9px",
                  borderRadius: 999,
                  background: "rgba(255,255,255,0.1)",
                  fontSize: 11.5,
                }}
              >
                {g}
              </span>
            ))}
          </div>
          {displayDesc && (
            <p style={{ margin: 0, fontSize: 14, lineHeight: 1.65, color: "#e2e8f0", maxWidth: 740 }}>
              {displayDesc}
            </p>
          )}
          {detail?.cast && detail.cast.length > 0 && (
            <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5, color: "var(--q-text-muted)", flexWrap: "wrap" }}>
              <Users size={14} />
              <span>
                <strong>{strings.castLabel}:</strong> {detail.cast.join(", ")}
              </span>
            </div>
          )}
          <div style={{ display: "flex", gap: 10, paddingTop: 6, flexWrap: "wrap" }}>
            {bestStream && (
              <button className="q-btn primary" onClick={() => triggerPlay(bestStream)}>
                <Play size={15} fill="currentColor" />
                <span>
                  {canResumeHere
                    ? `${strings.resumeBtn} ${formatDuration(effectiveStartMs / 1000)}`
                    : strings.playBtn}
                </span>
              </button>
            )}
            <button className="q-btn" onClick={onToggleFavorite}>
              <Heart size={15} fill={isFavorite ? "#f43f5e" : "none"} color={isFavorite ? "#f43f5e" : "currentColor"} />
              <span>{isFavorite ? strings.inFavorites : strings.addToFavorites}</span>
            </button>
          </div>
        </div>
      </section>

      {/* Seasons & Episodes (for Series) */}
      {seasons.length > 0 && (
        <section className="q-glass-card" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <h2 className="q-serif-title" style={{ fontSize: 20 }}>
            {strings.seasonsLabel}
          </h2>
          <div className="q-pill-row">
            {seasons.map((s) => (
              <button
                key={s}
                className={`q-pill ${selectedSeason === s ? "active" : ""}`}
                onClick={() => {
                  setSelectedSeason(s);
                  const first = orderedEpisodes.find((e) => e.season === s) ?? null;
                  setSelectedEpisode(first);
                }}
              >
                {strings.seasonPrefix} {s}
              </button>
            ))}
          </div>
          <div style={{ display: "flex", gap: 12, overflowX: "auto", paddingBottom: 8 }}>
            {seasonEpisodes.map((ep) => {
              const active = selectedEpisode?.id === ep.id;
              return (
                <button
                  key={ep.id}
                  onClick={() => setSelectedEpisode(ep)}
                  style={{
                    width: 224,
                    flexShrink: 0,
                    borderRadius: 13,
                    overflow: "hidden",
                    background: active ? "var(--q-accent-soft)" : "rgba(255,255,255,0.04)",
                    border: active
                      ? "1.5px solid var(--q-focus-ring)"
                      : "1px solid var(--q-border)",
                    textAlign: "start",
                    display: "flex",
                    flexDirection: "column",
                  }}
                >
                  {ep.thumbnail && (
                    <img
                      src={resolveDisplayImageUrl(ep.thumbnail) ?? undefined}
                      alt={ep.title}
                      style={{ width: "100%", height: 112, objectFit: "cover" }}
                    />
                  )}
                  <div style={{ padding: "9px 11px" }}>
                    <div style={{ fontSize: 11.5, color: "var(--q-text-muted)", fontWeight: 700 }}>
                      E{ep.episode} {ep.released ? `· ${ep.released}` : ""}
                    </div>
                    <div
                      style={{
                        fontSize: 13,
                        fontWeight: 600,
                        color: "#fff",
                        whiteSpace: "nowrap",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        marginTop: 2,
                      }}
                    >
                      {ep.title}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* Cast with TMDB w185 photos */}
      {enrichedCast.length > 0 && (
        <section className="q-glass-card" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <h2 className="q-serif-title" style={{ fontSize: 20 }}>
            {strings.castLabel}
          </h2>
          <div style={{ display: "flex", gap: 14, overflowX: "auto", paddingBottom: 6 }}>
            {enrichedCast.map((person) => {
              const initials = person.name
                .split(/\s+/)
                .slice(0, 2)
                .map((w) => w[0]?.toUpperCase() ?? "")
                .join("");
              return (
                <div
                  key={`${person.personId}_${person.name}`}
                  style={{
                    width: 84,
                    flexShrink: 0,
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "center",
                    gap: 6,
                    textAlign: "center",
                  }}
                >
                  <div
                    style={{
                      width: 68,
                      height: 68,
                      borderRadius: "50%",
                      overflow: "hidden",
                      border: "1.5px solid var(--q-border-strong)",
                      background: "rgba(255,255,255,0.06)",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      fontSize: 18,
                      fontWeight: 700,
                      color: "#cbd5e1",
                    }}
                  >
                    {person.photoUrl ? (
                      <img
                        src={person.photoUrl}
                        alt={person.name}
                        loading="lazy"
                        style={{
                          width: "100%",
                          height: "100%",
                          objectFit: "cover",
                          display: "block",
                        }}
                      />
                    ) : (
                      <span>{initials || "?"}</span>
                    )}
                  </div>
                  <span
                    style={{
                      fontSize: 11.5,
                      lineHeight: 1.25,
                      color: "#e2e8f0",
                      maxWidth: 84,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      display: "-webkit-box",
                      WebkitLineClamp: 2,
                      WebkitBoxOrient: "vertical",
                    }}
                  >
                    {person.name}
                  </span>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Sources / Streams (Addons + Sandboxed Plugins + SourceStreamGuard) */}
      <section className="q-glass-card" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
          <h2 className="q-serif-title" style={{ fontSize: 20 }}>
            {strings.sourcesTitle}{" "}
            {selectedEpisode ? `· S${selectedEpisode.season}E${selectedEpisode.episode}` : ""}
          </h2>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            {loadingPlugins && (
              <span style={{ fontSize: 12, color: "var(--q-text-muted)" }}>Plugins…</span>
            )}
            {debridMsg && (
              <span style={{ fontSize: 12.5, color: debridMsg.ok ? "#93c5fd" : "#fca5a5" }}>
                {debridMsg.text}
              </span>
            )}
            {externalMsg && <span style={{ fontSize: 12.5, color: "#86efac" }}>{externalMsg}</span>}
          </div>
        </div>

        {loadingStreams && playableStreams.length === 0 ? (
          <div style={{ fontSize: 13.5, color: "var(--q-text-muted)" }}>{strings.loadingSources}</div>
        ) : playableStreams.length === 0 ? (
          <div style={{ fontSize: 13.5, color: "var(--q-text-muted)" }}>{strings.noSourcesFound}</div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {playableStreams.map((src, idx) => (
              <div
                key={`${src.addonId}_${idx}`}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 14,
                  padding: "13px 16px",
                  borderRadius: 14,
                  background: "rgba(9,11,17,0.72)",
                  border: src.suspectPlaceholder
                    ? "1px solid rgba(251, 191, 36, 0.28)"
                    : "1px solid var(--q-border)",
                  opacity: src.suspectPlaceholder ? 0.78 : 1,
                  flexWrap: "wrap",
                }}
              >
                <div style={{ flex: 1, minWidth: 240, display: "flex", flexDirection: "column", gap: 4 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <span style={{ fontSize: 14, fontWeight: 700, color: "#fff" }}>{src.title}</span>
                    {src.infoHash && cachedByHash[src.infoHash.trim().toLowerCase()] && (
                      <span
                        style={{
                          padding: "2px 8px",
                          borderRadius: 999,
                          fontSize: 11,
                          fontWeight: 700,
                          background: "rgba(34,197,94,0.20)",
                          color: "#86efac",
                          border: "1px solid rgba(34,197,94,0.42)",
                        }}
                      >
                        ⚡ {DEBRID_SERVICE_LABELS[cachedByHash[src.infoHash.trim().toLowerCase()]]}
                      </span>
                    )}
                    {src.origin === "plugin" && (
                      <span className="q-badge-plugin">{strings.pluginBadge}</span>
                    )}
                    {src.suspectPlaceholder && (
                      <span className="q-badge-suspect">{strings.mayNotPlayBadge}</span>
                    )}
                    {src.qualityBadge && (
                      <span
                        style={{
                          padding: "2px 8px",
                          borderRadius: 999,
                          fontSize: 11,
                          fontWeight: 700,
                          background: "rgba(59,130,246,0.22)",
                          color: "#93c5fd",
                          border: "1px solid rgba(59,130,246,0.4)",
                        }}
                      >
                        {src.qualityBadge}
                      </span>
                    )}
                    {src.sizeLabel && (
                      <span style={{ fontSize: 11.5, color: "#cbd5e1" }}>{src.sizeLabel}</span>
                    )}
                    <span style={{ fontSize: 11.5, color: "var(--q-text-muted)" }}>· {src.addonName}</span>
                  </div>
                  {(src.filename || src.description) && (
                    <div
                      style={{
                        fontSize: 12,
                        color: "var(--q-text-muted)",
                        whiteSpace: "pre-line",
                        wordBreak: "break-word",
                      }}
                    >
                      {src.filename || src.description}
                    </div>
                  )}
                </div>

                <div style={{ display: "flex", gap: 8 }}>
                  <button className="q-btn primary" disabled={resolvingHash} onClick={() => triggerPlay(src)}>
                    <Play size={14} fill="currentColor" />
                    <span>{strings.playBtn}</span>
                  </button>
                  <button
                    className="q-btn"
                    disabled={resolvingHash || isServerStreamRef(src.url)}
                    title={isServerStreamRef(src.url) ? strings.mediaServerExternalDisabled : undefined}
                    onClick={() => void launchExternal(src)}
                  >
                    <ExternalLink size={14} />
                    <span>{externalPlayerLabel ?? strings.openExternalBtn}</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
